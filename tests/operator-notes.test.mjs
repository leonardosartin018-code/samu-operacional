import test from 'node:test';
import assert from 'node:assert/strict';
import {createOperatorNotes} from '../operator-notes.js';
const fixture=(saved,storage=new Map())=>{
  const events={};const input={value:'',addEventListener:(name,fn)=>events[name]=fn};
  const status={textContent:''},button={addEventListener:()=>{}};
  const controller=createOperatorNotes({input,status,button,storage:{
    getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)
  },getUserId:()=> 'operator',save:saved,delay:60000});
  return {controller,input,status,events,storage};
};
test('guarda cada edição e salva usando valor anterior como proteção',async()=>{
  const writes=[];const f=fixture(async x=>writes.push(x));
  try{
    f.controller.setShift({id:'p',observacao:'Anterior'},true);
    f.input.value='Aviso novo';f.events.input();
    assert.equal(f.storage.size,1);assert.equal(f.controller.pending(),true);
    await f.controller.flush();
    assert.deepEqual(writes,[{id:'p',value:'Aviso novo',base:'Anterior'}]);
    assert.equal(f.storage.size,0);assert.equal(f.controller.pending(),false);
  }finally{f.controller.destroy();}
});
test('falha de gravação preserva o texto e permite recuperá-lo ao reabrir',async()=>{
  const f=fixture(async()=>{throw new Error('Conflito');});
  let recovered;
  try{
    f.controller.setShift({id:'p',observacao:null},true);f.input.value='Aviso local';f.events.input();
    await f.controller.flush();assert.equal(f.controller.pending(),true);assert.match(f.status.textContent,/Conflito/);
    recovered=fixture(async()=>{},f.storage);recovered.controller.setShift({id:'p',observacao:null},true);
    assert.equal(recovered.input.value,'Aviso local');assert.equal(recovered.controller.pending(),true);
    recovered.controller.setShift({id:'other',observacao:'Outro turno'},true);
    assert.equal(recovered.input.value,'Outro turno');
  }finally{f.controller.destroy();recovered?.controller.destroy();}
});
