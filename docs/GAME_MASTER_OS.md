# Game Master OS (offline desktop build)

Game Master OS is RPG Tools running on your own computer, in its own window, with no account and no internet
needed. It is built from this same repository, so every RPG Tools feature reaches it too. It is also the place to try
builds and setups before anything changes on the website: work for it lives on `claude/game-master-os` (and other
`claude/` branches), which Vercel never deploys, and only a reviewed merge to `main` changes the live app.

Plan: the core (this step) runs Maptable, the Wiki and the Forum offline, as a portable .exe with no installer. Next come an add-on system
(a manifest plus a documented add-on API, so add-ons can be written by an AI from a guide and a template), bridge
endpoints for scenes and tokens, and the Unreal Engine 3D map viewer as the first add-on.

## Get the .exe (Windows)

Every push to `claude/game-master-os` builds Game Master OS on GitHub (`.github/workflows/desktop.yml`; or run it by
hand from Actions › Game Master OS › Run workflow). Open the run under **Actions › Game Master OS** and download, at
the bottom, either:

- **GameMasterOS-Setup** (recommended): `GameMasterOS-Setup-<version>.exe`. Run it once. It installs for your Windows
  user only (no administrator needed) into `%LOCALAPPDATA%\Programs\Game Master OS`, adds Start menu and desktop
  shortcuts and opens the app. Running a newer setup updates it in place; uninstalling (Settings › Apps) keeps your data.
- **GameMasterOS-folder**: unzip it once and run `Game Master OS.exe` inside. Unzip it outside OneDrive, Dropbox and
  similar folders (for example `C:\Games`): a synced folder checks each of the app's thousands of files as it opens
  them, which makes every start slow.

The single-file portable .exe is no longer built by default (`npm run portable` in `desktop/` still makes one): it
unpacked itself (about 350 MB) on every start, so it always opened slowly.

Windows SmartScreen may warn that the app is unrecognised because it isn't code-signed; choose **More info › Run
anyway**. Your data is kept in `%APPDATA%\Game Master OS\data`, not beside the app, so a newer build opens the same
campaigns.

To build it yourself on Windows (PowerShell):

```powershell
npm ci
$env:GMOS_STANDALONE = "1"; npm run build; Remove-Item Env:GMOS_STANDALONE
node desktop/scripts/prepare-server.mjs
cd desktop
npm install
npm run exe      # the installer; npm run folder makes only the folder version
```

Both are written to `desktop/dist/` (the folder version in `desktop/dist/win-unpacked`).

## Run it from a checkout (Windows, macOS or Linux)

You need Node.js 22 and this repository checked out.

```sh
npm ci
npm run build
cd desktop
npm install
npm start
```

`npm start` opens the Game Master OS window. Run `npm run build` in the repository folder again after pulling new
changes. **File › Open data folder** shows where your data is kept; **File › Open server log** shows the server's output.

Optional settings, as environment variables before `npm start`:

| Variable | Default | Meaning |
|---|---|---|
| `GMOS_DATA_DIR` | `<app data>/Game Master OS/data` (on Windows `%APPDATA%\Game Master OS\data`) | Where campaigns, maps, pictures and settings are saved. Keep it out of OneDrive or Dropbox while the app is open. |
| `GMOS_OWNER_NAME` | `Game Master` | Your name in the app. |
| `GMOS_NODE` | `node` | The Node.js 22 program used to run the server. |

To move a campaign from the website, use **Download a backup** there and import the ZIP in Game Master OS (and the
other way round).

## Sync with Google Drive

Game Master OS can copy its data to a folder in your Google Drive and bring back changes made on another computer.
It never runs on its own: open **Google Drive › Sync now…** (Ctrl+Shift+S) and click **Sync now**. The website
doesn't have it. There are two ways to reach Drive; the choice is kept in `%APPDATA%\Game Master OS\drive-sync.json`.

**Sign in with Google** (recommended, `desktop/google-drive.cjs`). The app talks to the Drive API itself. It asks
only for the `drive.file` permission, so it sees only the files it made. Everything goes in a `Game Master OS sync`
folder in My Drive: `gmos-sync.json` and one file per distinct content, named by its SHA-256, so a sync uploads only
contents Drive doesn't have and afterwards moves contents no longer used to Drive's trash. Sign-in is Google's flow
for installed apps: the browser opens Google's page, Google sends it back to a one-time `http://127.0.0.1:<port>/`
address the app listens on, and the code is exchanged with PKCE for a refresh token, kept encrypted for the Windows
user (Electron `safeStorage`) in `%APPDATA%\Game Master OS\google-auth.json`. **Sign out of Google** revokes it.

The OAuth client is the person's own, made once in Google Cloud (the window has the steps): a project with the
Google Drive API turned on, the consent screen (External, with their address as a test user, or published), and an
OAuth client of type **Desktop app**, whose ID and secret are pasted into the window. While the app is in Testing,
Google ends its sign-ins after seven days; the window then asks to sign in again. Publishing it avoids that. Publishing needs a homepage and a privacy policy link on the consent screen's Branding page: the
website's `/privacy` page (`app/(tools)/privacy`) is that policy; keep it in step with what the app asks Google for.

**Google Drive for Desktop** (`FolderStore`). Pick a folder that Google's Drive app shows on the computer (usually
`G:\My Drive`); if it already holds other files (for example My Drive itself), a `Game Master OS sync` folder is made
inside it. It holds `data/` (the same `objects/` and `meta/` files as the app's data folder) and `gmos-sync.json`.

Either way, `gmos-sync.json` lists every file with its size and SHA-256, the computer that saved it, when, and the
earlier syncs it builds on. It is written last, after the files.


- Each sync compares, file by file, this computer's copy, Drive's copy and the copy both had at this computer's last
  sync. Changed only here: uploaded. Changed only on Drive: downloaded. Changed on both: a conflict, and the window
  asks which side's copies win, showing when each side last changed and on which computer. Changes on one side only
  still sync either way. More than ten deletions on one side, a first sync where both sides already differ, and a Drive
  copy that doesn't include this computer's last sync (another computer synced before Drive caught up, or the folder
  was emptied) also ask first, so an empty Drive folder never wipes the data here.
- Before a file here is replaced or deleted, it is copied to `%APPDATA%\Game Master OS\sync-backups\<date and time>`
  (the last ten syncs that replaced something are kept; **Google Drive › Open sync backups**). Drive keeps versions and
  a trash of its own for files replaced there.
- Downloads are checked against the manifest before anything changes: if Google Drive for Desktop hasn't finished
  bringing the newest files to this computer (or, signed in, another computer changed Drive mid-sync), the sync stops
  and says to try again. Each downloaded file is put in place under the same
  lock file the server uses for that key, and open pages reload afterwards (a save from an old page would be refused
  by its revision check anyway).
- **More options** has **Make Google Drive match this computer** and **Make this computer match Google Drive**.
- Sync one computer at a time and let Google Drive finish uploading before syncing on another. Settings the window
  keeps in its own browser storage (not campaign data) stay on each computer.

Code: `desktop/drive-sync.cjs` and `desktop/google-drive.cjs` (no Electron; tests in `tests/drive-sync.test.mjs` and
`tests/drive-sync-google.test.mjs`, against a stand-in Google in `tests/fake-google-drive.mjs`), the window in `desktop/sync-window/`,
and the menu and `sync:` handlers in `desktop/main.cjs` (only the sync window may call them).

## How it works

- `desktop/main.cjs` (Electron) picks a port (the same one as last time when it is free, see Start-up and speed), starts the server on `127.0.0.1` (in the .exe, the bundled Next.js standalone server in `resources/app-server`, run by Electron's own Node.js; from a checkout, `next start`) with `GMOS_LOCAL_MODE=1`,
  `GMOS_DATA_DIR` and `GMOS_ORIGIN=http://localhost:<port>`, waits for it, and opens the window. Pages from the app
  stay in the app; other links open in your browser. Electron is a dependency of `desktop/` only, so the website's
  install and build don't include it.
- `lib/local-mode.ts`: `localMode()` is true only with `GMOS_LOCAL_MODE=1` and never when `VERCEL` is set, so a
  deployment can't turn it on. In local mode `getAppUser()` returns one local owner (`local:owner`) without Supabase.
- `lib/local-bucket.ts`: `LocalBucket` implements the same storage contract as `S3Bucket` (`AppBucket` in
  `lib/storage-types.ts`). Objects are files under `<data>/objects/<key>`, content types under `<data>/meta/`. Each key
  segment is escaped so that keys stay distinct on case-insensitive file systems and avoid names Windows refuses.
  ETags are content hashes, and conditional writes (If-Match / If-None-Match) are checked under a lock file, so
  workspace revisions and conflict checks behave as they do on S3. `getBucket()` returns it in local mode.
- `app/api/local-storage`: serves `LocalBucket`'s signed download links (in place of S3 presigned GETs) and its signed
  upload forms (in place of S3 POST policies): exact key, type and size, five minutes, signed with a random key kept
  in `<data>/local-secret`. It answers 404 outside local mode.
- `lib/transfer-client.ts` and the MCP scripts accept an `http://` download link only from the same local origin.

## Start-up and speed

What makes it open fast (`desktop/main.cjs`):

- The window shows a "Starting…" splash at once, and the server is started before Electron has finished getting
  ready rather than after. The page loads as soon as the server's port answers (checked every 25 ms); Next.js holds
  requests that arrive while it finishes starting.
- The server keeps the same port between runs (38517 the first time, else any free port, remembered in
  `%APPDATA%\Game Master OS\port`). The window's caches are kept per address, so with a new port on every start the
  window downloaded and compiled all of the app's scripts again each time and forgot settings kept in the browser. The
  window also keeps compiled scripts from their first run (`v8CacheOptions: "bypassHeatCheck"`).
- The server's own compiled code is cached in `%APPDATA%\Game Master OS\compile-cache` (`NODE_COMPILE_CACHE`).
- Once the first page is up, the main pages (Maptable, Wiki, Campaigns, Forum, Guide) are loaded once in the background
  so the first visit to each doesn't wait for the server to load their code.
- Each start writes its timings to the server log (**File › Open server log**), for example
  `--- start-up: main script 30ms, server started 40ms, electron ready 90ms, window shown 115ms, server listening 330ms, page loaded 700ms`.

A fixed port is easier for a web page in another browser to guess than a new one each time, so in local mode the
server (`proxy.ts`, `lib/local-guard.ts`) answers only requests addressed to `localhost` or `127.0.0.1` at its own
port (a page that points its own domain at this computer, "DNS rebinding", is refused), and refuses requests from
other pages unless they carry an `Authorization` header, which the bridges (Foundry, Roll20) send with their key.

Maptable while playing: the board redraws on every frame of a pan, zoom or drag. It no longer re-renders the whole
editor around it on each frame (the export dialog reads the board's view from a ref), skips grid lines and tokens that
are off screen (`area` in `renderScene`; exports still draw everything), keeps the canvas's backing store between
frames, works out the fog layer's cache key once per change instead of every frame, and reuses one canvas while fog
is painted instead of making a map-sized one on every pointer move.

## What doesn't work offline yet

Discord, AI chat with API keys, Google Sheets links, GitHub sync, S3 extra pictures and anything that needs another
person (player links, co-GMs, forum members, invites) need the internet or an account on the website. They are still
in the app; most will fail with an error when used offline. Account settings (email, password, profile picture) are for
website accounts and don't apply to the local owner. A later step labels these.
