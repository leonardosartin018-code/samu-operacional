import test from 'node:test';import assert from 'node:assert/strict';import {renderFleetOverview} from '../operator-panels.js';
const context={isAnapolisVehicle:v=>v.city==='ANAPOLIS',vehicleType:v=>v.type,statusInfo:v=>({key:v.status,label:v.status}),crewCompleteness:v=>({state:v.complete?'complete':'empty'}),onJump:()=>{}};
test('remove resumo de Anápolis e mantém contagem regional por disponibilidade real',()=>{
  const root={innerHTML:'',querySelectorAll:()=>[]};
  renderFleetOverview(root,[
    {id:'a',city:'ANAPOLIS',type:'USA',status:'base',complete:true,nome:'USA01'},
    {id:'r1',city:'REGIONAL',type:'USB',status:'base',complete:true,bases:{nome:'Alexânia'}},
    {id:'r2',city:'REGIONAL',type:'USB',status:'base',complete:false,bases:{nome:'Abadiânia'}},
    {id:'r3',city:'REGIONAL',type:'USA',status:'occurrence',complete:true,bases:{nome:'Alexânia'}}
  ],context);
  assert.doesNotMatch(root.innerHTML,/overview-anapolis|Ver viaturas/);
  assert.match(root.innerHTML,/3 viaturas/);
  assert.match(root.innerHTML,/<b>1<\/b> QRV/);
  assert.match(root.innerHTML,/<b>1<\/b> Em ocorrência/);
  assert.match(root.innerHTML,/<b>1<\/b> indisponíveis/);
});
test('cidades e nomes de viatura são escapados antes de inserir no painel clicável',()=>{const root={innerHTML:'',querySelectorAll:()=>[]};renderFleetOverview(root,[{id:'r1',city:'REGIONAL',type:'USB',status:'occurrence',nome:'USB <img src=x>',bases:{nome:'<script>base</script>'}}],context);assert.equal(root.innerHTML.includes('<img'),false);assert.equal(root.innerHTML.includes('<script>'),false);assert.match(root.innerHTML,/&lt;script&gt;/);assert.match(root.innerHTML,/state-occurrence/);});
