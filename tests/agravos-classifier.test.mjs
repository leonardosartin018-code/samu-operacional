import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyOccurrence, summarizeAgravos } from '../agravos-classifier.js';

const cat = (natureza, observacao = '') => classifyOccurrence({ natureza, observacao }).categoria;

test('trânsito: carro x moto, moto x carro, queda de moto, atropelamento', () => {
  assert.equal(cat('CARRO X MOTO'), 'Acidente de trânsito — carro x moto');
  assert.equal(cat('colisão moto x carro'), 'Acidente de trânsito — carro x moto');
  assert.equal(cat('QUEDA DE MOTO'), 'Acidente de trânsito — queda de moto');
  assert.equal(cat('atropelamento'), 'Atropelamento');
  assert.equal(cat('CAPOTAMENTO'), 'Acidente de trânsito — outros');
});

test('violência: arma branca, arma de fogo, agressão; agitado não é agressão', () => {
  assert.equal(cat('FAB'), 'Ferimento por arma branca');
  assert.equal(cat('vítima de facada'), 'Ferimento por arma branca');
  assert.equal(cat('PAF'), 'Ferimento por arma de fogo');
  assert.equal(cat('agressão física'), 'Agressão física');
  assert.equal(cat('PACIENTE AGRESSIVO'), 'Psiquiátrico');
});

test('naturezas reais do sistema', () => {
  assert.equal(cat('QUEDA DA PROPRIA ALTURA'), 'Queda da própria altura');
  assert.equal(cat('PRESSAÕ ALTA'), 'Cardiovascular');
  assert.equal(cat('DOR NO PEITO'), 'Cardiovascular');
  assert.equal(cat('CONVULSÃO'), 'Neurológico');
  assert.equal(cat('DPOC'), 'Respiratório');
  assert.equal(cat('PSQUIATRICO'), 'Psiquiátrico');
  assert.equal(cat('SURTO'), 'Psiquiátrico');
  assert.equal(cat('VOMITOS E DOR ABDOMINAL'), 'Gastrointestinal');
  assert.equal(cat('MAL CLINICO'), 'Clínico geral / mal-estar');
  assert.equal(cat('CORUMBA X HECAD 202604051786'), 'Transferência inter-hospitalar');
  assert.equal(cat('UPA PED PARA HEG / TOMO'), 'Transferência inter-hospitalar');
  assert.equal(cat('TONTURA E FALTA DE AR'), 'Respiratório');
});

test('sem natureza usa a observação; sem nada fica "Sem natureza informada"', () => {
  assert.equal(cat('LANÇAMENTO INDIVIDUAL', 'Vítima de queda de moto na GO'), 'Acidente de trânsito — queda de moto');
  assert.equal(cat(null), 'Sem natureza informada');
  assert.equal(cat('63'), 'Sem natureza informada');
});

test('linhas do sistema na observação não classificam', () => {
  assert.equal(cat('', 'Município: Anápolis\nENVIO ADICIONAL (APOIO) CONFIRMADO PELO RÁDIO'), 'Sem natureza informada');
});

test('possível Maria da Penha: explícito ou agressão + vínculo', () => {
  assert.equal(classifyOccurrence({ natureza: 'MARIA DA PENHA' }).mariaDaPenha, true);
  assert.equal(classifyOccurrence({ natureza: 'AGRESSÃO', observacao: 'agredida pelo companheiro' }).mariaDaPenha, true);
  assert.equal(classifyOccurrence({ natureza: 'FACADA', observacao: 'ex-marido' }).mariaDaPenha, true);
  assert.equal(classifyOccurrence({ natureza: 'AGRESSÃO', observacao: 'briga em bar' }).mariaDaPenha, false);
  assert.equal(classifyOccurrence({ natureza: 'QUEDA DA PROPRIA ALTURA', observacao: 'idosa em casa' }).mariaDaPenha, false);
});

test('resumo conta por categoria e grupo', () => {
  const s = summarizeAgravos([{ natureza: 'CARRO X MOTO' }, { natureza: 'CARRO X MOTO' }, { natureza: 'DOR NO PEITO' }, { natureza: 'MARIA DA PENHA' }]);
  assert.equal(s.total, 4);
  assert.equal(s.rows[0].categoria, 'Acidente de trânsito — carro x moto');
  assert.equal(s.rows[0].total, 2);
  assert.equal(s.mariaDaPenha, 1);
  assert.deepEqual(s.groups.map(g => g.grupo), ['CAUSAS EXTERNAS', 'CLÍNICO']);
});

import { NATUREZAS_SAMU, searchNaturezas } from '../naturezas-samu.js';
test('toda natureza pré-definida cai numa categoria (nunca "não classificado")', () => {
  for (const n of NATUREZAS_SAMU) {
    const c = classifyOccurrence({ natureza: n.nome });
    assert.notEqual(c.grupo, 'NÃO CLASSIFICADO', n.nome);
  }
});
test('naturezas da lista caem na categoria certa', () => {
  assert.equal(cat('Queda de altura – Da própria altura'), 'Queda da própria altura');
  assert.equal(cat('Tentativa de autoextermínio – Por arma branca'), 'Tentativa de suicídio / autoagressão');
  assert.equal(cat('Agressão – Por animal (picada, mordida)'), 'Acidente com animal');
  assert.equal(cat('Agressão – Sexual'), 'Violência sexual');
  assert.equal(cat('Acidente de trânsito – Veículo de grande porte x moto'), 'Acidente de trânsito — carro x moto');
  assert.equal(cat('Emergência clínica – Problemas respiratórios'), 'Respiratório');
  assert.equal(cat('Transporte – Hospital x residência'), 'Transferência inter-hospitalar');
  assert.equal(classifyOccurrence({ natureza: 'Agressão – Física • VIOLÊNCIA DOMÉSTICA' }).mariaDaPenha, true);
});
test('busca acha pelo exemplo', () => {
  assert.equal(searchNaturezas('facada')[0].nome, 'Agressão – Por arma branca');
  assert.equal(searchNaturezas('carro moto')[0].nome, 'Acidente de trânsito – Carro x moto');
  assert.ok(searchNaturezas('').length > 0);
});
