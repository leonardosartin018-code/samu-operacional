/* Naturezas pré-definidas para o empenho (17/12/2026).
   Base: naturezas oficiais do Manual CBMGO (Anexo 2), grupo RESGATE (301–312),
   mais as naturezas próprias do SAMU (transferência, clínico geral etc.).
   "ex" é o exemplo que aparece para o rádio saber o que entra em cada uma.
   "rapida" = botão de atalho na janela de confirmação (ordem do botão). */

const N = (codigo, nome, ex, rapida = null) => ({ codigo, nome, ex, rapida });

export const NATUREZAS_SAMU = [
  // SAMU — mais comuns no dia a dia
  N('SAMU-01', 'Emergência clínica – Mal clínico / mal-estar', 'fraqueza, mal súbito, piora do estado geral, idoso prostrado', 1),
  N('30801', 'Queda de altura – Da própria altura', 'escorregou, tropeçou, caiu em casa ou na rua', 2),
  N('30107', 'Acidente de trânsito – Carro x moto', 'colisão entre carro e moto', 3),
  N('30113', 'Acidente de trânsito – Queda de moto', 'motociclista caiu sozinho, derrapou', 4),
  N('SAMU-02', 'Transferência inter-hospitalar', 'UPA para hospital, hospital para exame (tomografia), remoção entre unidades', 5),
  N('30409', 'Emergência clínica – Problemas cardíacos', 'dor no peito, infarto, arritmia, palpitação', 6),
  N('30410', 'Emergência clínica – Problemas respiratórios', 'falta de ar, DPOC, asma, engasgo, cansaço', 7),
  N('30405', 'Emergência clínica – Distúrbio mental / paciente psiquiátrico / QBU', 'surto, agitação, paciente psiquiátrico, QBU', 8),
  N('30402', 'Emergência clínica – Convulsão', 'crise convulsiva, epilepsia, se debatendo', 9),
  N('30401', 'Emergência clínica – AVC', 'boca torta, perda de força de um lado, fala enrolada', 10),
  N('30301', 'Agressão – Física', 'briga, espancamento, socos, chutes', 11),
  N('30303', 'Agressão – Por arma branca', 'facada, esfaqueado, faca, canivete, garrafa', 12),
  N('30304', 'Agressão – Por arma de fogo', 'tiro, baleado, disparo (PAF)', 13),
  N('30101', 'Acidente de trânsito – Atropelamento', 'pedestre atingido por carro, moto ou ônibus', 14),
  N('30407', 'Emergência clínica – Obstétrico (gravidez, parto)', 'trabalho de parto, gestante com sangramento, bolsa rompeu', 15),
  N('30408', 'Emergência clínica – Parada cardiorrespiratória', 'não respira, sem pulso, RCP em andamento', 16),

  // Acidente de trânsito (CBMGO 301)
  N('30102', 'Acidente de trânsito – Bicicleta x bicicleta', 'colisão entre duas bicicletas'),
  N('30103', 'Acidente de trânsito – Bicicleta x objeto fixo', 'ciclista bateu em poste, muro, meio-fio'),
  N('30104', 'Acidente de trânsito – Capotamento/tombamento', 'carro capotou, caminhão tombou'),
  N('30105', 'Acidente de trânsito – Carro x bicicleta', 'carro atingiu ciclista'),
  N('30106', 'Acidente de trânsito – Carro x carro', 'colisão entre dois carros, batida traseira'),
  N('30108', 'Acidente de trânsito – Carro x objeto fixo', 'carro bateu em poste, muro, árvore'),
  N('30109', 'Acidente de trânsito – Moto x bicicleta', 'moto atingiu ciclista'),
  N('30110', 'Acidente de trânsito – Moto x moto', 'colisão entre duas motos'),
  N('30111', 'Acidente de trânsito – Moto x objeto fixo', 'moto bateu em poste, muro, meio-fio'),
  N('30112', 'Acidente de trânsito – Queda de bicicleta', 'ciclista caiu sozinho'),
  N('30114', 'Acidente de trânsito – Veículo de grande porte x bicicleta', 'caminhão ou ônibus atingiu ciclista'),
  N('30115', 'Acidente de trânsito – Veículo de grande porte x carro', 'caminhão ou ônibus x carro'),
  N('30116', 'Acidente de trânsito – Veículo de grande porte x moto', 'caminhão ou ônibus x moto'),
  N('30117', 'Acidente de trânsito – Veículo de grande porte x objeto fixo', 'caminhão ou ônibus bateu em poste, muro'),
  N('30118', 'Acidente de trânsito – Veículo de grande porte x veículo de grande porte', 'caminhão x caminhão, ônibus x caminhão'),
  N('30119', 'Acidente de trânsito – Animal x bicicleta', 'ciclista bateu em animal na pista'),
  N('30120', 'Acidente de trânsito – Animal x carro', 'carro atingiu vaca, cavalo, cachorro'),
  N('30121', 'Acidente de trânsito – Animal x moto', 'moto atingiu animal na pista'),
  N('30122', 'Acidente de trânsito – Animal x veículo de grande porte', 'caminhão ou ônibus atingiu animal'),
  N('30199', 'Acidente de trânsito – Outro acidente de trânsito', 'acidente que não está na lista'),

  // Acidente esportivo (302)
  N('30205', 'Acidente esportivo – Futebol', 'lesão jogando bola'),
  N('30299', 'Acidente esportivo – Outro acidente esportivo', 'lesão em academia, luta, vôlei, natação'),

  // Agressão (303)
  N('30302', 'Agressão – Por animal (picada, mordida)', 'mordida de cachorro, picada de cobra, escorpião, abelha'),
  N('30305', 'Agressão – Por objeto', 'pedrada, pauladas, garrafada'),
  N('30306', 'Agressão – Sexual', 'estupro, abuso sexual'),
  N('30399', 'Agressão – Outra agressão', 'agressão que não está na lista'),

  // Emergência clínica (304)
  N('30403', 'Emergência clínica – Crise hipertensiva', 'pressão alta, dor de cabeça forte com pressão alta'),
  N('30404', 'Emergência clínica – Desmaio (síncope)', 'desmaiou e voltou, perdeu a consciência por pouco tempo'),
  N('30406', 'Emergência clínica – Hemorragia', 'sangramento pelo nariz, vômito com sangue, sangramento que não para'),
  N('30411', 'Emergência clínica – Problemas no sistema digestivo', 'vômito, dor abdominal, diarreia'),
  N('30412', 'Emergência clínica – Problemas no sistema urinário', 'cólica renal, retenção urinária, problema na sonda'),
  N('SAMU-03', 'Emergência clínica – Hipoglicemia / diabetes', 'glicemia baixa ou alta, diabético passando mal'),
  N('SAMU-04', 'Emergência clínica – Febre / infecção', 'febre alta, suspeita de dengue, infecção'),
  N('SAMU-05', 'Constatação de óbito', 'pessoa encontrada sem vida'),
  N('30499', 'Emergência clínica – Outra emergência clínica', 'caso clínico que não está na lista'),

  // Afogamento (305), intoxicação (306), lesão térmica (307)
  N('30503', 'Eminência de afogamento – Piscina', 'afogamento ou quase afogamento em piscina'),
  N('30599', 'Eminência de afogamento – Outra eminência de afogamento', 'rio, lago, córrego, represa'),
  N('30601', 'Intoxicação exógena – Agrotóxicos', 'veneno de lavoura, chumbinho'),
  N('30602', 'Intoxicação exógena – Álcool', 'embriaguez, coma alcoólico'),
  N('30603', 'Intoxicação exógena – Drogas ilícitas/entorpecentes', 'overdose, uso de drogas'),
  N('30604', 'Intoxicação exógena – Fumaça', 'inalou fumaça de incêndio'),
  N('30605', 'Intoxicação exógena – Medicamentos', 'tomou remédio demais, ingestão de medicamento'),
  N('30699', 'Intoxicação exógena – Outra intoxicação', 'produto de limpeza, gás, outra substância'),
  N('30701', 'Lesão térmica – Choque elétrico', 'choque na rede elétrica, eletrocutado'),
  N('30702', 'Lesão térmica – Descarga atmosférica', 'atingido por raio'),
  N('30703', 'Lesão térmica – Fogos de artifício', 'queimadura ou ferimento com fogos'),
  N('30704', 'Lesão térmica – Queimadura térmica (calor, frio)', 'queimadura com fogo, água quente, óleo'),
  N('30706', 'Lesão térmica – Substâncias químicas', 'queimadura com ácido, soda'),

  // Queda (308), autoextermínio (309)
  N('30802', 'Queda de altura – De altura menor que 3 metros', 'caiu de escada, cadeira, muro baixo'),
  N('30803', 'Queda de altura – De altura maior que 3 metros', 'caiu de telhado, laje, andaime, árvore'),
  N('30901', 'Tentativa de autoextermínio – Altura', 'tentou se jogar de prédio, ponte, viaduto'),
  N('30902', 'Tentativa de autoextermínio – Enforcamento', 'tentativa de enforcamento'),
  N('30903', 'Tentativa de autoextermínio – Envenenamento', 'tomou veneno ou remédios para se matar'),
  N('30904', 'Tentativa de autoextermínio – Por arma branca', 'cortou os pulsos, se esfaqueou'),
  N('30905', 'Tentativa de autoextermínio – Por arma de fogo', 'atirou em si mesmo'),
  N('30999', 'Tentativa de autoextermínio – Outra tentativa de autoextermínio', 'outra forma de tentativa de suicídio'),

  // Transporte (310), acidentes pessoais e diversos (311, 312)
  N('31001', 'Transporte – De paciente obeso', 'remoção de paciente obeso'),
  N('31002', 'Transporte – De recém-nascido', 'remoção de recém-nascido'),
  N('31003', 'Transporte – Hospital x residência', 'alta hospitalar levando o paciente para casa'),
  N('31099', 'Transporte – Outro transporte', 'outro tipo de transporte'),
  N('31102', 'Acidentes pessoais – Máquinas', 'mão presa em máquina, acidente de trabalho'),
  N('31199', 'Acidentes pessoais – Objetos diversos', 'corte com vidro, ferramenta, utensílio'),
  N('31201', 'Acidentes diversos – Soterramento/desabamento', 'desabamento de muro ou casa, soterramento'),
  N('31299', 'Acidentes diversos – Outro acidente diverso', 'acidente que não está na lista')
];

export const NATUREZAS_RAPIDAS = NATUREZAS_SAMU.filter(n => n.rapida).sort((a, b) => a.rapida - b.rapida);

const fold = v => String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Busca por palavra no nome e no exemplo (ex.: "faca" acha "Agressão – Por arma branca").
export function searchNaturezas(query, limit = 8) {
  const words = fold(query).split(/[^a-z0-9]+/).filter(w => w.length >= 2);
  if (!words.length) return NATUREZAS_RAPIDAS.slice(0, limit);
  const scored = [];
  for (const n of NATUREZAS_SAMU) {
    const name = fold(n.nome), ex = fold(n.ex);
    let score = 0, all = true;
    for (const w of words) {
      if (name.includes(w)) score += 3;
      else if (ex.includes(w)) score += 1;
      else all = false;
    }
    if (all && score) scored.push([score + (n.rapida ? 0.5 : 0), n]);
  }
  return scored.sort((a, b) => b[0] - a[0]).slice(0, limit).map(x => x[1]);
}

export const VIOLENCIA_DOMESTICA_TAG = 'VIOLÊNCIA DOMÉSTICA';
