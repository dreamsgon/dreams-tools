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
 */
const { app, BrowserWindow, Menu, dialog, screen, shell } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

const repo = path.resolve(__dirname, "..");
let server = null;
let origin = "";
let quitting = false;
let ready = false;
let spawnError = null;

if (!app.requestSingleInstanceLock()) app.quit();

const dataDir = () => process.env.GMOS_DATA_DIR || path.join(app.getPath("userData"), "data");
const logFile = () => path.join(app.getPath("userData"), "logs", "server.log");

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function waitForServer(url, child, ms = 90_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (spawnError) throw Error(`Could not run node (${spawnError.message}). Install Node.js 22, or set GMOS_NODE to its path.`);
    if (child.exitCode !== null) throw Error(`The app server stopped (exit code ${child.exitCode}). See ${logFile()}.`);
    try {
      const response = await fetch(url, { redirect: "manual" });
      if (response.status < 500) return;
    } catch { /* not listening yet */ }
    await new Promise(r => setTimeout(r, 300));
  }
  throw Error(`The app server did not start within ${ms / 1000} seconds. See ${logFile()}.`);
}

/** How to run the server: the copy bundled in the .exe, or (from a checkout) this repository's own build. */
function serverCommand(port) {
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
  const port = await freePort();
  // The server listens on 127.0.0.1 only. Pages use http://localhost:<port>, the origin Next.js gives requests, so
  // the app's same-origin checks match (the browser reaches 127.0.0.1 for "localhost").
  origin = `http://localhost:${port}`;
  const probe = `http://127.0.0.1:${port}/`;
  const run = serverCommand(port);
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.mkdirSync(path.dirname(logFile()), { recursive: true });
  const log = fs.createWriteStream(logFile(), { flags: "a" });
  log.write(`\n--- ${new Date().toISOString()} starting on ${origin} (127.0.0.1), data in ${dataDir()}\n`);

  const env = { ...process.env, ...run.env, NODE_ENV: "production", GMOS_LOCAL_MODE: "1", GMOS_DATA_DIR: dataDir(), GMOS_ORIGIN: origin };
  server = spawn(run.command, run.args, { cwd: run.cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  server.stdout.pipe(log);
  server.stderr.pipe(log);
  server.on("error", error => { spawnError = error; log.write(`Could not start node: ${error.message}\n`); });
  server.on("exit", code => {
    log.write(`--- server exited with ${code}\n`);
    if (ready && !quitting) dialog.showErrorBox("Game Master OS stopped", `The app server stopped unexpectedly. See ${logFile()}.`);
  });
  await waitForServer(probe, server);
  ready = true;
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
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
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
      label: "View",
      submenu: [{ role: "reload" }, { role: "forceReload" }, { role: "toggleDevTools" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }],
    },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.on("second-instance", () => {
  const [win] = BrowserWindow.getAllWindows();
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});
app.on("before-quit", () => { quitting = true; server?.kill(); });
app.on("window-all-closed", () => app.quit());

// Shown at once while the server starts, so a double-click always shows something.
const SPLASH = "data:text/html;charset=utf-8," + encodeURIComponent(`<!doctype html><title>Game Master OS</title>
<body style="margin:0;height:100vh;display:grid;place-items:center;background:#181c1b;color:#ecf0ee;font:16px system-ui,sans-serif">
<div style="text-align:center"><div style="font:700 40px Georgia,serif">Game Master OS</div><p style="color:#a0afaa">Starting…</p></div></body>`);

app.whenReady().then(async () => {
  buildMenu();
  const first = createWindow(SPLASH);
  try {
    await startServer();
    if (!first.isDestroyed()) first.loadURL(origin + "/");
    else createWindow();
  } catch (error) {
    dialog.showErrorBox("Game Master OS could not start", error instanceof Error ? error.message : String(error));
    quitting = true;
    server?.kill();
    app.quit();
  }
});
