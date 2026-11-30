import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../app.js',import.meta.url),'utf8');
const cut=(name,next)=>source.slice(source.indexOf('function '+name+'('),source.indexOf('function '+next+'(',source.indexOf('function '+name+'(')+1));
test('carga parcial não libera quem estava comprovadamente em atendimento',()=>{
  const busy=new Function('lastKnownBusyPeople','activeOccurrenceIdsSet','occurrenceTeam',
    cut('memberIsBusy','driverScopeForMember')+';return memberIsBusy;')(new Set(['p']),()=>new Set(),[]);
  assert.equal(busy({profissional_id:'p'}),true);
  assert.equal(busy({profissional_id:'other'}),false);
});
test('trocar para viatura parada há mais tempo não aumenta espera individual',()=>{
  const now=Date.parse('2026-11-28T13:00:00Z');
  const fn=new Function('memberIsBusy','lastPersonCompleted','minutesSinceIso','fixedVehicleForMemberType','vehicleBaseMinutes','currentPlantao',
    cut('personBaseMinutes','personOccurrenceCount')+';return personBaseMinutes;')(
      ()=>false,()=>null,iso=>Math.floor((now-Date.parse(iso))/60000),()=>({id:'v'}),()=>180,{iniciado_em:'2026-11-28T10:00:00Z'});
  assert.equal(fn({entrou_em:'2026-11-28T10:00:00Z',ultimo_retorno_em:'2026-11-28T12:00:00Z'},'USB'),60);
});
test('histórico de participação recupera contagem sem incluir QTA ou outro plantão',()=>{
  const fn=new Function('occurrenceTeam','occurrences','currentPlantao','handoffIncomingIds','norm',
    cut('personOccurrenceCount','vehicleOccurrenceCount')+';return personOccurrenceCount;')(
    ['a','b','q','old'].map(id=>({profissional_id:'p',ocorrencia_id:id})),
    [{id:'a',status:'FINALIZADA',plantao_id:'current'},{id:'b',status:'FINALIZADA',plantao_id:'current'},
      {id:'q',status:'QTA',plantao_id:'current'},{id:'old',status:'FINALIZADA',plantao_id:'older'}],
    {id:'current'},()=>[],s=>String(s||'').toUpperCase());
  assert.equal(fn({profissional_id:'p',ocorrencias_validas:0}),2);
});
test('permutas mantêm titular de origem mesmo ao mudar modo ou viatura',()=>{
  const fn=new Function('norm',cut('preservePermutaMetadata','assignProfessionalToVehicle').replace(/async\s*$/,'')+';return preservePermutaMetadata;')(s=>String(s||'').toUpperCase());
  const old={tipo_alteracao_escala:'PERMUTA',titular_profissional_id:'titular',nome_titular_escala:'TITULAR'};
  assert.equal(fn(old,{tipo_alteracao_escala:'FIXO',titular_profissional_id:'outro'}).titular_profissional_id,'titular');
  assert.equal(fn(old,{tipo_alteracao_escala:'FIXO'}).tipo_alteracao_escala,'PERMUTA');
});
