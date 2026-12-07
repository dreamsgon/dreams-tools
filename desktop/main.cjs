/*
 * Game Master OS desktop shell (docs/GAME_MASTER_OS.md).
 *
 * Starts this repository's built RPG Tools server on 127.0.0.1 (shown at http://localhost:<port>) in local mode (lib/local-mode.ts: one owner, no
 * sign-in, data in a folder) and shows it in its own window. Nothing here talks to Vercel, Supabase or S3.
 *
 *   From a checkout:  npm run build (repository folder), then  cd desktop && npm install && npm start
 *   As a .exe:        built by .github/workflows/desktop.yml (electron-builder), with the server bundled inside
 *
 * Environment overrides: GMOS_DATA_DIR (data folder), GMOS_OWNER_NAME (your name in the app), GMOS_NODE (which
 * node to run the server with; default "node" on PATH, Node 22).
 *
 * Start-up, fastest first (docs/GAME_MASTER_OS.md, "Start-up"): the server is started before Electron is ready and
 * the window shows a splash at once; the page loads as soon as the server's port answers. The server keeps the same
 * port between runs (userData/port), so the window's caches (scripts already compiled, files already downloaded) and
 * its saved settings carry over to the next start. The server's own compiled code is cached too (NODE_COMPILE_CACHE).
 * Each start writes its timings to the server log.
 */
const { app, BrowserWindow, Menu, dialog, ipcMain, safeStorage, screen, shell } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { DriveSync, findMyDrive } = require("./drive-sync.cjs");
const { GoogleAuth, GoogleDriveStore } = require("./google-drive.cjs");

const repo = path.resolve(__dirname, "..");
/** The port tried first on a computer that has never run the app. Any free port is used when it is taken. */
const DEFAULT_PORT = 38517;
let server = null;
let origin = "";
let port = 0;
let quitting = false;
let ready = false;
let spawnError = null;
let log = null;

const dataDir = () => process.env.GMOS_DATA_DIR || path.join(app.getPath("userData"), "data");
const logFile = () => path.join(app.getPath("userData"), "logs", "server.log");
const portFile = () => path.join(app.getPath("userData"), "port");

// Start-up timings since the process started, written to the server log once the first page has loaded.
const timings = [];
const mark = name => timings.push(`${name} ${Math.round(process.uptime() * 1000)}ms`);
mark("main script");

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address();
      probe.close(() => resolve(free));
    });
  });
}
function portIsFree(candidate) {
  return new Promise(resolve => {
    const probe = net.createServer();
    probe.unref();
    probe.once("error", () => resolve(false));
    probe.listen(candidate, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
}
/** The port used last time (or the default), so the address stays the same between runs; any free port otherwise. */
async function choosePort() {
  let saved = 0;
  try { saved = Number(fs.readFileSync(portFile(), "utf8").trim()); } catch { /* first run */ }
  const preferred = Number.isInteger(saved) && saved >= 1024 && saved <= 65535 ? saved : DEFAULT_PORT;
  const chosen = await portIsFree(preferred) ? preferred : await freePort();
  if (chosen !== saved) try { fs.writeFileSync(portFile(), String(chosen)); } catch { /* not important */ }
  return chosen;
}

const listening = () => new Promise(resolve => {
  const socket = net.connect(port, "127.0.0.1");
  socket.once("connect", () => { socket.destroy(); resolve(true); });
  socket.once("error", () => resolve(false));
});
async function waitForServer(child, ms = 90_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (spawnError) throw Error(`Could not run node (${spawnError.message}). Install Node.js 22, or set GMOS_NODE to its path.`);
    if (child.exitCode !== null) throw Error(`The app server stopped (exit code ${child.exitCode}). See ${logFile()}.`);
    // Next.js holds requests that arrive while it finishes starting, so an open port is enough to load the page.
    if (await listening()) return;
    await new Promise(r => setTimeout(r, 25));
  }
  throw Error(`The app server did not start within ${ms / 1000} seconds. See ${logFile()}.`);
}

/** How to run the server: the copy bundled in the .exe, or (from a checkout) this repository's own build. */
function serverCommand() {
  const bundled = app.isPackaged ? path.join(process.resourcesPath, "app-server") : path.join(__dirname, "app-server");
  if (app.isPackaged || process.env.GMOS_USE_BUNDLED === "1") {
    if (!fs.existsSync(path.join(bundled, "server.js"))) throw Error(`The bundled server is missing from ${bundled}.`);
    // Electron's own Node.js runs the server, so no separate Node.js install is needed.
    return { command: process.execPath, args: [path.join(bundled, "server.js")], cwd: bundled, env: { ELECTRON_RUN_AS_NODE: "1", PORT: String(port), HOSTNAME: "127.0.0.1" } };
  }
  const nextBin = path.join(repo, "node_modules", "next", "dist", "bin", "next");
  if (!fs.existsSync(nextBin)) throw Error(`Run "npm ci" in ${repo} first.`);
  if (!fs.existsSync(path.join(repo, ".next", "BUILD_ID"))) throw Error(`Run "npm run build" in ${repo} first.`);
  return { command: process.env.GMOS_NODE || "node", args: [nextBin, "start", "--port", String(port), "--hostname", "127.0.0.1"], cwd: repo, env: {} };
}

async function startServer() {
  port = await choosePort();
  // The server listens on 127.0.0.1 only. Pages use http://localhost:<port>, the origin Next.js gives requests, so
  // the app's same-origin checks match (the browser reaches 127.0.0.1 for "localhost").
  origin = `http://localhost:${port}`;
  const run = serverCommand();
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.mkdirSync(path.dirname(logFile()), { recursive: true });
  log = fs.createWriteStream(logFile(), { flags: "a" });
  log.write(`\n--- ${new Date().toISOString()} starting on ${origin} (127.0.0.1), data in ${dataDir()}\n`);

  const env = {
    ...process.env, ...run.env, NODE_ENV: "production", GMOS_LOCAL_MODE: "1", GMOS_DATA_DIR: dataDir(), GMOS_ORIGIN: origin,
    // Node.js keeps the server's compiled code here, so later starts skip compiling it again.
    NODE_COMPILE_CACHE: path.join(app.getPath("userData"), "compile-cache"),
    NEXT_TELEMETRY_DISABLED: "1",
  };
  server = spawn(run.command, run.args, { cwd: run.cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  mark("server started");
  server.stdout.pipe(log);
  server.stderr.pipe(log);
  server.on("error", error => { spawnError = error; log.write(`Could not start node: ${error.message}\n`); });
  server.on("exit", code => {
    log.write(`--- server exited with ${code}\n`);
    if (ready && !quitting) dialog.showErrorBox("Game Master OS stopped", `The app server stopped unexpectedly. See ${logFile()}.`);
  });
  await waitForServer(server);
  mark("server listening");
  ready = true;
}

/** Loads the other main pages once in the background, so the first visit to each doesn't wait for the server to load its code. */
async function warmUp() {
  for (const page of ["/maptable", "/encyclopedia", "/campaigns", "/forum", "/guide"]) {
    if (quitting) return;
    try { await (await fetch(`http://127.0.0.1:${port}${page}`, { redirect: "manual" })).arrayBuffer(); } catch { /* only a head start */ }
  }
}

const isOurs = url => { try { return new URL(url).origin === origin; } catch { return false; } };
function openOutside(url) {
  try { if (["https:", "http:", "mailto:"].includes(new URL(url).protocol)) shell.openExternal(url); } catch { /* ignore */ }
}

// Window size and place: remembered between runs (userData/window-state.json); the first run fills the screen.
const stateFile = () => path.join(app.getPath("userData"), "window-state.json");
function savedState() {
  try {
    const state = JSON.parse(fs.readFileSync(stateFile(), "utf8"));
    const { x, y, width, height } = state.bounds ?? {};
    if (![x, y, width, height].every(Number.isFinite)) return null;
    // Only reuse a place that is still mostly on a connected screen (monitors and scaling can change between runs).
    const area = screen.getDisplayMatching({ x, y, width, height }).workArea;
    const overlapW = Math.min(x + width, area.x + area.width) - Math.max(x, area.x);
    const overlapH = Math.min(y + height, area.y + area.height) - Math.max(y, area.y);
    if (overlapW < Math.min(width, area.width) * 0.5 || overlapH < Math.min(height, area.height) * 0.5) return null;
    return { bounds: { x, y, width: Math.min(width, area.width), height: Math.min(height, area.height) }, maximized: !!state.maximized };
  } catch { return null; }
}
function rememberState(win) {
  try {
    const state = { bounds: win.isMaximized() || win.isFullScreen() ? win.getNormalBounds() : win.getBounds(), maximized: win.isMaximized() };
    fs.writeFileSync(stateFile(), JSON.stringify(state));
  } catch { /* not important */ }
}

function createWindow(url = origin + "/") {
  const area = screen.getPrimaryDisplay().workArea;
  const saved = BrowserWindow.getAllWindows().length === 0 ? savedState() : null;
  // Never larger than the screen's usable area (a fixed 1440x900 window ran off the side on scaled laptop screens).
  const bounds = saved?.bounds ?? {
    width: Math.min(1440, area.width), height: Math.min(900, area.height),
    x: area.x + Math.max(0, Math.round((area.width - Math.min(1440, area.width)) / 2)),
    y: area.y + Math.max(0, Math.round((area.height - Math.min(900, area.height)) / 2)),
  };
  const win = new BrowserWindow({
    ...bounds, minWidth: Math.min(900, area.width), minHeight: Math.min(600, area.height),
    title: "Game Master OS", backgroundColor: "#111111", show: false,
    // bypassHeatCheck: Chromium keeps the compiled scripts from the first visit, not only after several.
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, v8CacheOptions: "bypassHeatCheck" },
  });
  if (saved ? saved.maximized : true) win.maximize();
  win.show();
  win.on("close", () => rememberState(win));
  // Pages from the app stay in the app (new tabs become new windows); every other link opens in your browser.
  win.webContents.setWindowOpenHandler(({ url: next }) => {
    if (isOurs(next)) { createWindow(next); return { action: "deny" }; }
    openOutside(next);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, next) => {
    if (!isOurs(next)) { event.preventDefault(); openOutside(next); }
  });
  win.loadURL(url);
  return win;
}

// Google Drive sync (desktop/drive-sync.cjs): only when the person clicks Sync now, never on its own.
let driveSync = null;
let googleAuth = null;
let syncWindow = null;
let syncing = false;
let signingIn = false;
// The Google sign-in is kept encrypted for this Windows user (safeStorage) where the system offers it.
const protect = text => safeStorage.isEncryptionAvailable() ? "ss:" + safeStorage.encryptString(text).toString("base64") : "b64:" + Buffer.from(text).toString("base64");
const unprotect = text => text.startsWith("ss:") ? safeStorage.decryptString(Buffer.from(text.slice(3), "base64")) : Buffer.from(text.slice(4), "base64").toString();
// A stand-in Google for trying the window from a checkout (never in the built app).
const testGoogle = !app.isPackaged && process.env.GMOS_TEST_GOOGLE ? JSON.parse(process.env.GMOS_TEST_GOOGLE) : null;
const openBrowser = url => testGoogle ? fetch(url) : shell.openExternal(url);
const google = () => googleAuth ??= new GoogleAuth({ file: path.join(app.getPath("userData"), "google-auth.json"), encrypt: protect, decrypt: unprotect, ...(testGoogle ? { endpoints: testGoogle } : {}) });
const sync = () => driveSync ??= new DriveSync({
  dataDir: dataDir(),
  stateFile: path.join(app.getPath("userData"), "drive-sync.json"),
  backupRoot: path.join(app.getPath("userData"), "sync-backups"),
  google: () => new GoogleDriveStore({ token: fresh => google().token(fresh), ...(testGoogle ? { api: testGoogle.api } : {}) }),
});

function openSyncWindow() {
  if (syncWindow && !syncWindow.isDestroyed()) { syncWindow.show(); syncWindow.focus(); return; }
  const parent = BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0];
  syncWindow = new BrowserWindow({
    width: 560, height: 700, minWidth: 440, minHeight: 480, parent, title: "Sync with Google Drive", backgroundColor: "#181c1b",
    autoHideMenuBar: true, show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: path.join(__dirname, "sync-window", "preload.cjs") },
  });
  syncWindow.setMenu(null);
  syncWindow.once("ready-to-show", () => syncWindow.show());
  syncWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  syncWindow.webContents.on("will-navigate", event => event.preventDefault());
  syncWindow.on("closed", () => { syncWindow = null; });
  syncWindow.loadFile(path.join(__dirname, "sync-window", "index.html"));
}

/** Only the sync window may call the sync handlers. */
function fromSyncWindow(event) {
  if (!syncWindow || syncWindow.isDestroyed() || event.sender !== syncWindow.webContents) throw Error("Not allowed.");
}

async function chooseSyncFolder() {
  const current = sync().state.data.folder;
  const result = await dialog.showOpenDialog(syncWindow && !syncWindow.isDestroyed() ? syncWindow : undefined, {
    title: "Choose a folder in your Google Drive", buttonLabel: "Use this folder",
    defaultPath: current || findMyDrive() || app.getPath("home"), properties: ["openDirectory", "createDirectory"],
  });
  if (result.canceled || !result.filePaths[0]) return false;
  sync().setFolder(result.filePaths[0]);
  return true;
}

function registerSyncHandlers() {
  ipcMain.handle("sync:status", event => {
    fromSyncWindow(event);
    const g = google();
    return {
      mode: sync().mode, folder: sync().folder, suggestion: findMyDrive(),
      google: { client: !!g.client, clientId: g.client?.clientId || "", signedIn: g.signedIn, account: g.account, signingIn },
    };
  });
  ipcMain.handle("sync:choose", event => { fromSyncWindow(event); return chooseSyncFolder(); });
  ipcMain.handle("sync:google-client", (event, client) => { fromSyncWindow(event); google().setClient(client); return true; });
  ipcMain.handle("sync:google-signin", async event => {
    fromSyncWindow(event);
    if (signingIn) throw Error("Sign-in is already open in your browser.");
    signingIn = true;
    try {
      await google().signIn(openBrowser);
      sync().use("google");
    } finally {
      signingIn = false;
      if (syncWindow && !syncWindow.isDestroyed()) { syncWindow.show(); syncWindow.focus(); }
    }
    return true;
  });
  ipcMain.handle("sync:google-signout", async event => { fromSyncWindow(event); await google().signOut(); return true; });
  ipcMain.handle("sync:check", event => { fromSyncWindow(event); return sync().check(); });
  ipcMain.handle("sync:run", async (event, choice) => {
    fromSyncWindow(event);
    if (![null, "local", "remote", "force-local", "force-remote"].includes(choice)) throw Error("Unknown choice.");
    if (syncing) throw Error("A sync is already running.");
    syncing = true;
    try {
      const result = await sync().run(choice);
      log?.write(`--- ${new Date().toISOString()} Google Drive sync: ${result.counts.upload} up, ${result.counts.download} down${result.backup ? `, backup in ${result.backup}` : ""}\n`);
      // Pages showing data that just changed under them reload (a stale save would be refused by its revision check anyway).
      if (result.counts.download) for (const win of BrowserWindow.getAllWindows()) if (win !== syncWindow && isOurs(win.webContents.getURL())) win.webContents.reload();
      return result;
    } catch (error) {
      log?.write(`--- ${new Date().toISOString()} Google Drive sync failed: ${error.message}\n`);
      throw error;
    } finally { syncing = false; }
  });
  ipcMain.handle("sync:open", (event, what) => {
    fromSyncWindow(event);
    const backups = path.join(app.getPath("userData"), "sync-backups");
    if (what === "install") return shell.openExternal("https://www.google.com/drive/download/");
    if (what === "cloud") return shell.openExternal("https://console.cloud.google.com/apis/credentials");
    if (what === "drive-api") return shell.openExternal("https://console.cloud.google.com/apis/library/drive.googleapis.com");
    if (what === "drive-web") return shell.openExternal("https://drive.google.com/drive/my-drive");
    if (what === "folder" && sync().folder) return shell.openPath(fs.existsSync(sync().folder) ? sync().folder : sync().state.data.folder);
    if (what === "backups") { fs.mkdirSync(backups, { recursive: true }); return shell.openPath(backups); }
    // A backup folder named by a sync result; only ones inside the backups folder.
    if (typeof what === "string" && what.startsWith("backup:")) {
      const target = path.resolve(what.slice(7));
      if (target.startsWith(path.resolve(backups) + path.sep)) return shell.openPath(target);
    }
    return "";
  });
}

function buildMenu() {
  const template = [
    {
      label: "File",
      submenu: [
        { label: "New window", accelerator: "CmdOrCtrl+N", click: () => createWindow() },
        { label: "Open data folder", click: () => shell.openPath(dataDir()) },
        { label: "Open server log", click: () => shell.openPath(logFile()) },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    { role: "editMenu" },
    {
      label: "Google Drive",
      submenu: [
        { label: "Sync now…", accelerator: "CmdOrCtrl+Shift+S", click: () => openSyncWindow() },
        { type: "separator" },
        { label: "Open sync backups", click: () => { const dir = path.join(app.getPath("userData"), "sync-backups"); fs.mkdirSync(dir, { recursive: true }); shell.openPath(dir); } },
      ],
    },
    {
      label: "View",
      submenu: [{ role: "reload" }, { role: "forceReload" }, { role: "toggleDevTools" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }],
    },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Shown at once while the server starts, so a double-click always shows something.
const SPLASH = "data:text/html;charset=utf-8," + encodeURIComponent(`<!doctype html><title>Game Master OS</title>
<body style="margin:0;height:100vh;display:grid;place-items:center;background:#181c1b;color:#ecf0ee;font:16px system-ui,sans-serif">
<div style="text-align:center"><div style="font:700 40px Georgia,serif">Game Master OS</div><p style="color:#a0afaa">Starting…</p></div></body>`);

function fail(error) {
  dialog.showErrorBox("Game Master OS could not start", error instanceof Error ? error.message : String(error));
  quitting = true;
  server?.kill();
  app.quit();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    const [win] = BrowserWindow.getAllWindows();
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  app.on("before-quit", () => { quitting = true; server?.kill(); });
  app.on("window-all-closed", () => app.quit());

  // The server starts now, while Electron is still getting ready, not after the window is up.
  const serverUp = startServer();
  serverUp.catch(() => { /* reported below, once a dialog can show */ });
  app.whenReady().then(async () => {
    mark("electron ready");
    registerSyncHandlers();
    buildMenu();
    const first = createWindow(SPLASH);
    mark("window shown");
    try { await serverUp; } catch (error) { fail(error); return; }
    const win = first.isDestroyed() ? createWindow() : first;
    const loaded = () => {
      if (!win.webContents.getURL().startsWith(origin)) return; // the splash
      win.webContents.off("did-finish-load", loaded);
      mark("page loaded");
      log?.write(`--- start-up: ${timings.join(", ")}\n`);
      void warmUp();
    };
    win.webContents.on("did-finish-load", loaded);
    if (win === first) win.loadURL(origin + "/");
  });
}
