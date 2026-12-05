import test from 'node:test';
import assert from 'node:assert/strict';
import {sameField, rebaseChange, rebaseGuard, footprint, dependsOn, retainedShiftIds,
  retainedOccurrenceIds, retentionKeepsRow, retentionCovers} from '../offline-sync.js';

const row = extra => ({id: 'm1', plantao_id: 'p1', status: 'ATIVO', viatura_id: 'v1', tipo_escala: 'FIXO EM VIATURA',
  funcao: 'Condutor', ocorrencias_validas: 2, pontuacao_revezamento: 2, ultimo_retorno_em: null, observacao: null,
  saida_prevista_em: null, ...extra});
const change = (before, after, table = 'equipe_plantao') => ({table, id: before?.id || after.id, before, after});

test('compara horários pelo instante, número pelo valor e JSON sem ordem de chaves', () => {
  assert.ok(sameField('2026-11-30T10:00:00.000Z', '2026-11-30T10:00:00+00:00'));
  assert.ok(sameField(3, '3'));
  assert.ok(sameField({b: 1, a: [1, {d: 2, c: 3}]}, {a: [1, {c: 3, d: 2}], b: 1}));
  assert.ok(!sameField('2026-11-30', '2026-12-01'));
  assert.ok(!sameField(null, ''));
});

test('contador somado offline e saída programada no outro computador valem os dois', () => {
  const before = row();
  const ours = change(before, {...before, ocorrencias_validas: 3, pontuacao_revezamento: 3, ultimo_retorno_em: '2026-11-30T12:00:00.000Z'});
  const server = {...before, saida_prevista_em: '2026-11-30T17:00:00+00:00', criado_em: 'x'};
  const result = rebaseChange(ours, server);
  assert.equal(result.kind, 'keep');
  assert.equal(result.change.after.saida_prevista_em, server.saida_prevista_em);
  assert.equal(result.change.after.ocorrencias_validas, 3);
  assert.deepEqual(result.change.before, server);
});

test('contador somado vale mesmo que o outro computador tenha mudado a pessoa para o revezamento', () => {
  const before = row();
  const ours = change(before, {...before, ocorrencias_validas: 3});
  const server = {...before, tipo_escala: 'REVEZAMENTO', viatura_id: null};
  const result = rebaseChange(ours, server);
  assert.equal(result.kind, 'keep');
  assert.equal(result.change.after.tipo_escala, 'REVEZAMENTO');
  assert.equal(result.change.after.ocorrencias_validas, 3);
});

test('mesmo dado com valores diferentes nos dois computadores vai para conferência', () => {
  const before = row({observacao: 'A'});
  const result = rebaseChange(change(before, {...before, observacao: 'B'}), {...before, observacao: 'C'});
  assert.equal(result.kind, 'conflict');
  assert.match(result.reason, /observacao/);
});

test('duas mudanças de situação diferentes na mesma linha vão para conferência', () => {
  const before = row();
  // Aqui: transferido para outra viatura. Lá: desescalado.
  const result = rebaseChange(change(before, {...before, viatura_id: 'v2'}), {...before, status: 'INATIVO'});
  assert.equal(result.kind, 'conflict');
  assert.match(result.reason, /status/);
});

test('mudança igual já aplicada pelo outro computador não é reenviada', () => {
  const before = {id: 'v1', status_atual: 'BASE', nome: 'USB 01'};
  const result = rebaseChange(change(before, {...before, status_atual: 'PANE'}, 'viaturas'), {...before, status_atual: 'PANE'});
  assert.equal(result.kind, 'drop');
});

test('registro removido ou criado com outro conteúdo não é sobrescrito', () => {
  const before = row();
  assert.equal(rebaseChange(change(before, {...before, observacao: 'x'}), null).kind, 'conflict');
  assert.equal(rebaseChange(change(null, row({observacao: 'novo'})), row({observacao: 'outro'})).kind, 'conflict');
  assert.equal(rebaseChange(change(null, row()), row()).kind, 'drop');
  assert.equal(rebaseChange(change(null, row()), null).kind, 'keep');
});

test('tabela sem regra conhecida nunca é fundida automaticamente', () => {
  const before = {id: 'x', a: 1, b: 1};
  assert.equal(rebaseChange(change(before, {...before, a: 2}, 'tabela_nova'), {...before, b: 2}).kind, 'conflict');
});

test('conferência de disponibilidade: anotação nova no plantão não bloqueia, plantão encerrado bloqueia', () => {
  const guard = {table: 'plantoes', filters: [], rows: [{id: 'p1', status: 'ABERTO', observacao: 'a'}]};
  const ok = rebaseGuard(guard, [{id: 'p1', status: 'ABERTO', observacao: 'b'}]);
  assert.equal(ok.kind, 'keep');
  assert.equal(ok.guard.rows[0].observacao, 'b');
  assert.equal(rebaseGuard(guard, [{id: 'p1', status: 'ENCERRADO', observacao: 'a'}]).kind, 'conflict');
  // A viatura ganhou um atendimento ativo em outro computador.
  const empty = {table: 'ocorrencias', filters: [], rows: []};
  assert.equal(rebaseGuard(empty, [{id: 'o9'}]).kind, 'conflict');
});

test('ação seguinte só espera quando depende da ação em conflito', () => {
  const blocked = footprint({changes: [change(row(), {...row(), observacao: 'x'})], guards: []});
  const independent = footprint({changes: [change({id: 'v2', status_atual: 'BASE'}, {id: 'v2', status_atual: 'PANE'}, 'viaturas')], guards: []});
  const sameField = footprint({changes: [change(row(), {...row(), observacao: 'y'})], guards: []});
  const otherField = footprint({changes: [change(row(), {...row(), ocorrencias_validas: 9})], guards: []});
  const readsIt = footprint({changes: [], guards: [{table: 'equipe_plantao', rows: [{id: 'm1', observacao: 'x'}]}]});
  assert.equal(dependsOn(independent, blocked), false);
  assert.equal(dependsOn(sameField, blocked), true);
  assert.equal(dependsOn(otherField, blocked), false);
  assert.equal(dependsOn(readsIt, blocked), true);
  const created = footprint({changes: [change(null, {id: 'o1', status: 'EM OCORRENCIA'}, 'ocorrencias')], guards: []});
  const qth = footprint({changes: [change({id: 'o1', chegada_qth_em: null}, {id: 'o1', chegada_qth_em: 'x'}, 'ocorrencias')], guards: []});
  assert.equal(dependsOn(qth, created), true);
});

test('guarda no computador plantões recentes, abertos e de atendimentos na rua', () => {
  const now = Date.parse('2026-11-30T12:00:00Z');
  const plantoes = [
    {id: 'hoje', data_plantao: '2026-11-30', status: 'ABERTO'},
    {id: 'ontem', data_plantao: '2026-11-29', status: 'ENCERRADO'},
    {id: 'antigo', data_plantao: '2026-10-01', status: 'ENCERRADO'},
    {id: 'esquecido', data_plantao: '2026-09-01', status: 'ABERTO'},
    {id: 'rua', data_plantao: '2026-11-01', status: 'ENCERRADO'}
  ];
  const occurrences = [
    {id: 'o-rua', plantao_id: 'rua', status: 'RETORNANDO'},
    {id: 'o-antiga', plantao_id: 'antigo', status: 'FINALIZADA'},
    {id: 'o-hoje', plantao_id: 'hoje', status: 'FINALIZADA'}
  ];
  const shifts = retainedShiftIds({plantoes, occurrences, explicit: [], now});
  assert.deepEqual([...shifts].sort(), ['esquecido', 'hoje', 'ontem', 'rua']);
  const kept = retainedOccurrenceIds(occurrences, shifts);
  assert.deepEqual([...kept].sort(), ['o-hoje', 'o-rua']);
  assert.equal(retentionKeepsRow('equipe_ocorrencia', {ocorrencia_id: 'o-antiga'}, shifts, kept), false);
  assert.equal(retentionKeepsRow('equipe_plantao', {plantao_id: 'ontem'}, shifts, kept), true);
});

test('consulta local é respondida só quando a cópia está completa para ela', () => {
  const sets = {shiftIds: new Set(['hoje']), occurrenceIds: new Set(['o1']), hasRow: id => id === 'o1'};
  const eq = (column, value) => ({column, operator: 'eq', value});
  const inn = (column, value) => ({column, operator: 'in', value});
  assert.ok(retentionCovers('equipe_plantao', [eq('plantao_id', 'hoje'), eq('status', 'ATIVO')], sets));
  assert.ok(!retentionCovers('equipe_plantao', [eq('plantao_id', 'antigo')], sets));
  assert.ok(retentionCovers('ocorrencias', [eq('viatura_id', 'v1'), inn('status', ['EM OCORRENCIA', 'RETORNANDO'])], sets));
  assert.ok(!retentionCovers('ocorrencias', [inn('status', ['FINALIZADA'])], sets));
  assert.ok(retentionCovers('equipe_ocorrencia', [inn('ocorrencia_id', ['o1'])], sets));
  assert.ok(!retentionCovers('equipe_ocorrencia', [inn('ocorrencia_id', ['o1', 'velha'])], sets));
  assert.ok(retentionCovers('ocorrencias', [eq('id', 'o1')], sets));
  assert.ok(!retentionCovers('ocorrencias', [eq('id', 'velha')], sets));
});

test('plantão aberto há dias mantém o plantão de origem da continuidade', () => {
  const now = Date.parse('2026-11-30T12:00:00Z');
  const plantoes = [
    {id: 'longo', data_plantao: '2026-11-20', status: 'ABERTO', repasse_plantao: {incoming: {source_shift_id: 'origem'}}},
    {id: 'origem', data_plantao: '2026-11-19', status: 'ENCERRADO'}
  ];
  assert.deepEqual([...retainedShiftIds({plantoes, occurrences: [], now})].sort(), ['longo', 'origem']);
});

// 05/12: ordem natural do atendimento entre dois computadores.
test('QTH num computador e retorno em outro: junta as duas', () => {
  const before = {id: 'o1', status: 'EM OCORRENCIA', chegada_qth_em: null, inicio_retorno_em: null};
  const server = {...before, chegada_qth_em: '2026-12-05T11:22:35Z'};
  const after = {...before, status: 'RETORNANDO', inicio_retorno_em: '2026-12-05T12:00:00Z'};
  const r = rebaseChange({table: 'ocorrencias', id: 'o1', before, after}, server);
  assert.equal(r.kind, 'keep');
  assert.equal(r.change.after.chegada_qth_em, '2026-12-05T11:22:35Z');
  assert.equal(r.change.after.status, 'RETORNANDO');
});
test('retorno numa ocorrência já finalizada em outro computador: conflito', () => {
  const before = {id: 'o1', status: 'EM OCORRENCIA', inicio_retorno_em: null, finalizado_em: null};
  const server = {...before, status: 'FINALIZADA', finalizado_em: '2026-12-05T13:00:00Z'};
  const after = {...before, status: 'RETORNANDO', inicio_retorno_em: '2026-12-05T12:00:00Z'};
  assert.equal(rebaseChange({table: 'ocorrencias', id: 'o1', before, after}, server).kind, 'conflict');
});
test('QTH marcado tarde depois do retorno dado em outro computador: junta', () => {
  const before = {id: 'o1', status: 'EM OCORRENCIA', chegada_qth_em: null, inicio_retorno_em: null};
  const server = {...before, status: 'RETORNANDO', inicio_retorno_em: '2026-12-05T12:00:00Z'};
  const after = {...before, chegada_qth_em: '2026-12-05T11:20:00Z'};
  const r = rebaseChange({table: 'ocorrencias', id: 'o1', before, after}, server);
  assert.equal(r.kind, 'keep');
  assert.equal(r.change.after.status, 'RETORNANDO');
  assert.equal(r.change.after.chegada_qth_em, '2026-12-05T11:20:00Z');
});
test('retorno dado nos dois computadores: fica o horário do primeiro', () => {
  const before = {id: 'o1', status: 'EM OCORRENCIA', inicio_retorno_em: null};
  const server = {...before, status: 'RETORNANDO', inicio_retorno_em: '2026-12-05T12:00:00Z'};
  const after = {...before, status: 'RETORNANDO', inicio_retorno_em: '2026-12-05T12:00:40Z'};
  const r = rebaseChange({table: 'ocorrencias', id: 'o1', before, after}, server);
  assert.ok(['drop', 'keep'].includes(r.kind));
  if (r.kind === 'keep') assert.equal(r.change.after.inicio_retorno_em, '2026-12-05T12:00:00Z');
});
test('viatura: base depois do retorno dado em outro computador junta; voltar atrás é conflito', () => {
  const before = {id: 'v1', status_atual: 'OCORRENCIA'};
  assert.equal(rebaseChange({table: 'viaturas', id: 'v1', before, after: {...before, status_atual: 'BASE'}}, {...before, status_atual: 'RETORNANDO'}).kind, 'keep');
  assert.equal(rebaseChange({table: 'viaturas', id: 'v1', before, after: {...before, status_atual: 'RETORNANDO'}}, {...before, status_atual: 'BASE'}).kind, 'conflict');
});
