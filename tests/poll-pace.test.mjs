import assert from 'node:assert/strict';
import {test} from 'node:test';
import {IDLE_AFTER_MS,pollDelay} from '../lib/poll-pace.ts';

test('polls at the active pace while the page is in use',()=>{
  assert.equal(pollDelay(10_000,9_000,5000,30_000),5000);
  assert.equal(pollDelay(IDLE_AFTER_MS-1,0,5000,30_000),5000);
});
test('slows to the idle pace once nobody has touched the page',()=>{
  assert.equal(pollDelay(IDLE_AFTER_MS,0,5000,30_000),30_000);
  assert.equal(pollDelay(IDLE_AFTER_MS*5,0,5000,30_000),30_000);
});
test('never polls faster when idle than when active',()=>{
  assert.equal(pollDelay(IDLE_AFTER_MS,0,20_000,10_000),20_000);
});
test('does nothing outside a browser',async()=>{
  const {startPolling}=await import('../lib/poll-pace.ts');
  let runs=0;const stop=startPolling(()=>runs++,{activeMs:1,idleMs:1});stop();
  assert.equal(runs,0);
});
