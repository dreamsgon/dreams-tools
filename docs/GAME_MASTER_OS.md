# Game Master OS (offline desktop build)

Game Master OS is RPG Tools running on your own computer, in its own window, with no account and no internet
needed. It is built from this same repository, so every RPG Tools feature reaches it too. It is also the place to try
builds and setups before anything changes on the website: work for it lives on `claude/game-master-os` (and other
`claude/` branches), which Vercel never deploys, and only a reviewed merge to `main` changes the live app.

Plan: the core (this step) runs Maptable, the Wiki and the Forum offline. Next come an installer, an add-on system
(a manifest plus a documented add-on API, so add-ons can be written by an AI from a guide and a template), bridge
endpoints for scenes and tokens, and the Unreal Engine 3D map viewer as the first add-on.

## Run it (Windows, macOS or Linux)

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

## How it works

- `desktop/main.cjs` (Electron) picks a free port, starts `next start` on `127.0.0.1` with `GMOS_LOCAL_MODE=1`,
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

## What doesn't work offline yet

Discord, AI chat with API keys, Google Sheets links, GitHub sync, S3 extra pictures and anything that needs another
person (player links, co-GMs, forum members, invites) need the internet or an account on the website. They are still
in the app; most will fail with an error when used offline. Account settings (email, password, profile picture) are for
website accounts and don't apply to the local owner. Step 2 labels these and adds a Windows installer.
