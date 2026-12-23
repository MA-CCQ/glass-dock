'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
class Element {
  constructor(){this.value='';this.hidden=false;this.children=[];this.events={};this.dataset={};this.style={setProperty(){},removeProperty(){}};this.classList={add(){},remove(){},toggle(){}};this.options=[];}
  addEventListener(name,fn){this.events[name]=fn;}
  append(...nodes){this.children.push(...nodes);this.options=this.children;}
  appendChild(node){this.append(node);}
  replaceChildren(...nodes){this.children=nodes;this.options=nodes;}
  setAttribute(){} removeAttribute(){} focus(){} scrollIntoView(){} scrollTo(){}
  querySelectorAll(){return [];} querySelector(){return new Element();}
}
test('media tab renders source identity and sends controls and seek to displayed session',async()=>{
  const ids=new Map();const element=(id)=>{if(!ids.has(id))ids.set(id,new Element());return ids.get(id);};
  let update;const commands=[];const seeks=[];
  const sysinfo={onData:(cb)=>{update=cb;},onVisible(){},onBackdrop(){},onBackdropImage(){},getData:async()=>null,action(){},mediaCommand:async(...args)=>{commands.push(args);return {ok:true};},seekMedia:async(...args)=>{seeks.push(args);return {ok:true};}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../renderer/sysinfo.js'),'utf8'),{window:{sysinfo,addEventListener(){}},document:{getElementById:element,createElement:()=>new Element(),addEventListener(){}},setTimeout,clearTimeout,matchMedia:()=>({matches:true})});
  update({switchTab:true,tab:'media',media:{sessionId:'session-a',lockedSessionId:'session-a',title:'Song',artist:'Artist',durationSec:100,positionSec:25,playing:false,canSeek:true,canNext:true,canPrev:false,canPlayPause:true,sessions:[{id:'session-a',sourceLabel:'Player',title:'Song'}],lyricLines:[{timeSec:0,text:'line one'},{timeSec:10,text:'line two'}]}});
  assert.equal(element('mediaSessions').value,'session-a');assert.equal(element('mPrev').disabled,true);assert.equal(element('mPlay').disabled,false);
  await element('mPlay').events.click();
  assert.deepEqual(commands,[['mediaPlayPause','session-a']]);
  element('tlSeek').events.pointerdown();element('tlSeek').value='40';await element('tlSeek').events.change();
  assert.deepEqual(seeks,[[40,'session-a']]);
  assert.equal(element('lyricLines').children.length,2);
});
