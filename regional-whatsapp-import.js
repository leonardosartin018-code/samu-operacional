/*
 * Leitura local de mensagens de escala recebidas por WhatsApp.
 * Nunca transmite o texto a um serviço externo, nem aceita identificações
 * por aproximação sem conferência. Somente funções explicitamente rotuladas.
 */
import { hasProfessionalFunction } from './professional-functions.js';

const ROLE_PATTERN=/\b(condutor(?:a|\([oa]\))?|motorista|cond\.?|t[eé]cnic[oa](?:\([oa]\))?(?:\s+(?:de\s+)?enfermagem)?|t[eé]c\.?(?:\s+(?:de\s+)?(?:enfermagem|enf\.?))?|enfermeir[oa](?:\([oa]\))?|enfermagem|enf\.?(?:[ªº]|\([oa]\))?|m[eé]dic[oa](?:\([oa]\))?|m[eé]d\.?|doutor(?:a)?|dr\.?|dra\.?)(?![A-Za-zÀ-ÿ])\s*(?:[:=\-–—]\s*|\s+(?=[A-Za-zÀ-ÿ])|$)/giu;
const MAX_LENGTH=12000;
const CITIES=[
  ['ABADIANIA',/\bABADI[AÂ]NIA\b/i],
  ['ALEXANIA',/\bALEX[AÂ]NIA\b/i],
  ['CORUMBA',/\bCORUMB[AÁ]\b/i],
  ['COCALZINHO',/\bCOCALZINHO\b/i],
  ['PIRENOPOLIS',/\bPIREN[OÓ]POLIS\b/i],
  ['JARANAPOLIS',/\bJARAN[AÁ]POLIS\b/i],
  ['GOIANAPOLIS',/\bGOIAN[AÁ]POLIS\b/i],
  ['TEREZOPOLIS',/\bTEREZ[OÓ]POLIS\b/i]
];
function fold(value){
  return String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'')
    .toUpperCase().replace(/[^A-Z0-9]+/g,' ').replace(/\s+/g,' ').trim();
}
export function regionalRoleFromLabel(label){
  const value=fold(String(label||'').replace(/\([oa]\)/gi,'')).replace(/\s/g,'');
  if(/^(COND|CONDUTOR|CONDUTORA|MOTORISTA)$/.test(value))return 'driver';
  if(/^(TEC|TECENF|TECDEENF|TECENFERMAGEM|TECDEENFERMAGEM|TECNICA|TECNICO|TECNICAENFERMAGEM|TECNICOENFERMAGEM|TECNICADEENFERMAGEM|TECNICODEENFERMAGEM)$/.test(value))return 'tech';
  // "ENFERMAGEM" sozinho: na USA é o enfermeiro; na USB o app converte para técnico.
  if(/^(ENF|ENFERMEIRO|ENFERMEIRA|ENFERMAGEM)$/.test(value))return 'nurse';
  if(/^(MED|MEDICO|MEDICA|DOUTOR|DOUTORA|DR|DRA)$/.test(value))return 'doctor';
  return null;
}
export const REGIONAL_ROLE={
  driver:{label:'Condutor',databaseRole:'Condutor'},
  tech:{label:'Técnico de Enfermagem',databaseRole:'Técnico de Enfermagem'},
  nurse:{label:'Enfermeiro',databaseRole:'Enfermeiro'},
  doctor:{label:'Médico',databaseRole:'Médico'}
};
function cleanPersonName(text){
  return String(text||'')
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f]/gu,' ')
    .replace(/^\s*(?:(?:sr|sra|dr|dra)\.?\s+)/i,'')
    .replace(/\s*(?:\(|\[)\s*(?:plant[aã]o|entra|turno|24h).*$/i,'')
    .replace(/\s+[-–—]\s*(?:plant[aã]o|24h|diurno|noturno|escala).*$/i,'')
    .replace(/\s+(?:contato|telefone|tel\.?|celular|part\.?)\s*[:=].*$/i,'')
    .replace(/^\s*[\d\s.:|\-–—]+/,'')
    .replace(/[\s,;.|*\-–—]+$/,'')
    .replace(/\s+/g,' ').trim();
}
function stripWhatsAppHeader(line){
  return String(line||'')
    // Desktop copies may put time before the date and a profession in the sender name.
    .replace(/^\s*\[\d{1,2}:\d{2}(?::\d{2})?\s*,\s*\d{1,2}\/\d{1,2}\/\d{2,4}\]\s*[^:\n]{1,90}:\s*/,'')
    // [22/11/2026, 07:10] Nome: Condutor: PESSOA
    .replace(/^\s*\[\d{1,2}\/\d{1,2}\/\d{2,4}[^\]]*\]\s*[^:\n]{1,65}:\s*/,'')
    // 22/11/2026 07:10 - Nome: Condutor: PESSOA
    .replace(/^\s*\d{1,2}\/\d{1,2}\/\d{2,4}[\s,]+\d{1,2}:\d{2}(?:\s*-\s*|\s+)[^:\n]{1,65}:\s*/,'')
    .trim();
}
export function parseRegionalCrewClipboard(raw){
  const text=String(raw||'').replace(/\r\n?/g,'\n');
  if(!text.trim())return {members:[],warnings:[],error:'Cole a mensagem da equipe.'};
  if(text.length>MAX_LENGTH)return {members:[],warnings:[],error:'Mensagem muito extensa. Copie apenas a escala da equipe (até 12 mil caracteres).'};
  const members=[],warnings=[];
  let recognizedBase=null;
  for(const [key,regex] of CITIES)if(regex.test(text)){
    if(recognizedBase&&recognizedBase!==key){
      warnings.push('O texto menciona mais de uma base. Confira a viatura selecionada.');
      recognizedBase=null;break;
    }
    recognizedBase=key;
  }
  // v60i: "COND:" numa linha e o nome na linha de baixo (formato das bases).
  let pending=null;
  for(const original of text.split('\n')){
    const normalized=stripWhatsAppHeader(original).replace(/[•*]/g,' ').replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f]/gu,' ').trim();
    if(!normalized||/^(?:contato|telefone|tel\.?|celular|part\.?|matr[ií]cula|coren|crm)\s*[:=]/i.test(normalized))continue;
    if(pending){
      ROLE_PATTERN.lastIndex=0;
      const hasLabel=ROLE_PATTERN.test(normalized);
      ROLE_PATTERN.lastIndex=0;
      if(!hasLabel){
        // Telefone ou linha só com números: continua esperando o nome.
        if(!/[A-Za-zÀ-ÿ]{2,}/.test(normalized))continue;
        const name=cleanPersonName(normalized);
        if(name.length>=3&&name.length<=120&&!/\d|https?:|www\.|@|[<>{}]/i.test(name))
          members.push({key:pending.key,name,source:(pending.source+' '+original).trim()});
        else warnings.push('Nome de '+REGIONAL_ROLE[pending.key].label+' precisa ser conferido manualmente.');
        pending=null;
        continue;
      }
      warnings.push('Foi encontrada a função '+REGIONAL_ROLE[pending.key].label+' sem nome válido.');
      pending=null;
    }
    // WhatsApp costuma trazer mais de uma função no mesmo parágrafo.
    const lines=normalized.split(/\s*[;|]\s*/);
    for(const line of lines){
      // "Médico regulador" pertence ao relato da ocorrência, não à escala.
      if(/^\s*m[eé]dic[oa]\s+regulad[oa]r/i.test(line))continue;
      ROLE_PATTERN.lastIndex=0;
      const labelled=line.replace(/(\bm[eé]dic[oa]\s*[:=–—-]\s*)(?:dr|dra)\.?\s+/gi,'$1');
      const labels=[...labelled.matchAll(ROLE_PATTERN)];
      if(!labels.length)continue;
      for(let i=0;i<labels.length;i++){
        const match=labels[i],key=regionalRoleFromLabel(match[1]);
        if(!key)continue;
        const start=match.index+match[0].length,end=i+1<labels.length?labels[i+1].index:labelled.length;
        const rawName=labelled.slice(start,end).replace(/\s*\/\s*$/,'');
        const name=cleanPersonName(rawName);
        if(!name&&i===labels.length-1&&!rawName.trim()){pending={key,source:original.trim()};continue;}
        if(!name||name.length<3){
          warnings.push('Foi encontrada a função '+REGIONAL_ROLE[key].label+' sem nome válido.');
          continue;
        }
        if(/[\/]/.test(name)){
          const split=name.split(/\s*\/\s*/).filter(Boolean);
          if(split.length===2 && !/\d/.test(name)){
            // Não escolher entre duas pessoas na mesma função.
            warnings.push('Mais de um nome para '+REGIONAL_ROLE[key].label+': confira a mensagem.');
            continue;
          }
        }
        if(/\d|https?:|www\.|@|[<>{}]/i.test(name)||name.length>120){
          warnings.push('Nome de '+REGIONAL_ROLE[key].label+' precisa ser conferido manualmente.');
          continue;
        }
        members.push({key,name,source:original.trim()});
      }
    }
  }
  if(pending)warnings.push('Foi encontrada a função '+REGIONAL_ROLE[pending.key].label+' sem nome válido.');
  if(!members.length)return {members:[],base:recognizedBase,warnings,error:'Não encontrei funções identificadas como Condutor, Técnico, Enfermeiro ou Médico. Confira o texto.'};
  for(const key of ['driver','tech','nurse','doctor']){
    if(members.filter(item=>item.key===key).length>1)
      warnings.push('Há mais de um '+REGIONAL_ROLE[key].label+' na mensagem; confirme qual será escalado.');
  }
  return {members,base:recognizedBase,warnings,error:null};
}
function aliases(p){
  return [p.nome_completo,p.nome_de_guerra,p.nome_exibicao,
    ...(Array.isArray(p.nomes_anteriores)?p.nomes_anteriores:[])].map(fold).filter(Boolean);
}
// Só associa sozinho quando o nome da mensagem é IGUAL a um nome completo
// (duas palavras ou mais) de uma única pessoa habilitada. Apelido, primeiro
// nome ou nome parcial sempre pedem ao operador: "qual João é este?".
export function resolveRegionalCrewName(name,role,professionals=[]){
  const query=fold(name);
  if(query.length<3||!REGIONAL_ROLE[role])return {status:'INVALID',candidates:[]};
  const list=professionals.filter(p=>p.ativo!==false);
  const exact=list.filter(p=>aliases(p).includes(query));
  const possible=list.filter(p=>!exact.includes(p)&&aliases(p).some(v=>v.startsWith(query+' ')||query.startsWith(v+' ')));
  const candidates=[...exact,...possible].slice(0,12);
  if(exact.length>1)return {status:'AMBIGUOUS',candidates};
  if(exact.length===1){
    const person=exact[0];
    if(!regionalCanFillRole(person,role))return {status:'ROLE_REVIEW',candidates};
    if(query.split(' ').length>=2&&!possible.length)return {status:'MATCHED',professional:person,candidates:[person]};
    return {status:'CONFIRM',candidates};
  }
  if(possible.length)return {status:'POSSIBLE_DUPLICATE',candidates};
  return {status:'NEW',candidates:[]};
}
export function regionalCanFillRole(p,key){
  if(!p||!REGIONAL_ROLE[key])return false;
  return key==='tech'
    ?hasProfessionalFunction(p,'Técnico de Enfermagem')||hasProfessionalFunction(p,'Enfermeiro')
    :hasProfessionalFunction(p,REGIONAL_ROLE[key].databaseRole);
}
export function regionalSlotsForVehicle(type){
  const value=fold(type);
  if(value.includes('USA'))return ['driver','nurse','doctor'];
  if(value.includes('USB'))return ['driver','tech'];
  return [];
}
