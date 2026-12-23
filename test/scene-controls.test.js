'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { planBrightness, createBrightnessQueue } = require('../lib/brightness');
const { sanitizeScenes, resolveScene } = require('../lib/scenes');
const { sanitizeImportedConfig } = require('../lib/settings-schema');

const screens = [{instanceName:'A', brightness:55}, {instanceName:'B', brightness:20}];

test('config import keeps known scene rules, disallows permanent hidden mode and filters malformed presets', () => {
  const imported = sanitizeImportedConfig({quickPower:false, quickNight:'false', linkedBrightness:true,
    brightnessPreset:[...screens,{instanceName:'D', brightness:'not a level'}], scenes:{base:'game',rules:[
      {exe:'Game.EXE', scene:'game'}, {exe:'game', scene:'office'}, {exe:'folder/app',scene:'office'}, {exe:'app', scene:'__proto__'},
    ]}}, {quickNight:true});
  assert.deepEqual(imported.scenes, {base:'normal', rules:[{exe:'game',scene:'game'}]});
  assert.equal(resolveScene(imported.scenes,'GAME.exe'), 'game');
  assert.equal(resolveScene(imported.scenes,'other.exe'), 'normal');
  assert.equal(imported.quickNight, true);
  assert.equal(imported.quickPower, false);
  assert.equal(imported.linkedBrightness, true);
  assert.deepEqual(imported.brightnessPreset, screens);
  assert.equal(sanitizeScenes({rules: Array.from({length:128},(_,i)=>({exe:String(i),scene:'office'}))}).rules.length,64);
});

test('monitor restore follows identities, never redirects to a newly connected screen or applies linked override', () => {
  const current = [{instanceName:'C',brightness:25},{instanceName:'A',brightness:10}];
  assert.deepEqual(planBrightness(current,screens,true), [screens[0]]);
  assert.deepEqual(planBrightness(current,screens[1],true), []);
  assert.deepEqual(planBrightness(current,screens[0],true).map(m => m.brightness), [55,55]);
  assert.deepEqual(planBrightness(current,{instanceName:'C',brightness:0}), [{instanceName:'C',brightness:0}]);
  assert.equal(current[0].brightness,25);
});

test('brightness drag has bounded writes and preserves the last change for each display', async () => {
  const writes = [];
  let unlock, finish;
  const first = new Promise(resolve => { unlock = resolve; });
  const done = new Promise(resolve => { finish = resolve; });
  const queue = createBrightnessQueue(async (v,id) => {
    writes.push([id,v]);
    if (writes.length === 1) return first;
    return {ok:id !== 'B'};
  }, finish);
  queue.enqueue(screens);
  for (let i=0; i<90; i++) queue.enqueue(planBrightness(screens,{instanceName:'A',brightness:i},true));
  assert.deepEqual(writes, [['A',55]]);
  unlock({ok:false});
  assert.equal(await done,1);
  assert.deepEqual(writes,[['A',55],['B',89],['A',89]]);
  assert.equal(queue.busy(),false);
});
