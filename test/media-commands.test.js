'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createMediaCommandClient}=require('../lib/media-commands');
const {parseLrc}=require('../lib/media-metadata');
test('media commands keep explicit session identity and resolve only matching responses',async()=>{
  const messages=[];const client=createMediaCommandClient((m)=>{messages.push(m);});
  const first=client.request('seek',{sessionId:'browser-tab-1',positionSec:37});
  const second=client.request('mediaPlayPause',{sessionId:'player-2'});
  assert.equal(messages[0].sessionId,'browser-tab-1');assert.equal(messages[1].sessionId,'player-2');
  client.accept({id:messages[1].id,ok:true});client.accept({id:messages[0].id,ok:false,reason:'no-session'});
  assert.deepEqual(await first,{ok:false,reason:'no-session'});assert.deepEqual(await second,{ok:true,reason:''});
  assert.deepEqual(await client.request('mediaNext',{}),{ok:false,reason:'no-session'});
});
test('media command client bounds work and clears pending calls on watcher exit',async()=>{
  const client=createMediaCommandClient(()=>true,{maxPending:1,timeoutMs:50});
  const first=client.request('select',{sessionId:''});
  assert.deepEqual(await client.request('select',{sessionId:'x'}),{ok:false,reason:'busy'});
  client.reset();assert.deepEqual(await first,{ok:false,reason:'unavailable'});
  const expired=await client.request('select',{sessionId:''});assert.equal(expired.reason,'timeout');
});
test('LRC offset applies to all timestamps and malformed seconds are ignored',()=>{
  assert.deepEqual(parseLrc('[offset:-500]\n[00:01.00][00:02.00]Line\n[00:99]Invalid').map((x)=>x.timeSec),[.5,1.5]);
});
