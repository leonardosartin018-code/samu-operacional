import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyDriverRow, pendingTitulars, permutaObservationLines} from '../driver-permuta.js';

const escala = [
  {profissional_id: 'A', codigo_viatura: 'USA06', nome_referencia: 'SD A'},
  {profissional_id: 'B', codigo_viatura: 'USB06', nome_referencia: 'SD B'},
  {profissional_id: 'C', codigo_viatura: 'USB03', nome_referencia: 'SD C'}
];

test('titular da escala em outra viatura não é permuta', () => {
  // Caso de 01/12: o titular da USA 06 ficou na USB 06.
  const row = {id: 1, profissional_id: 'A', titular_profissional_id: 'B', tipo_alteracao_escala: 'PERMUTA'};
  assert.equal(classifyDriverRow(row, escala).state, 'scale');
});

test('fora da escala sem decisão precisa perguntar', () => {
  assert.equal(classifyDriverRow({id: 2, profissional_id: 'X'}, escala).state, 'decide');
  assert.equal(classifyDriverRow({id: 2, profissional_id: 'X', tipo_alteracao_escala: 'FIXO', titular_profissional_id: 'B'}, escala).state, 'decide');
});

test('permuta válida só por titular da escala do dia', () => {
  assert.equal(classifyDriverRow({profissional_id: 'X', tipo_alteracao_escala: 'PERMUTA', titular_profissional_id: 'C'}, escala).state, 'permuta');
  assert.equal(classifyDriverRow({profissional_id: 'X', tipo_alteracao_escala: 'PERMUTA', titular_profissional_id: 'Z'}, escala).state, 'decide');
  assert.equal(classifyDriverRow({profissional_id: 'X', tipo_alteracao_escala: 'EXTRA'}, escala).state, 'extra');
});

test('titulares disponíveis para permuta: fora de serviço e ainda não cobertos', () => {
  const ativos = [
    {id: 1, profissional_id: 'A'},
    {id: 2, profissional_id: 'X', tipo_alteracao_escala: 'PERMUTA', titular_profissional_id: 'C'},
    {id: 3, profissional_id: 'Y'}
  ];
  assert.deepEqual(pendingTitulars(escala, ativos).map(r => r.profissional_id), ['B']);
  // Ao revisar a própria linha 2, o titular que ela cobre volta para a lista.
  assert.deepEqual(pendingTitulars(escala, ativos, 2).map(r => r.profissional_id), ['B', 'C']);
});

test('texto das observações do Livro', () => {
  assert.deepEqual(permutaObservationLines([{substituto: 'CB SOUZA', titular: 'SD PEREIRA', viatura: 'USB 03', modo: 'REVEZAMENTO'}]),
    ['PERMUTA DE CONDUTOR: CB SOUZA tirou o serviço por SD PEREIRA (titular da escala), na USB 03 — REVEZAMENTO.']);
});
