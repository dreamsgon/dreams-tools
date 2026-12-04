/*
 * Game Master OS: the offline desktop build of RPG Tools (docs/GAME_MASTER_OS.md).
 *
 * Local mode is switched on only by the desktop shell (desktop/main.cjs), which starts this server on 127.0.0.1 with
 * GMOS_LOCAL_MODE=1. It is never on in a Vercel deployment: `VERCEL` is set there, and localMode() then refuses.
 * In local mode there is one owner (the person at the computer), no Supabase sign-in, and storage is a folder.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const LOCAL_OWNER_ID = "local:owner";

export function localMode(env: NodeJS.ProcessEnv = process.env) {
  return env.GMOS_LOCAL_MODE === "1" && !env.VERCEL;
}

export type LocalConfig = { root: string; origin: string; secret: string };

const secrets = new Map<string, string>();
/** A random key kept in the data folder (outside the stored objects) that signs local download and upload links. */
function localSecret(root: string) {
  const known = secrets.get(root);
  if (known) return known;
  const file = path.join(root, "local-secret");
  let secret = "";
  try { secret = readFileSync(file, "utf8").trim(); } catch { /* first run */ }
  if (!/^[a-f0-9]{64}$/.test(secret)) {
    mkdirSync(root, { recursive: true });
    secret = randomBytes(32).toString("hex");
    try { writeFileSync(file, secret, { flag: "wx", mode: 0o600 }); }
    catch { secret = readFileSync(file, "utf8").trim(); } // another request wrote it first
  }
  secrets.set(root, secret);
  return secret;
}

export function localConfig(env: NodeJS.ProcessEnv = process.env): LocalConfig {
  if (!localMode(env)) throw Error("Local mode is off.");
  const root = env.GMOS_DATA_DIR;
  if (!root || !path.isAbsolute(root)) throw Error("GMOS_DATA_DIR must be an absolute folder path.");
  // The address pages are opened at. Next.js gives requests a localhost origin, so the desktop shell uses
  // http://localhost:<port> while the server listens on 127.0.0.1 only.
  const origin = new URL(env.GMOS_ORIGIN || "http://localhost:5173");
  if (origin.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(origin.hostname) || origin.username || origin.password)
    throw Error("GMOS_ORIGIN must be a local http://localhost or http://127.0.0.1 address.");
  return { root, origin: origin.origin, secret: localSecret(root) };
}

/** The one person using Game Master OS. Same shape as a signed-in user from lib/app-user.ts. */
export function localUser(env: NodeJS.ProcessEnv = process.env) {
  const name = (env.GMOS_OWNER_NAME || "").trim().slice(0, 80) || "Game Master";
  return {
    userId: LOCAL_OWNER_ID, email: "", displayName: name, provider: "local" as const, username: "",
    avatar: "", pendingEmail: "", webpUploads: true,
  };
}
