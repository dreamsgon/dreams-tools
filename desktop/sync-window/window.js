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

async function refresh() {
  const s = await window.gmosSync.status();
  $("setup").hidden = !!s.folder;
  $("main").hidden = !s.folder;
  if (!s.folder) {
    $("suggestion").hidden = !s.suggestion;
    if (s.suggestion) $("suggestion").textContent = `Found your Google Drive at ${s.suggestion}.`;
    $("nodrive").hidden = !!s.suggestion;
    return;
  }
  $("folder").textContent = s.folder;
  await check();
}

async function check() {
  setBusy(true, "Checking…");
  try { const c = await window.gmosSync.check(); renderCheck(c); return c; }
  catch (e) { show("error", reason(e)); return null; }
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
    show("ok", text + (r.counts.upload ? " Google Drive uploads it in the background." : ""), extra);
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
for (const id of ["choose", "change"]) $(id).onclick = async () => {
  try { if (await window.gmosSync.choose()) { show("", ""); await refresh(); } }
  catch (e) { show("error", reason(e)); }
};
for (const b of document.querySelectorAll("[data-open]")) b.onclick = () => window.gmosSync.open(b.dataset.open);

refresh().catch(e => show("error", reason(e)));
