import * as defaultStore from './offline-store.js';
import {matchesFilters, scopeCovers, tableRows, materializedTables, applyChanges, queryRows, queryResult, sameValue} from './offline-query.js';
import {OFFLINE_SCHEMA} from './offline-schema.js';
import {runLocalRpc} from './offline-rpc.js';
import {ACTIVE_OCCURRENCE, SHIFT_TABLES, RETENTION_TABLES, RETENTION_VERSION, rebaseChange, rebaseGuard,
  footprint, dependsOn, retainedShiftIds, retainedOccurrenceIds, retentionKeepsRow, retentionCovers} from './offline-sync.js';

const TABLES = new Set([
  ...Object.keys(OFFLINE_SCHEMA), 'bases', 'usuarios_perfis',
  'escala_fixa_anapolis', 'escala_fixa_interna_anapolis', 'revezamento_plantao'
]);
const VOLATILE = new Set(['criado_em', 'atualizado_em', 'alterado_em']);
const CANCELLED = 'Operação cancelada pelo operador.';
const PRUNE_INTERVAL_MS = 30 * 60000;
const copy = value => structuredClone(value);
const rowKey = row => row.id || row.user_id;
const localError = message => ({data: null, error: {code: 'SAMU_LOCAL', message}});
// O banco recebe sempre o mesmo conteúdo para o mesmo UUID (recibo idempotente).
const wireAction = item => ({id: item.id, label: item.label, createdAt: item.createdAt,
  changes: item.changes, guards: item.guards});

class LocalQuery {
  constructor(owner, table) {
    this.owner = owner;
    this.spec = {table, method: 'select', filters: [], orders: [], selection: '*', offset: 0,
      limit: null, cardinality: null, returned: true};
  }
  select(selection = '*') { this.spec.selection = selection; this.spec.returned = true; return this; }
  insert(values) { return this.write('insert', values); }
  upsert(values, options = {}) { this.spec.conflict = options.onConflict; return this.write('upsert', values); }
  update(values) { return this.write('update', values); }
  delete() { return this.write('delete', null); }
  write(method, values) { Object.assign(this.spec, {method, values, returned: false}); return this; }
  eq(column, value) { this.spec.filters.push({column, value, operator: 'eq'}); return this; }
  is(column, value) { this.spec.filters.push({column, value, operator: 'is'}); return this; }
  in(column, value) { this.spec.filters.push({column, value, operator: 'in'}); return this; }
  order(column, options = {}) { this.spec.orders.push({column, ...options}); return this; }
  range(start, end) { this.spec.offset = start; this.spec.limit = end - start + 1; return this; }
  limit(value) { this.spec.limit = value; return this; }
  single() { this.spec.cardinality = 'single'; return this; }
  maybeSingle() { this.spec.cardinality = 'maybeSingle'; return this; }
  then(resolve, reject) {
    this.promise ||= this.owner.execute(this.spec);
    return this.promise.then(resolve, reject);
  }
}

export function createOfflineClient(remote, {onStatus, onChange, onRollback, beforeAction, store = defaultStore} = {}) {
  const {readLocalState, saveLocalState, withLocalLock} = store;
  let userId = null;
  let state = null;
  let draft = null;
  let action = null;
  let connected = navigator.onLine;
  let flushing = false;
  let lastError = '';
  let shellReady = false;
  let timer;
  let refreshing = false;
  let destroyed = false;
  let offlineIdentity = false;
  let userActionInFlight = false;
  let viewCache = null;
  let lastPrune = 0;
  // Depois de uma falha de rede, voltar a tentar o banco sozinho (sem ficar
  // preso na cópia local enquanto o computador continua com internet).
  let lastRemoteFailure = 0;
  let conflictsRetriedOnOpen = false;
  // 06/12 — decisão do Leonardo: OFFLINE DESLIGADO. Toda ação é enviada na hora;
  // sem internet nada é gravado (sem fila guardada, sem conflito na volta).
  // Para religar o modo offline: ONLINE_ONLY = false.
  const ONLINE_ONLY = true;
  const openedAt = Date.now();
  const OFFLINE_BLOCK = 'SEM INTERNET: a ação NÃO foi gravada. Anote no papel e lance quando a internet voltar.';
  const REMOTE_RETRY_MS = 15000;

  // Revisão compartilhada entre abas: evita reler e regravar todo o banco local
  // a cada consulta. Na dúvida (sem marcação), relê do IndexedDB.
  const revisionKey = id => 'samu-offline-rev:' + id;
  function storedRevision(id) {
    try { return localStorage.getItem(revisionKey(id)); } catch { return null; }
  }
  async function persist(next) {
    next.revision = crypto.randomUUID();
    try {
      await saveLocalState(next);
    } finally {
      try { localStorage.setItem(revisionKey(next.userId), next.revision); }
      catch { try { localStorage.removeItem(revisionKey(next.userId)); } catch {} }
    }
  }

  function conflictsOf(current = state) {
    return (current?.pending || []).filter(item => item.error).map(item => ({
      id: item.id, label: item.label, createdAt: item.createdAt, error: item.error, errorCode: item.errorCode || ''
    }));
  }
  function status() {
    const conflicts = conflictsOf();
    const first = conflicts[0];
    return {onlineOnly: ONLINE_ONLY, connected: connected && navigator.onLine, shellReady, prepared: !!state?.prepared, pending: state?.pending.length || 0,
      syncing: flushing, busy: !!action || userActionInFlight, error: lastError,
      conflict: first ? first.label + ': ' + first.error : '', conflicts,
      waiting: (state?.pending || []).filter(item => item.waitingFor && !item.error).length,
      lastSync: state?.lastSync || null, userId, archiveCount: state?.archives.length || 0};
  }
  function notify() { onStatus?.(status()); }
  function view() {
    if (draft) return draft;
    if (viewCache?.state === state && viewCache.revision === state.revision) return viewCache.tables;
    viewCache = {state, revision: state.revision, tables: materializedTables(state)};
    return viewCache.tables;
  }
  function retentionReady() {
    return state?.retention?.version === RETENTION_VERSION;
  }
  function retentionSets(tables) {
    const shiftIds = retainedShiftIds({plantoes: tableRows(tables, 'plantoes'),
      occurrences: tableRows(tables, 'ocorrencias'), explicit: state.retention?.shiftIds || []});
    return {shiftIds, occurrenceIds: retainedOccurrenceIds(tableRows(tables, 'ocorrencias'), shiftIds)};
  }
  function isCovered(spec) {
    if (RETENTION_TABLES.has(spec.table) && retentionReady()) {
      const tables = view();
      return retentionCovers(spec.table, spec.filters, {...retentionSets(tables),
        hasRow: id => !!tables[spec.table]?.[id]});
    }
    // O próprio perfil guardado (o mesmo que liberou a abertura offline).
    if (spec.table === 'usuarios_perfis' && spec.filters.length === 1 && spec.filters[0].column === 'user_id' &&
      spec.filters[0].operator === 'eq' && state.tables.usuarios_perfis?.[spec.filters[0].value]) return true;
    return (state.scopes[spec.table] || []).some(scope => scopeCovers(scope, spec.filters));
  }
  function rememberScope(spec) {
    const scopes = state.scopes[spec.table] ||= [];
    if (!scopes.some(scope => scopeCovers(scope, spec.filters))) scopes.push(copy(spec.filters));
  }
  function pruneTables(target) {
    if (!retentionReady()) return;
    const sets = retentionSets(materializedTables(target));
    for (const table of RETENTION_TABLES) {
      const rows = target.tables[table];
      if (!rows) continue;
      for (const [id, row] of Object.entries(rows)) {
        if (!retentionKeepsRow(table, row, sets.shiftIds, sets.occurrenceIds)) delete rows[id];
      }
    }
    lastPrune = Date.now();
  }
  // fresh=true: toda GRAVAÇÃO relê o IndexedDB antes, mesmo com outra aba
  // de versão anterior aberta. Consultas usam a cópia em memória quando a
  // revisão compartilhada confirma que nada mudou.
  async function locked(callback, fresh = false) {
    if (!userId) throw new Error('Entre no sistema antes de acessar os dados locais.');
    return withLocalLock(userId, async () => {
      const known = storedRevision(userId);
      if (fresh || !state || state.userId !== userId || !known || state.revision !== known) {
        state = await readLocalState(userId);
      }
      return callback();
    });
  }
  const lockedFresh = callback => locked(callback, true);
  function fail(message, alreadyNotified = false) {
    if (action) {
      action.error ||= String(message);
      action.alreadyNotified ||= alreadyNotified;
    }
  }
  function guard(spec) {
    if (!action || action.changes.size) return;
    // Antes de alterar dados, guardar a versão consultada no começo da ação.
    const fields = spec.selection.includes('*') ? null : spec.selection.split(',').filter(key => !key.includes('('));
    const rows = tableRows(action.start, spec.table).filter(row => matchesFilters(row, spec.filters));
    const key = JSON.stringify([spec.table, spec.filters, fields]);
    if (action.guards.some(item => item.key === key)) return;
    if (action.guards.length >= 96) throw new Error('Consultas demais na mesma ação. Divida a alteração em grupos menores.');
    action.guards.push({key, table: spec.table, filters: copy(spec.filters),
      rows: rows.map(row => {
        const result = {};
        for (const name of fields || Object.keys(row)) {
          if (!VOLATILE.has(name)) result[name] = row[name] ?? null;
        }
        result.id = rowKey(row);
        return result;
      })});
  }
  function remoteQuery(table, filters, orders = []) {
    let query = remote.from(table).select('*');
    for (const {column, operator, value} of filters) query = query[operator](column, value);
    for (const {column, ...options} of orders) query = query.order(column, options);
    const primaryKey = table === 'usuarios_perfis' ? 'user_id' : 'id';
    if (!orders.some(order => order.column === primaryKey)) query = query.order(primaryKey);
    return query;
  }
  async function fetchRows(spec) {
    const query = remoteQuery(spec.table, spec.filters, spec.orders || []);
    // Paginar os cadastros que ultrapassam o limite padrão da API.
    const rows = [];
    let offset = 0;
    while (true) {
      const result = await query.range(offset, offset + 499).abortSignal(AbortSignal.timeout(8000));
      if (result.error) {
        if (result.status >= 500 || !result.error.code || /fetch|network|abort|timeout/i.test(result.error.message)) {
          connected = false;
          lastRemoteFailure = Date.now();
          throw new Error('Conexão indisponível.');
        }
        throw Object.assign(new Error(result.error.message), {remote: true});
      }
      rows.push(...result.data);
      if (result.data.length < 500) break;
      offset += 500;
    }
    connected = true;
    return rows;
  }
  async function fetchChunked(table, column, ids) {
    const rows = [];
    for (let index = 0; index < ids.length; index += 100) {
      rows.push(...await fetchRows({table, filters: [{column, operator: 'in', value: ids.slice(index, index + 100)}]}));
    }
    return rows;
  }
  function sameRow(left, right) {
    return !!left && JSON.stringify(left) === JSON.stringify(right);
  }
  async function read(spec) {
    const tryRemote = !action && navigator.onLine && !offlineIdentity &&
      (connected || Date.now() - lastRemoteFailure > REMOTE_RETRY_MS);
    if (tryRemote) {
      try {
        const rows = await fetchRows(spec);
        let outside = null;
        await locked(async () => {
          const plan = () => {
            const table = state.tables[spec.table] ||= {};
            const retention = RETENTION_TABLES.has(spec.table) && retentionReady();
            const sets = retention ? retentionSets(view()) : null;
            const kept = retention ? rows.filter(row => retentionKeepsRow(spec.table, row, sets.shiftIds, sets.occurrenceIds)) : rows;
            const previous = Object.values(table).filter(row => matchesFilters(row, spec.filters));
            const unchanged = previous.length === kept.length && kept.every(row => sameRow(table[rowKey(row)], row)) &&
              (retention || (state.scopes[spec.table] || []).some(scope => scopeCovers(scope, spec.filters)));
            const prune = retention && Date.now() - lastPrune > PRUNE_INTERVAL_MS;
            return {table, retention, kept, previous, unchanged, prune};
          };
          let current = plan();
          if (current.kept.length !== rows.length) outside = rows.filter(row => !current.kept.includes(row));
          // Sem mudança: nenhuma leitura ou gravação do IndexedDB.
          if (current.unchanged && !current.prune) return;
          state = await readLocalState(userId);
          current = plan();
          for (const row of current.previous) delete current.table[rowKey(row)];
          for (const row of current.kept) current.table[rowKey(row)] = row;
          if (!current.retention) rememberScope(spec);
          else if (current.prune) pruneTables(state);
          await persist(state);
        });
        // Histórico antigo: mostrar o que veio do banco sem guardar no computador.
        if (outside) {
          const base = view();
          const rowsById = {...(base[spec.table] || {})};
          for (const row of outside) rowsById[rowKey(row)] ||= row;
          return queryResult(copy(queryRows({...base, [spec.table]: rowsById}, spec)), spec.cardinality);
        }
        return queryResult(copy(queryRows(view(), spec)), spec.cardinality);
      } catch (error) {
        if (error.remote) throw error;
        if (!isCovered(spec)) throw new Error('Estes dados ainda não foram preparados neste computador. Conecte à internet.');
      }
    }
    if (!isCovered(spec)) {
      // Durante uma gravação com internet, buscar no banco o que falta na cópia
      // local em vez de cancelar (computador novo ou cópia desatualizada).
      if (action && navigator.onLine && !offlineIdentity) {
        try {
          const rows = await fetchRows(spec);
          for (const row of rows) {
            const key = rowKey(row);
            for (const target of [action.start, draft, state.tables]) {
              const table = target[spec.table] ||= {};
              if (!(key in table)) table[key] = row;
            }
          }
          if (!RETENTION_TABLES.has(spec.table)) rememberScope(spec);
          guard(spec);
          return queryResult(copy(queryRows(view(), spec)), spec.cardinality);
        } catch (error) {
          if (error.remote) throw error;
        }
      }
      console.warn('Consulta fora da cópia local', spec.table, JSON.stringify(spec.filters));
      throw new Error('Consulta indisponível na cópia local (' + spec.table + '). Conecte à internet para carregá-la.');
    }
    guard(spec);
    return queryResult(copy(queryRows(view(), spec)), spec.cardinality);
  }
  function record(table, before, after) {
    const id = rowKey(after || before);
    const key = table + ':' + id;
    const previous = action.changes.get(key);
    action.changes.set(key, {table, id, before: previous ? previous.before : copy(before), after: copy(after)});
    const rows = draft[table] ||= {};
    if (after) rows[id] = copy(after);
    else delete rows[id];
  }
  async function write(spec) {
    if (!action) return transaction('Atualizar ' + spec.table, () => write(spec));
    if (!state.prepared) throw new Error('A preparação offline precisa terminar antes de gravar.');
    const profile = state.tables.usuarios_perfis?.[userId];
    if (!profile?.ativo || !['ADMIN', 'RADIO_OPERADOR'].includes(profile.papel)) {
      throw new Error('Este perfil não pode alterar o plantão.');
    }
    const schema = OFFLINE_SCHEMA[spec.table];
    if (!schema) throw new Error('Esta tabela é somente leitura na operação local.');
    if (['update', 'delete'].includes(spec.method) && !spec.filters.length) {
      throw new Error('A gravação precisa identificar os registros.');
    }
    let affected = [];
    const existing = tableRows(draft, spec.table);
    if (spec.method === 'insert' || spec.method === 'upsert') {
      const values = Array.isArray(spec.values) ? spec.values : [spec.values];
      for (const input of values) {
        const keys = spec.conflict ? spec.conflict.split(',') : ['id'];
        const before = spec.method === 'upsert'
          ? existing.find(row => keys.every(key => input[key] != null && sameValue(row[key], input[key]))) || null : null;
        if (input.id && !before && draft[spec.table]?.[input.id]) throw new Error('Registro local duplicado.');
        const defaults = {};
        if (!before) {
          for (const [column, value] of Object.entries(schema.defaults)) {
            defaults[column] = value === '$now' ? new Date().toISOString() : value;
          }
        }
        const after = {...defaults, ...before, ...input, id: before?.id || input.id || crypto.randomUUID()};
        for (const column of Object.keys(after)) {
          if (!schema.columns.includes(column)) throw new Error('Coluna não reconhecida: ' + column);
        }
        record(spec.table, before, after);
        affected.push(after);
      }
    } else {
      affected = existing.filter(row => matchesFilters(row, spec.filters));
      if (spec.method === 'update') {
        if (Object.keys(spec.values).some(key => key === 'id' || !schema.columns.includes(key))) {
          throw new Error('Coluna inválida para edição.');
        }
        affected = affected.map(before => {
          const after = {...before, ...spec.values};
          record(spec.table, before, after);
          return after;
        });
      } else {
        for (const before of affected) record(spec.table, before, null);
      }
    }
    return queryResult(copy(affected), spec.cardinality, spec.returned);
  }
  async function execute(spec) {
    try {
      if (!state) throw new Error('Acesso local ainda não inicializado.');
      return spec.method === 'select' ? await read(spec) : await write(spec);
    } catch (error) {
      fail(error.message);
      lastError = error.message;
      notify();
      return localError(error.message);
    }
  }
  async function transaction(label, callback) {
    if (action) return callback();
    if (ONLINE_ONLY && (!navigator.onLine || offlineIdentity)) {
      lastError = OFFLINE_BLOCK;
      notify();
      await onRollback?.(lastError, {alreadyNotified: false, changed: false});
      return localError(lastError);
    }
    let committedCallbacks = [];
    let committedId = null;
    try {
      const result = await lockedFresh(async () => {
        const initial = view();
        draft = copy(initial);
        action = {id: crypto.randomUUID(), label, createdAt: new Date().toISOString(),
          changes: new Map(), guards: [], start: initial, error: null, afterCommit: []};
        notify();
        let result;
        try {
          result = await callback();
          if (action.error === CANCELLED && !action.changes.size) return result;
          if (action.error) {
            const error = new Error(action.error);
            error.alreadyNotified = action.alreadyNotified;
            throw error;
          }
          const changes = [...action.changes.values()].filter(item =>
            JSON.stringify(item.before) !== JSON.stringify(item.after));
          if (changes.length) {
            const pending = {id: action.id, label, createdAt: action.createdAt,
              changes, guards: action.guards.map(({key, ...guard}) => guard)};
            if (changes.length > 500 || new Blob([JSON.stringify(pending)]).size > 1800000) {
              throw new Error('A ação excede o tamanho permitido. Faça a alteração em grupos menores.');
            }
            // As tabelas confirmadas não mudam aqui; somente a fila recebe a ação.
            committedId = pending.id;
            const committedState = {...state, pending: [...state.pending, pending]};
            // Nenhuma confirmação local acontece antes deste commit atômico.
            await persist(committedState);
            state = committedState;
            lastError = '';
          }
          committedCallbacks = action.afterCommit;
          return result;
        } catch (error) {
          error.rollbackNeeded = action.changes.size > 0;
          throw error;
        } finally {
          draft = null;
          action = null;
          notify();
        }
      });
      if (ONLINE_ONLY && committedId) {
        const failure = await sendNow(committedId);
        if (failure) {
          lastError = 'Alteração NÃO gravada: ' + failure;
          notify();
          onChange?.();
          await onRollback?.(lastError, {alreadyNotified: false, changed: true});
          return localError(lastError);
        }
      } else queueMicrotask(() => synchronize());
      // v62: fechar janela / baixar PDF só depois que o servidor confirmou a gravação.
      for (const callback of committedCallbacks) {
        try { callback(); }
        catch (error) {
          lastError = 'Ação salva localmente. Não foi possível atualizar a tela: ' + error.message;
          notify();
        }
      }
      return result;
    } catch (error) {
      lastError = 'Alteração cancelada: ' + error.message;
      notify();
      await onRollback?.(lastError, {alreadyNotified: error.alreadyNotified, changed: error.rollbackNeeded});
      return localError(lastError);
    }
  }
  async function rpc(name, params) {
    return transaction('Operação ' + name, async () => {
      try {
        return {data: await runLocalRpc(name, params, {
          from: table => new LocalQuery(api, table),
          rows: (table, filters = []) => {
            const projection = {
              ocorrencias: 'id,plantao_id,viatura_id,status,inicio_retorno_em,creditou_revezamento,acionada_em',
              profissionais: 'id,ativo,funcao_sistema,nome_completo',
              bases: 'id,nome'
            };
            guard({table, filters, selection: projection[table] || '*'});
            return tableRows(view(), table).filter(row => matchesFilters(row, filters));
          },
          userId
        }), error: null};
      } catch (error) {
        fail(error.message);
        return localError(error.message);
      }
    });
  }

  // Refaz a ação recusada sobre a versão atual do banco, campo a campo.
  async function rebaseAction(item) {
    const changes = [];
    const byTable = new Map();
    for (const change of item.changes) {
      if (!byTable.has(change.table)) byTable.set(change.table, []);
      byTable.get(change.table).push(change.id);
    }
    const server = new Map();
    for (const [table, ids] of byTable) {
      for (const row of await fetchChunked(table, table === 'usuarios_perfis' ? 'user_id' : 'id', [...new Set(ids)])) {
        server.set(table + ':' + rowKey(row), row);
      }
    }
    for (const change of item.changes) {
      const result = rebaseChange(change, server.get(change.table + ':' + change.id) || null);
      if (result.kind === 'conflict') return result;
      if (result.kind === 'keep') changes.push(result.change);
    }
    const guards = [];
    for (const guardItem of item.guards || []) {
      const current = await fetchRows({table: guardItem.table, filters: guardItem.filters});
      const result = rebaseGuard(guardItem, current);
      if (result.kind === 'conflict') return result;
      guards.push(result.guard);
    }
    if (!changes.length) return {kind: 'drop'};
    return {kind: 'keep', item: {...item, changes, guards, rebasedAt: new Date().toISOString()}};
  }
  const transient = response => response.status >= 500 || ['57014', '55P03'].includes(response.error?.code) ||
    !response.error?.code || /fetch|network|abort|timeout/i.test(response.error?.message || '');
  async function send(item) {
    return remote.rpc('samu_aplicar_acao_offline', {p_action: wireAction(item)})
      .abortSignal(AbortSignal.timeout(12000));
  }
  async function updateItem(id, patch) {
    return lockedFresh(async () => {
      const index = state.pending.findIndex(entry => entry.id === id);
      if (index < 0) throw new Error('A fila mudou durante o envio.');
      const next = {...state.pending[index], ...patch};
      for (const [key, value] of Object.entries(patch)) if (value === undefined) delete next[key];
      state.pending[index] = next;
      await persist(state);
      return next;
    });
  }

  async function synchronize() {
    if (destroyed || !userId || flushing || action || !navigator.onLine) return;
    const syncUser = userId;
    const wasConnected = connected;
    flushing = true;
    notify();
    let drained = false, applied = false;
    try {
      // Separar o bloqueio de envio do bloqueio da gravação local.
      // Uma conexão lenta não impede o rádio de continuar trabalhando.
      await withLocalLock(syncUser + '-envio', async () => {
        const authentication = await Promise.race([
          remote.auth.getSession(),
          new Promise(resolve => setTimeout(() => resolve({data: {session: null}}), 6000))
        ]);
        const {data: {session}, error: sessionError} = authentication;
        if (sessionError || session?.user.id !== syncUser) {
          throw new Error('Entre novamente na mesma conta para enviar as pendências.');
        }
        const profile = await remote.from('usuarios_perfis').select('*').eq('user_id', syncUser)
          .maybeSingle().abortSignal(AbortSignal.timeout(5000));
        if (profile.error) {
          connected = false;
          throw new Error('Conexão indisponível. A cópia local continua disponível.');
        }
        connected = true;
        offlineIdentity = false;
        await lockedFresh(async () => {
          const profiles = state.tables.usuarios_perfis ||= {};
          if (profile.data) profiles[syncUser] = profile.data;
          else delete profiles[syncUser];
          await persist(state);
        });
        if (!profile.data?.ativo) {
          throw new Error('O perfil não está autorizado.');
        }
        if (state.pending.length && !['ADMIN', 'RADIO_OPERADOR'].includes(profile.data.papel)) {
          throw new Error('O perfil precisa de autorização para enviar as pendências.');
        }
        // Uma ação em conflito não segura as demais: só esperam as que dependem dela.
        await archiveClosedShiftConflicts();
        // Uma vez por abertura: reenviar as recusadas com as regras atuais de
        // fusão (ex.: QTH num computador e retorno em outro, corrigido em 05/12).
        if (!conflictsRetriedOnOpen) {
          conflictsRetriedOnOpen = true;
          await lockedFresh(async () => {
            let changed = false;
            state.pending = state.pending.map(item => {
              if (!item.error) return item;
              changed = true;
              const {error, errorCode, errorAt, ...rest} = item;
              return rest;
            });
            if (changed) await persist(state);
          });
        }
        const blocked = [];
        let index = 0;
        let stopped = false;
        while (!stopped && !destroyed && userId === syncUser && navigator.onLine) {
          let item = await locked(async () => copy(state.pending[index] || null));
          if (!item) break;
          const print = footprint(item);
          if (item.error) { blocked.push({id: item.id, print}); index++; continue; }
          const blocker = blocked.find(entry => dependsOn(print, entry.print));
          if (blocker) {
            if (item.waitingFor !== blocker.id) await updateItem(item.id, {waitingFor: blocker.id});
            blocked.push({id: item.id, print});
            index++;
            continue;
          }
          if (item.waitingFor) item = await updateItem(item.id, {waitingFor: undefined});
          let response = await send(item);
          if (response.error && !transient(response) && ['40001', 'PT409'].includes(response.error.code)) {
            // Recusada por mudança no banco: tentar uma vez a fusão campo a campo.
            let rebased;
            try { rebased = await rebaseAction(item); }
            catch (error) {
              if (/Conexão indisponível/.test(error.message)) { stopped = true; lastError = 'Conexão interrompida. As pendências continuam neste computador.'; break; }
              rebased = {kind: 'conflict', reason: error.message};
            }
            if (rebased.kind === 'drop') {
              await lockedFresh(async () => {
                state.pending = state.pending.filter(entry => entry.id !== item.id);
                await persist(state);
              });
              applied = true;
              continue;
            }
            if (rebased.kind === 'keep') {
              // Guardar antes de enviar: um reenvio usa exatamente o mesmo conteúdo.
              item = await updateItem(item.id, rebased.item);
              response = await send(item);
            } else {
              response = {error: {code: '40001', message: response.error.message + ' ' + rebased.reason}};
            }
          }
          if (response.error) {
            if (transient(response)) {
              connected = false;
              lastError = 'Conexão interrompida. As pendências continuam neste computador.';
              break;
            }
            if (response.error.code === 'PGRST202') {
              lastError = 'Preparação do banco offline pendente de instalação.';
              break;
            }
            if (/plantão foi encerrado/i.test(response.error.message || '')) {
              // Ação de um plantão já encerrado nunca será aceita: arquivar sozinha
              // (fica em "Baixar cópia das pendências") em vez de lotar a tela.
              await archiveItems([item.id], 'Plantão já encerrado: ' + response.error.message);
              continue;
            }
            await updateItem(item.id, {error: response.error.message, errorCode: response.error.code, errorAt: new Date().toISOString()});
            blocked.push({id: item.id, print: footprint(item)});
            lastError = 'Uma ação precisa de conferência. As demais continuam sendo enviadas.';
            index++;
            continue;
          }
          if (response.data?.id !== item.id || !response.data.appliedAt) {
            throw new Error('Confirmação do banco incompleta. A ação permanece na fila local.');
          }
          await lockedFresh(async () => {
            const position = state.pending.findIndex(entry => entry.id === item.id);
            if (position < 0) throw new Error('A fila mudou durante o envio.');
            applyChanges(state.tables, state.pending[position].changes);
            state.pending.splice(position, 1);
            state.lastSync = response.data.appliedAt;
            await persist(state);
            drained = !state.pending.length;
          });
          applied = true;
          if (!blocked.length) lastError = '';
        }
        if (drained) lastError = '';
      });
    } catch (error) {
      lastError = error.message;
    } finally {
      flushing = false;
      notify();
    }
    // Modo só online: o que ficou recusado depois da tentativa ao abrir sai da
    // tela (vai para "Baixar cópia das pendências").
    if (ONLINE_ONLY && conflictsRetriedOnOpen && !flushing && connected) {
      const leftover = (state?.pending || []).filter(entry => entry.error && Date.parse(entry.createdAt || 0) < openedAt).map(entry => entry.id);
      if (leftover.length) { await archiveItems(leftover, 'Recusada (modo offline desligado)'); applied = true; }
    }
    if (applied || drained || (!wasConnected && connected)) onChange?.({applied});
  }
  async function retryConflicts(id = null) {
    if (action) throw new Error('Aguarde a gravação atual.');
    await lockedFresh(async () => {
      let changed = false;
      state.pending = state.pending.map(item => {
        if (!item.error || (id && item.id !== id)) return item;
        changed = true;
        const {error, errorCode, errorAt, ...rest} = item;
        return rest;
      });
      if (changed) await persist(state);
    });
    lastError = '';
    notify();
    await synchronize();
  }
  // Descarta somente a ação em conflito. Ela fica guardada no arquivo de pendências.
  // Envia a ação agora e espera o banco. Devolve o motivo da falha (ou '').
  // Se não entrou, a ação sai da fila e a tela volta ao que está no banco.
  async function sendNow(id) {
    const started = Date.now();
    while (Date.now() - started < 20000) {
      if (flushing) { await new Promise(r => setTimeout(r, 250)); continue; }
      await synchronize();
      const item = (state?.pending || []).find(entry => entry.id === id);
      if (!item) return '';
      if (item.error) {
        await archiveItems([id], 'Recusada pelo banco: ' + item.error);
        return item.error;
      }
      if (!connected || !navigator.onLine) {
        await archiveItems([id], 'Sem conexão no envio');
        return 'a conexão caiu antes de o banco confirmar. Confira e faça de novo.';
      }
      if (!flushing) {
        await archiveItems([id], 'Aguardando outra ação');
        return 'há outra ação na frente esperando conferência.';
      }
    }
    await archiveItems([id], 'Tempo esgotado');
    return 'o banco demorou a responder. Confira e faça de novo.';
  }
  async function archiveItems(ids, reason) {
    const set = new Set(ids);
    await lockedFresh(async () => {
      const items = state.pending.filter(entry => set.has(entry.id));
      if (!items.length) return;
      state.archives.push({createdAt: new Date().toISOString(), reason, actions: items});
      state.pending = state.pending.filter(entry => !set.has(entry.id)).map(entry => {
        if (!set.has(entry.waitingFor)) return entry;
        const {waitingFor, ...rest} = entry;
        return rest;
      });
      await persist(state);
    });
  }
  // Conflitos antigos que só mexem em plantões ENCERRADOS nunca serão aceitos:
  // vão sozinhos para o arquivo (05/12: 20 ações de outubro a 26/11 paradas na tela).
  async function archiveClosedShiftConflicts() {
    const shifts = view().plantoes || {};
    const closed = id => String(shifts[id]?.status || '').toUpperCase() === 'ENCERRADO';
    const ids = [];
    for (const item of state?.pending || []) {
      if (!item.error) continue;
      if (/plantão foi encerrado/i.test(item.error)) { ids.push(item.id); continue; }
      const touched = new Set();
      for (const change of item.changes || []) {
        for (const row of [change.after, change.before]) {
          if (!row) continue;
          if (change.table === 'plantoes' && row.id) touched.add(row.id);
          if (row.plantao_id) touched.add(row.plantao_id);
        }
      }
      if (touched.size && [...touched].every(closed)) { ids.push(item.id); continue; }
      // Sem ligação com plantão aberto (ex.: situação de viatura de dias atrás) e
      // recusada há mais de 24 h: não tem mais como valer. Ações do plantão aberto
      // nunca são arquivadas por idade.
      if (!touched.size && Date.now() - Date.parse(item.createdAt || 0) > 24 * 3600 * 1000) ids.push(item.id);
    }
    if (ids.length) await archiveItems(ids, 'Plantão já encerrado: arquivada automaticamente');
  }
  async function discardConflicts() {
    if (flushing || action) throw new Error('Aguarde o envio ou a gravação atual antes de descartar.');
    const ids = (state?.pending || []).filter(entry => entry.error).map(entry => entry.id);
    if (!ids.length) return;
    await archiveItems(ids, 'Descartadas pelo operador após conflito');
    lastError = '';
    notify();
    onChange?.();
    await synchronize();
  }
  async function discardConflict(id) {
    if (flushing || action) throw new Error('Aguarde o envio ou a gravação atual antes de descartar.');
    await lockedFresh(async () => {
      const item = state.pending.find(entry => entry.id === id);
      if (!item?.error) throw new Error('Esta ação não está mais em conflito.');
      state.archives.push({createdAt: new Date().toISOString(), reason: 'Descartada pelo operador após conflito',
        actions: [item]});
      state.pending = state.pending.filter(entry => entry.id !== id).map(entry => {
        if (entry.waitingFor !== id) return entry;
        const {waitingFor, ...rest} = entry;
        return rest;
      });
      await persist(state);
    });
    lastError = '';
    notify();
    onChange?.();
    await synchronize();
  }
  async function setUser(id, {offline = false} = {}) {
    offlineIdentity = offline;
    connected = offline ? false : navigator.onLine;
    if (userId === id && state) return;
    if (userId) {
      await withLocalLock(userId + '-envio', async () => {});
      await withLocalLock(userId, async () => {});
    }
    userId = id;
    state = id ? await readLocalState(id) : null;
    viewCache = null;
    if (id) localStorage.setItem('samu-offline-usuario', id);
    notify();
  }
  // Guarda neste computador os cadastros, os plantões recentes e abertos e
  // todos os atendimentos na rua. O histórico antigo é consultado online.
  async function prepare(plantaoId) {
    if (!userId || action || refreshing || !navigator.onLine) return;
    refreshing = true;
    try {
      const capabilities = await remote.rpc('samu_offline_capacidades')
        .abortSignal(AbortSignal.timeout(6000));
      if (capabilities.error || capabilities.data?.version !== 1) {
        throw new Error('O banco ainda não confirmou a instalação desta versão offline.');
      }
      const full = {};
      for (const table of ['bases', 'viaturas', 'profissionais', 'plantoes', 'escala_fixa_anapolis', 'escala_fixa_interna_anapolis']) {
        full[table] = await fetchRows({table, filters: []});
      }
      const active = await fetchRows({table: 'ocorrencias', filters: [{column: 'status', operator: 'in', value: ACTIVE_OCCURRENCE}]});
      const shiftIds = [...retainedShiftIds({plantoes: full.plantoes, occurrences: active, explicit: [plantaoId]})];
      const shiftRows = {};
      for (const table of SHIFT_TABLES) shiftRows[table] = await fetchChunked(table, 'plantao_id', shiftIds);
      const occurrences = new Map([...shiftRows.ocorrencias, ...active].map(row => [row.id, row]));
      const links = await fetchChunked('equipe_ocorrencia', 'ocorrencia_id', [...occurrences.keys()]);
      await lockedFresh(async () => {
        for (const [table, rows] of Object.entries(full)) {
          state.tables[table] = Object.fromEntries(rows.map(row => [rowKey(row), row]));
          state.scopes[table] = [[]];
        }
        for (const table of SHIFT_TABLES) {
          const rows = table === 'ocorrencias' ? [...occurrences.values()] : shiftRows[table];
          state.tables[table] = Object.fromEntries(rows.map(row => [rowKey(row), row]));
          state.scopes[table] = [];
        }
        state.tables.equipe_ocorrencia = Object.fromEntries(links.map(row => [rowKey(row), row]));
        state.scopes.equipe_ocorrencia = [];
        state.retention = {version: RETENTION_VERSION, shiftIds, preparedAt: new Date().toISOString()};
        state.prepared = true;
        lastPrune = Date.now();
        await persist(state);
      });
      navigator.storage?.persist?.().catch(() => {});
      lastError = '';
    } catch (error) {
      lastError = 'Preparação incompleta: ' + error.message;
    } finally {
      refreshing = false;
      notify();
    }
  }
  async function resumeIdentity() {
    const id = localStorage.getItem('samu-offline-usuario');
    if (!id) return null;
    const stored = await readLocalState(id);
    if (!stored.prepared || !stored.tables.usuarios_perfis?.[id]?.ativo) return null;
    return {user: {id}, offline: true};
  }
  async function archivePending() {
    if (flushing || action) throw new Error('Aguarde o envio ou a gravação atual antes de arquivar.');
    await lockedFresh(async () => {
      state.archives.push({createdAt: new Date().toISOString(), actions: state.pending});
      state.pending = [];
      state.prepared = false;
      state.scopes = {};
      delete state.retention;
      await persist(state);
    });
    lastError = '';
    notify();
    onChange?.();
  }
  function exportPending() {
    const blob = new Blob([JSON.stringify({userId, exportedAt: new Date().toISOString(),
      pending: state.pending, archives: state.archives}, null, 2)], {type: 'application/json'});
    const anchor = document.createElement('a');
    const url = URL.createObjectURL(blob);
    anchor.href = url;
    anchor.download = 'samu-pendencias-' + new Date().toISOString().slice(0, 10) + '.json';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const api = {
    from(table) {
      if (!TABLES.has(table)) throw new Error('Tabela não preparada para uso local: ' + table);
      return new LocalQuery(api, table);
    },
    execute, rpc, transaction, setUser, prepare, synchronize, resumeIdentity,
    async userAction(label, callback) {
      if (userActionInFlight) return localError('Aguarde a gravação da ação anterior.');
      userActionInFlight = true;
      notify();
      try { await beforeAction?.(); return await transaction(label, callback); }
      finally { userActionInFlight = false; notify(); }
    },
    status, fail, archivePending, exportPending, retryConflicts, discardConflict, discardConflicts,
    afterCommit(callback) {
      if (!action) return false;
      action.afterCommit.push(callback);
      return true;
    },
    cancel() { if (action) action.error = CANCELLED; },
    setShellReady(value) { shellReady = value; notify(); },
    async clearIdentity() {
      localStorage.removeItem('samu-offline-usuario');
      await setUser(null);
    },
    destroy() { destroyed = true; clearInterval(timer); }
  };
  window.addEventListener('online', () => { connected = true; notify(); synchronize(); });
  window.addEventListener('offline', () => { connected = false; notify(); });
  timer = setInterval(() => synchronize(), 15000);
  return api;
}
