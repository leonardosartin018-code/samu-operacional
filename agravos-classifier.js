/* Classificação automática da natureza das ocorrências (17/12/2026).
   Lê a NATUREZA digitada e, se ela não bastar, a OBSERVAÇÃO da ocorrência,
   e devolve o grupo e a categoria (agravo) para os relatórios do plantão e mensal.
   É só leitura do texto: nada é gravado no banco e nenhum dado sai do navegador.
   "Possível Maria da Penha" é um alerta para conferência humana, não um diagnóstico. */

export const AGRAVO_GROUPS = ['CAUSAS EXTERNAS', 'CLÍNICO', 'TRANSFERÊNCIA / REMOÇÃO', 'NÃO CLASSIFICADO'];

const T = 'CAUSAS EXTERNAS', C = 'CLÍNICO', R = 'TRANSFERÊNCIA / REMOÇÃO';
const VEIC_CARRO = '(GRANDE PORTE|CARRO|AUTO|AUTOMOVEL|VEICULO|CAMINHAO|ONIBUS|CAMINHONETE|CAMIONETE|VAN|CARRETA|UTILITARIO)';
const VEIC_MOTO = '(MOTO|MOTOCICLETA|MOTOCICLISTA|MOTONETA|BIZ|MOTOQUEIRO)';
const X = '\\s*(X|VS|VERSUS|C/|CONTRA|COM)\\s*';

// Ordem importa: a primeira regra que bate vence (do mais específico ao mais geral).
export const AGRAVO_RULES = [
  [T, 'Tentativa de suicídio / autoagressão', /\b(TENTATIVA DE SUICIDIO|TS|SUICIDIO|AUTO ?EXTERMINIO|AUTOAGRESS|AUTO AGRESS|ENFORCAMENTO|AUTOLESAO|AUTO LESAO|CORTOU OS PULSOS)\b/],
  [T, 'Acidente com animal', /\b(POR ANIMAL|MORDEDURA|MORDIDA DE|PICADA|PECONHENT|ESCORPIAO|COBRA|SERPENTE|ABELHA|MARIMBONDO|COICE|ACIDENTE OFIDICO)/],
  [T, 'Ferimento por arma de fogo', /\b(ARMA DE FOGO|PAF|DISPARO|BALEAD|TIRO|TIROS|PROJETIL)\b/],
  [T, 'Ferimento por arma branca', /\b(ARMA BRANCA|FAB|FACAD|FACA|ESFAQUEAD|PERFURO ?CORTANTE|CANIVETE|FACAO|TESOURAD|GARRAFAD)/],
  [T, 'Violência sexual', /\b(ESTUPRO|ABUSO SEXUAL|VIOLENCIA SEXUAL|AGRESSAO SEXUAL|VIOLENTADA)\b/],
  [T, 'Agressão física', /\b(AGRESSAO|AGRESSOES|AGREDID|AGREDIU|AGREDIDA|ESPANCAD|ESPANCAMENTO|BRIGA|LUTA CORPORAL|PANCADA|SOCO|SOCOS|CHUTE|CHUTES|VIOLENCIA DOMESTICA|MARIA DA PENHA|HETERO ?AGRESS|LESAO CORPORAL)/],
  [T, 'Atropelamento', /\b(ATROPEL)/],
  [T, 'Acidente de trânsito — carro x moto', new RegExp('\\b' + VEIC_CARRO + X + VEIC_MOTO + '\\b|\\b' + VEIC_MOTO + X + VEIC_CARRO + '\\b')],
  [T, 'Acidente de trânsito — moto x moto', new RegExp('\\b' + VEIC_MOTO + X + VEIC_MOTO + '\\b')],
  [T, 'Acidente de trânsito — carro x carro', new RegExp('\\b' + VEIC_CARRO + X + VEIC_CARRO + '\\b')],
  [T, 'Acidente com bicicleta', /\b(BICICLETA|CICLISTA|BIKE)\b/],
  [T, 'Acidente de trânsito — queda de moto', new RegExp('\\b(QUEDA|CAIU|TOMBO|DERRAPOU|DERRAPAGEM)\\b.*\\b' + VEIC_MOTO + '\\b|\\b' + VEIC_MOTO + '\\b.*\\b(QUEDA|CAIU|TOMBO|DERRAP)')],
  [T, 'Acidente de trânsito — outros', /\b(CAPOTAMENTO|CAPOTOU|COLISAO|ABALROAMENTO|ACIDENTE DE TRANSITO|ACIDENTE AUTOMOBILISTICO|ENGAVETAMENTO|BATIDA|SAIU DA PISTA|AT)\b/],
  [T, 'Queda da própria altura', /\b(PROPRIA ALTURA)\b/],
  [T, 'Queda de altura', /\b(QUEDA DE ALTURA|QUEDA DO TELHADO|QUEDA DE TELHADO|QUEDA DA LAJE|QUEDA DE LAJE|QUEDA DE ESCADA|QUEDA DA ESCADA|QUEDA DE ANDAIME|QUEDA DO ANDAIME|QUEDA DE ARVORE|QUEDA DA ARVORE|QUEDA DE MURO|CAIU DO TELHADO|CAIU DA LAJE|CAIU DA ESCADA)/],
  [T, 'Queda da própria altura', /\b(QUEDA|CAIU|TOMBO)\b/],
  [T, 'Queimadura', /\b(QUEIMAD|QUEIMOU|ESCALD|FOGOS DE ARTIFICIO|SUBSTANCIAS QUIMICAS)/],
  [T, 'Afogamento', /\b(AFOGA|SUBMERS)/],
  [T, 'Choque elétrico', /\b(CHOQUE ELETRICO|ELETROCUT|DESCARGA ELETRICA|DESCARGA ATMOSFERICA|RAIO)/],
  [T, 'Intoxicação / envenenamento', /\b(INTOXICA|ENVENENA|OVERDOSE|INGESTAO DE|INGERIU|CHUMBINHO|SOBREDOSE)/],
  [T, 'Acidente de trabalho', /\b(ACIDENTE DE TRABALHO|ACIDENTE NO TRABALHO|PRENSAGEM|ESMAGAMENTO|AMPUTACAO|MAQUINAS)/],
  [T, 'Outros traumas', /\b(TRAUMA|FRATURA|FERIMENTO|CORTE|LACERACAO|ENTORSE|LUXACAO|CONTUSAO|TCE|ACIDENTE ESPORTIVO|ACIDENTES PESSOAIS|ACIDENTES DIVERSOS|SOTERRAMENTO|DESABAMENTO)\b/],

  [R, 'Transferência inter-hospitalar', /\b(TRANSFERENCIA|TRANSF|TRANSPORTE|REMOCAO|INTER ?HOSPITALAR|HECAD|HEMU|HUANA|HUGO|HUGOL|HDT|HGG|HEG|CRER|HEANA|SANTA CASA|EXAME|TOMO|TOMOGRAFIA|RESSONANCIA|HEMODIALISE|ALTA HOSPITALAR|UPA PARA|UPA P\/|PARA UPA|RESGATE UPA)\b/],

  [C, 'Parada cardiorrespiratória / óbito', /\b(PCR|PARADA CARDIORRESPIRATORIA|PARADA CARDIO|CONSTATACAO DE OBITO|PARADA CARDIACA|PARADA RESPIRATORIA|OBITO|CONSTATACAO|SEM SINAIS VITAIS|RCP)\b/],
  [C, 'Cardiovascular', /\b(DOR NO PEITO|DOR TORACICA|PRECORDIALGIA|INFARTO|IAM|ARRITMIA|TAQUICARDIA|BRADICARDIA|HIPERTENS|PRESSAO ALTA|PRESSAO BAIXA|HIPOTENS|PA ALTA|CRISE HIPERTENSIVA|CARDIACO|CARDIOPATA|ICC)/],
  [C, 'Neurológico', /\b(AVC|AVE|DERRAME|CONVULS|CRISE CONVULSIVA|EPILEP|DESMAIO|SINCOPE|DESACORDADO|INCONSCIENTE|REBAIXAMENTO|DESORIENTA|CONFUSAO MENTAL|PARESTESIA|HEMIPARESIA|CEFALEIA|DOR DE CABECA)/],
  [C, 'Respiratório', /\b(FALTA DE AR|DISPNEIA|DESCONFORTO RESPIRATORIO|DPOC|ASMA|BRONCO|ENGASG|ASFIXIA|OBSTRUCAO DE VIAS|PNEUMONIA|INSUFICIENCIA RESPIRATORIA|RESPIRATORIO|CANSACO|SATURACAO)/],
  [C, 'Psiquiátrico', /\b(PSIQ|PSQU|SURTO|AGITACAO|AGITAD|AGRESSIVO|DELIRIO|ALUCINA|ANSIEDADE|CRISE DE ANSIEDADE|DEPRESS|ABSTINENCIA|ETILIS|EMBRIAGUEZ|ALCOOLIZAD|DEPENDENTE QUIMICO)/],
  [C, 'Obstétrico / ginecológico', /\b(PARTO|GESTANTE|GRAVIDA|GESTACAO|TRABALHO DE PARTO|BOLSA ROUPEU|CONTRACOES|SANGRAMENTO VAGINAL|ABORTO|OBSTETRIC|PUERPERA)/],
  [C, 'Metabólico / diabetes', /\b(HIPOGLICEMIA|HIPERGLICEMIA|GLICEMIA|DIABET|DM|CETOACIDOSE)\b/],
  [C, 'Gastrointestinal', /\b(DIGESTIV|VOMITO|NAUSEA|DOR ABDOMINAL|DIARREIA|HEMORRAGIA DIGESTIVA|HEMATEMESE|MELENA|DOR NA BARRIGA|EPIGASTR)/],
  [C, 'Febre / infeccioso', /\b(FEBRE|FEBRIL|INFECCAO|SEPSE|DENGUE)/],
  [C, 'Urinário / renal', /\b(URINARI|RENAL|CALCULO|COLICA RENAL|RETENCAO URINARIA|SONDA)/],
  [C, 'Clínico geral / mal-estar', /\b(EMERGENCIA CLINICA|MAL CLINICO|MAL ESTAR|MAL SUBITO|TONTURA|VERTIGEM|FRAQUEZA|ASTENIA|PROSTRA|CLINICO|DOR|IDOSO|ACAMAD|POS OPERATORIO|POS OPERTORIO|HEMORRAGIA|SANGRAMENTO|ALERGIA|ANAFILAXIA)/]
];

// Violência + vínculo familiar/afetivo = possível violência doméstica (Lei Maria da Penha).
const MP_EXPLICIT = /\b(MARIA DA PENHA|VIOLENCIA DOMESTICA|MEDIDA PROTETIVA|VIOLENCIA CONTRA A MULHER|FEMINICIDIO)\b/;
const MP_VIOLENCE = /\b(AGRESSAO|AGRESSOES|AGREDI|AGREDID|ESPANC|FACAD|FACA|ARMA BRANCA|ARMA DE FOGO|TIRO|BALEAD|ESTUPR|ABUSO|BRIGA|AMEACA|ENFORC|ESGANAD|SOCO|CHUTE|PANCADA|EMPURR|VIOLENCIA)/;
const MP_RELATION = /\b(COMPANHEIRO|COMPANHEIRA|MARIDO|ESPOSO|ESPOSA|EX ?MARIDO|EX ?COMPANHEIRO|EX ?NAMORADO|EX ?ESPOSO|EX-|NAMORADO|NAMORADA|CONVIVENTE|CONJUGE|AMASIO|PARCEIRO|GENRO|FILHO|ENTEADO|PADRASTO|CUNHADO|FAMILIAR|EM CASA|NA RESIDENCIA|DOMESTIC|MULHER|VITIMA FEMININA|SENHORA|IDOSA)\b/;

export function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9/\- ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Tira da observação as linhas que o próprio sistema escreve (correções, município, apoio).
export function cleanObservation(value) {
  return String(value ?? '').split(/\r?\n/)
    .filter(line => !/^\s*(Correção em|Corre..o em|Município:|Municipio:|ENVIO ADICIONAL|QTA avisado|\[)/i.test(line))
    .join(' ');
}

function firstRule(text) {
  if (!text) return null;
  for (const [grupo, categoria, re] of AGRAVO_RULES) if (re.test(text)) return { grupo, categoria };
  return null;
}

const NO_NATURE = /^(LANCAMENTO INDIVIDUAL|[0-9 ]*)$/;

export function classifyOccurrence(o = {}) {
  const nature = normalizeText(o.natureza);
  const obs = normalizeText(cleanObservation(o.observacao));
  const usable = nature && !NO_NATURE.test(nature) ? nature : '';
  let hit = firstRule(usable), fonte = 'natureza';
  if (!hit) { hit = firstRule(obs); fonte = 'observação'; }
  if (!hit && /TRANSFER/.test(normalizeText(o.tipo_ocorrencia))) { hit = { grupo: R, categoria: 'Transferência inter-hospitalar' }; fonte = 'tipo'; }
  // "A X B" entre unidades de saúde (ex.: "CORUMBA X HECAD") = transferência.
  if (!hit && /\bX\b/.test(usable) && /\b(UPA|HOSPITAL|HECAD|HEMU|HUANA|HUGO|HUGOL|HEG|CAIS|UBS|SANTA CASA)\b/.test(usable)) {
    hit = { grupo: R, categoria: 'Transferência inter-hospitalar' }; fonte = 'natureza';
  }
  const all = (usable + ' ' + obs).trim();
  const mariaDaPenha = MP_EXPLICIT.test(all) || (MP_VIOLENCE.test(all) && MP_RELATION.test(all));
  if (!hit) {
    return { grupo: 'NÃO CLASSIFICADO', categoria: usable || obs ? 'Não classificado (conferir)' : 'Sem natureza informada',
      fonte: null, mariaDaPenha };
  }
  return { ...hit, fonte, mariaDaPenha };
}

// Contagem por grupo e categoria, ordenada do maior para o menor.
export function summarizeAgravos(occurrences = []) {
  const byCat = new Map();
  let mariaDaPenha = 0;
  for (const o of occurrences) {
    const c = classifyOccurrence(o);
    const key = c.grupo + '||' + c.categoria;
    byCat.set(key, (byCat.get(key) || 0) + 1);
    if (c.mariaDaPenha) mariaDaPenha++;
  }
  const rows = [...byCat.entries()].map(([k, n]) => { const [grupo, categoria] = k.split('||'); return { grupo, categoria, total: n }; });
  rows.sort((a, b) => AGRAVO_GROUPS.indexOf(a.grupo) - AGRAVO_GROUPS.indexOf(b.grupo) || b.total - a.total || a.categoria.localeCompare(b.categoria));
  const groups = AGRAVO_GROUPS.map(g => ({ grupo: g, total: rows.filter(r => r.grupo === g).reduce((s, r) => s + r.total, 0) })).filter(g => g.total);
  return { rows, groups, mariaDaPenha, total: occurrences.length };
}
