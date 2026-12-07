/*
 * A small stand-in for Google's sign-in and Drive v3 API, for tests/drive-sync-google.test.mjs. It answers only what
 * desktop/google-drive.cjs asks: files.list with simple queries (in pages of 3, to exercise paging), folder create,
 * multipart and resumable uploads, media updates, downloads, trashing, about, and the token endpoint.
 */
import http from 'node:http';
import { createHash } from 'node:crypto';

export async function fakeGoogle() {
  const files = new Map();
  const sessions = new Map();
  const codes = new Map(); // code -> code_challenge
  const refresh = new Set(), access = new Set();
  let n = 0;
  const calls = [];
  const create = (meta, data = Buffer.alloc(0)) => {
    const id = `f${++n}`;
    files.set(id, { id, name: meta.name, mimeType: meta.mimeType || 'application/octet-stream', parents: meta.parents || [], trashed: false, data, created: n });
    return files.get(id);
  };
  const body = req => new Promise(resolve => { const parts = []; req.on('data', c => parts.push(c)); req.on('end', () => resolve(Buffer.concat(parts))); });
  const send = (res, status, json, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(json === undefined ? '' : JSON.stringify(json)); };

  function matches(file, q) {
    for (const clause of q.split(' and ')) {
      let m;
      if ((m = clause.match(/^name = '(.*)'$/))) { if (file.name !== m[1].replace(/\\'/g, "'")) return false; }
      else if ((m = clause.match(/^mimeType = '(.*)'$/))) { if (file.mimeType !== m[1]) return false; }
      else if ((m = clause.match(/^'(.*)' in parents$/))) { if (!file.parents.includes(m[1])) return false; }
      else if (clause === 'trashed = false') { if (file.trashed) return false; }
      else throw Error('fake Drive: unknown query ' + clause);
    }
    return true;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const data = await body(req);
    calls.push(`${req.method} ${url.pathname}`);
    if (url.pathname === '/token') {
      const form = new URLSearchParams(data.toString());
      if (form.get('client_id') !== 'test-client.apps.googleusercontent.com' || form.get('client_secret') !== 'GOCSPX-secret') return send(res, 401, { error: 'invalid_client' });
      if (form.get('grant_type') === 'authorization_code') {
        const challenge = codes.get(form.get('code'));
        if (!challenge || createHash('sha256').update(form.get('code_verifier')).digest('base64url') !== challenge) return send(res, 400, { error: 'invalid_grant' });
        const r = `refresh-${++n}`, a = `access-${++n}`;
        refresh.add(r); access.add(a);
        return send(res, 200, { access_token: a, refresh_token: r, expires_in: 3600 });
      }
      if (!refresh.has(form.get('refresh_token'))) return send(res, 400, { error: 'invalid_grant' });
      const a = `access-${++n}`; access.add(a);
      return send(res, 200, { access_token: a, expires_in: 3600 });
    }
    if (url.pathname === '/revoke') { refresh.delete(url.searchParams.get('token')); return send(res, 200, {}); }
    if (url.pathname === '/auth') {
      // Google's sign-in page, already answered "Allow": straight back to the app with a code.
      const code = `code-${++n}`;
      codes.set(code, url.searchParams.get('code_challenge'));
      const back = new URL(url.searchParams.get('redirect_uri'));
      back.searchParams.set('code', code); back.searchParams.set('state', url.searchParams.get('state'));
      res.writeHead(302, { location: back.toString() }); return res.end();
    }
    if (url.pathname.startsWith('/session/')) {
      const meta = sessions.get(url.pathname);
      return send(res, 200, { id: create(meta, data).id });
    }
    if (!access.has((req.headers.authorization || '').replace(/^Bearer /, ''))) return send(res, 401, { error: { message: 'Invalid Credentials' } });
    if (url.pathname === '/drive/v3/about') return send(res, 200, { user: { emailAddress: 'dreams@example.com' } });
    if (url.pathname === '/drive/v3/files' && req.method === 'GET') {
      const found = [...files.values()].filter(f => matches(f, url.searchParams.get('q'))).sort((a, b) => a.created - b.created);
      const start = Number(url.searchParams.get('pageToken') || 0);
      const page = found.slice(start, start + 3);
      return send(res, 200, { files: page.map(f => ({ id: f.id, name: f.name })), ...(start + 3 < found.length ? { nextPageToken: String(start + 3) } : {}) });
    }
    if (url.pathname === '/drive/v3/files' && req.method === 'POST') {
      const meta = JSON.parse(data.toString());
      if (meta.parents?.[0] === 'root') meta.parents = ['root'];
      return send(res, 200, { id: create(meta).id });
    }
    let m;
    if ((m = url.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/))) {
      const file = files.get(m[1]);
      if (!file) return send(res, 404, { error: { message: 'File not found' } });
      if (req.method === 'GET' && url.searchParams.get('alt') === 'media') { res.writeHead(200); return res.end(file.data); }
      if (req.method === 'PATCH') { Object.assign(file, JSON.parse(data.toString())); return send(res, 200, { id: file.id }); }
    }
    if (url.pathname === '/upload/drive/v3/files' && url.searchParams.get('uploadType') === 'multipart') {
      const boundary = req.headers['content-type'].match(/boundary=(.+)$/)[1];
      const text = data.toString('latin1');
      const first = text.indexOf('\r\n\r\n') + 4;
      const metaEnd = text.indexOf(`\r\n--${boundary}`, first);
      const meta = JSON.parse(data.subarray(first, metaEnd).toString());
      const second = text.indexOf('\r\n\r\n', metaEnd) + 4;
      const end = text.lastIndexOf(`\r\n--${boundary}--`);
      return send(res, 200, { id: create(meta, data.subarray(second, end)).id });
    }
    if (url.pathname === '/upload/drive/v3/files' && url.searchParams.get('uploadType') === 'resumable') {
      const session = `/session/${++n}`;
      sessions.set(session, JSON.parse(data.toString()));
      return send(res, 200, {}, { location: `http://127.0.0.1:${server.address().port}${session}` });
    }
    if ((m = url.pathname.match(/^\/upload\/drive\/v3\/files\/([^/]+)$/)) && req.method === 'PATCH') {
      files.get(m[1]).data = data; return send(res, 200, { id: m[1] });
    }
    send(res, 404, { error: { message: 'fake Drive: no route ' + url.pathname } });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    files, calls, refresh, access,
    endpoints: { auth: `${base}/auth`, token: `${base}/token`, revoke: `${base}/revoke`, api: base },
    /** The "browser": follows Google's page back to the app's address, as a signed-in person clicking Allow would. */
    browser: async url => { await fetch(url); },
    close: () => new Promise(r => server.close(r)),
  };
}
