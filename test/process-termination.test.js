const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { validateTarget, createProcessTerminator } = require('../lib/process-termination');
const expected = {pid:730,name:'example.exe',started:'638900000000000000',path:'D:\\Apps\\example.exe'};
const actual = {...expected,name:'example',ok:true,critical:false};
test('rejects PID reuse, changed executable path, protected and critical processes', () => {
  assert.equal(validateTarget(expected,actual,100),'');
  assert.equal(validateTarget(expected,{...actual,started:'638900000000000001'},100),'identity-changed');
  assert.equal(validateTarget(expected,{...actual,path:'D:\\Other\\example.exe'},100),'identity-changed');
  assert.equal(validateTarget(expected,{...actual,critical:true},100),'protected');
  assert.equal(validateTarget({...expected,name:'lsass'},actual,100),'protected');
  assert.equal(validateTarget({...expected,pid:100},actual,100),'protected');
});
test('cancel and identity mismatch never invoke termination', async () => {
  let killed=0,asked=0;
  const terminate=async()=>{killed++;return {ok:true};};
  const cancel=createProcessTerminator({inspect:async()=>actual,confirm:async()=>{asked++;return false;},terminate,selfPid:100});
  assert.equal((await cancel(expected)).reason,'cancelled');
  const mismatch=createProcessTerminator({inspect:async()=>({...actual,started:'wrong'}),confirm:async()=>{asked++;return true;},terminate,selfPid:100});
  assert.equal((await mismatch(expected)).reason,'identity-changed');
  assert.equal(killed,0);assert.equal(asked,1);
});
test('confirmed termination receives the exact inspected PID, path and full precision ticks', async () => {
  let received;
  const run=createProcessTerminator({inspect:async()=>actual,confirm:async()=>true,terminate:async(target)=>{received=target;return {ok:false,reason:'identity-changed'};},selfPid:100});
  assert.equal((await run(expected)).reason,'identity-changed');
  assert.deepEqual(received,{pid:730,name:'example',started:'638900000000000000',path:actual.path});
});
test('native helper validates identity and protection using the same handle before termination', () => {
  const helper=fs.readFileSync(path.join(__dirname,'../lib/process-termination.ps1'),'utf8');
  assert.ok(helper.indexOf('IsProcessCritical(handle') < helper.indexOf('!TerminateProcess(handle'));
  assert.ok(helper.indexOf('result.started!=expectedStarted') < helper.indexOf('!TerminateProcess(handle'));
  assert.match(helper,/finally.*CloseHandle\(handle\)/);
  const main=fs.readFileSync(path.join(__dirname,'../main.js'),'utf8');
  assert.doesNotMatch(main,/taskkill|Verb RunAs/);
});
