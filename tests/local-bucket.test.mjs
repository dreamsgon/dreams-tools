import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { LocalBucket, segmentName } from '../lib/local-bucket.ts';
import { localConfig, localMode, localUser, LOCAL_OWNER_ID } from '../lib/local-mode.ts';
import { saveWorkspace, loadWorkspace } from '../lib/workspace-storage.ts';
import { createTransfer, readTransfer } from '../lib/transfers.ts';
import { initialWorkspace } from '../lib/model.ts';

async function local() {
  const root = await mkdtemp(path.join(tmpdir(), 'gmos-'));
  const env = { GMOS_LOCAL_MODE: '1', GMOS_DATA_DIR: root, GMOS_ORIGIN: 'http://127.0.0.1:4321' };
  return { root, env, bucket: new LocalBucket(localConfig(env)), done: () => rm(root, { recursive: true, force: true }) };
}

test('local mode is only on when the desktop shell asks, and never on Vercel', () => {
  assert.equal(localMode({}), false);
  assert.equal(localMode({ GMOS_LOCAL_MODE: '1' }), true);
  assert.equal(localMode({ GMOS_LOCAL_MODE: '1', VERCEL: '1' }), false);
  assert.throws(() => localConfig({ GMOS_LOCAL_MODE: '1', VERCEL: '1', GMOS_DATA_DIR: '/tmp/x' }), /Local mode is off/);
  assert.throws(() => localConfig({ GMOS_LOCAL_MODE: '1', GMOS_DATA_DIR: 'relative/path' }), /absolute/);
  assert.throws(() => localConfig({ GMOS_LOCAL_MODE: '1', GMOS_DATA_DIR: '/tmp/x', GMOS_ORIGIN: 'https://example.com' }), /127\.0\.0\.1/);
  assert.equal(localUser({}).userId, LOCAL_OWNER_ID);
  assert.equal(localUser({ GMOS_OWNER_NAME: '  Dreams ' }).displayName, 'Dreams');
});

test('put, get, head and delete round-trip with content type and a content ETag', async () => {
  const { bucket, done } = await local();
  try {
    assert.equal(await bucket.get('users/a/x.json'), null);
    assert.equal(await bucket.head('users/a/x.json'), null);
    const saved = await bucket.put('users/a/x.json', JSON.stringify({ hello: 'world' }));
    assert.match(saved.etag, /^[a-f0-9]{32}$/);
    const object = await bucket.get('users/a/x.json');
    assert.deepEqual(await object.json(), { hello: 'world' });
    assert.equal(object.etag, saved.etag);
    assert.equal(object.httpMetadata.contentType, 'application/json');
    const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
    await bucket.put('users/a/images/pic', png, { httpMetadata: { contentType: 'image/png' } });
    const head = await bucket.head('users/a/images/pic');
    assert.equal(head.size, 7);
    assert.equal(head.httpMetadata.contentType, 'image/png');
    assert.deepEqual(new Uint8Array(await (await bucket.get('users/a/images/pic')).arrayBuffer()), png);
    await bucket.delete('users/a/images/pic');
    await bucket.delete('users/a/never-existed');
    assert.equal(await bucket.head('users/a/images/pic'), null);
  } finally { await done(); }
});

test('conditional writes never fall back to unconditional ones', async () => {
  const { bucket, done } = await local();
  try {
    const first = await bucket.put('k.json', '1', { onlyIf: { etagDoesNotMatch: '*' } });
    assert.ok(first);
    assert.equal(await bucket.put('k.json', '2', { onlyIf: { etagDoesNotMatch: '*' } }), null);
    assert.equal(await bucket.put('k.json', '2', { onlyIf: { etagMatches: 'stale' } }), null);
    assert.equal(await bucket.put('missing.json', '2', { onlyIf: { etagMatches: first.etag } }), null);
    assert.equal(await (await bucket.get('k.json')).json(), 1);
    const results = await Promise.all(['a', 'b', 'c', 'd'].map(v => bucket.put('k.json', JSON.stringify(v), { onlyIf: { etagMatches: first.etag } })));
    assert.equal(results.filter(Boolean).length, 1);
  } finally { await done(); }
});

test('workspace saves keep their revision checks on local storage', async () => {
  const { bucket, done } = await local();
  try {
    const w = initialWorkspace();
    const initial = await saveWorkspace(bucket, 'users/local%3Aowner/', w, null);
    assert.ok(initial.revision);
    assert.equal(await saveWorkspace(bucket, 'users/local%3Aowner/', w, null), null);
    const one = structuredClone(w), two = structuredClone(w);
    one.scenes[0].name = 'One'; two.scenes[0].name = 'Two';
    const results = await Promise.all([saveWorkspace(bucket, 'users/local%3Aowner/', one, initial.revision), saveWorkspace(bucket, 'users/local%3Aowner/', two, initial.revision)]);
    assert.equal(results.filter(Boolean).length, 1);
    const loaded = await loadWorkspace(bucket, 'users/local%3Aowner/');
    assert.ok(['One', 'Two'].includes(loaded.workspace.scenes[0].name));
  } finally { await done(); }
});

test('keys map to distinct, safe file names on every operating system', async () => {
  const names = ['Abc', 'abc', 'a^bc', 'A%5Ebc', 'con', 'CON.json', 'nul', 'x.', 'x ', 'a:b', 'a%3Ab', 'q?*<>|"'];
  const files = names.map(segmentName);
  assert.equal(new Set(files.map(f => f.toLowerCase())).size, names.length);
  for (const f of files) {
    assert.doesNotMatch(f, /[<>:"|?*\\/]|[. ]$/);
    assert.doesNotMatch(f, /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i);
  }
  const { bucket, root, done } = await local();
  try {
    await bucket.put('Upper/Key.json', '"upper"');
    await bucket.put('upper/key.json', '"lower"');
    assert.equal(await (await bucket.get('Upper/Key.json')).json(), 'upper');
    assert.equal(await (await bucket.get('upper/key.json')).json(), 'lower');
    for (const bad of ['../escape', 'a/../../b', '/abs', 'a//b', 'a\\b', '']) await assert.rejects(bucket.put(bad, 'x'), /Invalid storage key/);
    assert.deepEqual((await readdir(root)).sort(), ['local-secret', 'locks', 'meta', 'objects']);
  } finally { await done(); }
});

test('signed download links work for their own key until they expire', async () => {
  const { bucket, done } = await local();
  try {
    const now = new Date('2026-12-04T12:00:00Z');
    const url = new URL(await bucket.signedGet('users/a/images/x', now));
    assert.equal(url.origin, 'http://127.0.0.1:4321');
    assert.equal(url.pathname, '/api/local-storage');
    assert.equal(bucket.readLink(url.searchParams, now), 'users/a/images/x');
    assert.equal(bucket.readLink(url.searchParams, new Date(now.getTime() + 301_000)), null);
    const other = new URLSearchParams(url.searchParams);
    other.set('k', 'users/b/images/x');
    assert.equal(bucket.readLink(other, now), null);
    const { bucket: elsewhere, done: done2 } = await local();
    assert.equal(elsewhere.readLink(url.searchParams, now), null); // another data folder has another secret
    await done2();
  } finally { await done(); }
});

test('staged uploads go through a signed form with the exact key, type and size', async () => {
  const { bucket, done } = await local();
  try {
    const transfer = createTransfer(bucket, 'users/a/', { purpose: 'image', type: 'image/png', size: 4 });
    assert.equal(transfer.url, 'http://127.0.0.1:4321/api/local-storage');
    const allowed = bucket.readUpload(transfer.fields);
    assert.deepEqual(allowed, { key: transfer.fields.key, contentType: 'image/png', size: 4 });
    assert.equal(bucket.readUpload({ ...transfer.fields, signature: 'forged' }), null);
    const tampered = JSON.parse(Buffer.from(transfer.fields.policy, 'base64url').toString());
    tampered.size = 9_000_000;
    assert.equal(bucket.readUpload({ ...transfer.fields, policy: Buffer.from(JSON.stringify(tampered)).toString('base64url') }), null);
    assert.equal(bucket.readUpload(transfer.fields, new Date(Date.now() + 301_000)), null);
    // What /api/local-storage does after checking the form:
    await bucket.put(allowed.key, new Uint8Array([1, 2, 3, 4]), { httpMetadata: { contentType: allowed.contentType } });
    const read = await readTransfer(bucket, 'users/a/', 'image', transfer.id);
    assert.equal(read.type, 'image/png');
    assert.equal(read.bytes.byteLength, 4);
  } finally { await done(); }
});
