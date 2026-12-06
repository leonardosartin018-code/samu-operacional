const FIELD_NAMES = {
  destino: 'destino da vítima', status_atual: 'situação da viatura', status: 'situação', observacao: 'observação',
  viatura_id: 'viatura', tipo_escala: 'fixo/revezamento', funcao: 'função', numero: 'número da ocorrência',
  natureza: 'natureza', chegada_qth_em: 'chegada ao QTH', inicio_retorno_em: 'início do retorno',
  retorno_base_em: 'chegada à base', finalizado_em: 'finalização', saida_prevista_em: 'saída programada',
  profissional_id: 'profissional', plantao_id: 'plantão', encerrado_em: 'encerramento do plantão',
  repasse_plantao: 'passagem do plantão', grupo_revezamento: 'grupo do revezamento', saiu_em: 'saída da equipe'
};
const TABLE_NAMES = {equipe_plantao: 'escala', equipe_ocorrencia: 'equipe da ocorrência', ocorrencias: 'ocorrência',
  viaturas: 'viatura', plantoes: 'plantão', livro_plantao: 'Livro', escala_interna_plantao: 'serviço interno',
  prioridade_manual_revezamento: 'ordem manual', profissionais: 'cadastro'};
// Mensagem do banco em linguagem do rádio, sem identificadores internos.
export function conflictText(message) {
  return String(message || '')
    .replace(/\s*\([0-9a-f]{8}-[0-9a-f-]{27,}\)/gi, '')
    .replace(/\b(equipe_plantao|equipe_ocorrencia|ocorrencias|viaturas|plantoes|livro_plantao|escala_interna_plantao|prioridade_manual_revezamento|profissionais)\b/g,
      table => TABLE_NAMES[table])
    .replace(/\(([a-z_, ]+)\)/g, (_, list) => '(' + list.split(/,\s*/).map(key => FIELD_NAMES[key] || key.replace(/_/g, ' ')).join(', ') + ')')
    .replace(/Confira antes de continuar\.\s*/g, '')
    .replace(/Alteração concorrente em ([^.]+)\.\s*/, 'Outro computador também mudou esta $1. ')
    .trim();
}
const time = value => {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleTimeString('pt-BR', {hour: '2-digit', minute: '2-digit'}) : '';
};
function renderConflicts(status) {
  const root = document.getElementById('offlineConflicts');
  if (!root) return;
  const list = status.conflicts || [];
  root.hidden = !list.length;
  const wasOpen = !!root.querySelector('details[open]');
  root.replaceChildren();
  if (!list.length) return;
  // Uma linha só; a lista fica recolhida (pedido do Leonardo, 05/12).
  const bar = document.createElement('div');
  bar.className = 'offline-conflicts-bar';
  const title = document.createElement('span');
  title.className = 'offline-conflicts-title';
  title.textContent = list.length === 1 ? '1 ação não foi aceita pelo banco.' : list.length + ' ações não foram aceitas pelo banco.';
  const all = document.createElement('button');
  all.type = 'button'; all.className = 'btn danger'; all.dataset.conflictDiscardAll = '1';
  all.textContent = list.length === 1 ? 'Descartar' : 'Descartar todas';
  bar.append(title, all);
  const details = document.createElement('details');
  details.open = wasOpen;
  const summary = document.createElement('summary');
  summary.textContent = 'Ver quais são';
  details.append(summary);
  for (const item of list) {
    const row = document.createElement('div');
    row.className = 'offline-conflict';
    const text = document.createElement('div');
    const name = document.createElement('strong');
    name.textContent = (time(item.createdAt) ? time(item.createdAt) + ' · ' : '') + item.label;
    const reason = document.createElement('small');
    reason.textContent = conflictText(item.error);
    text.append(name, reason);
    const retry = document.createElement('button');
    retry.type = 'button'; retry.className = 'btn'; retry.dataset.conflictRetry = item.id;
    retry.textContent = 'Tentar de novo';
    const discard = document.createElement('button');
    discard.type = 'button'; discard.className = 'btn danger'; discard.dataset.conflictDiscard = item.id;
    discard.textContent = 'Descartar esta ação';
    row.append(text, retry, discard);
    details.append(row);
  }
  root.append(bar, details);
}
export function renderOfflineStatus(status) {
  const panel = document.getElementById('offlineStatus');
  if (!panel) return;
  panel.hidden = !status.userId;
  const text = document.getElementById('offlineStatusText');
  const detail = document.getElementById('offlineStatusDetail');
  const app = document.getElementById('app');
  app?.classList.toggle('offline-saving', status.busy);
  if (app) app.inert = status.busy;
  document.querySelectorAll('.modal').forEach(modal => { modal.inert = status.busy; });
  panel.dataset.mode = status.conflict || status.error ? 'error' :
    !status.connected || status.pending ? (status.onlineOnly && !status.connected ? 'error' : 'pending') : 'ready';
  if (status.onlineOnly) {
    // Modo offline desligado (06/12): a faixa só aparece quando há problema
    // (sem internet ou ação recusada). Tudo certo = faixa escondida.
    panel.hidden = !status.userId || (status.connected && !status.error && !status.conflict && !status.pending);
    if (status.busy || status.syncing) text.textContent = 'Gravando no banco…';
    else if (!status.connected) text.textContent = 'SEM INTERNET · nada é gravado agora — anote no papel e lance quando voltar';
    else if (status.error) text.textContent = 'Atenção · ver detalhes';
    else text.textContent = 'ONLINE · gravando direto no banco';
    detail.textContent = status.error || 'Cada ação é gravada no banco na hora. Sem internet o sistema não grava.';
    text.title = text.textContent;
    renderConflicts(status);
    document.getElementById('offlineArchive').hidden = !status.conflict;
    document.getElementById('offlineExport').disabled = !status.pending && !status.archiveCount;
    document.getElementById('offlineRetry').disabled = status.busy || status.syncing;
    return;
  }
  if (status.busy) text.textContent = 'Gravando neste computador…';
  else if (!status.prepared) text.textContent = 'Preparando cópia local do plantão…';
  else if (status.conflict) text.textContent = 'Uma ação precisa de conferência · as demais continuam sendo enviadas';
  else if (status.error) text.textContent = 'Atenção à sincronização · ver detalhes';
  else if (status.syncing) text.textContent = 'Enviando alterações · ' + status.pending + ' pendente(s)';
  else if (!status.connected) text.textContent = 'OFFLINE · ' + status.pending + ' ação(ões) pendente(s)';
  else if (status.pending) text.textContent = 'Salvo neste computador · ' + status.pending + ' ação(ões) aguardando envio';
  else text.textContent = status.lastSync ? 'ONLINE · alterações sincronizadas' : 'ONLINE · cópia local pronta';
  detail.textContent = (status.conflict ? conflictText(status.conflict) : status.error) ||
    (status.shellReady ? 'Arquivos disponíveis para reabrir o sistema sem internet.' : 'Preparando arquivos para abertura offline.');
  text.title = text.textContent;
  renderConflicts(status);
  document.getElementById('offlineArchive').hidden = !status.conflict;
  document.getElementById('offlineExport').disabled = !status.pending && !status.archiveCount;
  document.getElementById('offlineRetry').disabled = status.busy || status.syncing;
  document.querySelectorAll('[data-conflict-retry],[data-conflict-discard]').forEach(button => {
    button.disabled = status.busy || status.syncing;
  });
}
