import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { LocalBucket } from '../lib/local-bucket.ts';
import { localConfig } from '../lib/local-mode.ts';

const require = createRequire(import.meta.url);
const { DriveSync, planSync, syncFolderFor, keyName, lockFor, MANIFEST, SUBFOLDER } = require('../desktop/drive-sync.cjs');

/** Two computers sharing one "Google Drive" folder, each with its own data folder and LocalBucket. */
async function setup() {
  const root = await mkdtemp(path.join(tmpdir(), 'gmos-sync-'));
  const drive = path.join(root, 'My Drive');
  await mkdir(drive, { recursive: true });
  const computer = (name) => {
    const dataDir = path.join(root, name, 'data');
    const env = { GMOS_LOCAL_MODE: '1', GMOS_DATA_DIR: dataDir, GMOS_ORIGIN: 'http://127.0.0.1:4321' };
    const make = () => new DriveSync({ dataDir, stateFile: path.join(root, name, 'drive-sync.json'), backupRoot: path.join(root, name, 'sync-backups'), computer: name });
    return { dataDir, bucket: new LocalBucket(localConfig(env)), sync: make(), reopen: make, backups: path.join(root, name, 'sync-backups') };
  };
  return { root, drive, a: computer('PC-A'), b: computer('PC-B'), done: () => rm(root, { recursive: true, force: true }) };
}
const text = async (bucket, key) => (await bucket.get(key))?.json();

test('a first sync uploads everything, and a second computer downloads it', async () => {
  const { drive, a, b, done } = await setup();
  try {
    await a.bucket.put('users/local:owner/home.json', JSON.stringify({ title: 'Home' }));
    await a.bucket.put('users/local:owner/Maps/Cave.webp', new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: 'image/webp' } });
    a.sync.setFolder(drive);
    let check = await a.sync.check();
    assert.deepEqual(check.counts, { upload: 2, download: 0, conflicts: 0 }); // two items (each a file and its meta file)
    assert.equal(check.drive, null);
    await a.sync.run();
    const manifest = JSON.parse(await readFile(path.join(drive, MANIFEST), 'utf8'));
    assert.equal(manifest.computer, 'PC-A');
    assert.equal(Object.keys(manifest.files).length, 4);
    check = await a.sync.check();
    assert.deepEqual(check.counts, { upload: 0, download: 0, conflicts: 0 });

    b.sync.setFolder(drive);
    check = await b.sync.check();
    assert.deepEqual(check.counts, { upload: 0, download: 2, conflicts: 0 });
    assert.equal(check.drive.computer, 'PC-A');
    await b.sync.run();
    assert.deepEqual(await text(b.bucket, 'users/local:owner/home.json'), { title: 'Home' });
    const image = await b.bucket.get('users/local:owner/Maps/Cave.webp');
    assert.equal(image.httpMetadata.contentType, 'image/webp');
    assert.deepEqual(new Uint8Array(await image.arrayBuffer()), new Uint8Array([1, 2, 3]));
    // Locks, the local secret and temporary files are never synced.
    const synced = await readdir(path.join(drive, 'data'));
    assert.deepEqual(synced.sort(), ['meta', 'objects']);
  } finally { await done(); }
});

test('changes to different files on two computers both arrive, and saves after a download keep their revision checks', async () => {
  const { drive, a, b, done } = await setup();
  try {
    await a.bucket.put('one.json', '{"v":1}');
    await a.bucket.put('two.json', '{"v":1}');
    a.sync.setFolder(drive); await a.sync.run();
    b.sync.setFolder(drive); await b.sync.run();

    await a.bucket.put('one.json', '{"v":2}');
    await a.bucket.delete('two.json');
    await a.sync.run();
    const { etag } = await b.bucket.head('two.json');
    await b.bucket.put('three.json', '{"v":1}');
    const check = await b.sync.check();
    assert.deepEqual(check.counts, { upload: 1, download: 2, conflicts: 0 }); // one.json changed, two.json deleted
    await b.sync.run();
    assert.deepEqual(await text(b.bucket, 'one.json'), { v: 2 });
    assert.equal(await b.bucket.head('two.json'), null);
    // A save the open page made against the old copy is refused, not written over the downloaded one.
    assert.equal(await b.bucket.put('two.json', '{"v":9}', { onlyIf: { etagMatches: etag } }), null);

    await a.sync.run();
    assert.deepEqual(await text(a.bucket, 'three.json'), { v: 1 });
    assert.deepEqual((await a.sync.check()).counts, { upload: 0, download: 0, conflicts: 0 });
    assert.deepEqual((await b.sync.check()).counts, { upload: 0, download: 0, conflicts: 0 });
  } finally { await done(); }
});

test('a file changed on both sides is a conflict; the person picks a side and the other copy is backed up', async () => {
  const { drive, a, b, done } = await setup();
  try {
    await a.bucket.put('campaign.json', '{"name":"start"}');
    a.sync.setFolder(drive); await a.sync.run();
    b.sync.setFolder(drive); await b.sync.run();
    await a.bucket.put('campaign.json', '{"name":"from A"}');
    await a.sync.run();
    await b.bucket.put('campaign.json', '{"name":"from B"}');

    const check = await b.sync.check();
    assert.equal(check.counts.conflicts, 1);
    assert.deepEqual(check.conflicts, ['campaign.json']);
    await assert.rejects(b.sync.run(), e => e.code === 'conflict');
    assert.deepEqual(await text(b.bucket, 'campaign.json'), { name: 'from B' }); // nothing changed yet

    const result = await b.sync.run('remote');
    assert.deepEqual(await text(b.bucket, 'campaign.json'), { name: 'from A' });
    assert.ok(result.backup);
    const saved = await readFile(path.join(result.backup, 'this computer', 'objects', 'campaign.json'), 'utf8');
    assert.equal(saved, '{"name":"from B"}');

    // And the other way: keep this computer's copy, with Drive's copy backed up.
    await a.bucket.put('campaign.json', '{"name":"A again"}');
    await a.sync.run();
    await b.bucket.put('campaign.json', '{"name":"B wins"}');
    const kept = await b.sync.run('local');
    assert.equal(await readFile(path.join(kept.backup, 'google drive', 'objects', 'campaign.json'), 'utf8'), '{"name":"A again"}');
    await a.sync.run();
    assert.deepEqual(await text(a.bucket, 'campaign.json'), { name: 'B wins' });
  } finally { await done(); }
});

test('nothing changes here while Google Drive is still downloading the latest copy', async () => {
  const { drive, a, b, done } = await setup();
  try {
    await a.bucket.put('map.json', '{"v":1}');
    a.sync.setFolder(drive); await a.sync.run();
    b.sync.setFolder(drive); await b.sync.run();
    await a.bucket.put('map.json', '{"v":2,"more":true}');
    await a.sync.run();
    // The manifest arrived on B's computer before the file did.
    await writeFile(path.join(drive, 'data', 'objects', 'map.json'), '{"v":1}');
    await assert.rejects(b.sync.run(), e => e.code === 'not-ready');
    assert.deepEqual(await text(b.bucket, 'map.json'), { v: 1 });
    assert.equal(existsSync(path.join(b.dataDir, `.gmos-incoming-${process.pid}`)), false);
  } finally { await done(); }
});

test('an emptied Drive folder, or one saved without this computer\'s last sync, never deletes data here without asking', async () => {
  const { drive, a, b, done } = await setup();
  try {
    for (let i = 0; i < 12; i++) await a.bucket.put(`page-${i}.json`, `{"i":${i}}`);
    a.sync.setFolder(drive); await a.sync.run();
    await rm(path.join(drive, MANIFEST));
    await rm(path.join(drive, 'data'), { recursive: true });
    const check = await a.sync.check();
    assert.equal(check.diverged, true);
    assert.equal(check.counts.download, 0);
    assert.equal(check.counts.conflicts, 12);
    await assert.rejects(a.sync.run(), e => e.code === 'conflict');
    await a.sync.run('local');
    assert.equal(Object.keys(JSON.parse(await readFile(path.join(drive, MANIFEST), 'utf8')).files).length, 24);

    // B never saw A's last sync and saves over it from an older copy.
    b.sync.setFolder(drive); await b.sync.run();
    await a.bucket.put('page-1.json', '{"i":"A"}'); await a.sync.run();
    const stale = JSON.parse(await readFile(path.join(drive, MANIFEST), 'utf8'));
    await b.bucket.put('page-2.json', '{"i":"B"}');
    const bState = JSON.parse(await readFile(b.sync.state.file, 'utf8'));
    // Simulate Drive bringing B only its own older manifest back: rewrite it as if B had pushed from the old base.
    const older = { ...stale, snapshot: 'from-b', history: ['unrelated'], files: { ...bState.base.files } };
    await writeFile(path.join(drive, MANIFEST), JSON.stringify(older));
    const check2 = await a.sync.check();
    assert.equal(check2.diverged, true);
    assert.equal(check2.counts.download, 0); // A's page-1 change is not undone silently
  } finally { await done(); }
});

test('a new computer joining a Drive folder that differs from its own data asks first', async () => {
  const { drive, a, b, done } = await setup();
  try {
    await a.bucket.put('same.json', '{"x":1}');
    await a.bucket.put('a-only.json', '{"a":1}');
    a.sync.setFolder(drive); await a.sync.run();
    await b.bucket.put('same.json', '{"x":2}');
    b.sync.setFolder(drive);
    const check = await b.sync.check();
    assert.equal(check.firstTime, true);
    assert.equal(check.counts.conflicts, 1); // same.json (its meta files match)
    assert.equal(check.counts.download, 1); // a-only.json was never on B, so it simply arrives
    await b.sync.run('force-remote');
    assert.deepEqual(await text(b.bucket, 'same.json'), { x: 1 });
  } finally { await done(); }
});

test('the sync folder, key names and lock files', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'gmos-folder-'));
  try {
    assert.equal(syncFolderFor(root), root); // empty: used as it is
    await writeFile(path.join(root, 'notes.txt'), 'x');
    assert.equal(syncFolderFor(root), path.join(root, SUBFOLDER)); // has other files: a folder inside it
    await writeFile(path.join(root, MANIFEST), '{}');
    assert.equal(syncFolderFor(root), root); // already a sync folder
  } finally { await rm(root, { recursive: true, force: true }); }
  assert.equal(keyName('objects/users/local%3Aowner/^maps/^cave.webp'), 'users/local:owner/Maps/Cave.webp');
  assert.equal(keyName('meta/users/local%3Aowner/home.json.json'), 'users/local:owner/home.json');
  assert.equal(lockFor('/d', 'meta/users/x/home.json.json'), path.join('/d', 'locks', 'users', 'x', 'home.json.lock'));
  assert.equal(lockFor('/d', 'objects/users/x/home.json'), path.join('/d', 'locks', 'users', 'x', 'home.json.lock'));
  const h = (hash) => ({ size: 1, hash });
  assert.deepEqual(planSync({ x: h('2') }, { x: h('1') }, { x: h('1') }).upload, ['x']);
  assert.deepEqual(planSync({ x: h('1') }, { x: h('2') }, { x: h('1') }).download, ['x']);
  assert.deepEqual(planSync({}, { x: h('1') }, { x: h('1') }).deleteRemote, ['x']);
  assert.deepEqual(planSync({ x: h('1') }, {}, { x: h('1') }).deleteLocal, ['x']);
  assert.deepEqual(planSync({ x: h('2') }, { x: h('3') }, { x: h('1') }).conflicts, ['x']);
  assert.deepEqual(planSync({ x: h('2') }, { x: h('2') }, { x: h('1') }), { upload: [], download: [], deleteRemote: [], deleteLocal: [], conflicts: [] });
});

test('a folder inside the data folder is refused', async () => {
  const { a, done } = await setup();
  try {
    await mkdir(a.dataDir, { recursive: true });
    assert.throws(() => a.sync.setFolder(path.join(a.dataDir, 'objects')), /can't be inside/);
  } finally { await done(); }
});
