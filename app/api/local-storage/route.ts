/*
 * Game Master OS only (lib/local-mode.ts): serves the signed download and upload links that LocalBucket hands out
 * in place of S3's presigned GETs and POST policies. On the website this route answers 404 and touches nothing.
 */
import { LocalBucket } from "@/lib/local-bucket";
import { localConfig, localMode } from "@/lib/local-mode";

const notFound = () => new Response("Not found", { status: 404 });
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };

export async function GET(request: Request) {
  if (!localMode()) return notFound();
  const bucket = new LocalBucket(localConfig());
  const key = bucket.readLink(new URL(request.url).searchParams);
  if (!key) return new Response("Link expired or invalid.", { status: 403, headers });
  const object = await bucket.get(key);
  if (!object) return notFound();
  return new Response(object.body, { headers: { ...headers, "Content-Type": object.httpMetadata.contentType, "Content-Length": String(object.size), ETag: `"${object.etag}"` } });
}

export async function POST(request: Request) {
  if (!localMode()) return notFound();
  const bucket = new LocalBucket(localConfig());
  let form: FormData;
  try { form = await request.formData(); } catch { return new Response("Invalid upload.", { status: 400, headers }); }
  const allowed = bucket.readUpload({ policy: form.get("policy"), signature: form.get("signature") });
  if (!allowed) return new Response("Upload expired or invalid.", { status: 403, headers });
  const file = form.get("file");
  if (!(file instanceof Blob) || form.get("key") !== allowed.key || form.get("Content-Type") !== allowed.contentType)
    return new Response("Upload does not match its form.", { status: 400, headers });
  // Same rule as the S3 policy's content-length-range: exactly the size that was asked for.
  if (file.size !== allowed.size) return new Response("Upload size does not match.", { status: 400, headers });
  await bucket.put(allowed.key, new Uint8Array(await file.arrayBuffer()), { httpMetadata: { contentType: allowed.contentType } });
  return new Response(null, { status: 204, headers });
}
