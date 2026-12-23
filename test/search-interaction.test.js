'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
class Element {
  constructor(){this.value='';this.hidden=true;this.children=[];this.events={};this.classList={add(){},remove(){},toggle(){}};}
  addEventListener(name,fn){this.events[name]=fn;}
  append(...nodes){this.children.push(...nodes);}
  appendChild(node){this.children.push(node);}
  replaceChildren(...nodes){this.children=nodes;}
  setAttribute(){} removeAttribute(){} focus(){} scrollIntoView(){}
  querySelectorAll(){return this.children;} querySelector(){return new Element();}
}
test('Enter during the debounce refreshes the current input before executing',async()=>{
  const ids=new Map();const element=(id)=>{if(!ids.has(id)) ids.set(id,new Element());return ids.get(id);};
  let visible;const executed=[];const queries=[];
  const searchBox={query:async(text)=>{queries.push(text);return [{type:'path',path:`${text || 'old'}.exe`,title:text || 'old'}];},execute:(it)=>executed.push(it.path),tools:async()=>({paused:false}),onVisible:(cb)=>{visible=cb;},onIcons(){},onBackdrop(){},onBackdropImage(){}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../renderer/search.js'),'utf8'),{window:{searchBox},document:{getElementById:element,createElement:()=>new Element(),addEventListener(){}},setTimeout,clearTimeout});
  visible(true);await new Promise(setImmediate);
  const input=element('searchInput');input.value='new';input.events.input({});
  input.events.keydown({key:'Enter',preventDefault(){}});
  await new Promise(setImmediate);
  assert.deepEqual(executed,['new.exe']);assert.deepEqual(queries,['','new']);
  visible(false);
});
