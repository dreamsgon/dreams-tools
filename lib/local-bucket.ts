/*
 * LocalBucket: the storage contract (lib/storage-types.ts) kept in a folder, for Game Master OS (lib/local-mode.ts).
 *
 * Objects live under <root>/objects/<key>, with their content type in <root>/meta/<key>.json. Keys keep the same
 * layout as in S3, so a folder reads like the bucket and a JSON backup from the website restores into it unchanged.
 * Each path segment is escaped so that every key maps to its own file on Windows, macOS and Linux alike (those
 * file systems may ignore letter case and refuse some characters and names).
 *
 * The ETag is a hash of the content, like S3's, and conditional writes (If-Match / If-None-Match) are checked under
 * a lock file, so the app's revision checks work as they do online. Download and upload links are signed with the
 * local secret and served by /api/local-storage.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { LocalConfig } from "./local-mode.ts";
import type { AppBucket, ObjectInfo, PutOptions, StoredObject, UploadForm } from "./storage-types.ts";

const LINK_SECONDS = 300;
const MAX_UPLOAD = 200_000_000;

export function checkKey(key: string) {
  if (!key || key.length > 1024 || key.startsWith("/") || /[\x00-\x1f\\]/.test(key) || key.split("/").some(p => !p || p === "." || p === ".."))
    throw Error("Invalid storage key.");
}

const hex = (c: string) => "%" + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0");
/** One key segment as a file name. Injective: "%" and "^" are always escaped, so escapes never collide with text. */
export function segmentName(segment: string) {
  let name = segment
    .replace(/[%^<>:"|?*]/g, hex)
    .replace(/[A-Z]/g, c => "^" + c.toLowerCase()); // case-insensitive file systems
  if (/[. ]$/.test(name)) name = name.slice(0, -1) + hex(name.slice(-1)); // Windows drops trailing dots and spaces
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/.test(name)) name = "%" + name; // Windows device names
  return name;
}

type Meta = { contentType: string };
type Cached = { mtimeMs: number; size: number; etag: string };
const etags = new Map<string, Cached>();

const sign = (secret: string, text: string) => createHmac("sha256", secret).update(text).digest("base64url");
const same = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export class LocalBucket implements AppBucket {
  readonly config: LocalConfig;
  constructor(config: LocalConfig) { this.config = config; }

  private paths(key: string) {
    checkKey(key);
    const parts = key.split("/").map(segmentName);
    return {
      file: path.join(this.config.root, "objects", ...parts),
      meta: path.join(this.config.root, "meta", ...parts) + ".json",
      lock: path.join(this.config.root, "locks", ...parts) + ".lock",
    };
  }

  private async etagOf(file: string): Promise<{ etag: string; size: number } | null> {
    let info;
    try { info = await stat(file); } catch { return null; }
    if (!info.isFile()) return null;
    const cached = etags.get(file);
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached;
    const bytes = await readFile(file);
    const etag = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
    etags.set(file, { mtimeMs: info.mtimeMs, size: bytes.byteLength, etag });
    return { etag, size: bytes.byteLength };
  }

  private async contentType(meta: string) {
    try { return (JSON.parse(await readFile(meta, "utf8")) as Meta).contentType || "application/octet-stream"; }
    catch { return "application/octet-stream"; }
  }

  async head(key: string): Promise<ObjectInfo | null> {
    const { file, meta } = this.paths(key);
    const found = await this.etagOf(file);
    if (!found) return null;
    return { etag: found.etag, size: found.size, httpMetadata: { contentType: await this.contentType(meta) } };
  }

  async get(key: string): Promise<StoredObject | null> {
    const { file, meta } = this.paths(key);
    let bytes: Buffer;
    try { bytes = await readFile(file); } catch { return null; }
    const etag = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
    const contentType = await this.contentType(meta);
    // A copy in a plain ArrayBuffer (Node may hand back a slice of a shared pool).
    const data = new Uint8Array(bytes.byteLength);
    data.set(bytes);
    return {
      etag, size: data.byteLength, httpMetadata: { contentType },
      body: new Blob([data]).stream(),
      json: async <T>() => JSON.parse(bytes.toString("utf8")) as T,
      arrayBuffer: async () => data.buffer.slice(0),
    };
  }

  /** Holds the key's lock file while `work` runs, so two writes to one key never interleave, even across processes. */
  private async locked<T>(lock: string, work: () => Promise<T>): Promise<T> {
    await mkdir(path.dirname(lock), { recursive: true });
    for (let tries = 0; ; tries++) {
      try {
        const handle = await open(lock, "wx");
        await handle.close();
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        const age = await stat(lock).then(s => Date.now() - s.mtimeMs).catch(() => 0);
        if (age > 30_000) { await rm(lock, { force: true }); continue; } // left by a crash
        if (tries > 500) throw Error("Storage is busy. Try again.");
        await sleep(10);
      }
    }
    try { return await work(); }
    finally { await rm(lock, { force: true }); }
  }

  async put(key: string, body: string | ArrayBuffer | Uint8Array, options: PutOptions = {}) {
    const { file, meta, lock } = this.paths(key);
    const bytes = typeof body === "string" ? Buffer.from(body, "utf8") : Buffer.from(body instanceof ArrayBuffer ? new Uint8Array(body) : body);
    const contentType = options.httpMetadata?.contentType || "application/json";
    return this.locked(lock, async () => {
      const current = await this.etagOf(file);
      const match = options.onlyIf?.etagMatches, noneMatch = options.onlyIf?.etagDoesNotMatch;
      // Never turn a failed condition into an unconditional write (same rule as S3Bucket).
      if (match && (!current || current.etag !== match.replace(/^"|"$/g, ""))) return null;
      if (noneMatch && current && (noneMatch === "*" || current.etag === noneMatch.replace(/^"|"$/g, ""))) return null;
      await mkdir(path.dirname(meta), { recursive: true });
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(meta, JSON.stringify({ contentType } satisfies Meta));
      // Written beside the lock (never inside objects/), then moved into place in one step.
      const temp = `${lock}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(temp, bytes);
      await rename(temp, file);
      const etag = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
      const info = await stat(file);
      etags.set(file, { mtimeMs: info.mtimeMs, size: bytes.byteLength, etag });
      return { etag };
    });
  }

  async delete(key: string) {
    const { file, meta } = this.paths(key);
    await rm(file, { force: true });
    await rm(meta, { force: true });
    etags.delete(file);
  }

  async signedGet(key: string, now = new Date()) {
    checkKey(key);
    const expires = String(Math.floor(now.getTime() / 1000) + LINK_SECONDS);
    const url = new URL("/api/local-storage", this.config.origin);
    url.searchParams.set("k", key);
    url.searchParams.set("e", expires);
    url.searchParams.set("s", sign(this.config.secret, `get\n${key}\n${expires}`));
    return url.toString();
  }

  /** Checks a signed download link's parameters and returns the key it names, or null. */
  readLink(params: URLSearchParams, now = new Date()) {
    const key = params.get("k") || "", expires = params.get("e") || "", signature = params.get("s") || "";
    if (!/^\d{1,12}$/.test(expires) || Number(expires) < now.getTime() / 1000) return null;
    if (!same(signature, sign(this.config.secret, `get\n${key}\n${expires}`))) return null;
    try { checkKey(key); } catch { return null; }
    return key;
  }

  uploadForm(key: string, contentType: string, size: number, now = new Date()): UploadForm {
    checkKey(key);
    if (!Number.isSafeInteger(size) || size < 1 || size > MAX_UPLOAD) throw Error("Invalid upload size.");
    const policy = Buffer.from(JSON.stringify({ key, contentType, size, expires: Math.floor(now.getTime() / 1000) + LINK_SECONDS })).toString("base64url");
    return {
      url: new URL("/api/local-storage", this.config.origin).toString(),
      fields: { key, "Content-Type": contentType, policy, signature: sign(this.config.secret, `put\n${policy}`) },
    };
  }

  /** Checks an upload form's fields and returns what it allows, or null. The bytes must then match `size` exactly. */
  readUpload(fields: { policy?: unknown; signature?: unknown }, now = new Date()) {
    if (typeof fields.policy !== "string" || typeof fields.signature !== "string") return null;
    if (!same(fields.signature, sign(this.config.secret, `put\n${fields.policy}`))) return null;
    let p: { key?: unknown; contentType?: unknown; size?: unknown; expires?: unknown };
    try { p = JSON.parse(Buffer.from(fields.policy, "base64url").toString("utf8")); } catch { return null; }
    if (typeof p.key !== "string" || typeof p.contentType !== "string" || typeof p.size !== "number" || typeof p.expires !== "number") return null;
    if (p.expires < now.getTime() / 1000) return null;
    try { checkKey(p.key); } catch { return null; }
    return { key: p.key, contentType: p.contentType, size: p.size };
  }
}
