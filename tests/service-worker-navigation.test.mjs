import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../service-worker.js',import.meta.url),'utf8');
function fixture(){
  const events={},matches=[];
  const html=new Response('<!doctype html><title>SAMU</title>');
  const cache={match:async(url)=>{matches.push(url);return String(url).endsWith('/index.html')?html:undefined;}};
  const scope='https://example.test/samu-operacional/';
  vm.runInNewContext(source,{URL,Request,Response,AbortSignal,Set,
    caches:{open:async()=>cache},fetch:async()=>{throw new Error('offline');},
    self:{registration:{scope},location:{origin:'https://example.test'},addEventListener:(k,fn)=>events[k]=fn}
  });
  return {events,matches,scope};
}
for(const path of ['', 'index.html?release=32']){
  test('reabre página pelo cache sem rede: '+(path||'raiz'),async()=>{
    const f=fixture();let response;
    f.events.fetch({request:{method:'GET',url:f.scope+path,mode:'navigate'},respondWith:p=>response=p});
    assert.ok(response);assert.match(await (await response).text(),/SAMU/);
    assert.deepEqual(f.matches,[f.scope+'index.html']);
  });
}
test('não intercepta navegação de outro domínio',()=>{
  const f=fixture();let intercepted=false;
  f.events.fetch({request:{method:'GET',url:'https://other.test/',mode:'navigate'},respondWith:()=>intercepted=true});
  assert.equal(intercepted,false);
});
