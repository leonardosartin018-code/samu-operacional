import test from 'node:test';
import assert from 'node:assert/strict';
import {buildCrewReorganization} from '../crew-reorganization.js';
const vehicles=Array.from({length:6},(_,i)=>({id:'v'+i,nome:'USB '+(i+1),tipo:'USB',bases:{nome:'ANÁPOLIS'},ativo:true,status_atual:'BASE'}));
vehicles.push({id:'moto',nome:'MR',tipo:'MOTOLANCIA',bases:{nome:'ANAPOLIS'}});
const drivers=Array.from({length:6},(_,i)=>({id:'d'+i,profissional_id:'pd'+i,plantao_id:'p',funcao:'Condutor',tipo_escala:'REVEZAMENTO',grupo_revezamento:'USB_CONDUTOR',status:'ATIVO',
  entrou_em:'2026-11-28T10:00:00Z',ocorrencias_validas:i,pontuacao_revezamento:i+1,ultimo_retorno_em:'2026-11-28T12:00:00Z',
  ...(i>2?{tipo_alteracao_escala:'PERMUTA',titular_profissional_id:'titular'+i}:{})}));
const techs=Array.from({length:4},(_,i)=>({id:'t'+i,profissional_id:'pt'+i,plantao_id:'p',funcao:'Técnico de Enfermagem',tipo_escala:'FIXO EM VIATURA',viatura_id:'v'+i,status:'ATIVO'}));
const moto=Array.from({length:2},(_,i)=>({id:'n'+i,profissional_id:'pn'+i,plantao_id:'p',funcao:'MOTOLANCIA '+(i+1),tipo_escala:'FIXO EM VIATURA',viatura_id:'moto',status:'ATIVO',
  profissionais:{funcao_sistema:'Enfermeiro',funcoes_habilitadas:['Motolância']},ocorrencias_validas:2}));
const apply=(members,changes)=>members.map(m=>({...m,...changes.find(c=>c.id===m.id)?.patch}));
const plan=(members,choices,extra={})=>buildCrewReorganization({members,vehicles,choices,at:'2026-11-28T13:00:00Z',actor:'RÁDIO FICTÍCIO',...extra});
test('três mudanças do plantão preservam pessoas, contadores, enfermagem e permutas',()=>{
  let members=[...drivers,...techs,...moto];
  members=apply(members,plan(members,moto.map((m,i)=>({id:m.id,kind:'CLINICAL',vehicleId:'v'+(i+4)}))));
  assert.ok(members.filter(m=>m.funcao==='Enfermeiro').every(m=>m.ocorrencias_validas===2));
  members=apply(members,plan(members,drivers.map((m,i)=>({id:m.id,kind:'FIX',vehicleId:'v'+i}))));
  assert.equal(members.filter(m=>m.tipo_escala==='FIXO EM VIATURA').length,12);
  members=apply(members,plan(members,[{id:'t0',kind:'LEAVE'},...drivers.map(m=>({id:m.id,kind:'ROTATE'}))],{reason:'Saída antecipada'}));
  assert.equal(members.find(m=>m.id==='t0').status,'INATIVO');
  assert.equal(members.filter(m=>['Enfermeiro','Técnico de Enfermagem'].includes(m.funcao)&&m.status==='ATIVO'&&m.viatura_id).length,5);
  for(const original of drivers){
    const current=members.find(m=>m.id===original.id);
    for(const key of ['profissional_id','entrou_em','ocorrencias_validas','pontuacao_revezamento','ultimo_retorno_em','tipo_alteracao_escala','titular_profissional_id'])assert.equal(current[key],original[key],key);
    assert.equal(current.tipo_escala,'REVEZAMENTO');assert.equal(current.viatura_id,null);
  }
});
test('não autoriza enfermagem só por a pessoa estar na motolância',()=>{
  assert.throws(()=>plan([{...moto[0],profissionais:{funcao_sistema:'Motolância'}}],[{id:'n0',kind:'CLINICAL',vehicleId:'v4'}]),/habilitação/);
});
test('destino já ocupado não é sobrescrito nem dupla seleção é aceita',()=>{
  assert.throws(()=>plan([...drivers,...techs],drivers.slice(0,2).map(m=>({id:m.id,kind:'FIX',vehicleId:'v0'}))),/duas pessoas/);
  assert.throws(()=>plan([...drivers,...techs],[{id:'d0',kind:'FIX',vehicleId:'v0'},{id:'d0',kind:'FIX',vehicleId:'v1'}]),/repetido/);
});
test('fixar condutor requer enfermagem confirmada',()=>{
  assert.throws(()=>plan(drivers,[{id:'d0',kind:'FIX',vehicleId:'v0'}]),/enfermagem confirmada/);
});
test('busy pode passar ao revezamento sem apagar ocorrência, mas não transferir',()=>{
  const fixed={...drivers[0],tipo_escala:'FIXO EM VIATURA',viatura_id:'v0'};
  const changes=plan([fixed,...techs],[{id:'d0',kind:'ROTATE'}],{busyByPerson:new Map([['pd0','v0']])});
  assert.equal(changes[0].patch.viatura_id,null);
  assert.match(changes[0].description,/após retorno/);
  assert.throws(()=>plan(moto,[{id:'n0',kind:'CLINICAL',vehicleId:'v4'}],{busyByPerson:new Map([['pn0','moto']])}),/aguarde/i);
});
test('saída sem motivo ou em atendimento é recusada',()=>{
  assert.throws(()=>plan(techs,[{id:'t0',kind:'LEAVE'}]),/motivo/);
  assert.throws(()=>plan(techs,[{id:'t0',kind:'LEAVE'}],{reason:'Saída',busyByPerson:new Map([['pt0','v0']])}),/retorno/);
});
