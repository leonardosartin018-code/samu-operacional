import test from 'node:test';
import assert from 'node:assert/strict';
import {findAddressConflicts,addressFingerprint} from '../address-conflicts.js';
const active={id:'o1',viatura_id:'v1',numero:'80',status:'EM OCORRENCIA',endereco:'Rua São João, 20',bairro:'Jardim Europa'};
const target={endereco:'R. Sao Joao, nº 20',bairro:'JD. Europa'};
test('reconhece acento, pontuação e abreviação no mesmo endereço',()=>{
  const matches=findAddressConflicts(target,[active]);
  assert.equal(matches.length,1);assert.equal(matches[0].addressMatch,'same-number');
});
test('números diferentes na mesma rua não são tratados como duplicados',()=>{
  assert.equal(findAddressConflicts({...target,endereco:'Rua São João, 200'},[active]).length,0);
});
test('número ausente gera aviso possível, sem inventar certeza',()=>{
  assert.equal(findAddressConflicts({...target,endereco:'Rua São João'},[active])[0].addressMatch,'possible');
});
test('logradouro numérico preserva número da rua e número da casa',()=>{
  assert.deepEqual(addressFingerprint('Rua 14, 20'),{street:'RUA 14',house:'20',valid:true});
  assert.equal(findAddressConflicts({endereco:'Rua 14, 20'},[{...active,endereco:'Rua 15, 20'}]).length,0);
});
test('municípios e bairros conhecidos diferentes não geram o mesmo alerta',()=>{
  assert.equal(findAddressConflicts({...target,municipio:'Alexânia'},[{...active,observacao:'Município: Anápolis\nPaciente: exemplo'}]).length,0);
  assert.equal(findAddressConflicts({...target,bairro:'Centro'},[active]).length,0);
});
test('não considera finalizadas, canceladas, individuais ou repete o mesmo registro',()=>{
  const rows=[active,active,{...active,id:'done',status:'FINALIZADA'},{...active,id:'qta',status:'QTA'},{...active,id:'cancel',status:'CANCELADA'},{...active,id:'individual',viatura_id:null}];
  assert.equal(findAddressConflicts(target,rows).length,1);
  assert.equal(findAddressConflicts({endereco:''},rows).length,0);
});
test('retorno permanece identificado para conferência do rádio',()=>{
  assert.equal(findAddressConflicts(target,[{...active,status:'RETORNANDO'}])[0].status,'RETORNANDO');
});
