/*
 * Copies the self-contained RPG Tools server into desktop/app-server for packaging (docs/GAME_MASTER_OS.md).
 * Run after `GMOS_STANDALONE=1 npm run build` in the repository folder:
 *
 *   node desktop/scripts/prepare-server.mjs
 *
 * Next.js's standalone output holds server.js and only the node_modules it needs; the static files and public/
 * have to be copied beside it.
 */
import { cpSync, existsSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repo = path.resolve(desktop, "..");
const standalone = path.join(repo, ".next", "standalone");
const out = path.join(desktop, "app-server");

if (!existsSync(path.join(standalone, "server.js")))
  throw Error("No standalone build found. Run the build with GMOS_STANDALONE=1 first (see docs/GAME_MASTER_OS.md).");

rmSync(out, { recursive: true, force: true });
cpSync(standalone, out, { recursive: true, verbatimSymlinks: true });
cpSync(path.join(repo, ".next", "static"), path.join(out, ".next", "static"), { recursive: true });
if (existsSync(path.join(repo, "public"))) cpSync(path.join(repo, "public"), path.join(out, "public"), { recursive: true });
// Never ship local secrets that a developer's .env files may have put into the build folder.
for (const name of [".env", ".env.local", ".env.production", ".env.production.local"]) rmSync(path.join(out, name), { force: true });
console.log(`Server ready in ${out}`);
