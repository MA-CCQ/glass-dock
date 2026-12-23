const test = require('node:test');
const assert = require('node:assert/strict');
const { summarizePinBatch, createLaunchGate, batchMessage } = require('../lib/dock-actions');
test('batch distinguishes duplicate, invalid and failed entries and continues', () => {
  const pins = new Set(['old']);
  const result = summarizePinBatch(['new', 'new', 'old', null, 'bad', 'last'], p => { if (p === 'bad') throw Error('denied'); pins.add(p); return true; }, p => pins.has(p));
  assert.deepEqual(result, { added: 2, duplicate: 2, failed: 2 });
  assert.match(batchMessage(result), /2 个失败/);
});
test('launch gate permits retry after expiry and explicit failure', () => {
  let time = 0; const gate = createLaunchGate({ now: () => time });
  assert.equal(gate.begin('a'), true); assert.equal(gate.begin('a'), false);
  assert.equal(gate.begin('b'), true); time = 3001; assert.equal(gate.begin('a'), true);
  gate.clear('a'); assert.equal(gate.begin('a'), true);
});
test('audio rejects malformed requests without starting the worker', async () => {
  const center = require('../lib/control-center').createControlCenter({ scriptPath: 'not-a-real-script' });
  for (const request of [null, {cmd:'bad'}, {cmd:'output',id:''}, {cmd:'volume',id:'x',volume:NaN}, {cmd:'volume',id:'x',volume:null}]) {
    assert.equal((await center.audio(request)).reason, 'invalid-request');
  }
  center.stop();
});
