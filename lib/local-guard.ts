/*
 * Game Master OS (docs/GAME_MASTER_OS.md): which requests the local server answers.
 *
 * In local mode every request is the one local owner, with no sign-in. The desktop shell keeps the same port between
 * runs (so the window's caches and saved settings survive a restart), which also makes the address easy for a web page
 * in another browser to guess. This turns such requests away:
 *
 * - Host must be the app's own address (localhost or 127.0.0.1 at its port). A page that points its own domain name at
 *   127.0.0.1 (DNS rebinding) sends its own name as Host, so it can't read the owner's data.
 * - A request from another page (an Origin that isn't the app's) is refused unless it carries an Authorization header.
 *   The bridges (Foundry, Roll20) call from their table's page with a key in that header and are checked by their
 *   key as on the website; a page without a key can't send the header without the server agreeing first (CORS).
 *
 * Off local mode it lets everything through: the website is unchanged.
 */
export type GuardRequest = { method: string; host: string | null; origin: string | null; authorization: string | null };

export function localRequestRefusal(request: GuardRequest, env: Record<string, string | undefined> = process.env): string | null {
  if (env.GMOS_LOCAL_MODE !== "1" || env.VERCEL) return null;
  let own: URL;
  try { own = new URL(env.GMOS_ORIGIN || ""); } catch { return null; }
  const port = own.port || "80";
  const hosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
  if (port === "80") { hosts.add("localhost"); hosts.add("127.0.0.1"); }
  if (!request.host || !hosts.has(request.host.toLowerCase())) return "This address isn't Game Master OS.";
  if (request.method === "OPTIONS" || request.authorization) return null;
  if (request.origin && request.origin !== "null") {
    let from: string;
    try { from = new URL(request.origin).host.toLowerCase(); } catch { return "Requests from other pages aren't allowed."; }
    if (!hosts.has(from)) return "Requests from other pages aren't allowed.";
  } else if (request.origin === "null") return "Requests from other pages aren't allowed.";
  return null;
}
