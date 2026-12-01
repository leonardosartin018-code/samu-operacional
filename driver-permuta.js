// Permuta de MILITARES CONDUTORES (Anápolis) — regra pela PESSOA, não pela viatura.
// Pedido do Leonardo (01/12/2026):
//  - quem está na escala do dia (qualquer viatura) nunca é permuta, mesmo trocando de viatura;
//  - quem NÃO está na escala do dia precisa de decisão: permuta por um titular da escala, ou extra;
//  - no Livro, o detalhe vai só no campo de observações (quadros oficiais não mudam).

const norm = value => String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toUpperCase();

export function scaleRowFor(fixedRows, profissionalId) {
  if (!profissionalId) return null;
  return (fixedRows || []).find(row => row.profissional_id === profissionalId) || null;
}

// Situação de uma linha ativa de condutor diante da escala do dia.
//  scale    = está na escala do dia (na própria viatura ou em outra): não é permuta
//  permuta  = fora da escala, cobrindo um titular válido da escala
//  extra    = fora da escala, marcado como extra/reforço
//  decide   = fora da escala e ainda sem decisão (ou decisão inválida)
export function classifyDriverRow(row, fixedRows) {
  const own = scaleRowFor(fixedRows, row?.profissional_id);
  if (own) return {state: 'scale', scaleRow: own};
  const type = norm(row?.tipo_alteracao_escala);
  if (type === 'EXTRA') return {state: 'extra', scaleRow: null};
  const titular = scaleRowFor(fixedRows, row?.titular_profissional_id);
  if (type === 'PERMUTA' && titular && row.titular_profissional_id !== row.profissional_id) {
    return {state: 'permuta', scaleRow: titular};
  }
  return {state: 'decide', scaleRow: null};
}

// Titulares da escala do dia que podem ser cobertos por permuta:
// não estão em serviço e ainda não têm outra pessoa de permuta por eles.
export function pendingTitulars(fixedRows, activeDriverRows, exceptRowId = null, servingIds = new Set()) {
  const serving = new Set([...servingIds, ...(activeDriverRows || []).map(row => row.profissional_id)]);
  const covered = new Set((activeDriverRows || [])
    .filter(row => row.id !== exceptRowId && norm(row.tipo_alteracao_escala) === 'PERMUTA' && row.titular_profissional_id)
    .map(row => row.titular_profissional_id));
  return (fixedRows || []).filter(row => row.profissional_id && !serving.has(row.profissional_id) && !covered.has(row.profissional_id));
}

// Linhas automáticas para o campo de observações do Livro.
// items: [{substituto, titular, viatura, modo}] — modo 'FIXO' | 'REVEZAMENTO'.
export function permutaObservationLines(items) {
  return (items || []).filter(item => item.substituto && item.titular).map(item =>
    'PERMUTA DE CONDUTOR: ' + item.substituto + ' tirou o serviço por ' + item.titular +
    ' (titular da escala)' + (item.viatura ? ', na ' + item.viatura : '') +
    ' — ' + (norm(item.modo) === 'REVEZAMENTO' ? 'REVEZAMENTO' : 'FIXO') + '.');
}
