/*
 * Sign in with Google, and Google Drive as a sync store, for Game Master OS's Google Drive sync (drive-sync.cjs,
 * docs/GAME_MASTER_OS.md "Sync with Google Drive"). Needs only Node.js; desktop/main.cjs supplies the browser opener and
 * the encryption for the saved sign-in. Tested against a stand-in Google in tests/drive-sync-google.test.mjs.
 *
 * Sign-in is Google's flow for installed apps: the system browser opens Google's sign-in page, Google sends the
 * browser back to a one-time address on 127.0.0.1 that this app listens on, and the code it brings is exchanged (with
 * PKCE) for a refresh token. The OAuth client (ID and secret) is the person's own, made once in Google Cloud.
 * The only permission asked for is drive.file: the app sees only the files it made in Drive, nothing else there.
 *
 * In Drive, everything sits in one "Game Master OS sync" folder in My Drive: gmos-sync.json (the manifest, the same as
 * in a synced folder) and one file per distinct content, named by its SHA-256. A sync uploads only contents Drive
 * doesn't have yet, and afterwards moves contents the new manifest no longer names to Drive's trash.
 */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomBytes } = require("node:crypto");
const { SyncError, MANIFEST, parseManifest } = require("./drive-sync.cjs");

const SCOPE = "https://www.googleapis.com/auth/drive.file";
const GOOGLE = {
  auth: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  revoke: "https://oauth2.googleapis.com/revoke",
  api: "https://www.googleapis.com",
};
const FOLDER_NAME = "Game Master OS sync";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const SIMPLE_LIMIT = 5 * 1024 * 1024; // larger files go up as resumable uploads
const BLOB = /^[0-9a-f]{64}$/;

/** Checks an OAuth client the person pasted in: a Desktop app client from Google Cloud. */
function checkClient(client) {
  const clientId = String(client?.clientId || "").trim(), clientSecret = String(client?.clientSecret || "").trim();
  if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId)) throw new SyncError("client", "The Client ID should end in .apps.googleusercontent.com. Copy it again from Google Cloud.");
  if (!clientSecret || /\s/.test(clientSecret)) throw new SyncError("client", "Paste the Client secret too (it usually starts with GOCSPX-).");
  return { clientId, clientSecret };
}

const page = text => `<!doctype html><meta charset="utf-8"><title>Game Master OS</title><body style="margin:0;height:100vh;display:grid;place-items:center;background:#181c1b;color:#ecf0ee;font:16px system-ui,sans-serif"><div style="text-align:center;max-width:460px"><div style="font:700 28px Georgia,serif;margin-bottom:10px">Game Master OS</div><p>${text}</p></div>`;

async function googleError(response, what) {
  let detail = "";
  try { const body = await response.json(); detail = body.error_description || body.error?.message || body.error || ""; } catch { /* not JSON */ }
  return `${what} (${response.status}${detail ? `: ${detail}` : ""})`;
}

/**
 * Google's sign-in for installed apps. Opens the browser at Google's page, waits up to five minutes for Google to send
 * it back to http://127.0.0.1:<port>/, and exchanges the code. Returns Google's tokens (with a refresh token).
 */
async function signInWithGoogle({ client, openExternal, fetch = globalThis.fetch, endpoints = GOOGLE, timeoutMs = 300_000 }) {
  const { clientId, clientSecret } = checkClient(client);
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(16).toString("hex");
  const server = http.createServer();
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const redirect = `http://127.0.0.1:${server.address().port}/`;
  try {
    const code = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new SyncError("signin-timeout", "Google sign-in wasn't finished within five minutes. Click Sign in with Google to try again.")), timeoutMs);
      server.on("request", (req, res) => {
        const url = new URL(req.url, redirect);
        if (url.pathname !== "/") { res.writeHead(404).end(); return; }
        if (url.searchParams.get("state") !== state) { res.writeHead(400, { "content-type": "text/html; charset=utf-8" }).end(page("This sign-in link is out of date. Start again from Game Master OS.")); return; }
        clearTimeout(timer);
        const error = url.searchParams.get("error");
        if (error) {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page("Sign-in was cancelled. You can close this tab."));
          reject(new SyncError("signin-cancelled", error === "access_denied" ? "Google sign-in was cancelled." : `Google sign-in failed (${error}).`));
          return;
        }
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page("Signed in. You can close this tab and go back to Game Master OS."));
        resolve(url.searchParams.get("code") || "");
      });
      const auth = new URL(endpoints.auth);
      for (const [k, v] of Object.entries({
        client_id: clientId, redirect_uri: redirect, response_type: "code", scope: SCOPE, state,
        code_challenge: challenge, code_challenge_method: "S256", access_type: "offline", prompt: "consent",
      })) auth.searchParams.set(k, v);
      Promise.resolve(openExternal(auth.toString())).catch(reject);
    });
    const response = await fetch(endpoints.token, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirect, grant_type: "authorization_code", code_verifier: verifier }),
    });
    if (!response.ok) throw new SyncError("signin-failed", await googleError(response, "Google didn't accept the sign-in"));
    const tokens = await response.json();
    if (!tokens.refresh_token) throw new SyncError("signin-failed", "Google didn't give the app a lasting sign-in. Try Sign in with Google again.");
    return tokens;
  } finally {
    server.close();
  }
}

/**
 * The saved sign-in: the OAuth client and the refresh token (encrypted with `encrypt`/`decrypt`, Electron's
 * safeStorage, which ties it to this Windows user), in one file beside the data folder. Hands out access tokens.
 */
class GoogleAuth {
  constructor({ file, encrypt = s => Buffer.from(s).toString("base64"), decrypt = s => Buffer.from(s, "base64").toString(), fetch = globalThis.fetch, endpoints = GOOGLE }) {
    Object.assign(this, { file, encrypt, decrypt, fetch, endpoints });
    this.access = null; // { token, expires }
    try { this.saved = JSON.parse(fs.readFileSync(file, "utf8")); } catch { this.saved = {}; }
  }
  write() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file + ".tmp", JSON.stringify(this.saved), { mode: 0o600 });
    fs.renameSync(this.file + ".tmp", this.file);
  }
  get client() { return this.saved.client || null; }
  get signedIn() { return !!this.saved.refresh; }
  get account() { return this.saved.account || ""; }

  setClient(client) {
    const checked = checkClient(client);
    if (this.saved.client?.clientId !== checked.clientId) { delete this.saved.refresh; delete this.saved.account; this.access = null; }
    this.saved.client = checked;
    this.write();
  }

  async signIn(openExternal) {
    if (!this.client) throw new SyncError("client", "Add the app's Google sign-in details first.");
    const tokens = await signInWithGoogle({ client: this.client, openExternal, fetch: this.fetch, endpoints: this.endpoints });
    this.saved.refresh = this.encrypt(tokens.refresh_token);
    this.access = { token: tokens.access_token, expires: Date.now() + (tokens.expires_in || 3600) * 1000 };
    this.write();
    try {
      const about = await new GoogleDriveStore({ token: fresh => this.token(fresh), fetch: this.fetch, api: this.endpoints.api }).about();
      this.saved.account = about.user?.emailAddress || about.user?.displayName || "";
      this.write();
    } catch { /* the name is only shown */ }
  }

  /** A current access token; `fresh` asks Google for a new one even if this one hasn't expired. */
  async token(fresh = false) {
    if (!fresh && this.access && this.access.expires > Date.now() + 60_000) return this.access.token;
    if (!this.signedIn || !this.client) throw new SyncError("signed-out", "Sign in with Google first.");
    const response = await this.fetch(this.endpoints.token, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: this.client.clientId, client_secret: this.client.clientSecret, refresh_token: this.decrypt(this.saved.refresh), grant_type: "refresh_token" }),
    });
    if (response.status === 400 || response.status === 401) {
      // invalid_grant: signed out at Google, the password changed, or (an app still in Testing) a week went by.
      delete this.saved.refresh; this.access = null; this.write();
      throw new SyncError("signed-out", "Your Google sign-in has expired. Click Sign in with Google again.");
    }
    if (!response.ok) throw new SyncError("google", await googleError(response, "Couldn't reach Google"));
    const tokens = await response.json();
    this.access = { token: tokens.access_token, expires: Date.now() + (tokens.expires_in || 3600) * 1000 };
    return this.access.token;
  }

  async signOut() {
    const refresh = this.saved.refresh ? this.decrypt(this.saved.refresh) : "";
    delete this.saved.refresh; delete this.saved.account; this.access = null;
    this.write();
    if (refresh) try { await this.fetch(`${this.endpoints.revoke}?token=${encodeURIComponent(refresh)}`, { method: "POST" }); } catch { /* signed out here either way */ }
  }
}

/** Google Drive through its API, as a sync store for drive-sync.cjs (see the top of this file). One per sync. */
class GoogleDriveStore {
  constructor({ token, fetch = globalThis.fetch, api = GOOGLE.api, folderName = FOLDER_NAME }) {
    Object.assign(this, { tokenFor: token, fetch, api, folderName });
    this.parallel = 4;
    this.notReady = "Google Drive's copy changed while this sync was reading it (another computer may be syncing). Click Sync now again.";
    this.blobs = null; // content hash -> file id
    this.pending = new Map();
  }

  async call(method, url, { body, headers = {}, json, expect = "json" } = {}) {
    for (let attempt = 0; ; attempt++) {
      const token = await this.tokenFor(attempt > 0 && this.lastStatus === 401);
      let response;
      try {
        response = await this.fetch(url.startsWith("http") ? url : this.api + url, {
          method, headers: { authorization: `Bearer ${token}`, ...(json !== undefined ? { "content-type": "application/json; charset=UTF-8" } : {}), ...headers },
          body: json !== undefined ? JSON.stringify(json) : body,
        });
      } catch (e) {
        if (attempt < 3) { await new Promise(r => setTimeout(r, 500 * 2 ** attempt)); continue; }
        throw new SyncError("offline", `Couldn't reach Google Drive. Check the internet connection. (${e.message})`);
      }
      this.lastStatus = response.status;
      if (response.ok) {
        if (expect === "bytes") return Buffer.from(await response.arrayBuffer());
        if (expect === "response") return response;
        const text = await response.text();
        return text ? JSON.parse(text) : {};
      }
      if ((response.status === 401 && attempt === 0) || ((response.status === 429 || response.status >= 500) && attempt < 4)) {
        await new Promise(r => setTimeout(r, response.status === 401 ? 0 : 500 * 2 ** attempt));
        continue;
      }
      let reason = "", message = "";
      try { const e = (await response.json()).error; reason = e?.errors?.[0]?.reason || e?.status || ""; message = e?.message || ""; } catch { /* not JSON */ }
      if (/accessNotConfigured|SERVICE_DISABLED/i.test(reason + message)) throw new SyncError("api-off", "The Google Drive API is turned off in your Google Cloud project. Turn it on (APIs & Services › Library › Google Drive API › Enable), wait a minute, and try again.");
      if (/storageQuotaExceeded/i.test(reason)) throw new SyncError("drive-full", "Your Google Drive is full.");
      throw new SyncError("google", `Google Drive refused the request (${response.status}${message ? `: ${message}` : ""}).`);
    }
  }

  async list(q, fields = "id,name") {
    const out = [];
    let pageToken = "";
    do {
      const params = new URLSearchParams({ q, fields: `nextPageToken,files(${fields})`, pageSize: "1000", spaces: "drive", orderBy: "createdTime" });
      if (pageToken) params.set("pageToken", pageToken);
      const page = await this.call("GET", `/drive/v3/files?${params}`);
      out.push(...(page.files || []));
      pageToken = page.nextPageToken || "";
    } while (pageToken);
    return out;
  }

  /** Finds (or makes) the sync folder and lists the contents already in it. */
  async init() {
    if (this.blobs) return;
    const quote = s => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
    const found = await this.list(`name = '${quote(this.folderName)}' and mimeType = '${FOLDER_MIME}' and 'root' in parents and trashed = false`);
    this.folderId = found[0]?.id || (await this.call("POST", "/drive/v3/files?fields=id", { json: { name: this.folderName, mimeType: FOLDER_MIME, parents: ["root"] } })).id;
    const blobs = new Map();
    for (const file of await this.list(`'${this.folderId}' in parents and trashed = false`)) if (BLOB.test(file.name) && !blobs.has(file.name)) blobs.set(file.name, file.id);
    this.blobs = blobs;
  }

  async readManifest() {
    await this.init();
    const [file] = await this.list(`name = '${MANIFEST}' and '${this.folderId}' in parents and trashed = false`);
    this.manifestId = file?.id || "";
    if (!file) return null;
    return parseManifest((await this.call("GET", `/drive/v3/files/${file.id}?alt=media`, { expect: "bytes" })).toString("utf8"));
  }

  async get(_rel, entry) {
    await this.init();
    const id = this.blobs.get(entry.hash);
    if (!id) return null;
    try { return await this.call("GET", `/drive/v3/files/${id}?alt=media`, { expect: "bytes" }); }
    catch (e) { if (/\(404/.test(e.message)) return null; throw e; }
  }

  async upload(name, bytes, existingId = "") {
    if (existingId) return this.call("PATCH", `/upload/drive/v3/files/${existingId}?uploadType=media&fields=id`, { body: bytes, headers: { "content-type": "application/octet-stream" } });
    const meta = { name, parents: [this.folderId] };
    if (bytes.byteLength <= SIMPLE_LIMIT) {
      const boundary = "gmos" + randomBytes(12).toString("hex");
      const body = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`),
        bytes, Buffer.from(`\r\n--${boundary}--`),
      ]);
      return this.call("POST", "/upload/drive/v3/files?uploadType=multipart&fields=id", { body, headers: { "content-type": `multipart/related; boundary=${boundary}` } });
    }
    const start = await this.call("POST", "/upload/drive/v3/files?uploadType=resumable&fields=id", { json: meta, headers: { "x-upload-content-type": "application/octet-stream", "x-upload-content-length": String(bytes.byteLength) }, expect: "response" });
    const session = start.headers.get("location");
    if (!session) throw new SyncError("google", "Google Drive didn't start the upload.");
    return this.call("PUT", session, { body: bytes, headers: { "content-type": "application/octet-stream" } });
  }

  /** Uploads a content Drive doesn't have yet (many files share one content, such as the content-type files). */
  async put(_rel, bytes, entry) {
    await this.init();
    if (this.blobs.has(entry.hash)) return;
    if (!this.pending.has(entry.hash)) this.pending.set(entry.hash, this.upload(entry.hash, bytes).then(file => { this.blobs.set(entry.hash, file.id); }));
    await this.pending.get(entry.hash);
  }

  async remove() { /* contents no longer named are trashed in finish() */ }

  async writeManifest(manifest) {
    await this.init();
    const bytes = Buffer.from(JSON.stringify(manifest));
    const file = await this.upload(MANIFEST, bytes, this.manifestId);
    this.manifestId = file.id || this.manifestId;
  }

  /** Moves contents the new manifest doesn't name to Drive's trash (kept there 30 days). */
  async finish(manifest) {
    const named = new Set(Object.values(manifest.files).map(f => f.hash));
    const unused = [...this.blobs].filter(([hash]) => !named.has(hash));
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(this.parallel, unused.length) }, async () => {
      while (next < unused.length) {
        const [hash, id] = unused[next++];
        await this.call("PATCH", `/drive/v3/files/${id}?fields=id`, { json: { trashed: true } });
        this.blobs.delete(hash);
      }
    }));
  }

  about() { return this.call("GET", "/drive/v3/about?fields=user(emailAddress,displayName)"); }
}

module.exports = { GoogleAuth, GoogleDriveStore, signInWithGoogle, checkClient, SCOPE, FOLDER_NAME, GOOGLE };
