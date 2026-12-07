import test from 'node:test';
import assert from 'node:assert/strict';
import { localRequestRefusal } from '../lib/local-guard.ts';

const env = { GMOS_LOCAL_MODE: '1', GMOS_ORIGIN: 'http://localhost:38517' };
const ask = (request, e = env) => localRequestRefusal({ method: 'GET', host: 'localhost:38517', origin: null, authorization: null, ...request }, e);

test('off local mode, and on Vercel, every request goes through', () => {
  assert.equal(ask({ host: 'evil.example' }, {}), null);
  assert.equal(ask({ host: 'evil.example', origin: 'https://evil.example' }, { ...env, VERCEL: '1' }), null);
});

test('the app window, and the desktop shell calling 127.0.0.1, are answered', () => {
  assert.equal(ask({}), null);
  assert.equal(ask({ host: '127.0.0.1:38517' }), null);
  assert.equal(ask({ method: 'POST', origin: 'http://localhost:38517' }), null);
  assert.equal(ask({ method: 'PUT', host: '127.0.0.1:38517', origin: 'http://127.0.0.1:38517' }), null);
  assert.equal(ask({ host: 'LOCALHOST:38517' }), null);
});

test('another host name pointed at the computer (DNS rebinding) is refused', () => {
  assert.match(ask({ host: 'evil.example:38517' }), /isn't Game Master OS/);
  assert.match(ask({ host: 'localhost:9999' }), /isn't Game Master OS/);
  assert.match(ask({ host: null }), /isn't Game Master OS/);
  // Even with a key: the Host check comes first.
  assert.match(ask({ host: 'evil.example:38517', authorization: 'Bearer rpgb_x' }), /isn't Game Master OS/);
});

test('other pages are refused unless they bring a key, as the bridges do', () => {
  assert.match(ask({ method: 'POST', origin: 'https://evil.example' }), /other pages/);
  assert.match(ask({ origin: 'https://evil.example' }), /other pages/);
  assert.match(ask({ origin: 'http://localhost:1234' }), /other pages/);
  assert.match(ask({ method: 'POST', origin: 'null' }), /other pages/);
  assert.match(ask({ origin: 'not a url' }), /other pages/);
  assert.equal(ask({ method: 'POST', origin: 'https://foundry.example', authorization: 'Bearer rpgb_abc' }), null);
  assert.equal(ask({ method: 'OPTIONS', origin: 'https://foundry.example' }), null);
});
