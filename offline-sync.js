// Regras puras da sincronização offline (sem rede e sem IndexedDB).
//
// 1) Quanto guardar no computador: plantões recentes, plantões abertos e
//    atendimentos ainda na rua. O histórico antigo continua no banco e é lido
//    online normalmente.
// 2) Como reenviar uma ação recusada por alteração concorrente: só os campos
//    que o operador mudou são reaplicados sobre a versão atual do banco. Se o
//    outro computador mudou o MESMO campo, ou se os dois mudaram a situação da
//    mesma linha (status, viatura, plantão...), a ação fica para conferência.

export const ACTIVE_OCCURRENCE = ['EM OCORRENCIA', 'RETORNANDO'];
export const SHIFT_TABLES = ['equipe_plantao', 'ocorrencias', 'revezamento_plantao',
  'prioridade_manual_revezamento', 'escala_interna_plantao', 'livro_plantao'];
export const RETENTION_TABLES = new Set([...SHIFT_TABLES, 'equipe_ocorrencia']);
export const RETENTION_DAYS = 3;
export const RETENTION_VERSION = 1;
const VOLATILE = new Set(['criado_em', 'atualizado_em', 'alterado_em']);

// Campos que descrevem a situação operacional. Se o banco mudou um deles desde
// que a ação foi feita, a ação não é reaplicada automaticamente.
export const CRITICAL_FIELDS = {
  plantoes: ['status', 'data_plantao', 'turno', 'ala', 'encerrado_em', 'repasse_plantao'],
  viaturas: ['status_atual', 'ativo', 'base_id', 'tipo'],
  equipe_plantao: ['status', 'plantao_id', 'profissional_id', 'viatura_id', 'tipo_escala', 'funcao',
    'grupo_revezamento', 'revezamento_tipo_viatura', 'saiu_em', 'tipo_alteracao_escala', 'titular_profissional_id'],
  ocorrencias: ['status', 'plantao_id', 'viatura_id', 'creditou_revezamento', 'chegada_qth_em',
    'qth_nao_informado', 'inicio_retorno_em', 'retorno_base_em', 'finalizado_em'],
  equipe_ocorrencia: ['ocorrencia_id', 'profissional_id', 'funcao', 'viatura_id'],
  profissionais: ['ativo', 'funcao_sistema', 'funcoes_habilitadas'],
  escala_interna_plantao: ['status', 'plantao_id', 'profissional_id', 'tipo_alteracao', 'codigo_posicao'],
  livro_plantao: ['plantao_id', 'parte_diaria'],
  prioridade_manual_revezamento: ['plantao_id', 'grupo', 'equipe_plantao_id', 'viatura_id', 'posicao'],
  revezamento_plantao: ['plantao_id', 'profissional_id', 'status'],
  usuarios_perfis: ['ativo', 'papel'],
  bases: ['nome', 'ativo']
};

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;
function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stable(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}
// Compara como o banco compara: horário pelo instante, número pelo valor e
// JSON sem depender da ordem das chaves.
export function sameField(left, right) {
  if (left == null || right == null) return left == null && right == null;
  if (typeof left === 'object' || typeof right === 'object') return stable(left) === stable(right);
  if (typeof left === 'string' && typeof right === 'string' && TIMESTAMP.test(left) && TIMESTAMP.test(right)) {
    const a = Date.parse(left.replace(' ', 'T')), b = Date.parse(right.replace(' ', 'T'));
    if (Number.isFinite(a) && Number.isFinite(b)) return a === b;
  }
  if ((typeof left === 'number' || typeof right === 'number') && String(left).trim() !== '' &&
      String(right).trim() !== '' && Number.isFinite(Number(left)) && Number.isFinite(Number(right))) {
    return Number(left) === Number(right);
  }
  return String(left) === String(right);
}
const relevant = key => key !== 'id' && key !== 'user_id' && !VOLATILE.has(key);
export function changedFields(before, after) {
  return Object.keys(after || {}).filter(key => relevant(key) && !sameField(before?.[key], after[key]));
}
function serverChangedFields(before, server) {
  return Object.keys(before || {}).filter(key => relevant(key) && !sameField(server?.[key], before[key]));
}
const conflict = reason => ({kind: 'conflict', reason});

// Resultado: keep (enviar esta versão), drop (já está igual no banco) ou conflict.
const OCC_RANK = {'EM OCORRENCIA': 1, 'RETORNANDO': 2, 'FINALIZADA': 3, 'QTA': 3, 'CANCELADA': 3};
const OCC_PROGRESS = ['status', 'chegada_qth_em', 'qth_nao_informado', 'inicio_retorno_em', 'retorno_base_em', 'finalizado_em'];
const VTR_RANK = {OCORRENCIA: 1, RETORNANDO: 2, BASE: 3};
const up = value => String(value ?? '').toUpperCase();
// free: campos que podem ser fundidos mesmo alterados do outro lado.
// useServer: campos alterados nos dois lados em que vale o que já está no banco.
export function progressRule(table, change, server, ours, theirs) {
  const none = {free: new Set(), useServer: new Set()};
  if (table === 'ocorrencias' && ours.some(key => OCC_PROGRESS.includes(key))) {
    const done = OCC_RANK[up(server.status)];
    const mine = ours.includes('status') ? OCC_RANK[up(change.after.status)] : done;
    if (!mine || !done) return none;
    if (mine < done) return {conflict: 'A ocorrência já avançou em outro computador.'};
    const free = new Set(OCC_PROGRESS.filter(key => theirs.includes(key)));
    // O mesmo horário marcado nos dois computadores: fica o primeiro (o do banco).
    const useServer = new Set(OCC_PROGRESS.filter(key => key !== 'status' && ours.includes(key) && theirs.includes(key) && server[key] != null));
    return {free, useServer};
  }
  if (table === 'viaturas' && ours.includes('status_atual') && theirs.includes('status_atual')) {
    const mine = VTR_RANK[up(change.after.status_atual)], there = VTR_RANK[up(server.status_atual)];
    if (mine && there && mine >= there) return {free: new Set(['status_atual']), useServer: new Set()};
  }
  return none;
}
export function rebaseChange(change, server) {
  const critical = CRITICAL_FIELDS[change.table] || null;
  if (change.before == null) {
    if (!server) return {kind: 'keep', change};
    const identical = Object.keys(change.after).every(key => !relevant(key) || sameField(server[key], change.after[key]));
    return identical ? {kind: 'drop'} : conflict('O registro já existe no banco com outro conteúdo.');
  }
  if (!server) return change.after == null ? {kind: 'drop'} : conflict('O registro foi removido em outro computador.');
  const theirs = serverChangedFields(change.before, server);
  if (change.after == null) {
    if (theirs.length && (!critical || theirs.some(key => critical.includes(key)))) {
      return conflict('O registro a remover foi alterado em outro computador.');
    }
    return {kind: 'keep', change: {...change, before: server}};
  }
  let ours = changedFields(change.before, change.after);
  // Ordem natural do atendimento (05/12): QTH registrado num computador e
  // retorno/base dado em outro não é conflito, desde que ninguém volte atrás.
  const progress = progressRule(change.table, change, server, ours, theirs);
  if (progress.conflict) return conflict(progress.conflict);
  ours = ours.filter(key => !progress.useServer.has(key));
  for (const key of ours) {
    if (progress.free.has(key)) continue;
    if (theirs.includes(key) && !sameField(server[key], change.after[key])) {
      return conflict('O mesmo dado (' + key + ') foi alterado nos dois computadores.');
    }
  }
  // Ex.: contador do revezamento somado aqui enquanto o outro computador mudou
  // a pessoa para o revezamento: as duas coisas valem. Já duas mudanças de
  // situação diferentes na mesma linha precisam do operador.
  const oursSituation = ours.some(key => !critical || critical.includes(key));
  const situation = theirs.filter(key => !ours.includes(key) && !progress.free.has(key) && !progress.useServer.has(key) && (!critical || critical.includes(key)));
  if (oursSituation && situation.length) return conflict('A situação mudou em outro computador (' + situation.join(', ') + ').');
  const missing = ours.filter(key => !sameField(server[key], change.after[key]));
  if (!missing.length) return {kind: 'drop'};
  const after = {...server};
  for (const key of ours) after[key] = change.after[key];
  return {kind: 'keep', change: {...change, before: server, after}};
}

// A conferência de disponibilidade só é renovada se nada essencial mudou.
export function rebaseGuard(guard, currentRows) {
  const keyOf = row => row.id ?? row.user_id;
  const expectedIds = guard.rows.map(row => String(row.id)).sort();
  const actualIds = currentRows.map(row => String(keyOf(row))).sort();
  if (JSON.stringify(expectedIds) !== JSON.stringify(actualIds)) {
    return conflict('A disponibilidade mudou em ' + guard.table + '.');
  }
  const critical = CRITICAL_FIELDS[guard.table] || null;
  const rows = [];
  for (const expected of guard.rows) {
    const current = currentRows.find(row => String(keyOf(row)) === String(expected.id));
    const fields = Object.keys(expected).filter(key => key !== 'id');
    const changed = fields.filter(key => relevant(key) && !sameField(current[key], expected[key]));
    if (changed.length && (!critical || changed.some(key => critical.includes(key)))) {
      return conflict('Um dado consultado mudou em ' + guard.table + ' (' + changed.join(', ') + ').');
    }
    const row = {id: expected.id};
    for (const key of fields) row[key] = current[key] ?? null;
    rows.push(row);
  }
  return {kind: 'keep', guard: {...guard, rows}};
}

// Pegada da ação: o que ela grava e o que ela conferiu antes de gravar.
export function footprint(action) {
  const writes = new Map(), reads = new Map();
  const add = (map, key, fields) => {
    const current = map.get(key);
    if (current === '*' || fields === '*') { map.set(key, '*'); return; }
    map.set(key, new Set([...(current || []), ...fields]));
  };
  for (const change of action.changes || []) {
    const key = change.table + ':' + change.id;
    add(writes, key, change.before == null || change.after == null ? '*' : changedFields(change.before, change.after));
  }
  for (const guard of action.guards || []) {
    for (const row of guard.rows || []) add(reads, guard.table + ':' + row.id, Object.keys(row).filter(key => key !== 'id'));
  }
  return {writes, reads};
}
function intersects(left, right) {
  for (const [key, fields] of left) {
    const other = right.get(key);
    if (!other) continue;
    if (fields === '*' || other === '*') return true;
    for (const field of fields) if (other.has(field)) return true;
  }
  return false;
}
// Uma ação depende de outra quando uma grava algo que a outra grava ou consultou.
export function dependsOn(later, earlier) {
  return intersects(later.writes, earlier.writes) || intersects(later.writes, earlier.reads) ||
    intersects(later.reads, earlier.writes);
}

export function isoDaysAgo(days, now = Date.now()) {
  return new Date(now - days * 86400000).toISOString().slice(0, 10);
}
export function retainedShiftIds({plantoes = [], occurrences = [], explicit = [], now = Date.now()} = {}) {
  const limit = isoDaysAgo(RETENTION_DAYS, now);
  const ids = new Set(explicit.filter(Boolean));
  for (const shift of plantoes) {
    if (shift?.id && (shift.status === 'ABERTO' || (shift.data_plantao && shift.data_plantao >= limit))) {
      ids.add(shift.id);
      // Plantão que recebeu atendimentos em continuidade: guardar também a origem.
      const source = shift.status === 'ABERTO' && shift.repasse_plantao?.incoming?.source_shift_id;
      if (typeof source === 'string' && source) ids.add(source);
    }
  }
  for (const occurrence of occurrences) {
    if (occurrence?.plantao_id && ACTIVE_OCCURRENCE.includes(occurrence.status)) ids.add(occurrence.plantao_id);
  }
  return ids;
}
export function retainedOccurrenceIds(occurrences, shiftIds) {
  return new Set(occurrences.filter(row => row?.id &&
    (shiftIds.has(row.plantao_id) || ACTIVE_OCCURRENCE.includes(row.status))).map(row => row.id));
}
export function retentionKeepsRow(table, row, shiftIds, occurrenceIds) {
  if (table === 'equipe_ocorrencia') return occurrenceIds.has(row.ocorrencia_id);
  if (table === 'ocorrencias' && ACTIVE_OCCURRENCE.includes(row.status)) return true;
  return shiftIds.has(row.plantao_id);
}
// Diz se a cópia local responde a esta consulta por completo.
export function retentionCovers(table, filters, {shiftIds, occurrenceIds, hasRow}) {
  const values = filter => filter.operator === 'in' ? filter.value : [filter.value];
  const find = column => filters.find(filter => filter.column === column && ['eq', 'in'].includes(filter.operator));
  const shift = find('plantao_id');
  if (shift && values(shift).every(id => shiftIds.has(id))) return true;
  if (table === 'ocorrencias') {
    const status = find('status');
    if (status && values(status).every(value => ACTIVE_OCCURRENCE.includes(value))) return true;
  }
  if (table === 'equipe_ocorrencia') {
    const occurrence = find('ocorrencia_id');
    if (occurrence && values(occurrence).every(id => occurrenceIds.has(id))) return true;
    // Usado para saber se a pessoa está empenhada agora: a cópia local guarda
    // todas as participações dos atendimentos ativos.
    const person = find('profissional_id');
    if (person && person.operator === 'eq') return true;
  }
  const id = find('id');
  if (id && values(id).every(value => hasRow(value))) return true;
  return false;
}
