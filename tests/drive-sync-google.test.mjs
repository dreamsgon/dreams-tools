import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { LocalBucket } from '../lib/local-bucket.ts';
import { localConfig } from '../lib/local-mode.ts';
import { fakeGoogle } from './fake-google-drive.mjs';

const require = createRequire(import.meta.url);
const { DriveSync, MANIFEST } = require('../desktop/drive-sync.cjs');
const { GoogleAuth, GoogleDriveStore, checkClient } = require('../desktop/google-drive.cjs');
const CLIENT = { clientId: 'test-client.apps.googleusercontent.com', clientSecret: 'GOCSPX-secret' };
// Stand-in for Electron's safeStorage: anything but the plain token.
const encrypt = s => 'enc:' + Buffer.from(s).toString('hex');
const decrypt = s => Buffer.from(s.slice(4), 'hex').toString();

async function setup() {
  const google = await fakeGoogle();
  const root = await mkdtemp(path.join(tmpdir(), 'gmos-google-'));
  const computer = async (name) => {
    const dataDir = path.join(root, name, 'data');
    const auth = new GoogleAuth({ file: path.join(root, name, 'google-auth.json'), encrypt, decrypt, endpoints: google.endpoints });
    auth.setClient(CLIENT);
    await auth.signIn(google.browser);
    const sync = new DriveSync({
      dataDir, stateFile: path.join(root, name, 'drive-sync.json'), backupRoot: path.join(root, name, 'sync-backups'), computer: name,
      google: () => new GoogleDriveStore({ token: fresh => auth.token(fresh), api: google.endpoints.api }),
    });
    sync.use('google');
    const env = { GMOS_LOCAL_MODE: '1', GMOS_DATA_DIR: dataDir, GMOS_ORIGIN: 'http://127.0.0.1:4321' };
    return { dataDir, auth, sync, bucket: new LocalBucket(localConfig(env)), authFile: path.join(root, name, 'google-auth.json') };
  };
  return { google, a: await computer('PC-A'), b: await computer('PC-B'), done: async () => { await google.close(); await rm(root, { recursive: true, force: true }); } };
}
const live = google => [...google.files.values()].filter(f => !f.trashed);

test('the OAuth client must be a Desktop client with its secret', () => {
  assert.throws(() => checkClient({ clientId: 'abc', clientSecret: 'x' }), /apps\.googleusercontent\.com/);
  assert.throws(() => checkClient({ clientId: CLIENT.clientId, clientSecret: '' }), /Client secret/);
  assert.deepEqual(checkClient({ clientId: ` ${CLIENT.clientId} `, clientSecret: ' GOCSPX-secret ' }), CLIENT);
});

test('signing in keeps only an encrypted refresh token and learns the account', async () => {
  const { a, done } = await setup();
  try {
    assert.equal(a.auth.signedIn, true);
    assert.equal(a.auth.account, 'dreams@example.com');
    const saved = await readFile(a.authFile, 'utf8');
    assert.match(saved, /"refresh":"enc:/);
    assert.doesNotMatch(saved, /refresh-\d/);
    // A rejected access token is swapped for a new one once.
    a.auth.access.token = 'stale';
    assert.deepEqual((await a.sync.check()).counts, { upload: 0, download: 0, conflicts: 0 });
  } finally { await done(); }
});

test('two computers sync through Google Drive; each content is stored once and unused ones go to the trash', async () => {
  const { google, a, b, done } = await setup();
  try {
    await a.bucket.put('users/local:owner/home.json', '{"title":"Home"}');
    await a.bucket.put('users/local:owner/campaigns/c1.json', '{"name":"Ember Coast"}');
    await a.bucket.put('users/local:owner/maps/big.webp', new Uint8Array(6 * 1024 * 1024).fill(7), { httpMetadata: { contentType: 'image/webp' } });
    assert.deepEqual((await a.sync.check()).counts, { upload: 3, download: 0, conflicts: 0 });
    await a.sync.run();
    const folder = live(google).filter(f => f.mimeType === 'application/vnd.google-apps.folder');
    assert.equal(folder.length, 1);
    assert.equal(folder[0].name, 'Game Master OS sync');
    // 3 objects + 2 distinct content-type files (two are application/json) + the manifest.
    assert.equal(live(google).filter(f => f.parents.includes(folder[0].id)).length, 6);
    assert.ok(google.calls.some(c => c.startsWith('PUT /session/')), 'the large file went up as a resumable upload');

    assert.deepEqual((await b.sync.check()).counts, { upload: 0, download: 3, conflicts: 0 });
    await b.sync.run();
    assert.deepEqual(await (await b.bucket.get('users/local:owner/campaigns/c1.json')).json(), { name: 'Ember Coast' });
    const big = await b.bucket.get('users/local:owner/maps/big.webp');
    assert.equal(big.size, 6 * 1024 * 1024);
    assert.equal(big.httpMetadata.contentType, 'image/webp');

    await b.bucket.put('users/local:owner/campaigns/c1.json', '{"name":"Ember Coast, renamed"}');
    await b.bucket.delete('users/local:owner/maps/big.webp');
    await b.sync.run();
    const manifest = JSON.parse(live(google).find(f => f.name === MANIFEST).data.toString());
    assert.equal(manifest.computer, 'PC-B');
    assert.equal(live(google).some(f => f.data.length === 6 * 1024 * 1024), false, 'the deleted map content is in the trash');
    assert.equal([...google.files.values()].filter(f => f.trashed).length, 3); // the map, its meta, the old campaign

    await a.bucket.put('users/local:owner/home.json', '{"title":"Home, edited on A"}');
    const check = await a.sync.check();
    assert.deepEqual(check.counts, { upload: 1, download: 2, conflicts: 0 });
    await a.sync.run();
    assert.deepEqual(await (await a.bucket.get('users/local:owner/campaigns/c1.json')).json(), { name: 'Ember Coast, renamed' });
    assert.equal(await a.bucket.head('users/local:owner/maps/big.webp'), null);
    await b.sync.run();
    assert.deepEqual(await (await b.bucket.get('users/local:owner/home.json')).json(), { title: 'Home, edited on A' });
  } finally { await done(); }
});

test('a conflict through Google Drive asks, and keeping this computer\'s copy backs up Drive\'s', async () => {
  const { a, b, done } = await setup();
  try {
    await a.bucket.put('c.json', '{"v":"start"}');
    await a.sync.run(); await b.sync.run();
    await a.bucket.put('c.json', '{"v":"A"}'); await a.sync.run();
    await b.bucket.put('c.json', '{"v":"B"}');
    assert.equal((await b.sync.check()).counts.conflicts, 1);
    await assert.rejects(b.sync.run(), e => e.code === 'conflict');
    const kept = await b.sync.run('local');
    assert.equal(await readFile(path.join(kept.backup, 'google drive', 'objects', 'c.json'), 'utf8'), '{"v":"A"}');
    await a.sync.run();
    assert.deepEqual(await (await a.bucket.get('c.json')).json(), { v: 'B' });
  } finally { await done(); }
});

test('an expired Google sign-in says to sign in again, and signing out revokes it', async () => {
  const { google, a, b, done } = await setup();
  try {
    google.refresh.clear(); // Google forgot the sign-in (signed out, password changed, or a week in Testing)
    a.auth.access = null;
    await assert.rejects(a.sync.check(), e => e.code === 'signed-out' && /sign in with Google again/i.test(e.message));
    assert.equal(a.auth.signedIn, false);
    await a.auth.signIn(google.browser);
    assert.equal(a.auth.signedIn, true);
    await b.auth.signOut();
    assert.equal(b.auth.signedIn, false);
    await assert.rejects(b.sync.check(), e => e.code === 'signed-out');
  } finally { await done(); }
});
