/*
 * Google Drive sync for Game Master OS (docs/GAME_MASTER_OS.md, "Sync with Google Drive").
 *
 * Nothing here runs on its own: the person clicks Sync now in the desktop app. The app's data folder (objects/ and
 * meta/, the files LocalBucket keeps) is copied to and from a store: Google Drive itself, through its API after the
 * person signs in to Google (GoogleDriveStore in google-drive.cjs), or a folder the person picks inside Google Drive
 * for Desktop's folder, which Google's own app then uploads (FolderStore). This file needs only Node.js (no
 * Electron), so it is tested with node --test (tests/drive-sync.test.mjs, tests/drive-sync-google.test.mjs).
 *
 * A store holds the files and gmos-sync.json, a manifest listing every file with its size and SHA-256, which
 * computer saved it and when. The manifest is written last, so it is the point at which a push counts.
 * This computer keeps drive-sync.json beside its data folder: the chosen folder, the file list both sides agreed on at
 * the last sync (the "base"), and a cache of file hashes by size and modified time.
 *
 * A sync compares, for each file, this computer's copy (L), the Drive copy in the manifest (R) and the base (B):
 * L = R nothing; L = B Drive changed it, download; R = B this computer changed it, upload; otherwise both changed it,
 * a conflict, and the person picks which side's copies win. Before anything on this computer is replaced or deleted
 * it is copied to a backup folder; Drive keeps its own version history and trash for files replaced there.
 */
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const FORMAT = 1;
const MANIFEST = "gmos-sync.json";
const SUBFOLDER = "Game Master OS sync";
/** The parts of the data folder that are synced. locks/, local-secret and temporary files stay on each computer. */
const SYNCED = ["objects", "meta"];
/** A clean sync that would delete more than this many files on one side asks first. */
const MANY_DELETES = 10;
const KEEP_BACKUPS = 10;

class SyncError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const toRel = parts => parts.join("/");
const fromRel = (root, rel) => path.join(root, ...rel.split("/"));

async function hashFile(file) {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
const hashBytes = bytes => createHash("sha256").update(bytes).digest("hex");

async function walk(root, rel, out) {
  let entries;
  try { entries = await fsp.readdir(path.join(root, ...rel), { withFileTypes: true }); }
  catch (e) { if (e.code === "ENOENT") return; throw e; }
  for (const entry of entries) {
    if (entry.name.endsWith(".tmp") || entry.name.startsWith(".gmos-")) continue;
    if (entry.isDirectory()) await walk(root, [...rel, entry.name], out);
    else if (entry.isFile()) out.push([...rel, entry.name]);
  }
}

/**
 * This computer's synced files: { files: { rel: { size, hash } }, cache, newest } where newest is the latest
 * modified time (ms). Hashes are reused from `cache` when a file's size and modified time haven't changed.
 */
async function scanLocal(dataDir, cache = {}) {
  const found = [];
  for (const top of SYNCED) await walk(dataDir, [top], found);
  const files = {}, nextCache = {};
  let newest = 0;
  for (const parts of found) {
    const rel = toRel(parts), file = path.join(dataDir, ...parts);
    let info;
    try { info = await fsp.stat(file); } catch { continue; } // deleted while scanning
    const known = cache[rel];
    const hash = known && known.size === info.size && known.mtimeMs === info.mtimeMs ? known.hash : await hashFile(file);
    files[rel] = { size: info.size, hash };
    nextCache[rel] = { size: info.size, mtimeMs: info.mtimeMs, hash };
    newest = Math.max(newest, info.mtimeMs);
  }
  return { files, cache: nextCache, newest };
}

/**
 * The folder sync uses inside the one the person picked: the picked folder itself when it is empty or already holds a
 * sync, otherwise a "Game Master OS sync" folder inside it (so picking "My Drive" doesn't fill My Drive with files).
 */
function syncFolderFor(chosen) {
  if (fs.existsSync(path.join(chosen, MANIFEST))) return chosen;
  let entries = [];
  try { entries = fs.readdirSync(chosen).filter(name => !name.startsWith(".") && name.toLowerCase() !== "desktop.ini"); } catch { /* new folder */ }
  if (!entries.length) return chosen;
  return path.join(chosen, SUBFOLDER);
}

/** Throws when the sync folder and the data folder overlap (syncing a folder into itself). */
function checkFolders(dataDir, remoteDir) {
  const a = path.resolve(dataDir).toLowerCase() + path.sep, b = path.resolve(remoteDir).toLowerCase() + path.sep;
  if (a.startsWith(b) || b.startsWith(a)) throw new SyncError("overlap", "The Google Drive folder can't be inside the app's data folder, or the other way round. Pick another folder.");
}

/** Where Google Drive for Desktop's "My Drive" probably is (Windows: G:\My Drive), or "" if none is found. */
function findMyDrive(platform = process.platform) {
  const candidates = [];
  if (platform === "win32") for (const letter of "GHIJKLMNOPQRSTUVWXYZDEF") candidates.push(`${letter}:\\My Drive`);
  else candidates.push(path.join(os.homedir(), "Google Drive", "My Drive"), path.join(os.homedir(), "Google Drive"));
  return candidates.find(dir => { try { return fs.statSync(dir).isDirectory(); } catch { return false; } }) || "";
}

/** Reads a manifest's text; throws a SyncError the person can act on when it is damaged or from another version. */
function parseManifest(text) {
  let manifest;
  try { manifest = JSON.parse(text); } catch { throw new SyncError("manifest", `${MANIFEST} in Google Drive is damaged or still downloading. Wait a minute and try again.`); }
  if (!manifest || manifest.format !== FORMAT || typeof manifest.files !== "object")
    throw new SyncError("manifest", "Google Drive's copy was saved by a newer or different version of Game Master OS. Update the app on this computer first.");
  return manifest;
}

async function readManifest(remoteDir) {
  let text;
  try { text = await fsp.readFile(path.join(remoteDir, MANIFEST), "utf8"); }
  catch (e) { if (e.code === "ENOENT") return null; throw e; }
  return parseManifest(text);
}

const same = (a, b) => (a ? a.hash : null) === (b ? b.hash : null);

/**
 * Works out what a sync would do. `local` and `base` are { rel: { size, hash } } maps; `remote` is the manifest's
 * files. Returns lists of rels: upload, download, deleteRemote, deleteLocal, conflicts.
 * `allConflicts` treats every difference as a conflict (forcing one side, or when Drive's copy didn't build on this
 * computer's last sync).
 */
function planSync(local, remote, base, allConflicts = false) {
  const plan = { upload: [], download: [], deleteRemote: [], deleteLocal: [], conflicts: [] };
  const rels = new Set([...Object.keys(local), ...Object.keys(remote), ...Object.keys(base)]);
  for (const rel of [...rels].sort()) {
    const l = local[rel], r = remote[rel], b = base[rel];
    if (same(l, r)) continue;
    if (allConflicts) plan.conflicts.push(rel);
    else if (same(l, b)) (r ? plan.download : plan.deleteLocal).push(rel);
    else if (same(r, b)) (l ? plan.upload : plan.deleteRemote).push(rel);
    else plan.conflicts.push(rel);
  }
  return plan;
}

/** The plan with every conflict decided for `winner` ("local" or "remote"). */
function resolvePlan(plan, local, remote, winner) {
  const out = { upload: [...plan.upload], download: [...plan.download], deleteRemote: [...plan.deleteRemote], deleteLocal: [...plan.deleteLocal], conflicts: [] };
  for (const rel of plan.conflicts) {
    if (winner === "local") (local[rel] ? out.upload : out.deleteRemote).push(rel);
    else (remote[rel] ? out.download : out.deleteLocal).push(rel);
  }
  return out;
}

/** How many stored items (a file and its content type count once) a plan changes each way. */
const items = rels => new Set(rels.map(keyName)).size;
const counts = plan => ({
  upload: items([...plan.upload, ...plan.deleteRemote]),
  download: items([...plan.download, ...plan.deleteLocal]),
  conflicts: items(plan.conflicts),
});

/** A stored key's readable name, from a file's rel (reverses lib/local-bucket.ts segmentName). */
function keyName(rel) {
  const parts = rel.split("/").slice(1);
  if (rel.startsWith("meta/") && parts.length) parts[parts.length - 1] = parts[parts.length - 1].replace(/\.json$/, "");
  return parts.map(part => part.replace(/\^([a-z])/g, (_, c) => c.toUpperCase()).replace(/%([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))).join("/");
}

/** LocalBucket's lock file for the key a synced file belongs to, so a sync never replaces a file mid-save. */
function lockFor(dataDir, rel) {
  const parts = rel.split("/");
  const top = parts.shift();
  if (top === "meta") parts[parts.length - 1] = parts[parts.length - 1].replace(/\.json$/, "");
  return path.join(dataDir, "locks", ...parts) + ".lock";
}
async function withLock(lock, work) {
  await fsp.mkdir(path.dirname(lock), { recursive: true });
  for (let tries = 0; ; tries++) {
    try { await (await fsp.open(lock, "wx")).close(); break; }
    catch (e) {
      if (e.code !== "EEXIST") throw e;
      const age = await fsp.stat(lock).then(s => Date.now() - s.mtimeMs).catch(() => 0);
      if (age > 30_000) { await fsp.rm(lock, { force: true }); continue; }
      if (tries > 500) throw new SyncError("busy", "The app is busy saving. Try again in a moment.");
      await new Promise(r => setTimeout(r, 10));
    }
  }
  try { return await work(); }
  finally { await fsp.rm(lock, { force: true }); }
}

/** Writes bytes to `file` through a temporary file beside it, so a half-written file is never left in its place. */
async function writeAtomic(file, bytes) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(temp, bytes);
  await fsp.rename(temp, file);
}

async function copyInto(from, to) {
  await fsp.mkdir(path.dirname(to), { recursive: true });
  await fsp.copyFile(from, to);
}

async function pruneBackups(backupRoot, keep = KEEP_BACKUPS) {
  let names = [];
  try { names = (await fsp.readdir(backupRoot)).filter(n => /^\d{4}-\d\d-\d\d /.test(n)).sort(); } catch { return; }
  for (const name of names.slice(0, Math.max(0, names.length - keep))) await fsp.rm(path.join(backupRoot, name), { recursive: true, force: true });
}

/** Runs `work` on each item, `limit` at a time (Drive's API is faster with a few requests in flight). */
async function pool(items, limit, work) {
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; await work(items[i], i); }
  });
  await Promise.all(runners);
}

/**
 * Where synced copies are kept. A folder on this computer that Google Drive for Desktop uploads (FolderStore, the
 * files at data/<rel>), or Google Drive itself through its API (GoogleDriveStore in google-drive.cjs). Each has:
 * readManifest(), get(rel, entry) -> bytes or null, put(rel, bytes, entry), remove(rel, entry), writeManifest(m),
 * finish(m) (tidy up once the manifest is written), and `parallel` (how many transfers at once).
 */
class FolderStore {
  constructor(dir) { this.dir = dir; this.parallel = 1; }
  readManifest() { return readManifest(this.dir); }
  async get(rel) { try { return await fsp.readFile(fromRel(path.join(this.dir, "data"), rel)); } catch { return null; } }
  put(rel, bytes) { return writeAtomic(fromRel(path.join(this.dir, "data"), rel), bytes); }
  remove(rel) { return fsp.rm(fromRel(path.join(this.dir, "data"), rel), { force: true }); }
  writeManifest(manifest) { return writeAtomic(path.join(this.dir, MANIFEST), JSON.stringify(manifest)); }
  async finish() { /* Drive for Desktop uploads the folder itself */ }
}

/**
 * Carries out a resolved plan (no conflicts left). Order: check every download against the manifest (Google Drive may
 * still be bringing the latest copy) and stage it; back up what will be replaced; then put downloads in place, upload,
 * and write the new manifest last. Returns { files, manifest, backup } where files is the new base.
 */
async function applySync({ dataDir, store, plan, manifest, backupRoot, computer = os.hostname(), now = new Date() }) {
  if (plan.conflicts.length) throw Error("Decide the conflicts first.");
  const remote = manifest ? manifest.files : {};
  const result = { ...remote };
  const stamp = now.toISOString().replace("T", " ").replace(/:/g, "-").slice(0, 19);
  const backup = path.join(backupRoot, stamp);
  let backedUp = 0;
  const unchanged = async () => {
    const current = await store.readManifest();
    if ((current && current.snapshot) !== (manifest && manifest.snapshot))
      throw new SyncError("changed", "Another computer synced to Google Drive just now. Click Sync now again.");
  };
  await unchanged();

  // 1. Every download, read and checked before anything changes.
  const staging = path.join(dataDir, `.gmos-incoming-${process.pid}`);
  await fsp.rm(staging, { recursive: true, force: true });
  try {
    const staged = [];
    await pool(plan.download, store.parallel, async (rel, i) => {
      const bytes = await store.get(rel, remote[rel]);
      if (!bytes || bytes.byteLength !== remote[rel].size || hashBytes(bytes) !== remote[rel].hash)
        throw new SyncError("not-ready", store.notReady || "Google Drive hasn't finished bringing the latest copy to this computer yet. Wait a minute (check the Google Drive icon by the clock) and try again.");
      const temp = path.join(staging, String(i));
      await writeAtomic(temp, bytes);
      staged.push([rel, temp]);
    });

    // 2. Backups of this computer's files that will be replaced or deleted, and of Drive files a conflict overwrites.
    for (const rel of [...plan.download, ...plan.deleteLocal]) {
      const file = fromRel(dataDir, rel);
      if (fs.existsSync(file)) { await copyInto(file, fromRel(path.join(backup, "this computer"), rel)); backedUp++; }
    }
    for (const rel of plan.backupRemote || []) {
      const bytes = remote[rel] ? await store.get(rel, remote[rel]) : null;
      if (bytes) { await writeAtomic(fromRel(path.join(backup, "google drive"), rel), bytes); backedUp++; }
    }

    // 3. Downloads and local deletes, each under its key's lock.
    for (const [rel, temp] of staged) {
      const file = fromRel(dataDir, rel);
      await withLock(lockFor(dataDir, rel), async () => {
        await fsp.mkdir(path.dirname(file), { recursive: true });
        await fsp.rename(temp, file);
      });
    }
    for (const rel of plan.deleteLocal) {
      await withLock(lockFor(dataDir, rel), () => fsp.rm(fromRel(dataDir, rel), { force: true }));
      delete result[rel];
    }
  } finally {
    await fsp.rm(staging, { recursive: true, force: true });
  }

  // 4. Uploads and Drive deletes, then the manifest. Another computer may have synced since this one looked.
  const changesDrive = plan.upload.length || plan.deleteRemote.length || !manifest;
  let written = manifest;
  if (changesDrive) {
    await pool(plan.upload, store.parallel, async rel => {
      let bytes;
      try { bytes = await fsp.readFile(fromRel(dataDir, rel)); } catch { delete result[rel]; return; } // deleted meanwhile
      const entry = { size: bytes.byteLength, hash: hashBytes(bytes) };
      await store.put(rel, bytes, entry);
      result[rel] = entry;
    });
    for (const rel of plan.deleteRemote) {
      await store.remove(rel, remote[rel]);
      delete result[rel];
    }
    // history: the snapshots this one builds on, so a computer can tell whether Drive's copy includes its last sync.
    const history = manifest ? [...(manifest.history || []), manifest.snapshot].slice(-100) : [];
    await unchanged();
    written = { format: FORMAT, app: "Game Master OS", snapshot: randomUUID(), savedAt: now.toISOString(), computer, history, files: result };
    await store.writeManifest(written);
    await store.finish(written);
  }
  if (backedUp) await pruneBackups(backupRoot); else await fsp.rm(backup, { recursive: true, force: true });
  return { files: result, manifest: written, backup: backedUp ? backup : "" };
}

/** Keeps the person's choices and the last agreed file list. One file, beside the data folder. */
class SyncState {
  constructor(file) { this.file = file; this.data = { folder: "", base: null, cache: {}, lastSync: null }; }
  load() {
    try { this.data = { ...this.data, ...JSON.parse(fs.readFileSync(this.file, "utf8")) }; } catch { /* first use */ }
    return this;
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = this.file + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(this.data));
    fs.renameSync(temp, this.file);
  }
}

/**
 * The whole sync for the desktop shell. Two ways to reach Drive: "google" (the app signs in to Google and uses the
 * Drive API; `google` is a factory for that store) or "folder" (a folder Google Drive for Desktop uploads).
 * `check()` looks and plans; `run(choice)` applies, where choice is null for a clean sync, "local"/"remote" to decide
 * conflicts, or "force-local"/"force-remote" to make one side a copy of the other.
 */
class DriveSync {
  constructor({ dataDir, stateFile, backupRoot, computer = os.hostname(), google = null }) {
    this.dataDir = dataDir;
    this.state = new SyncState(stateFile).load();
    this.backupRoot = backupRoot;
    this.computer = computer;
    this.google = google;
    // Saved before there was a choice of way: a folder.
    if (!this.state.data.mode && this.state.data.folder) this.state.data.mode = "folder";
  }

  get mode() { return this.state.data.mode || ""; }
  get folder() { return this.mode === "folder" && this.state.data.folder ? syncFolderFor(this.state.data.folder) : ""; }

  /** Switches where copies are kept. A different place starts with nothing agreed, so its first sync compares all. */
  use(mode, chosen = "") {
    if (mode === "folder") checkFolders(this.dataDir, syncFolderFor(chosen));
    else if (mode !== "google") throw Error("Unknown sync mode.");
    const place = mode === "folder" ? path.resolve(chosen) : "google";
    const current = this.mode === "folder" ? path.resolve(this.state.data.folder || "") : this.mode;
    if (place !== current) {
      this.state.data.mode = mode;
      this.state.data.folder = mode === "folder" ? chosen : "";
      this.state.data.base = null;
      this.state.data.lastSync = null;
      this.state.save();
    }
  }
  setFolder(chosen) { this.use("folder", chosen); return syncFolderFor(chosen); }

  store() {
    if (this.mode === "google") {
      if (!this.google) throw new SyncError("no-google", "Google sign-in isn't set up.");
      return this.google();
    }
    if (this.mode !== "folder") throw new SyncError("no-folder", "Choose where to sync first.");
    if (!fs.existsSync(this.state.data.folder)) throw new SyncError("missing-folder", `The Google Drive folder ${this.state.data.folder} isn't there. Is Google Drive for Desktop running? Or pick the folder again.`);
    checkFolders(this.dataDir, this.folder);
    return new FolderStore(this.folder);
  }

  async look(force = null) {
    const store = this.store();
    const scanned = await scanLocal(this.dataDir, this.state.data.cache);
    this.state.data.cache = scanned.cache;
    const manifest = await store.readManifest();
    const remote = manifest ? manifest.files : {};
    const base = this.state.data.base?.files || {};
    const plan = planSync(scanned.files, remote, base, !!force || this.diverged(manifest));
    return { store, scanned, manifest, remote, base, plan };
  }

  /**
   * True when Drive's copy doesn't build on this computer's last sync: the folder was emptied, or another computer
   * saved over it before Google Drive had brought it this computer's last sync. Then every difference is a conflict
   * for the person to decide, rather than undoing changes here because Drive lacks them.
   */
  diverged(manifest) {
    const base = this.state.data.base;
    if (!base) return false;
    if (!manifest) return Object.keys(base.files || {}).length > 0;
    return !!base.snapshot && manifest.snapshot !== base.snapshot && !(manifest.history || []).includes(base.snapshot);
  }

  /** What Sync now would do, for the window: counts, times and whether it needs a decision. */
  async check() {
    const { scanned, manifest, plan } = await this.look();
    const deletes = Math.max(items(plan.deleteLocal), items(plan.deleteRemote));
    return {
      counts: counts(plan),
      conflicts: [...new Set(plan.conflicts.map(keyName))].slice(0, 8),
      // Never synced, and both sides already hold different files: a first sync that needs a choice.
      firstTime: !this.state.data.base && !!manifest && plan.conflicts.length > 0,
      diverged: this.diverged(manifest) && plan.conflicts.length > 0,
      manyDeletes: deletes > MANY_DELETES ? deletes : 0,
      deletes: { here: items(plan.deleteLocal), drive: items(plan.deleteRemote) },
      local: { files: Object.keys(scanned.files).filter(rel => rel.startsWith("objects/")).length, changedAt: scanned.newest ? new Date(scanned.newest).toISOString() : null },
      drive: manifest ? { files: Object.keys(manifest.files).filter(rel => rel.startsWith("objects/")).length, savedAt: manifest.savedAt, computer: manifest.computer } : null,
      lastSync: this.state.data.lastSync,
    };
  }

  async run(choice = null) {
    const force = choice === "force-local" ? "local" : choice === "force-remote" ? "remote" : null;
    const { store, scanned, manifest, remote, plan } = await this.look(force);
    const winner = force || choice;
    if (plan.conflicts.length && winner !== "local" && winner !== "remote") throw new SyncError("conflict", "Some files changed on both sides. Choose which copy to keep.");
    const resolved = resolvePlan(plan, scanned.files, remote, winner);
    // Drive files a conflict overwrites are copied to the backup too (Drive's own version history also has them).
    if (winner === "local") resolved.backupRemote = plan.conflicts.filter(rel => remote[rel]);
    const done = await applySync({ dataDir: this.dataDir, store, plan: resolved, manifest, backupRoot: this.backupRoot, computer: this.computer });
    this.state.data.base = { snapshot: done.manifest?.snapshot || null, files: done.files };
    this.state.data.lastSync = new Date().toISOString();
    this.state.save();
    return { counts: counts(resolved), backup: done.backup, savedAt: done.manifest?.savedAt || null };
  }
}

module.exports = { DriveSync, SyncError, FolderStore, scanLocal, planSync, resolvePlan, applySync, readManifest, parseManifest, syncFolderFor, findMyDrive, keyName, lockFor, hashBytes, MANIFEST, SUBFOLDER, FORMAT };
