/* The Google Drive sync window (desktop/sync-window/index.html). The work happens in desktop/drive-sync.cjs. */
const $ = id => document.getElementById(id);
const when = iso => iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "";
const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
let busy = false;
let last = null; // the last check

function show(kind, text, extra) {
  const box = $("message");
  box.hidden = !text;
  box.className = "card " + kind;
  box.textContent = text || "";
  if (extra) box.append(" ", extra);
}

function setBusy(on, label) {
  busy = on;
  for (const b of document.querySelectorAll("button")) b.disabled = on;
  $("sync").textContent = on ? label || "Working…" : "Sync now";
}

function renderCheck(c) {
  last = c;
  $("local").textContent = c.local.files ? `${plural(c.local.files, "file")}, last change ${when(c.local.changedAt)}` : "No data yet";
  $("drive").textContent = c.drive ? `Saved ${when(c.drive.savedAt)} on ${c.drive.computer || "another computer"}` : "Nothing synced yet";
  $("last").textContent = c.lastSync ? when(c.lastSync) : "Never, on this computer";
  const parts = [];
  if (c.counts.upload) parts.push(`${plural(c.counts.upload, "change")} to upload`);
  if (c.counts.download) parts.push(`${plural(c.counts.download, "change")} to download`);
  if (c.counts.conflicts) parts.push(`${plural(c.counts.conflicts, "file")} changed on both sides`);
  $("pending").hidden = false;
  $("pending").textContent = parts.length ? parts.join(", ") + "." : "Up to date.";
}

let status = null;
let editingClient = false;

/** Shows the setup cards (no place chosen, signed out, or Change… pressed) or the sync screen. */
function render(showSetup) {
  const g = status.google;
  const ready = status.mode === "folder" ? !!status.folder : status.mode === "google" ? g.signedIn : false;
  const setup = showSetup || !ready;
  $("setup").hidden = !setup;
  $("main").hidden = setup;
  $("backToMain").hidden = !(setup && ready);
  $("signedOut").hidden = !(status.mode === "google" && !g.signedIn);
  $("clientForm").hidden = g.client && !editingClient;
  $("cancelClient").hidden = !g.client;
  $("signInBox").hidden = !g.client || editingClient;
  $("clientShown").textContent = g.clientId.replace(/^(.{12}).*(\.apps\.googleusercontent\.com)$/, "$1…$2");
  $("waiting").hidden = !g.signingIn;
  $("suggestion").hidden = !status.suggestion;
  if (status.suggestion) $("suggestion").textContent = `Found Google Drive for Desktop at ${status.suggestion}.`;
  if (status.mode === "google") {
    $("target").textContent = `Google Drive${g.account ? ` (${g.account})` : ""} › My Drive › Game Master OS sync`;
    $("target").className = "value";
    $("signOut").hidden = false;
    $("openTarget").textContent = "Open Google Drive";
    $("openTarget").onclick = () => window.gmosSync.open("drive-web");
  } else {
    $("target").textContent = status.folder;
    $("target").className = "value folder";
    $("signOut").hidden = true;
    $("openTarget").textContent = "Open in Explorer";
    $("openTarget").onclick = () => window.gmosSync.open("folder");
  }
  return setup;
}

async function refresh(showSetup = false) {
  status = await window.gmosSync.status();
  if (!render(showSetup)) await check();
}

async function check() {
  setBusy(true, "Checking…");
  try { const c = await window.gmosSync.check(); renderCheck(c); return c; }
  catch (e) {
    show("error", reason(e));
    // An expired Google sign-in: back to the sign-in card.
    if (/sign in with google/i.test(reason(e))) { setBusy(false); status = await window.gmosSync.status(); render(true); }
    return null;
  }
  finally { setBusy(false); }
}

/** Electron wraps errors from the main process; keep only the message meant for the person. */
const reason = e => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

function decide(c, mode) {
  const localWhen = c.local.changedAt ? when(c.local.changedAt) : "";
  const driveWhen = c.drive ? when(c.drive.savedAt) : "";
  const localNewer = c.local.changedAt && (!c.drive || c.local.changedAt > c.drive.savedAt);
  let text;
  if (mode === "force-local") text = "Google Drive's copy will be replaced with this computer's data. Files on Drive that aren't on this computer are removed (Drive keeps them in its trash).";
  else if (mode === "force-remote") text = "This computer's data will be replaced with Google Drive's copy. Anything here that isn't on Drive is removed (a backup is kept).";
  else if (c.firstTime) text = `This computer has never synced with this folder, and ${plural(c.counts.conflicts, "file")} here differ from Google Drive's copy. Which copy should win?`;
  else if (c.diverged) text = `Google Drive's copy doesn't include this computer's last sync (another computer may have synced before Google Drive caught up, or the folder was emptied). ${plural(c.counts.conflicts, "file")} differ. Which copy should win?`;
  else if (c.counts.conflicts) text = `${plural(c.counts.conflicts, "file")} changed both here and on Google Drive since the last sync. Which copy should win for ${c.counts.conflicts === 1 ? "that file" : "those files"}? Other changes sync either way.`;
  else text = `This sync would delete ${plural(c.deletes.here, "file")} on this computer and ${plural(c.deletes.drive, "file")} on Google Drive, because they were deleted on the other side. Continue?`;
  $("decideText").textContent = text;
  const list = $("decideList");
  list.replaceChildren(...(mode ? [] : c.conflicts.map(name => Object.assign(document.createElement("li"), { textContent: name }))));
  if (!mode && c.counts.conflicts > c.conflicts.length) list.append(Object.assign(document.createElement("li"), { textContent: `and ${c.counts.conflicts - c.conflicts.length} more` }));
  list.hidden = !list.children.length;

  const keepLocal = $("keepLocal"), keepDrive = $("keepDrive");
  if (mode || c.counts.conflicts) {
    keepLocal.hidden = mode === "force-remote";
    keepDrive.hidden = mode === "force-local";
    keepLocal.textContent = mode ? "Replace Google Drive's copy" : `Keep this computer's${localWhen ? ` (changed ${localWhen})` : ""}${localNewer ? " · newer" : ""}`;
    keepDrive.textContent = mode ? "Replace this computer's data" : `Keep Google Drive's${driveWhen ? ` (saved ${driveWhen} on ${c.drive.computer})` : ""}${!localNewer && c.drive ? " · newer" : ""}`;
    keepLocal.className = localNewer || mode === "force-local" ? "primary" : "";
    keepDrive.className = !localNewer || mode === "force-remote" ? "primary" : "";
    keepLocal.onclick = () => apply(mode || "local");
    keepDrive.onclick = () => apply(mode || "remote");
  } else {
    keepLocal.hidden = false; keepDrive.hidden = true;
    keepLocal.textContent = "Sync and delete them"; keepLocal.className = "primary";
    keepLocal.onclick = () => apply(null);
  }
  $("decide").hidden = false;
  $("sync").hidden = true;
}

function closeDecide() { $("decide").hidden = true; $("sync").hidden = false; }

async function apply(choice) {
  closeDecide();
  show("", "");
  setBusy(true, "Syncing…");
  try {
    const r = await window.gmosSync.run(choice);
    const parts = [];
    if (r.counts.upload) parts.push(`uploaded ${plural(r.counts.upload, "change")}`);
    if (r.counts.download) parts.push(`downloaded ${plural(r.counts.download, "change")}`);
    const text = parts.length ? `Done: ${parts.join(" and ")}.` : "Everything was already up to date.";
    let extra;
    if (r.backup) {
      extra = Object.assign(document.createElement("button"), { className: "link", textContent: "Open the backup of what was replaced" });
      extra.onclick = () => window.gmosSync.open("backup:" + r.backup);
    }
    setBusy(false);
    await check();
    show("ok", text + (r.counts.upload && status.mode === "folder" ? " Google Drive for Desktop uploads it in the background." : ""), extra);
  } catch (e) {
    setBusy(false);
    show("error", reason(e));
    await check();
  }
}

$("sync").onclick = async () => {
  if (busy) return;
  show("", "");
  const c = await check();
  if (!c) return;
  if (c.counts.conflicts || c.manyDeletes) decide(c);
  else await apply(null);
};
$("cancelDecide").onclick = closeDecide;
$("forceLocal").onclick = async () => { const c = await check(); if (c) decide(c, "force-local"); };
$("forceDrive").onclick = async () => { const c = await check(); if (c) decide(c, "force-remote"); };
$("choose").onclick = async () => {
  try { if (await window.gmosSync.choose()) { show("", ""); await refresh(); } }
  catch (e) { show("error", reason(e)); }
};
$("change").onclick = () => { show("", ""); render(true); };
$("backToMain").onclick = () => refresh();
$("saveClient").onclick = async () => {
  try {
    await window.gmosSync.googleClient({ clientId: $("clientId").value, clientSecret: $("clientSecret").value });
    editingClient = false; $("clientSecret").value = ""; show("", "");
    status = await window.gmosSync.status(); render(true);
  } catch (e) { show("error", reason(e)); }
};
$("editClient").onclick = () => { editingClient = true; $("clientId").value = status.google.clientId; render(true); };
$("cancelClient").onclick = () => { editingClient = false; render(true); };
$("signIn").onclick = async () => {
  show("", "");
  $("signIn").disabled = true; $("waiting").hidden = false;
  try { await window.gmosSync.googleSignIn(); await refresh(); }
  catch (e) { show("error", reason(e)); }
  finally { $("signIn").disabled = false; $("waiting").hidden = true; }
};
$("signOut").onclick = async () => {
  await window.gmosSync.googleSignOut();
  show("ok", "Signed out of Google. Your data on this computer and in Google Drive stays as it is.");
  status = await window.gmosSync.status(); render(true);
};
for (const b of document.querySelectorAll("[data-open]")) b.onclick = () => window.gmosSync.open(b.dataset.open);

refresh().catch(e => show("error", reason(e)));
