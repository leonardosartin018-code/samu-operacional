import { renderFleetOverview } from './operator-panels.js?v=20270102-85';
import { vehicleWithDisplayName, replacementName } from './vehicle-substitution.js';
import { createOperatorNotes } from './operator-notes.js';
import { findAddressConflicts } from './address-conflicts.js';
import { buildCrewReorganization, rosterRole } from './crew-reorganization.js';
import { openOccurrenceEditor, datetimeLocal } from './occurrence-time-editor.js';
import { openNamesReview } from './names-review.js';
import { isOpenShift, shiftContextOf, chooseUnfinishedShift, confirmedHandoffSuccessor, shouldBlockDateNavigation, regionalRosterForNight } from './shift-manual-lifecycle.js?v=20261130-offline-58';
import { parseRegionalCrewClipboard, resolveRegionalCrewName, regionalCanFillRole, regionalSlotsForVehicle, REGIONAL_ROLE } from './regional-whatsapp-import.js?v=20261220-quebra-linha';
import { professionalFunctions, hasProfessionalFunction, vehicleRoleChoices, professionalCanFillSlot, functionForInternalSlot } from './professional-functions.js';
import { parseRegulationClipboard, formatImportedAddress, formatImportedObservation } from './regulation-import.js?v=20261115-88-historicos-multiplos';
import { canManageVictimDestination } from './victim-destination-rules.js?v=20261115-89-destino-qth-retorno';
import { createSamuPdfArchive, downloadSamuFile } from './samu-report-download.js?v=20261115-90-pdf-equipes-relatorio';
import { buildSamuCompleteReport } from './samu-report-structure.js?v=20261217-enxuto';
import { classifyOccurrence, summarizeAgravos } from './agravos-classifier.js?v=20261217-agravos2';
import { searchNaturezas, VIOLENCIA_DOMESTICA_TAG } from './naturezas-samu.js?v=20261217-nat';
import { occurrenceEffortWeight, effortRestMinutes, weightedCompletedScore, restTimeRemaining, lastCompletedOccurrence, effortAdjustmentNote } from './rotation-weight-rules.js?v=20261115-92-motivo-opcional';
import { createOfflineClient } from './offline-client.js';
import { prepareOfflineShell } from './offline-shell.js';
import { renderOfflineStatus } from './offline-ui.js';
import { uiAlert, uiAsk, uiPrompt, uiDialog, uiDialogOpen } from './ui-dialog.js';
import { classifyDriverRow, pendingTitulars, permutaObservationLines } from './driver-permuta.js';

const remoteSupabase = window.supabase.createClient(
  'https://bcdxgfcmhedlaswiylud.supabase.co',
  'sb_publishable_3rOX2Q23kZm_SyCh9k-VKA_9OxDg_AR',
  {auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}}
);

const offline = createOfflineClient(remoteSupabase, {
  beforeAction: async () => {
    clearTimeout(reloadTimer);reloadTimer=null;
    await Promise.all([...activeLoads]);
  },
  onStatus: renderOfflineStatus,
  onChange: info => {
    // Algo deste computador chegou ao banco: avisar os outros computadores.
    if (info?.applied) announceChange();
    if (session && !anyDraftModalOpen() && !offline.status().busy) scheduleReload();
  },
  onRollback: async (message,{alreadyNotified,changed}={}) => {
    if(!alreadyNotified)uiAlert(message);
    if(!changed)return;
    professionals=[];
    if (session) {
      await loadAll(selectedDate(), currentPlantao?.turno, true);
      await loadExpressScale();
    }
  }
});
const supabase = new Proxy(remoteSupabase, {
  get(target, key) {
    if (key === 'from') return table => offline.from(table);
    if (key === 'rpc') return (name, params) => offline.rpc(name, params);
    const value = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  }
});
const alert = message => {
  if (offline.status().busy) offline.fail(message,true);
  uiAlert(message);
};
// Dentro de uma gravação: recusar cancela a gravação inteira. Fora dela, usar uiAsk.
const uiConfirm = async (message,options) => {
  const approved = await uiAsk(message,options);
  if (!approved) offline.cancel();
  return approved;
};

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

let session = null;
let requestedLogout = false;
let passwordRecoveryMode = new URLSearchParams(window.location.hash.slice(1)).get('type')==='recovery' || new URLSearchParams(window.location.search).get('type')==='recovery';
let profile = null;
let currentPlantao = null;
let vehicles = [];
let team = [];
let teamLoaded = false;
let occurrences = [];
let externalActiveOccurrences = [];
let occurrenceTeam = [];
// Acionamento pelo Telegram (06/12): quem recebeu e quem deu CIENTE.
let occurrenceConfirmations = [];
let lastKnownBusyPeople = new Set();
let rotation = [];
let manualRotation = [];
let manualRotationDraft = null;
let bulkRotationDraft = null;
let professionals = [];
let scaleRows = [];
let bookMeta = null;
let internalScaleRows = [];
let fixedInternalRows = [];
let bookDriverFixedRows = [];
let selectedVehicle = null;
let selectedTeamVehicle = null;
let selectedEditOccurrence = null;
let selectedNumberCorrection = null;
let selectedCrewCorrection = null;
let selectedVictimOccurrenceId = null;
let selectedEarlyExitMemberId = null;
let selectedAssignProfessional = null;
let selectedAssignTeamRow = null;
let selectedIndividualMember = null;
let selectedExpressPermutaRow = null;
let expressDriverEdit = null;
let pendingQuickRegistration = null;
let realtimeChannel = null;
let reloadTimer = null;
const activeLoads = new Set();
let operationalShiftTimer = null;
let operationalShiftSyncBusy = false;
let autoFollowCurrentShift = true;
// Mantém o plantão operacional após 07h/19h inclusive ao atualizar o navegador.
function shiftStorageKey(suffix){
  const id=session?.user?.id;
  return id?'samu-operacional-'+suffix+'-'+id:null;
}
function storedShiftId(){
  try{return localStorage.getItem(shiftStorageKey('ativo'))||''}
  catch{return ''}
}
function storedShiftHoldId(){
  try{return localStorage.getItem(shiftStorageKey('aguardando'))||''}
  catch{return ''}
}
function rememberShiftSelection(shift,{endedOnly=false}={}){
  if(!session?.user?.id||!shift?.id)return;
  try{
    localStorage.setItem(shiftStorageKey('ativo'),shift.id);
    if(endedOnly)localStorage.setItem(shiftStorageKey('aguardando'),shift.id);
    else localStorage.removeItem(shiftStorageKey('aguardando'));
  }catch(error){console.warn('Não foi possível preservar referência local do plantão',error)}
}
// A escala escolhida manualmente é apenas a referência de titulares para o plantão aberto.
let manualScaleReference = null;
let pendingScaleReference = null;
let lastOperationalShiftKey = '';
let lastClockShiftKey = '';
let shiftTransitionBusy = false;
let shiftTransitionPlantaoId = null;
let expressTechSelected = new Map();
let expressNurseSelected = new Map();
let unsavedOperationalScale = false;
let unsavedInternalScale = false;
let unsavedBook = false;
let pendingShiftWarningKey = '';
const modalDraftSnapshots = new Map();
const TRACKED_DRAFT_MODALS = new Set([
  'crewReorganizationModal',
  'vehicleSubstitutionModal',
  'avisosModal','teamModal','occModal','occEditModal','occNumberCorrectModal','occCrewCorrectModal','victimDestinationModal','earlyExitModal','manualRotationModal','expressPermutaModal',
  'quickRegisterModal','assignModal','individualOccModal'
]);

// Agrupamento visual por proximidade rodoviária aproximada (não é rota de despacho).
// Pares confirmados na região: Abadiânia/Alexânia, Corumbá/Cocalzinho,
// Pirenópolis/Jaranápolis e Goianápolis/Terezópolis.
const REGIONAL_ORDER = ['ABADIANIA','ALEXANIA','CORUMBA','COCALZINHO','PIRENOPOLIS','JARANAPOLIS','GOIANAPOLIS','TEREZOPOLIS'];
const BOOK_INTERNAL_SLOTS = [
  {code:'AMB-S1',label:'S 01 - IRACEMA',bookLabel:'AMB - S1',setor:'SANITARIA',funcao:'SANITARIA',order:10},
  {code:'AMB-S2',label:'S 02 - EXTRA',bookLabel:'AMB - S2',setor:'SANITARIA',funcao:'SANITARIA',order:20},
  {code:'AMB-03-EXTRA',label:'AMB - 03 EXTRA',bookLabel:'AMB - 03 EXTRA',setor:'SANITARIA',funcao:'SANITARIA',order:30},
  {code:'AMB-S4-EXTRA',label:'AMB - S4 EXTRA',bookLabel:'AMB - S4 EXTRA',setor:'SANITARIA',funcao:'SANITARIA',order:40},
  {code:'RADIO-01',label:'RADIO 01',horario:'1º HORÁRIO',horarioNota:'Abre o plantão',setor:'CENTRAL',funcao:'RADIO',order:100},
  {code:'RADIO-02',label:'RADIO 02',horario:'2º HORÁRIO',horarioNota:'Fecha e salva o livro',setor:'CENTRAL',funcao:'RADIO',order:110},
  {code:'TARM-01',label:'TARM 01',setor:'CENTRAL',funcao:'TARM',order:120},
  {code:'TARM-02',label:'TARM 02',setor:'CENTRAL',funcao:'TARM',order:130},
  {code:'TARM-03',label:'TARM 03',setor:'CENTRAL',funcao:'TARM',order:140},
  {code:'LAVADOR-01',label:'LAVADOR 01',setor:'CENTRAL',funcao:'LAVADOR',order:150},
  {code:'LAVADOR-02',label:'LAVADOR 02',setor:'CENTRAL',funcao:'LAVADOR',order:160}
];

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
}[c]));

const norm = v => String(v || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g,'')
  .toUpperCase()
  .replace(/\s+/g,' ')
  .trim();

const fmtDate = v => v ? new Date(v + 'T12:00:00').toLocaleDateString('pt-BR') : '—';
const fmtTime = v => v ? new Date(v).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'}) : '—';

function minutesBetween(a,b){
  if(!a || !b) return null;
  const n = Math.floor((new Date(b)-new Date(a))/60000);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
function fmtMinutes(n){
  if(n === null || n === undefined) return '—';
  const h = Math.floor(n/60), m = n%60;
  return h ? h+'h '+String(m).padStart(2,'0')+'min' : m+' min';
}
function nowLocalTime(){
  const d = new Date();
  return String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');
}
function localDateTimeIso(date,time){
  if(!date || !time) return new Date().toISOString();
  const d = new Date(date+'T'+time+':00');
  return d.toISOString();
}
function isOperator(){
  return ['ADMIN','RADIO_OPERADOR'].includes(profile?.papel);
}
// v59u — SÓ DURANTE OS TESTES DO LEONARDO (17/12/2026): ao encerrar, o próximo plantão
// continua no MESMO turno (novo plantão, mesma data/turno/ala). Para voltar ao normal: false.
const TESTE_MESMO_TURNO=false;
function canReopenCurrentShift(plantao=currentPlantao){
  if(TESTE_MESMO_TURNO)return false;
  return norm(plantao?.status)==='ENCERRADO'&&plantaoShiftKey(plantao)===operationalShiftKey();
}
function canEditOpenShift(){
  if(!isOperator())return false;
  if(currentPlantao&&norm(currentPlantao.status)!=='ABERTO'){
    if(canReopenCurrentShift())openShiftTransition();
    else alert('Este plantão está encerrado. Volte ao plantão vigente para fazer novos registros.');
    return false;
  }
  return true;
}
// v62: no desenho da tela não pode haver alerta nem janela (plantão encerrado = só leitura).
function canEditQuiet(){return isOperator()&&norm(currentPlantao?.status)==='ABERTO';}
// v62: offline.userAction devolve {error} em vez de lançar. Falha = false ou {error}.
function actionFailed(r){
  if(r===false)return true;
  if(r&&typeof r==='object'&&r.error){
    if(/Aguarde a gravação/i.test(String(r.error.message||'')))alert(r.error.message);
    return true;
  }
  return false;
}
function setSync(text,type='ok'){
  const local=offline.status();
  if(type==='ok'&&(!local.connected||local.pending)){
    text=local.pending?'Salvo neste computador • '+local.pending+' ação(ões) pendente(s) de envio':'Operando com a cópia local do plantão';
    type='warn';
  }
  const el=$('#syncStatus');
  el.className='sync-strip'+(type==='ok'?'':' '+type);
  el.innerHTML='<span class="sync-dot"></span><span>'+esc(text)+'</span>';
}
// Salvamento automático da escala (pedido do Leonardo, 05/12): cada escolha já é
// gravada na hora; a confirmação do plantão acontece sozinha logo depois e ao
// trocar de aba. O aviso de "dados pendentes" só aparece se não der para salvar.
let scaleAutosaveTimer=null,scaleAutosaveRunning=false;
function markOperationalDirty(){
  unsavedOperationalScale=true;
  renderScaleConfirmationStates();
  clearTimeout(scaleAutosaveTimer);
  scaleAutosaveTimer=setTimeout(()=>{
    if(uiDialogOpen()||offline.status().busy)return markOperationalDirty();
    // Enfermagem ainda na prévia (escolhendo viatura) espera a troca de aba.
    if(!preparedExpressSelections().length)autoSaveScales();
  },2500);
}
async function autoSaveScales(){
  if(scaleAutosaveRunning||!currentPlantao||!canEditQuiet())return;
  scaleAutosaveRunning=true;
  try{
    if(unsavedOperationalScale||preparedExpressSelections().length||
      (!currentPlantao.escala_operacional_confirmada_em&&activeTeamRows().length))await confirmExpress();
    if(unsavedInternalScale)await confirmInternalTeam(internalAutosaveRoot,{auto:true});
  }catch(error){console.warn('Salvamento automático da escala',error)}
  finally{scaleAutosaveRunning=false;}
}
function clearOperationalDirty(){
  unsavedOperationalScale=false;
  renderScaleConfirmationStates();
}
// Serviço interno salva sozinho (06/12): cada ESCALAR/AUSENTE/PERMUTA grava em
// ~1 s, do quadro em que foi clicado (aba Equipe ou aba Livro).
let internalAutosaveRoot='#teamInternalEditor',internalAutosaveTimer=null;
function markInternalDirty(root){
  if(root?.id)internalAutosaveRoot='#'+root.id;
  unsavedInternalScale=true;
  renderScaleConfirmationStates();
  clearTimeout(internalAutosaveTimer);
  internalAutosaveTimer=setTimeout(()=>{
    if(uiDialogOpen()||offline.status().busy)return markInternalDirty();
    if(!currentPlantao||!canEditQuiet()||scaleAutosaveRunning)return;
    Promise.resolve(confirmInternalTeam(internalAutosaveRoot,{auto:true})).then(()=>scheduleBaseScaleAuto()).catch(()=>{});
  },1000);
}
function clearInternalDirty(){
  unsavedInternalScale=false;
  renderScaleConfirmationStates();
}
function operationalNeedsConfirmation(){
  return !!currentPlantao && (unsavedOperationalScale || !currentPlantao.escala_operacional_confirmada_em);
}
function internalNeedsConfirmation(){
  return !!currentPlantao && (unsavedInternalScale || !currentPlantao.escala_interna_confirmada_em);
}
function unsavedRiskMessage({includeOperational=false,includeInternal=false,includeBook=false,action='continuar'}={}){
  const items=[];
  // Com permissão de edição a escala é salva sozinha: não perguntar.
  const autosave=!!currentPlantao&&canEditQuiet();
  if(includeOperational && !autosave && operationalNeedsConfirmation())items.push('• A ESCALA OPERACIONAL ainda precisa ser CONFIRMADA.');
  if(includeInternal && !autosave && internalNeedsConfirmation())items.push('• A EQUIPE INTERNA ainda precisa ser CONFIRMADA.');
  if(includeBook && unsavedBook)items.push('• O LIVRO possui alterações que ainda não foram salvas.');
  if(!items.length)return '';
  return 'ATENÇÃO — HÁ DADOS PENDENTES\n\n'+items.join('\n')+'\n\nSe você '+action+', poderá perder alterações ou deixar a escala sem confirmação.\n\nDeseja continuar mesmo assim?';
}
async function confirmUnsavedRisk(options){
  // v66: nomes escolhidos e ainda não gravados → SALVAR E SAIR / SAIR SEM SALVAR / CONTINUAR EDITANDO.
  const pend=[];
  if(options?.includeOperational){
    if(expressTechSelected.size)pend.push(['Técnicos',expressTechSelected.size+(expressTechSelected.size===1?' nome':' nomes'),'tech']);
    if(expressNurseSelected.size)pend.push(['Enfermeiros',expressNurseSelected.size+(expressNurseSelected.size===1?' nome':' nomes'),'nurse']);
  }
  if(options?.includeBook&&unsavedBook)pend.push(['Livro','alterações','book']);
  if(pend.length){
    const answer=await uiDialog({kind:'warn',title:pend.every(x=>x[2]==='book')?'LIVRO NÃO SALVO':'ESCALA NÃO SALVA',cancelValue:'stay',
      bodyHtml:'<ul class="ui-dialog-list">'+pend.map(([name,what])=>'<li><b>'+esc(name)+'</b><span>'+esc(what)+'</span></li>').join('')+'</ul>',
      buttons:[{label:'CONTINUAR EDITANDO',value:'stay'},{label:'SAIR SEM SALVAR',value:'drop',style:'danger-outline'},{label:'SALVAR E SAIR',value:'save',style:'primary',main:true}]});
    if(answer==='stay')return false;
    if(answer==='save'){
      for(const [,,key] of pend){
        if(key==='book'){await saveBook();if(unsavedBook)return false;continue;}
        await saveTeamSection(key);
        if(sectionPendingCount(key))return false; // erro ou falta escolher a viatura: continua na tela
      }
    }else{
      if(pend.some(x=>x[2]!=='book')){expressTechSelected.clear();expressNurseSelected.clear();renderExpressSelected();renderSectionSaveButtons();}
      if(pend.some(x=>x[2]==='book')){unsavedBook=false;if($('#bookObs'))$('#bookObs').value=bookMeta?.observacoes||'';}
    }
  }
  if(options?.includeOperational||options?.includeInternal)autoSaveScales();
  const msg=unsavedRiskMessage(options);
  return !msg || await uiAsk(msg,{ok:'CONTINUAR'});
}
function activeTeamScope(){
  return $('#teamInternalPanel')?.classList.contains('hidden')?'operational':'internal';
}
function serializeModalDraft(id){
  const modal=$('#'+id);
  if(!modal)return '';
  return [...modal.querySelectorAll('input,select,textarea')]
    .filter(el=>!['button','submit'].includes(el.type))
    .map(el=>el.id+'='+String(el.value||''))
    .join('|');
}
function modalHasUnsavedDraft(id){
  if(!TRACKED_DRAFT_MODALS.has(id))return false;
  const initial=modalDraftSnapshots.get(id);
  return initial!==undefined && serializeModalDraft(id)!==initial;
}
function anyDraftModalOpen(){
  return [...TRACKED_DRAFT_MODALS].some(id=>$('#'+id)?.classList.contains('show')&&modalHasUnsavedDraft(id));
}
function firstTwoNames(name){
  const parts=String(name||'').trim().split(/\s+/).filter(Boolean);
  return parts.slice(0,2).join(' ') || '—';
}
function displayName(p){
  if(!p)return '—';
  // Se a escala carregou uma versão antiga do profissional, usar o cadastro
  // atualizado da sessão antes de usar qualquer snapshot ou apelido legado.
  const live=p.id?professionals.find(x=>x.id===p.id):null;
  return (live?.nome_exibicao||live?.nome_de_guerra||
    p.nome_exibicao||p.nome_de_guerra||firstTwoNames(live?.nome_completo||p.nome_completo)).toUpperCase();
}
function professionalRoleKey(p){
  const f=norm(p?.funcao_sistema);
  if(f.includes('TECN')) return 'tech';
  if(f.includes('ENFERM')) return 'nurse';
  if(f.includes('MEDIC')) return 'doctor';
  if(f.includes('MOTOL')) return 'moto';
  if(f.includes('CONDUTOR')) return 'driver';
  return 'other';
}
function canDriveProfessional(p){
  // A categoria Rádio/TARM/Lavador não atribui automaticamente habilidade
  // de condução. Só a seleção explícita de Condutor habilita USB/USA.
  return hasProfessionalFunction(p,'Condutor')||hasProfessionalFunction(p,'Motolância');
}
function teamRoleKey(m){
  const f=norm(m?.funcao);
  if(f.includes('CONDUTOR')) return 'driver';
  if(f.includes('TECN')) return 'tech';
  if(f.includes('ENFERM')) return 'nurse';
  if(f.includes('MEDIC')) return 'doctor';
  if(f.includes('MOTOL')) return 'moto';
  return professionalRoleKey(m?.profissionais);
}
function roleLabel(k){
  return {driver:'CONDUTOR',tech:'TÉCNICO',nurse:'ENFERMEIRO',doctor:'MÉDICO',moto:'MOTOLÂNCIA'}[k] || 'PROFISSIONAL';
}
function vehicleType(v){ return norm(v?.tipo || v?.nome_original || v?.nome); }
function isAnapolisVehicle(v){ return norm(v?.bases?.nome)==='ANAPOLIS'; }
function vehicleById(id){ return vehicles.find(v=>v.id===id); }
function vehicleByCode(code){
  const n=norm(code).replace(/\s/g,'');
  return vehicles.find(v=>norm(v.codigo).replace(/\s/g,'')===n || norm(v.legacy_id).replace(/\s/g,'')===n || norm(v.nome_original||v.nome).replace(/\s/g,'')===n);
}
function activeTeamRows(){
  return team.filter(m=>norm(m.status || 'ATIVO')==='ATIVO');
}
function vehicleMembers(v){
  const list=activeTeamRows().filter(m=>
    !isRotationMember(m) &&
    (m.viatura_id===v.id || (!m.viatura_id && [v.nome,v.nome_original].some(name=>name&&norm(m.viatura_snapshot)===norm(name))))
  );
  const order={driver:1,tech:2,nurse:3,doctor:4,moto:5,other:9};
  return list.sort((a,b)=>(order[teamRoleKey(a)]||9)-(order[teamRoleKey(b)]||9));
}
function expectedRoles(v){
  const t=vehicleType(v);
  if(t.includes('USA')) return ['driver','nurse','doctor'];
  if(t.includes('USB')) return ['driver','tech'];
  if(t.includes('MOTO')) return ['moto'];
  return [];
}
function requiredDispatchRoles(v){
  const t=vehicleType(v);
  if(t.includes('USA')) return ['driver','nurse'];
  if(t.includes('USB')) return ['driver','tech'];
  // Motolância terá dois pilotos visíveis, mas a exigência mínima de empenho
  // não foi definida operacionalmente ainda, então não bloqueamos aqui.
  return [];
}
function crewHasRole(mem,role){
  return mem.some(m=>teamRoleKey(m)===role || (role==='tech'&&teamRoleKey(m)==='nurse'));
}
function crewCompleteness(v,mem=vehicleMembers(v)){
  const req=requiredDispatchRoles(v);
  if(!mem.length && !req.length) return {state:'empty',label:'SEM EQUIPE'};
  if(!req.length) return {state:mem.length?'complete':'empty',label:mem.length?'EQUIPE DEFINIDA':'SEM EQUIPE'};
  // Em Anápolis, a prontidão considera também quem será puxado automaticamente
  // do revezamento no momento do empenho.
  const effective=(isAnapolisVehicle(v)&&!vehicleType(v).includes('MOTO'))?automaticDispatchCrew(v):mem;
  if(!effective.length) return {state:'empty',label:'SEM EQUIPE'};
  const ok=req.every(r=>crewHasRole(effective,r));
  return ok?{state:'complete',label:'APTA PARA EMPENHO'}:{state:'partial',label:'EQUIPE PARCIAL'};
}
function dispatchRequirementText(v){
  const t=vehicleType(v);
  if(t.includes('USA')) return 'CONDUTOR + ENFERMEIRO';
  if(t.includes('USB')) return 'CONDUTOR + TÉCNICO/ENFERMEIRO';
  return '';
}
function validateDispatchCrew(v){
  if(!v)return true;
  const req=requiredDispatchRoles(v);
  if(!req.length)return true;
  const crew=automaticDispatchCrew(v);
  const missing=req.filter(r=>!crewHasRole(crew,r));
  if(!missing.length)return true;
  alert('Não é possível empenhar '+(v.nome||v.codigo)+'.\n\nEquipe mínima obrigatória: '+dispatchRequirementText(v)+'.\n\nComplete a equipe ou coloque os profissionais necessários no revezamento antes de acionar a viatura.');
  return false;
}
function activeOccurrence(v){
  return [...occurrences,...externalActiveOccurrences].find(o=>o.viatura_id===v.id && !['FINALIZADA','QTA','CANCELADA'].includes(norm(o.status)));
}
function occurrenceMembers(occId){
  return occurrenceTeam.filter(x=>x.ocorrencia_id===occId);
}
function occurrenceCrewText(o){
  const arr=occurrenceMembers(o.id);
  if(!arr.length) return '—';
  return arr.map(x=>x.nome_snapshot || displayName(x.profissionais)).filter(Boolean).join(' • ');
}
function statusInfo(v){
  const s=norm(v?.status_atual || 'BASE');
  if(s.includes('OCOR')) return {key:'occurrence',cls:'status-occurrence',label:'EM OCORRÊNCIA'};
  if(s.includes('RETORN')) return {key:'returning',cls:'status-returning',label:'RETORNANDO'};
  if(s.includes('ASSEP')) return {key:'asepsis',cls:'status-asepsis',label:'ASSEPSIA'};
  if(s.includes('PANE') || s.includes('MECAN')) return {key:'mechanical',cls:'status-mechanical',label:'PANE / BAIXADA'};
  if(s.includes('EQUIPE')) return {key:'noCrew',cls:'status-noCrew',label:'FALTA DE EQUIPE'};
  if(s.includes('MACA')) return {key:'noStretcher',cls:'status-noStretcher',label:'SEM MACA'};
  // v66: condutor FIXO ainda não chegou → viatura baixada até ele chegar ou o rádio ativar com ressalva.
  if(missingFixedDriver(v)&&!activatedWithoutDriver(v))return {key:'noDriver',cls:'status-noDriver',label:'BAIXADA • CONDUTOR NÃO CHEGOU'};
  return {key:'base',cls:'status-base',label:'QRV / BASE'};
}
/* v66: regra do condutor que não chegou (só USA/USB de Anápolis, só condutor FIXO).
   Baixada automática; ATIVAR MESMO ASSIM marca o plantão ([ATIVA-SEM-COND:viatura]) e põe os
   condutores fixos daquela categoria no revezamento ([ANTES-REV:viatura] [SEM-COND] na observação).
   Quando ele chega, a marca sai e cada um volta para a sua viatura. */
const SEM_COND_OPEN=/\[ANTES-REV:([0-9a-f-]{36})\] \[SEM-COND\]/i;
function missingFixedDriver(v){
  if(!v?.id||!isAnapolisVehicle(v)||vehicleType(v).includes('MOTO')||!isOpenShift(currentPlantao))return null;
  const late=team.find(m=>norm(m.status)==='PREVISTO'&&m.viatura_id===v.id&&teamRoleKey(m)==='driver');
  if(!late||hasFixedDriver(v))return null;
  return late;
}
function hasFixedDriver(v){return activeTeamRows().some(m=>m.viatura_id===v.id&&!isRotationMember(m)&&teamRoleKey(m)==='driver');}
function semCondTags(){return [...String(currentPlantao?.obs_revezamento||'').matchAll(/\[ATIVA-SEM-COND:([0-9a-f-]{36})\]/gi)].map(m=>m[1]);}
function activatedWithoutDriver(v){return !!v?.id&&semCondTags().includes(v.id);}
function semCondOpenRows(){return activeTeamRows().filter(m=>isRotationMember(m)&&teamRoleKey(m)==='driver'&&SEM_COND_OPEN.test(String(m.observacao||'')));}
async function activateWithoutDriver(vId){
  const v=vehicleById(vId),late=missingFixedDriver(v);
  if(!v||!late||!canEditOpenShift())return;
  const type=vehicleType(v).includes('USA')?'USA':'USB',key=type+'_CONDUTOR';
  const rows=groupFixedRows(key),busy=busyVehicleByPerson();
  const others=rows.map(m=>'• '+priorityPersonName(m)+' ('+(vehicleById(m.viatura_id)?.nome||'')+')'+(busy.has(m.profissional_id)?' — em ocorrência, entra ao voltar':'')).join('\n');
  if(!await uiAsk('ATIVAR SEM O CONDUTOR FIXO?\n\n'+(v.nome||v.codigo)+' • '+priorityPersonName(late)+' ainda não chegou.\n\n'+
    (others?'Condutores das '+type+' entram em revezamento até ele chegar:\n'+others:'O condutor sai do revezamento das '+type+'.'),{ok:'ATIVAR'}))return;
  if(rows.length){
    const moved=await offline.userAction('Ativar viatura sem o condutor fixo',async()=>{
      for(const m of rows){
        const own=vehicleById(m.viatura_id);
        const patch={tipo_escala:'REVEZAMENTO',viatura_id:null,viatura_snapshot:null,grupo_revezamento:key,revezamento_tipo_viatura:type,
          ordem_inicial:m.ordem_inicial??(Number.isFinite(Number(own?.ordem_exibicao))?Number(own.ordem_exibicao):null),
          observacao:(m.observacao?m.observacao+'\n':'')+rotationStamp()+' '+(v.nome||v.codigo)+' ativada sem o condutor fixo: '+(own?.nome||'viatura')+' → revezamento '+type+' [ANTES-REV:'+(own?.id||'')+'] [SEM-COND]'};
        const {data,error}=await supabase.from('equipe_plantao').update(patch).eq('id',m.id).eq('status','ATIVO').select('id').maybeSingle();
        if(error||!data)throw error||new Error('A escala de '+priorityPersonName(m)+' foi alterada. Atualize e tente de novo.');
      }
      return true;
    });
    if(actionFailed(moved)){await loadAll(selectedDate());return;}
  }
  const {error}=await writeObsRevezamento(obs=>obs.split('[ATIVA-SEM-COND:'+v.id+']').join('')+' [ATIVA-SEM-COND:'+v.id+']');
  if(error)alert('Não foi possível ativar a viatura: '+error.message);
  await afterDriverRuleChange();
}
async function afterDriverRuleChange(){
  markOperationalDirty();
  await loadAll(selectedDate());
  await loadExpressScale().catch(()=>{});
  await refreshBookProjection().catch(()=>{});
}
// Condutor chegou (ou saiu a marca): devolve cada um à sua viatura. Em ocorrência: fica para a volta à base.
async function settleNoDriver(deactivateId=null){
  if(!currentPlantao||!isOperator()||!isOpenShift(currentPlantao))return;
  const tags=semCondTags();
  if(!tags.length&&!semCondOpenRows().length)return;
  const done=tags.filter(id=>id===deactivateId||!vehicleById(id)||hasFixedDriver(vehicleById(id)));
  if(done.length){
    const {error}=await writeObsRevezamento(obs=>done.reduce((o,id)=>o.split('[ATIVA-SEM-COND:'+id+']').join(''),obs));
    if(error)return alert('Não foi possível atualizar o revezamento: '+error.message);
  }
  const typeOf=id=>{const v=vehicleById(id);return v?(vehicleType(v).includes('USA')?'USA':'USB'):'';};
  const still=new Set(semCondTags().map(typeOf)),taken=new Set(),plan=[];
  for(const m of semCondOpenRows()){
    const v=vehicleById(SEM_COND_OPEN.exec(String(m.observacao||''))?.[1]);
    if(!v||still.has(typeOf(v.id))||memberIsBusy(m)||hasFixedDriver(v)||taken.has(v.id))continue;
    taken.add(v.id);plan.push({m,v});
  }
  if(plan.length)await offline.userAction('Condutores de volta às viaturas',async()=>{
    for(const {m,v} of plan){
      const obs=String(m.observacao||'').replace(/\[ANTES-REV:/gi,'[REV-FEITO:')+'\n'+rotationStamp()+' Voltou do revezamento para '+(v.nome||v.codigo)+'.';
      const {data,error}=await supabase.from('equipe_plantao').update({tipo_escala:'FIXO EM VIATURA',viatura_id:v.id,viatura_snapshot:v.nome,grupo_revezamento:null,revezamento_tipo_viatura:null,observacao:obs})
        .eq('id',m.id).eq('status','ATIVO').select('id').maybeSingle();
      if(error||!data)throw error||new Error('A escala de '+priorityPersonName(m)+' foi alterada. Atualize e confira.');
    }
    return true;
  });
  if(done.length||plan.length){
    await afterDriverRuleChange();
    if(plan.length)setSync('De volta à viatura: '+plan.map(({m,v})=>priorityPersonName(m)+' → '+(v.nome||v.codigo)).join(', '),'warn');
  }
}
document.addEventListener('click',e=>{
  const on=e.target.closest?.('[data-activate-no-driver]'),off=e.target.closest?.('[data-deactivate-no-driver]');
  if(!on&&!off)return;
  e.preventDefault();e.stopPropagation();
  (on?activateWithoutDriver(on.dataset.activateNoDriver):settleNoDriver(off.dataset.deactivateNoDriver)).catch(err=>alert(err.message||err));
},true);
function statusDbValue(key){
  return {base:'BASE',occurrence:'OCORRENCIA',returning:'RETORNANDO',asepsis:'ASSEPSIA',mechanical:'PANE',noCrew:'SEM EQUIPE',noStretcher:'SEM MACA'}[key] || key;
}
const ALA_CYCLE=['ALFA','BRAVO','CHARLIE','DELTA'];
const ALA_REFERENCE_DATE='2026-09-29';
const ALA_REFERENCE_INDEX=2; // 29/09/2026 = CHARLIE, referência do sistema anterior

function saoPauloNowParts(){
  const parts=new Intl.DateTimeFormat('en-US',{
    timeZone:'America/Sao_Paulo',
    year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',hourCycle:'h23'
  }).formatToParts(new Date());
  return Object.fromEntries(parts.map(p=>[p.type,p.value]));
}
function addDaysIso(dateIso,delta){
  const d=new Date(dateIso+'T12:00:00Z');
  d.setUTCDate(d.getUTCDate()+delta);
  return d.toISOString().slice(0,10);
}
function operationalShiftContext(){
  const p=saoPauloNowParts();
  const calendarDate=p.year+'-'+p.month+'-'+p.day;
  const hour=Number(p.hour||0);
  if(hour<7){
    return {date:addDaysIso(calendarDate,-1),turno:'NOTURNO',calendarDate,hour};
  }
  if(hour<19){
    return {date:calendarDate,turno:'DIURNO',calendarDate,hour};
  }
  return {date:calendarDate,turno:'NOTURNO',calendarDate,hour};
}
function localTodayIso(){
  return operationalShiftContext().date;
}
function alaForDate(dateIso){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(String(dateIso||'')))return '—';
  const ref=Date.parse(ALA_REFERENCE_DATE+'T00:00:00Z');
  const cur=Date.parse(dateIso+'T00:00:00Z');
  const diff=Math.round((cur-ref)/86400000);
  const idx=((ALA_REFERENCE_INDEX+diff)%ALA_CYCLE.length+ALA_CYCLE.length)%ALA_CYCLE.length;
  return ALA_CYCLE[idx];
}
function normalizeTurno(value){
  const t=norm(value);
  return t.includes('NOT')?'NOTURNO':'DIURNO';
}
function syncDateAndAla(dateIso,turnoOverride=null){
  const ctx=operationalShiftContext();
  const date=dateIso||ctx.date;
  const ala=alaForDate(date);
  const turno=turnoOverride?normalizeTurno(turnoOverride):(date===ctx.date?ctx.turno:ctx.turno);
  $('#shiftDate').value=date;
  $('#dayAlaBadge').textContent='ALA DO DIA: '+ala+' • '+turno;
  updateScaleReferenceUI({ala,turno,date});
  return {ala,turno,date};
}
function selectedDate(){
  return $('#shiftDate').value || currentPlantao?.data_plantao || operationalShiftContext().date;
}
function operationalShiftKey(ctx=operationalShiftContext()){
  return ctx.date+'|'+ctx.turno+'|'+alaForDate(ctx.date);
}
function nextShiftContext(ctx){
  const night=normalizeTurno(ctx.turno)==='NOTURNO';
  const currentDate=ctx.date||ctx.data_plantao;
  const date=night?addDaysIso(currentDate,1):currentDate;
  return {date,turno:night?'DIURNO':'NOTURNO',ala:alaForDate(date)};
}
function shiftExpectedStart(ctx){
  const date=ctx.date||ctx.data_plantao;
  return new Date(date+'T'+(normalizeTurno(ctx.turno)==='DIURNO'?'07:00:00':'19:00:00')+'-03:00');
}
function shiftExpectedEnd(ctx){
  const date=ctx.date||ctx.data_plantao;
  const night=normalizeTurno(ctx.turno)==='NOTURNO';
  return new Date((night?addDaysIso(date,1):date)+'T'+(night?'07:00:00':'19:00:00')+'-03:00');
}
function shiftTitle(ctx){
  const date=ctx.date||ctx.data_plantao;
  return 'ALA '+(ctx.ala||alaForDate(date))+' • '+normalizeTurno(ctx.turno)+' • '+fmtDate(date);
}
async function resolveOperationalShiftContext(){
  const clock=operationalShiftContext();
  const opened=await supabase.from('plantoes')
    .select('id,data_plantao,turno,ala,status,iniciado_em,repasse_plantao')
    .eq('status','ABERTO').order('iniciado_em',{ascending:false}).limit(60);
  if(opened.error)throw opened.error;
  const currentOrConfirmed=p=>confirmedHandoffSuccessor(opened.data||[],p)||p;
  // Não seguir o relógio enquanto houver plantão ABERTO: 07h ou 19h
  // não encerram o Livro e nem permitem apagar a escala visível.
  if(isOpenShift(currentPlantao)){
    const fresh=await supabase.from('plantoes').select('id,data_plantao,turno,ala,status,iniciado_em').eq('id',currentPlantao.id).maybeSingle();
    if(fresh.error)throw fresh.error;
    if(fresh.data&&isOpenShift(fresh.data))return shiftContextOf(currentOrConfirmed(fresh.data),alaForDate);
    if(fresh.data)currentPlantao={...currentPlantao,...fresh.data};
  }
  const fixedId=storedShiftId();
  if(!currentPlantao&&fixedId){
    const saved=await supabase.from('plantoes')
      .select('id,data_plantao,turno,ala,status,iniciado_em')
      .eq('id',fixedId).maybeSingle();
    if(saved.error)throw saved.error;
    // Um plantão ENCERRADO só continua na tela até o próximo turno existir: se
    // outro computador já abriu um plantão mais novo, ou se ele é de mais de
    // um dia atrás, seguir o atual (05/12: PC preso no 26/11 encerrado).
    const priorDay=new Date(clock.date+'T12:00:00Z');priorDay.setUTCDate(priorDay.getUTCDate()-1);
    const newerOpen=(opened.data||[]).some(p=>p.id!==fixedId&&p.data_plantao>=(saved.data?.data_plantao||''));
    const staleHold=!!saved.data&&saved.data.data_plantao<priorDay.toISOString().slice(0,10);
    if(saved.data&&(isOpenShift(saved.data)||
      (norm(saved.data.status)==='ENCERRADO'&&storedShiftHoldId()===fixedId&&!newerOpen&&!staleHold))){
      return shiftContextOf(currentOrConfirmed(saved.data),alaForDate);
    }
    if(saved.data&&norm(saved.data.status)==='ENCERRADO'){
      try{localStorage.removeItem(shiftStorageKey('ativo'));localStorage.removeItem(shiftStorageKey('aguardando'));}catch{}
    }
  }
  const selected=chooseUnfinishedShift(opened.data||[],clock,alaForDate);
  const confirmed=currentOrConfirmed(selected);
  if(confirmed)return shiftContextOf(confirmed,alaForDate);
  // Sem plantão aberto, mostrar o turno do relógio para consulta, mas
  // nunca iniciar automaticamente uma escala nova; exigir confirmação.
  return {...clock,ala:alaForDate(clock.date)};
}
function plantaoShiftKey(p=currentPlantao){
  if(!p)return '';
  return String(p.data_plantao||'')+'|'+normalizeTurno(p.turno||'')+'|'+norm(p.ala||'');
}
function currentScaleContext(){
  const now=operationalShiftContext();
  if(currentPlantao){
    return {
      date:currentPlantao.data_plantao||now.date,
      ala:norm(currentPlantao.ala||alaForDate(currentPlantao.data_plantao||now.date)),
      turno:normalizeTurno(currentPlantao.turno||now.turno)
    };
  }
  const date=selectedDate()||now.date;
  return {
    date,
    ala:alaForDate(date),
    turno:date===now.date?now.turno:normalizeTurno($('#expressTurno')?.value||now.turno)
  };
}
function activeScaleReference(){
  const ctx=currentScaleContext();
  return manualScaleReference
    ? {...ctx,ala:manualScaleReference.ala,turno:manualScaleReference.turno}
    : ctx;
}
function updateScaleReferenceUI(baseContext=null){
  const base=baseContext||currentScaleContext();
  const selected=manualScaleReference||base;
  if($('#expressAla'))$('#expressAla').value=selected.ala;
  if($('#expressTurno'))$('#expressTurno').value=selected.turno;
  const manual=!!manualScaleReference;
  const mode=$('#scaleReferenceMode');
  if(mode){
    mode.classList.toggle('manual',manual);
    mode.textContent=manual?'MANUAL • REFERÊNCIA ESCOLHIDA':'AUTOMÁTICA • ALA E TURNO DO PLANTÃO';
  }
  $('#autoScaleReferenceBtn')?.classList.toggle('hidden',!manual);
  if($('#expressCurrentShift')){
    $('#expressCurrentShift').textContent=manual
      ? 'PLANTÃO: ALA '+base.ala+' • '+base.turno+' • '+fmtDate(base.date)+' | REFERÊNCIA MANUAL: '+selected.ala+' • '+selected.turno
      : 'ALA '+base.ala+' • '+base.turno+' • '+fmtDate(base.date);
  }
}
function askToApplyScaleReference(){
  const ala=norm($('#expressAla').value);
  const turno=normalizeTurno($('#expressTurno').value);
  const base=currentScaleContext();
  if(!ALA_CYCLE.includes(ala))return alert('Escolha uma Ala válida.');
  if(ala===base.ala&&turno===base.turno){
    return restoreAutomaticScaleReference();
  }
  if(manualScaleReference?.ala===ala&&manualScaleReference?.turno===turno){
    updateScaleReferenceUI();
    return;
  }
  pendingScaleReference={ala,turno,date:base.date,plantaoKey:plantaoShiftKey()};
  $('#scaleReferenceDetails').innerHTML=
    '<p><b>Plantão operacional aberto:</b> '+esc(shiftTitle(base))+'</p>'+
    '<p><b>Escala de referência solicitada:</b> ALA '+esc(ala)+' • '+esc(turno)+'</p>'+
    '<p><strong>ATENÇÃO:</strong> Você está escolhendo os titulares de uma Ala/turno diferente. Isso não muda a data, a Ala ou o turno do plantão operacional, não encerra plantões e não substitui registros já realizados.</p>'+
    '<p>As decisões de FIXO, PERMUTA, REVEZAMENTO e AUSENTE feitas a partir dessa referência serão registradas no plantão aberto atual. Revise os nomes antes de confirmar. Alterações pendentes da escala ainda precisam ser confirmadas.</p>';
  $('#scaleReferenceAcknowledge').checked=false;
  $('#applyScaleReferenceBtn').disabled=true;
  openModal('scaleReferenceModal');
}
async function applyManualScaleReference(){
  if(!pendingScaleReference||!$('#scaleReferenceAcknowledge').checked)return;
  const pending=pendingScaleReference;
  if(pending.plantaoKey!==plantaoShiftKey()||pending.date!==currentScaleContext().date){
    pendingScaleReference=null;
    closeModal('scaleReferenceModal');
    updateScaleReferenceUI();
    return alert('O plantão mudou durante a escolha. Confira os dados e selecione a escala novamente.');
  }
  manualScaleReference={ala:pending.ala,turno:pending.turno};
  pendingScaleReference=null;
  closeModal('scaleReferenceModal');
  await loadExpressScale();
  setSync('Referência manual ativa: '+manualScaleReference.ala+' • '+manualScaleReference.turno+' | Plantão operacional permanece '+shiftTitle(currentScaleContext()),'warn');
}
async function restoreAutomaticScaleReference(){
  if(manualScaleReference&&!await confirmUnsavedRisk({includeOperational:true,includeInternal:true,includeBook:true,action:'voltar à escala automática'})){
    updateScaleReferenceUI();
    return false;
  }
  manualScaleReference=null;
  pendingScaleReference=null;
  await loadExpressScale();
  setSync('Escala de referência automática • '+shiftTitle(currentScaleContext()));
  return true;
}
async function synchronizeCurrentOperationalShift(force=false){
  if(!session||operationalShiftSyncBusy||(!autoFollowCurrentShift&&!force))return;
  if(offline.status().busy&&!force)return;
  if(currentPlantao&&(!offline.status().connected||offline.status().pending)){
    if(force)await loadAll(currentPlantao.data_plantao,currentPlantao.turno);
    return;
  }
  operationalShiftSyncBusy=true;
  try{
    const clockKey=operationalShiftKey();
    const ctx=await resolveOperationalShiftContext();
    const key=operationalShiftKey(ctx);
    if(!force&&plantaoShiftKey()===key&&isOpenShift(currentPlantao)){
      lastClockShiftKey=clockKey;
      if(clockKey!==key)setSync('Virada de horário detectada. Plantão anterior preservado até ENCERRAR PLANTÃO / ENVIAR LIVRO.','warn');
      return;
    }
    if(!force&&clockKey===lastClockShiftKey&&plantaoShiftKey()===key)return;
    if(key!==plantaoShiftKey()&&(unsavedOperationalScale||unsavedInternalScale||unsavedBook||operatorNotes.pending()||anyDraftModalOpen())){
      if(pendingShiftWarningKey!==key){
        pendingShiftWarningKey=key;
        alert('TROCA DE PLANTÃO DETECTADA\n\nExistem alterações não salvas nesta tela. Salve ou confirme antes de trocar o plantão.');
      }
      setSync('Troca de plantão aguardando salvamento','warn');
      return;
    }
    if(manualScaleReference&&key!==plantaoShiftKey()){
      // Uma nova abertura de plantão volta à referência automática, nunca arrasta outra Ala.
      manualScaleReference=null;
    }
    syncDateAndAla(ctx.date,ctx.turno);
    await loadAll(ctx.date,ctx.turno,true);
    await loadExpressScale();
    if(currentPlantao)await loadBookData();
    if(!$('#teamInternalPanel')?.classList.contains('hidden'))renderInternalEditors();
    if($('#book')?.classList.contains('active'))renderBook();
    lastOperationalShiftKey=key;
    lastClockShiftKey=clockKey;
    pendingShiftWarningKey='';
    setSync(currentPlantao&&norm(currentPlantao.status)==='ENCERRADO'
      ?(canReopenCurrentShift()?'Turno vigente encerrado • use REABRIR PLANTÃO':'Plantão encerrado • use INICIAR PRÓXIMA ESCALA')
      :'Plantão sincronizado • '+shiftTitle(ctx),currentPlantao&&norm(currentPlantao.status)==='ENCERRADO'?'warn':'ok');
  }catch(error){
    console.error('Falha ao sincronizar plantão',error);
    setSync('Falha ao sincronizar plantão: '+(error.message||error),'warn');
  }finally{
    operationalShiftSyncBusy=false;
  }
}
function stopOperationalShiftMonitor(){
  if(operationalShiftTimer){
    clearInterval(operationalShiftTimer);
    operationalShiftTimer=null;
  }
}
function startOperationalShiftMonitor(){
  stopOperationalShiftMonitor();
  operationalShiftTimer=setInterval(()=>{
    if(!session)return;
    // O alerta de última hora deve atualizar sem precisar recarregar o banco,
    // inclusive se o plantão tiver sido selecionado manualmente.
    if(currentPlantao&&$('#base')?.classList.contains('active'))renderRotation();
    if(currentPlantao&&$('#team')?.classList.contains('active'))renderTeamPreview();
    if(!autoFollowCurrentShift)return;
    const key=operationalShiftKey();
    if(key!==lastClockShiftKey || !currentPlantao){
      synchronizeCurrentOperationalShift().catch(console.error);
    }
  },30000);
}

// v79: menu principal (Painel, Escalar, Livro) e submenu de consultas.
function markActiveTab(id){
  $$('.tab').forEach(tab=>{
    const on=tab.dataset.page===id;
    tab.classList.toggle('active',on);
    if(on)tab.setAttribute('aria-current','page');else tab.removeAttribute('aria-current');
  });
}
// O resumo das equipes mora no HISTÓRICO, com os mesmos totais no topo.
let historyView='occurrences';
function showHistoryView(view){
  historyView=view==='team'?'team':'occurrences';
  $('#historyTeamView').hidden=historyView!=='team';
  $('#historyOccView').hidden=historyView==='team';
  $$('[data-history-view]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.historyView===historyView)));
}
async function openPage(id){
  const current=document.querySelector('.page.active')?.id||'';
  if(current && current!==id){
    if(current==='team'){
      // Só cobra a confirmação da seção aberta. Alterações pendentes
      // de qualquer seção continuam protegidas contra perda.
      const scope=activeTeamScope();
      if(!await confirmUnsavedRisk({
        includeOperational:scope==='operational'||unsavedOperationalScale,
        includeInternal:scope==='internal'||unsavedInternalScale,
        action:'sair desta página'
      }))return false;
    }
    if(current==='book'){
      if(!await confirmUnsavedRisk({includeInternal:true,includeBook:true,action:'sair do LIVRO'}))return false;
    }
  }
  [...document.querySelectorAll('.page')].forEach(x=>x.classList.remove('active'));
  $('#'+id)?.classList.add('active');
  markActiveTab(id);
  if(id==='history'){renderHistory();showHistoryView(historyView);}
  if(id==='kmcalc') initKmCalc();
  if(id==='team'){
    const navigateToTeamSection=()=>$('#team')?.scrollIntoView({behavior:'smooth',block:'start'});
    if(current==='team'){
      renderTeamPreview();
      navigateToTeamSection();
    }else{
      const ready=autoFollowCurrentShift?synchronizeCurrentOperationalShift():Promise.resolve();
      ready.then(()=>{
        renderTeamPreview();
        loadExpressScale();
        renderRegistry();
        navigateToTeamSection();
      }).catch(e=>alert(e.message||e));
    }
  }
  if(id==='book'){
    const ready=autoFollowCurrentShift?synchronizeCurrentOperationalShift():Promise.resolve();
    ready.then(()=>loadBookData()).then(()=>{renderInternalEditors();renderBook();renderScaleConfirmationStates()}).catch(e=>alert(e.message||e));
  }
}
window.openPage=openPage;

function openModal(id){
  $('#'+id)?.classList.add('show');
  if(TRACKED_DRAFT_MODALS.has(id)){
    setTimeout(()=>modalDraftSnapshots.set(id,serializeModalDraft(id)),0);
  }
}
function closeModal(id){
  if(offline.afterCommit(()=>closeModal(id)))return;
  $('#'+id)?.classList.remove('show');
  modalDraftSnapshots.delete(id);
}
async function requestCloseModal(id){
  if(id==='scaleReferenceModal'){
    pendingScaleReference=null;
    closeModal(id);
    updateScaleReferenceUI();
    return true;
  }
  if(modalHasUnsavedDraft(id)){
    // v66: janela de escala oferece SALVAR; nas outras, só continuar ou fechar.
    const saveBtn={teamModal:'#saveTeam',expressPermutaModal:'#saveExpressPermutaBtn',earlyExitModal:'#earlyExitSaveBtn'}[id];
    const canSave=!!saveBtn&&!$(saveBtn)?.disabled;
    const answer=await uiDialog({kind:'warn',title:'ALTERAÇÃO NÃO SALVA',text:$('#'+id)?.querySelector('h2')?.textContent||'',cancelValue:'stay',
      buttons:[{label:'CONTINUAR EDITANDO',value:'stay',main:!canSave},{label:'SAIR SEM SALVAR',value:'drop',style:'danger-outline'},...(canSave?[{label:'SALVAR',value:'save',style:'primary',main:true}]:[])]});
    if(answer==='save'){$(saveBtn).click();return false;}
    if(answer!=='drop')return false;
  }
  closeModal(id);
  return true;
}

async function ensureProfessionals(){
  if(professionals.length) return professionals;
  const {data,error}=await supabase.from('profissionais')
    .select('id,legacy_id,nome_completo,nome_de_guerra,nome_exibicao,nomes_anteriores,funcao_sistema,funcoes_habilitadas,categoria_origem,topico_ntfy,ativo,base_descentralizada,bases_atuacao')
    .eq('ativo',true)
    .order('nome_completo');
  if(error) throw error;
  professionals=data||[];
  return professionals;
}

async function choosePlantao(preferredDate,preferredTurno=null,preferredAla=null){
  const date=preferredDate||operationalShiftContext().date;
  let q=supabase.from('plantoes').select('*').eq('data_plantao',date);
  if(preferredTurno)q=q.eq('turno',normalizeTurno(preferredTurno));
  if(preferredAla)q=q.eq('ala',norm(preferredAla));
  const {data,error}=await q.order('iniciado_em',{ascending:false});
  if(error)throw error;
  const list=data||[];
  return list.find(x=>norm(x.status)==='ABERTO') || list[0] || null;
}
async function ensureOperationalPlantao(date,turno,ala,{novoMesmoTurno=false}={}){
  const exact=await choosePlantao(date,turno,ala);
  if(exact&&!(novoMesmoTurno&&norm(exact.status)==='ENCERRADO')){
    if(norm(exact.status)==='ENCERRADO')throw new Error('Este plantão já foi encerrado. Inicie a próxima escala.');
    return exact;
  }
  const payload={
    data_plantao:date,turno:normalizeTurno(turno),ala:norm(ala),status:'ABERTO',
    iniciado_em:new Date().toISOString(),tipo_plantao:'OPERACIONAL',operador_abertura:profile?.nome||null
  };
  let {data,error}=await supabase.from('plantoes').insert(payload).select().single();
  if(error&&String(error.code)==='23505'){
    return await choosePlantao(date,turno,ala);
  }
  if(error)throw error;
  return data;
}

async function loadAll(...args){
  let complete;
  const pending=new Promise(resolve=>{complete=resolve});
  activeLoads.add(pending);
  loadAvisos();
  try{return await loadAllContents(...args)}
  finally{activeLoads.delete(pending);complete()}
}
async function loadAllContents(preferredDate=null,preferredTurno=null,skipAutoCreate=false){
  const ctx=operationalShiftContext();
  const previous=currentPlantao;
  const date=preferredDate||selectedDate()||ctx.date;
  const turno=normalizeTurno(preferredTurno||(previous?.data_plantao===date?previous.turno:null)||ctx.turno);
  const initialShift=syncDateAndAla(date,turno);
  const ala=initialShift.ala;
  const isCurrentShift=autoFollowCurrentShift;


  // During an ordinary refresh keep the last complete view until each read
  // arrives. Emptying the arrays exposed idle people and stale action buttons.
  const sameShift=previous?.data_plantao===date&&normalizeTurno(previous.turno)===turno;
  if(!sameShift){
    currentPlantao=null;
    vehicles=[];team=[];occurrences=[];externalActiveOccurrences=[];rotation=[];manualRotation=[];occurrenceTeam=[];occurrenceConfirmations=[];
  }
  teamLoaded=false;
  const warnings=[];
  let participationReady=false;

  try{
    try{
      currentPlantao=await choosePlantao(date,turno,ala);
      // A criação de plantão é EXCLUSIVAMENTE feita pelo botão de
      // início/encerramento. Nunca criar na virada de 07h ou 19h.
      syncDateAndAla(date,currentPlantao?.turno||turno);
    }catch(e){
      console.warn('Falha ao carregar plantão',e);
      warnings.push('plantão');
      syncDateAndAla(date,turno);
    }

    // A frota e as bases são carregadas primeiro e de forma independente.
    // Assim, um erro em equipe/revezamento nunca mais faz as viaturas sumirem do painel.
    const [vr,br]=await Promise.all([
      supabase.from('viaturas').select('*').eq('ativo',true).order('ordem_exibicao'),
      supabase.from('bases').select('id,nome,tipo,municipio,ordem_exibicao').eq('ativo',true)
    ]);
    if(vr.error)throw vr.error;
    if(br.error)warnings.push('bases');
    const basesMap=new Map((br.data||[]).map(b=>[b.id,b]));
    vehicles=(vr.data||[]).map(v=>vehicleWithDisplayName({...v,bases:basesMap.get(v.base_id)||null}));

    try{
      await ensureProfessionals();
    }catch(e){
      console.warn('Falha ao carregar profissionais',e);
      warnings.push('profissionais');
      professionals=[];
    }
    const profMap=new Map(professionals.map(p=>[p.id,p]));

    if(currentPlantao&&isCurrentShift&&norm(currentPlantao.status)==='ABERTO'){
      try{
        // Pré-carrega apenas as referências da escala. Ninguém entra como ATIVO automaticamente.
        await loadBookData();
      }catch(e){
        console.warn('Falha ao pré-carregar referências da escala',e);
        warnings.push('pré-carga das escalas');
      }
    }

    if(currentPlantao){
      const [tr,or,rr,mr]=await Promise.all([
        supabase.from('equipe_plantao').select('*').eq('plantao_id',currentPlantao.id),
        supabase.from('ocorrencias').select('*').eq('plantao_id',currentPlantao.id).order('criado_em',{ascending:false}),
        supabase.from('revezamento_plantao').select('*').eq('plantao_id',currentPlantao.id).order('grupo_revezamento').order('ordem_inicial'),
        supabase.from('prioridade_manual_revezamento').select('id,plantao_id,grupo,equipe_plantao_id,viatura_id,posicao,criado_em').eq('plantao_id',currentPlantao.id)
      ]);

      if(tr.error){console.warn(tr.error);warnings.push('equipe')}
      else{
        team=(tr.data||[]).map(m=>({...m,profissionais:profMap.get(m.profissional_id)||null}));
        teamLoaded=true;
      }

      if(or.error){console.warn(or.error);warnings.push('ocorrências')}
      else occurrences=or.data||[];

      if(rr.error){console.warn(rr.error);warnings.push('revezamento')}
      else rotation=(rr.data||[]).map(m=>({...m,profissionais:profMap.get(m.profissional_id)||null}));
      if(mr.error){console.warn(mr.error);warnings.push('ordem manual')}
      else manualRotation=mr.data||[];

      const carryIds=handoffIncomingIds(currentPlantao);
      if(carryIds.length){
        const carried=await supabase.from('ocorrencias').select('*').in('id',carryIds);
        if(carried.error)throw carried.error;
        const own=new Map(occurrences.map(o=>[o.id,o]));
        for(const o of carried.data||[])own.set(o.id,o);
        occurrences=[...own.values()];
      }
      if(isOpenShift(currentPlantao)){
        const live=await supabase.from('ocorrencias').select('*').in('status',['EM OCORRENCIA','RETORNANDO']);
        if(live.error)throw live.error;
        externalActiveOccurrences=(live.data||[]).filter(o=>!occurrences.some(own=>own.id===o.id));
        // Every ongoing call keeps its normal card and operational controls.
        // Historical completed calls remain scoped to their original shift.
        occurrences.push(...externalActiveOccurrences);
        // Never advertise an occupied vehicle as QRV, including a clean start.
        for(const v of vehicles){
          const busy=[...occurrences,...externalActiveOccurrences].find(o=>o.viatura_id===v.id&&['EM OCORRENCIA','RETORNANDO'].includes(norm(o.status)));
          if(busy)v.status_atual=busy.status;
        }
      }
      if(occurrences.length||externalActiveOccurrences.length){
        const ids=[...new Set([...occurrences,...externalActiveOccurrences].map(o=>o.id))];
        const et=await supabase.from('equipe_ocorrencia').select('*').in('ocorrencia_id',ids);
        if(et.error){console.warn(et.error);warnings.push('equipe das ocorrências')}
        else{occurrenceTeam=(et.data||[]).map(m=>({...m,profissionais:profMap.get(m.profissional_id)||null}));participationReady=true;}
        await loadOccurrenceConfirmations(ids);
      }else if(!or.error){
        participationReady=true;
      }
    }

    if(participationReady){
      const active=activeOccurrenceIdsSet();
      lastKnownBusyPeople=new Set(occurrenceTeam.filter(m=>active.has(m.ocorrencia_id)).map(m=>m.profissional_id));
    }
    syncRotationCriterionFromPlantao();
    renderAll();
    if(currentPlantao){
      if(autoFollowCurrentShift&&norm(currentPlantao.status)==='ABERTO')
        rememberShiftSelection(currentPlantao);
      const turno=normalizeTurno(currentPlantao.turno||initialShift.turno);
      $('#plantaoInfo').textContent='Plantão '+(currentPlantao.legacy_id||'')+' • '+fmtDate(date)+' • ALA '+(currentPlantao.ala||ala)+' • '+turno+' • '+currentPlantao.status;
    }else{
      $('#plantaoInfo').textContent=fmtDate(date)+' • ALA '+ala+' • '+initialShift.turno+' • ainda não há plantão aberto para esta data no novo banco';
    }

    if(warnings.length){
      setSync('Frota carregada. Atenção: não foi possível carregar '+[...new Set(warnings)].join(', ')+'.','warn');
    }else{
      setSync('Banco conectado • atualização em tempo real ativa');
    }
  }catch(e){
    console.error(e);
    // Mesmo em erro total, tenta renderizar o estado disponível para não deixar a tela vazia.
    try{renderAll()}catch(renderError){console.error(renderError)}
    setSync('Erro ao carregar o painel: '+(e.message||String(e)),'error');
  }
}

/* ---------- Quadro de avisos do serviço (06/12) ----------
   Alterações que passam de um plantão para o outro (viatura baixada, etc.).
   Grava direto no banco (tabela avisos_servico). Sem a tabela, o quadro some. */
let avisos=[],avisosDisponivel=false;
async function loadAvisos(){
  try{
    const {data,error}=await remoteSupabase.from('avisos_servico').select('*').is('resolvido_em',null).order('criado_em');
    if(error)throw error;
    avisos=data||[];avisosDisponivel=true;
  }catch(error){avisosDisponivel=false;avisos=[];}
  renderAvisos();
}
function avisoPrecisaCiente(a){
  return !!currentPlantao&&a.plantao_id!==currentPlantao.id&&a.ciente_plantao_id!==currentPlantao.id;
}
function avisoQuem(){return profile?.nome||session?.user?.email||'OPERADOR'}
function avisoHora(iso){return fmtDate(datetimeLocal(iso).slice(0,10))+' '+fmtTime(iso)}
function renderAvisos(){
  const box=$('#avisosBar');if(!box)return;
  const canEdit=isOperator()&&isOpenShift(currentPlantao);
  const show=avisosDisponivel&&(avisos.length>0||canEdit);
  box.classList.toggle('hidden',!show);
  $('#opsTopGrid')?.classList.toggle('with-avisos',show);
  const pend=avisos.filter(avisoPrecisaCiente).length;
  box.classList.toggle('has-avisos',avisos.length>0);
  box.classList.toggle('needs-ack',pend>0);
  box.innerHTML='<div class="avisos-panel-head"><b class="avisos-title">📢 AVISOS DO RÁDIO'+(avisos.length?' <span class="avisos-count">'+avisos.length+'</span>':'')+'</b>'+
      (canEdit?'<button type="button" class="btn" data-avisos-open>+ NOVO</button>':'')+'</div>'+
    (pend?'<div class="avisos-panel-alert">⚠ '+pend+' aviso'+(pend>1?'s':'')+' sem ciente deste serviço</div>':'')+
    '<div class="avisos-panel-list">'+(avisos.length?avisos.map(a=>avisoItemHtml(a,canEdit,true)).join(''):'<p class="avisos-none">Nenhum aviso em aberto. Use <b>+ NOVO</b> para deixar um recado ao próximo serviço.</p>')+'</div>';
  box.querySelector('[data-avisos-open]')?.addEventListener('click',openAvisos);
  bindAvisoButtons(box);
  if($('#avisosModal')?.classList.contains('show'))renderAvisosList();
}
function avisoItemHtml(a,canEdit,compact=false){
  const pend=avisoPrecisaCiente(a);
  return '<div class="aviso-item'+(pend?' needs-ack':'')+(compact?' compact':'')+'">'+
    '<div class="aviso-icon" aria-hidden="true">'+(pend?'❗':'⚠')+'</div>'+
    '<div class="aviso-text">'+(pend?'<span class="aviso-tag">NOVO — DÊ CIENTE</span>':'')+'<span class="aviso-msg">'+(a.viatura_snapshot?'<b class="aviso-vtr">'+esc(a.viatura_snapshot)+'</b> ':'')+esc(String(a.texto||'').toLocaleUpperCase('pt-BR'))+'</span>'+
    '<small>'+esc(a.criado_por||'—')+' • '+esc(avisoHora(a.criado_em))+
    (a.ciente_em?' • ciente: '+esc(a.ciente_por||'—')+' '+esc(fmtTime(a.ciente_em)):'')+'</small></div>'+
    (canEdit?'<div class="aviso-actions">'+(pend?'<button type="button" class="btn aviso-ciente" data-aviso-ciente="'+esc(a.id)+'">CIENTE</button>':'')+
      '<button type="button" class="btn aviso-resolvido" data-aviso-resolver="'+esc(a.id)+'" title="Tirar do quadro">✓ RESOLVIDO</button></div>':'')+
  '</div>';
}
function bindAvisoButtons(root){
  root.querySelectorAll('[data-aviso-ciente]').forEach(b=>b.onclick=()=>avisoCiente(b.dataset.avisoCiente));
  root.querySelectorAll('[data-aviso-resolver]').forEach(b=>b.onclick=()=>avisoResolver(b.dataset.avisoResolver));
}
function renderAvisosList(){
  const canEdit=isOperator()&&isOpenShift(currentPlantao);
  $('#avisosList').innerHTML=avisos.length?avisos.map(a=>avisoItemHtml(a,canEdit)).join(''):'<p class="avisos-none">Nenhum aviso em aberto.</p>';
  $('#avisosNew').classList.toggle('hidden',!canEdit);
  bindAvisoButtons($('#avisosList'));
}
function openAvisos(){
  const sel=$('#avisoViatura');
  sel.innerHTML='<option value="">— sem viatura —</option>'+vehicles.filter(v=>v.ativo!==false)
    .map(v=>'<option value="'+esc(v.id)+'">'+esc(v.nome||v.codigo)+'</option>').join('');
  $('#avisoTexto').value='';
  renderAvisosList();
  openModal('avisosModal');
  setTimeout(()=>$('#avisoTexto')?.focus(),50);
}
async function appendBookLine(line){
  return offline.userAction('Lançar aviso no Livro',async()=>{
    const plantao=await ensurePlantaoForBook();
    if(bookMeta?.plantao_id!==plantao.id)await loadBookData();
    if(bookMeta?.plantao_id!==plantao.id)return;
    const atual=String(bookMeta.observacoes||'').trim();
    const {data,error}=await supabase.from('livro_plantao').update({
      observacoes:(atual?atual+'\n':'')+line,atualizado_por:profile?.nome||null,atualizado_em:new Date().toISOString()
    }).eq('plantao_id',plantao.id).select().single();
    if(error)throw error;
    bookMeta=data;
    const obs=$('#bookObs');
    if(obs&&unsavedBook)obs.value=(obs.value.trim()?obs.value.trim()+'\n':'')+line;
    renderBook();
  });
}
// Registra a alteração: entra no Livro com a hora e, se o quadro existir, vira aviso.
async function avisoCriar(texto,v=null){
  texto=String(texto||'').trim().toLocaleUpperCase('pt-BR'); // v59x: aviso sempre em caixa alta
  if(avisosDisponivel){
    const {error}=await remoteSupabase.from('avisos_servico').insert({
      texto,viatura_id:v?.id||null,viatura_snapshot:v?(v.nome||v.codigo):null,
      criado_por:avisoQuem(),plantao_id:currentPlantao.id
    });
    if(error)throw error;
  }
  await appendBookLine(fmtTime(new Date().toISOString())+' — '+(v?(v.nome||v.codigo)+': ':'')+texto);
  if(avisosDisponivel){await loadAvisos();announceChange();}
}
async function avisoSalvar(){
  if(!isOperator()||!isOpenShift(currentPlantao))return;
  const texto=$('#avisoTexto').value.trim();
  if(!texto)return alert('Escreva o que aconteceu.');
  const v=vehicleById($('#avisoViatura').value);
  const btn=$('#avisoSalvarBtn');btn.disabled=true;
  try{
    await avisoCriar(texto,v);
    $('#avisoTexto').value='';
    closeModal('avisosModal');
  }catch(error){alert('Não foi possível salvar o aviso: '+(error.message||error));}
  finally{btn.disabled=false}
}
async function registerBookObservation(){
  if(!canEditOpenShift())return;
  const input=$('#bookObsNew'),texto=input.value.trim();
  if(!texto)return alert('Escreva a observação antes de registrar.');
  const btn=$('#registerBookObsBtn');btn.disabled=true;btn.textContent='REGISTRANDO…';
  try{
    await avisoCriar(texto);
    input.value='';
    btn.textContent='✓ REGISTRADA';
    setTimeout(()=>{if(!btn.disabled)btn.textContent='REGISTRAR OBSERVAÇÃO'},2500);
  }catch(error){alert('Não foi possível registrar a observação: '+(error.message||error));btn.textContent='REGISTRAR OBSERVAÇÃO';}
  finally{btn.disabled=false}
}
async function avisoCiente(id){
  const {error}=await remoteSupabase.from('avisos_servico').update({
    ciente_plantao_id:currentPlantao.id,ciente_por:avisoQuem(),ciente_em:new Date().toISOString()
  }).eq('id',id);
  if(error)return alert('Não foi possível marcar ciente: '+error.message);
  await loadAvisos();announceChange();
}
async function avisoResolver(id){
  const a=avisos.find(x=>x.id===id);if(!a)return;
  const como=await uiPrompt('RESOLVIDO\n\n'+(a.viatura_snapshot?a.viatura_snapshot+' — ':'')+a.texto,{placeholder:'O que foi feito? (opcional)',ok:'RESOLVIDO'});
  if(como===null)return;
  const {error}=await remoteSupabase.from('avisos_servico').update({
    resolvido_em:new Date().toISOString(),resolvido_por:avisoQuem(),resolvido_plantao_id:currentPlantao.id,resolucao:como.trim().toLocaleUpperCase('pt-BR')||null
  }).eq('id',id);
  if(error)return alert('Não foi possível marcar resolvido: '+error.message);
  try{await appendBookLine(fmtTime(new Date().toISOString())+' — RESOLVIDO: '+(a.viatura_snapshot?a.viatura_snapshot+': ':'')+String(a.texto||'').toLocaleUpperCase('pt-BR')+(como.trim()?' — '+como.trim().toLocaleUpperCase('pt-BR'):''));}
  catch(error){alert('Aviso resolvido, mas não entrou no Livro: '+(error.message||error));}
  await loadAvisos();announceChange();
}
$('#avisoSalvarBtn').onclick=avisoSalvar;
$('#registerBookObsBtn')?.addEventListener('click',e=>{e.preventDefault();registerBookObservation();});

function renderAll(){
  const expanded=new Set([...document.querySelectorAll('details[data-fold-key][open]')].map(el=>el.dataset.foldKey));
  $('#teamUnassigned').hidden=!(teamLoaded&&norm(currentPlantao?.status)==='ABERTO'&&activeTeamRows().length===0);
  renderSummary();
  renderFleet();
  renderNotArrivedBar();
  renderAvisos();
  renderDoctorScale();
  renderRotation();
  renderRegional();
  renderDestinations();
  renderHistory();
  renderTeamPreview();
  renderRegionalQuickScale();
  renderScaleConfirmationStates();
  renderInternalPendingAlert();
  if(!$('#teamInternalPanel')?.classList.contains('hidden')) renderInternalEditors();
  if($('#book')?.classList.contains('active')) renderBook();
  document.querySelectorAll('details[data-fold-key]').forEach(el=>el.open=expanded.has(el.dataset.foldKey));
}
function confirmationLabel(ts,by){
  if(!ts)return {text:'AGUARDANDO ESCALA',cls:'pending'};
  const who=by?' • '+by:'';
  return {text:'SALVA '+fmtTime(ts)+who,cls:'confirmed'};
}
function renderScaleConfirmationStates(){
  const op=unsavedOperationalScale
    ? {text:'SALVANDO…',cls:'pending'}
    : confirmationLabel(currentPlantao?.escala_operacional_confirmada_em,currentPlantao?.escala_operacional_confirmada_por);
  const inn=unsavedInternalScale
    ? {text:'SALVANDO…',cls:'pending'}
    : confirmationLabel(currentPlantao?.escala_interna_confirmada_em,currentPlantao?.escala_interna_confirmada_por);
  if($('#expressConfirmState')){
    $('#expressConfirmState').textContent=op.text;
    $('#expressConfirmState').className='scale-confirm-state '+op.cls;
  }
  if($('#internalConfirmState')){
    $('#internalConfirmState').textContent=inn.text;
    $('#internalConfirmState').className='scale-confirm-state '+inn.cls;
  }
}

const operatorNotes=createOperatorNotes({
  delay:2000,
  input:$('#operatorNotes'),status:$('#operatorNotesStatus'),button:$('#saveOperatorNotes'),
  storage:localStorage,getUserId:()=>session?.user?.id,
  save:async({id,value,base})=>{
    if(!isOperator()||currentPlantao?.id!==id||!isOpenShift(currentPlantao))throw new Error('O plantão mudou. Confira antes de salvar');
    const result=await offline.userAction('Salvar anotações do rádio',async()=>{
      let query=supabase.from('plantoes').update({observacao:value||null}).eq('id',id).eq('status','ABERTO');
      query=base==null?query.is('observacao',null):query.eq('observacao',base);
      const changed=await query.select('id').maybeSingle();
      if(changed.error)throw changed.error;
      if(!changed.data)throw new Error('A anotação foi alterada em outro computador. Confira antes de salvar');
    });
    if(result?.error)throw new Error(result.error.message);
    if(currentPlantao?.id===id)currentPlantao={...currentPlantao,observacao:value||null};
  }
});
let editingVehicleName=null;
function openVehicleNameEditor(id){
  if(!canEditOpenShift())return;
  const vehicle=vehicleById(id);if(!vehicle)return;
  editingVehicleName={id,original:vehicle.nome_original||vehicle.nome||vehicle.codigo,
    previous:vehicle.nome_substituta??null,shiftId:currentPlantao.id};
  $('#vehicleOriginalName').value=editingVehicleName.original;
  $('#vehicleSubstituteName').value=vehicle.nome_substituta||'';
  updateVehicleNamePreview();openModal('vehicleSubstitutionModal');$('#vehicleSubstituteName').focus();
}
function updateVehicleNamePreview(){
  const original=editingVehicleName?.original||'';
  $('#vehicleSubstitutePreview').textContent=original+($('#vehicleSubstituteName').value.trim()?' / '+$('#vehicleSubstituteName').value.trim():'');
}
async function saveVehicleName(){
  const draft=editingVehicleName;if(!draft||!canEditOpenShift())return;
  const button=$('#saveVehicleSubstitute');button.disabled=true;
  try{
    const value=replacementName($('#vehicleSubstituteName').value,draft.original)||null;
    const result=await offline.userAction('Informar viatura substituta',async()=>{
      if(currentPlantao?.id!==draft.shiftId)throw new Error('O plantão mudou. Reabra a edição.');
      let query=supabase.from('viaturas').update({nome_substituta:value}).eq('id',draft.id).eq('ativo',true);
      query=draft.previous==null?query.is('nome_substituta',null):query.eq('nome_substituta',draft.previous);
      const changed=await query.select('id').maybeSingle();
      if(changed.error)throw changed.error;
      if(!changed.data)throw new Error('A substituta mudou em outro computador. Reabra a edição.');
    });
    if(result?.error)throw new Error(result.error.message);
    closeModal('vehicleSubstitutionModal');editingVehicleName=null;
    await loadAll(selectedDate(),currentPlantao?.turno,true);
  }catch(error){uiAlert('Não foi possível salvar a substituta: '+(error.message||error));}
  finally{button.disabled=false;}
}
document.addEventListener('click',event=>{
  const button=event.target.closest('[data-edit-vehicle-name]');
  if(button)openVehicleNameEditor(button.dataset.editVehicleName);
});
$('#vehicleSubstituteName').addEventListener('input',updateVehicleNamePreview);
$('#saveVehicleSubstitute').onclick=saveVehicleName;
function renderSummary(){
  operatorNotes.setShift(currentPlantao,isOperator()&&isOpenShift(currentPlantao));
  $('#closingReportBtn').disabled=!isOperator()||!currentPlantao||samuPdfExportInProgress;
  $('#exportBtn').disabled=!isOperator()||!currentPlantao||samuPdfExportInProgress;
  renderFleetOverview($('#summary'),vehicles,{isAnapolisVehicle,vehicleType,statusInfo,crewCompleteness,onJump:id=>{
    const v=vehicleById(id),root=isAnapolisVehicle(v)?$('#vehicles'):$('#regionalGrid');const card=root?.querySelector('[data-v="'+id+'"]');if(!card)return;
    card.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'center'});card.setAttribute('tabindex','-1');card.focus({preventScroll:true});card.classList.add('navigation-target');setTimeout(()=>card.classList.remove('navigation-target'),2500);
  }});
  $('#plantaoInfo').textContent=currentPlantao
    ? 'Plantão '+(currentPlantao.legacy_id||'')+' • '+fmtDate(currentPlantao.data_plantao)+' • '+currentPlantao.status
    : 'Nenhum plantão encontrado';
  $('#realShiftStart').textContent=currentPlantao?.iniciado_em ? fmtTime(currentPlantao.iniciado_em) : '—';
  if($('#endShiftBtn')){
    const open=norm(currentPlantao?.status)==='ABERTO';
    $('#endShiftBtn').disabled=!isOperator();
    $('#endShiftBtn').textContent=open?'ENCERRAR PLANTÃO / ENVIAR LIVRO':canReopenCurrentShift()?'REABRIR PLANTÃO':'INICIAR PRÓXIMA ESCALA';
    $('#endShiftBtn').classList.toggle('danger',open);
    $('#endShiftBtn').classList.toggle('primary',!open);
  }
}

/* v60k: saída programada visível no card da viatura e no resumo da equipe. */
// v68: passou do horário pedido = a pessoa saiu; em atendimento, sai quando voltar.
function exitDoneText(m){return memberIsBusy(m)?'SAI AO VOLTAR':'SAIU '+earlyExitTimeLabel(m);}
function exitBadgeHtml(m){
  if(!m?.saida_prevista_em||norm(m.status||'ATIVO')!=='ATIVO')return '';
  const ms=new Date(m.saida_prevista_em).getTime();
  if(!Number.isFinite(ms))return '';
  const left=Math.ceil((ms-Date.now())/60000);
  const cls=left<=0?'due':left<=30?'soon':'';
  const txt=left<=0?'⏱ '+exitDoneText(m):'⏱ SAI '+earlyExitTimeLabel(m)+(left<=30?' • '+left+' min':'');
  return '<small class="crew-exit-badge '+cls+'" title="Saída programada">'+esc(txt)+'</small>';
}
function memberSlotHtml(m){
  if(!m) return '<div class="crew-slot is-vacant"><div class="crew-role">VAGA</div><div class="crew-name is-empty">—</div></div>';
  return '<div class="crew-slot has-professional"><div class="crew-role">'+esc(roleLabel(teamRoleKey(m)))+'</div><div class="crew-name has-person">'+esc(displayName(m.profissionais)||m.nome_snapshot||'—')+'</div>'+permutaBadgeHtml(m)+exitBadgeHtml(m)+'</div>';
}
function namedMemberSlotHtml(m,label){
  return '<div class="crew-slot '+(m?'has-professional':'is-vacant')+'"><div class="crew-role">'+esc(label)+'</div><div class="crew-name '+(m?'has-person':'is-empty')+'">'+esc(m?(displayName(m.profissionais)||m.nome_snapshot||'—'):'—')+'</div>'+exitBadgeHtml(m)+'</div>';
}
const ROLE_SHORT={driver:'CONDUTOR',tech:'TÉCNICO',nurse:'ENFERMEIRO',doctor:'MÉDICO',moto:'MOTOLÂNCIA'};
// Função obrigatória sem ninguém: nem fixo, nem livre no revezamento.
function missingDispatchRoles(v){
  const crew=automaticDispatchCrew(v);
  return requiredDispatchRoles(v).filter(role=>!crewHasRole(crew,role));
}
function missingSlotHtml(role,label=roleLabel(role)){
  return '<div class="crew-slot is-missing"><div class="crew-role">'+esc(label)+'</div><div class="crew-name">SEM '+esc(ROLE_SHORT[role]||label)+'</div></div>';
}
function rotationPreviewSlotHtml(m,role){
  if(!m)return memberSlotHtml(null);
  return '<div class="crew-slot rotation-preview has-professional"><div class="crew-role">'+esc(roleLabel(role))+' • DA FILA</div><div class="crew-name has-person">'+esc(displayName(m.profissionais)||m.nome_snapshot||'—')+'</div>'+exitBadgeHtml(m)+'</div>';
}
function crewRowsForCard(v){
  const o=activeOccurrence(v);
  if(o){
    const occRows=occurrenceMembers(o.id);
    if(occRows.length)return occRows;
  }
  return vehicleMembers(v);
}
function sharedRotationCrewHtml(v,mem,o){
  // Ao deixar CONDUTOR e TÉCNICO/ENFERMEIRO em revezamento, os nomes
  // sugeridos não são fixos da viatura. Exibe resumo compacto na BASE.
  const type=vehicleType(v);
  if(o||statusInfo(v).key!=='base'||!isAnapolisVehicle(v)||
     !['USA','USB'].includes(type))return null;
  const required=requiredDispatchRoles(v);
  if(required.length!==2)return null;
  const hasFixed=required.some(role=>mem.some(m=>
    teamRoleKey(m)===role||(role==='tech'&&teamRoleKey(m)==='nurse')
  ));
  if(hasFixed)return null;
  const pool=activeTeamRows().filter(m=>isRotationMember(m)&&!m.viatura_id);
  const hasRotation=required.every(role=>pool.some(m=>{
    if(role==='driver')return teamRoleKey(m)==='driver'&&driverRotationAllowsMember(m,type);
    if(role==='tech')return norm(m.grupo_revezamento).includes('USB_TECNICO')&&
      ['tech','nurse'].includes(teamRoleKey(m));
    if(role==='nurse')return norm(m.grupo_revezamento).includes('USA_ENFERMEIRO')&&
      teamRoleKey(m)==='nurse';
    return false;
  }));
  if(!hasRotation)return null;
  const comp=crewCompleteness(v,mem),missing=missingDispatchRoles(v);
  const roles=type==='USA'?'CONDUTOR + ENFERMEIRO':'CONDUTOR + TÉCNICO / ENFERMEIRO';
  const doctors=mem.filter(m=>teamRoleKey(m)==='doctor');
  return '<div class="crew-shared-rotation '+comp.state+'">'+
    '<div><strong>EQUIPE EM REVEZAMENTO</strong><span>'+roles+'</span></div>'+
    (missing.length?'<em class="is-missing">SEM '+missing.map(r=>ROLE_SHORT[r]).join(' E ')+' LIVRE</em>':'')+'</div>'+
    (doctors.length?'<div class="crew-shared-doctor">MÉDICO FIXO: '+
      doctors.map(m=>esc(displayName(m.profissionais)||m.nome_snapshot||'—')).join(' • ')+
      '</div>':'');
}
function motoPanelSlotHtml(v,n,m){
  if(m)return namedMemberSlotHtml(m,'MOTOLÂNCIA '+n);
  const late=motoSlotRow(v,n,'PREVISTO');
  return late?previstoSlotHtml(late,'moto','MOTOLÂNCIA '+n):missingSlotHtml('moto','MOTOLÂNCIA '+n);
}
function crewGridHtml(v){
  const o=activeOccurrence(v);
  const mem=crewRowsForCard(v);
  const summary=sharedRotationCrewHtml(v,mem,o);
  if(summary!==null)return summary;
  const exp=expectedRoles(v);
  const used=new Set(mem.map(m=>m.profissional_id));
  let slots=[];
  const slottedMembers=new Set();
  if(vehicleType(v).includes('MOTO')){
    const m1=mem.find(m=>norm(m.funcao)==='MOTOLANCIA 1')||null;
    const m2=mem.find(m=>norm(m.funcao)==='MOTOLANCIA 2')||null;
    slots=[
      motoPanelSlotHtml(v,1,m1),
      motoPanelSlotHtml(v,2,m2)
    ];
  }else if(exp.length){
    slots=exp.map(role=>{
      const m=mem.find(x=>teamRoleKey(x)===role || (role==='tech'&&teamRoleKey(x)==='nurse'));
      if(m){slottedMembers.add(m);return memberSlotHtml(m);}
      // Fora da base, o espaço vazio do médico não aparece (card menor, 06/12).
      if(role==='doctor'&&statusInfo(v).key!=='base')return '';

      // Na base de Anápolis, quando não existe fixo nessa função,
      // já mostramos quem seria puxado automaticamente do revezamento.
      const expected=previstoFor(v,role);
      // Ativada sem o condutor fixo: mostra quem vai da fila; o que não chegou fica na faixa do card.
      if(expected&&!(role==='driver'&&activatedWithoutDriver(v)))return previstoSlotHtml(expected,role);
      if(!o&&statusInfo(v).key==='base'&&isAnapolisVehicle(v)&&!vehicleType(v).includes('MOTO')&&['driver','tech','nurse','doctor'].includes(role)){
        const next=dispatchCandidateForVehicleRole(v,role,used);
        if(next){used.add(next.profissional_id);return rotationPreviewSlotHtml(next,role)}
      }
      if(!o&&isAnapolisVehicle(v)&&requiredDispatchRoles(v).includes(role))return missingSlotHtml(role);
      return namedMemberSlotHtml(null,roleLabel(role));
    });
    slots=slots.filter(Boolean);
    const extra=mem.filter(m=>!slottedMembers.has(m));
    slots.push(...extra.map(memberSlotHtml));
  }else slots=mem.map(memberSlotHtml);
  if(!slots.length) slots=[memberSlotHtml(null)];
  const cls=slots.length===1?'one':slots.length===2?'two':'';
  const comp=crewCompleteness(v,mem);
  // Em Anápolis a situação já está na etiqueta do topo do card.
  return '<div class="crew-grid '+cls+'">'+slots.join('')+'</div>'+
    (o||isAnapolisVehicle(v)?'':'<div class="crew-setup '+comp.state+'"><b>'+comp.label+'</b></div>');
}
/* Desfecho da ocorrência reutiliza o destino persistido no banco. */
const VICTIM_DESTINATION_OPTIONS=['UPA','UPA PED','HOSPITAL MUNICIPAL','SANTA CASA','ALFREDO ABRAAO','HEANA','HEG','TRANSPORTADO POR TERCEIROS','RECUSA','NÃO ENCONTRADO','QTA'];
function victimDestinationDisplay(value){
  const dest=String(value||'').trim();
  if(!dest)return 'NÃO INFORMADO';
  if(norm(dest)==='UPA PED')return 'UPA PEDIÁTRICA';
  if(norm(dest)==='ALFREDO ABRAAO')return 'ALFREDO ABRAÃO';
  if(norm(dest)==='RECUSA')return 'RECUSA DE TRANSPORTE';
  return dest;
}
function victimDestinationControlsHtml(o,v){
  if(!o||!v||!canManageVictimDestination({
    occurrenceStatus:norm(o.status),vehicleStatus:statusInfo(v).key,
    qthRecorded:!!o.chegada_qth_em,qthNotInformed:o.qth_nao_informado===true
  }))return '';
  const recorded=!!String(o.destino||'').trim();
  return '<div class="victim-destination-card '+(recorded?'recorded':'pending')+'">'+
    '<div class="victim-destination-result"><span>DESTINO</span><strong>'+esc(victimDestinationDisplay(o.destino))+'</strong></div>'+
    (isOperator()?'<button type="button" class="victim-destination-btn" data-act="victim-destination" data-o="'+esc(o.id)+'">'+
      (recorded?'✎ EDITAR':'INFORMAR DESTINO')+'</button>':'')+
  '</div>';
}
// Destino em botões (06/12): um clique já grava; OUTROS abre o campo para digitar.
function renderVictimDestinationButtons(){
  const box=$('#victimDestinationButtons');if(!box)return;
  const current=$('#victimDestinationChoice').value;
  box.innerHTML=[...$('#victimDestinationChoice').options].filter(op=>op.value).map(op=>
    '<button type="button" class="victim-destination-option'+(op.value==='QTA'?' qta':op.value==='OUTROS'?' other':'')+
    (op.value===current?' active':'')+'" data-victim-dest="'+esc(op.value)+'">'+esc(op.textContent)+'</button>').join('');
  box.querySelectorAll('[data-victim-dest]').forEach(b=>b.onclick=()=>{
    $('#victimDestinationChoice').value=b.dataset.victimDest;
    refreshVictimDestinationChoice();
    if(b.dataset.victimDest==='OUTROS'){$('#victimDestinationOther').focus();return}
    saveVictimDestination();
  });
}
function refreshVictimDestinationChoice(){
  const choice=$('#victimDestinationChoice')?.value;
  $$('#victimDestinationButtons [data-victim-dest]').forEach(b=>b.classList.toggle('active',b.dataset.victimDest===choice));
  $('#saveVictimDestinationBtn')?.classList.toggle('hidden',choice!=='OUTROS');
  $('#victimDestinationOtherWrap')?.classList.toggle('hidden',choice!=='OUTROS');
  $('#victimDestinationQtaHint')?.classList.toggle('hidden',choice!=='QTA');
  if($('#saveVictimDestinationBtn'))$('#saveVictimDestinationBtn').textContent=choice==='QTA'?'CONFIRMAR QTA':'SALVAR DESTINO';
}
function openVictimDestination(occId){
  if(!isOperator())return;
  const o=occurrences.find(x=>x.id===occId);
  if(!o)return alert('Ocorrência não encontrada.');
  const v=vehicleById(o.viatura_id);
  if(!v||!canManageVictimDestination({
    occurrenceStatus:norm(o.status),vehicleStatus:statusInfo(v).key,
    qthRecorded:!!o.chegada_qth_em,qthNotInformed:o.qth_nao_informado===true
  })){
    return alert('O destino pode ser informado com QTH registrado, QTH não informado ou durante o retorno da viatura. Confira a situação da ocorrência.');
  }
  selectedVictimOccurrenceId=o.id;
  $('#victimDestinationTitle').textContent='Destino da vítima • '+(v.nome||v.codigo)+' • OC. '+(o.numero||'—');
  $('#victimDestinationCurrent').textContent='Destino atual: '+victimDestinationDisplay(o.destino);
  const saved=String(o.destino||'').trim();
  const preset=VICTIM_DESTINATION_OPTIONS.includes(saved)?saved:(saved?'OUTROS':'');
  $('#victimDestinationChoice').value=preset;
  $('#victimDestinationOther').value=preset==='OUTROS'?saved:'';
  renderVictimDestinationButtons();
  refreshVictimDestinationChoice();
  openModal('victimDestinationModal');
}
async function saveVictimDestination(...args){
  const result=await withUndo('destination',selectedVictimOccurrenceId,()=>offline.userAction('Registrar destino da vítima',()=>saveVictimDestinationLocal(...args)));
  await settleNoDriver().catch(error=>alert(error.message||error)); // destino QTA também libera a equipe
  return result;
}
async function saveVictimDestinationLocal(){
  if(!isOperator()||!selectedVictimOccurrenceId)return;
  const oid=selectedVictimOccurrenceId;
  const selected=$('#victimDestinationChoice').value;
  const custom=$('#victimDestinationOther').value.trim();
  if(!selected)return alert('Escolha onde a vítima ficou.');
  if(selected==='OUTROS'&&!custom)return alert('Digite o local onde a vítima ficou em OUTROS.');
  const dest=selected==='OUTROS'?custom:selected;
  if(dest.length>180)return alert('O destino informado é muito longo.');
  const button=$('#saveVictimDestinationBtn');
  button.disabled=true;
  try{
    const {data:record,error:readError}=await supabase.from('ocorrencias')
      .select('id,status,chegada_qth_em,qth_nao_informado,viatura_id').eq('id',oid).maybeSingle();
    if(readError)throw readError;
    if(!record)throw new Error('Ocorrência não encontrada. Atualize o painel.');
    const v=vehicleById(record.viatura_id);
    if(!v||!canManageVictimDestination({
      occurrenceStatus:norm(record.status),vehicleStatus:statusInfo(v).key,
      qthRecorded:!!record.chegada_qth_em,qthNotInformed:record.qth_nao_informado===true
    })){
      throw new Error('A ocorrência mudou de situação. O destino só pode ser registrado com QTH informado, QTH não informado ou durante o retorno. Atualize o painel.');
    }
    if(dest==='QTA'){
      const saved=await setOccurrenceQtaLocal(oid,record.viatura_id);
      if(!saved)return;
    }else{
      const {data:updated,error}=await supabase.from('ocorrencias')
        .update({destino:dest}).eq('id',oid)
        .in('status',['EM OCORRENCIA','RETORNANDO']).select('id').maybeSingle();
      if(error)throw error;
      if(!updated)throw new Error('A ocorrência foi encerrada ou mudou de situação. Atualize o painel antes de editar o destino.');
      await loadAll(selectedDate());
    }
    selectedVictimOccurrenceId=null;
    closeModal('victimDestinationModal');
  }catch(error){
    alert('Não foi possível salvar o destino da vítima: '+(error.message||error));
  }finally{button.disabled=false}
}

function qthDisplayTime(o){
  if(o?.chegada_qth_em)return fmtTime(o.chegada_qth_em);
  return o?.qth_nao_informado?'NÃO INFORMADO':'—';
}
function qthElapsedMinutes(o){
  return !o||o.qth_nao_informado?null:
    minutesBetween(o.saida_em||o.acionada_em,o.chegada_qth_em);
}
// ---- Acionamento pelo Telegram (06/12) ----
// A tabela é nova e fica fora do modo offline: lê direto do servidor e,
// se falhar, o painel continua igual (sem a linha do Telegram).
async function loadOccurrenceConfirmations(ids){
  if(!ids?.length){occurrenceConfirmations=[];return;}
  try{
    const r=await remoteSupabase.from('confirmacoes')
      .select('id,ocorrencia_id,profissional_id,nome_snapshot,status,enviado_em,confirmado_em,teste')
      .in('ocorrencia_id',ids).in('canal',['telegram','radio']);
    if(!r.error)occurrenceConfirmations=r.data||[];
  }catch(e){console.warn('confirmações do Telegram',e)}
}
const telegramSending=new Set();
function telegramConfirmationsHtml(o){
  // v68: uma linha por profissional. Pisca até a pessoa confirmar no Telegram.
  if(norm(o.status)!=='EM OCORRENCIA')return '';
  const rows=occurrenceConfirmations.filter(c=>c.ocorrencia_id===o.id&&norm(c.status)!=='RETIRADO');
  const crew=occurrenceMembers(o.id);
  if(!crew.length)return '';
  const op=isOperator(),sending=telegramSending.has(o.id);
  const people=crew.map(m=>{
    const c=rows.find(x=>x.profissional_id===m.profissional_id),st=norm(c?.status||'');
    const name=displayName(m.profissionais)||m.nome_snapshot||c?.nome_snapshot||'—';
    const state=c?.confirmado_em?'ok':['ENVIADO','ENVIANDO'].includes(st)?'wait':sending?'sending':'radio';
    return {m,c,st,name,state};
  });
  const test=rows.some(c=>c.teste)?'<span class="tg-test">TESTE</span>':'';
  const line=x=>{
    if(x.state==='ok')return '<div class="aware-row ok"><b>'+esc(x.name)+'</b><span>✓ CIENTE '+fmtTime(x.c.confirmado_em)+'</span></div>';
    if(x.state==='sending')return '<div class="aware-row wait"><b>'+esc(x.name)+'</b><span>ENVIANDO…</span></div>';
    const since=x.state==='wait'?Date.parse(x.c.enviado_em||'')||Date.now():0;
    const text=x.state==='wait'?'<span data-aware-since="'+since+'">'+awareWaitText(since)+'</span>'
      :'<span>'+(x.st==='ERRO'?'NÃO RECEBEU':x.st==='SEM TELEGRAM'||x.st==='SEM ADMIN'?'SEM TELEGRAM':'NÃO ENVIADO')+'</span>';
    return '<div class="aware-row '+x.state+(x.state==='wait'&&Date.now()-since>180000?' late':'')+'"><b>'+esc(x.name)+'</b>'+text+'</div>';
  };
  const retry=people.some(x=>x.st==='ERRO'||(x.state==='wait'&&Date.now()-Date.parse(x.c.enviado_em||0)>120000));
  const resend=op&&!sending?(!rows.length?'<button type="button" class="tg-resend-btn" data-tg-send="'+esc(o.id)+'">ENVIAR AGORA</button>'
    :retry?'<button type="button" class="tg-resend-btn" data-tg-send="'+esc(o.id)+'" data-tg-reenviar="1">REENVIAR</button>':''):'';
  return '<div class="occ-aware" aria-label="Ciência da equipe"><div class="aware-head"><b>CIÊNCIA DA EQUIPE</b>'+test+resend+'</div>'+people.map(line).join('')+'</div>';
}
function awareWaitText(since){
  const min=Math.max(0,Math.floor((Date.now()-since)/60000));
  return 'ENVIADO • NÃO CONFIRMOU'+(min?' • '+min+' min':'');
}
async function notifyCrewTelegram(occurrenceId,extra={}){
  // v59: a ocorrência pode ainda estar sendo gravada quando o envio começa
  // (o robô responde "não encontrada"). Tenta de novo algumas vezes.
  telegramSending.add(occurrenceId);renderAll();
  const waits=[0,1500,3000,5000,8000];
  try{
    for(let i=0;i<waits.length;i++){
      if(waits[i])await new Promise(r=>setTimeout(r,waits[i]));
      try{
        const {data,error}=await remoteSupabase.functions.invoke('acionar-equipe',{body:{ocorrencia_id:occurrenceId,...extra}});
        if(error)throw error;
        if(data?.ok===false&&/não encontrada/i.test(data?.motivo||''))throw new Error(data.motivo);
        // v64: o rádio vê na hora quem ficou sem receber.
        const faltou=[...(data?.sem_telegram||[]),...(data?.erros||[])];
        if(data?.ok===false)setSync('Acionamento pelo Telegram: '+(data.motivo||'não enviado'),'warn');
        else if(faltou.length)setSync('Telegram: não receberam — '+faltou.join(', ')+'. Avise pelo rádio.','warn');
        break;
      }catch(e){
        if(i===waits.length-1)console.warn('Acionamento pelo Telegram',e);
      }
    }
  }finally{
    telegramSending.delete(occurrenceId);
    await loadOccurrenceConfirmations([...new Set([...occurrences,...externalActiveOccurrences].map(o=>o.id))]).catch(()=>{});
    renderAll();
  }
}
// v59p: QTA avisa pelo Telegram quem recebeu o acionamento (e tira o botão CIENTE).
async function notifyQtaTelegram(occurrenceId){
  try{
    const {data,error}=await remoteSupabase.functions.invoke('acionar-equipe',{body:{ocorrencia_id:occurrenceId,aviso:'QTA'}});
    if(error||data?.ok===false){console.warn('Aviso de QTA pelo Telegram',error||data);setSync('Aviso de QTA pelo Telegram não saiu. Avise a equipe pelo rádio.','warn');}
    else if(data?.erros?.length)setSync('QTA: não avisados pelo Telegram — '+data.erros.join(', ')+'. Avise pelo rádio.','warn');
  }catch(e){console.warn('Aviso de QTA pelo Telegram',e);}
}
document.addEventListener('click',e=>{
  const b=e.target.closest('[data-tg-send]');
  if(!b)return;
  e.preventDefault();e.stopPropagation();
  if(telegramSending.has(b.dataset.tgSend))return;
  notifyCrewTelegram(b.dataset.tgSend,b.dataset.tgReenviar?{reenviar:true}:{});
},true);
// Enquanto alguém não deu CIENTE, confere a cada 15 s (consulta leve).
setInterval(async()=>{
  if(!session||document.visibilityState!=='visible')return;
  document.querySelectorAll('[data-aware-since]').forEach(el=>{
    const since=Number(el.dataset.awareSince);el.textContent=awareWaitText(since);
    el.closest('.aware-row')?.classList.toggle('late',Date.now()-since>180000);
  });
  const pending=occurrenceConfirmations.some(c=>!c.confirmado_em&&['ENVIADO','ENVIANDO'].includes(norm(c.status))&&Date.now()-Date.parse(c.enviado_em||0)<3600000);
  if(!pending)return;
  const before=JSON.stringify(occurrenceConfirmations.map(c=>[c.id,c.confirmado_em,c.status]));
  await loadOccurrenceConfirmations([...new Set(occurrenceConfirmations.map(c=>c.ocorrencia_id))]);
  if(JSON.stringify(occurrenceConfirmations.map(c=>[c.id,c.confirmado_em,c.status]))!==before)renderAll();
},15000);

function occurrenceInfoHtml(v,o){
 if(!o)return '';
 const st=statusInfo(v).key,qth=!!o.chegada_qth_em,missing=o.qth_nao_informado===true;
 const step=(label,value,note='')=>'<div class="occ-step'+(value?' done':'')+'"><span>'+label+'</span><b>'+(value||'—')+'</b>'+(note?'<small>'+note+'</small>':'')+'</div>';
 const elapsed=qth?qthElapsedMinutes(o):null;
 const address=[o.bairro,o.endereco].filter(Boolean).join(' · ');
 return '<div class="occ-body">'+
  '<div class="occ-identity-line"><span class="occ-number">Nº '+esc(o.numero||'—')+'</span><strong class="occ-nature">'+esc(o.natureza||'Natureza não informada')+'</strong></div>'+
  (address?'<div class="occ-address">'+esc(address)+'</div>':'')+
  '<div class="occ-steps">'+step('SAÍDA',fmtTime(o.saida_em||o.acionada_em))+
    step('NO QTH',qth?fmtTime(o.chegada_qth_em):missing?'NÃO INF.':'',elapsed===null?'':fmtMinutes(elapsed))+
    step('RETORNO',o.inicio_retorno_em?fmtTime(o.inicio_retorno_em):'')+'</div>'+
  telegramConfirmationsHtml(o)+
  victimDestinationControlsHtml(o,v)+
  // Antes do QTH o principal é CHEGADA AO QTH; depois (ou QTH não informado) é RETORNAR.
  (st==='occurrence'&&!qth&&!missing?'<button type="button" class="qth-btn occ-main-btn" data-act="qth" data-o="'+esc(o.id)+'">CHEGADA AO QTH</button>':'')+
  (st==='occurrence'&&(qth||missing)?'<button type="button" class="return-btn occ-main-btn" data-act="return" data-o="'+esc(o.id)+'" data-v="'+esc(v.id)+'">RETORNAR À BASE</button>':'')+
  (st==='returning'?'<button type="button" class="arrive-btn occ-main-btn" data-act="arrive" data-o="'+esc(o.id)+'" data-v="'+esc(v.id)+'">CHEGADA À BASE</button>':'')+
 '</div>';
}
// v63: ações raras do cartão da viatura num só lugar (⋯ Mais).
function cardMoreMenuHtml(v,o){
  if(!isOperator())return '';
  const st=statusInfo(v).key,items=[];
  const ownShift=!o||o.plantao_id===currentPlantao?.id||(!!currentPlantao&&handoffIncomingIds(currentPlantao).includes(o.id));
  if(o&&ownShift){
    const qth=!!o.chegada_qth_em,missing=o.qth_nao_informado===true;
    if(st==='occurrence'&&!qth&&!missing){
      items.push('<button type="button" class="qth-not-informed-btn" data-act="qth-not-informed" data-o="'+esc(o.id)+'">QTH não informado</button>');
      items.push('<button type="button" class="qta-btn" data-act="qta" data-o="'+esc(o.id)+'" data-v="'+esc(v.id)+'">QTA / cancelar</button>');
      items.push('<button type="button" data-act="return" data-o="'+esc(o.id)+'" data-v="'+esc(v.id)+'">Retornar à base</button>');
    }
    if(missing&&st==='occurrence')items.push('<button type="button" data-act="qth" data-o="'+esc(o.id)+'">Registrar chegada ao QTH</button>');
    const last=lastOccurrenceStep(o);
    if(last)items.unshift('<button type="button" class="undo-step" data-undo-step="'+last+'" data-o="'+esc(o.id)+'">↶ DESFAZER: '+esc(OCC_STEP_LABEL[last])+'</button>');
    items.push('<button type="button" data-summary-occ-edit="'+esc(o.id)+'">Editar ocorrência</button>');
  }
  const arrival=!o&&st==='base'?lastArrivalOf(v):null;
  if(arrival)items.unshift('<button type="button" class="undo-step" data-undo-step="arrived" data-o="'+esc(arrival.oid)+'">↶ DESFAZER: '+esc(OCC_STEP_LABEL.arrived)+'</button>');
  if(ownShift)items.push('<button type="button" data-summary-team-edit="'+esc(v.id)+'">Equipe</button>');
  if(!o&&st==='base'&&activatedWithoutDriver(v)&&missingFixedDriver(v))items.push('<button type="button" data-deactivate-no-driver="'+esc(v.id)+'">Voltar para baixada</button>');
  const strip=!o?statusStripHtml(v):'';
  if(!items.length&&!strip)return '';
  return '<details class="card-more" data-fold-key="more-'+esc(v.id)+'"><summary aria-label="Mais opções de '+esc(v.nome||v.codigo)+'" title="Mais opções">⋮</summary><div class="card-more-menu">'+items.join('')+
    (strip?'<div class="card-more-label">Situação</div>'+strip:'')+'</div></details>';
}

function statusStripHtml(v){
  if(!isOperator()) return '';
  const o=activeOccurrence(v);
  const current=statusInfo(v).key;
  if(o && current==='occurrence') return '';
  const btn=(key,label)=>'<button class="'+(current===key?'active':'')+'" data-status="'+key+'" data-v="'+v.id+'" title="Alterar situação para '+label+'">'+label+'</button>';
  return '<div class="status-strip">'+
    btn('base','BASE')+
    btn('asepsis','ASSEPSIA')+
    btn('mechanical','PANE')+
    btn('noCrew','S/EQUIPE')+
    btn('noStretcher','S/MACA')+
  '</div>';
}
function vehicleCardHtml(v){
  const st=statusInfo(v),o=activeOccurrence(v),an=isAnapolisVehicle(v),moto=vehicleType(v).includes('MOTO');
  const readiness=crewCompleteness(v),open=isOpenShift(currentPlantao);
  let badgeLabel=st.label,badgeCls='';
  if(st.key==='base'){
    const missing=an&&!moto?missingDispatchRoles(v):[];
    if(readiness.state==='complete')badgeLabel='QRV · APTA';
    else{
      badgeCls=' is-missing';
      badgeLabel=moto?'SEM MOTOLÂNCIA':missing.length&&missing.length<requiredDispatchRoles(v).length?'NA BASE · SEM '+missing.map(r=>ROLE_SHORT[r]).join(' E '):
        readiness.state==='empty'||missing.length?'NA BASE · SEM EQUIPE':'NA BASE · PARCIAL';
    }
  }
  const late=missingFixedDriver(v);
  let primary='';
  if(st.key==='base'&&open)primary='<button class="dispatch-btn" data-act="dispatch" data-v="'+v.id+'">ACIONAR VIATURA</button>';
  if(st.key==='noDriver'&&open&&isOperator())primary='<button type="button" class="activate-btn" data-activate-no-driver="'+esc(v.id)+'">ATIVAR MESMO ASSIM</button>';
  // USA com cor própria para não confundir com USB (06/12).
  const kind=vehicleType(v).includes('USA')?' kind-usa':'';
  return '<article class="vehicle-card '+st.cls+' readiness-'+readiness.state+kind+(an?'':' is-regional')+'" data-team-card data-v="'+v.id+'">'+
    (st.key==='occurrence'
      ? '<div class="vehicle-giroflex" aria-hidden="true">'+'<span class="giroflex-led red"></span>'.repeat(6)+'</div>'
      : '')+
    '<div class="vehicle-top"><div class="vehicle-name">'+esc(v.nome||v.codigo)+(isOperator()&&open?' <button type="button" class="vehicle-name-edit" data-edit-vehicle-name="'+esc(v.id)+'" aria-label="Editar viatura substituta de '+esc(v.nome_original||v.nome||v.codigo)+'" title="Informar viatura substituta">✎</button>':'')+'</div><span class="status-badge'+badgeCls+'">'+esc(badgeLabel)+'</span></div>'+cardMoreMenuHtml(v,o)+
    (isDaVezVehicle(v)?'<div class="da-vez-badge">★ DA VEZ — TRANSFERÊNCIA</div>':'')+
    (late&&activatedWithoutDriver(v)?'<div class="no-driver-strip"><span><b>SEM CONDUTOR FIXO • REVEZAMENTO</b>'+esc(priorityPersonName(late))+' não chegou</span>'+
      (isOperator()&&open?'<button type="button" class="crew-arrived-btn" data-arrived="'+esc(late.id)+'">✓ CHEGOU</button>':'')+'</div>':'')+
    crewGridHtml(v)+
    occurrenceInfoHtml(v,o)+(primary?'<div class="card-primary">'+primary+'</div>':'')+
    (!o&&open&&isOperator()?'<button type="button" class="late-occ-btn" data-late-occ="'+esc(v.id)+'">LANÇAR OCORRÊNCIA MANUAL</button>':'')+
  '</article>';
}
// v75: QRV só conta viatura apta (equipe completa), a mesma regra do selo "QRV · APTA".
function isQrvReady(v){return statusInfo(v).key==='base'&&crewCompleteness(v).state==='complete';}
function operationalGroup(title,cls,list){
  return '<div class="vehicle-operational-group lane-'+cls+'">'+
    '<div class="vehicle-group-head"><b>'+esc(title)+'</b><em>'+(cls==='base'?list.filter(isQrvReady).length:list.length)+'</em></div>'+
    (cls==='base'?qrvSplitHtml(list):'<div class="vehicle-row lane-row">'+list.map(v=>vehicleCardHtml(v)).join('')+'</div>')+'</div>';
}
function qrvSplitHtml(list){
  const kind=v=>vehicleType(v).includes('USA')?'USA':vehicleType(v).includes('USB')?'USB':'OUTRAS';
  return ['USA','USB','OUTRAS'].map(k=>[k,list.filter(v=>kind(v)===k)]).filter(([,l])=>l.length).map(([k,l])=>
    '<section class="qrv-block qrv-'+k.toLowerCase()+'" aria-label="'+k+' em QRV">'+
      '<div class="qrv-head"><b>'+k+' QRV <em>'+String(l.filter(isQrvReady).length).padStart(2,'0')+'</em></b></div>'+
      '<div class="vehicle-row lane-row">'+l.map(v=>vehicleCardHtml(v)).join('')+'</div></section>').join('');
}
function renderFleet(){
  const all=vehicles.filter(isAnapolisVehicle),isMoto=v=>vehicleType(v).includes('MOTO');
  const rank=v=>vehicleType(v).includes('USA')?1:vehicleType(v).includes('USB')?2:3;
  const lanes={occurrence:[],returning:[],base:[],out:[]};
  all.filter(v=>!isMoto(v)).sort((a,b)=>rank(a)-rank(b)||String(a.nome).localeCompare(String(b.nome),'pt-BR',{numeric:true}))
    .forEach(v=>{const key=statusInfo(v).key;(lanes[key]||lanes.out).push(v);});
  const lane=(title,cls,list)=>list.length?operationalGroup(title,cls,list):'';
  $('#vehicles').innerHTML=lane('MOTOLÂNCIA','moto',all.filter(isMoto))+
    lane('EM OCORRÊNCIA','occurrence',lanes.occurrence)+
    lane('RETORNANDO À BASE','returning',lanes.returning)+
    lane('NA BASE / QRV','base',lanes.base)+
    lane('INDISPONÍVEL','out',lanes.out);
  bindVehicleActions($('#vehicles'));
}

function currentRotationCriterion(){
  return $('#rotationCriterion')?.value || 'baseTime';
}
function rotationCriterionDbValue(value){
  return value==='occurrences'?'MENOR_OCORRENCIAS':'TEMPO_BASE';
}
function syncRotationCriterionFromPlantao(){
  const saved=norm(
    currentPlantao?.criterio_usb_condutor ||
    currentPlantao?.criterio_usb_tecnico ||
    currentPlantao?.criterio_usa_equipe ||
    ''
  );
  const value=saved.includes('OCOR')?'occurrences':'baseTime';
  $('#rotationCriterion').value=value;
  
}
async function persistRotationCriterion(...args){
  return offline.userAction('Alterar critério do revezamento',()=>persistRotationCriterionLocal(...args));
}
async function persistRotationCriterionLocal(value){
  
  renderRotation();
  if(!currentPlantao||!isOperator())return;
  const db=rotationCriterionDbValue(value);
  const payload={
    criterio_usb_condutor:db,
    criterio_usb_tecnico:db,
    criterio_usa_equipe:db,
    criterio_usa_condutor:db,
    criterio_usa_enfermeiro:db
  };
  Object.assign(currentPlantao,payload);
  const {error}=await supabase.from('plantoes').update(payload).eq('id',currentPlantao.id);
  if(error)console.warn('Não foi possível salvar o critério do revezamento:',error);
}
function isRotationMember(m){
  const t=norm(m?.tipo_escala);
  return t.includes('REVEZ') || (!!m?.grupo_revezamento && !m?.viatura_id);
}
function fixedVehicleForMemberType(m,type){
  if(!m?.viatura_id||isRotationMember(m))return null;
  const v=vehicleById(m.viatura_id);
  if(!v||!isAnapolisVehicle(v))return null;
  return vehicleType(v).includes(type)?v:null;
}
function activeOccurrenceIdsSet(){
  return new Set([...occurrences,...externalActiveOccurrences].filter(o=>!['FINALIZADA','QTA','CANCELADA'].includes(norm(o.status))).map(o=>o.id));
}
function memberIsBusy(m){
  if(!m)return true;
  if(lastKnownBusyPeople.has(m.profissional_id))return true;
  const activeIds=activeOccurrenceIdsSet();
  return occurrenceTeam.some(x=>x.profissional_id===m.profissional_id&&activeIds.has(x.ocorrencia_id));
}
function driverScopeForMember(m){
  const raw=norm(m?.revezamento_tipo_viatura||m?.grupo_revezamento||'');
  if(raw.includes('BOTH')||raw.includes('AMB'))return 'BOTH';
  if(raw.includes('USA'))return 'USA';
  if(raw.includes('USB'))return 'USB';
  const v=vehicleById(m?.viatura_id);
  if(v&&vehicleType(v).includes('USA'))return 'USA';
  if(v&&vehicleType(v).includes('USB'))return 'USB';
  return 'USB';
}
/* v60n: MODO EXTRAORDINÁRIO — condutores de USA e USB no mesmo revezamento (falta de condutor de USB).
   Fica marcado no plantão (obs_revezamento: [CONDUTORES-JUNTOS]). O sistema alerta para sempre
   sobrarem pelo menos 2 condutores livres na base, para manter duas USA em QRV. */
const DRIVERS_POOL_TAG='[CONDUTORES-JUNTOS]',DRIVERS_POOL_MIN=2;
function driversPooled(){return String(currentPlantao?.obs_revezamento||'').includes(DRIVERS_POOL_TAG);}
/* v60u: ligar o modo põe no revezamento os condutores FIXOS das USA e USB de Anápolis
   (marca [POOL-ANTES:viatura] na observação). Desligar devolve cada um à sua viatura;
   quem já era do revezamento antes continua no revezamento. Em ocorrência: fica como está no desligar. */
function poolDriverPlan(on){
  const busy=busyVehicleByPerson();
  const name=m=>displayName(m.profissionais)||m.nome_snapshot||'—';
  const plan=[],held=[],blocked=[];
  if(on){
    for(const key of ['USA_CONDUTOR','USB_CONDUTOR'])
      for(const m of groupFixedRows(key))plan.push({m,v:vehicleById(m.viatura_id),key,busy:busy.has(m.profissional_id)});
  }else{
    const taken=new Set();
    for(const m of activeTeamRows()){
      if(teamRoleKey(m)!=='driver'||!isRotationMember(m))continue;
      const marks=[...String(m.observacao||'').matchAll(/\[POOL-ANTES:([0-9a-f-]{36})\]/gi)];
      if(!marks.length)continue;
      const v=vehicleById(marks[marks.length-1][1]);
      if(!v)continue;
      if(busy.has(m.profissional_id)){held.push(name(m));continue;}
      const occupied=activeTeamRows().some(x=>x.id!==m.id&&x.viatura_id===v.id&&!isRotationMember(x)&&teamRoleKey(x)==='driver');
      if(occupied||taken.has(v.id)){blocked.push(name(m)+' (a '+(v.nome||v.codigo)+' já tem condutor)');continue;}
      taken.add(v.id);plan.push({m,v});
    }
  }
  return {plan,held,blocked,name};
}
// v64c: obs_revezamento é lido de novo no banco antes de gravar, para um computador
// não apagar a marca que outro acabou de pôr (DA VEZ, modo extraordinário).
async function writeObsRevezamento(transform){
  const fresh=await remoteSupabase.from('plantoes').select('obs_revezamento').eq('id',currentPlantao.id).maybeSingle();
  if(fresh.error)return {error:fresh.error};
  const base=String((fresh.data?fresh.data.obs_revezamento:currentPlantao.obs_revezamento)||'');
  const value=(transform(base)||'').replace(/\s+/g,' ').trim()||null;
  const {error}=await supabase.from('plantoes').update({obs_revezamento:value}).eq('id',currentPlantao.id);
  if(!error)currentPlantao={...currentPlantao,obs_revezamento:value};
  return {error,value};
}
const DRIVERS_POOL_AUTO='[POOL-AUTO]';
async function setDriversPooled(on){
  if(!isOperator()||!currentPlantao?.id)return;
  if(!canEditOpenShift())return alert('Reabra o plantão para mudar o modo do revezamento.');
  const {plan,held,blocked,name}=poolDriverPlan(on);
  const list=plan.map(({m,v,busy})=>on?'• '+name(m)+' (sai da '+(v?.nome||'viatura')+')'+(busy?' — em ocorrência, entra na fila ao voltar':''):'• '+name(m)+' → volta fixo na '+(v.nome||v.codigo)).join('\n');
  const text=on
    ?'LIGAR MODO EXTRAORDINÁRIO?\n\nCondutores de USA e USB passam a concorrer em TODAS as viaturas.\n\n'+(plan.length?'Saem do FIXO e vão para o revezamento:\n'+list+'\n\n':'')+'Ao desligar, cada um volta para a sua viatura.\nAlerta se ficarem menos de '+DRIVERS_POOL_MIN+' condutores livres na base.'
    :'DESLIGAR MODO EXTRAORDINÁRIO?\n\n'+(plan.length?'Voltam para a viatura:\n'+list+'\n\n':'')+(held.length?'Em ocorrência (ficam no revezamento por enquanto): '+held.join(', ')+'\n\n':'')+(blocked.length?'Não voltam agora: '+blocked.join(', ')+'\n\n':'')+'Quem já era do revezamento continua no revezamento.';
  if(!await uiAsk(text))return;
  try{
    if(plan.length){const moved=await offline.userAction(on?'Modo extraordinário: condutores no revezamento':'Modo extraordinário: condutores voltam',async()=>{
      for(const {m,v,key} of plan){
        const base=String(m.observacao||'');
        const obs=on
          ?(base?base+'\n':'')+rotationStamp()+' Modo extraordinário: fixo em '+(v?.nome||'viatura')+' → revezamento [POOL-ANTES:'+(v?.id||'')+']'
          :base.replace(/\[POOL-ANTES:/gi,'[POOL-FEITO:')+'\n'+rotationStamp()+' Modo extraordinário desligado: voltou para '+(v.nome||v.codigo)+'.';
        const type=on?key.slice(0,3):null;
        const patch=on
          ?{tipo_escala:'REVEZAMENTO',viatura_id:null,viatura_snapshot:null,grupo_revezamento:key,revezamento_tipo_viatura:type,observacao:obs,
            ordem_inicial:m.ordem_inicial??(Number.isFinite(Number(v?.ordem_exibicao))?Number(v.ordem_exibicao):null)}
          :{tipo_escala:'FIXO EM VIATURA',viatura_id:v.id,viatura_snapshot:v.nome,grupo_revezamento:null,revezamento_tipo_viatura:null,observacao:obs};
        const {data,error}=await supabase.from('equipe_plantao').update(patch).eq('id',m.id).eq('status','ATIVO').select('id').maybeSingle();
        if(error||!data)throw error||new Error('A escala de '+name(m)+' foi alterada. Atualize e tente de novo.');
      }
      return true;
    });
    if(actionFailed(moved)){await loadAll(selectedDate());await loadExpressScale().catch(()=>{});return;}}
  }catch(e){alert('Não foi possível mover todos os condutores: '+(e.message||e)+'\n\nAtualize a escala e confira.');return;}
  // Desligamento automático só quando o modo foi ligado tirando alguém do FIXO.
  const {error}=await writeObsRevezamento(obs=>obs.split(DRIVERS_POOL_TAG).join('').split(DRIVERS_POOL_AUTO).join('')+
    (on?' '+DRIVERS_POOL_TAG+(plan.length?' '+DRIVERS_POOL_AUTO:''):''));
  if(error)return alert('Não foi possível mudar o modo: '+error.message);
  await loadAll(selectedDate());
  await loadExpressScale().catch(()=>{});
  await refreshBookProjection().catch(()=>{});
}
// Condutores livres na base (Anápolis): fixos de viatura na base e do revezamento, fora de ocorrência.
function freeDriversAtBase(excludeIds=[]){
  const skip=new Set(excludeIds);
  return activeTeamRows().filter(m=>{
    if(teamRoleKey(m)!=='driver'||skip.has(m.profissional_id)||memberIsBusy(m))return false;
    if(isRotationMember(m))return !earlyExitStatus(m)?.cutoff;
    const v=vehicleById(m.viatura_id);
    return !!v&&isAnapolisVehicle(v)&&statusInfo(v).key==='base'&&!activeOccurrence(v);
  });
}
function driversPoolBoxHtml(){
  if(!isOpenShift(currentPlantao))return '';
  const on=driversPooled(),free=on?freeDriversAtBase().length:0,low=on&&free<=DRIVERS_POOL_MIN;
  if(!on&&!isOperator())return '';
  return (on?'<span class="pool-count'+(low?' low':'')+'">LIVRES NA BASE: '+free+(low?' • LIMITE':'')+'</span>':'')+
    '<button type="button" class="pool-switch'+(on?' on':'')+'" role="switch" aria-checked="'+on+'" data-drivers-pool="'+(on?0:1)+'"'+(isOperator()?'':' disabled')+
    ' title="Modo extraordinário: condutores de USA e USB no mesmo revezamento">USA + USB JUNTOS<i aria-hidden="true"></i></button>';
}
document.addEventListener('click',e=>{
  const b=e.target.closest?.('[data-drivers-pool]');
  if(!b)return;
  e.preventDefault();
  setDriversPooled(b.dataset.driversPool==='1').catch(err=>alert(err.message||err));
});
function driverRotationAllowsMember(m,type){
  if(teamRoleKey(m)!=='driver')return true;
  if(!isRotationMember(m))return true;
  if(driversPooled())return true;
  const scope=driverScopeForMember(m);
  return scope==='BOTH'||scope===type;
}
function vehicleAvailableForRotation(v){
  return !!v && isAnapolisVehicle(v) && statusInfo(v).key==='base' && !activeOccurrence(v);
}
/* ---------- Saída antecipada programada: justiça e bloqueio preventivo ---------- */
const EARLY_EXIT_CUTOFF_MINUTES=60;
const EARLY_EXIT_BASE_BONUS_MINUTES=18;
const EARLY_EXIT_OCCURRENCE_BONUS=0.5;
function earlyExitTimeLabel(m){
  if(!m?.saida_prevista_em)return '';
  const date=new Date(m.saida_prevista_em);
  return Number.isFinite(date.getTime())?
    date.toLocaleTimeString('pt-BR',{timeZone:'America/Sao_Paulo',hour:'2-digit',minute:'2-digit'}):'—';
}
function earlyExitStatus(m,nowMs=Date.now()){
  if(!isRotationMember(m)||!m?.saida_prevista_em)return null;
  const ms=new Date(m.saida_prevista_em).getTime();
  if(!Number.isFinite(ms))return null;
  const minutesLeft=Math.ceil((ms-nowMs)/60000);
  const goal=Math.max(0,Math.min(2,Number(m.antecipacao_meta_extra||0)));
  const baseline=Math.max(0,Number(m.antecipacao_ocorrencias_inicio??personOccurrenceCount(m)));
  const completed=Math.max(0,personOccurrenceCount(m)-baseline);
  const remaining=Math.max(0,goal-completed);
  return {
    minutesLeft,goal,baseline,completed,remaining,
    // Regra operacional absoluta, independentemente de ocorrências pendentes.
    cutoff:minutesLeft<=EARLY_EXIT_CUTOFF_MINUTES,
    due:minutesLeft<=0,
    bonusActive:minutesLeft>EARLY_EXIT_CUTOFF_MINUTES&&remaining>0&&goal>0
  };
}
function earlyExitPriorityBonus(m){
  const p=earlyExitStatus(m);
  return p?.bonusActive?{base:EARLY_EXIT_BASE_BONUS_MINUTES,occ:EARLY_EXIT_OCCURRENCE_BONUS}:{base:0,occ:0};
}
function earlyExitStatusLabel(m){
  const p=earlyExitStatus(m);
  if(!p)return '';
  if(p.due)return exitDoneText(m);
  if(p.cutoff)return 'SAÍDA '+earlyExitTimeLabel(m)+' • NÃO SUGERIR NOVOS ACIONAMENTOS';
  return 'SAÍDA '+earlyExitTimeLabel(m)+' • '+p.completed+'/'+p.goal+' ATENDIMENTOS DA META';
}
/* v60h: saída programada também para FIXO (USA/USB) — só alerta, sem mexer em fila/prioridade. */
function fixedExitInfo(m,nowMs=Date.now()){
  if(!m?.saida_prevista_em||isRotationMember(m))return null;
  const ms=new Date(m.saida_prevista_em).getTime();
  if(!Number.isFinite(ms))return null;
  const minutesLeft=Math.ceil((ms-nowMs)/60000);
  return {minutesLeft,cutoff:minutesLeft<=EARLY_EXIT_CUTOFF_MINUTES,due:minutesLeft<=0,fixed:true};
}
function anyExitScheduled(m){return !!(earlyExitStatus(m)||fixedExitInfo(m));}
function anyExitLabel(m){
  if(earlyExitStatus(m))return earlyExitStatusLabel(m);
  const p=fixedExitInfo(m);
  if(!p)return '';
  if(p.due)return exitDoneText(m);
  return 'SAÍDA '+earlyExitTimeLabel(m)+' • '+(p.cutoff?'MENOS DE 1H':'ALERTA');
}
function earlyExitSummaryHtml(){
  const rows=activeTeamRows().filter(m=>earlyExitStatus(m)||fixedExitInfo(m))
    .sort((a,b)=>Date.parse(a.saida_prevista_em)-Date.parse(b.saida_prevista_em));
  if(!rows.length)return '';
  return '<section class="exit-strip" aria-label="Saídas programadas"><b class="exit-strip-title">⏱ SAÍDAS</b>'+rows.map(m=>{
    const st=earlyExitStatus(m)||fixedExitInfo(m),v=isRotationMember(m)?null:vehicleById(m.viatura_id);
    return '<div class="exit-strip-row'+(st.due?' due':st.cutoff?' soon':'')+'"><b>'+esc(earlyExitTimeLabel(m))+'</b><span>'+esc(priorityPersonName(m))+' • '+esc(v?.nome||'REVEZAMENTO')+(st.due?' • '+(memberIsBusy(m)?'SAI AO VOLTAR':'SAIU'):'')+'</span>'+
      (isOperator()?'<button type="button" data-schedule-exit="'+esc(m.id)+'">EDITAR</button>':'')+'</div>';
  }).join('')+'</section>';
}
function earlyExitIsoForShift(time){
  if(!currentPlantao||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))throw new Error('Informe um horário válido.');
  const shiftDate=currentPlantao.data_plantao;
  const isNight=normalizeTurno(currentPlantao.turno)==='NOTURNO';
  const targetDate=isNight&&time<'19:00'?addDaysIso(shiftDate,1):shiftDate;
  const ts=new Date(targetDate+'T'+time+':00-03:00');
  const start=shiftExpectedStart({date:shiftDate,turno:currentPlantao.turno});
  const end=shiftExpectedEnd({date:shiftDate,turno:currentPlantao.turno});
  if(ts<start||ts>end)throw new Error('O horário de saída precisa estar dentro deste plantão ('+
    start.toLocaleTimeString('pt-BR',{timeZone:'America/Sao_Paulo',hour:'2-digit',minute:'2-digit'})+' até '+
    end.toLocaleTimeString('pt-BR',{timeZone:'America/Sao_Paulo',hour:'2-digit',minute:'2-digit'})+').');
  if(ts.getTime()<=Date.now())throw new Error('O horário de saída precisa ser posterior ao horário atual.');
  return ts.toISOString();
}
function openEarlyExitModal(teamId){
  if(!isOperator())return;
  const m=activeTeamRows().find(row=>row.id===teamId);
  if(!m||!['driver','tech','nurse','moto'].includes(teamRoleKey(m))){
    return alert('A saída antecipada pode ser programada para condutores, técnicos e enfermeiros.');
  }
  const fixed=!isRotationMember(m);
  selectedEarlyExitMemberId=m.id;
  $('#earlyExitTitle').textContent='SAÍDA ANTECIPADA • '+priorityPersonName(m)+' • '+(fixed?(vehicleById(m.viatura_id)?.nome||m.viatura_snapshot||'FIXO'):'REVEZAMENTO');
  $('#earlyExitModal')?.classList.toggle('fixed-exit',fixed);
  const existing=earlyExitStatus(m)||fixedExitInfo(m);
  $('#earlyExitTime').value=existing?earlyExitTimeLabel(m):'';
  $('#earlyExitExtra').value=existing&&existing.goal>0?String(existing.goal):'2';
  $('#earlyExitRemoveBtn').classList.toggle('hidden',!existing);
  renderEarlyExitHours();
  updateEarlyExitPreview();
  openModal('earlyExitModal');
  setTimeout(()=>$('#earlyExitTime').focus(),40);
}
// v66: horas cheias que ainda faltam neste plantão, num toque.
function renderEarlyExitHours(){
  const box=$('#earlyExitHours');if(!box||!currentPlantao)return;
  const ctx={date:currentPlantao.data_plantao,turno:currentPlantao.turno};
  const end=shiftExpectedEnd(ctx).getTime(),start=Math.max(Date.now(),shiftExpectedStart(ctx).getTime());
  const hours=[];
  for(let t=Math.floor(start/3600000)*3600000+3600000;t<end&&hours.length<12;t+=3600000)
    hours.push(new Date(t).toLocaleTimeString('pt-BR',{timeZone:'America/Sao_Paulo',hour:'2-digit',minute:'2-digit'}));
  box.innerHTML=hours.map(h=>'<button type="button" data-exit-hour="'+h+'">'+h+'</button>').join('');
  box.querySelectorAll('[data-exit-hour]').forEach(b=>b.onclick=()=>{$('#earlyExitTime').value=b.dataset.exitHour;updateEarlyExitPreview();$('#earlyExitSaveBtn').focus();});
}
function updateEarlyExitPreview(){
  const m=activeTeamRows().find(x=>x.id===selectedEarlyExitMemberId);
  if(!m)return;
  const time=$('#earlyExitTime').value;
  let problem='';
  if(time){try{earlyExitIsoForShift(time);}catch(e){problem=e.message||String(e);}}
  $('#earlyExitPreview').textContent=problem;
  $('#earlyExitPreview').classList.toggle('hidden',!problem);
  $('#earlyExitSaveBtn').disabled=!time||!!problem;
  $$('#earlyExitHours [data-exit-hour]').forEach(b=>b.classList.toggle('active',b.dataset.exitHour===time));
}
async function saveEarlyExit(...args){
  const r=await offline.userAction('Programar saída antecipada',()=>saveEarlyExitLocal(...args));
  if($('#team')?.classList.contains('active')&&scaleRows.length)renderExpressDrivers();
  return r;
}
async function saveEarlyExitLocal(){
  if(!canEditOpenShift()||!currentPlantao||!selectedEarlyExitMemberId)return;
  const m=activeTeamRows().find(x=>x.id===selectedEarlyExitMemberId);
  if(!m)return alert('O profissional não está mais ativo. Atualize a escala.');
  let iso;
  try{iso=earlyExitIsoForShift($('#earlyExitTime').value)}catch(e){return alert(e.message||e)}
  if(!isRotationMember(m)){
    const {data,error}=await supabase.from('equipe_plantao').update({saida_prevista_em:iso,antecipacao_meta_extra:null,antecipacao_ocorrencias_inicio:null})
      .eq('id',m.id).eq('plantao_id',currentPlantao.id).eq('status','ATIVO').select('id').maybeSingle();
    if(error)return alert('Erro ao programar saída: '+error.message);
    if(!data)return alert('A escala deste profissional mudou. Atualize a página.');
    selectedEarlyExitMemberId=null;closeModal('earlyExitModal');
    await loadAll(selectedDate());
    setSync('Alerta de saída registrado para '+priorityPersonName(m)+' às '+earlyExitTimeLabel({saida_prevista_em:iso})+'.','warn');
    return;
  }
  const target=Number($('#earlyExitExtra').value);
  if(![1,2].includes(target))return alert('Escolha uma meta de 1 ou 2 atendimentos.');
  const nowCutoff=new Date(iso).getTime()-EARLY_EXIT_CUTOFF_MINUTES*60000<=Date.now();
  if(nowCutoff&&!await uiConfirm('Este profissional já está na última hora antes da saída. Ele não receberá prioridade extra nem será sugerido para novos acionamentos. Deseja registrar mesmo assim?'))return;
  const button=$('#earlyExitSaveBtn');button.disabled=true;
  try{
    const {data,error}=await supabase.from('equipe_plantao').update({
      saida_prevista_em:iso,antecipacao_meta_extra:target,
      antecipacao_ocorrencias_inicio:personOccurrenceCount(m)
    }).eq('id',m.id).eq('plantao_id',currentPlantao.id).eq('status','ATIVO').select('id').maybeSingle();
    if(error)throw error;
    if(!data)throw new Error('A escala deste profissional mudou. Atualize a página.');
    selectedEarlyExitMemberId=null;
    closeModal('earlyExitModal');
    await loadAll(selectedDate());
    setSync('Saída antecipada registrada. A última hora bloqueia novos acionamentos deste profissional.','warn');
  }catch(e){alert('Erro ao programar saída: '+(e.message||e))}
  finally{button.disabled=false}
}
async function removeEarlyExit(...args){
  const r=await offline.userAction('Cancelar saída antecipada',()=>removeEarlyExitLocal(...args));
  if($('#team')?.classList.contains('active')&&scaleRows.length)renderExpressDrivers();
  return r;
}
async function removeEarlyExitLocal(){
  if(!canEditOpenShift()||!currentPlantao||!selectedEarlyExitMemberId)return;
  const m=activeTeamRows().find(x=>x.id===selectedEarlyExitMemberId);
  if(!m||!await uiConfirm('Cancelar a saída antecipada de '+priorityPersonName(m)+'? Ele voltará à prioridade normal do revezamento.'))return;
  const button=$('#earlyExitRemoveBtn');button.disabled=true;
  try{
    const {data,error}=await supabase.from('equipe_plantao').update({
      saida_prevista_em:null,antecipacao_meta_extra:null,antecipacao_ocorrencias_inicio:null
    }).eq('id',m.id).eq('plantao_id',currentPlantao.id).eq('status','ATIVO').select('id').maybeSingle();
    if(error)throw error;
    if(!data)throw new Error('O profissional já não está ativo no plantão.');
    selectedEarlyExitMemberId=null;closeModal('earlyExitModal');
    await loadAll(selectedDate());
    setSync('Programação cancelada; prioridade normal restaurada.');
  }catch(e){alert('Erro ao cancelar a programação: '+(e.message||e))}
  finally{button.disabled=false}
}
function bindEarlyExitButtons(root){
  root?.querySelectorAll('[data-schedule-exit]').forEach(b=>
    b.onclick=()=>openEarlyExitModal(b.dataset.scheduleExit));
}
function memberEligibleForPriority(m,role,type){
  if(!m||norm(m.status||'ATIVO')!=='ATIVO')return false;
  const clinicalUsb=role==='tech'&&type==='USB'&&teamRoleKey(m)==='nurse'&&
    (norm(m.grupo_revezamento).includes('USB_TECNICO')||fixedVehicleForMemberType(m,'USB'));
  if((teamRoleKey(m)!==role&&!clinicalUsb)||memberIsBusy(m))return false;
  if(isRotationMember(m)&&earlyExitStatus(m)?.cutoff)return false;

  const fixed=fixedVehicleForMemberType(m,type);
  if(fixed)return vehicleAvailableForRotation(fixed);

  // Profissional fixo em outro tipo de viatura não entra nesta fila.
  if(m.viatura_id&&!isRotationMember(m))return false;

  if(role==='driver'&&!driverRotationAllowsMember(m,type))return false;
  if(role==='tech'&&type!=='USB')return false;
  if(role==='nurse'&&type!=='USA')return false;
  return true;
}
function latestReturnForVehicle(v){
  const times=occurrences
    .filter(o=>o.viatura_id===v.id)
    .map(o=>o.retorno_base_em||((norm(o.status)==='QTA')?o.qta_em:null))
    .filter(Boolean)
    .map(x=>new Date(x).getTime())
    .filter(Number.isFinite);
  if(!times.length)return null;
  return new Date(Math.max(...times)).toISOString();
}
function minutesSinceIso(ts){
  if(!ts)return 0;
  const n=Math.floor((Date.now()-new Date(ts).getTime())/60000);
  return Number.isFinite(n)?Math.max(0,n):0;
}
function vehicleBaseMinutes(v){
  if(!vehicleAvailableForRotation(v))return -1;
  const start=latestReturnForVehicle(v)||currentPlantao?.iniciado_em;
  return minutesSinceIso(start);
}
function personBaseMinutes(m,type){
  if(memberIsBusy(m))return -1;
  const last=lastPersonCompleted(m);
  const times=[m.ultimo_retorno_em,m.entrou_em,last?.retorno_base_em,last?.finalizado_em,currentPlantao?.iniciado_em].filter(Boolean).map(Date.parse).filter(Number.isFinite);
  const personal=minutesSinceIso(times.length?new Date(Math.max(...times)).toISOString():null);
  const fixed=fixedVehicleForMemberType(m,type);
  if(fixed)return Math.min(vehicleBaseMinutes(fixed),personal);
  return personal;
}
function personOccurrenceCount(m){
  const stored=Number(m?.ocorrencias_validas);
  const ids=new Set(occurrenceTeam.filter(x=>x.profissional_id===m?.profissional_id).map(x=>x.ocorrencia_id));
  const incoming=handoffIncomingIds(currentPlantao);
  const completed=occurrences.filter(o=>ids.has(o.id)&&norm(o.status)==='FINALIZADA'&&(o.plantao_id===currentPlantao?.id||incoming.includes(o.id))).length;
  return Math.max(Number.isFinite(stored)?stored:0,completed);
}
function vehicleOccurrenceCount(v){
  return occurrences.filter(o=>o.viatura_id===v.id&&!['QTA','CANCELADA'].includes(norm(o.status))).length;
}
/* Pontuação operacional distinta da contagem física de atendimentos. */
function personWeightedCount(m){
  const stored=Number(m?.pontuacao_revezamento);
  const ids=new Set(occurrenceTeam.filter(x=>x.profissional_id===m?.profissional_id).map(x=>x.ocorrencia_id));
  const incoming=handoffIncomingIds(currentPlantao);
  const completed=occurrences.filter(o=>ids.has(o.id)&&norm(o.status)==='FINALIZADA'&&(o.plantao_id===currentPlantao?.id||incoming.includes(o.id)));
  return Math.max(Number.isFinite(stored)?stored:0,weightedCompletedScore(completed),personOccurrenceCount(m));
}
function vehicleWeightedCount(v){
  const list=occurrences.filter(o=>o.viatura_id===v?.id&&!['QTA','CANCELADA'].includes(norm(o.status)));
  return weightedCompletedScore(list)+list.filter(o=>norm(o.status)!=='FINALIZADA').length;
}
function lastPersonCompleted(m){
  const ids=new Set(occurrenceTeam.filter(link=>link.profissional_id===m?.profissional_id).map(link=>link.ocorrencia_id));
  return lastCompletedOccurrence(occurrences.filter(o=>ids.has(o.id)));
}
function personEffortRestMinutes(m){return restTimeRemaining(lastPersonCompleted(m))}
function vehicleEffortRestMinutes(v){
  return restTimeRemaining(lastCompletedOccurrence(occurrences.filter(o=>o.viatura_id===v?.id)));
}
function assignmentPriorityLabel(m,type){
  const fixed=fixedVehicleForMemberType(m,type);
  if(fixed)return 'FIXO — '+(fixed.nome||fixed.codigo);
  if(teamRoleKey(m)==='driver')return 'REVEZAMENTO — '+driverScopeForMember(m);
  return 'REVEZAMENTO';
}
/* Sequência temporária por grupo, não modifica o critério automático. */
const MANUAL_GROUPS={
 USA_VIATURA:{label:'Viaturas USA',type:'USA'},USB_VIATURA:{label:'Viaturas USB',type:'USB'},
 USA_DRIVER:{label:'Condutores USA',type:'USA',role:'driver'},
 USA_NURSE:{label:'Enfermeiros USA',type:'USA',role:'nurse'},
 USB_DRIVER:{label:'Condutores USB',type:'USB',role:'driver'},
 USB_TECH:{label:'Técnicos / Enfermeiros USB',type:'USB',role:'tech'}
};
function manualRank(group,id,returnTime){
 const row=manualRotation.find(x=>x.grupo===group&&(x.equipe_plantao_id===id||x.viatura_id===id));
 if(!row)return null;
 if(returnTime&&new Date(returnTime).getTime()>=new Date(row.criado_em).getTime())return null;
 return Number(row.posicao)||null;
}
function manualRankMember(m,role,type){
 if(!m||!isRotationMember(m))return null;
 const name=type+'_'+(role==='driver'?'DRIVER':role==='tech'?'TECH':'NURSE');
 return manualRank(name,m.id,m.ultimo_retorno_em);
}
function manualRankVehicle(v){
 if(!v)return null;
 const type=vehicleType(v).includes('USA')?'USA':vehicleType(v).includes('USB')?'USB':'';
 return type?manualRank(type+'_VIATURA',v.id,latestReturnForVehicle(v)):null;
}
function compareManualRank(a,b){
 if(a===null&&b===null)return 0;
 return a===null?1:b===null?-1:a-b;
}
function manualQueueItems(group){
 const cfg=MANUAL_GROUPS[group];if(!cfg)return [];
 if(!cfg.role){
  const list=(cfg.type==='USA'?availableUsaTeams(true):availableUsbTeams()).filter(x=>isQrvReady(x.v));
  // v60l: mostrar quem está na viatura, não só o prefixo.
  const ROLE_ORDER={driver:0,tech:1,nurse:2,doctor:3};
  const SHORT={driver:'COND.',tech:'TÉC.',nurse:'ENF.',doctor:'MÉD.'};
  return list.map(x=>{
    const crew=activeTeamRows().filter(m=>m.viatura_id===x.v.id).sort((p,q)=>(ROLE_ORDER[teamRoleKey(p)]??9)-(ROLE_ORDER[teamRoleKey(q)]??9));
    const names=crew.map(m=>priorityPersonName(m)).filter(Boolean);
    const roles=crew.map(m=>(SHORT[teamRoleKey(m)]||'')+' '+priorityPersonName(m));
    if(!crew.some(m=>teamRoleKey(m)==='driver'))roles.unshift('COND. da fila do revezamento');
    return {id:x.v.id,label:(x.v.nome||x.v.codigo)+(names.length?' — '+names.join(' / '):''),detail:roles.join(' • ')||'Equipe mínima disponível'};
  });
 }
 return priorityPeopleForRole(cfg.role,cfg.type,{rotationOnly:true}).filter(isRotationMember)
   .map(m=>({id:m.id,label:priorityPersonName(m),detail:priorityMetricText(m,cfg.type)}));
}
function openManualQueue(group){
 if(!isOperator()||!currentPlantao||norm(currentPlantao.status)!=='ABERTO')return;
 const cfg=MANUAL_GROUPS[group];if(!cfg)return;
 const items=manualQueueItems(group);
 if(items.length<2)return alert('É necessário ter pelo menos duas opções disponíveis para ordenar.');
 manualRotationDraft={group,plantaoId:currentPlantao.id,items};
 $('#manualRotationTitle').textContent='Personalizar sequência • '+cfg.label;
 renderManualQueueDraft();openModal('manualRotationModal');
}
function renderManualQueueDraft(){
 const draft=manualRotationDraft,root=$('#manualRotationList');if(!draft||!root)return;
 root.innerHTML=draft.items.map((x,i)=>
  '<div class="manual-rotation-item" draggable="true" data-manual-index="'+i+'" title="Clique e arraste para mudar a posição"><span class="manual-rotation-grip" aria-hidden="true">⠿</span><b class="manual-rotation-position">'+(i+1)+'º</b>'+
  '<div class="manual-rotation-description"><strong>'+esc(x.label)+'</strong><small>'+esc(x.detail)+'</small></div>'+
  '<div class="manual-rotation-actions"><button type="button" data-manual-move="'+i+'" data-dir="-1" '+(!i?'disabled':'')+'>↑</button>'+
  '<button type="button" data-manual-move="'+i+'" data-dir="1" '+(i===draft.items.length-1?'disabled':'')+'>↓</button></div></div>').join('');
 root.querySelectorAll('[data-manual-move]').forEach(b=>b.onclick=()=>{
  const i=Number(b.dataset.manualMove),j=i+Number(b.dataset.dir);
  if(j<0||j>=draft.items.length)return;
  [draft.items[i],draft.items[j]]=[draft.items[j],draft.items[i]];
  renderManualQueueDraft();
 });
 // Clique e arraste (06/12): solta o nome na posição desejada.
 let dragFrom=null;
 root.querySelectorAll('[data-manual-index]').forEach(item=>{
  item.ondragstart=e=>{dragFrom=Number(item.dataset.manualIndex);item.classList.add('dragging');e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',String(dragFrom));};
  item.ondragend=()=>{item.classList.remove('dragging');root.querySelectorAll('.drop-target').forEach(x=>x.classList.remove('drop-target'));};
  item.ondragover=e=>{e.preventDefault();e.dataTransfer.dropEffect='move';root.querySelectorAll('.drop-target').forEach(x=>x!==item&&x.classList.remove('drop-target'));item.classList.add('drop-target');};
  item.ondragleave=()=>item.classList.remove('drop-target');
  item.ondrop=e=>{
   e.preventDefault();
   const from=dragFrom??Number(e.dataTransfer.getData('text/plain')),to=Number(item.dataset.manualIndex);
   dragFrom=null;
   if(!Number.isInteger(from)||from===to)return renderManualQueueDraft();
   const [moved]=draft.items.splice(from,1);
   draft.items.splice(to,0,moved);
   renderManualQueueDraft();
  };
 });
 $('#manualRotationNotice').textContent='Prioridade temporária: após cada retorno à base, a pessoa ou viatura volta à classificação automática. A saída antecipada e os impedimentos continuam prevalecendo.';
 $('#manualRotationReset').classList.toggle('hidden',!manualRotation.some(x=>x.grupo===draft.group));
}
async function persistManualQueue(...args){
  return offline.userAction('Alterar prioridade da fila',()=>persistManualQueueLocal(...args));
}
async function persistManualQueueLocal(reset=false){
 const draft=manualRotationDraft;
 if(!draft||!isOperator()||!currentPlantao)return;
 if(norm(currentPlantao.status)!=='ABERTO'||draft.plantaoId!==currentPlantao.id)return alert('O plantão mudou. Atualize a fila.');
 const save=$('#manualRotationSave'),resetBtn=$('#manualRotationReset');save.disabled=true;resetBtn.disabled=true;
 try{
  const {error}=await supabase.rpc('definir_prioridade_manual_revezamento',{
   p_plantao_id:draft.plantaoId,p_grupo:draft.group,p_ids:reset?[]:draft.items.map(x=>x.id)
  });
  if(error)throw error;
  manualRotationDraft=null;closeModal('manualRotationModal');
  await loadAll(selectedDate());
  setSync(reset?'Prioridade automática restaurada.':'Ordem temporária salva; cada retorno à base restaura o critério automático.','warn');
 }catch(e){alert('Erro ao salvar a ordem: '+(e.message||e))}
 finally{save.disabled=false;resetBtn.disabled=false}
}
async function clearManualOnReturn(oid,vid){
  const source=occurrences.find(o=>o.id===oid);
  if(source&&source.plantao_id!==currentPlantao?.id&&!handoffIncomingIds(currentPlantao).includes(oid))return;
 if(!currentPlantao)return;
 const people=new Set(occurrenceMembers(oid).map(x=>x.profissional_id).filter(Boolean));
 const ids=activeTeamRows().filter(m=>people.has(m.profissional_id)).map(m=>m.id);
 if(ids.length){
  const {error}=await supabase.from('prioridade_manual_revezamento').delete()
   .eq('plantao_id',currentPlantao.id).in('equipe_plantao_id',ids);
  if(error)console.warn('Prioridade manual de pessoa será invalidada pelo relógio de retorno.',error);
 }
 if(vid){
  const {error}=await supabase.from('prioridade_manual_revezamento').delete()
   .eq('plantao_id',currentPlantao.id).eq('viatura_id',vid);
  if(error)console.warn('Prioridade manual da viatura será invalidada pelo relógio de retorno.',error);
 }
}
function bindManualQueueButtons(root){
 root?.querySelectorAll('[data-manual-order]').forEach(b=>b.onclick=()=>openManualQueue(b.dataset.manualOrder));
}
// v59w: quem entra no plantão depois que o revezamento já começou (já houve
// acionamento neste plantão) e ainda não saiu vai para o começo da fila.
function rotationStartedAt(){
  const times=occurrences.filter(o=>o.plantao_id===currentPlantao?.id&&o.viatura_id)
    .map(o=>Date.parse(o.acionada_em||o.saida_em||'')).filter(Number.isFinite);
  return times.length?Math.min(...times):null;
}
function isLateJoiner(m){
  const start=rotationStartedAt(),joined=Date.parse(m?.entrou_em||'');
  return start!==null&&Number.isFinite(joined)&&joined>start&&!m.ultimo_retorno_em&&personOccurrenceCount(m)===0;
}
function priorityPeopleForRole(role,type,{rotationOnly=false}={}){
  const crit=currentRotationCriterion();
  const candidates=activeTeamRows()
    .filter(m=>memberEligibleForPriority(m,role,type))
    .filter(m=>!rotationOnly||isRotationMember(m)||!m.viatura_id);
  // Antes do primeiro atendimento deste grupo, respeita a sequência inicial
  // de escala (ordem_inicial, quando informada, ou horário de inclusão).
  // Após qualquer retorno, vale novamente tempo de base e ocorrências.
  const isFirstRound=candidates.length>0&&candidates.every(m=>
    personOccurrenceCount(m)===0&&!m.ultimo_retorno_em
  );
  return candidates.sort((a,b)=>{
      const oneTime=compareManualRank(manualRankMember(a,role,type),manualRankMember(b,role,type));
      if(oneTime)return oneTime;
      // Descanso reduz a prioridade automática; seleção manual continua possível.
      const ar=personEffortRestMinutes(a),br=personEffortRestMinutes(b);
      if(Boolean(ar)!==Boolean(br))return ar?1:-1;
      const al=isLateJoiner(a),bl=isLateJoiner(b);
      if(al!==bl)return al?-1:1;
      if(al&&bl){const d=Date.parse(a.entrou_em)-Date.parse(b.entrou_em);if(d)return d;}
      if(isFirstRound){
        const ar=Number(a.ordem_inicial),br=Number(b.ordem_inicial);
        if(a.ordem_inicial!=null&&b.ordem_inicial!=null&&Number.isFinite(ar)&&Number.isFinite(br)&&ar!==br)
          return ar-br;
        const at=new Date(a.entrou_em||currentPlantao?.iniciado_em||0).getTime();
        const bt=new Date(b.entrou_em||currentPlantao?.iniciado_em||0).getTime();
        if(Number.isFinite(at)&&Number.isFinite(bt)&&at!==bt)return at-bt;
      }
      // Bônus pequeno e limitado a 1-2 atendimentos desde a programação.
      // Quem está realmente à frente por tempo/ocorrências mantém vantagem.
      const ab=personBaseMinutes(a,type)+earlyExitPriorityBonus(a).base;
      const bb=personBaseMinutes(b,type)+earlyExitPriorityBonus(b).base;
      const ao=personWeightedCount(a)-earlyExitPriorityBonus(a).occ;
      const bo=personWeightedCount(b)-earlyExitPriorityBonus(b).occ;
      if(crit==='occurrences'){
        if(ao!==bo)return ao-bo;
        if(ab!==bb)return bb-ab;
      }else{
        if(ab!==bb)return bb-ab;
        if(ao!==bo)return ao-bo;
      }
      return Number(a.ordem_inicial||999)-Number(b.ordem_inicial||999) ||
        String(displayName(a.profissionais)).localeCompare(String(displayName(b.profissionais)),'pt-BR');
    });
}
function priorityMetricText(m,type){
  const rest=personEffortRestMinutes(m);
  return fmtMinutes(personBaseMinutes(m,type))+' base • '+personOccurrenceCount(m)+' ocorr. reais • '+
    personWeightedCount(m)+' pontos'+(rest?' • descanso sugerido '+rest+' min':'');
}
function priorityReasonText(m,type){
  return currentRotationCriterion()==='occurrences'
    ? 'Menor pontuação ponderada; empate decidido pelo maior tempo na base.'
    : 'Maior tempo na base; empate decidido pelo menor nº de ocorrências.';
}
function rotationPersonCard(title,role,type){
  const fila=priorityPeopleForRole(role,type);
  const first=fila[0];
  let html='<div class="priority-card"><div class="priority-card-title"><span>'+esc(title)+'</span><small>'+fila.length+' disponível(is)</small></div>';
  if(first){
    html+='<div class="priority-next"><b>'+esc(displayName(first.profissionais)||first.nome_snapshot||'—')+'</b>'+
      '<span>DA VEZ</span>'+
      '<div class="priority-assignment">'+esc(assignmentPriorityLabel(first,type))+'</div>'+
      '<div class="priority-next-meta"><span class="priority-pill">'+esc(fmtMinutes(personBaseMinutes(first,type)))+' na base</span><span class="priority-pill">'+personOccurrenceCount(first)+' ocorrência(s) reais / '+personWeightedCount(first)+' ponto(s)</span></div>'+
      '<div class="priority-reason">'+esc(priorityReasonText(first,type))+'</div></div>';
    if(fila.length>1){
      html+=fila.slice(1).map((m,i)=>'<div class="priority-line"><div class="priority-line-main"><b>'+(i+2)+'. '+esc(displayName(m.profissionais)||m.nome_snapshot||'—')+'</b><small>'+esc(assignmentPriorityLabel(m,type))+'</small></div><div class="priority-line-metric">'+esc(priorityMetricText(m,type))+'</div></div>').join('');
    }
  }else{
    html+='<div class="priority-empty">Nenhum profissional disponível para esta fila neste momento.</div>';
  }
  return html+'</div>';
}
function doctorCandidateForVehicle(v,used=new Set()){
  const exact=activeTeamRows().filter(m=>
    teamRoleKey(m)==='doctor'&&!memberIsBusy(m)&&!isRotationMember(m)&&m.viatura_id===v.id
  );
  if(exact.length)return exact.find(m=>!used.has(m.profissional_id))||null;
  return activeTeamRows().filter(m=>
    teamRoleKey(m)==='doctor'&&!memberIsBusy(m)&&
    (!m.viatura_id||isRotationMember(m))&&!used.has(m.profissional_id)
  ).sort((a,b)=>personBaseMinutes(b,'USA')-personBaseMinutes(a,'USA'))[0]||null;
}
function dispatchCandidateForVehicleRole(v,role,used=new Set()){
  const type=vehicleType(v).includes('USA')?'USA':vehicleType(v).includes('USB')?'USB':'';
  if(!type)return null;
  const exact=activeTeamRows().filter(m=>
    teamRoleKey(m)===role&&!memberIsBusy(m)&&!isRotationMember(m)&&m.viatura_id===v.id
  );
  const exactPick=exact.find(m=>!used.has(m.profissional_id));
  if(exactPick)return exactPick;
  if(role==='doctor')return doctorCandidateForVehicle(v,used);
  return priorityPeopleForRole(role,type,{rotationOnly:true}).find(m=>!used.has(m.profissional_id))||null;
}
/* Fila de VIATURAS: somente unidades com guarnição fixa completa.
   Profissionais compartilhados são ordenados na fila de PESSOAS e
   a viatura é escolhida pelo operador no acionamento. */
function fixedCrewForVehicleRotation(v){
  if(!vehicleAvailableForRotation(v))return null;
  const fixed=vehicleMembers(v).filter(m=>!isRotationMember(m)&&!memberIsBusy(m));
  const required=requiredDispatchRoles(v);
  if(!required.length||!required.every(role=>crewHasRole(fixed,role)))return null;
  const driver=fixed.find(m=>teamRoleKey(m)==='driver')||null;
  const nurse=fixed.find(m=>teamRoleKey(m)==='nurse')||null;
  const tech=fixed.find(m=>teamRoleKey(m)==='tech'||(
    teamRoleKey(m)==='nurse'&&vehicleType(v).includes('USB')))||null;
  const doctor=fixed.find(m=>teamRoleKey(m)==='doctor')||null;
  return {v,driver,nurse,tech,doctor,complete:true,
    base:vehicleBaseMinutes(v),occ:vehicleOccurrenceCount(v),score:vehicleWeightedCount(v),rest:vehicleEffortRestMinutes(v)};
}
// partial: aceita USA com só parte da equipe fixa (ex.: condutor fixo e enfermeiro da fila).
function availableUsaTeams(partial=false){
  const crit=currentRotationCriterion();
  const eligible=vehicles.filter(v=>
    isAnapolisVehicle(v)&&vehicleType(v)==='USA'&&
    v.participa_revezamento!==false&&vehicleAvailableForRotation(v)
  ).map(v=>partial?fixedUsbCrewForVehicleRotation(v):fixedCrewForVehicleRotation(v)).filter(Boolean);
  // Antes da primeira ocorrência da frota deste tipo, USA 01 / 02 / 06
  // e USB 01 / 02 / 03 ... ficam na sequência dos prefixos.
  const firstRound=eligible.length>0&&eligible.every(x=>x.occ===0&&!latestReturnForVehicle(x.v));
  return eligible.sort((a,b)=>{
    const oneTime=compareManualRank(manualRankVehicle(a.v),manualRankVehicle(b.v));
    if(oneTime)return oneTime;
    if(Boolean(a.rest)!==Boolean(b.rest))return a.rest?1:-1;
    if(firstRound)return String(a.v.nome||a.v.codigo).localeCompare(
      String(b.v.nome||b.v.codigo),'pt-BR',{numeric:true});
    if(crit==='occurrences'){
      if(a.score!==b.score)return a.score-b.score;
      if(a.base!==b.base)return b.base-a.base;
    }else{
      if(a.base!==b.base)return b.base-a.base;
      if(a.score!==b.score)return a.score-b.score;
    }
    return String(a.v.nome).localeCompare(String(b.v.nome),'pt-BR');
  });
}
function usaTeamRotationCard(){
  const fila=availableUsaTeams(),first=fila[0];
  let html='<div class="priority-card vehicle-priority"><div class="priority-card-title"><span>USA — Equipe / viatura da vez</span><small>'+fila.length+' completa(s)</small></div>';
  if(first){
    html+='<div class="priority-next"><b>'+esc(first.v.nome||first.v.codigo)+'</b><span>USA DA VEZ</span>'+
      '<div class="priority-assignment">Condutor '+esc(displayName(first.driver.profissionais))+' • Enfermeiro '+esc(displayName(first.nurse.profissionais))+' • Médico '+(first.doctor?esc(displayName(first.doctor.profissionais)):'não escalado (opcional)')+'</div>'+
      '<div class="priority-next-meta"><span class="priority-pill">'+esc(fmtMinutes(first.base))+' na base</span><span class="priority-pill">'+first.occ+' ocorrência(s) reais / '+first.score+' pontos</span></div>'+
      '<div class="priority-reason">'+(currentRotationCriterion()==='occurrences'?'Menor pontuação ponderada; empate pelo maior tempo na base.':'Maior tempo na base; empate pelo menor nº de ocorrências.')+'</div></div>';
    html+=fila.slice(1,5).map((x,i)=>'<div class="priority-line"><div class="priority-line-main"><b>'+(i+2)+'. '+esc(x.v.nome||x.v.codigo)+'</b><small>Equipe completa disponível</small></div><div class="priority-line-metric">'+esc(fmtMinutes(x.base))+' • '+x.occ+' oc.</div></div>').join('');
  }else{
    html+='<div class="priority-empty">Nenhuma USA está na base com equipe completa disponível neste momento.</div>';
  }
  return html+'</div>';
}
function usbRotationPairs(){
  const scaleOrder=(a,b)=>String(a.entrou_em||'').localeCompare(String(b.entrou_em||''))||
    String(a.id).localeCompare(String(b.id));
  const drivers=rotationMembersForDisplay('driver','USB').sort(scaleOrder);
  const techs=rotationMembersForDisplay('tech','USB').sort(scaleOrder);
  if(!drivers.length||drivers.length!==techs.length)return [];
  // v59: quem estava junto na mesma viatura antes do revezamento continua
  // formando a mesma dupla ([ANTES-REV]); os demais seguem a ordem de escala.
  const prevId=m=>{const marks=[...String(m.observacao||'').matchAll(/\[ANTES-REV:([0-9a-f-]{36})\]/gi)];return marks.length?marks[marks.length-1][1]:null;};
  const pairs=[],freeTechs=[...techs];
  const loose=[];
  for(const driver of drivers){
    const id=prevId(driver);
    const i=id?freeTechs.findIndex(t=>prevId(t)===id):-1;
    if(i>=0)pairs.push({driver,tech:freeTechs.splice(i,1)[0]});
    else loose.push(driver);
  }
  loose.forEach((driver,index)=>pairs.push({driver,tech:freeTechs[index]}));
  return pairs.filter(p=>p.tech);
}
function usbPairsForVehicle(v){
  if(!v||!isAnapolisVehicle(v)||vehicleType(v)!=='USB'||vehicleMembers(v).length)return [];
  return usbRotationPairs();
}
function usbPairKey({driver,tech}){
  return driver.id+":"+tech.id;
}
function usbPairAvailable({driver,tech}){
  return [driver,tech].every(m=>!memberIsBusy(m)&&!earlyExitStatus(m)?.cutoff);
}
function usbAvailablePairs(pairs){
  const driverOrder=priorityPeopleForRole('driver','USB',{rotationOnly:true});
  const ranks=new Map(driverOrder.map((m,index)=>[m.id,index]));
  return pairs.filter(usbPairAvailable).sort((a,b)=>{
    const ar=Math.max(personEffortRestMinutes(a.driver),personEffortRestMinutes(a.tech));
    const br=Math.max(personEffortRestMinutes(b.driver),personEffortRestMinutes(b.tech));
    if(Boolean(ar)!==Boolean(br))return ar?1:-1;
    return (ranks.get(a.driver.id)??Infinity)-(ranks.get(b.driver.id)??Infinity);
  });
}
function automaticDispatchCrew(v){
  const type=vehicleType(v);
  const fixed=vehicleMembers(v).filter(m=>!isRotationMember(m)&&!memberIsBusy(m));
  if(type.includes('MOTO'))return fixed;
  const pairs=usbPairsForVehicle(v);
  if(pairs.length){
    const pair=usbAvailablePairs(pairs)[0];
    return pair?[pair.driver,pair.tech]:[];
  }
  const roles=type.includes('USA')?['driver','nurse','doctor']:type.includes('USB')?['driver','tech']:[];
  const used=new Set();
  const crew=[];
  roles.forEach(role=>{
    const existing=fixed.find(m=>teamRoleKey(m)===role || (role==='tech'&&teamRoleKey(m)==='nurse'));
    const pick=existing||dispatchCandidateForVehicleRole(v,role,used);
    if(pick&&!used.has(pick.profissional_id)){crew.push(pick);used.add(pick.profissional_id)}
  });
  fixed.forEach(m=>{if(!used.has(m.profissional_id)){crew.push(m);used.add(m.profissional_id)}});
  return crew;
}
/* ---------- Painel lateral de prioridade: somente filas reais ---------- */
/* USB: pelo menos um técnico/enfermeiro OU condutor fixo é suficiente
   para aparecer na fila de prefixos. Sem fixo, só filas de profissionais. */
function fixedUsbCrewForVehicleRotation(v){
  if(!vehicleAvailableForRotation(v))return null;
  const fixed=vehicleMembers(v).filter(m=>!isRotationMember(m)&&!memberIsBusy(m));
  const driver=fixed.find(m=>teamRoleKey(m)==='driver')||null;
  const tech=fixed.find(m=>['tech','nurse'].includes(teamRoleKey(m)))||null;
  if(!driver&&!tech)return null;
  return {v,driver,tech,nurse:null,doctor:null,
    complete:requiredDispatchRoles(v).every(role=>crewHasRole(fixed,role)),
    base:vehicleBaseMinutes(v),occ:vehicleOccurrenceCount(v),score:vehicleWeightedCount(v),rest:vehicleEffortRestMinutes(v)};
}
function availableUsbTeams(){
  const crit=currentRotationCriterion();
  const eligible=vehicles.filter(v=>
    isAnapolisVehicle(v)&&vehicleType(v)==='USB'&&
    v.participa_revezamento!==false&&vehicleAvailableForRotation(v)
  ).map(fixedUsbCrewForVehicleRotation).filter(Boolean);
  // Antes da primeira ocorrência da frota deste tipo, USA 01 / 02 / 06
  // e USB 01 / 02 / 03 ... ficam na sequência dos prefixos.
  const firstRound=eligible.length>0&&eligible.every(x=>x.occ===0&&!latestReturnForVehicle(x.v));
  return eligible.sort((a,b)=>{
    const oneTime=compareManualRank(manualRankVehicle(a.v),manualRankVehicle(b.v));
    if(oneTime)return oneTime;
    if(Boolean(a.rest)!==Boolean(b.rest))return a.rest?1:-1;
    if(firstRound)return String(a.v.nome||a.v.codigo).localeCompare(
      String(b.v.nome||b.v.codigo),'pt-BR',{numeric:true});
    if(crit==='occurrences'){
      if(a.score!==b.score)return a.score-b.score;
      if(a.base!==b.base)return b.base-a.base;
    }else{
      if(a.base!==b.base)return b.base-a.base;
      if(a.score!==b.score)return a.score-b.score;
    }
    return String(a.v.nome||a.v.codigo).localeCompare(String(b.v.nome||b.v.codigo),'pt-BR',{numeric:true});
  });
}
function rotationMembersForDisplay(role,type,rows=activeTeamRows()){
  return rows.filter(m=>
    isRotationMember(m)&&
    (teamRoleKey(m)===role||(role==='tech'&&type==='USB'&&teamRoleKey(m)==='nurse'&&
      norm(m.grupo_revezamento).includes('USB_TECNICO')))&&
    (role!=='driver'||driverRotationAllowsMember(m,type))
  );
}
function priorityPersonName(m){
  return m?.profissionais?displayName(m.profissionais):(m?.nome_snapshot||'—');
}
function rotationWaitMetrics(base,count,score=count,rest=0){
  const time=base>=0?fmtMinutes(base)+' na base':'Tempo de base indisponível';
  return '<small class="rotation-wait-metrics">'+esc(time)+' · '+esc(count)+' '+
    (count===1?'ocorrência real':'ocorrências reais')+
    (score!==count?' · '+esc(score)+' pontos':'')+
    (rest>0?' · DESCANSO '+rest+' min':'')+'</small>';
}
function compactRotationQueue(role,type,label){
  const members=rotationMembersForDisplay(role,type),late=rotationMembersForDisplay(role,type,previstoRows());
  if(!members.length&&!late.length)return '';
  // A ordenação permanece a mesma usada para escolher profissionais no despacho.
  const available=priorityPeopleForRole(role,type,{rotationOnly:true})
    .filter(m=>isRotationMember(m));
  const busy=members.filter(m=>!available.includes(m));
  const group=type+'_'+(role==='driver'?'DRIVER':role==='tech'?'TECH':'NURSE');
  const hasManual=available.some(m=>manualRankMember(m,role,type)!==null);
  const roleClass=role==='driver'?'role-driver':role==='nurse'?'role-nurse':'role-tech';
  const metrics=m=>rotationWaitMetrics(personBaseMinutes(m,type),personOccurrenceCount(m),personWeightedCount(m),personEffortRestMinutes(m))+
    (isLateJoiner(m)?'<small class="late-joiner-note">ENTROU AGORA</small>':'')+
    (earlyExitStatus(m)?'<small class="early-exit-queue-note">'+esc(earlyExitStatusLabel(m))+'</small>':'');
  const exit=m=>isOperator()?'<button type="button" class="early-exit-mini" data-schedule-exit="'+esc(m.id)+'">'+(earlyExitStatus(m)?'SAÍDA '+esc(earlyExitTimeLabel(m)):'SAÍDA')+'</button>':'';
  return '<div class="rotation-people-card '+roleClass+'">'+
    '<div class="rotation-role-band"><span>'+esc(label.toUpperCase())+'</span><em>'+available.length+(available.length===1?' livre':' livres')+(hasManual?' • ordem manual':'')+'</em>'+
    (isOperator()&&available.length>1?'<button type="button" class="manual-order-btn" data-manual-order="'+group+'" aria-label="Personalizar a fila de '+esc(label)+'">↕ ORDEM</button>':'')+'</div>'+
    (available.length?'<div class="rotation-person-next"><span class="rotation-next-tag">DA VEZ</span><strong>'+esc(priorityPersonName(available[0]))+'</strong>'+metrics(available[0])+exit(available[0])+'</div>'
      :'<p class="rotation-none-free">SEM '+(ROLE_SHORT[role]||'PROFISSIONAL')+' LIVRE</p>')+
    '<div class="rotation-person-order">'+
      available.slice(1).map((m,i)=>'<div class="rotation-person-row"><span>'+(i+2)+'.</span><div class="rotation-wait-person"><b>'+esc(priorityPersonName(m))+'</b>'+metrics(m)+'</div>'+exit(m)+'</div>').join('')+
      busy.map(m=>'<div class="rotation-person-row is-busy"><span>–</span><div class="rotation-wait-person"><b>'+esc(priorityPersonName(m))+'</b></div><em>'+(memberIsBusy(m)?'EM OCORRÊNCIA':earlyExitStatus(m)?'SAÍDA '+esc(earlyExitTimeLabel(m)):'INDISPONÍVEL')+'</em></div>').join('')+
      late.map(m=>'<div class="rotation-person-row is-late"><span>–</span><div class="rotation-wait-person"><b>'+esc(priorityPersonName(m))+'</b><small class="crew-late-tag">AINDA NÃO CHEGOU</small></div>'+
        (isOperator()?'<button type="button" class="crew-arrived-btn" data-arrived="'+esc(m.id)+'">✓ CHEGOU</button>':'')+'</div>').join('')+
    '</div></div>';
}
function usbPairedRotationPanel(pairs){
  const available=usbAvailablePairs(pairs);
  const ordered=[...available,...pairs.filter(pair=>!available.includes(pair))];
  return '<section class="rotation-panel-group rotation-panel-usb">'+
    '<div class="rotation-panel-heading"><b>USB</b><span>DUPLAS FIXAS</span></div>'+
    '<div class="rotation-people-card">'+ordered.map((pair,index)=>
      '<div class="rotation-person-row"><div class="rotation-wait-person"><b>'+
      esc(priorityPersonName(pair.driver))+' / '+esc(priorityPersonName(pair.tech))+'</b>'+
      '<small>'+(available.includes(pair)?(index===0?'DUPLA DA VEZ':'DISPONÍVEL'):'INDISPONÍVEL')+'</small>'+
      rotationWaitMetrics(Math.min(personBaseMinutes(pair.driver,'USB'),personBaseMinutes(pair.tech,'USB')),
        usbPairOccurrenceCount(pair))+
      '</div></div>').join('')+'</div></section>';
}
function usbPairOccurrenceCount({driver,tech}){
  const driverOccurrences=new Set(occurrenceTeam.filter(m=>m.profissional_id===driver.profissional_id)
    .map(m=>m.ocorrencia_id));
  const together=new Set(occurrenceTeam.filter(m=>m.profissional_id===tech.profissional_id&&
    driverOccurrences.has(m.ocorrencia_id)).map(m=>m.ocorrencia_id));
  return occurrences.filter(o=>together.has(o.id)&&norm(o.status)==='FINALIZADA').length;
}
/* v76: equipe fixa também reveza, por viatura. Mostra a ordem das viaturas aptas (mesma ordem
   já usada no sistema: critério do revezamento, descanso e ordem manual) e quem está em cada uma. */
function fixedVehicleQueue(type){
  const teams=(type==='USA'?availableUsaTeams(true):availableUsbTeams()).filter(x=>isQrvReady(x.v));
  const out=vehicles.filter(v=>isAnapolisVehicle(v)&&vehicleType(v)===type&&v.participa_revezamento!==false&&
    ['occurrence','returning'].includes(statusInfo(v).key))
    .sort((a,b)=>String(a.nome).localeCompare(String(b.nome),'pt-BR',{numeric:true}));
  if(!teams.length&&!out.length)return '';
  const name=v=>esc(v.nome||v.codigo);
  const crew=x=>'<small class="rotation-vehicle-crew">'+[x.driver,x.nurse||x.tech].filter(Boolean).map(m=>esc(priorityPersonName(m))).join(' / ')+'</small>';
  const metrics=x=>rotationWaitMetrics(x.base,x.occ,x.score,x.rest);
  const manual=teams.some(x=>manualRankVehicle(x.v)!==null),first=teams[0];
  return '<div class="rotation-people-card role-driver rotation-vehicles-card">'+
    '<div class="rotation-role-band"><span>VIATURAS</span><em>'+teams.length+(teams.length===1?' livre':' livres')+(manual?' • ordem manual':'')+'</em>'+
    (isOperator()&&teams.length>1?'<button type="button" class="manual-order-btn" data-manual-order="'+type+'_VIATURA" aria-label="Personalizar a ordem das '+type+'">↕ ORDEM</button>':'')+'</div>'+
    (first?'<div class="rotation-person-next"><span class="rotation-next-tag">DA VEZ</span><strong>'+name(first.v)+'</strong>'+crew(first)+metrics(first)+'</div>'
      :'<p class="rotation-none-free">SEM '+type+' LIVRE</p>')+
    '<div class="rotation-person-order">'+
      teams.slice(1).map((x,i)=>'<div class="rotation-person-row"><span>'+(i+2)+'.</span><div class="rotation-wait-person"><b>'+name(x.v)+'</b>'+crew(x)+metrics(x)+'</div></div>').join('')+
      out.map(v=>'<div class="rotation-person-row is-busy"><span>–</span><div class="rotation-wait-person"><b>'+name(v)+'</b></div><em>'+esc(statusInfo(v).label)+'</em></div>').join('')+
    '</div></div>';
}
/* v67: com revezamento de pessoas mostra só quem reveza; v76: com equipe fixa mostra a fila das viaturas. */
function rotationPanelWrap(type,hasRotation,content){
  return '<section data-rotation-panel="'+type+'" class="rotation-panel-group rotation-panel-'+type.toLowerCase()+(hasRotation?' has-rotation':' no-rotation')+'">'+
    '<div class="rotation-panel-heading rotation-panel-toggle"><b class="rotation-type-chip">'+type+'</b>'+
      '<span class="rotation-mode-tag">'+(hasRotation?'EM REVEZAMENTO':'EQUIPE FIXA')+'</span></div>'+
    (content?'<div class="rotation-panel-content">'+content+'</div>':'')+'</section>';
}
function rotationPanelGroup(type){
  if(type==='USB'){
    const pairs=usbRotationPairs();
    if(pairs.length&&!availableUsbTeams().length)return usbPairedRotationPanel(pairs);
  }
  const roles=type==='USA'
    ? [['driver','Condutores'],['nurse','Enfermeiros']]
    : [['driver','Condutores'],['tech','Técnicos / Enfermeiros']];
  const queues=roles.map(([role,title])=>compactRotationQueue(role,type,title));
  const hasRotation=roles.some(([role])=>rotationMembersForDisplay(role,type).length+rotationMembersForDisplay(role,type,previstoRows()).length>0);
  // v77: USA com equipe mista mostra a ordem das viaturas e, abaixo, a fila de quem reveza.
  const someFixed=type==='USA'&&activeTeamRows().some(m=>{
    const v=vehicleById(m.viatura_id);
    return v&&isAnapolisVehicle(v)&&vehicleType(v)==='USA'&&!isRotationMember(m)&&['driver','nurse'].includes(teamRoleKey(m));
  });
  return rotationPanelWrap(type,hasRotation,(!hasRotation||someFixed?fixedVehicleQueue(type):'')+(hasRotation?queues.join(''):''));
}
function renderRotation(){
  const root=$('#priority');
  if(!root)return;
  // Renderiza USA e USB independentemente: um erro numa das filas jamais
  // deve apagar a outra, nem deixar o quadro operacional inteiro vazio.
  try{
    const sections=['USA','USB'].map(type=>{
      try{return rotationPanelGroup(type)}
      catch(e){
        console.error('Falha ao apresentar o revezamento '+type,e);
        return '<section class="rotation-panel-group rotation-panel-'+type.toLowerCase()+'">'+
          '<div class="rotation-panel-heading"><b>'+type+'</b></div>'+
          '<p class="rotation-render-error">Não foi possível calcular esta fila. Confira a escala antes do acionamento e atualize o painel.</p></section>';
      }
    });
    let exitSummary='';
    try{exitSummary=earlyExitSummaryHtml()}
    catch(e){console.error('Falha no resumo de saída antecipada',e)}
    const pool=$('#poolSwitchBox');if(pool)pool.innerHTML=driversPoolBoxHtml();
    root.innerHTML=exitSummary+sections.join('');
    bindEarlyExitButtons(root);
    bindManualQueueButtons(root);
  }catch(e){
    console.error('Falha geral ao renderizar as próximas viaturas',e);
    root.innerHTML='<p class="rotation-render-error">Painel de revezamento indisponível. Não utilize esta indicação para empenho sem conferir a escala e a equipe.</p>';
  }
}

/* Valores rodoviários de referência do estudo da SES/GO para a Região Pireneus.
   Estudo histórico: NÃO são tempos de atendimento, GPS ou trânsito atual.
   Jaranápolis não consta da matriz e depende de conferência externa da rota. */
const REGIONAL_COVERAGE_CITY={
  ABADIANIA:{label:'Abadiânia',map:'Abadiânia, Goiás, Brasil'},
  ALEXANIA:{label:'Alexânia',map:'Alexânia, Goiás, Brasil'},
  ANAPOLIS:{label:'Anápolis',map:'Anápolis, Goiás, Brasil'},
  COCALZINHO:{label:'Cocalzinho de Goiás',map:'Cocalzinho de Goiás, Goiás, Brasil'},
  CORUMBA:{label:'Corumbá de Goiás',map:'Corumbá de Goiás, Goiás, Brasil'},
  GOIANAPOLIS:{label:'Goianápolis',map:'Goianápolis, Goiás, Brasil'},
  JARANAPOLIS:{label:'Jaranápolis',map:'Jaranápolis, Pirenópolis, Goiás, Brasil'},
  PIRENOPOLIS:{label:'Pirenópolis',map:'Pirenópolis, Goiás, Brasil'},
  TEREZOPOLIS:{label:'Terezópolis de Goiás',map:'Terezópolis de Goiás, Goiás, Brasil'}
};
const REGIONAL_ROAD_KM={"ABADIANIA":{"ALEXANIA":30,"ANAPOLIS":36,"COCALZINHO":63,"CORUMBA":43,"GOIANAPOLIS":55,"PIRENOPOLIS":53,"TEREZOPOLIS":57},"ALEXANIA":{"ANAPOLIS":66,"COCALZINHO":64,"CORUMBA":45,"GOIANAPOLIS":85,"PIRENOPOLIS":66,"TEREZOPOLIS":87},"ANAPOLIS":{"COCALZINHO":73,"CORUMBA":53,"GOIANAPOLIS":25,"PIRENOPOLIS":63,"TEREZOPOLIS":27},"COCALZINHO":{"CORUMBA":21,"GOIANAPOLIS":99,"PIRENOPOLIS":41,"TEREZOPOLIS":101},"CORUMBA":{"GOIANAPOLIS":79,"PIRENOPOLIS":20,"TEREZOPOLIS":81},"GOIANAPOLIS":{"PIRENOPOLIS":89,"TEREZOPOLIS":17},"PIRENOPOLIS":{"TEREZOPOLIS":91}};
let regionalCoverageTarget='';
let regionalCoverageType='USB';
let regionalCoverageMode='SAMU';
let cbmCoverageCity='Anápolis';
let cbmData=null,cbmLoading=null,cbmLoadFailed=false;
function coverageModeTabs(){
  const tab=(v,l)=>'<button type="button" role="tab" aria-selected="'+(regionalCoverageMode===v)+'" class="coverage-mode-btn'+(regionalCoverageMode===v?' active':'')+'" data-coverage-mode="'+v+'">'+l+'</button>';
  return '<div class="coverage-mode-tabs" role="tablist" aria-label="Tipo de consulta">'+tab('SAMU','SAMU • BASES')+tab('CBM','BOMBEIROS • CBMGO')+'</div>';
}
function bindCoverageModeTabs(panel){
  panel.querySelectorAll('[data-coverage-mode]').forEach(b=>b.onclick=()=>{regionalCoverageMode=b.dataset.coverageMode;renderRegionalCoverage();
    panel.querySelector('[data-coverage-mode="'+regionalCoverageMode+'"]')?.focus();});
}
function cbmKm(a,b){
  const R=6371,r=x=>x*Math.PI/180,dLat=r(b[0]-a[0]),dLon=r(b[1]-a[1]);
  const h=Math.sin(dLat/2)**2+Math.cos(r(a[0]))*Math.cos(r(b[0]))*Math.sin(dLon/2)**2;
  return 2*R*Math.asin(Math.sqrt(h));
}
// v64d: rótulos curtos e o principal destacado (LIGAR PRIMEIRO).
const CBM_ROT=[[/^193 chave$/i,'Principal'],[/^193 busca$/i,'Busca'],[/^193 COB/i,'COB'],[/^193$/,'Linha'],[/^Comandante/i,'Comando'],[/^Subcomandante/i,'Subcomando'],[/^SAD/i,'Administrativo'],[/SAT|vistoria|projetos/i,'Vistoria'],[/^Rádio-operador/i,'Rádio COB']];
const cbmKmText=km=>km<1?'na cidade':'≈ '+Math.round(km)+' km';
function cbmShortLabel(r){const t=String(r||'').trim();const m=CBM_ROT.find(([re])=>re.test(t));return m?m[1]:t;}
function cbmPhoneHtml(p,main=false){
  const digits=String(p.numero||'').replace(/\D/g,'');
  const flag=p.confianca==='nao_confirmado'?'<span class="cbm-flag">não confirmado</span>':p.confianca==='terceiros'?'<span class="cbm-flag">fonte não oficial</span>':'';
  const wa=p.whatsapp?'<a class="cbm-wa" target="_blank" rel="noopener noreferrer" href="https://wa.me/55'+digits+'" aria-label="WhatsApp '+esc(p.numero)+'">WhatsApp</a>':'';
  const rot=main?'LIGAR PRIMEIRO':cbmShortLabel(p.rotulo);
  return '<li class="cbm-phone '+esc(p.tipo)+(main?' main':'')+'"><a class="cbm-tel" href="tel:+55'+digits+'" title="'+esc(p.rotulo||'')+'">'+
    '<span aria-hidden="true">📞</span> <b>'+esc(p.numero)+'</b>'+(rot?'<small>'+esc(rot)+'</small>':'')+'</a>'+wa+flag+'</li>';
}
function cbmMainFirst(list){
  const i=list.findIndex(p=>/^193 chave$/i.test(String(p.rotulo||'').trim()));
  return i>0?[list[i],...list.slice(0,i),...list.slice(i+1)]:list;
}
function cbmUnitHtml(u,kind,km){
  const all=u.telefones||[];
  const op=cbmMainFirst(all.filter(p=>p.tipo==='operacional'));
  const rest=all.filter(p=>p.tipo!=='operacional');
  const pai=!op.length&&u.paiId?cbmData.CBMGO_UNIDADES.find(x=>x.id===u.paiId):null;
  const paiOp=pai?cbmMainFirst((pai.telefones||[]).filter(p=>p.tipo==='operacional')).slice(0,2):[];
  const origin=u.coordAprox?(u.cidade+', Goiás, Brasil'):(u.lat+','+u.lon);
  const route='https://www.google.com/maps/dir/?api=1&origin='+encodeURIComponent(origin)+'&destination='+encodeURIComponent(cbmCoverageCity+', Goiás, Brasil')+'&travelmode=driving';
  const phones=list=>'<ul class="cbm-phones">'+list.map((p,i)=>cbmPhoneHtml(p,i===0)).join('')+'</ul>';
  const extra=op.slice(3).concat(rest);
  return '<article class="cbm-unit '+kind+'">'+
    '<div class="cbm-unit-head"><b>'+esc(u.nome)+'</b><span class="cbm-city">'+esc(u.cidade)+'</span>'+
      (kind==='ref'?'<span class="cbm-tag ref">ÁREA OFICIAL</span>':'')+
      (km!=null?'<span class="cbm-km">'+cbmKmText(km)+'</span>':'')+
      '<a class="cbm-route" target="_blank" rel="noopener noreferrer" href="'+route+'" aria-label="Rota no Maps até '+esc(cbmCoverageCity)+'">Rota ↗</a></div>'+
    (op.length?phones(op.slice(0,3))
      :paiOp.length?'<div class="cbm-pai">Sem linha própria • ligar no '+esc(pai.nome)+'</div>'+phones(paiOp)
      :'<div class="cbm-pai">Sem linha operacional • usar o COB</div>')+
    (extra.length?'<details class="cbm-more"><summary>Outros números ('+extra.length+')</summary><ul class="cbm-phones">'+extra.map(p=>cbmPhoneHtml(p)).join('')+'</ul></details>':'')+
  '</article>';
}
function renderCbmCoverage(panel){
  if(!cbmData){
    if(cbmLoadFailed&&!cbmLoading){
      // v64c: falhou ao carregar → mostra o aviso e só tenta de novo quando o operador tocar (sem repetir sozinho).
      panel.innerHTML=coverageModeTabs()+'<p class="coverage-empty">Não carregou a lista de quartéis. <button type="button" class="tg-resend-btn" id="cbmRetry">TENTAR DE NOVO</button></p>';
      bindCoverageModeTabs(panel);
      $('#cbmRetry').onclick=()=>{cbmLoadFailed=false;renderRegionalCoverage();};
      return;
    }
    panel.innerHTML=coverageModeTabs()+'<p class="coverage-empty">Carregando quartéis…</p>';bindCoverageModeTabs(panel);
    if(!cbmLoading){
      cbmLoading=import('./bombeiros-goias.js?v=20261130-offline-64').then(m=>{cbmData=m;}).catch(e=>{console.warn('bombeiros-goias',e);cbmLoadFailed=true;})
        .finally(()=>{cbmLoading=null;if(regionalCoverageMode==='CBM')renderRegionalCoverage();});
    }
    return;
  }
  // v64e: só as cidades em que o SAMU atua; cada uma já mostra o quartel que dá apoio.
  const coords=cbmData.GOIAS_MUNICIPIOS_COORD;
  const coordName=label=>Object.keys(coords).find(n=>norm(n)===norm(label))||label;
  const ours=['ANAPOLIS',...REGIONAL_ORDER].map(k=>coordName(REGIONAL_COVERAGE_CITY[k]?.label||k));
  if(!ours.includes(cbmCoverageCity))cbmCoverageCity=ours[0];
  const city=cbmCoverageCity;
  const plans=new Map(ours.map(c=>[c,cbmPlan(c)]));
  const {ref,near,kmOf}=plans.get(city);
  const cob=cbmData.CBMGO_COB;
  const fonte=cbmData.CBMGO_FONTE;
  const first=p=>p.ref[0]?{u:p.ref[0],km:p.kmOf(p.ref[0])}:p.near[0]||null;
  const cityBtn=c=>{const f=first(plans.get(c));
    return '<button type="button" class="cbm-city-btn" data-cbm-city="'+esc(c)+'" aria-pressed="'+(c===city)+'">'+
      '<b>'+esc(c)+'</b><span>'+(f?esc(f.u.nome)+(f.km!=null?' • '+cbmKmText(f.km):''):'sem quartel')+'</span></button>';};
  panel.innerHTML=coverageModeTabs()+
    '<div class="coverage-header"><div><h3>Apoio do Corpo de Bombeiros</h3></div></div>'+
    '<div class="cbm-cities" role="group" aria-label="Cidade que precisa de apoio">'+ours.map(cityBtn).join('')+'</div>'+
    '<p class="cbm-summary" aria-live="polite"><b>'+esc(city)+'</b> → '+(ref.length
      ?'atendida por <b>'+esc(ref[0].nome)+'</b> • '+esc(ref[0].cidade)+(kmOf(ref[0])!=null?' • '+cbmKmText(kmOf(ref[0])):'')
      :near.length?'mais próximo: <b>'+esc(near[0].u.nome)+'</b> • '+cbmKmText(near[0].km):'sem quartel cadastrado')+'</p>'+
    '<div class="cbm-list">'+
      ref.map(u=>cbmUnitHtml(u,'ref',kmOf(u))).join('')+
      (near.length?'<div class="cbm-sub">Também podem apoiar</div>'+near.map(x=>cbmUnitHtml(x.u,'near',x.km)).join(''):'')+
      '<div class="cbm-sub">Se não atender</div>'+
      '<article class="cbm-unit cob"><div class="cbm-unit-head"><b>'+esc(cob.nome)+'</b><span class="cbm-city">Goiânia • 24 h</span></div>'+
        '<ul class="cbm-phones">'+cbmMainFirst((cob.telefones||[]).filter(p=>p.tipo==='operacional')).slice(0,3).map((p,i)=>cbmPhoneHtml(p,i===0)).join('')+'</ul></article>'+
    '</div>'+
    '<p class="coverage-source">Fonte: site oficial do CBMGO e Portaria 4700/2026, consulta em '+esc(String(fonte.atualizado||'').split('-').reverse().join('/'))+'. Números não testados. Distância em linha reta, não é rota.</p>';
  bindCoverageModeTabs(panel);
  panel.querySelectorAll('[data-cbm-city]').forEach(b=>b.onclick=()=>{
    cbmCoverageCity=b.dataset.cbmCity;renderRegionalCoverage(true);
    panel.querySelector('[data-cbm-city="'+CSS.escape(cbmCoverageCity)+'"]')?.focus();
  });
}
// Quartel da área oficial (BBM/CIBM primeiro) e os mais próximos de uma cidade.
function cbmPlan(city){
  const units=cbmData.CBMGO_UNIDADES.filter(u=>u.tipo!=='COB'&&u.tipo!=='ESPECIAL');
  // Distrito (ex.: Jaranápolis, de Pirenópolis) usa a unidade do município.
  const cityKey=({JARANAPOLIS:'PIRENOPOLIS'})[norm(city)]||norm(city);
  const here=cbmData.GOIAS_MUNICIPIOS_COORD[city];
  const kmOf=u=>here&&Number.isFinite(u.lat)?cbmKm(here,[u.lat,u.lon]):null;
  const rank=u=>(['BBM','CIBM'].includes(u.tipo)?0:1);
  const ref=units.filter(u=>(u.atende||[]).some(c=>norm(c)===cityKey)||(u.distritos||[]).some(d=>norm(String(d).split('(')[0])===norm(city)))
    .sort((a,b)=>rank(a)-rank(b)||(kmOf(a)??1e9)-(kmOf(b)??1e9)).slice(0,3);
  const near=here?units.filter(u=>!ref.includes(u)&&Number.isFinite(u.lat)).map(u=>({u,km:kmOf(u)})).sort((a,b)=>a.km-b.km).slice(0,3):[];
  return {ref,near,kmOf};
}

function coverageCityKey(name){
  const value=norm(name);
  if(value.includes('JARANAPOLIS'))return 'JARANAPOLIS';
  if(value.includes('COCALZINHO'))return 'COCALZINHO';
  if(value.includes('CORUMBA'))return 'CORUMBA';
  if(value.includes('GOIANAPOLIS'))return 'GOIANAPOLIS';
  if(value.includes('TEREZOPOLIS')||value.includes('TERESOPOLIS'))return 'TEREZOPOLIS';
  if(value.includes('PIRENOPOLIS'))return 'PIRENOPOLIS';
  if(value.includes('ABADIANIA'))return 'ABADIANIA';
  if(value.includes('ALEXANIA'))return 'ALEXANIA';
  if(value.includes('ANAPOLIS'))return 'ANAPOLIS';
  return null;
}
function coverageRoadKm(origin,destination){
  if(origin===destination)return 0;
  return REGIONAL_ROAD_KM[origin]?.[destination]??REGIONAL_ROAD_KM[destination]?.[origin]??null;
}
function coverageRouteUrl(origin,destination){
  const a=REGIONAL_COVERAGE_CITY[origin],b=REGIONAL_COVERAGE_CITY[destination];
  return 'https://www.google.com/maps/dir/?api=1&origin='+encodeURIComponent(a.map)+
    '&destination='+encodeURIComponent(b.map)+'&travelmode=driving';
}
function renderRegionalCoverage(force=false){
  const panel=$('#regionalCoverage');
  if(!panel)return;
  if(regionalCoverageMode==='CBM'){
    // Não redesenha sozinho enquanto o operador digita a cidade (o painel recarrega a cada 60 s).
    // v64d: escolher a cidade (force) redesenha mesmo com o cursor na caixa.
    if(!force&&panel.contains(document.activeElement)&&document.activeElement.id==='cbmCity'&&cbmData)return;
    return renderCbmCoverage(panel);
  }
  const regionalKeys=[...new Set(vehicles.filter(v=>!isAnapolisVehicle(v)).map(v=>coverageCityKey(v.bases?.nome)).filter(Boolean))];
  const cities=REGIONAL_ORDER.map(coverageCityKey).filter(k=>regionalKeys.includes(k));
  if(!cities.length){
    panel.innerHTML=coverageModeTabs()+'<div class="coverage-empty">Ainda não há bases descentralizadas carregadas para comparar.</div>';
    bindCoverageModeTabs(panel);
    return;
  }
  if(!cities.includes(regionalCoverageTarget))regionalCoverageTarget=cities[0];
  const destinations=cities.map(key=>'<option value="'+key+'"'+(key===regionalCoverageTarget?' selected':'')+'>'+esc(REGIONAL_COVERAGE_CITY[key].label)+'</option>').join('');
  const options=[
    {value:'USB',label:'USB (suporte básico)'},
    {value:'USA',label:'USA (suporte avançado)'},
    {value:'AMBOS',label:'USB ou USA (comparar cobertura)'}
  ];
  const types=options.map(x=>'<option value="'+x.value+'"'+(x.value===regionalCoverageType?' selected':'')+'>'+x.label+'</option>').join('');
  const candidateKeys=[...cities,'ANAPOLIS'].filter((key,i,arr)=>key!==regionalCoverageTarget&&arr.indexOf(key)===i);
  const candidates=candidateKeys.map(key=>{
    const sourceVehicles=vehicles.filter(v=>coverageCityKey(v.bases?.nome)===key&&
      (vehicleType(v).includes('USB')||vehicleType(v).includes('USA'))&&
      (regionalCoverageType==='AMBOS'||vehicleType(v).includes(regionalCoverageType)));
    const qrv=sourceVehicles.filter(v=>statusInfo(v).key==='base'&&!activeOccurrence(v));
    const ready=qrv.filter(v=>crewCompleteness(v).state==='complete');
    const state=ready.length?'ready':qrv.length?'verify':'busy';
    const display=ready.length?ready:qrv.length?qrv:sourceVehicles;
    const km=coverageRoadKm(key,regionalCoverageTarget);
    return {key,sourceVehicles,qrv,ready,state,display,km};
  }).filter(x=>x.sourceVehicles.length>0);
  const stateSort={ready:0,verify:1,busy:2};
  candidates.sort((a,b)=>stateSort[a.state]-stateSort[b.state]||
    (a.km===null?1:0)-(b.km===null?1:0)||
    (a.km??Infinity)-(b.km??Infinity)||
    REGIONAL_COVERAGE_CITY[a.key].label.localeCompare(REGIONAL_COVERAGE_CITY[b.key].label,'pt-BR'));
  const readyCount=candidates.filter(x=>x.state==='ready').length;
  const rows=candidates.map(x=>{
    const label=REGIONAL_COVERAGE_CITY[x.key].label;
    const summary=x.state==='ready'?'QRV informado • equipe mínima registrada':x.state==='verify'?'QRV informado • verificar guarnição':'Nenhuma viatura compatível marcada QRV';
    const units=x.display.map(v=>esc(v.nome||v.codigo||'Viatura')+' ('+esc(statusInfo(v).label)+')').join(' • ');
    const reference=x.km===null?'Distância não cadastrada':x.km+' km de referência rodoviária';
    return '<article class="coverage-option '+x.state+'">'+
      '<div class="coverage-option-head"><b>'+esc(label)+'</b><span class="coverage-status">'+summary+'</span></div>'+
      '<div class="coverage-option-body"><strong>'+reference+'</strong><small>'+units+'</small></div>'+
      '<a class="coverage-map-link" target="_blank" rel="noopener noreferrer" href="'+coverageRouteUrl(x.key,regionalCoverageTarget)+'">VER ROTA E TEMPO NO MAPS ↗</a>'+
    '</article>';
  }).join('');
  panel.innerHTML=coverageModeTabs()+
    '<div class="coverage-header"><div><h3>Guia de cobertura entre bases</h3>'+
    '<p>Consulte quais viaturas podem cobrir outra cidade e compare a distância rodoviária de referência. Confira o tempo estimado no Maps antes de decidir.</p></div>'+
    '<span class="coverage-counter">'+readyCount+' base(s) com QRV e equipe mínima</span></div>'+
    '<div class="coverage-filters"><label>Cidade que precisa de atendimento<select id="coverageTarget">'+destinations+'</select></label>'+
    '<label>Recurso definido pela regulação<select id="coverageType">'+types+'</select></label></div>'+
    '<p class="coverage-warning">Ordem por disponibilidade informada e distância de referência, <b>não por tempo real de chegada</b>. Confirmar posição da ambulância, equipe, viabilidade do deslocamento, rota e autorização do médico regulador. Distâncias entre centros de municípios; não representam o endereço da ocorrência.</p>'+
    '<div class="coverage-options">'+(rows||'<p class="coverage-empty">Não há viaturas do tipo selecionado nas demais bases cadastradas.</p>')+'</div>'+
    '<p class="coverage-source">Referências de quilômetros: matriz histórica de municípios da Região Pireneus (SES/GO). Jaranápolis não consta dessa matriz. O Maps permite consultar cada rota e o tempo estimado, sujeitos às condições atuais.</p>';
  $('#coverageTarget').onchange=e=>{regionalCoverageTarget=e.target.value;renderRegionalCoverage()};
  $('#coverageType').onchange=e=>{regionalCoverageType=e.target.value;renderRegionalCoverage()};
  bindCoverageModeTabs(panel);
}

function regionalOrderIndex(name){
  const i=REGIONAL_ORDER.indexOf(coverageCityKey(name));
  return i<0?99:i;
}
// Proximidade sequencial: a próxima base é sempre a mais próxima da anterior
// entre as ainda não listadas, pela matriz de distâncias de referência.
// Para Jaranápolis: Pirenópolis 35 km e Anápolis 44 km. Sem distância direta,
// o valor calculado é a soma de trechos cadastrados, marcado como estimativa.
function regionalConsecutiveDistance(a,b){
  if(!a||!b)return {km:null,estimated:true};
  if(a===b)return {km:0,estimated:false};
  const direct=coverageRoadKm(a,b);
  if(direct!==null)return {km:direct,estimated:false};
  if(a!=='JARANAPOLIS'&&b!=='JARANAPOLIS')return {km:null,estimated:true};
  const other=a==='JARANAPOLIS'?b:a;
  const via=[['PIRENOPOLIS',35],['ANAPOLIS',44]].map(([city,first])=>{
    const second=other===city?0:coverageRoadKm(city,other);
    return second===null?null:{km:first+second,estimated:other!==city};
  }).filter(Boolean).sort((x,y)=>x.km-y.km);
  return via[0]||{km:null,estimated:true};
}
function regionalNearestNeighborOrder(entries){
  const left=entries.map(([baseName,list])=>({baseName,list,key:coverageCityKey(baseName)}));
  if(!left.length)return [];
  const abadiania=left.findIndex(x=>x.key==='ABADIANIA');
  const start=abadiania>=0?abadiania:left.reduce((best,x,i)=>regionalOrderIndex(x.baseName)<regionalOrderIndex(left[best].baseName)?i:best,0);
  const first=left.splice(start,1)[0];
  const sorted=[{...first,kmFromPrevious:null,estimated:false}];
  while(left.length){
    const last=sorted[sorted.length-1];
    left.sort((a,b)=>(regionalConsecutiveDistance(last.key,a.key).km??Infinity)-
      (regionalConsecutiveDistance(last.key,b.key).km??Infinity)||
      regionalOrderIndex(a.baseName)-regionalOrderIndex(b.baseName)||
      a.baseName.localeCompare(b.baseName,'pt-BR'));
    const next=left.shift(),dist=regionalConsecutiveDistance(last.key,next.key);
    sorted.push({...next,kmFromPrevious:dist.km,estimated:dist.estimated});
  }
  return sorted;
}
function regionalVehicleHtml(v){
  // Reutiliza os mesmos cartões da frota de Anápolis: guarnição, ocorrência,
  // QTH, destino da vítima, retorno, edição e cores de situação permanecem
  // consistentes em todas as bases descentralizadas.
  return vehicleCardHtml(v);
}
function renderRegional(){
  const reg=vehicles.filter(v=>!isAnapolisVehicle(v));
  const sts=reg.map(statusInfo);
  $('#regionalOverview').innerHTML=[
    ['QRV',sts.filter(x=>x.key==='base').length],
    ['OCORRÊNCIA',sts.filter(x=>x.key==='occurrence').length],
    ['RETORNANDO',sts.filter(x=>x.key==='returning').length],
    ['BAIXADAS',sts.filter(x=>['asepsis','mechanical','noCrew','noStretcher'].includes(x.key)).length]
  ].map(x=>'<div class="sum"><span>'+x[0]+'</span><b>'+x[1]+'</b></div>').join('');

  const groups={};
  reg.forEach(v=>{const b=v.bases?.nome||'SEM BASE';(groups[b]??=[]).push(v)});
  $('#regionalGrid').innerHTML=regionalNearestNeighborOrder(Object.entries(groups))
    .map(({baseName,list,kmFromPrevious,estimated},index)=>{
      list.sort((a,b)=>(vehicleType(a).includes('USA')?1:2)-(vehicleType(b).includes('USA')?1:2)||String(a.nome).localeCompare(String(b.nome),'pt-BR'));
      const states=list.map(statusInfo);
      const label=states.some(x=>x.key==='occurrence')?'OCORRÊNCIA':states.some(x=>x.key==='returning')?'RETORNANDO':states.every(x=>x.key==='base')?'QRV':'ATENÇÃO';
      return '<article class="regional-card"><div class="regional-card-head"><div><div class="regional-name"><span class="regional-sequence" aria-label="Ordem '+(index+1)+'">'+(index+1)+'</span>'+esc(baseName)+'</div><div class="regional-sub">USA antes da USB • '+list.length+' viatura(s)</div>'+
        '<div class="regional-distance">'+(index===0?'INÍCIO DA SEQUÊNCIA':kmFromPrevious===null?'DISTÂNCIA NÃO CADASTRADA':
          (estimated?'≈ ':'')+kmFromPrevious+' km da base anterior'+(estimated?' • via trechos de referência':'') )+'</div></div><span class="regional-base-status">'+label+'</span></div><div class="regional-vehicles">'+list.map(regionalVehicleHtml).join('')+'</div></article>';
    }).join('');
  bindVehicleActions($('#regionalGrid'));
  renderRegionalCoverage();
  renderBaseDaySummary();
}

/* ---------- v64: Equipe do dia das bases (Telegram) ---------- */
let basePresence={plantao:null,rows:[],groups:[],at:0};
let baseScaleTimer=null,baseScaleSentSig=new Map();
function baseDaySlots(){
  // Vagas por base regional: USA = condutor/enfermeiro/médico; USB = condutor/técnico (enfermeiro vale).
  const reg=vehicles.filter(v=>!isAnapolisVehicle(v)&&v.base_id);
  const byBase=new Map();
  reg.forEach(v=>{
    const roles=expectedRoles(v)||[];
    const crew=vehicleMembers(v),used=new Set();
    const slots=roles.map(role=>{
      let m=crew.find(x=>!used.has(x.id)&&teamRoleKey(x)===role);
      if(!m&&role==='tech')m=crew.find(x=>!used.has(x.id)&&teamRoleKey(x)==='nurse');
      if(m)used.add(m.id);
      return {role,member:m||null};
    });
    const b=byBase.get(v.base_id)||{id:v.base_id,nome:v.bases?.nome||'BASE',vehicles:[]};
    b.vehicles.push({v,slots});byBase.set(v.base_id,b);
  });
  return [...byBase.values()].sort((a,b)=>a.nome.localeCompare(b.nome,'pt-BR'));
}
async function loadBasePresence(force=false){
  if(!currentPlantao)return basePresence;
  if(!force&&basePresence.plantao===currentPlantao.id&&Date.now()-basePresence.at<30000)return basePresence;
  const [p,g]=await Promise.all([
    remoteSupabase.from('presenca_base').select('id,base_id,profissional_id,funcao,viatura_id,equipe_plantao_id,status,motivo,criado_em').eq('plantao_id',currentPlantao.id).order('criado_em'),
    remoteSupabase.from('telegram_grupos_base').select('base_id,titulo,lembrete_plantao_id')
  ]);
  basePresence={plantao:currentPlantao.id,rows:p.error?[]:(p.data||[]),groups:g.error?[]:(g.data||[]),at:Date.now()};
  return basePresence;
}
function baseSlotState(m,v,hasGroup){
  if(!m)return 'miss';
  if(m.origem_escala==='TELEGRAM_BASE')return 'ok';
  const conf=basePresence.plantao===currentPlantao?.id&&basePresence.rows.some(r=>r.status==='ESCALADO'&&(r.equipe_plantao_id===m.id||(r.profissional_id===m.profissional_id&&r.viatura_id===v.id)));
  return conf?'ok':hasGroup?'pending':'central';
}
function renderBaseDaySummary(){
  const el=$('#baseDaySummary');if(!el)return;
  if(!currentPlantao){el.textContent='';return;}
  if(currentPlantao.escala_bases_enviada_em&&!baseScaleSentSig.has(currentPlantao.id)&&isOperator()){
    const id=currentPlantao.id;baseScaleSentSig.set(id,null);
    freshBaseScaleState().then(s=>{if(s)baseScaleSentSig.set(id,{sig:s.sig,at:s.plantao.escala_bases_enviada_em});else baseScaleSentSig.delete(id);}).catch(()=>baseScaleSentSig.delete(id));
  }
  const bases=baseDaySlots();
  const groups=new Set(basePresence.plantao===currentPlantao.id?basePresence.groups.map(g=>g.base_id):[]);
  const states=bases.flatMap(b=>b.vehicles.flatMap(x=>x.slots.map(s=>baseSlotState(s.member,x.v,groups.has(b.id)))));
  const n=k=>states.filter(s=>s===k).length;
  const conferir=basePresence.plantao===currentPlantao.id?basePresence.rows.filter(r=>r.status==='CONFERIR').length:0;
  el.innerHTML='<b>'+(n('ok')+n('central'))+'</b> de <b>'+states.length+'</b> vagas'+
    (n('pending')?' • <span class="bd-warn">'+n('pending')+' sem confirmar</span>':'')+
    (conferir?' • <span class="bd-warn">'+conferir+' para conferir</span>':'');
  if(basePresence.plantao!==currentPlantao.id||Date.now()-basePresence.at>60000)
    loadBasePresence().then(()=>{if(basePresence.plantao===currentPlantao?.id)renderBaseDaySummary();}).catch(()=>{});
}
function baseDayModalHtml(){
  const groups=new Map(basePresence.groups.map(g=>[g.base_id,g]));
  const bases=baseDaySlots();
  return bases.map(b=>{
    const grp=groups.get(b.id);
    const conf=basePresence.rows.filter(r=>r.base_id===b.id&&r.status==='CONFERIR');
    const st=b.vehicles.flatMap(x=>x.slots.map(s=>baseSlotState(s.member,x.v,!!grp)));
    const total=st,ok=st.filter(s=>s==='ok'||s==='central').length,pend=st.filter(s=>s==='pending').length;
    return '<section class="bd-base"><div class="bd-base-head"><h3>'+esc(b.nome)+'</h3>'+
      '<span class="bd-count'+(ok===total.length?' full':'')+'">'+ok+'/'+total.length+'</span>'+(pend?'<span class="bd-pend">'+pend+' sem confirmar</span>':'')+
      '<span class="bd-group '+(grp?'on':'off')+'">'+(grp?'Telegram ligado':'Sem grupo')+'</span></div>'+
      b.vehicles.map(({v,slots})=>'<div class="bd-vtr"><div class="bd-vtr-name">'+esc(v.nome||v.codigo)+'</div><ul>'+
        slots.map(s=>{
          const m=s.member,k=baseSlotState(m,v,!!grp);
          return '<li class="'+k+'"><span class="bd-role">'+roleLabel(s.role)+'</span>'+
            (m?'<span class="bd-name">'+esc(displayName(m.profissionais)||m.nome_snapshot||'')+'</span><span class="bd-src">'+
              ({ok:'confirmou',pending:'não confirmou',central:'Central'})[k]+'</span>'
              :'<span class="bd-name">falta</span>')+'</li>';
        }).join('')+'</ul></div>').join('')+
      (conf.length?'<div class="bd-conf"><div class="bd-conf-title">Conferir</div>'+conf.map(r=>
        '<div class="bd-conf-row"><span>'+esc(professionalNameById(r.profissional_id)||'Profissional')+' • '+esc(vehicleById(r.viatura_id)?.nome||'')+' • '+esc(r.motivo||'')+'</span>'+
        (isOperator()?'<button type="button" data-bd-resolve="'+esc(r.id)+'">CONFERIDO</button>':'')+'</div>').join('')+'</div>':'')+
      '</section>';
  }).join('')||'<p class="bd-empty">Nenhuma base regional cadastrada.</p>';
}
async function openBaseDayModal(){
  if(!currentPlantao)return alert('Nenhum plantão aberto.');
  $('#baseDayTitle').textContent='Equipe do dia • '+(currentPlantao.turno||'')+' '+String(currentPlantao.data_plantao||'').split('-').reverse().join('/');
  $('#baseDayBody').innerHTML='<p class="bd-empty">Carregando…</p>';
  openModal('baseDayModal');
  try{await loadBasePresence(true);}catch(e){}
  renderBaseDayModal();
}
function renderBaseDayModal(){
  $('#baseDayBody').innerHTML=baseDayModalHtml();
  $('#baseDayBody').querySelectorAll('[data-bd-resolve]').forEach(b=>b.onclick=()=>resolveBasePresence(b));
  const open=norm(currentPlantao?.status)==='ABERTO'&&isOperator();
  $('#baseDayAsk').disabled=!open;$('#baseDaySendScale').disabled=!open;
  if(document.activeElement!==$('#baseDayDoctors'))$('#baseDayDoctors').value=currentPlantao?.medicos_reguladores||'';
  $('#baseDayDoctors').readOnly=!open;
  const sug=regulatorsFromOccurrences().filter(n=>!norm($('#baseDayDoctors').value).includes(norm(n)));
  $('#baseDayDoctorSug').innerHTML=open&&sug.length?'<span>Dos acionamentos:</span>'+sug.map(n=>'<button type="button" data-bd-doc="'+esc(n)+'">+ '+esc(n)+'</button>').join(''):'';
  $('#baseDayDoctorSug').querySelectorAll('[data-bd-doc]').forEach(b=>b.onclick=()=>{
    const el=$('#baseDayDoctors');el.value=(el.value.trim()?el.value.trim()+' • ':'')+b.dataset.bdDoc;saveBaseDoctors().then(renderBaseDayModal);});
  const ready=!!(currentPlantao?.medicos_reguladores)&&RADIO_CODES.every(c=>internalScaleRows.some(r=>r.plantao_id===currentPlantao?.id&&r.codigo_posicao===c&&r.profissional_id));
  $('#baseDayAuto').textContent=currentPlantao?.escala_bases_enviada_em?'':ready?'Sai sozinha em instantes':'Sai sozinha quando RÁDIO 01, RÁDIO 02 e médicos estiverem preenchidos';
  const radios=internalScaleRows.filter(r=>r.plantao_id===currentPlantao?.id&&norm(r.funcao)==='RADIO'&&norm(r.status||'ATIVO')==='ATIVO').map(r=>professionalNameById(r.profissional_id)||r.nome_snapshot).filter(Boolean);
  $('#baseDayRadios').textContent=radios.length?radios.join(' • '):'nenhum escalado';
  $('#baseDaySent').textContent=currentPlantao?.escala_bases_enviada_em?'Enviada às '+fmtTime(currentPlantao.escala_bases_enviada_em):'';
  renderBaseDaySummary();
}
// v64b: escala da Central às bases sai sozinha quando RÁDIO 01, RÁDIO 02 e os
// médicos reguladores estão definidos. Só o computador que mexeu na escala envia;
// a 1ª mensagem é reservada no banco (primeira:true) para não sair duas vezes.
function scheduleBaseScaleAuto(){
  clearTimeout(baseScaleTimer);
  baseScaleTimer=setTimeout(()=>autoSendBaseScale().catch(e=>console.warn('escala às bases',e)),20000);
}
async function freshBaseScaleState(){
  const id=currentPlantao?.id;if(!id)return null;
  const [pl,rd,gr]=await Promise.all([
    remoteSupabase.from('plantoes').select('id,status,medicos_reguladores,escala_bases_enviada_em').eq('id',id).maybeSingle(),
    remoteSupabase.from('escala_interna_plantao').select('codigo_posicao,profissional_id,status,nome_snapshot').eq('plantao_id',id).eq('funcao','RADIO'),
    remoteSupabase.from('telegram_grupos_base').select('base_id')
  ]);
  if(pl.error||rd.error||!pl.data)return null;
  const ativos=(rd.data||[]).filter(r=>r.profissional_id&&!/INATIV|CANCEL|AUSENT/i.test(String(r.status||'')));
  const radios=['RADIO-01','RADIO-02'].map(c=>ativos.find(r=>r.codigo_posicao===c)).filter(Boolean);
  const medicos=String(pl.data.medicos_reguladores||'').replace(/\s+/g,' ').trim();
  const sig=radios.map(r=>r.codigo_posicao+':'+r.profissional_id).join('|')+'#'+norm(medicos);
  return {plantao:pl.data,radiosOk:radios.length===2,medicos,sig,grupos:(gr.data||[]).length};
}
async function autoSendBaseScale(){
  if(!currentPlantao||!isOperator()||!canEditQuiet())return;
  const s=await freshBaseScaleState();
  if(!s||norm(s.plantao.status)!=='ABERTO'||!s.grupos||!s.radiosOk||!s.medicos)return;
  const first=!s.plantao.escala_bases_enviada_em;
  const known=baseScaleSentSig.get(s.plantao.id);
  if(!first){
    if(known?.sig===s.sig)return;
    // Outro computador enviou depois da última referência deste: ele já mandou o estado atual.
    if(!known||known.at!==s.plantao.escala_bases_enviada_em){baseScaleSentSig.set(s.plantao.id,{sig:s.sig,at:s.plantao.escala_bases_enviada_em});return;}
  }
  const {data,error}=await remoteSupabase.functions.invoke('bases-equipe',{body:{acao:'enviar_escala',plantao_id:s.plantao.id,medicos:s.medicos,primeira:first,atualizada:!first}});
  if(error||data?.ok===false){setSync('Escala às bases não enviada • use EQUIPE DO DIA','warn');return;}
  const after=await freshBaseScaleState().catch(()=>null);
  baseScaleSentSig.set(s.plantao.id,{sig:s.sig,at:after?.plantao?.escala_bases_enviada_em||s.plantao.escala_bases_enviada_em});
  if(data?.pulado)return;
  if(currentPlantao?.id===s.plantao.id){currentPlantao.medicos_reguladores=s.medicos;currentPlantao.escala_bases_enviada_em=new Date().toISOString();}
  setSync((first?'Escala enviada às bases':'Escala atualizada enviada às bases')+': '+(data?.enviados??0)+' grupo(s)',(data?.erros||[]).length?'warn':'ok');
  if($('#baseDayModal')?.classList.contains('show'))renderBaseDayModal();
}
function regulatorsFromOccurrences(){
  const seen=new Map();
  occurrences.filter(o=>o.plantao_id===currentPlantao?.id).forEach(o=>{
    for(const m of String(o.observacao||'').matchAll(/^M[ée]dico regulador:\s*(.+)$/gmi)){
      const name=m[1].trim().slice(0,60);if(name&&!seen.has(norm(name)))seen.set(norm(name),name);
    }
  });
  return [...seen.values()];
}
async function saveBaseDoctors(){
  if(!currentPlantao||!isOperator())return;
  const medicos=$('#baseDayDoctors').value.replace(/\s+/g,' ').trim().slice(0,300);
  if(medicos===String(currentPlantao.medicos_reguladores||''))return;
  const {error}=await remoteSupabase.from('plantoes').update({medicos_reguladores:medicos||null}).eq('id',currentPlantao.id);
  if(error)return alert('Não foi possível salvar os médicos: '+error.message);
  currentPlantao.medicos_reguladores=medicos||null;
  $('#baseDayDoctorsSaved').textContent=medicos?'Salvo':'';
  scheduleBaseScaleAuto();
}
async function resolveBasePresence(btn){
  btn.disabled=true;
  const {error}=await remoteSupabase.from('presenca_base').update({status:'RESOLVIDO',resolvido_em:new Date().toISOString(),resolvido_por:avisoQuem()})
    .eq('id',btn.dataset.bdResolve).eq('status','CONFERIR');
  if(error){btn.disabled=false;return alert('Não foi possível marcar: '+error.message);}
  await loadBasePresence(true);renderBaseDayModal();
}
async function callBasesEquipe(body,btn,okText){
  const label=btn.textContent;btn.disabled=true;btn.textContent='ENVIANDO…';
  try{
    const {data,error}=await remoteSupabase.functions.invoke('bases-equipe',{body});
    let info=data;
    if(error&&!info){try{info=await error.context?.json?.()}catch{}}
    if(error||info?.ok===false)throw new Error(info?.motivo||error?.message||'falha');
    if(!info?.grupos)throw new Error('nenhuma base tem grupo do Telegram ligado. No grupo da base, mande /vincular.');
    const falhou=(info.erros||[]).length;
    setSync(okText+': '+(info.enviados??0)+' de '+info.grupos+' grupo'+(info.grupos===1?'':'s')+(falhou?' • '+falhou+' com erro':''),falhou?'warn':'ok');
    return info;
  }catch(e){alert('Não foi possível enviar: '+(e.message||e));return null;}
  finally{btn.disabled=false;btn.textContent=label;}
}
$('#baseDayBtn')?.addEventListener('click',openBaseDayModal);
$('#baseDayDoctors')?.addEventListener('change',()=>saveBaseDoctors());
$('#baseDayAsk')?.addEventListener('click',e=>callBasesEquipe({acao:'lembrete'},e.currentTarget,'Pedido enviado às bases'));
$('#baseDaySendScale')?.addEventListener('click',async e=>{
  const btn=e.currentTarget;
  const medicos=$('#baseDayDoctors').value.replace(/\s+/g,' ').trim();
  if(!medicos)return alert('Informe o(s) médico(s) regulador(es).');
  if(!await uiAsk('Enviar a escala da Central para os grupos das bases?'))return;
  const reenvio=!!currentPlantao.escala_bases_enviada_em;
  const r=await callBasesEquipe({acao:'enviar_escala',plantao_id:currentPlantao.id,medicos,atualizada:reenvio},btn,'Escala enviada às bases');
  if(r&&currentPlantao){
    currentPlantao.medicos_reguladores=medicos;currentPlantao.escala_bases_enviada_em=new Date().toISOString();
    const s=await freshBaseScaleState().catch(()=>null);if(s)baseScaleSentSig.set(s.plantao.id,{sig:s.sig,at:s.plantao.escala_bases_enviada_em});
    renderBaseDayModal();
  }
});

function destinationCard(o){
  const v=vehicleById(o.viatura_id),dest=String(o.destino||'').trim(),qth=qthElapsedMinutes(o);
  const st=norm(o.status),live=['EM OCORRENCIA','RETORNANDO'].includes(st);
  return '<article class="dest-row'+(live?' is-live':'')+'">'+
    '<div class="dest-id"><b>'+esc(v?.nome||o.viatura_snapshot||'SEM VIATURA')+'</b><span>Nº '+esc(o.numero||'—')+'</span></div>'+
    '<div class="dest-where'+(dest?'':' is-missing')+'"><small>DESTINO</small><b>'+esc(dest?victimDestinationDisplay(dest):'SEM DESTINO')+'</b></div>'+
    '<div class="dest-what"><b>'+esc(o.natureza||'Natureza não informada')+'</b><span>'+esc([o.bairro,occurrenceCrewText(o)].filter(x=>x&&x!=='—').join(' • '))+'</span></div>'+
    '<div class="dest-when"><span>SAÍDA <b>'+fmtTime(o.saida_em||o.acionada_em)+'</b></span><span>QTH <b>'+esc(o.qth_nao_informado?'NÃO INF.':fmtMinutes(qth))+'</b></span></div>'+
    '<span class="dest-status '+(live?'live':st==='QTA'?'qta':'done')+'">'+esc(live&&st!=='RETORNANDO'?'EM OCORRÊNCIA':o.status||'—')+'</span>'+
    (isOperator()?'<div class="dest-actions"><button type="button" data-edit-occ="'+esc(o.id)+'">EDITAR</button>'+
      '<button type="button" class="delete" data-delete-occ="'+esc(o.id)+'">EXCLUIR</button></div>':'')+
  '</article>';
}
function renderDestinations(){
  const active=occurrences.filter(o=>norm(o.status)!=='CANCELADA');
  const anIds=new Set(vehicles.filter(isAnapolisVehicle).map(v=>v.id));
  const isAnOccurrence=o=>o.viatura_id&&(anIds.has(o.viatura_id)||
    (!vehicleById(o.viatura_id)&&norm(o.base_snapshot)==='ANAPOLIS'));
  const an=active.filter(isAnOccurrence);
  const rg=active.filter(o=>o.viatura_id&&!isAnOccurrence(o));
  const un=active.filter(o=>!o.viatura_id);
  const make=list=>list.length?[...list].sort((a,b)=>
    String(b.acionada_em||b.criado_em||'').localeCompare(String(a.acionada_em||a.criado_em||'')))
    .map(destinationCard).join(''):'<div class="priority-empty">Nenhuma ocorrência.</div>';
  const open=active.filter(o=>!String(o.destino||'').trim()).length;
  const total=active.length+(active.length===1?' ocorrência':' ocorrências')+(open?' • '+open+' sem destino':'');
  $('#destSummary').textContent=total;
  $('#destShortcutCount').textContent=active.length||'';
  $('#destAnapolis').innerHTML=make(an);
  $('#destRegional').innerHTML=make(rg);
  $('#destUnassigned').innerHTML=make(un);
  $('#destAnapolisCount').textContent=an.length;
  $('#destRegionalCount').textContent=rg.length;
  $('#destUnassignedCount').textContent=un.length;
  $('#destUnassignedWrap').classList.toggle('hidden',!un.length);
  bindOccurrenceActions($('#base'));
}

function teamSearchText(p){
  return norm((p.nome_completo||'')+' '+(p.nome_de_guerra||'')+' '+
    (p.nome_exibicao||'')+' '+(p.nomes_anteriores||[]).join(' ')+' '+
    professionalFunctions(p).join(' '));
}
/* v60o: busca por palavras em qualquer ordem — "leonardo sartin" acha LEONARDO DE JESUS SARTIN.
   Cada palavra digitada precisa aparecer no começo de alguma palavra do nome (ou dentro dela, com 4+ letras). */
function searchMatches(p,q){
  const query=norm(q);
  if(!query)return true;
  const text=teamSearchText(p);
  if(text.includes(query))return true;
  const words=text.split(/\s+/).filter(Boolean);
  if(query.split(/\s+/).filter(Boolean).every(t=>words.some(w=>w.startsWith(t)||(t.length>=4&&w.includes(t)))))return true;
  return personScore(p,query)>0;
}
/* v66: busca de pessoas tolerante a erro de digitação, com as melhores sugestões primeiro.
   Nota por palavra: igual 100, começo 80, dentro 55, parecida 45/35. Todas as palavras precisam bater. */
function personScore(p,q){
  const words=t=>norm(t).replace(/[^A-Z0-9 ]+/g,' ').split(/\s+/).filter(Boolean);
  const qs=words(q).filter(w=>!['DE','DA','DO','DOS','DAS','E'].includes(w));
  if(!qs.length)return 0;
  const shown=words(p.nome_exibicao||p.nome_de_guerra||firstTwoNames(p.nome_completo)),
    all=[...new Set([...shown,...words(p.nome_completo),...words(p.nome_de_guerra),...(p.nomes_anteriores||[]).flatMap(words)])];
  let total=0;
  for(const w of qs){
    let best=0;
    for(const n of all){
      let s=0;
      if(n===w)s=100;
      else if(n.startsWith(w))s=80;
      else if(w.length>=3&&n.includes(w))s=55;
      else if(w.length>=4&&n.length>=3){
        const max=w.length>=7?2:1;
        const d=Math.min(kmEdit(w,n,max),n.length>w.length?kmEdit(w,n.slice(0,w.length),max):99);
        if(d<=max)s=55-d*10;
      }
      if(s&&shown.includes(n))s+=6;
      if(s&&(n===shown[0]||n===all[shown.length]))s+=8;
      best=Math.max(best,s);
    }
    if(!best)return 0;
    total+=best;
  }
  const phrase=words(q).join(' ');
  return total/qs.length+(shown.join(' ').startsWith(phrase)?15:words(p.nome_completo).join(' ').startsWith(phrase)?12:0);
}
function rankPeople(list,q,bonus=()=>0){
  return list.map(p=>[p,(personScore(p,q)||1)+bonus(p)])
    .sort((a,b)=>b[1]-a[1]||displayName(a[0]).localeCompare(displayName(b[0]),'pt-BR')).map(x=>x[0]);
}
// Primeira sugestão já marcada: Enter escolhe, ↑↓ mudam.
function markFirstSuggestion(box){box.querySelectorAll('button').forEach(b=>b.classList.remove('is-kbd'));box.querySelector('.autocomplete-result')?.classList.add('is-kbd');}
// Campo vazio não abre painel de nomes.
function hideSuggestions(box){if(!box)return;box.classList.remove('show');box.innerHTML='';}
// Se nada foi achado, recarrega o cadastro uma vez (lista local vazia/incompleta) e refaz a busca.
const emptySearchRetry={busy:false,at:0};
function retryEmptySearch(box,rerun){
  if(emptySearchRetry.busy||Date.now()-emptySearchRetry.at<5000)return false;
  emptySearchRetry.busy=true;emptySearchRetry.at=Date.now();
  box.innerHTML='<div class="autocomplete-empty">Buscando no cadastro…</div>';box.classList.add('show');
  const old=professionals;professionals=[];
  ensureProfessionals().catch(e=>console.warn('Falha ao recarregar profissionais',e)).finally(()=>{
    if(!professionals.length)professionals=old;
    emptySearchRetry.busy=false;rerun();
  });
  return true;
}
function renderTeamSearch(q){
  const box=$('#teamSearchResults');
  const n=norm(q);
  if(n.length<3){box.classList.remove('show');box.innerHTML='';return}
  const list=professionals.filter(p=>searchMatches(p,n)).slice(0,20);
  box.innerHTML=list.length?list.map(p=>
    '<div class="team-search-result"><div><div class="team-search-name">'+esc(displayName(p))+'</div><div class="team-search-meta">'+esc(p.nome_completo||'')+'</div></div><div class="team-search-meta">'+esc(professionalFunctions(p).join(' • '))+'</div><button class="btn primary" data-assign-prof="'+p.id+'">ESCALAR</button></div>'
  ).join(''):'<div class="autocomplete-empty">Nenhum profissional encontrado.</div><button type="button" class="autocomplete-register" data-register-new="1">+ CADASTRAR NOVO PROFISSIONAL</button>';
  box.classList.add('show');
  box.querySelectorAll('[data-assign-prof]').forEach(b=>b.onclick=()=>openAssignModal(b.dataset.assignProf));
  const add=box.querySelector('[data-register-new]');
  if(add)add.onclick=()=>openQuickRegistration(q,'other',null,null);
}

function individualOccurrencesByProfessional(plantaoId){
  const byProfessional=new Map();
  if(!plantaoId)return byProfessional;

  const individual=new Map(occurrences.filter(o=>o.plantao_id===plantaoId&&
    !o.viatura_id&&o.creditou_revezamento===true&&norm(o.status)==='FINALIZADA').map(o=>[o.id,o]));
  for(const link of occurrenceTeam){
    const occurrence=individual.get(link.ocorrencia_id);
    if(!occurrence||!link.profissional_id)continue;
    if(!byProfessional.has(link.profissional_id))byProfessional.set(link.profissional_id,new Map());
    byProfessional.get(link.profissional_id).set(occurrence.id,occurrence);
  }
  return byProfessional;
}
function completedOccurrencesForMember(m){
  if(!m.profissional_id)return [];
  const linked=new Set(occurrenceTeam.filter(link=>link.profissional_id===m.profissional_id).map(link=>link.ocorrencia_id));
  return occurrences.filter(o=>linked.has(o.id)&&norm(o.status)==='FINALIZADA');
}
function rosterPersonHtml(m,individualOccurrences){
  const v=vehicleById(m.viatura_id);
  const assign=v?.nome||m.viatura_snapshot||m.grupo_revezamento||m.tipo_escala||'SEM VIATURA';
  const individual=[...(individualOccurrences?.values()||[])].sort((a,b)=>
    String(b.criado_em||b.acionada_em||'').localeCompare(String(a.criado_em||a.acionada_em||'')));
  const completed=completedOccurrencesForMember(m);
  const merged=new Map([...completed,...individual].map(o=>[o.id,o]));
  const list=[...merged.values()].sort((a,b)=>String(a.numero||'').localeCompare(String(b.numero||''),'pt-BR',{numeric:true}));
  const stats='<div class="roster-person-stat"><strong>'+list.length+'</strong><span>ocorrência(s) finalizada(s) com participação</span></div>'+
    '<div class="roster-person-occurrences"><b>Números:</b> '+
    (list.length?list.map(o=>'<span>Nº '+esc(o.numero||'não informado')+'</span>').join(''):'Nenhum registro de participação finalizada')+'</div>';
  return '<div class="roster-person roster-person-rich"><div class="roster-person-info">'+
    '<div class="roster-person-name">'+esc(displayName(m.profissionais)||m.nome_snapshot||'—')+'</div>'+
    '<div class="roster-person-meta">'+esc(m.funcao)+' • '+esc(assign)+'</div>'+stats+
    (earlyExitStatus(m)?'<div class="early-exit-roster-label">'+esc(earlyExitStatusLabel(m))+'</div>':'')+'</div>'+
    '<div class="roster-person-actions">'+
      (isOperator()?'<button class="person-occ" data-individual-occ="'+m.id+'">LANÇAR Nº OCORRÊNCIA</button>':'')+
      (isOperator()&&isRotationMember(m)&&['driver','tech','nurse'].includes(teamRoleKey(m))
        ?'<button type="button" class="person-early-exit" data-schedule-exit="'+esc(m.id)+'">'+
          (earlyExitStatus(m)?'EDITAR SAÍDA':'PROGRAMAR SAÍDA')+'</button>':'')+
      (isOperator()?'<button class="person-edit" data-edit-member="'+m.id+'">EDITAR</button>'+
        '<button class="person-remove" data-remove-member="'+m.id+'">DESESCALAR</button>':'')+
    '</div></div>';
}
function renderTeamPreview(){
  try{updateNursingServingCounts();}catch{}
  const active=activeTeamRows();
  const individualByProfessional=individualOccurrencesByProfessional(currentPlantao?.id);
  $('#teamShiftRosterCount').textContent=active.length||'';
  const an=active.filter(m=>!m.viatura_id||isAnapolisVehicle(vehicleById(m.viatura_id)));
  const rg=active.filter(m=>m.viatura_id&&!isAnapolisVehicle(vehicleById(m.viatura_id)));
  const displayPersons=arr=>arr.map(m=>rosterPersonHtml(m,individualByProfessional.get(m.profissional_id))).join('');
  const roleHeader=(title,subtitle,size,body,cls,actions='')=>{
    if(!size&&!actions)return '';
    return '<section class="roster-role-group role-'+cls+'"><div class="roster-role-head"><b>'+esc(title)+'</b>'+
      (actions?'<span class="group-rotation-actions">'+actions+'</span>':'')+
      '<span>'+size+' escalado(s)</span></div>'+
      (subtitle?'<div class="roster-role-sub">'+esc(subtitle)+'</div>':'')+
      '<div class="roster-list">'+body+'</div></section>';
  };
  const driver=m=>teamRoleKey(m)==='driver';
  const type=m=>{const v=m.viatura_id?vehicleById(m.viatura_id):null;return v?vehicleType(v):''};
  const usaDrivers=an.filter(m=>driver(m)&&type(m)==='USA');
  const usbDrivers=an.filter(m=>driver(m)&&type(m)==='USB');
  const sharedDrivers=an.filter(m=>driver(m)&&!m.viatura_id);
  const otherDrivers=an.filter(m=>driver(m)&&!usaDrivers.includes(m)&&!usbDrivers.includes(m)&&!sharedDrivers.includes(m));
  const anRoles=[
    ['CONDUTORES DAS USA','Equipe de suporte avançado',usaDrivers,'usa-driver'],
    ['CONDUTORES DAS USB','Equipe de suporte básico',usbDrivers,'usb-driver'],
    ['CONDUTORES EM REVEZAMENTO','Disponíveis nas filas compartilhadas',sharedDrivers,'shared-driver'],
    ['OUTROS CONDUTORES','Demais alocações',otherDrivers,'driver'],
    ['TÉCNICOS / ENFERMEIROS DAS USB','Técnicos e enfermeiros que ocupam função na USB',
      an.filter(m=>teamRoleKey(m)==='tech'||(teamRoleKey(m)==='nurse'&&
        (type(m)==='USB'||norm(m.grupo_revezamento).includes('USB_TECNICO')))),'tech'],
    ['ENFERMEIROS DAS USA','Enfermeiros vinculados à USA ou ao seu revezamento',
      an.filter(m=>teamRoleKey(m)==='nurse'&&type(m)!=='USB'&&!norm(m.grupo_revezamento).includes('USB_TECNICO')),'nurse'],
    ['MÉDICOS','Médicos escalados',an.filter(m=>teamRoleKey(m)==='doctor'),'doctor'],
    ['MOTOLÂNCIA','Profissionais da motolância',an.filter(m=>teamRoleKey(m)==='moto'),'moto']
  ];
  const anHtml='<section class="roster-region"><div class="roster-region-head"><b>ANÁPOLIS</b>'+
    '<span>Equipes separadas por viatura e função. Contagens por participação confirmada na ocorrência.</span></div>'+
    anRoles.map(([name,note,list,cls])=>roleHeader(name,note,list.length,displayPersons(list),cls,
      groupRotationButtonsHtml({'usa-driver':'USA_CONDUTOR','usb-driver':'USB_CONDUTOR',tech:'USB_TECNICO',nurse:'USA_ENFERMEIRO'}[cls]||'')||'')).join('')+
    (!an.length?'<div class="priority-empty">Sem profissionais escalados.</div>':'')+'</section>';
  const bases=new Map();
  rg.forEach(m=>{
    const v=vehicleById(m.viatura_id);
    const base=v?.bases?.nome||'Base não informada';
    if(!bases.has(base))bases.set(base,new Map());
    const vv=bases.get(base),key=m.viatura_id;
    if(!vv.has(key))vv.set(key,{v,people:[]});
    vv.get(key).people.push(m);
  });
  const regionalHtml='<section class="roster-region roster-regional"><div class="roster-region-head"><b>BASES DESCENTRALIZADAS</b>'+
    '<span>Equipe agrupada por base e viatura.</span></div>'+
    [...bases.entries()].sort((a,b)=>a[0].localeCompare(b[0],'pt-BR')).map(([base,groups])=>
      '<div class="roster-base-group"><h3>'+esc(base)+'</h3><div class="roster-vehicle-grid">'+
      [...groups.values()].map(({v,people})=>{
        const counted=occurrences.filter(o=>o.viatura_id===v?.id&&norm(o.status)==='FINALIZADA');
        return '<div class="roster-vehicle-card"><header><b>'+esc(v?.nome||'Sem viatura')+'</b>'+
          '<span>'+counted.length+' ocorrência(s) finalizada(s)</span></header>'+
          '<div class="roster-list">'+displayPersons(people)+'</div></div>';
      }).join('')+'</div></div>').join('')+
    (!rg.length?'<div class="priority-empty">Sem profissionais escalados.</div>':'')+'</section>';
  /* v59z9: Resumo da equipe redesenhado (17/12) — indicadores no topo, cards limpos,
     ocorrências como etiquetas coloridas por situação, equipe em linhas compactas. */
  const occTone=o=>{const st=norm(o.status);return st==='FINALIZADA'?'ok':st==='QTA'||st.includes('CANCEL')?'qta':'live';};
  const occChip=o=>'<button type="button" class="rq-occ '+occTone(o)+'" data-summary-occ-edit="'+esc(o.id)+'" title="Abrir ocorrência">'+
    'Nº '+esc(o.numero||'s/ nº')+'<em>'+esc(o.status||'—')+'</em></button>';
  const roleTone=m=>{const r=teamRoleKey(m);return r==='driver'||r==='moto'?'drv':r==='doctor'?'doc':r==='nurse'?'nur':'tec';};
  const memberRow=m=>{
    const attendance=completedOccurrencesForMember(m);
    const participated=occurrences.filter(o=>occurrenceMembers(o.id).some(link=>link.profissional_id===m.profissional_id));
    const shortRole={drv:'CONDUTOR',tec:'TÉCNICO',nur:'ENFERMEIRO',doc:'MÉDICO'}[roleTone(m)];
    const roleLabel=teamRoleKey(m)==='moto'?'MOTOLÂNCIA':teamRoleKey(m)==='nurse'&&norm(m.funcao).includes('TECNIC')?'TÉCNICO':(teamRoleKey(m)==='tech'&&norm(m.funcao).includes('ENFERMEIR')&&!norm(m.funcao).includes('TECNIC')?'ENFERMEIRO':shortRole||m.funcao||'EQUIPE');
    return '<div class="rq-member"><span class="rq-role '+roleTone(m)+'" title="'+esc(m.funcao||'')+'">'+esc(roleLabel)+'</span>'+
      '<b class="rq-name">'+esc(displayName(m.profissionais)||m.nome_snapshot||'—')+'</b>'+exitBadgeHtml(m)+
      '<span class="rq-count'+(attendance.length?' has':'')+'" title="Ocorrências finalizadas com participação">'+attendance.length+'</span>'+
      (isOperator()?'<span class="rq-actions"><button type="button" data-individual-occ="'+esc(m.id)+'" title="Lançar nº individual">+ Nº</button>'+
        '<button type="button" data-edit-member="'+esc(m.id)+'" title="Editar escala">✎</button></span>':'')+
      (participated.length?'<div class="rq-member-occ">'+participated.map(occChip).join('')+'</div>':'')+
    '</div>';
  };
  const vehicleCard=v=>{
    const members=active.filter(m=>m.viatura_id===v.id);
    const finished=occurrences.filter(o=>o.viatura_id===v.id&&norm(o.status)==='FINALIZADA');
    const attended=occurrences.filter(o=>o.viatura_id===v.id);
    const st=statusInfo(v);
    const t=vehicleType(v).includes('USA')?'usa':vehicleType(v).includes('MOTO')?'moto':'usb';
    return '<article class="rq-card rq-'+t+'">'+
      '<header><div><b>'+esc(v.nome||v.codigo||'—')+'</b><span class="rq-status s-'+esc(st.key)+'">'+esc(st.label)+'</span></div>'+
        (isOperator()?'<button type="button" class="rq-edit" data-summary-team-edit="'+esc(v.id)+'">✎ Equipe</button>':'')+'</header>'+
      '<div class="rq-kpi"><strong>'+finished.length+'</strong><span>finalizada(s)</span>'+
        (attended.length?'<div class="rq-occs">'+attended.map(occChip).join('')+'</div>':'<small>Sem ocorrências neste plantão</small>')+'</div>'+
      '<div class="rq-members">'+(members.length?members.map(memberRow).join(''):
        '<div class="rq-empty">Sem equipe fixa. Confira a fila de revezamento.</div>')+'</div>'+
    '</article>';
  };
  const quickVehicles=(title,items,grouped=false)=>{
    if(!items.length)return '';
    let body;
    if(grouped){
      const byBase=new Map();items.forEach(v=>{const b=v.bases?.nome||'—';if(!byBase.has(b))byBase.set(b,[]);byBase.get(b).push(v);});
      body=[...byBase.entries()].map(([b,list])=>'<div class="rq-base"><h4>'+esc(b)+'</h4><div class="rq-grid">'+list.map(vehicleCard).join('')+'</div></div>').join('');
      body='<div class="rq-bases">'+body+'</div>';
    }else body='<div class="rq-grid">'+items.map(vehicleCard).join('')+'</div>';
    return '<section class="rq-section"><header><b>'+esc(title)+'</b><span>'+items.length+' viatura(s)</span></header>'+body+'</section>';
  };
  const anVehicles=vehicles.filter(isAnapolisVehicle).sort((a,b)=>
    (vehicleType(a)==='USA'?0:vehicleType(a)==='USB'?1:2)-
    (vehicleType(b)==='USA'?0:vehicleType(b)==='USB'?1:2)||
    String(a.nome).localeCompare(String(b.nome),'pt-BR',{numeric:true}));
  const regionalVehicles=vehicles.filter(v=>!isAnapolisVehicle(v)).sort((a,b)=>
    String(a.bases?.nome||'').localeCompare(String(b.bases?.nome||''),'pt-BR')||
    String(a.nome).localeCompare(String(b.nome),'pt-BR',{numeric:true}));
  const shared=an.filter(m=>!m.viatura_id);
  const rotationGroups=new Map();
  shared.forEach(m=>{const group=norm(m.grupo_revezamento||m.revezamento_tipo_viatura);const type=group.includes('USA')?'USA':group.includes('USB')?'USB':'Outras filas';const key=type+' — '+(m.funcao||'Profissionais');if(!rotationGroups.has(key))rotationGroups.set(key,[]);rotationGroups.get(key).push(m);});
  const sharedBlock=[...rotationGroups.entries()].sort(([a],[b])=>a.localeCompare(b,'pt-BR')).map(([label,list])=>
    '<section class="rq-section rq-rotation"><header><b>REVEZAMENTO '+esc(label)+'</b><span>'+list.length+' na fila</span></header>'+
    '<div class="rq-rotation-list">'+list.map(memberRow).join('')+'</div></section>').join('');
  const quick='<div class="roster-quick-dashboard rq">'+
    '<div class="rq-legend"><span><i class="ok"></i>Finalizada</span><span><i class="live"></i>Em andamento</span><span><i class="qta"></i>QTA / cancelada</span>'+
      '<span class="rq-legend-note">Clique no número para abrir a ocorrência. O número ao lado do nome = ocorrências finalizadas com participação.</span></div>'+
    ['USA','USB','MOTO','OUTRAS VIATURAS'].map(type=>quickVehicles(type==='MOTO'?'MOTOLÂNCIA':type==='USA'?'USA — SUPORTE AVANÇADO':type==='USB'?'USB — SUPORTE BÁSICO':type,anVehicles.filter(v=>type==='MOTO'?vehicleType(v).includes('MOTO'):type==='OUTRAS VIATURAS'?!['USA','USB'].includes(vehicleType(v))&&!vehicleType(v).includes('MOTO'):vehicleType(v)===type))).join('')+sharedBlock+
    quickVehicles('BASES DESCENTRALIZADAS',regionalVehicles,true)+'</div>';
  // v65h: a escala das bases fica fora do resumo (o resumo é escondido no modo editar desde a v61).
  $('#teamPreview').innerHTML=quick+'<div class="roster-detail-anapolis">'+anHtml+'</div><div id="regionalRosterDetails">'+regionalHtml+'</div>';
  bindSummaryEditors($('#teamPreview'));
  $('#teamPreview').querySelectorAll('[data-individual-occ]').forEach(b=>b.onclick=()=>openIndividualOccurrence(b.dataset.individualOcc));
  $('#teamPreview').querySelectorAll('[data-edit-member]').forEach(b=>b.onclick=()=>openEditTeamMember(b.dataset.editMember));
  $('#teamPreview').querySelectorAll('[data-remove-member]').forEach(b=>b.onclick=()=>removeTeamMember(b.dataset.removeMember));
  bindEarlyExitButtons($('#teamPreview'));
}
/* v59z8: "da vez" para transferência entre Pirenópolis e Jaranápolis (17/12).
   O rádio escolhe na escala das bases; fica no plantão (plantoes.obs_revezamento,
   marca [DA-VEZ-PJ:BASE]) e aparece no card e na hora de empenhar. */
const DA_VEZ_BASES=['PIRENOPOLIS','JARANAPOLIS'];
const DA_VEZ_LABEL={PIRENOPOLIS:'PIRENÓPOLIS',JARANAPOLIS:'JARANÁPOLIS'};
function daVezBaseOf(v){const b=norm(v?.bases?.nome);return DA_VEZ_BASES.includes(b)?b:null;}
function daVezBase(){
  const m=/\[DA-VEZ-PJ:(PIRENOPOLIS|JARANAPOLIS)\]/.exec(currentPlantao?.obs_revezamento||'');
  return m?m[1]:null;
}
function isDaVezVehicle(v){const b=daVezBaseOf(v);return !!b&&b===daVezBase();}
function daVezVehicleName(){
  const b=daVezBase();if(!b)return null;
  const v=vehicles.find(x=>daVezBaseOf(x)===b&&vehicleType(x).includes('USB'))||vehicles.find(x=>daVezBaseOf(x)===b);
  return v?.nome||('USB '+DA_VEZ_LABEL[b]);
}
async function setDaVezBase(base){
  if(!isOperator()||!currentPlantao?.id)return;
  if(!canEditOpenShift())return alert('Reabra o plantão para mudar quem é da vez.');
  const next=base===daVezBase()?null:base;
  const {error}=await writeObsRevezamento(obs=>obs.replace(/\s*\[DA-VEZ-PJ:[A-Z]+\]/g,'')+(next?' [DA-VEZ-PJ:'+next+']':''));
  if(error)return alert('Não foi possível salvar quem é da vez: '+error.message);
  renderAll();
}
function daVezBoxHtml(){
  const cur=daVezBase();
  const btn=b=>'<button type="button" class="'+(cur===b?'active':'')+'" data-da-vez="'+b+'">'+(cur===b?'★ ':'')+DA_VEZ_LABEL[b]+'</button>';
  return '<div class="da-vez-box'+(cur?'':' is-empty')+'"><div><b>DA VEZ PARA TRANSFERÊNCIA</b>'+
    '<small>'+(cur?'Próxima transferência: <strong>'+esc(daVezVehicleName())+'</strong>. Clique de novo para desmarcar.':'Pirenópolis ou Jaranápolis? Escolha quem é da vez neste plantão.')+'</small></div>'+
    '<div class="da-vez-buttons">'+btn('PIRENOPOLIS')+btn('JARANAPOLIS')+'</div></div>';
}
document.addEventListener('click',e=>{
  const b=e.target.closest?.('[data-da-vez]');
  if(!b)return;
  e.preventDefault();
  setDaVezBase(b.dataset.daVez).catch(err=>alert(err.message||err));
});
function renderRegionalQuickScale(){
  const root=$('#regionalQuickScaleGrid');
  if(!root)return;
  const box=$('#daVezBox');if(box)box.innerHTML=daVezBoxHtml();
  const reg=vehicles.filter(v=>!isAnapolisVehicle(v));
  const groups=new Map();
  reg.forEach(v=>{
    const base=v.bases?.nome||'BASE NÃO INFORMADA';
    if(!groups.has(base))groups.set(base,[]);
    groups.get(base).push(v);
  });
  const open=isOpenShift(currentPlantao)&&teamLoaded;
  root.innerHTML=regionalNearestNeighborOrder([...groups.entries()]).map(({baseName,list})=>{
    list.sort((a,b)=>(vehicleType(a).includes('USA')?1:2)-(vehicleType(b).includes('USA')?1:2)||String(a.nome).localeCompare(String(b.nome),'pt-BR',{numeric:true}));
    const ready=list.filter(v=>regionalScaleState(v)==='complete').length,ok=ready===list.length;
    return '<section class="rs-city'+(list.length===1?' is-single':'')+(ok?' is-ok':open?' needs-crew':'')+'"><div class="rs-city-head"><h3>'+esc(baseName)+'</h3>'+
      '<span>'+ready+'/'+list.length+(ok?(list.length===1?' COMPLETA':' COMPLETAS'):' ESCALADA'+(list.length===1?'':'S'))+'</span></div>'+
      '<div class="rs-city-cards">'+list.map(regionalScaleCardHtml).join('')+'</div></section>';
  }).join('')||'<div class="priority-empty">Nenhuma viatura de base descentralizada cadastrada.</div>';
  const count=$('#regionalQuickCount'),done=reg.filter(v=>regionalScaleState(v)==='complete').length;
  if(count){count.textContent=done===reg.length?reg.length+' COMPLETAS ✓':(reg.length-done)+' SEM EQUIPE COMPLETA';count.classList.toggle('is-alert',open&&done<reg.length);count.classList.toggle('is-ok',done===reg.length);}
  bindUnassignButtons(root);
  root.querySelectorAll('[data-regional-team]').forEach(b=>b.onclick=()=>openTeamModal(b.dataset.regionalTeam));
  root.querySelectorAll('[data-regional-import]').forEach(b=>b.onclick=async()=>{
    await openTeamModal(b.dataset.regionalImport);
    if($('#teamModal').classList.contains('show'))$('#regionalWhatsappRaw')?.focus();
  });
  root.querySelectorAll('[data-team-card]').forEach(card=>card.onclick=event=>{
    if(event.target.closest('button,select,input,textarea,a'))return;
    if(isOperator())openTeamModal(card.dataset.v);
  });
}

function renderHistory(){
  const tbody=$('#historyTable');
  const cards=$('#historyCards'),overview=$('#historyOverview');
  const finalized=occurrences.filter(o=>norm(o.status)==='FINALIZADA');
  const active=occurrences.filter(o=>!['FINALIZADA','CANCELADA','QTA'].includes(norm(o.status)));
  const qta=occurrences.filter(o=>norm(o.status)==='QTA');
  $('#historyOccCount').textContent=occurrences.length||'';
  const qtd=finalized.map(o=>o.qth_nao_informado?null:qthElapsedMinutes(o)).filter(n=>n!==null);
  const average=qtd.length?fmtMinutes(Math.round(qtd.reduce((a,b)=>a+b,0)/qtd.length)):'Não calculável';
  overview.innerHTML=[
    ['OCORRÊNCIAS FINALIZADAS',finalized.length],
    ['EM ANDAMENTO',active.length],
    ['QTA',qta.length],
    ['MÉDIA ATÉ QTH',average+' • '+qtd.length+' registros']
  ].map(([key,val])=>'<div class="history-stat"><span>'+key+'</span><strong>'+val+'</strong></div>').join('');
  if(!occurrences.length){
    cards.innerHTML='<div class="priority-empty">Nenhuma ocorrência registrada neste plantão.</div>';
    tbody.innerHTML='<tr><td colspan="16">Nenhuma ocorrência registrada neste plantão.</td></tr>';
    return;
  }
  const anIds=new Set(vehicles.filter(isAnapolisVehicle).map(v=>v.id));
  const groups=[
    ['ANÁPOLIS',o=>o.viatura_id&&(anIds.has(o.viatura_id)||
      (!vehicleById(o.viatura_id)&&norm(o.base_snapshot)==='ANAPOLIS'))],
    ['BASES DESCENTRALIZADAS',o=>o.viatura_id&&!anIds.has(o.viatura_id)&&
      norm(o.base_snapshot)!=='ANAPOLIS'],
    ['SEM VIATURA INFORMADA',o=>!o.viatura_id]
  ];
  const ordered=[...occurrences].sort((a,b)=>
    String(b.acionada_em||b.criado_em||'').localeCompare(String(a.acionada_em||a.criado_em||'')));
  cards.innerHTML=groups.map(([name,test])=>{
    const list=ordered.filter(test);
    if(!list.length)return '';
    const count=list.filter(o=>norm(o.status)==='FINALIZADA').length;
    return '<section class="history-area"><header><b>'+name+'</b>'+
      '<span>'+list.length+' registro(s) • '+count+' finalizada(s)</span></header>'+
      '<div class="history-card-grid">'+list.map(o=>{
        const v=vehicleById(o.viatura_id);
        const duration=o.qth_nao_informado?'Não informado':fmtMinutes(qthElapsedMinutes(o));
        const late=norm(o.status)==='FINALIZADA';
        const place=[o.bairro,o.endereco].filter(Boolean).join(' • ')||'Não informado';
        return '<article class="history-record">'+
          '<div class="history-record-head"><div><b>OC. '+esc(o.numero||'—')+'</b>'+
          '<span>'+esc(v?.nome||o.viatura_snapshot||'Sem viatura')+'</span></div>'+
          '<em class="'+(late?'done':'active')+'">'+esc(o.status||'—')+'</em></div>'+
          '<div class="history-record-primary">'+
            '<div><small>NATUREZA</small><b>'+esc(o.natureza||'Não informada')+'</b></div>'+
            '<div><small>DESTINO / RESULTADO</small><b>'+esc(victimDestinationDisplay(o.destino))+'</b></div>'+
          '</div>'+
          '<div class="history-record-crew"><small>EQUIPE QUE ATENDEU</small><strong>'+esc(occurrenceCrewText(o)||'Não registrada')+'</strong></div>'+
          '<div class="history-timeline">'+
            '<div><small>SAÍDA</small><b>'+fmtTime(o.saida_em||o.acionada_em)+'</b></div>'+
            '<div><small>QTH</small><b>'+esc(qthDisplayTime(o))+'</b></div>'+
            '<div><small>ATÉ QTH</small><b>'+esc(duration)+'</b></div>'+
            '<div><small>INÍCIO RETORNO</small><b>'+fmtTime(o.inicio_retorno_em)+'</b></div>'+
            '<div><small>CHEGADA BASE</small><b>'+fmtTime(o.retorno_base_em)+'</b></div>'+
            '<div><small>TEMPO TOTAL</small><b>'+fmtMinutes(minutesBetween(o.saida_em||o.acionada_em,o.retorno_base_em||o.finalizado_em))+'</b></div>'+
          '</div>'+
          '<details class="history-record-more"><summary>VER LOCAL, RETORNO E OBSERVAÇÕES</summary>'+
            '<p><b>Local:</b> '+esc(place)+'</p>'+
            '<p><b>Tempo de retorno:</b> '+fmtMinutes(minutesBetween(o.inicio_retorno_em,o.retorno_base_em))+'</p>'+
            '<p><b>Observação:</b> '+esc(o.observacao||'Sem observações')+'</p></details>'+
          (isOperator()?'<div class="history-actions"><button class="history-edit" data-edit-occ="'+o.id+'">EDITAR</button>'+
            '<button class="history-delete" data-delete-occ="'+o.id+'">EXCLUIR</button></div>':'')+
          '</article>';
      }).join('')+'</div></section>';
  }).join('');
  tbody.innerHTML=ordered.map(o=>{
    const v=vehicleById(o.viatura_id);
    const tq=qthElapsedMinutes(o),tr=minutesBetween(o.inicio_retorno_em,o.retorno_base_em);
    const tt=minutesBetween(o.saida_em||o.acionada_em,o.retorno_base_em||o.finalizado_em);
    return '<tr>'+
      '<td>'+esc(o.numero||'—')+'</td><td>'+esc(v?.nome||o.viatura_snapshot||'—')+'</td>'+
      '<td>'+esc(o.natureza||'—')+'</td><td>'+esc(o.bairro||'—')+'</td>'+
      '<td>'+esc(victimDestinationDisplay(o.destino))+'</td><td>'+esc(o.endereco||'—')+'</td>'+
      '<td>'+esc(occurrenceCrewText(o))+'</td>'+
      '<td>'+fmtTime(o.saida_em||o.acionada_em)+'</td><td>'+esc(qthDisplayTime(o))+'</td>'+
      '<td>'+fmtMinutes(tq)+'</td><td>'+fmtTime(o.inicio_retorno_em)+'</td>'+
      '<td>'+fmtTime(o.retorno_base_em)+'</td><td>'+fmtMinutes(tr)+'</td><td>'+fmtMinutes(tt)+'</td>'+
      '<td>'+esc(o.observacao||'—')+'</td>'+
      '<td>'+(isOperator()?'<div class="history-actions"><button class="history-edit" data-edit-occ="'+o.id+'">EDITAR</button>'+
        '<button class="history-delete" data-delete-occ="'+o.id+'">EXCLUIR</button></div>':'—')+'</td></tr>';
  }).join('');
  bindOccurrenceActions($('#history'));
}

function bindVehicleActions(root){
  bindSummaryEditors(root);
  root.querySelectorAll('[data-team-card]').forEach(card=>{
    card.onclick=e=>{
      if(e.target.closest('button,select,input,textarea,a,summary,details'))return;
      const v=vehicleById(card.dataset.v);
      const o=v?activeOccurrence(v):null;
      if(o&&o.plantao_id!==currentPlantao?.id)return;
      if(o&&['EM OCORRENCIA','RETORNANDO'].includes(norm(o.status))){
        openOccurrenceCrewCorrection(o.id);
      }else if(isOperator()&&v&&!isAnapolisVehicle(v)){
        openTeamModal(v.id);
      }else if(isOperator()){
        // v59: a equipe é montada só na aba MONTAR OU ALTERAR EQUIPE DO DIA.
        // Sem equipe/parcial: vai direto. Completa: mostra só "Alterar equipe".
        if(card.classList.contains('readiness-complete'))showCardTeamMenu(card,card.dataset.v);
        else goToTeamForVehicle(card.dataset.v);
      }
    };
  });
  root.querySelectorAll('[data-act="dispatch"]').forEach(b=>b.onclick=()=>openOccurrenceModal(b.dataset.v));
  root.querySelectorAll('[data-act="correct-occ-number"]').forEach(b=>b.onclick=()=>openNumberCorrection(b.dataset.o));
  root.querySelectorAll('[data-act="qth"]').forEach(b=>b.onclick=async()=>actionFailed(await setOccurrenceQth(b.dataset.o)));
  root.querySelectorAll('[data-act="qth-not-informed"]').forEach(b=>b.onclick=async()=>actionFailed(await setOccurrenceQthNotInformed(b.dataset.o)));
  root.querySelectorAll('[data-act="victim-destination"]').forEach(b=>b.onclick=()=>openVictimDestination(b.dataset.o));
  root.querySelectorAll('[data-act="qta"]').forEach(b=>b.onclick=async()=>actionFailed(await setOccurrenceQta(b.dataset.o,b.dataset.v)));
  root.querySelectorAll('[data-act="return"]').forEach(b=>b.onclick=async()=>actionFailed(await setReturning(b.dataset.o,b.dataset.v)));
  root.querySelectorAll('[data-late-occ]').forEach(b=>b.onclick=()=>openLateOccurrence(b.dataset.lateOcc));
  root.querySelectorAll('[data-undo-step]').forEach(b=>b.onclick=()=>undoStepFromMenu(b.dataset.undoStep,b.dataset.o));
  root.querySelectorAll('[data-act="arrive"]').forEach(b=>b.onclick=()=>openEffortArrivalModal(b.dataset.o,b.dataset.v));
  root.querySelectorAll('[data-act="edit-team"]').forEach(b=>b.onclick=()=>openOccurrenceCrewCorrection(b.dataset.o||activeOccurrence(vehicleById(b.dataset.v))?.id));
  root.querySelectorAll('[data-status]').forEach(b=>b.onclick=()=>setVehicleStatus(b.dataset.v,b.dataset.status));
  root.querySelectorAll('[data-status-select]').forEach(s=>s.onchange=()=>{if(s.value)setVehicleStatus(s.dataset.v,s.value)});
}
function bindOccurrenceActions(root){
  root.querySelectorAll('[data-edit-occ]').forEach(b=>b.onclick=()=>openOccurrenceEdit(b.dataset.editOcc));
  root.querySelectorAll('[data-delete-occ]').forEach(b=>b.onclick=()=>deleteOccurrence(b.dataset.deleteOcc));
}

/* ---------- Escala regional por texto copiado do WhatsApp ---------- */
// Todo reconhecimento é local. Não criar cadastros antes da confirmação.
let regionalWhatsappDraft=null;
let regionalWhatsappParseTimer=null;
function regionalWhatsappStatus(message,invalid=false){
  const el=$('#regionalWhatsappStatus');
  if(!el)return;
  el.textContent=message||'';
  el.classList.toggle('invalid',invalid);
}
function clearRegionalWhatsappDraft(){
  regionalWhatsappDraft=null;
  const review=$('#regionalWhatsappReview');
  if(review){review.innerHTML='';review.classList.add('hidden')}
  $('#regionalWhatsappApply')?.classList.add('hidden');
  if($('#regionalWhatsappApply'))$('#regionalWhatsappApply').disabled=true;
  if($('#saveTeam')){$('#saveTeam').disabled=false;$('#saveTeam').classList.remove('hidden');}
  $('#teamModal .quick-team-grid')?.classList.remove('hidden');
}
function resetRegionalWhatsappImporter(v){
  clearTimeout(regionalWhatsappParseTimer);regionalWhatsappParseTimer=null;
  clearRegionalWhatsappDraft();
  $('#teamModal .quick-team-grid').classList.remove('hidden');$('#saveTeam').classList.remove('hidden');
  const panel=$('#regionalWhatsappImporter');
  panel?.classList.toggle('hidden',!v||isAnapolisVehicle(v));
  $('#regionalWhatsappRaw').value='';
  regionalWhatsappStatus('Cole a mensagem da base para preencher a equipe. Cadastro de nomes novos somente ao confirmar.');
}
function regionalWhatsappSlot(key,v){
  const type=quickModalMode(v);
  if(type==='usb' && key==='nurse')return 'tech';
  return key;
}
function regionalWhatsappRoleForSlot(slot){
  return {driver:'Condutor',tech:'Técnico de Enfermagem',nurse:'Enfermeiro',doctor:'Médico'}[slot];
}
function regionalWhatsappCurrentCandidates(){
  if(!regionalWhatsappDraft)return [];
  return regionalWhatsappDraft.items.map(item=>{
    const resolution=resolveRegionalCrewName(item.name,item.key,professionals);
    const createNew=item.selectedId==='__NEW__';
    const selected=item.selectedId&&!createNew
      ?professionals.find(p=>p.id===item.selectedId && p.ativo!==false):null;
    return {...item,resolution,selected,createNew};
  });
}
function renderRegionalWhatsappReview(){
  const draft=regionalWhatsappDraft,review=$('#regionalWhatsappReview');
  if(!draft||!review)return;
  const v=vehicleById(draft.vehicleId);
  if(!v){regionalWhatsappStatus('Viatura não encontrada. Reabra a equipe.',true);return}
  const slots=regionalSlotsForVehicle(vehicleType(v));
  const rows=regionalWhatsappCurrentCandidates();
  const repeatedSlots=rows.filter((item,i)=>
    rows.findIndex(other=>other.slot===item.slot)!==i).map(item=>item.slot);
  const repeatedNames=rows.filter((item,i)=>
    rows.findIndex(other=>norm(other.name)===norm(item.name))!==i);
  const baseMismatch=draft.base&&coverageCityKey(v.bases?.nome)!==draft.base&&!draft.baseAcknowledged;
  const blocked=!!draft.warnings.length||!!repeatedSlots.length||!!repeatedNames.length||
    !!baseMismatch||!!activeOccurrence(v)||rows.some(item=>
      !slots.includes(item.slot) || item.resolution.status==='INVALID' ||
      (item.resolution.status!=='MATCHED' && item.resolution.status!=='NEW' && !item.selected && !item.createNew) ||
      (item.selected&&!regionalCanFillRole(item.selected,item.key))
    );
  let newCount=0;
  const lines=rows.map((item,index)=>{
    const resolution=item.resolution,existing=item.createNew?null:item.selected||resolution.professional;
    // Nome parcial, apelido ou homônimo: o operador escolhe quem é antes de escalar.
    const needsChoice=['CONFIRM','POSSIBLE_DUPLICATE','AMBIGUOUS','ROLE_REVIEW'].includes(resolution.status);
    const pool=resolution.candidates;
    const status=item.createNew
      ?(newCount++,'OUTRA PESSOA • será cadastrada na confirmação')
      :existing
      ?regionalCanFillRole(existing,item.key)?'CADASTRADO • '+displayName(existing):'FUNÇÃO NÃO HABILITADA: conferir no cadastro'
      :resolution.status==='NEW'
        ?(newCount++,'NOVO • será cadastrado na confirmação')
        :resolution.status==='INVALID'?'NOME INVÁLIDO'
        :pool.length>1?'QUEM É? '+pool.length+' cadastros parecidos':'CONFIRME SE É ESTA PESSOA';
    const choices=needsChoice
      ?'<select data-regional-candidate="'+index+'" aria-label="Escolher quem é '+esc(item.name)+'">'+
        '<option value="">ESCOLHER QUEM É '+esc(item.name.toUpperCase())+'</option>'+
        pool.map(p=>'<option value="'+esc(p.id)+'"'+(item.selectedId===p.id?' selected':'')+'>'+
          esc(displayName(p))+' — '+esc(p.nome_completo)+(regionalCanFillRole(p,item.key)?'':' (função não habilitada)')+'</option>').join('')+
        '<option value="__NEW__"'+(item.createNew?' selected':'')+'>É OUTRA PESSOA — CADASTRAR NOVO</option></select>'
      :'';
    const fromMessage=existing&&norm(item.name)!==norm(displayName(existing))?'<small>Na mensagem: '+esc(item.name)+'</small>':'';
    if(!needsChoice&&resolution.status!=='INVALID')return '<div class="regional-wa-confirmed"><strong>'+esc(REGIONAL_ROLE[item.key]?.label||item.key)+'</strong><span>'+esc(existing?displayName(existing):item.name)+'</span>'+fromMessage+'<small>'+esc(status)+'</small></div>';
    return '<div class="regional-wa-person '+(existing&&regionalCanFillRole(existing,item.key)||item.createNew?'matched':resolution.status==='NEW'?'new':'needs-review')+'">'+
      '<div class="regional-wa-person-top"><b>'+esc(REGIONAL_ROLE[item.key]?.label||item.key)+'</b>'+
        '<span>'+esc(status)+'</span></div>'+
      '<input data-regional-name="'+index+'" maxlength="120" autocomplete="off" value="'+esc(item.name)+'" aria-label="Nome de '+esc(REGIONAL_ROLE[item.key]?.label||item.key)+'">'+
      choices+'</div>';
  });
  review.innerHTML=(baseMismatch?'<label class="regional-wa-base-check"><input type="checkbox" id="regionalBaseAcknowledge"> A mensagem cita '+esc(draft.base)+'. Confirmo que estou escalando '+esc(v.nome||v.codigo)+' da base '+esc(v.bases?.nome||'')+'.</label>':'')+lines.join('')+
    (draft.warnings.length?'<p class="regional-wa-warning">'+esc(draft.warnings.join(' • '))+'</p>':'');
  review.classList.remove('hidden');
  const baseCheck=$('#regionalBaseAcknowledge');if(baseCheck)baseCheck.onchange=()=>{draft.baseAcknowledged=baseCheck.checked;renderRegionalWhatsappReview();};
  review.querySelectorAll('[data-regional-name]').forEach(input=>{
    input.onchange=()=>{
      const item=draft.items[Number(input.dataset.regionalName)];
      item.name=input.value.trim();item.selectedId=null;
      renderRegionalWhatsappReview();
    };
  });
  review.querySelectorAll('[data-regional-candidate]').forEach(select=>{
    select.onchange=()=>{
      draft.items[Number(select.dataset.regionalCandidate)].selectedId=select.value||null;
      renderRegionalWhatsappReview();
    };
  });
  if(baseMismatch)regionalWhatsappStatus('A mensagem indica '+draft.base+
    ', mas a viatura pertence à base '+(v.bases?.nome||'desconhecida')+'. Confira antes de importar.',true);
  else if(activeOccurrence(v))regionalWhatsappStatus('A viatura está em ocorrência. Não altere a guarnição enquanto estiver empenhada.',true);
  else if(repeatedSlots.length||repeatedNames.length)regionalWhatsappStatus('A mensagem possui função ou nome repetido. Ajuste antes de salvar.',true);
  else if(blocked)regionalWhatsappStatus('Escolha quem é cada pessoa marcada (cadastro existente ou outra pessoa) antes de confirmar.',true);
  else regionalWhatsappStatus(rows.length+' profissional(is) reconhecido(s). '+newCount+
    ' nome(s) novo(s). Clique em Confirmar equipe para salvar. Cadastros reconhecidos serão reutilizados.');
  $('#regionalWhatsappApply').classList.remove('hidden');
  $('#regionalWhatsappApply').disabled=blocked;
  // Não permitir salvar a tela comum sem antes resolver os nomes novos.
  $('#saveTeam').disabled=true;
  $('#teamModal .quick-team-grid').classList.add('hidden');$('#saveTeam').classList.add('hidden');
}
function parseRegionalWhatsappIntoTeam(){
  clearTimeout(regionalWhatsappParseTimer);regionalWhatsappParseTimer=null;
  const v=vehicleById(selectedTeamVehicle);
  if(!v||isAnapolisVehicle(v))return;
  const parsed=parseRegionalCrewClipboard($('#regionalWhatsappRaw').value);
  if(parsed.error){
    const importing=!!regionalWhatsappDraft||!!$('#regionalWhatsappRaw').value.trim();
    clearRegionalWhatsappDraft();
    if(importing){$('#saveTeam').disabled=true;$('#saveTeam').classList.add('hidden');$('#teamModal .quick-team-grid').classList.add('hidden');}
    regionalWhatsappStatus(parsed.error+(importing?' Corrija o texto ou use Limpar para voltar à edição manual.':''),true);return;
  }
  const supported=regionalSlotsForVehicle(vehicleType(v));
  const items=parsed.members.map(m=>({...m,slot:regionalWhatsappSlot(m.key,v),selectedId:null}));
  regionalWhatsappDraft={vehicleId:v.id,base:parsed.base,warnings:[...parsed.warnings],
    items,raw:$('#regionalWhatsappRaw').value};
  for(const item of items){
    if(!supported.includes(item.slot))regionalWhatsappDraft.warnings.push(
      'A função '+(REGIONAL_ROLE[item.key]?.label||item.key)+' não corresponde à equipe da '+(v.nome||v.codigo)+'.'
    );
    const cfg=quickCfg()[item.slot];
    if(cfg){
      $(cfg.input).value=item.name;
      $(cfg.hidden).value='';
      updateQuickSelectionState(item.slot);
    }
  }
  renderRegionalWhatsappReview();
}
async function saveRegionalWhatsappIntoTeam(){
  const draft=regionalWhatsappDraft,v=vehicleById(draft?.vehicleId);
  if(!isOperator()||!canEditOpenShift()||!v||isAnapolisVehicle(v)||!currentPlantao)return;
  if(draft.vehicleId!==selectedTeamVehicle||$('#regionalWhatsappApply').disabled)return;
  if($('#regionalWhatsappRaw').value!==draft.raw){parseRegionalWhatsappIntoTeam();return;}

  // Reavaliar diretamente antes de gravar. Nunca confiar só no HTML da prévia.
  const rows=regionalWhatsappCurrentCandidates();
  const allowed=regionalSlotsForVehicle(vehicleType(v));
  if((draft.base&&coverageCityKey(v.bases?.nome)!==draft.base&&!draft.baseAcknowledged)||!rows.length||draft.warnings.length||
    rows.some(r=>!allowed.includes(r.slot)||!r.name.trim()||
      (!r.selected&&!r.createNew&&r.resolution.status!=='MATCHED'&&r.resolution.status!=='NEW'))||
    new Set(rows.map(r=>r.slot)).size!==rows.length||
    new Set(rows.map(r=>norm(r.name))).size!==rows.length){
    return alert('Revise os nomes e as funções antes de confirmar a importação.');
  }
  if(activeOccurrence(v))return alert('A viatura está em ocorrência. Não é permitido substituir a guarnição.');
  const prepared=rows.map(r=>({...r,person:r.createNew?null:r.selected||r.resolution.professional||null}));
  const ids=prepared.filter(r=>r.person).map(r=>r.person.id);
  if(new Set(ids).size!==ids.length)return alert('O mesmo profissional aparece em mais de uma posição.');
  for(const item of prepared){
    if(item.person&&!regionalCanFillRole(item.person,item.key))
      return alert('A função de '+displayName(item.person)+' não corresponde à informada na mensagem.');
    if(item.person){
      const assigned=activeTeamRows().find(m=>m.profissional_id===item.person.id);
      if(assigned&&assigned.viatura_id!==v.id)
        return alert(displayName(item.person)+' já está escalado em outra viatura. Confirme a movimentação manualmente.');
      const currentRole=currentQuickMember(v.id,item.slot);
      if(assigned&&assigned.viatura_id===v.id&&assigned.id!==currentRole?.id)
        return alert(displayName(item.person)+' já está em outra função nesta viatura. Confira a distribuição de funções.');
    }
  }
  const plantaoId=currentPlantao.id;
  const button=$('#regionalWhatsappApply'),original=button.textContent;
  button.disabled=true;button.textContent='CADASTRANDO E SALVANDO...';
  try{
    const result=await offline.userAction('Importar equipe da base '+(v.bases?.nome||''),async()=>{
      if(currentPlantao?.id!==plantaoId||norm(currentPlantao.status)!=='ABERTO')
        throw new Error('O plantão mudou. Reabra a janela da equipe.');
      let created=0,linked=0;
      for(const item of prepared){
        let id=item.person?.id;
        if(!id){
          const now=new Date().toISOString();
          const role=REGIONAL_ROLE[item.key].databaseRole;
          const newName=item.name.trim();
          const payload={
            nome_completo:newName,nome_de_guerra:newName,nome_exibicao:newName,
            funcao_sistema:role,funcoes_habilitadas:[role],
            categoria_origem:'WHATSAPP REGIONAL',ativo:true,notificar_padrao:false,
            observacao:'Cadastro provisório por escala regional colada do WhatsApp; conferir nome completo.',
            data_cadastro:now,atualizado_em:now
          };
          const response=await supabase.from('profissionais').insert(payload).select('id').single();
          if(response.error)throw response.error;
          id=response.data?.id;
          if(!id)throw new Error('Não foi possível cadastrar '+newName+'.');
          created++;
        }
        const current=currentQuickMember(v.id,item.slot);
        if(current?.profissional_id===id)continue; // manter sem recriar
        if(current){
          const ended=await supabase.from('equipe_plantao').update({
            status:'INATIVO',saiu_em:new Date().toISOString()
          }).eq('id',current.id);
          if(ended.error)throw ended.error;
        }
        const save=await supabase.from('equipe_plantao').insert({
          plantao_id:plantaoId,profissional_id:id,nome_snapshot:item.person?.nome_completo||item.name,
          funcao:regionalWhatsappRoleForSlot(item.slot),tipo_escala:'FIXO EM VIATURA',
          viatura_id:v.id,viatura_snapshot:v.nome,status:'ATIVO',
          entrou_em:new Date().toISOString(),origem_escala:'WHATSAPP_REGIONAL'
        }).select('id').single();
        if(save.error)throw save.error;
        linked++;
      }
      if(created||linked)markOperationalDirty();
      return {created,linked};
    });
    if(result?.error)throw new Error(result.error.message||String(result.error));
    if(!result||typeof result.created!=='number')throw new Error('A confirmação não retornou o resultado esperado.');
    clearRegionalWhatsappDraft();
    selectedTeamVehicle=null;quickDriverReference=null;quickDriverOriginal=null;
    closeModal('teamModal');
    professionals=[];
    await loadAll(selectedDate());
    setSync('Equipe regional registrada: '+result.linked+' vínculo(s) e '+result.created+
      ' novo(s) cadastro(s) provisório(s).','ok');
  }catch(error){
    regionalWhatsappStatus('Falha ao importar a equipe: '+(error.message||error)+
      '. Revise os dados; a operação local será cancelada se não foi concluída.',true);
    console.error('Falha ao salvar equipe importada',error);
  }finally{
    button.textContent=original;
    button.disabled=!regionalWhatsappDraft;
  }
}

/* ---------- quick team ---------- */
function allowedForField(p,key){
  if(key==='driver')return hasProfessionalFunction(p,'Condutor');
  if(key==='tech')return hasProfessionalFunction(p,'Técnico de Enfermagem')||hasProfessionalFunction(p,'Enfermeiro');
  if(key==='nurse')return hasProfessionalFunction(p,'Enfermeiro');
  if(key==='doctor')return hasProfessionalFunction(p,'Médico');
  if(key==='moto')return hasProfessionalFunction(p,'Motolância')||hasProfessionalFunction(p,'Condutor');
  return true;
}
// Militar pode ser escalado em qualquer função militar (condutor, rádio, TARM,
// sanitária, lavador), sem aviso (06/12). A função do cadastro só serve para
// mostrar primeiro os nomes daquela função. Enfermagem e médico continuam
// exigindo a habilitação do cadastro.
function canTakeField(p,key){return ['driver','moto'].includes(key)||allowedForField(p,key)||techInNurseSlot(p,key)}
// Enfermeira pode ficar na vaga de técnica sem aviso; técnica na vaga de
// enfermeira é aceita, mas só depois de o operador confirmar (06/12).
function techInNurseSlot(p,key){
  return key==='nurse'&&!!p&&!allowedForField(p,'nurse')&&hasProfessionalFunction(p,'Técnico de Enfermagem');
}
async function confirmTechInNurseSlot(p,key){
  if(!techInNurseSlot(p,key))return true;
  return uiAsk(displayName(p)+' é TÉCNICA(O) DE ENFERMAGEM, não enfermeira(o).\n\nContinuar mesmo assim e escalar na vaga de ENFERMEIRO?');
}
// Pessoal de base descentralizada (06/12): etiqueta na lista e ordem pela base
// que está sendo escalada (descentralizada = eles primeiro; Anápolis = depois).
function regionalPersonTag(p){
  if(!p?.base_descentralizada)return '';
  const bases=(p.bases_atuacao||[]).filter(Boolean).join(' / ').toUpperCase();
  return '<span class="regional-person-tag">BASE DESCENTRALIZADA'+(bases?' · '+esc(bases):'')+'</span>';
}
function escalationVehicle(){
  return $('#teamModal')?.classList.contains('show')?vehicleById(selectedTeamVehicle):null;
}
function sortByEscalationBase(list){
  const v=escalationVehicle();
  const regional=!!v&&!isAnapolisVehicle(v);
  const base=norm(v?.bases?.nome);
  const rank=p=>{
    const isReg=!!p.base_descentralizada;
    if(!regional)return isReg?1:0;
    if(isReg&&(p.bases_atuacao||[]).some(b=>norm(b)===base))return 0;
    return isReg?1:2;
  };
  return list.map((p,i)=>[p,i]).sort((a,b)=>rank(a[0])-rank(b[0])||a[1]-b[1]).map(x=>x[0]);
}
function searchForField(key,match,limit=15,q=''){
  const found=sortByEscalationBase(professionals.filter(p=>match(p)&&canTakeField(p,key)));
  const order=new Map(found.map((p,i)=>[p.id,i]));
  // Nome digitado manda; função do cadastro e base desempatam. Na vaga de
  // enfermeiro as enfermeiras vêm sempre antes das técnicas.
  return rankPeople(found,q,p=>(allowedForField(p,key)?(key==='nurse'?1000:30):0)+
    (key==='moto'&&hasProfessionalFunction(p,'Motolância')?20:0)-order.get(p.id)/1000).slice(0,limit);
}
function currentByRole(vId,key){
  return activeTeamRows().find(m=>m.viatura_id===vId && (teamRoleKey(m)===key || (key==='tech'&&teamRoleKey(m)==='nurse'))) || null;
}
function quickCfg(){
  return {
    driver:{input:'#qtDriver',hidden:'#qtDriverId',results:'#qtDriverResults',current:'#qtDriverCurrent',remove:'#qtDriverRemove'},
    tech:{input:'#qtTech',hidden:'#qtTechId',results:'#qtTechResults',current:'#qtTechCurrent',remove:'#qtTechRemove'},
    nurse:{input:'#qtNurse',hidden:'#qtNurseId',results:'#qtNurseResults',current:'#qtNurseCurrent',remove:'#qtNurseRemove'},
    doctor:{input:'#qtDoctor',hidden:'#qtDoctorId',results:'#qtDoctorResults',current:'#qtDoctorCurrent',remove:'#qtDoctorRemove'}
  };
}
function quickModalMode(v){
  const t=vehicleType(v);
  if(t.includes('MOTO'))return 'moto';
  if(t.includes('USA'))return 'usa';
  if(t.includes('USB'))return 'usb';
  return 'generic';
}
function effectiveQuickRole(key){
  const v=vehicleById(selectedTeamVehicle);
  return quickModalMode(v)==='moto' && (key==='driver'||key==='tech') ? 'moto' : key;
}
function currentQuickMember(vId,key){
  const v=vehicleById(vId);
  if(quickModalMode(v)==='moto'){
    const fn=key==='driver'?'MOTOLANCIA 1':key==='tech'?'MOTOLANCIA 2':null;
    if(!fn)return null;
    return activeTeamRows().find(m=>m.viatura_id===vId && norm(m.funcao)===fn)||null;
  }
  return currentByRole(vId,key);
}
/* v60t: "Como escalar" vira dois botões FIXO / REVEZAMENTO (mesmo padrão da permuta).
   O select continua existindo (escondido) e é a fonte do valor; os botões só espelham. */
function installPlacementButtons(wrapper,select){
  if(select.dataset.btns)return;
  select.dataset.btns='1';
  const box=document.createElement('div');
  box.className='placement-btns';
  box.innerHTML='<button type="button" data-placement="FIXO">FIXO</button><button type="button" data-placement="REVEZAMENTO">REVEZAMENTO</button>';
  select.after(box);
  select.classList.add('placement-select-hidden');
  const label=wrapper.querySelector('label');if(label)label.textContent='Modo';
  wrapper.querySelector('[data-quick-placement-hint]')?.classList.add('hidden');
  const proto=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value');
  const sync=()=>box.querySelectorAll('[data-placement]').forEach(b=>b.classList.toggle('active',b.dataset.placement===proto.get.call(select)));
  Object.defineProperty(select,'value',{configurable:true,get(){return proto.get.call(this)},set(v){proto.set.call(this,v);sync();}});
  select.addEventListener('change',sync);
  box.querySelectorAll('[data-placement]').forEach(b=>b.onclick=()=>{
    if(proto.get.call(select)===b.dataset.placement)return;
    select.value=b.dataset.placement;
    select.dispatchEvent(new Event('change'));
  });
  sync();
}
function configureQuickTeamFields(v){
  const mode=quickModalMode(v);
  const fields={
    driver:document.querySelector('#teamModal [data-role="driver"]'),
    tech:document.querySelector('#teamModal [data-role="tech"]'),
    nurse:document.querySelector('#teamModal [data-role="nurse"]'),
    doctor:document.querySelector('#teamModal [data-role="doctor"]')
  };
  // Médico não fica fixo em viatura: escala médica própria em Montar equipe (05/12).
  // v59y: USA de base descentralizada escala o médico aqui mesmo (não tem a escala médica de Anápolis).
  const visible=mode==='moto'?['driver','tech']:mode==='usa'?(isAnapolisVehicle(v)?['driver','nurse']:['driver','nurse','doctor']):mode==='usb'?['driver','tech']:Object.keys(fields).filter(k=>k!=='doctor');
  Object.entries(fields).forEach(([k,el])=>el?.classList.toggle('hidden',!visible.includes(k)));
  for(const [key,element] of Object.entries(fields)){
    const select=element?.querySelector('[data-quick-placement] select');
    const wrapper=element?.querySelector('[data-quick-placement]');
    if(!select||!wrapper)continue;
    // v59z2: base descentralizada não tem revezamento: some o 'Como escalar' (sempre fixo).
    const canRotate=isAnapolisVehicle(v)&&(mode==='usa'||mode==='usb')&&(
      key==='driver'||(mode==='usa'&&key==='nurse')||(mode==='usb'&&key==='tech')
    );
    wrapper.classList.toggle('hidden',!canRotate);
    installPlacementButtons(wrapper,select);
    select.value='FIXO';
    select.onchange=()=>{
      const hint=element.querySelector('[data-quick-placement-hint]');
      if(hint)hint.textContent=select.value==='REVEZAMENTO'
        ? 'Compartilhado: entra na fila de '+mode.toUpperCase()+', sem ficar fixo nesta viatura.'
        : 'Fixo: profissional vinculado a esta viatura.';
      updateQuickSelectionState(key);
    };
  }
  Object.entries(fields).forEach(([key,el])=>{
    const register=el?.querySelector('[data-quick-register]');
    if(!register)return;
    const role=effectiveQuickRole(key);
    const title={
      driver:'CONDUTOR',tech:'TÉCNICO / ENFERMEIRO',nurse:'ENFERMEIRO',
      doctor:'MÉDICO',moto:'PILOTO'
    }[role]||'PROFISSIONAL';
    register.textContent='+ CADASTRAR '+title;
  });

  if(mode==='moto'){
    fields.driver.querySelector('label').textContent='MOTOLÂNCIA 1';
    fields.tech.querySelector('label').textContent='MOTOLÂNCIA 2';
    $('#qtDriver').placeholder='Digite o nome do piloto 1';
    $('#qtTech').placeholder='Digite o nome do piloto 2';
  }else{
    fields.driver.querySelector('label').textContent='CONDUTOR';
    fields.tech.querySelector('label').textContent='TÉCNICO DE ENFERMAGEM';
    $('#qtDriver').placeholder='Digite o nome do condutor';
    $('#qtTech').placeholder='Digite o nome do técnico ou enfermeiro';
  }
}
function professionalLabel(p,key){
  const short=displayName(p);
  const full=(p?.nome_completo||'').toUpperCase();
  return short===full ? full : short+' — '+full;
}
function defaultRoleForKey(key){
  return {driver:'Condutor',moto:'Motolância',tech:'Técnico de Enfermagem',nurse:'Enfermeiro',doctor:'Médico'}[key]||'Condutor';
}
function openQuickRegistration(name,key,input,hidden){
  pendingQuickRegistration={key,input,hidden};
  $('#quickRegName').value=String(name||'').trim();
  $('#quickRegWar').value='';
  $('#quickRegRole').value=defaultRoleForKey(key);
  openModal('quickRegisterModal');
}
function showAutocomplete(box,list,key,input,hidden){
  box.innerHTML=list.length
    ? list.map(p=>'<button type="button" class="autocomplete-result" data-prof="'+p.id+'"><b>'+esc(professionalLabel(p,key))+'</b>'+regionalPersonTag(p)+'<small>'+esc(p.funcao_sistema||'')+'</small></button>').join('')
    : '<div class="autocomplete-empty">Nenhum profissional encontrado. Use o botão CADASTRAR acima para incluir este nome.</div>';
  box.classList.add('show');
  if(list.length)markFirstSuggestion(box);
  box.querySelectorAll('[data-prof]').forEach(b=>b.onclick=async()=>{
    const p=professionals.find(x=>x.id===b.dataset.prof);
    if(!await confirmTechInNurseSlot(p,key))return;
    input.value=professionalLabel(p,key);
    hidden.value=p.id;
    hidden.dispatchEvent(new Event('change',{bubbles:true}));
    box.classList.remove('show');
  });
}
function quickAutocomplete(key,preserveSelection=false){
  const cfg=quickCfg()[key],input=$(cfg.input),hidden=$(cfg.hidden),box=$(cfg.results),q=norm(input.value);
  const role=effectiveQuickRole(key);
  if(!preserveSelection){hidden.value='';updateQuickSelectionState(key);}
  if(!q)return hideSuggestions(box);
  const list=searchForField(role,p=>searchMatches(p,q),15,q);
  if(!list.length&&retryEmptySearch(box,()=>{if(document.activeElement===input)quickAutocomplete(key,preserveSelection);}))return;
  showAutocomplete(box,list,role,input,hidden);
}
function bindQuickInputs(){
  Object.entries(quickCfg()).forEach(([key,cfg])=>{
    const input=$(cfg.input),remove=$(cfg.remove);
    const register=$('#teamModal [data-quick-register="'+key+'"]');
    if(register){
      register.onclick=()=>{
        if(!isOperator())return alert('Somente operadores podem cadastrar profissionais.');
        openQuickRegistration(input.value,effectiveQuickRole(key),input,$(cfg.hidden));
      };
    }
    if(!input.dataset.bound){
      input.dataset.bound='1';
      input.addEventListener('input',()=>quickAutocomplete(key));
      $(cfg.hidden).addEventListener('change',()=>updateQuickSelectionState(key));
      input.addEventListener('keydown',e=>{if(e.key==='Escape')$(cfg.results).classList.remove('show')});
    }
    remove.onclick=()=>{
      $(cfg.hidden).value='__REMOVE__';
      input.value='';
      $(cfg.current).textContent='Será removido ao salvar.';
      $(cfg.results).classList.remove('show');
      remove.classList.remove('show');
      updateQuickSelectionState(key);
    };
  });
}
const quickTeamInitial=new Map();

function updateQuickSelectionState(key){
  const initial=quickTeamInitial.get(key);
  if(!initial)return;
  const cfg=quickCfg()[key],id=$(cfg.hidden).value;
  const mode=$('#'+cfg.hidden.slice(1).replace(/Id$/,'Mode'))?.value||'FIXO';
  const badge=$('#teamModal [data-quick-status="'+key+'"]');
  const removing=id==='__REMOVE__';
  const changed=!!id&&(id!==initial.id||mode!==initial.mode);
  const assigned=!!initial.id&&!removing&&!changed;
  badge.className='quick-team-status '+(removing?'is-pending':changed?'is-pending':assigned?'is-assigned':'is-vacant');
  badge.textContent=removing?'SERÁ REMOVIDO':changed?'A CONFIRMAR':assigned?'JÁ ESCALADO':'NÃO ESCALADO';
  if(key==='driver'&&quickDriverReference){
    $('#qtDriverPredicted').setAttribute('aria-pressed',String(id===quickDriverReference.profissional_id));
  }
  // FIXO / REVEZAMENTO só aparece quando entra alguém que não é o titular previsto.
  const wrapper=document.querySelector('#teamModal [data-quick-placement="'+key+'"]');
  const titular=key==='driver'?quickDriverReference?.profissional_id:null;
  const showPlacement=!!id&&!removing&&id!==initial.id&&id!==titular;
  if(wrapper)wrapper.classList.toggle('quick-placement-collapsed',!showPlacement);
  if(key==='driver')quickDriverScaleInfo(removing?null:(id!==initial.id?id:null));
}

let quickDriverReference=null;
let quickDriverOriginal=null;

function linkedRotationDriver(reference){
  return reference?activeTeamRows().find(m=>teamRoleKey(m)==='driver'&&isRotationMember(m)&&
    m.titular_profissional_id===reference.profissional_id&&m.ala_escala===reference.ala&&
    m.turno_escala===reference.turno):null;
}

function driverScaleMetadata(reference,type){
  return {
    titular_profissional_id:reference.profissional_id,
    nome_titular_escala:fixedReferenceName(reference),
    tipo_alteracao_escala:type,
    ala_escala:reference.ala,
    turno_escala:reference.turno
  };
}

/* ---------- permuta de militares condutores (regra pela pessoa) ---------- */
// Quem está na escala do dia nunca é permuta (mesmo trocando de viatura).
// Quem não está precisa de decisão: permuta por um titular da escala ou extra.
let driverScaleRows=null,driverScaleKey='';
function anapolisDriverRows(){
  return activeTeamRows().filter(m=>teamRoleKey(m)==='driver'&&
    (m.viatura_id?isAnapolisVehicle(vehicleById(m.viatura_id)):isRotationMember(m)));
}
async function todayDriverScale(){
  const ctx=activeScaleReference();
  const {data,error}=await supabase.from('escala_fixa_anapolis')
    .select('id,codigo_viatura,profissional_id,nome_referencia')
    .eq('ala',ctx.ala).eq('turno',ctx.turno).eq('ativo',true);
  if(error)throw error;
  driverScaleRows=(data||[]).map(row=>({...row,ala:ctx.ala,turno:ctx.turno}));
  driverScaleKey=ctx.ala+'|'+ctx.turno;
  return driverScaleRows;
}
let driverScaleLoading=false;
function cachedDriverScale(){
  const ctx=activeScaleReference();
  if(driverScaleKey===ctx.ala+'|'+ctx.turno)return driverScaleRows;
  // Carrega a escala do dia uma vez e redesenha (selo no card e observações do Livro).
  if(!driverScaleLoading&&session&&currentPlantao){
    driverScaleLoading=true;
    todayDriverScale().then(()=>{renderAll();refreshExpressDriversIfVisible();if($('#book')?.classList.contains('active'))renderBook();})
      .catch(()=>{}).finally(()=>{driverScaleLoading=false;});
  }
  return null;
}
function driverRowVehicleLabel(m){
  if(m.viatura_id)return vehicleById(m.viatura_id)?.nome||m.viatura_snapshot||'';
  return 'revezamento '+(m.revezamento_tipo_viatura||'');
}
function scaleRowLabel(row){
  const name=professionalNameById(row.profissional_id)||row.nome_referencia||'—';
  const v=vehicleByCode(row.codigo_viatura);
  return name+(v?' (titular da '+(v.nome||row.codigo_viatura)+')':'');
}
function permutaBadgeHtml(m){
  if(!m||teamRoleKey(m)!=='driver'||!(m.viatura_id?isAnapolisVehicle(vehicleById(m.viatura_id)):isRotationMember(m)))return '';
  const scale=cachedDriverScale();
  if(!scale)return '';
  const c=classifyDriverRow(m,scale);
  if(c.state==='permuta')return '<small class="crew-permuta-badge">⇄ permuta de '+esc(professionalNameById(c.scaleRow.profissional_id)||c.scaleRow.nome_referencia||'')+'</small>';
  if(c.state==='extra')return '<small class="crew-permuta-badge is-extra">extra / reforço</small>';
  if(c.state==='decide'&&canEditQuiet())return '<button type="button" class="crew-permuta-badge is-pending" data-permuta-review="1">PERMUTA OU EXTRA?</button>';
  return '';
}
// Condutores de Anápolis fora da escala de hoje que ainda pedem decisão (v59).
function pendingDecisionDrivers(){
  const scale=cachedDriverScale();
  if(!scale)return [];
  return anapolisDriverRows().filter(m=>classifyDriverRow(m,scale).state==='decide');
}
function expressPendingDriversHtml(){
  const onCard=id=>!!id&&scaleRows.some(r=>vehicleByCode(r.codigo_viatura)?.id===id);
  const rows=canEditQuiet()?pendingDecisionDrivers().filter(m=>!onCard(m.viatura_id)):[];
  if(!rows.length)return '';
  return '<section class="express-pending-drivers" id="expressPendingDrivers"><b>⚠ Condutor fora da escala de hoje: é permuta ou extra?</b>'+
    rows.map(m=>'<div class="express-pending-row" data-exp-pending-vehicle="'+esc(m.viatura_id||'')+'"><span><strong>'+
      esc(displayName(m.profissionais)||m.nome_snapshot||'—')+'</strong> · '+esc(driverRowVehicleLabel(m))+'</span>'+
      '<button type="button" class="btn primary" data-permuta-review="1">DECIDIR</button></div>').join('')+'</section>';
}
/* ---------- v59: card do painel leva para a aba MONTAR OU ALTERAR EQUIPE DO DIA ---------- */
function closeCardTeamMenu(){
  document.querySelectorAll('.card-team-menu').forEach(x=>x.remove());
}
function showCardTeamMenu(card,vId){
  const had=card.querySelector('.card-team-menu');
  closeCardTeamMenu();
  if(had)return;
  const v=vehicleById(vId);
  const menu=document.createElement('div');
  menu.className='card-team-menu';
  menu.innerHTML='<button type="button" class="card-team-menu-btn">✎ Alterar equipe da '+esc(v?.nome||'viatura')+'</button>';
  menu.querySelector('button').onclick=e=>{e.stopPropagation();closeCardTeamMenu();goToTeamForVehicle(vId);};
  menu.onclick=e=>e.stopPropagation();
  card.appendChild(menu);
}
document.addEventListener('click',e=>{if(!e.target.closest('.card-team-menu,[data-team-card]'))closeCardTeamMenu();});
function teamTargetForVehicle(v){
  if(!v)return $('#expressDriverGrid');
  if(!isAnapolisVehicle(v)){
    const card=document.querySelector('#regionalQuickScaleGrid [data-v="'+v.id+'"]');
    return card||null;
  }
  return document.querySelector('#expressDriverGrid [data-exp-vehicle="'+v.id+'"]')||
    document.querySelector('#expressPendingDrivers [data-exp-pending-vehicle="'+v.id+'"]')||
    document.querySelector('#expressDriverGrid [data-exp-type="'+(vehicleType(v).includes('USA')?'USA':'USB')+'"]');
}
async function goToTeamForVehicle(vId,{review=false}={}){
  closeCardTeamMenu();
  if(!isOperator())return;
  if(await openPage('team')===false)return;
  if(activeTeamScope()!=='operational'&&await showTeamScope('operational')===false)return;
  const v=vehicleById(vId);
  let target=null;
  for(let i=0;i<50&&!target;i++){
    await new Promise(r=>setTimeout(r,i?100:350));
    target=teamTargetForVehicle(v);
  }
  if(target){
    target.scrollIntoView({behavior:'smooth',block:'center'});
    target.classList.remove('team-goto-highlight');void target.offsetWidth;
    target.classList.add('team-goto-highlight');
    setTimeout(()=>target.classList.remove('team-goto-highlight'),4500);
  }
  if(review)reviewDriverPermutas({force:true});
}
function askDriverPermuta(m,options){
  return new Promise(resolve=>{
    const name=displayName(m.profissionais)||m.nome_snapshot||'Este condutor';
    const ctx=activeScaleReference();
    $('#driverPermutaTitle').textContent=name+' não está na escala de hoje';
    $('#driverPermutaInfo').textContent='Escala ALA '+ctx.ala+' '+ctx.turno+' • '+driverRowVehicleLabel(m)+
      '. Diga se ele está de permuta (tirando o serviço de um titular da escala) ou se é extra.';
    const list=$('#driverPermutaOptions');
    list.innerHTML=(options.length?options.map((row,i)=>'<button type="button" class="btn driver-permuta-option" data-permuta-index="'+i+'">⇄ PERMUTA por '+esc(scaleRowLabel(row))+'</button>').join('')
      :'<p class="driver-permuta-empty">Todos os titulares da escala de hoje já estão em serviço ou com permuta.</p>')+
      '<button type="button" class="btn driver-permuta-extra" data-permuta-extra="1">EXTRA / REFORÇO (sem permuta)</button>';
    const finish=value=>{list.onclick=null;$('#driverPermutaLater').onclick=null;$('#driverPermutaModal').classList.remove('show');resolve(value);};
    list.onclick=e=>{
      const pick=e.target.closest('[data-permuta-index]');
      if(pick)return finish({type:'PERMUTA',titular:options[Number(pick.dataset.permutaIndex)]});
      if(e.target.closest('[data-permuta-extra]'))return finish({type:'EXTRA'});
    };
    $('#driverPermutaLater').onclick=()=>finish(null);
    $('#driverPermutaModal').classList.add('show');
  });
}
let driverPermutaReviewBusy=false;
// "Decidir depois" não pergunta de novo nos salvamentos automáticos; o aviso no card reabre.
const snoozedPermutaRows=new Set();
async function reviewDriverPermutas({force=false,interactive=!scaleAutosaveRunning}={}){
  if(driverPermutaReviewBusy||!currentPlantao||!canEditOpenShift())return;
  driverPermutaReviewBusy=true;
  let changed=false;
  try{
    const scale=await todayDriverScale();
    const internalServing=new Set(internalScaleRows.filter(row=>row.plantao_id===currentPlantao?.id&&norm(row.status)==='ATIVO'&&row.profissional_id).map(row=>row.profissional_id));
    for(const m of anapolisDriverRows()){
      const c=classifyDriverRow(m,scale);
      let update=null,notice='';
      if(c.state==='scale'&&norm(m.tipo_alteracao_escala)==='PERMUTA'){
        // Titular da escala em outra viatura: troca de viatura, não permuta.
        update={tipo_alteracao_escala:m.titular_profissional_id===m.profissional_id?(isRotationMember(m)?'REVEZAMENTO':'FIXO'):'TROCA_VIATURA'};
        notice=(displayName(m.profissionais)||m.nome_snapshot)+' está na escala de hoje ('+scaleRowLabel(c.scaleRow)+'). Registrado como troca de viatura, não como permuta.';
      }else if(c.state==='decide'){
        if(snoozedPermutaRows.has(m.id)&&!force&&!presetPermutaChoices.has(m.profissional_id))continue;
        // Salvamento automático nunca abre pergunta: o aviso fica no card.
        if(!interactive&&!presetPermutaChoices.has(m.profissional_id))continue;
        const preset=presetPermutaChoices.get(m.profissional_id);
        presetPermutaChoices.delete(m.profissional_id);
        const choice=preset&&(preset.type==='EXTRA'||preset.titular)?preset:await askDriverPermuta(m,pendingTitulars(scale,anapolisDriverRows(),m.id,internalServing));
        if(!choice){snoozedPermutaRows.add(m.id);continue;}
        snoozedPermutaRows.delete(m.id);
        const ctx=activeScaleReference();
        update=choice.type==='PERMUTA'
          ?{titular_profissional_id:choice.titular.profissional_id,nome_titular_escala:fixedReferenceName(choice.titular),tipo_alteracao_escala:'PERMUTA',ala_escala:ctx.ala,turno_escala:ctx.turno}
          :{titular_profissional_id:null,nome_titular_escala:null,tipo_alteracao_escala:'EXTRA',ala_escala:ctx.ala,turno_escala:ctx.turno};
      }
      if(!update)continue;
      const ok=await offline.userAction(update.tipo_alteracao_escala==='PERMUTA'?'Registrar permuta':'Atualizar escala do condutor',async()=>{
        const {error}=await supabase.from('equipe_plantao').update(update).eq('id',m.id).eq('status','ATIVO');
        if(error)throw error;
        return true;
      });
      if(!actionFailed(ok)){changed=true;Object.assign(m,update);if(notice)alert(notice);}
    }
  }catch(error){alert('Não foi possível conferir as permutas: '+(error.message||error));}
  finally{driverPermutaReviewBusy=false;}
  if(changed){markOperationalDirty();await loadAll(selectedDate());await refreshBookProjection().catch(()=>{});}
  else renderAll();
  refreshExpressDriversIfVisible();
}
function refreshExpressDriversIfVisible(){
  if($('#team')?.classList.contains('active')&&scaleRows.length)renderExpressDrivers();
}
// Condutores em serviço que não aparecem no quadro de viaturas do Livro
// (revezamento sem viatura vinculada, extra): uma linha nas observações (05/12).
function bookUnlistedDriverLine(){
  const codes=['USA01','USA02','USA06','USB01','USB02','USB03','USB04','USB05','USB06'];
  const shown=new Set();
  for(const code of codes){
    const v=vehicleByCode(code);
    if(!v||!isAnapolisVehicle(v))continue;
    const m=vehicleMembers(v).find(x=>teamRoleKey(x)==='driver');
    if(m){shown.add(m.profissional_id);continue;}
    const reference=bookDriverFixedRows.find(row=>vehicleByCode(row.codigo_viatura)?.id===v.id);
    const linked=reference?.profissional_id?linkedRotationDriver(reference):null;
    if(linked&&driverRotationAllowsMember(linked,vehicleType(v).includes('USA')?'USA':'USB'))shown.add(linked.profissional_id);
  }
  const rest=anapolisDriverRows().filter(m=>!m.viatura_id&&!shown.has(m.profissional_id));
  if(!rest.length)return '';
  return 'CONDUTORES TAMBÉM DE SERVIÇO (REVEZAMENTO): '+rest.map(m=>(displayName(m.profissionais)||m.nome_snapshot)+
    (norm(m.tipo_alteracao_escala)==='EXTRA'?' (extra)':'')).join(', ')+'.';
}
function bookPermutaObservationLines(){
  const scale=cachedDriverScale()||[];
  return permutaObservationLines(anapolisDriverRows().map(m=>({m,c:classifyDriverRow(m,scale)}))
    .filter(({c})=>c.state==='permuta'&&!isServingInShift(c.scaleRow.profissional_id))
    .map(({m,c})=>({substituto:displayName(m.profissionais)||m.nome_snapshot,
      titular:professionalNameById(c.scaleRow.profissional_id)||c.scaleRow.nome_referencia,
      viatura:m.viatura_id?(vehicleById(m.viatura_id)?.nome||m.viatura_snapshot):'',
      modo:isRotationMember(m)?'REVEZAMENTO':'FIXO'})));
}

/* ---------- Equipe prevista ("ainda não chegou") e escala médica (05/12) ---------- */
// PREVISTO: escalado, mas ainda não chegou. Não aparece para empenho nem na fila
// (activeTeamRows só lista ATIVO). Ao chegar vira ATIVO; no revezamento o
// operador escolhe se entra como primeiro da fila.
function previstoRows(){
  return team.filter(m=>norm(m.status)==='PREVISTO');
}
function previstoFor(v,role){
  return previstoRows().find(m=>m.viatura_id===v.id&&(teamRoleKey(m)===role||(role==='tech'&&teamRoleKey(m)==='nurse')))||null;
}
function previstoSlotHtml(m,role,label=roleLabel(role)){
  return '<div class="crew-slot is-late"><div class="crew-role">'+esc(label)+'</div><div class="crew-name">'+
    esc(displayName(m.profissionais)||m.nome_snapshot||'—')+'</div><div class="crew-late-row"><span class="crew-late-tag">NÃO CHEGOU</span>'+
    (isOperator()&&isOpenShift(currentPlantao)?'<button type="button" class="crew-arrived-btn" data-arrived="'+esc(m.id)+'">✓ CHEGOU</button>':'')+'</div></div>';
}
function renderNotArrivedBar(){
  const anchor=$('#vehicles');
  if(!anchor)return;
  let bar=$('#notArrivedBar');
  if(!bar){bar=document.createElement('div');bar.id='notArrivedBar';bar.className='not-arrived-bar';anchor.parentNode.insertBefore(bar,anchor);}
  const rows=isOpenShift(currentPlantao)?previstoRows():[];
  bar.hidden=!rows.length;
  bar.innerHTML=rows.length?'<b>NÃO CHEGARAM</b> '+rows.map(m=>
    '<span class="not-arrived-person">'+esc(displayName(m.profissionais)||m.nome_snapshot||'—')+' <small>'+esc(roleLabel(teamRoleKey(m)))+' · '+
    esc(m.viatura_id?(vehicleById(m.viatura_id)?.nome||m.viatura_snapshot||''):'revezamento')+'</small>'+
    (isOperator()?' <button type="button" class="crew-arrived-btn" data-arrived="'+esc(m.id)+'">✓ CHEGOU</button>':'')+'</span>').join(''):'';
}
async function markNotArrived(ids){
  if(!ids.length||!currentPlantao)return;
  await offline.userAction('Marcar quem ainda não chegou',async()=>{
    for(const proId of ids){
      const row=activeTeamRows().find(m=>m.profissional_id===proId);
      if(!row||memberIsBusy(row))continue; // v64: quem está em ocorrência não sai do ATIVO
      const {error}=await supabase.from('equipe_plantao').update({status:'PREVISTO'}).eq('id',row.id).eq('status','ATIVO');
      if(error)throw error;
    }
    return true;
  });
  await loadAll(selectedDate());
}
async function markArrived(rowId){
  const row=team.find(m=>m.id===rowId);
  if(!row||norm(row.status)!=='PREVISTO'||!canEditOpenShift())return;
  const name=displayName(row.profissionais)||row.nome_snapshot||'O profissional';
  let entrou=new Date().toISOString();
  if(isRotationMember(row)&&await uiAsk(name+' chegou.\n\nQual posição na fila do revezamento?',{ok:'PRIMEIRO DA FILA',cancel:'FIM DA FILA'})){
    entrou=currentPlantao?.iniciado_em||entrou;
  }
  await offline.userAction('Registrar chegada de '+name,async()=>{
    const {error}=await supabase.from('equipe_plantao').update({status:'ATIVO',entrou_em:entrou,ultimo_retorno_em:null}).eq('id',row.id).eq('status','PREVISTO');
    if(error)throw error;
    return true;
  });
  markOperationalDirty();
  await loadAll(selectedDate());
  if($('#expressDriverGrid'))await loadExpressScale().catch(()=>{});
  await settleNoDriver();
}
document.addEventListener('click',e=>{
  const b=e.target.closest('[data-arrived]');
  if(!b)return;
  e.preventDefault();e.stopPropagation();
  markArrived(b.dataset.arrived).catch(error=>alert(error.message||error));
},true);

/* v60g: condutor escalado nas USA/USB de Anápolis — "ainda não chegou" e "programar saída" direto no card. */
document.addEventListener('click',async e=>{
  const late=e.target.closest('[data-exp-late]'),exit=e.target.closest('[data-exp-exit]');
  if(!late&&!exit)return;
  e.preventDefault();e.stopPropagation();
  if(exit)return openEarlyExitModal(exit.dataset.expExit);
  const row=team.find(m=>m.id===late.dataset.expLate);
  if(!row||!canEditOpenShift())return;
  if(memberIsBusy(row))return alert('O condutor está em atendimento. Aguarde o retorno.');
  const name=displayName(row.profissionais)||row.nome_snapshot||'O condutor';
  if(!await uiAsk(name+' ainda não chegou?\n\nEle sai do revezamento e do empenho até você clicar em CHEGOU.'))return;
  markNotArrived([row.profissional_id]).then(()=>{markOperationalDirty();return loadExpressScale?.()}).catch(error=>alert(error.message||error));
},true);
// Escala médica do plantão: médicos não ficam fixos em viatura.
function doctorScaleRows(){
  return team.filter(m=>['ATIVO','PREVISTO'].includes(norm(m.status))&&teamRoleKey(m)==='doctor'&&!m.viatura_id);
}
function renderDoctorScale(){
  const list=$('#doctorScaleList');
  if(!list)return;
  const rows=doctorScaleRows();
  const editable=canEditQuiet();
  list.innerHTML=rows.length?rows.map(m=>{
    const previsto=norm(m.status)==='PREVISTO';
    return '<div class="doctor-scale-row'+(previsto?' is-previsto':' is-scaled')+'"><b>'+esc(displayName(m.profissionais)||m.nome_snapshot||'—')+'</b>'+
      (previsto?'<small>⏳ ainda não chegou</small>':'<small>'+(memberIsBusy(m)?'em atendimento':'na base')+'</small>')+
      (editable?(previsto?'<button type="button" class="crew-arrived-btn" data-arrived="'+esc(m.id)+'">CHEGOU</button>':
        '<button type="button" class="btn" data-doctor-late="'+esc(m.id)+'">Não chegou</button>')+
        '<button type="button" class="btn danger" data-doctor-remove="'+esc(m.id)+'">Desescalar</button>':'')+'</div>';
  }).join(''):'<p class="doctor-scale-empty">Nenhum médico escalado neste plantão.</p>';
}
function doctorScaleAutocomplete(){
  const input=$('#doctorScaleSearch'),box=$('#doctorScaleResults');
  const q=norm(input.value);
  if(!q)return hideSuggestions(box);
  const inScale=new Set(doctorScaleRows().map(m=>m.profissional_id));
  const list=rankPeople(professionals.filter(p=>allowedForField(p,'doctor')&&!inScale.has(p.id)&&searchMatches(p,q)),q).slice(0,12);
  if(!list.length&&retryEmptySearch(box,doctorScaleAutocomplete))return;
  box.innerHTML=(list.length?list.map(p=>'<button type="button" class="autocomplete-result" data-doctor-add="'+esc(p.id)+'"><b>'+esc(displayName(p))+'</b>'+regionalPersonTag(p)+'<small>'+esc(p.nome_completo)+'</small></button>').join(''):
    '<div class="autocomplete-empty">Nenhum médico encontrado.</div>')+'<button type="button" class="autocomplete-result" data-doctor-register="1"><b>+ CADASTRAR MÉDICO</b></button>';
  box.classList.add('show');
  if(list.length)markFirstSuggestion(box);
}
async function addDoctorToScale(proId){
  const p=professionals.find(x=>x.id===proId);
  if(!p||!canEditOpenShift())return;
  if(!currentPlantao)await ensurePlantaoForBook();
  if(activeTeamRows().some(m=>m.profissional_id===p.id))return alert(displayName(p)+' já está escalado(a) neste plantão.');
  await offline.userAction('Escalar médico no plantão',async()=>{
    const {error}=await supabase.from('equipe_plantao').insert({
      plantao_id:currentPlantao.id,profissional_id:p.id,nome_snapshot:p.nome_completo,funcao:'Médico',
      tipo_escala:'REVEZAMENTO',viatura_id:null,viatura_snapshot:null,grupo_revezamento:null,revezamento_tipo_viatura:'USA',
      status:'ATIVO',entrou_em:new Date().toISOString(),origem_escala:'ESCALA_MEDICA'
    });
    if(error)throw error;
    return true;
  });
  $('#doctorScaleSearch').value='';$('#doctorScaleResults').classList.remove('show');
  markOperationalDirty();
  $('#doctorScaleSearch')?.focus();
  await loadAll(selectedDate());
  // O cursor volta para a busca para escalar o próximo médico.
  const again=$('#doctorScaleSearch');
  if(again&&!document.querySelector('.modal.show,dialog[open]')&&(document.activeElement===document.body||document.activeElement===again||!document.activeElement)){
    again.focus();
  }
}
async function updateDoctorRow(rowId,patch,label){
  const row=team.find(m=>m.id===rowId);
  if(!row||!canEditOpenShift())return;
  if(patch.status==='INATIVO'&&memberIsBusy(row))return alert('Aguarde o fim da ocorrência para tirar este médico.');
  await offline.userAction(label,async()=>{
    const {error}=await supabase.from('equipe_plantao').update(patch).eq('id',row.id);
    if(error)throw error;
    return true;
  });
  markOperationalDirty();
  await loadAll(selectedDate());
}
document.addEventListener('input',e=>{if(e.target?.id==='doctorScaleSearch')doctorScaleAutocomplete();});
document.addEventListener('click',e=>{
  if(e.target.closest('#doctorScaleSearch,#doctorScaleResults'))return;
  $('#doctorScaleResults')?.classList.remove('show');
});
document.addEventListener('click',e=>{
  const add=e.target.closest('[data-doctor-add]'),rm=e.target.closest('[data-doctor-remove]'),late=e.target.closest('[data-doctor-late]'),reg=e.target.closest('[data-doctor-register]');
  if(!add&&!rm&&!late&&!reg)return;
  e.preventDefault();
  const run=add?addDoctorToScale(add.dataset.doctorAdd)
    :rm?uiAsk('Tirar este médico do plantão?').then(yes=>yes?updateDoctorRow(rm.dataset.doctorRemove,{status:'INATIVO',saiu_em:new Date().toISOString()},'Tirar médico do plantão'):null)
    :late?updateDoctorRow(late.dataset.doctorLate,{status:'PREVISTO'},'Médico ainda não chegou')
    :Promise.resolve(openQuickRegistration($('#doctorScaleSearch').value,'doctor',null,null));
  run.catch(error=>alert(error.message||error));
});

// Janela Equipe rápida: mostrar FIXO/REVEZAMENTO e a situação da escala só quando
// o nome escolhido não é o titular previsto (05/12).
const presetPermutaChoices=new Map();
function quickDriverScaleInfo(id){
  const box=$('#qtDriverScaleInfo');
  if(!box)return;
  const titular=quickDriverReference?.profissional_id||null;
  const scale=cachedDriverScale();
  if(!id||id==='__REMOVE__'||id===titular||!scale||!isAnapolisVehicle(vehicleById(selectedTeamVehicle))){box.classList.add('hidden');box.innerHTML='';return;}
  const own=scale.find(r=>r.profissional_id===id);
  if(own){
    box.className='quick-scale-info is-scale';
    box.textContent='✔ Está na escala de hoje ('+scaleRowLabel(own)+'): troca de viatura, não é permuta.';
    return;
  }
  const serving=new Set(internalScaleRows.filter(r=>r.plantao_id===currentPlantao?.id&&norm(r.status)==='ATIVO'&&r.profissional_id).map(r=>r.profissional_id));
  const options=pendingTitulars(scale,anapolisDriverRows(),null,serving);
  const preferred=options.find(r=>r.profissional_id===titular);
  const ordered=preferred?[preferred,...options.filter(r=>r!==preferred)]:options;
  box.className='quick-scale-info is-permuta';
  box.innerHTML='<b>Fora da escala de hoje.</b> Está tirando o serviço de quem?'+
    '<select id="qtDriverPermutaTitular"><option value="">Escolher depois</option>'+
    ordered.map(r=>'<option value="'+esc(r.profissional_id)+'">⇄ Permuta por '+esc(scaleRowLabel(r))+'</option>').join('')+
    '<option value="__EXTRA__">Extra / reforço (sem permuta)</option></select>';
}
function readQuickTeamExtras(){
  const keys=[['driver','#qtDriverId'],['tech','#qtTechId'],['nurse','#qtNurseId']];
  const notArrived=keys.filter(([key,sel])=>$('#teamModal [data-quick-not-arrived="'+key+'"]')?.checked&&$(sel).value&&$(sel).value!=='__REMOVE__')
    .map(([,sel])=>$(sel).value);
  const driverId=$('#qtDriverId').value,choice=$('#qtDriverPermutaTitular')?.value||'';
  if(driverId&&choice){
    const scale=cachedDriverScale()||[];
    presetPermutaChoices.set(driverId,choice==='__EXTRA__'?{type:'EXTRA'}:{type:'PERMUTA',titular:scale.find(r=>r.profissional_id===choice)});
  }
  return {notArrived};
}

async function quickDriverSlot(v,plantao){
  if(!v||!isAnapolisVehicle(v)||!['usa','usb'].includes(quickModalMode(v)))return null;
  const ctx=activeScaleReference();
  const {data,error}=await supabase.from('escala_fixa_anapolis')
    .select('id,codigo_viatura,profissional_id,nome_referencia')
    .eq('ala',ctx.ala).eq('turno',ctx.turno).eq('ativo',true);
  if(error)throw error;
  const slot=(data||[]).find(row=>vehicleByCode(row.codigo_viatura)?.id===v.id);
  return slot?.profissional_id?{...slot,plantaoId:plantao.id,vehicleId:v.id,ala:ctx.ala,turno:ctx.turno}:null;
}

// v60s: "+ ESCALAR CONDUTOR" (viatura sem titular) abre só o campo do condutor.
let teamModalDriverOnly=false;
async function openTeamModal(vId,opts={}){
  if(!canEditOpenShift())return;
  teamModalDriverOnly=!!opts?.driverOnly;
  if(!currentPlantao)await ensurePlantaoForBook();
  await ensureProfessionals();
  const plantao=currentPlantao;
  const v=vehicleById(vId);
  if(!plantao)return;
  let reference;
  try{reference=await quickDriverSlot(v,plantao)}
  catch(error){return alert('Não foi possível consultar o titular previsto: '+(error.message||error))}
  if(currentPlantao?.id!==plantao?.id||!canEditOpenShift())return;
  selectedTeamVehicle=vId;
  resetRegionalWhatsappImporter(v);
  quickDriverReference=reference;
  quickTeamInitial.clear();
  $$('#teamModal [data-quick-not-arrived]').forEach(box=>{box.checked=false;});
  if(!cachedDriverScale())todayDriverScale().catch(()=>{});
  const permuta=$('#qtDriverPermuta');
  const driverInput=$('#qtDriver');
  const driverId=$('#qtDriverId');
  quickDriverOriginal=currentQuickMember(vId,'driver')||linkedRotationDriver(reference);
  const titular=professionals.find(p=>p.id===reference?.profissional_id);
  $('#qtDriverReference').classList.toggle('hidden',!reference);
  $('#qtDriverPredicted').textContent=reference?(professionalNameById(reference.profissional_id)||reference.nome_referencia):'';
  $('#teamModalTitle').textContent='Equipe da '+(v?.nome||v?.codigo||'viatura');
  bindQuickInputs();
  configureQuickTeamFields(v);
  if(teamModalDriverOnly)['tech','nurse','doctor'].forEach(k=>document.querySelector('#teamModal [data-role="'+k+'"]')?.classList.add('hidden'));
  document.querySelector('#teamModal')?.classList.toggle('driver-only',teamModalDriverOnly);
  Object.entries(quickCfg()).forEach(([key,cfg])=>{
    const cur=key==='driver'?quickDriverOriginal:currentQuickMember(vId,key);
    const placement=$('#'+cfg.hidden.slice(1).replace(/Id$/,'Mode'));
    if(placement&&isRotationMember(cur)){
      placement.value='REVEZAMENTO';
      placement.onchange();
    }
    const pro=cur && (
      professionals.find(p=>p.id===cur.profissional_id) ||
      cur.profissionais ||
      {nome_completo:cur.nome_snapshot||'PROFISSIONAL ESCALADO'}
    );
    // Exibe a equipe já gravada no próprio campo: ao adicionar outra função,
    // não é necessário escolher novamente condutor, técnico, enfermeiro ou médico.
    $(cfg.input).value=pro?professionalLabel(pro,effectiveQuickRole(key)):'';
    $(cfg.hidden).value=cur?.profissional_id||'';
    quickTeamInitial.set(key,{id:cur?.profissional_id||'',mode:placement?.value||'FIXO'});
    updateQuickSelectionState(key);
    $(cfg.results).innerHTML='';
    $(cfg.results).classList.remove('show');
    $(cfg.current).innerHTML=cur
      ?'<span class="quick-current-label">JÁ ESCALADO</span> <strong class="quick-current-name">'+
        esc(displayName(pro))+'</strong> <small class="quick-current-note">• mantido ao salvar</small>'
      :'Nenhum profissional nesta função.';
    $(cfg.current).closest('.quick-current')?.classList.toggle('has-person',!!cur);
    $(cfg.remove).classList.toggle('show',!!cur);
  });
  function setDriverPermuta(enabled){
    permuta.setAttribute('aria-pressed',String(enabled));
    permuta.textContent=enabled?'CANCELAR PERMUTA':'PERMUTA';
    driverInput.readOnly=false;
    if(reference)driverInput.placeholder=enabled?'Digite o nome de quem vai substituir o titular':'Digite ou selecione o condutor';
    $('#teamModal [data-quick-register="driver"]').disabled=false;
  }
  const existingPermuta=!!reference&&quickDriverOriginal?.titular_profissional_id===reference.profissional_id&&
    quickDriverOriginal.profissional_id!==reference.profissional_id&&norm(quickDriverOriginal.tipo_alteracao_escala)==='PERMUTA';
  const useTitular=()=>{
    driverInput.value=titular?professionalLabel(titular,'driver'):reference.nome_referencia;
    driverId.value=reference.profissional_id;
    setDriverPermuta(false);
    updateQuickSelectionState('driver');
  };
  setDriverPermuta(existingPermuta);
  $('#qtDriverPredicted').onclick=reference?useTitular:null;
  permuta.onclick=()=>{
    const enabled=permuta.getAttribute('aria-pressed')!=='true';
    setDriverPermuta(enabled);
    $('#qtDriverResults').classList.remove('show');
    if(enabled){
      driverInput.value='';
      driverId.value='';
      driverInput.focus();
    }else{
      const original=professionals.find(p=>p.id===quickDriverOriginal?.profissional_id)||quickDriverOriginal?.profissionais;
      driverInput.value=original?professionalLabel(original,'driver'):'';
      driverId.value=quickDriverOriginal?.profissional_id||'';
    }
    updateQuickSelectionState('driver');
  };
  openModal('teamModal');
  // Cursor na primeira vaga ainda vazia.
  setTimeout(()=>{
    const fields=Object.values(quickCfg()).map(cfg=>$(cfg.input)).filter(i=>i&&!i.readOnly&&i.offsetParent);
    (fields.find(i=>!i.value)||fields[0])?.focus();
  },30);
}
// v64c: quem está "ainda não chegou" (PREVISTO) num lugar não pode ficar também ATIVO em outro.
function previstoRowOf(proId){return team.find(m=>norm(m.status)==='PREVISTO'&&m.profissional_id===proId)||null;}
async function closePrevistoRows(filter,now=new Date().toISOString()){
  const rows=team.filter(m=>norm(m.status)==='PREVISTO'&&filter(m));
  for(const m of rows){
    const {error}=await supabase.from('equipe_plantao').update({status:'INATIVO',saiu_em:now}).eq('id',m.id).eq('status','PREVISTO');
    if(error)throw error;
  }
  if(rows.length)markOperationalDirty();
  return rows.length;
}
async function deactivateTeamRow(m,now){
  if(memberIsBusy(m))throw new Error('Este integrante está em atendimento. Aguarde o retorno ou use a correção da equipe da ocorrência.');
  const r=await supabase.from('equipe_plantao').update({status:'INATIVO',saiu_em:now}).eq('id',m.id);
  if(r.error)throw r.error;
  markOperationalDirty();
}
function preservePermutaMetadata(row,metadata){
  if(norm(row?.tipo_alteracao_escala)!=='PERMUTA')return metadata||{};
  return {...metadata,...Object.fromEntries(['titular_profissional_id','nome_titular_escala','tipo_alteracao_escala','ala_escala','turno_escala'].map(key=>[key,row[key]??null]))};
}
async function assignProfessionalToVehicle(proId,vId,funcao,source='EDICAO_RAPIDA',transferApproved=false,driverMetadata=null){
  if(!currentPlantao)await ensurePlantaoForBook();
  let pro=professionals.find(p=>p.id===proId);
  let v=vehicleById(vId);
  // v65f: a lista local pode estar vazia/desatualizada durante um recarregamento; busca direto no banco.
  if(!pro&&proId){
    const r=await supabase.from('profissionais').select('id,legacy_id,nome_completo,nome_de_guerra,nome_exibicao,nomes_anteriores,funcao_sistema,funcoes_habilitadas,categoria_origem,topico_ntfy,ativo,base_descentralizada,bases_atuacao').eq('id',proId).maybeSingle();
    if(r.data){pro=r.data;if(!professionals.some(p=>p.id===pro.id))professionals.push(pro);}
  }
  if(!v&&vId){
    const r=await supabase.from('viaturas').select('*').eq('id',vId).maybeSingle();
    if(r.data){v=vehicleWithDisplayName({...r.data});if(!vehicles.some(x=>x.id===v.id))vehicles.push(v);}
  }
  if(!pro)throw new Error(proId?'Profissional não encontrado no cadastro ativo. Confira se está ATIVO.':'Profissional não informado.');
  if(!v)throw new Error(vId?'Viatura não encontrada. Atualize a página (Ctrl + F5).':'Escolha a viatura antes de salvar.');
  const now=new Date().toISOString();
  const currentSameRole=norm(funcao).includes('TECN')&&vehicleType(v).includes('USB')
    ?currentByRole(vId,'tech'):activeTeamRows().find(m=>m.viatura_id===vId&&norm(m.funcao)===norm(funcao));
  if(currentSameRole?.profissional_id===proId){
    if(driverMetadata){
      const {error}=await supabase.from('equipe_plantao').update(preservePermutaMetadata(currentSameRole,driverMetadata)).eq('id',currentSameRole.id);
      if(error)throw error;
      markOperationalDirty();
    }
    return true;
  }
  const elsewhere=activeTeamRows().find(m=>m.profissional_id===proId && m.id!==currentSameRole?.id);
  if(activeOccurrence(v))throw new Error('Para mudar a guarnição deste atendimento, use o lápis da equipe da ocorrência.');
  if(elsewhere){
    if(memberIsBusy(elsewhere))throw new Error('Este profissional está em atendimento. Aguarde o retorno para transferir.');
    const oldV=vehicleById(elsewhere.viatura_id);
    if(!transferApproved&&!await uiConfirm(pro.nome_completo+' já está em '+(oldV?.nome||elsewhere.viatura_snapshot||'outra escala')+'.\n\nDeseja transferir para '+v.nome+'?'))return false;
  }
  const prevRow=previstoRowOf(proId);
  if(prevRow&&!elsewhere&&!transferApproved&&!await uiConfirm(pro.nome_completo+' está marcado como "não chegou" na '+
    (vehicleById(prevRow.viatura_id)?.nome||prevRow.viatura_snapshot||'outra posição')+'.\n\nEscalar na '+v.nome+' e tirar de lá?'))return false;
  if(currentSameRole)await deactivateTeamRow(currentSameRole,now);
  await closePrevistoRows(m=>m.profissional_id===proId,now);
  const placement={funcao,tipo_escala:'FIXO EM VIATURA',viatura_id:vId,viatura_snapshot:v.nome,
    grupo_revezamento:null,revezamento_tipo_viatura:null,origem_escala:source,...preservePermutaMetadata(elsewhere,driverMetadata)};
  const ins=elsewhere?await supabase.from('equipe_plantao').update(placement).eq('id',elsewhere.id).eq('status','ATIVO').select('id').single():
    await supabase.from('equipe_plantao').insert({
    plantao_id:currentPlantao.id,profissional_id:proId,nome_snapshot:pro.nome_completo,funcao,tipo_escala:'FIXO EM VIATURA',
    viatura_id:vId,viatura_snapshot:v.nome,status:'ATIVO',entrou_em:now,...placement
  }).select('id').single();
  if(ins.error)throw ins.error;
  const o=activeOccurrence(v);
  if(o){
    const eo=await supabase.from('equipe_ocorrencia').upsert({
      ocorrencia_id:o.id,profissional_id:proId,funcao,nome_snapshot:pro.nome_completo,viatura_id:vId,viatura_snapshot:v.nome,tipo_escala_no_momento:'FIXO EM VIATURA'
    },{onConflict:'ocorrencia_id,profissional_id'});
    if(eo.error)throw eo.error;
  }
  markOperationalDirty();
  return true;
}
async function saveQuickTeam(...args){
  const extras=readQuickTeamExtras();
  const result=await offline.userAction('Salvar equipe da viatura',()=>saveQuickTeamLocal(...args));
  await reviewDriverPermutas();
  // v64: só marca "não chegou" se a equipe foi mesmo gravada.
  if(result===true&&extras.notArrived.length)await markNotArrived(extras.notArrived);
  await settleNoDriver().catch(error=>alert(error.message||error));
  return result;
}
async function saveQuickTeamLocal(){
  if(!canEditOpenShift()||!currentPlantao||!selectedTeamVehicle)return;
  if($('#saveTeam').disabled)return;
  const v=vehicleById(selectedTeamVehicle);
  if(!isAnapolisVehicle(v)&&$('#regionalWhatsappRaw').value.trim()){parseRegionalWhatsappIntoTeam();return;}
  const mode=quickModalMode(v);
  const rows=mode==='moto'
    ? [
        ['driver','#qtDriverId','Motolância 1','moto'],
        ['tech','#qtTechId','Motolância 2','moto']
      ]
    : mode==='usa'
      ? [
          ['driver','#qtDriverId','Condutor','driver'],
          ['nurse','#qtNurseId','Enfermeiro','nurse'],
          ['doctor','#qtDoctorId','Médico','doctor']
        ]
      : mode==='usb'
        ? [
            ['driver','#qtDriverId','Condutor','driver'],
            ['tech','#qtTechId','Técnico de Enfermagem','tech']
          ]
        : [
            ['driver','#qtDriverId','Condutor','driver'],
            ['tech','#qtTechId','Técnico de Enfermagem','tech'],
            ['nurse','#qtNurseId','Enfermeiro','nurse'],
            ['doctor','#qtDoctorId','Médico','doctor']
          ];
  if(teamModalDriverOnly)rows.splice(0,rows.length,...rows.filter(r=>r[0]==='driver'));
  const reference=quickDriverReference;
  const selectedDriver=$('#qtDriverId').value;
  const isPermuta=!!reference&&!!selectedDriver&&selectedDriver!=='__REMOVE__'&&
    selectedDriver!==reference.profissional_id&&
    (selectedDriver!==quickDriverOriginal?.profissional_id||norm(quickDriverOriginal?.tipo_alteracao_escala)==='PERMUTA');
  if(reference&&(reference.plantaoId!==currentPlantao.id||reference.vehicleId!==selectedTeamVehicle||
    reference.ala!==activeScaleReference().ala||reference.turno!==activeScaleReference().turno)){
    return alert('A escala mudou. Reabra a Equipe rápida.');
  }
  $('#saveTeam').disabled=true;$('#saveTeam').textContent='SALVANDO...';
  try{
    // v59z2: a lista de profissionais pode ter sido esvaziada pela atualização de 10 em 10 min.
    await ensureProfessionals();
    for(const [key,idSel,funcao,allowedKey] of rows){
      let value=$(idSel).value;
      const cfg=quickCfg()[key];
      const typed=$(cfg.input).value.trim();
      if(!value&&typed){
        const matching=professionals.filter(p=>canTakeField(p,allowedKey)&&
          [p.nome_completo,p.nome_de_guerra,professionalLabel(p,allowedKey),displayName(p)].some(name=>name&&norm(name)===norm(typed)));
        if(matching.length!==1)throw new Error('Selecione o nome de '+roleLabel(allowedKey)+' na lista antes de salvar.');
        value=matching[0].id;
        $(idSel).value=value;
      }
      const placement=$('#'+idSel.slice(1).replace(/Id$/,'Mode'));
      const wantsRotation=(mode==='usa'||mode==='usb')&&placement?.value==='REVEZAMENTO';
      if(!value)continue;
      const initial=quickTeamInitial.get(key);
      if(value===initial?.id&&(placement?.value||'FIXO')===initial.mode)continue;
      const cur=key==='driver'?quickDriverOriginal:currentQuickMember(selectedTeamVehicle,key);
      const driverMetadata=key==='driver'&&reference?driverScaleMetadata(reference,
        // Permuta não é mais deduzida pela viatura: quem não é titular sai como
        // troca e a revisão (reviewDriverPermutas) pergunta se é permuta e por quem.
        value===reference.profissional_id?(wantsRotation?'REVEZAMENTO':'FIXO'):
          (value===quickDriverOriginal?.profissional_id&&norm(quickDriverOriginal?.tipo_alteracao_escala)==='PERMUTA')?'PERMUTA':'TROCA_VIATURA'):null;
      if(value==='__REMOVE__'){
        if(cur)await deactivateTeamRow(cur,new Date().toISOString());
        continue;
      }
      // O atalho rápido antes salvava TODOS como fixos, mesmo quando o operador
      // pretendia colocá-los na fila. A escolha explícita corrige a divergência.
      // Não altera o registro de ninguém se o operador não confirmar SALVAR.
      if(cur?.profissional_id===value&&wantsRotation===isRotationMember(cur)&&
        (!driverMetadata||Object.entries(driverMetadata).every(([field,saved])=>cur[field]===saved)||
          (!isPermuta&&value!==reference.profissional_id)))continue;
      const pro=professionals.find(p=>p.id===value);
      if(!pro||!canTakeField(pro,allowedKey))throw new Error('Profissional inválido para o campo '+(mode==='moto'?funcao:roleLabel(allowedKey))+'.');
      if(driverMetadata&&cur&&cur.profissional_id!==pro.id&&isRotationMember(cur)){
        if(memberIsBusy(cur))throw new Error('Aguarde o fim da ocorrência para trocar o condutor.');
      }
      if(wantsRotation){
        const type=mode.toUpperCase();
        const group=type+'_'+(key==='driver'?'CONDUTOR':type==='USA'?'ENFERMEIRO':'TECNICO');
        const rotationRole=key==='driver'?'Condutor':type==='USA'?'Enfermeiro':'Técnico de Enfermagem';
        const earlier=activeTeamRows().find(m=>m.profissional_id===pro.id);
        if(earlier&&!isRotationMember(earlier)){
          const otherVehicle=vehicleById(earlier.viatura_id);
          if(!await uiConfirm(displayName(pro)+' está FIXO em '+(otherVehicle?.nome||earlier.viatura_snapshot||'outra viatura')+
            '.\n\nAo continuar, ele deixará a posição fixa e entrará na fila de revezamento '+type+
            '. Deseja confirmar esta mudança?'))return;
        }
        if(driverMetadata&&cur&&cur.profissional_id!==pro.id){
          if(memberIsBusy(cur)||activeOccurrence(v))throw new Error('Aguarde o fim da ocorrência para trocar o condutor desta viatura.');
          await deactivateTeamRow(cur,new Date().toISOString());
        }
        await putProfessionalInRotation(pro,group,rotationRole,driverMetadata);
      }else{
        const saved=await assignProfessionalToVehicle(value,selectedTeamVehicle,funcao,'EDICAO_RAPIDA',false,driverMetadata);
        if(saved===false)return;
        if(driverMetadata&&cur&&cur.profissional_id!==pro.id&&isRotationMember(cur)){
          await deactivateTeamRow(cur,new Date().toISOString());
        }
      }
    }
    clearRegionalWhatsappDraft();
    closeModal('teamModal');
    selectedTeamVehicle=null;
    quickDriverReference=null;
    quickDriverOriginal=null;
    await loadAll(selectedDate());
    if(reference)await loadExpressScale();
    if(currentPlantao&&$('#book')?.classList.contains('active'))renderBook();
    return true;
  }catch(e){alert('Não foi possível salvar a equipe: '+(e.message||e))}
  finally{$('#saveTeam').disabled=false;$('#saveTeam').textContent='SALVAR EQUIPE'}
}

/* ---------- occurrence ---------- */
function populateVehicleSelect(selectEl,selected=null,allowEmpty=true){
  selectEl.innerHTML=(allowEmpty?'<option value="">SEM VIATURA / LANÇAMENTO MANUAL</option>':'')+
    vehicles.map(v=>'<option value="'+v.id+'">'+esc(v.nome||v.codigo)+' • '+esc(v.bases?.nome||'')+'</option>').join('');
  if(selected)selectEl.value=selected;
}
/* ---------- Guarnição confirmada pelo operador no acionamento ---------- */
function dispatchUsesCrewChoice(v){
  const type=vehicleType(v);
  return type.includes('USA')||type.includes('USB');
}
function dispatchSlotRoles(v){
  const type=vehicleType(v);
  return type.includes('USA')?['driver','nurse','doctor']:
    type.includes('USB')?['driver','tech']:[];
}
function dispatchRoleMatch(m,role,v){
  if(!m)return false;
  if(teamRoleKey(m)===role)return true;
  // Enfermeiro cadastrado como apoio técnico no USB é compatível com essa função.
  return role==='tech'&&teamRoleKey(m)==='nurse'&&
    (norm(m.grupo_revezamento).includes('USB_TECNICO')||
      (m.viatura_id===v.id&&vehicleType(v).includes('USB')));
}
// Médico registrado no banco, mas não escalado: participação avulsa somente
// nesta ocorrência. Não cria escala nem modifica a fila do revezamento.
function dispatchAdhocDoctorRow(p){
  return {
    id:'AVULSO:'+p.id,
    profissional_id:p.id,
    funcao:'Médico',
    profissionais:p,
    nome_snapshot:p.nome_completo,
    status:'ATIVO',
    viatura_id:null,
    tipo_escala:'AVULSO_ACIONAMENTO'
  };
}
function isDispatchAdhocDoctor(m){
  return !!m && m.tipo_escala==='AVULSO_ACIONAMENTO' &&
    String(m.id||'').startsWith('AVULSO:') && teamRoleKey(m)==='doctor';
}
function dispatchCrewOptions(v,role){
  if(!v)return [];
  const type=vehicleType(v).includes('USA')?'USA':'USB';
  const added=new Set();
  const choices=[];
  const append=m=>{
    if(!m||added.has(m.profissional_id)||memberIsBusy(m)||
       norm(m.status||'ATIVO')!=='ATIVO'||!dispatchRoleMatch(m,role,v))return;
    if(isRotationMember(m)&&earlyExitStatus(m)?.cutoff)return;
    if(!isRotationMember(m)&&m.viatura_id&&m.viatura_id!==v.id){
      const other=vehicleById(m.viatura_id);
      if(!other||other.base_id!==v.base_id)return;
    }
    // Revezamento de condutores respeita o tipo de unidade.
    if(isRotationMember(m)&&role==='driver'&&!driverRotationAllowsMember(m,type))return;
    if(isRotationMember(m)&&role!=='driver'&&role!=='doctor'&&
       !norm(m.grupo_revezamento).includes(type))return;
    added.add(m.profissional_id);
    choices.push(m);
  };
  const appendDoctorsOutsideScale=()=>{
    if(role!=='doctor')return;
    const scheduledIds=new Set(activeTeamRows().map(m=>m.profissional_id));
    professionals.filter(p=>p.ativo!==false&&hasProfessionalFunction(p,'Médico')&&
      !scheduledIds.has(p.id)).forEach(p=>append(dispatchAdhocDoctorRow(p)));
  };
  vehicleMembers(v).filter(m=>dispatchRoleMatch(m,role,v)).forEach(append);
  if(!isAnapolisVehicle(v)){
    // Bases descentralizadas não puxam profissionais do revezamento de
    // Anápolis. Só oferecem profissionais escalados da própria base.
    activeTeamRows().filter(m=>!isRotationMember(m)&&m.viatura_id&&m.viatura_id!==v.id&&
      dispatchRoleMatch(m,role,v)).forEach(append);
    appendDoctorsOutsideScale();
    return choices;
  }
  if(role==='doctor'){
    activeTeamRows().filter(m=>teamRoleKey(m)==='doctor'&&
      (isRotationMember(m)||!m.viatura_id)).sort((a,b)=>
      personBaseMinutes(b,type)-personBaseMinutes(a,type)).forEach(append);
  }else{
    priorityPeopleForRole(role,type,{rotationOnly:true}).forEach(append);
    if(role==='tech'){
      activeTeamRows().filter(m=>isRotationMember(m)&&teamRoleKey(m)==='nurse'&&
        norm(m.grupo_revezamento).includes('USB_TECNICO')).forEach(append);
    }
  }
  // Substituição pontual: permite selecionar outro fixo da mesma base, mas
  // exige confirmação explícita porque a viatura de origem perderá a função.
  activeTeamRows().filter(m=>!isRotationMember(m)&&m.viatura_id&&m.viatura_id!==v.id&&
    dispatchRoleMatch(m,role,v)).forEach(append);
  appendDoctorsOutsideScale();
  return choices;
}
function dispatchRoleName(role){
  return role==='tech'?'TÉCNICO / ENFERMEIRO':roleLabel(role);
}
// Por que o fixo desta função não está aqui.
function dispatchFixedNotes(v,role){
  const late=previstoFor(v,role);
  if(late)return ['⌛ '+priorityPersonName(late)+' (fixo) ainda não chegou'];
  const fixed=vehicleMembers(v).filter(m=>dispatchRoleMatch(m,role,v));
  const busy=fixed.filter(memberIsBusy);
  if(busy.length)return busy.map(m=>'🚑 '+priorityPersonName(m)+' (fixo) em ocorrência');
  if(fixed.length)return [];
  const here=new Set(activeTeamRows().map(m=>m.profissional_id));
  const left=team.filter(m=>m.viatura_id===v.id&&m.saiu_em&&!['ATIVO','PREVISTO'].includes(norm(m.status))&&!here.has(m.profissional_id)&&teamRoleKey(m)===role)
    .sort((a,b)=>Date.parse(b.saiu_em)-Date.parse(a.saiu_em))[0];
  return left?['⏱ '+priorityPersonName(left)+' (fixo) saiu às '+fmtTime(left.saiu_em)]:[];
}
// Ninguém fixo nem livre na fila: diz quem está ocupado.
function dispatchNobodyReason(v,role){
  const type=vehicleType(v).includes('USA')?'USA':'USB';
  if(!isAnapolisVehicle(v))return '';
  const rows=rotationMembersForDisplay(role,type),busy=rows.filter(memberIsBusy),leaving=rows.filter(m=>!memberIsBusy(m)&&earlyExitStatus(m)?.cutoff);
  return [...busy.map(m=>priorityPersonName(m)+' em ocorrência'),...leaving.map(m=>priorityPersonName(m)+' sai às '+earlyExitTimeLabel(m)),
    ...rotationMembersForDisplay(role,type,previstoRows()).map(m=>priorityPersonName(m)+' ainda não chegou')].join(' • ');
}
function dispatchSuggestion(v,role,choices){
  const suggested=automaticDispatchCrew(v).find(m=>dispatchRoleMatch(m,role,v));
  return choices.find(m=>m.profissional_id===suggested?.profissional_id)||
    // v65i: nunca sugerir sozinho o fixo de OUTRA viatura (troca pontual só por escolha do operador).
    (role==='doctor'?null:choices.find(m=>isRotationMember(m)||!m.viatura_id||m.viatura_id===v.id)||null);
}
function renderDispatchCrewPanel(){
  const v=vehicleById($('#occVehicleSelect').value);
  const panel=$('#dispatchCrewPanel'),root=$('#dispatchCrewFields');
  const choose=v&&dispatchUsesCrewChoice(v)&&!vehicleType(v).includes('MOTO');
  panel.classList.toggle('hidden',!choose);
  if(!choose){
    root.innerHTML='';
    $('#dispatchCrewWarning').classList.add('hidden');
    updateDispatchCrewStatus();
    return;
  }
  const pairs=usbPairsForVehicle(v);
  if(pairs.length){
    const available=usbAvailablePairs(pairs);
    root.innerHTML='<div class="dispatch-crew-field"><label for="dispatchUsbPair">Dupla USB</label>'+
      '<select id="dispatchUsbPair">'+
      (available.length?available.map(pair=>'<option value="'+esc(usbPairKey(pair))+'">'+
        esc(priorityPersonName(pair.driver)+' / '+priorityPersonName(pair.tech))+'</option>').join(''):
        '<option value="">Nenhuma dupla disponível</option>')+'</select></div>';
    updateDispatchCrewStatus();
    return;
  }
  root.innerHTML=dispatchSlotRoles(v).map(role=>{
    const options=dispatchCrewOptions(v,role);
    const suggested=dispatchSuggestion(v,role,options);
    const required=requiredDispatchRoles(v).includes(role);
    const display=options.map(m=>{
      const fixed=!isRotationMember(m)&&m.viatura_id===v.id;
      const elsewhere=!isRotationMember(m)&&m.viatura_id&&m.viatura_id!==v.id;
      const origin=elsewhere?vehicleById(m.viatura_id):null;
      const status=isDispatchAdhocDoctor(m)?' • AVULSO':
        fixed?' • FIXO':elsewhere
        ?' • FIXO '+(origin?.nome||'OUTRA VIATURA')+' (TROCA PONTUAL)':' • REVEZAMENTO';
      return '<option value="'+esc(m.id)+'"'+(m.id===suggested?.id?' selected':'')+'>'+
        esc(displayName(m.profissionais))+status+'</option>';
    }).join('');
    const nobody=required&&!suggested,short=ROLE_SHORT[role],reason=nobody?dispatchNobodyReason(v,role):'';
    const notes=dispatchFixedNotes(v,role);
    return '<div class="dispatch-crew-field'+(nobody?' is-missing':'')+'" data-dispatch-slot="'+role+'">'+
      '<div class="dispatch-crew-label"><label for="dispatchCrew_'+role+'">'+esc(dispatchRoleName(role))+'</label>'+
      '<span class="dispatch-crew-choice-label" data-dispatch-choice="'+role+'"></span></div>'+
      notes.map(n=>'<p class="dispatch-fixed-note">'+esc(n)+'</p>').join('')+
      (nobody?'<p class="dispatch-nobody"><b>SEM '+short+' DISPONÍVEL</b>'+(reason?'<span>'+esc(reason)+'</span>':'')+'</p>':'')+
      '<select id="dispatchCrew_'+role+'" data-dispatch-role="'+role+'" data-suggested-id="'+esc(suggested?.id||'')+'">'+
        '<option value="">'+(required?'Escolha o '+short.toLowerCase():'SEM MÉDICO')+'</option>'+
        display+'</select>'+
      (role==='doctor'?'<button type="button" class="dispatch-register-doctor" data-dispatch-register-doctor>+ CADASTRAR MÉDICO</button>':'')+
    '</div>';
  }).join('');
  root.querySelectorAll('[data-dispatch-role]').forEach(el=>el.onchange=updateDispatchCrewStatus);
  const registerDoctor=root.querySelector('[data-dispatch-register-doctor]');
  if(registerDoctor)registerDoctor.onclick=()=>{
    if(!isOperator())return;
    const activeVehicle=vehicleById($('#occVehicleSelect').value);
    if(!activeVehicle||!vehicleType(activeVehicle).includes('USA'))return;
    openQuickRegistration('','doctor',null,null);
    pendingQuickRegistration.dispatchDoctorVehicleId=activeVehicle.id;
  };
  updateDispatchCrewStatus();
}
function chosenDispatchCrew(v){
  if(!v)return [];
  if(!dispatchUsesCrewChoice(v)||vehicleType(v).includes('MOTO'))return automaticDispatchCrew(v);
  const pairSelect=$('#dispatchUsbPair');
  const pairs=usbPairsForVehicle(v);
  if(pairSelect||pairs.length){
    const pair=pairs.find(pair=>usbPairKey(pair)===pairSelect?.value);
    if(!pair||!usbPairAvailable(pair))throw new Error('Dupla indisponível. Reabra o acionamento para conferir a equipe.');
    return [pair.driver,pair.tech];
  }
  const taken=new Set(),selected=[];
  for(const role of dispatchSlotRoles(v)){
    const input=$('#dispatchCrew_'+role);
    const id=input?.value;
    if(!id){
      if(requiredDispatchRoles(v).includes(role))throw new Error(
        'Escolha '+dispatchRoleName(role)+' para '+(v.nome||v.codigo)+'.');
      continue;
    }
    const options=dispatchCrewOptions(v,role);
    const m=options.find(row=>row.id===id);
    if(!m)throw new Error(dispatchRoleName(role)+' indisponível ou fora da escala. Reabra o acionamento.');
    if(taken.has(m.profissional_id))throw new Error(
      'O mesmo profissional não pode ocupar duas funções na mesma ocorrência.');
    taken.add(m.profissional_id);
    selected.push(m);
  }
  return selected;
}
function updateDispatchCrewStatus(){
  const v=vehicleById($('#occVehicleSelect').value);
  const status=$('#dispatchTeamStatus'),warning=$('#dispatchCrewWarning');
  if(!v){
    status.textContent='Lançamento manual, sem viatura.';
    warning.classList.add('hidden');
    return;
  }
  if(!dispatchUsesCrewChoice(v)||vehicleType(v).includes('MOTO')){
    status.textContent='Equipe atual da viatura preservada.';
    warning.classList.add('hidden');
    return;
  }
  const pair=$('#dispatchUsbPair');
  if(pair){
    status.textContent=pair.value?'Dupla pronta para conferência.':'Nenhuma dupla disponível na base.';
    warning.classList.add('hidden');
    return;
  }
  const selectors=[...$('#dispatchCrewFields').querySelectorAll('[data-dispatch-role]')];
  let changed=0;
  selectors.forEach(input=>{
    const chosen=input.value;
    const different=chosen!==input.dataset.suggestedId;
    const note=$('#dispatchCrewFields').querySelector('[data-dispatch-choice="'+input.dataset.dispatchRole+'"]');
    const m=activeTeamRows().find(x=>x.id===chosen);
    const fixed=m&&!isRotationMember(m)&&m.viatura_id===v.id;
    if(note){
      const otherVehicle=m&&!isRotationMember(m)&&m.viatura_id!==v.id?vehicleById(m.viatura_id):null;
      note.textContent=!chosen?(input.dataset.dispatchRole==='doctor'?'OPCIONAL':''):
        isDispatchAdhocDoctor(m)||!m?'AVULSO':otherVehicle?'TROCA PONTUAL':fixed?'FIXO':'REVEZAMENTO';
      note.className='dispatch-crew-choice-label '+(!chosen?'':otherVehicle?'is-swap':fixed?'is-fixed':m&&!isDispatchAdhocDoctor(m)?'is-rotation':'');
    }
    if(different)changed++;
    input.classList.toggle('manual-choice',different&&!!chosen);
  });
  status.textContent=changed?'Equipe escolhida pelo rádio.':'Equipe sugerida.';
  warning.classList.add('hidden');
}
/* ---------- Importação do texto copiado da central de regulação ---------- */
const regulationImportFieldIds = {
  logradouro:'occImportLogradouro',complemento:'occImportComplemento',bairro:'occBairro',
  municipio:'occImportMunicipio',referencia:'occImportReferencia',
  paciente:'occImportPaciente',idade:'occImportIdade',sexo:'occImportSexo',
  historico:'occImportHistorico',medicoRegulador:'occImportMedico',
  dataHoraAvaliacao:'occImportData',observacaoOrigem:'occImportObservacao'
};
const regulationFieldNames = {
  logradouro:'Logradouro',complemento:'Complemento',bairro:'Bairro',municipio:'Município',
  referencia:'Ponto de referência',paciente:'Paciente',idade:'Idade',sexo:'Sexo',
  historico:'Histórico médico',medicoRegulador:'Médico regulador',
  dataHoraAvaliacao:'Horário da avaliação',observacaoOrigem:'Observação da regulação'
};
const regulationAddressKeys = ['logradouro','complemento','bairro','referencia'];
let regulationImportLoaded = false, regulationLastText = '';

// v73: todos os campos ficam sempre à vista; "has-import" só recolhe a caixa do texto colado.
function showImportedFields(on) {
  $('#occModal').classList.toggle('has-import', on);
}
// Marca na hora o que não veio no texto colado; some quando o rádio preenche.
function paintImportMissing() {
  const keys = Object.keys(regulationImportFieldIds), missing = [];
  for (const key of keys) {
    const field = $('#' + regulationImportFieldIds[key]);
    const empty = regulationImportLoaded && !field.value.trim();
    field.classList.toggle('import-missing', empty);
    if (empty) missing.push(regulationFieldNames[key]);
  }
  $('#occImportMissing').textContent = missing.length ? 'FALTA: ' + missing.join(', ') : '';
  if (!regulationImportLoaded) return;
  $('#occImportStatus').className = 'ok';
  $('#occImportStatus').textContent = '✓ ' + (keys.length - missing.length) + ' de ' + keys.length + ' campos preenchidos';
}
function resetRegulationImport() {
  regulationImportLoaded = false;
  regulationLastText = '';
  $('#occImportRaw').value = '';
  Object.values(regulationImportFieldIds).forEach(id => { $('#' + id).value = ''; });
  showImportedFields(false);
  $('#occImportWarnings').textContent = '';
  $('#occImportStatus').className = '';
  $('#occImportStatus').textContent = '';
  paintImportMissing();
  syncRegulationAddress();
}
function readRegulationImport() {
  const data = {};
  for (const [key, id] of Object.entries(regulationImportFieldIds)) {
    data[key] = $('#' + id).value.trim();
  }
  // Sem texto colado: só vale como dado da regulação se algo além do endereço foi digitado.
  const typed = Object.keys(data).some(key => data[key] && !regulationAddressKeys.includes(key));
  return regulationImportLoaded || typed ? data : null;
}
// O endereço gravado é sempre a junção dos campos que o rádio está vendo.
function syncRegulationAddress() {
  const value = key => $('#' + regulationImportFieldIds[key]).value.trim();
  $('#occEndereco').value = formatImportedAddress({logradouro:value('logradouro'),complemento:value('complemento'),referencia:value('referencia')});
  renderDuplicateAddressWarning();
}
function importRegulationText() {
  const raw = $('#occImportRaw').value;
  if (!raw.trim()) {
    $('#occImportStatus').className = '';
    $('#occImportStatus').textContent = '';
    return;
  }
  if (regulationImportLoaded && raw === regulationLastText) return; // mesmo texto de novo: não desfaz correções
  const parsed = parseRegulationClipboard(raw);
  const status = $('#occImportStatus');
  if (!parsed.valid) {
    status.className = 'warn';
    status.textContent = 'Texto não reconhecido. Copie Avaliação Médica e Localização da Ocorrência.';
    return;
  }
  const kept = [];
  for (const [key, id] of Object.entries(regulationImportFieldIds)) {
    const field = $('#' + id), text = String(parsed.data[key] || '').trim();
    // "." ou "-" no sistema da regulação é campo vazio.
    const value = /[\p{L}\p{N}]/u.test(text) ? text : '';
    if (regulationImportLoaded) field.value = value;
    else if (!field.value.trim()) field.value = value;
    else if (value && field.value.trim() !== value) kept.push(regulationFieldNames[key]);
  }
  regulationImportLoaded = true;
  regulationLastText = raw;
  syncRegulationAddress();
  showImportedFields(true);
  paintImportMissing();
  // O que falta já aparece em FALTA; aqui só o que precisa de conferência.
  const warnings = parsed.warnings.filter(text => !/não identificad/i.test(text));
  if (kept.length) warnings.push('já digitado e diferente do texto colado: ' + kept.join(', ') + '.');
  $('#occImportWarnings').textContent = warnings.length ? 'CONFERIR: ' + warnings.join(' ') : '';
  // A caixa do texto recolhe: cursor no próximo campo vazio, sem rolar para longe do local.
  [$('#occNumber'), $('#occNature')].find(i => !i.value.trim())?.focus({preventScroll:true});
  $('#occModal .dispatch-dialog').scrollTop = 0;
}
let duplicateAddressRows=null,duplicateAddressSignature='',duplicateAddressApproval='';
let duplicateAddressLive=false,duplicateAddressRequest=0;
function addressCheckTarget(){
  return {endereco:$('#occEndereco').value,bairro:$('#occBairro').value,
    municipio:readRegulationImport()?.municipio||''};
}
function currentAddressConflicts(){
  const rows=duplicateAddressRows??[...occurrences,...externalActiveOccurrences];
  return findAddressConflicts(addressCheckTarget(),rows);
}
function renderDuplicateAddressWarning(){
  const matches=currentAddressConflicts(),target=addressCheckTarget();
  const signature=JSON.stringify([target,$('#occVehicleSelect').value,matches.map(o=>[o.id,o.status,o.endereco,o.bairro]).sort()]);
  if(signature!==duplicateAddressSignature){
    duplicateAddressSignature=signature;duplicateAddressApproval='';
    $('#duplicateAddressApproved').checked=false;$('#duplicateAddressReason').value='';
  }
  const active=!!$('#occVehicleSelect').value;
  $('#duplicateAddressWarning').classList.toggle('hidden',!active||!matches.length);
  $('#duplicateAddressMatches').innerHTML=matches.map(o=>
    '<div class="duplicate-address-match"><b>'+esc(vehicleById(o.viatura_id)?.nome||o.viatura_snapshot||'Viatura')+
    ' · Nº '+esc(o.numero||'não informado')+'</b><span>'+esc(o.status==='RETORNANDO'?'Em retorno deste atendimento':'Em atendimento')+
    ' · '+esc([o.endereco,o.bairro].filter(Boolean).join(' · '))+'</span>'+
    (o.addressMatch==='possible'?'<small>Número ausente ou endereço incompleto: confira se é o mesmo local.</small>':'')+'</div>'
  ).join('');
  $('#duplicateAddressScope').textContent=!active||!target.endereco.trim()||(duplicateAddressLive&&navigator.onLine&&offline.status().connected)?''
    :'Sem conexão: endereços conferidos só neste computador.';
}
async function refreshDuplicateAddressCheck(){
  const request=++duplicateAddressRequest;
  duplicateAddressLive=false;
  if(navigator.onLine&&offline.status().connected){
    try{
      const result=await remoteSupabase.from('ocorrencias')
        .select('id,viatura_id,numero,status,endereco,bairro,observacao,viatura_snapshot')
        .in('status',['EM OCORRENCIA','RETORNANDO']).abortSignal(AbortSignal.timeout(3500));
      if(request!==duplicateAddressRequest)return;
      if(result.error)throw result.error;
      const pending=offline.status().pending?[...occurrences,...externalActiveOccurrences]:[];
      duplicateAddressRows=[...new Map([...pending,...(result.data||[])].map(o=>[o.id,o])).values()];
      duplicateAddressLive=true;
    }catch{
      if(request!==duplicateAddressRequest)return;
      duplicateAddressRows=null;
    }
  }else duplicateAddressRows=null;
  renderDuplicateAddressWarning();
}
for(const id of ['occBairro','occImportMunicipio']){
  $('#'+id).addEventListener('input',renderDuplicateAddressWarning);
}
$('#occVehicleSelect').addEventListener('change',renderDuplicateAddressWarning);
$('#duplicateAddressApproved').addEventListener('change',()=>{
  duplicateAddressApproval=$('#duplicateAddressApproved').checked?duplicateAddressSignature:'';
});
window.addEventListener('offline',()=>{
  if($('#occModal').classList.contains('show'))renderDuplicateAddressWarning();
});
function openOccurrenceModal(vId=null){
  if(!isOperator())return;
  if(!currentPlantao)return alert('Selecione um plantão antes de lançar ocorrência.');
  selectedVehicle=vId;
  populateVehicleSelect($('#occVehicleSelect'),vId,true);
  $('#occModalTitle').textContent=vId?'ACIONANDO '+(vehicleById(vId)?.nome||'viatura').toUpperCase():'Lançar ocorrência manual';
  // Acionamento pelo card (06/12): a viatura já foi escolhida e a saída é agora;
  // some o campo de viatura e de horário, e o título fica em destaque.
  $('#occModal').classList.toggle('dispatch-fixed-vehicle',!!vId);
  {
    let note=$('#daVezDispatchNote');
    if(!note){note=document.createElement('div');note.id='daVezDispatchNote';$('#occModal .dispatch-sections')?.before(note);}
    const v0=vehicleById(vId),cur=daVezBase();
    if(v0&&daVezBaseOf(v0)){
      note.className='da-vez-dispatch '+(!cur?'unset':isDaVezVehicle(v0)?'yes':'no');
      note.innerHTML=!cur?'DA VEZ PARA TRANSFERÊNCIA (Pirenópolis / Jaranápolis): <b>não definido</b> neste plantão.':
        isDaVezVehicle(v0)?'★ <b>'+esc(v0.nome||'')+'</b> É A DA VEZ para transferência.':
        '⚠ <b>'+esc(v0.nome||'')+'</b> NÃO é a da vez. Da vez para transferência: <b>'+esc(daVezVehicleName())+'</b>.';
    }else{note.className='hidden';note.innerHTML='';}
    let ex=$('#exitDispatchNote');
    if(!ex){ex=document.createElement('div');ex.id='exitDispatchNote';$('#occModal .dispatch-sections')?.before(ex);}
    const leaving=v0?activeTeamRows().filter(m=>m.viatura_id===v0.id&&fixedExitInfo(m)?.cutoff):[];
    ex.className=leaving.length?'exit-dispatch-note':'hidden';
    ex.innerHTML=leaving.map(m=>'⏱ <b>'+esc(priorityPersonName(m))+'</b> ('+esc(roleLabel(teamRoleKey(m)))+') tem saída programada às <b>'+esc(earlyExitTimeLabel(m))+'</b>'+(fixedExitInfo(m).due?' — JÁ SAIU':'')+'.').join('<br>');
  }
  $('#occNumber').value='';$('#occNature').value='';$('#occBairro').value='';$('#occDestino').value='';$('#occEndereco').value='';$('#occObs').value='';$('#occStart').value=datetimeLocal(new Date().toISOString());
  resetRegulationImport();
  duplicateAddressRows=null;duplicateAddressSignature='';
  $('#duplicateAddressApproved').checked=false;$('#duplicateAddressReason').value='';
  renderDuplicateAddressWarning();
  refreshDuplicateAddressCheck();
  renderDispatchCrewPanel();
  openModal('occModal');
  // Não rouba o cursor de quem já começou a preencher outro campo da janela.
  setTimeout(()=>{if(!document.activeElement?.matches('#occModal input,#occModal select,#occModal textarea'))$('#occImportRaw').focus();},40);
}
function confirmSupportDispatch(matches,v){
  return new Promise(resolve=>{
    document.querySelector('.support-dispatch-overlay')?.remove();
    const ov=document.createElement('div');
    ov.className='support-dispatch-overlay';
    ov.innerHTML='<div class="support-dispatch-dialog" role="alertdialog" aria-modal="true" aria-labelledby="supportDispatchTitle">'+
      '<div class="support-dispatch-head"><span class="support-dispatch-icon" aria-hidden="true">⚠</span>'+
        '<div><b id="supportDispatchTitle">VIATURA JÁ EMPENHADA NESTE ENDEREÇO</b><small>Mesmo local ou local parecido</small></div></div>'+
      '<div class="support-dispatch-body">'+
        '<p>Atendimento em andamento:</p>'+
        matches.map(o=>'<div class="support-dispatch-match"><span class="support-dispatch-vtr">'+esc(vehicleById(o.viatura_id)?.nome||o.viatura_snapshot||'Viatura')+'</span>'+
          '<div><b>Nº '+esc(o.numero||'não informado')+' · '+esc(o.status==='RETORNANDO'?'em retorno':'em atendimento')+'</b>'+
          '<span>'+esc([o.endereco,o.bairro].filter(Boolean).join(' · ')||'Endereço não informado')+'</span></div></div>').join('')+
        '<p class="support-dispatch-question">Empenhar a <b>'+esc(v?.nome||'viatura')+'</b> como <b>APOIO</b> neste mesmo endereço?</p>'+
      '</div>'+
      '<div class="support-dispatch-actions"><button type="button" class="btn support-dispatch-cancel">CANCELAR</button>'+
        '<button type="button" class="btn support-dispatch-ok">EMPENHAR COMO APOIO</button></div></div>';
    const close=ok=>{document.removeEventListener('keydown',onKey,true);ov.remove();resolve(ok);};
    const onKey=e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close(false);}};
    ov.querySelector('.support-dispatch-cancel').onclick=()=>close(false);
    ov.querySelector('.support-dispatch-ok').onclick=()=>close(true);
    ov.addEventListener('click',e=>{if(e.target===ov)close(false);});
    document.addEventListener('keydown',onKey,true);
    document.body.appendChild(ov);
    ov.querySelector('.support-dispatch-ok').focus();
  });
}
/* v59z7: janela rápida para confirmar a natureza antes de empenhar (17/12).
   Atalhos com as naturezas mais comuns + campo livre com sugestões e exemplo.
   Lista base: naturezas oficiais do Manual CBMGO (Anexo 2) + naturezas do SAMU. */
// Atalhos da janela: rótulo curto do rádio → natureza que o relatório de agravos entende.
const NATURE_SHORTCUTS=[
  ['CLÍNICO',[['MAL CLÍNICO','Emergência clínica – Mal clínico / mal-estar'],['FALTA DE AR','Emergência clínica – Problemas respiratórios'],
    ['AVC','Emergência clínica – AVC'],['CRISE CONVULSIVA','Emergência clínica – Convulsão'],['DOR NO PEITO','Emergência clínica – Problemas cardíacos'],
    ['QBU','Emergência clínica – Distúrbio mental / paciente psiquiátrico / QBU'],['GESTANTE','Emergência clínica – Obstétrico (gravidez, parto)'],
    ['HEMORRAGIA','Emergência clínica – Hemorragia'],['ENGASGAMENTO','Emergência clínica – Engasgamento']]],
  ['TRAUMA',[['QUEDA DE MOTO','Acidente de trânsito – Queda de moto'],['CARRO X MOTO','Acidente de trânsito – Carro x moto'],
    ['CARRO X OBJETO','Acidente de trânsito – Carro x objeto fixo'],['ATROPELAMENTO','Acidente de trânsito – Atropelamento'],
    ['ARMA BRANCA','Agressão – Por arma branca'],['ARMA DE FOGO','Agressão – Por arma de fogo'],['AGRESSÃO FÍSICA','Agressão – Física']]]
];
function confirmNaturePopup(v){
  return new Promise(resolve=>{
    if(document.querySelector('.nature-confirm-overlay'))return resolve(false);
    const current=$('#occNature').value.trim();
    const hasVd=new RegExp(VIOLENCIA_DOMESTICA_TAG.normalize('NFD').replace(/[\u0300-\u036f]/g,''),'i')
      .test(current.normalize('NFD').replace(/[\u0300-\u036f]/g,''));
    const startValue=current.replace(/\s*•\s*VIOL[EÊ]NCIA DOM[EÉ]STICA/i,'').trim();
    const ov=document.createElement('div');
    ov.className='nature-confirm-overlay';
    ov.innerHTML='<div class="nature-confirm-card" role="dialog" aria-modal="true" aria-labelledby="natureConfirmTitle">'+
      '<div class="nature-confirm-head"><h3 id="natureConfirmTitle">NATUREZA'+(v?' • '+esc(v.nome||v.codigo||''):'')+'</h3></div>'+
      NATURE_SHORTCUTS.map(([title,list])=>'<section class="nature-group"><h4>'+title+'</h4><div class="nature-confirm-quick">'+
        list.map(([label,nome])=>'<button type="button" data-nat="'+esc(nome)+'">'+label+'</button>').join('')+'</div></section>').join('')+
      '<input id="natureConfirmInput" autocomplete="off" aria-label="Outra natureza" value="'+esc(startValue)+'" placeholder="Digite a natureza…">'+
      '<div class="nature-confirm-results" role="listbox"></div>'+
      '<div class="nature-confirm-preview"></div>'+
      '<label class="nature-confirm-vd"><input type="checkbox" id="natureConfirmVd"'+(hasVd?' checked':'')+'> Violência doméstica / possível Lei Maria da Penha</label>'+
      '<div class="nature-confirm-actions"><button type="button" class="btn nature-confirm-cancel">VOLTAR</button>'+
      '<button type="button" class="btn primary nature-confirm-ok">CONFIRMAR E EMPENHAR</button></div></div>';
    const input=ov.querySelector('#natureConfirmInput'),results=ov.querySelector('.nature-confirm-results'),preview=ov.querySelector('.nature-confirm-preview');
    let kbd=-1;
    const items=()=>[...results.querySelectorAll('button')];
    const paint=()=>{
      const val=input.value.trim();
      ov.querySelectorAll('.nature-confirm-quick button').forEach(b=>b.classList.toggle('active',b.dataset.nat===val));
      const list=val?searchNaturezas(val,6).filter(n=>n.nome!==val):[];
      kbd=-1;
      results.innerHTML=list.map(n=>'<button type="button" data-nat="'+esc(n.nome)+'"><b>'+esc(n.nome)+'</b><small>Ex.: '+esc(n.ex)+'</small></button>').join('');
      results.classList.toggle('show',!!list.length);
      const c=val?classifyOccurrence({natureza:val}):null;
      ov.querySelector('.nature-confirm-ok').disabled=!val;
      preview.innerHTML=!val?'':
        'Relatório: <b>'+esc(c.categoria)+'</b>'+(c.grupo==='NÃO CLASSIFICADO'?' <span class="warn">— escolha uma da lista</span>':'');
    };
    const pick=nome=>{input.value=nome;paint();input.focus();};
    const close=ok=>{
      document.removeEventListener('keydown',onKey,true);ov.remove();
      if(ok){
        let val=input.value.trim();
        if(ov.querySelector('#natureConfirmVd').checked)val+=' • '+VIOLENCIA_DOMESTICA_TAG;
        $('#occNature').value=val;
      }
      resolve(ok);
    };
    const confirmNow=()=>{if(!input.value.trim()){paint();input.focus();return;}close(true);};
    const onKey=e=>{
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close(false);return;}
      const list=items();
      if((e.key==='ArrowDown'||e.key==='ArrowUp')&&list.length){
        e.preventDefault();e.stopPropagation();
        kbd=e.key==='ArrowDown'?(kbd+1)%list.length:(kbd<=0?list.length-1:kbd-1);
        list.forEach((b,i)=>b.classList.toggle('is-kbd',i===kbd));list[kbd].scrollIntoView({block:'nearest'});return;
      }
      if(e.key==='Enter'&&(e.target===input||e.target===ov.querySelector('.nature-confirm-ok'))){
        e.preventDefault();e.stopPropagation();
        if(kbd>=0&&list[kbd]){pick(list[kbd].dataset.nat);return;}
        confirmNow();
      }
    };
    ov.addEventListener('mousedown',e=>{if(e.target.closest('.nature-confirm-results button'))e.preventDefault();});
    ov.addEventListener('click',e=>{
      const b=e.target.closest('[data-nat]');
      if(b){pick(b.dataset.nat);return;}
      if(e.target===ov)close(false);
    });
    ov.querySelector('.nature-confirm-cancel').onclick=()=>close(false);
    ov.querySelector('.nature-confirm-ok').onclick=confirmNow;
    input.addEventListener('input',paint);
    document.addEventListener('keydown',onKey,true);
    document.body.appendChild(ov);
    paint();input.focus();input.select();
  });
}
async function saveOccurrence(...args){
  return offline.userAction('Acionar ocorrência',()=>saveOccurrenceLocal(...args));
}
async function saveOccurrenceLocal(){
  if(!canEditOpenShift()||!currentPlantao)return;
  if ($('#occImportRaw').value.trim() && !regulationImportLoaded) {
    return alert('O texto colado ainda não foi reconhecido. Confira os dados da importação ou limpe o campo antes de acionar.');
  }
  const importedRegulation = readRegulationImport();
  const vId=$('#occVehicleSelect').value||null;
  const v=vehicleById(vId);
  if(vId&&!v)return alert('Viatura não encontrada. Abra o acionamento novamente.');
  if(v&&statusInfo(v).key==='noDriver')
    return alert('CONDUTOR NÃO CHEGOU\n\n'+(v.nome||v.codigo)+' está baixada. No card, use CHEGOU ou ATIVAR MESMO ASSIM.');
  if(v&&(activeOccurrence(v)||statusInfo(v).key!=='base'))
    return alert('A viatura não está disponível na base para um novo acionamento.');
  let dispatchCrew=[];
  try{dispatchCrew=v?chosenDispatchCrew(v):[]}catch(e){return alert(e.message||e)}
  // Médicos avulsos pertencem à ocorrência; não são linhas da escala.
  const dispatchScheduledCrew=dispatchCrew.filter(m=>!isDispatchAdhocDoctor(m));
  const dispatchAdhocDoctors=dispatchCrew.filter(isDispatchAdhocDoctor);
  if(v){
    const missing=requiredDispatchRoles(v).filter(role=>!crewHasRole(dispatchCrew,role));
    if(missing.length)return alert('Guarnição incompleta para '+(v.nome||v.codigo)+
      '. Preencha '+missing.map(dispatchRoleName).join(' e ')+' antes de acionar.');
    // v64: viatura sem função obrigatória (ex.: motolância) sem ninguém escalado.
    if(!dispatchCrew.length&&!await uiConfirm('Ninguém escalado na '+(v.nome||v.codigo)+'. Empenhar mesmo assim?'))return;
    const manual=[...$('#dispatchCrewFields').querySelectorAll('[data-dispatch-role]')]
      .filter(el=>el.value!==el.dataset.suggestedId);
    const shiftedFixed=dispatchCrew.filter(m=>!isRotationMember(m)&&m.viatura_id&&m.viatura_id!==v.id);
    if(manual.length||shiftedFixed.length){
      const changes=shiftedFixed.length?'\n\nATENÇÃO: '+shiftedFixed.map(m=>
        displayName(m.profissionais)+' é FIXO na '+(vehicleById(m.viatura_id)?.nome||'outra viatura')).join('; ')+
        '. A viatura de origem ficará sem esse profissional enquanto ele estiver empenhado.':'';
      if(!await uiConfirm('CONFIRMAR EQUIPE ESCOLHIDA?\n\n'+
        dispatchCrew.map(m=>displayName(m.profissionais)+' — '+m.funcao).join('\n')+
        changes+'\n\nEssa escolha será registrada somente nesta ocorrência. Deseja acionar?'))return;
    }
  }
  // Acionamento pelo card: a saída é a hora em que se confirma.
  const startInput=$('#occModal').classList.contains('dispatch-fixed-vehicle')?datetimeLocal(new Date().toISOString()):$('#occStart').value;
  if(!startInput)return alert('Informe a data e hora de saída.');
  const now=new Date(startInput).toISOString();
  if(Date.parse(now)>Date.now()+120000)return alert('A saída não pode estar no futuro. Confira a data e hora.');
  const crit=currentRotationCriterion();
  if(v){
    await refreshDuplicateAddressCheck();
    const matches=currentAddressConflicts();
    if(matches.length){
      // v59s: não trava. Janela própria; 'EMPENHAR COMO APOIO' segue com o empenho.
      if(duplicateAddressApproval!==duplicateAddressSignature){
        if(!await confirmSupportDispatch(matches,v))return;
        duplicateAddressApproval=duplicateAddressSignature;
      }
    }
  }
  if(v&&driversPooled()&&isAnapolisVehicle(v)&&vehicleType(v).includes('USB')){
    const going=dispatchScheduledCrew.filter(m=>teamRoleKey(m)==='driver').map(m=>m.profissional_id);
    const left=freeDriversAtBase(going).length;
    if(left<DRIVERS_POOL_MIN&&!await uiConfirm('⚠ MODO EXTRAORDINÁRIO — RESERVA DAS USA\n\nCom este empenho ficam só '+left+' condutor(es) livre(s) na base.\nO mínimo é '+DRIVERS_POOL_MIN+' para manter duas USA em QRV se for preciso acioná-las.\n\nEmpenhar mesmo assim?'))return;
  }
  if(!$('#occNature').value.trim()&&!await confirmNaturePopup(v))return;
  const payload={
    plantao_id:currentPlantao.id,viatura_id:vId,numero:$('#occNumber').value.trim()||null,natureza:$('#occNature').value.trim()||null,
    bairro:$('#occBairro').value.trim()||null,destino:$('#occDestino').value.trim()||null,endereco:$('#occEndereco').value.trim()||null,
    observacao:(importedRegulation?formatImportedObservation(importedRegulation,$('#occObs').value):$('#occObs').value.trim())||null,status:vId?'EM OCORRENCIA':'FINALIZADA',acionada_em:now,saida_em:now,
    viatura_snapshot:v?.nome||null,base_snapshot:v?.bases?.nome||null,data_ocorrencia:currentPlantao.data_plantao,criado_por:profile?.nome||null,
    finalizado_em:vId?null:new Date().toISOString(),
    criterio_prioridade:vId?rotationCriterionDbValue(crit):null,
    motivo_prioridade:vId?(crit==='occurrences'?'Menor número de ocorrências; desempate pelo maior tempo na base.':'Maior tempo disponível na base; desempate pelo menor número de ocorrências.'):null,
    tempo_base_antes_min:vId?Math.max(0,vehicleBaseMinutes(v)):null
  };
  const addressMatches=v?currentAddressConflicts():[];
  if(addressMatches.length)payload.observacao=[payload.observacao,
    'ENVIO ADICIONAL (APOIO) CONFIRMADO PELO RÁDIO'+($('#duplicateAddressReason').value.trim()?': '+$('#duplicateAddressReason').value.trim():'')+
    '\nAtendimentos relacionados: '+addressMatches.map(o=>'Nº '+(o.numero||'não informado')+' — '+(vehicleById(o.viatura_id)?.nome||o.viatura_snapshot||'viatura')+' ['+o.id+']').join('; ')
  ].filter(Boolean).join('\n\n');
  $('#saveOcc').disabled=true;
  try{
    if(v){
      // Revalida a equipe e a situação da viatura no banco antes de gravar.
      // Outros operadores podem ter mudado a escala desde a abertura da janela.
      const [liveVehicle,liveCrew,liveOccurrence]=await Promise.all([
        supabase.from('viaturas').select('id,status_atual').eq('id',v.id).maybeSingle(),
        dispatchScheduledCrew.length
          ?supabase.from('equipe_plantao')
            .select('id,profissional_id,status,viatura_id,tipo_escala')
            .eq('plantao_id',currentPlantao.id).in('id',dispatchScheduledCrew.map(m=>m.id))
          :Promise.resolve({data:[],error:null}),
        supabase.from('ocorrencias').select('id,plantao_id,acionada_em,criado_em')
          .eq('viatura_id',v.id)
          .in('status',['EM OCORRENCIA','RETORNANDO'])
      ]);
      if(liveVehicle.error)throw liveVehicle.error;
      if(liveCrew.error)throw liveCrew.error;
      if(liveOccurrence.error)throw liveOccurrence.error;
      // Ocorrências de outros plantões podem ter ficado com baixa pendente.
      // Enquanto a viatura estiver realmente na BASE, registros de mais de 48h
      // não impedem novos empenhos. O plantão atual e as últimas 48h
      // continuam protegidos contra acionamento duplicado.
      const recentWindowMs=48*60*60*1000;
      const activeConflicts=(liveOccurrence.data||[]).filter(o=>{
        if(o.plantao_id===currentPlantao.id)return true;
        const startedAt=new Date(o.acionada_em||o.criado_em||'').getTime();
        return !Number.isFinite(startedAt) || Date.now()-startedAt<=recentWindowMs;
      });
      if(!liveVehicle.data||statusInfo(liveVehicle.data).key!=='base'){
        throw new Error('A viatura não está mais na BASE. Atualize o painel antes de acionar.');
      }
      if(activeConflicts.length){
        throw new Error('Já existe uma ocorrência em andamento para esta viatura. Confira o atendimento antes de acionar novamente.');
      }
      for(const m of dispatchScheduledCrew){
        const live=(liveCrew.data||[]).find(x=>x.id===m.id);
        if(!live||live.profissional_id!==m.profissional_id||norm(live.status)!=='ATIVO'||
           (live.viatura_id||null)!==(m.viatura_id||null)||
           norm(live.tipo_escala)!==norm(m.tipo_escala)){
          throw new Error('A escala foi alterada por outro operador. Reabra o acionamento e confira a equipe.');
        }
      }
      // Médico não escalado: confere cadastro e ocupação antes de associar
      // à ocorrência. Não exige equipe_plantao nem soma revezamento.
      for(const m of dispatchAdhocDoctors){
        const {data:doctor,error:doctorError}=await supabase.from('profissionais')
          .select('id,nome_completo,funcao_sistema,funcoes_habilitadas,ativo')
          .eq('id',m.profissional_id).maybeSingle();
        if(doctorError)throw doctorError;
        if(!doctor||doctor.ativo!==true||!hasProfessionalFunction(doctor,'Médico'))
          throw new Error('O cadastro do médico mudou. Escolha outro médico ou SEM MÉDICO.');
        const {data:links,error:linksError}=await supabase.from('equipe_ocorrencia')
          .select('ocorrencia_id').eq('profissional_id',doctor.id);
        if(linksError)throw linksError;
        const ids=[...new Set((links||[]).map(x=>x.ocorrencia_id).filter(Boolean))];
        if(ids.length){
          const {data:doctorOccurrences,error:busyError}=await supabase.from('ocorrencias')
            .select('id,plantao_id,acionada_em,criado_em')
            .in('id',ids).in('status',['EM OCORRENCIA','RETORNANDO']);
          if(busyError)throw busyError;
          const recentMs=48*60*60*1000;
          if((doctorOccurrences||[]).some(x=>{
            if(x.plantao_id===currentPlantao.id)return true;
            const when=new Date(x.acionada_em||x.criado_em||'').getTime();
            return !Number.isFinite(when)||Date.now()-when<=recentMs;
          }))throw new Error('Este médico já está empenhado em outra ocorrência. Selecione outro ou SEM MÉDICO.');
        }
      }
    }
    const {data:o,error}=await supabase.from('ocorrencias').insert(payload).select().single();
    if(error)throw error;
    if(vId){
      const ur=await supabase.from('viaturas').update({status_atual:'OCORRENCIA'}).eq('id',vId);
      if(ur.error)throw ur.error;

      // Mantém fixos na própria viatura e completa as vagas com quem está da vez
      // nas filas de condutor/técnico/enfermeiro.
      if(dispatchCrew.length){
        const er=await supabase.from('equipe_ocorrencia').insert(dispatchCrew.map(m=>({
          ocorrencia_id:o.id,profissional_id:m.profissional_id,funcao:m.funcao,nome_snapshot:m.nome_snapshot||m.profissionais?.nome_completo,
          viatura_id:vId,viatura_snapshot:v.nome,tipo_escala_no_momento:m.tipo_escala
        })));
        if(er.error)throw er.error;
        // Manda pelo Telegram sem segurar o rádio esperando (06/12).
        // v64: só depois de o servidor confirmar a gravação (antes saía no rascunho).
        if(!offline.afterCommit(()=>notifyCrewTelegram(o.id)))notifyCrewTelegram(o.id);
      }
    }
    closeModal('occModal');
    await loadAll(selectedDate());
  }catch(e){alert('Erro ao lançar ocorrência: '+(e.message||e))}
  finally{$('#saveOcc').disabled=false}
}
/* v66: DESFAZER ETAPA. A barra vale 15 s; no ··· Mais desfaz a última etapa a qualquer momento.
   Finalizada só pela barra (guarda como estavam a ocorrência e a contagem de cada um).
   Não reenvia nem apaga Telegram. Fica registrado na observação da ocorrência. */
const OCC_STEP_LABEL={qth:'chegada ao QTH',noQth:'QTH não informado',destination:'destino',returning:'retorno à base',arrived:'chegada à base'};
function lastOccurrenceStep(o){
  if(norm(o?.status)==='RETORNANDO')return 'returning';
  if(norm(o?.status)!=='EM OCORRENCIA')return null;
  if(String(o.destino||'').trim()&&(o.chegada_qth_em||o.qth_nao_informado))return 'destination';
  return o.chegada_qth_em?'qth':o.qth_nao_informado?'noQth':null;
}
function occurrenceStepBefore(oid){
  const o=occurrences.find(x=>x.id===oid);if(!o)return null;
  const people=new Set(occurrenceMembers(oid).map(x=>x.profissional_id));
  return {o:{...o},crew:activeTeamRows().filter(m=>people.has(m.profissional_id)).map(m=>({id:m.id,ocorrencias_validas:m.ocorrencias_validas??0,
    ultima_ocorrencia_em:m.ultima_ocorrencia_em??null,ultimo_retorno_em:m.ultimo_retorno_em??null,pontuacao_revezamento:m.pontuacao_revezamento??0}))};
}
function occurrenceStepHappened(kind,before,now){
  if(!before||!now)return false;
  const a=before.o;
  return kind==='qth'?!!now.chegada_qth_em&&now.chegada_qth_em!==a.chegada_qth_em:
    kind==='noQth'?!!now.qth_nao_informado&&!a.qth_nao_informado:
    kind==='destination'?norm(now.status)===norm(a.status)&&(now.destino||'')!==(a.destino||''):
    kind==='returning'?norm(now.status)==='RETORNANDO'&&norm(a.status)==='EM OCORRENCIA':
    norm(now.status)==='FINALIZADA'&&norm(a.status)==='RETORNANDO';
}
async function withUndo(kind,oid,run){
  const before=occurrenceStepBefore(oid),result=await run();
  if(result===false||result?.error)return result;
  const now=occurrences.find(x=>x.id===oid);
  if(occurrenceStepHappened(kind,before,now))showUndoBar(kind,before,now);
  return result;
}
let undoBarTimer=null;
// v68: última chegada à base de cada viatura, para desfazer pelos três pontinhos.
const lastArrivals=new Map();
function lastArrivalOf(v){
  const a=lastArrivals.get(v.id),o=a&&occurrences.find(x=>x.id===a.oid);
  return o&&norm(o.status)==='FINALIZADA'&&Date.parse(o.retorno_base_em)===a.at?a:null;
}
function hideUndoBar(){clearInterval(undoBarTimer);undoBarTimer=null;$('#undoBar')?.remove();}
function showUndoBar(kind,before,now){
  hideUndoBar();
  if(kind==='arrived'){
    const ids=new Set(before.crew.map(m=>m.id));
    before.after=activeTeamRows().filter(m=>ids.has(m.id)).map(m=>({id:m.id,n:m.ocorrencias_validas??0,at:Date.parse(m.ultimo_retorno_em)||0}));
    lastArrivals.set(now.viatura_id,{oid:now.id,before,at:Date.parse(now.retorno_base_em)});
    renderAll();
  }
  const label=OCC_STEP_LABEL[kind],bar=document.createElement('div');
  bar.id='undoBar';bar.className='undo-bar';bar.setAttribute('role','status');
  bar.innerHTML='<span><b>'+esc(label.charAt(0).toUpperCase()+label.slice(1))+'</b> '+esc(vehicleById(now.viatura_id)?.nome||now.viatura_snapshot||'')+'</span>'+
    '<button type="button">↶ DESFAZER <em>10</em></button>';
  bar.querySelector('button').onclick=()=>{hideUndoBar();undoOccurrenceStep(kind,now.id,before);};
  document.body.append(bar);
  const until=Date.now()+10000;
  undoBarTimer=setInterval(()=>{
    const left=Math.ceil((until-Date.now())/1000);
    if(left<=0)return hideUndoBar();
    const em=bar.querySelector('em');if(em)em.textContent=left;
  },500);
}
async function undoStepFromMenu(kind,oid){
  const o=occurrences.find(x=>x.id===oid),arrival=o&&kind==='arrived'?lastArrivalOf({id:o.viatura_id}):null;
  if(!o||(kind==='arrived'?arrival?.oid!==oid:lastOccurrenceStep(o)!==kind))return alert('A ocorrência mudou. Confira o card.');
  const at=kind==='qth'?fmtTime(o.chegada_qth_em):kind==='returning'?fmtTime(o.inicio_retorno_em):kind==='destination'?victimDestinationDisplay(o.destino):kind==='arrived'?fmtTime(o.retorno_base_em):'';
  if(!await uiAsk('DESFAZER ETAPA\n\n'+(vehicleById(o.viatura_id)?.nome||o.viatura_snapshot||'')+' • '+OCC_STEP_LABEL[kind]+(at?' • '+at:''),{ok:'DESFAZER',cancel:'VOLTAR'}))return;
  hideUndoBar();
  await undoOccurrenceStep(kind,oid,arrival?.before||null);
}
async function undoOccurrenceStep(kind,oid,before=null){
  return actionFailed(await offline.userAction('Desfazer '+OCC_STEP_LABEL[kind],()=>undoOccurrenceStepLocal(kind,oid,before)));
}
async function undoOccurrenceStepLocal(kind,oid,before){
  if(!isOperator())return;
  const o=occurrences.find(x=>x.id===oid);
  if(!o||(kind==='arrived'?norm(o.status)!=='FINALIZADA'||!before:lastOccurrenceStep(o)!==kind))return alert('A ocorrência mudou. Confira o card.');
  const v=vehicleById(o.viatura_id),old=before?.o||{};
  const was={qth:o.chegada_qth_em&&fmtTime(o.chegada_qth_em),returning:o.inicio_retorno_em&&fmtTime(o.inicio_retorno_em),arrived:o.retorno_base_em&&fmtTime(o.retorno_base_em),destination:o.destino}[kind];
  const note=rotationStamp()+' DESFEITO: '+OCC_STEP_LABEL[kind]+(was?' ('+was+')':'')+' — '+(profile?.nome||session?.user?.email||'operador');
  const observacao=[String((kind==='arrived'?old.observacao:o.observacao)||'').trim(),note].filter(Boolean).join('\n\n');
  const patch={
    qth:{chegada_qth_em:old.chegada_qth_em||null,qth_nao_informado:!old.chegada_qth_em&&!!old.qth_nao_informado},
    noQth:{qth_nao_informado:false},
    destination:{destino:old.destino||null},
    returning:{status:'EM OCORRENCIA',inicio_retorno_em:null},
    arrived:{status:'RETORNANDO',retorno_base_em:null,finalizado_em:null,finalizado_por:null,peso_ocorrencia:old.peso_ocorrencia??1,creditou_revezamento:!!old.creditou_revezamento}
  }[kind];
  const moved=kind==='returning'?['RETORNANDO','OCORRENCIA']:kind==='arrived'?['BASE','RETORNANDO']:null;
  try{
    if(kind==='arrived'&&v&&activeOccurrence(v))throw new Error('A viatura já foi empenhada de novo.');
    if(kind==='arrived'&&before.after){
      // Se alguém da equipe já saiu de novo, desfazer estragaria a contagem do revezamento.
      const {data:crewNow,error:crewError}=await supabase.from('equipe_plantao').select('id,status,ocorrencias_validas,ultimo_retorno_em').in('id',before.after.map(x=>x.id));
      if(crewError)throw crewError;
      const same=before.after.every(x=>{const n=(crewNow||[]).find(y=>y.id===x.id);return n&&norm(n.status)==='ATIVO'&&(n.ocorrencias_validas??0)===x.n&&(Date.parse(n.ultimo_retorno_em)||0)===x.at;});
      if(!same||activeTeamRows().some(m=>before.after.some(x=>x.id===m.id)&&memberIsBusy(m)))throw new Error('A equipe já mudou ou saiu em outra ocorrência.');
    }
    const {data,error}=await supabase.from('ocorrencias').update({...patch,observacao}).eq('id',oid).eq('status',o.status).select('id').maybeSingle();
    if(error)throw error;
    if(!data)throw new Error('A ocorrência mudou. Atualize o painel.');
    if(moved&&v){
      const r=await supabase.from('viaturas').update({status_atual:moved[1]}).eq('id',v.id).eq('status_atual',moved[0]).select('id').maybeSingle();
      if(r.error)throw r.error;
      if(!r.data)throw new Error('A situação da viatura mudou. Atualize o painel.');
    }
    // Chegada à base desfeita: devolve a contagem do revezamento como estava.
    if(kind==='arrived'&&!old.creditou_revezamento)for(const {id,...credit} of before.crew){
      const r=await supabase.from('equipe_plantao').update(credit).eq('id',id);
      if(r.error)throw r.error;
    }
    await loadAll(selectedDate());
    return true;
  }catch(error){alert('Não foi possível desfazer: '+(error.message||error));}
}
async function setOccurrenceQth(id){
  return withUndo('qth',id,()=>offline.userAction('Registrar chegada ao QTH',()=>setOccurrenceQthLocal(id)));
}
async function setOccurrenceQthLocal(id){
  if(!isOperator())return;
  const o=occurrences.find(x=>x.id===id);
  if(!o)return alert('Ocorrência não encontrada.');
  if(norm(o.status)!=='EM OCORRENCIA')return alert('A ocorrência não está mais em atendimento. Atualize o painel.');
  if(o.chegada_qth_em &&
    !await uiConfirm('A chegada ao QTH já foi registrada às '+fmtTime(o.chegada_qth_em)+'. Substituir pela hora atual?'))return;
  if(!o.chegada_qth_em&&o.qth_nao_informado &&
    !await uiConfirm('QTH marcado como NÃO INFORMADO.\n\nDeseja registrar a hora ATUAL como chegada?\n\nSó confirme se a equipe comunicou a chegada agora. Não substitua o horário real antigo pela hora atual.'))return;

  const now=new Date().toISOString();
  // Não sobrescreve atualização feita por outro operador.
  let request=supabase.from('ocorrencias')
    .update({chegada_qth_em:now,qth_nao_informado:false})
    .eq('id',id).eq('status','EM OCORRENCIA')
    .eq('qth_nao_informado',Boolean(o.qth_nao_informado));
  request=o.chegada_qth_em
    ?request.eq('chegada_qth_em',o.chegada_qth_em)
    :request.is('chegada_qth_em',null);
  const {data,error}=await request.select('id').maybeSingle();
  if(error)return alert('Não foi possível registrar a chegada ao QTH: '+error.message);
  if(!data)return alert('A ocorrência mudou. Atualize o painel.');
  await loadAll(selectedDate());
}
async function setOccurrenceQthNotInformed(id){
  return withUndo('noQth',id,()=>offline.userAction('Marcar QTH não informado',()=>setOccurrenceQthNotInformedLocal(id)));
}
async function setOccurrenceQthNotInformedLocal(id){
  if(!isOperator())return;
  const o=occurrences.find(x=>x.id===id);
  if(!o)return alert('Ocorrência não encontrada.');
  if(norm(o.status)!=='EM OCORRENCIA')return alert('A ocorrência não está mais em atendimento. Atualize o painel.');
  if(o.chegada_qth_em)return alert('O horário de chegada ao QTH já foi registrado. Esta opção não pode apagar um horário informado.');
  if(o.qth_nao_informado)return;
  if(!await uiConfirm('CONFIRMAR QTH NÃO INFORMADO?\n\nA equipe não informou a chegada ao QTH. O horário e o tempo até o QTH permanecerão em aberto, sem duração presumida.\n\nO retorno poderá ser registrado normalmente.'))return;

  const {data,error}=await supabase.from('ocorrencias')
    .update({chegada_qth_em:null,qth_nao_informado:true})
    .eq('id',id).eq('status','EM OCORRENCIA')
    .eq('qth_nao_informado',false).is('chegada_qth_em',null)
    .select('id').maybeSingle();
  if(error)return alert('Não foi possível registrar QTH não informado: '+error.message);
  if(!data)return alert('A ocorrência mudou ou outro operador registrou o QTH. Atualize o painel.');
  await loadAll(selectedDate());
}
async function setOccurrenceQta(...args){
  const result=await offline.userAction('Registrar QTA',()=>setOccurrenceQtaLocal(...args));
  await settleNoDriver().catch(error=>alert(error.message||error));
  return result;
}
async function setOccurrenceQtaLocal(oid,vid){
  if(!isOperator()||!await uiConfirm('CONFIRMAR QTA?\n\nA ocorrência não será contabilizada no revezamento e a viatura volta para BASE.'))return false;
  const now=new Date().toISOString();
  const r=await supabase.from('ocorrencias').update({status:'QTA',destino:'QTA',qta_em:now,finalizado_em:now,finalizado_por:profile?.nome||null,creditou_revezamento:false}).eq('id',oid);
  if(r.error){alert(r.error.message);return false;}
  if(!offline.afterCommit(()=>notifyQtaTelegram(oid)))notifyQtaTelegram(oid);

  // QTA não soma ocorrência, mas reinicia o relógio de tempo na base
  // para quem chegou a ser empenhado.
  const ids=[...new Set(occurrenceMembers(oid).map(x=>x.profissional_id).filter(Boolean))];
  const roster=await rosterForOccurrence(occurrences.find(o=>o.id===oid));
  for(const id of ids){
    const row=roster.find(m=>m.profissional_id===id);
    if(row)await supabase.from('equipe_plantao').update({ultimo_retorno_em:now}).eq('id',row.id);
  }
  await clearManualOnReturn(oid,vid);
  if(vid)await supabase.from('viaturas').update({status_atual:'BASE'}).eq('id',vid);
  await loadAll(selectedDate());
  return true;
}
async function setReturning(oid,vid){
  return withUndo('returning',oid,()=>offline.userAction('Registrar retorno à base',()=>setReturningLocal(oid,vid)));
}
async function setReturningLocal(oid,vid){
  if(!isOperator())return;
  const now=new Date().toISOString();
  if(oid){const r=await supabase.from('ocorrencias').update({status:'RETORNANDO',inicio_retorno_em:now}).eq('id',oid);if(r.error)return alert(r.error.message)}
  if(vid){const r=await supabase.from('viaturas').update({status_atual:'RETORNANDO'}).eq('id',vid);if(r.error)return alert(r.error.message)}
  await loadAll(selectedDate());
}
async function rosterForOccurrence(occ){
  if(!occ||occ.plantao_id===currentPlantao?.id||handoffIncomingIds(currentPlantao).includes(occ.id))return activeTeamRows();
  const result=await supabase.from('equipe_plantao').select('*').eq('plantao_id',occ.plantao_id).eq('status','ATIVO');
  if(result.error)throw result.error;
  return result.data||[];
}
async function creditOccurrence(occ){
  if(!occ||occ.creditou_revezamento)return;
  const members=occurrenceMembers(occ.id);
  const now=new Date().toISOString();
  const roster=await rosterForOccurrence(occ);
  for(const em of members){
    const m=roster.find(x=>x.profissional_id===em.profissional_id);
    if(!m)continue;
    await supabase.from('equipe_plantao').update({
      ocorrencias_validas:Number(m.ocorrencias_validas||0)+1,
      ultima_ocorrencia_em:now,
      ultimo_retorno_em:now,
      pontuacao_revezamento:Number(m.pontuacao_revezamento||0)+Number(occ.peso_ocorrencia||1)
    }).eq('id',m.id);
  }
  await supabase.from('ocorrencias').update({creditou_revezamento:true}).eq('id',occ.id);
}
/* Retorno à base com opção de peso especial. */
let pendingEffortArrival=null;
function refreshEffortArrival(){
  const selected=document.querySelector('input[name="occEffortWeight"]:checked');
  const weight=occurrenceEffortWeight(selected?.value);
  $('#occEffortReasonWrap').classList.toggle('hidden',weight===1);
  $('#occEffortPreview').textContent=weight===1
    ?'Uma ocorrência real e um ponto na fila. Confirme para finalizar normalmente.'
    :'Uma ocorrência real, '+weight+' pontos na fila e '+effortRestMinutes(weight)+
      ' minutos de prioridade reduzida após o retorno. O rádio pode escolher a equipe manualmente se necessário.';
}
function openEffortArrivalModal(oid,vid){
  if(!isOperator())return;
  const occ=occurrences.find(o=>o.id===oid&&o.viatura_id===vid);
  const vehicle=vehicleById(vid);
  if(!occ||norm(occ.status)!=='RETORNANDO'||statusInfo(vehicle).key!=='returning'){
    return alert('A situação da ocorrência mudou. Atualize o painel antes de finalizar.');
  }
  pendingEffortArrival={oid,vid};
  $('#occEffortTitle').textContent='Finalizar '+(vehicle.nome||vehicle.codigo)+' • OC. '+(occ.numero||'—');
  document.querySelector('input[name="occEffortWeight"][value="1"]').checked=true;
  $('#occEffortReason').value='';
  refreshEffortArrival();
  openModal('occEffortModal');
}
async function confirmEffortArrival(...args){
  const result=await withUndo('arrived',pendingEffortArrival?.oid,()=>offline.userAction('Finalizar atendimento',()=>confirmEffortArrivalLocal(...args)));
  await settleNoDriver().catch(error=>alert(error.message||error));
  return result;
}
async function confirmEffortArrivalLocal(){
  if(!pendingEffortArrival||!isOperator())return;
  const weight=occurrenceEffortWeight(document.querySelector('input[name="occEffortWeight"]:checked')?.value);
  const reason=$('#occEffortReason').value.trim();
  const btn=$('#confirmOccEffortBtn');
  if(btn.disabled)return;
  btn.disabled=true;
  try{
    const {oid,vid}=pendingEffortArrival;
    await setArrived(oid,vid,weight,reason);
    pendingEffortArrival=null;
    closeModal('occEffortModal');
  }catch(e){alert('Não foi possível finalizar o atendimento: '+(e.message||e))}
  finally{btn.disabled=false}
}
async function setArrived(oid,vid,weight=1,reason=''){
  if(!isOperator()||!currentPlantao)return;
  const current=occurrences.find(o=>o.id===oid&&o.viatura_id===vid);
  if(!current||norm(current.status)!=='RETORNANDO')throw new Error('A ocorrência não está retornando. Atualize o painel.');
  const now=new Date().toISOString();
  const peso=occurrenceEffortWeight(weight);
  const justification=effortAdjustmentNote({
    weight:peso,reason,operator:profile?.nome||session?.user?.email||'operador',
    time:new Date(now).toLocaleString('pt-BR')
  });
  const notes=[String(current.observacao||'').trim(),justification].filter(Boolean).join('\n\n')||null;
  const {data,error}=await supabase.from('ocorrencias')
    .update({status:'FINALIZADA',retorno_base_em:now,finalizado_em:now,
      finalizado_por:profile?.nome||null,peso_ocorrencia:peso,observacao:notes})
    .eq('id',oid).eq('status','RETORNANDO').select('id').maybeSingle();
  if(error)throw error;
  if(!data)throw new Error('A ocorrência foi alterada por outro operador. Atualize o painel.');
  // Crédito físico continua sendo 1. Somente a pontuação do revezamento recebe o peso.
  await creditOccurrence({...current,peso_ocorrencia:peso});
  await clearManualOnReturn(oid,vid);
  if(vid){
    const vr=await supabase.from('viaturas').update({status_atual:'BASE'}).eq('id',vid);
    if(vr.error)throw vr.error;
  }
  await loadAll(selectedDate());
  if(peso>1)setSync('Peso '+peso+' aplicado à ocorrência '+(current.numero||'—')+
    '. Descanso sugerido de '+effortRestMinutes(peso)+' minutos.','warn');
}

async function setVehicleStatus(...args){
  return offline.userAction('Alterar situação da viatura',()=>setVehicleStatusLocal(...args));
}
async function setVehicleStatusLocal(vId,key){
  if(!isOperator())return;
  const v=vehicleById(vId);
  if(!v)return alert('Viatura não encontrada.');
  if(activeOccurrence(v))return alert('Finalize a ocorrência antes de alterar a situação da viatura.');

  const previous=v.status_atual;
  const next=statusDbValue(key);
  v.status_atual=next;
  renderAll();
  setSync((v.nome||v.codigo)+' → '+statusInfo(v).label,'warn');

  const {error}=await supabase.from('viaturas').update({status_atual:next}).eq('id',vId);
  if(error){
    v.status_atual=previous;
    renderAll();
    setSync('Falha ao alterar situação da viatura','error');
    return alert('Não foi possível alterar a situação da viatura: '+error.message);
  }

  await loadAll(selectedDate());
  setSync((v.nome||v.codigo)+' atualizada para '+statusInfo(vehicleById(vId)||v).label);
}
/* Corrigir guarnição efetivamente empenhada, sem modificar a escala do plantão. */
function correctionRoleMatchesRecorded(row,role){
  const f=norm(row?.funcao);
  if(role==='driver')return f.includes('CONDUTOR');
  if(role==='nurse')return f.includes('ENFERM');
  if(role==='tech')return f.includes('TECN')||f.includes('ENFERM');
  if(role==='doctor')return f.includes('MEDIC');
  return false;
}
function correctionCrewOptions(v,role,o){
  const original=new Set(occurrenceMembers(o.id).map(x=>x.profissional_id));
  const candidates=[...activeTeamRows().filter(m=>original.has(m.profissional_id)),...dispatchCrewOptions(v,role)];
  const unique=new Set();
  return candidates.filter(m=>{
    // O RPC de correção recebe IDs da equipe_plantao, não IDs avulsos.
    // Médicos avulsos já empenhados são preservados separadamente.
    if(isDispatchAdhocDoctor(m))return false;
    if(unique.has(m.profissional_id)||norm(m.status||'ATIVO')!=='ATIVO')return false;
    if(!dispatchRoleMatch(m,role,v))return false;
    if(!isAnapolisVehicle(v)&&m.viatura_id!==v.id)return false;
    if(m.viatura_id&&m.viatura_id!==v.id&&vehicleById(m.viatura_id)?.base_id!==v.base_id)return false;
    if(isRotationMember(m)){
      const type=vehicleType(v).includes('USA')?'USA':'USB';
      if(role==='driver'&&!driverRotationAllowsMember(m,type))return false;
      if(role!=='driver'&&role!=='doctor'&&!norm(m.grupo_revezamento).includes(type))return false;
      if(earlyExitStatus(m)?.cutoff&&!original.has(m.profissional_id))return false;
    }
    if(!original.has(m.profissional_id)&&memberIsBusy(m))return false;
    unique.add(m.profissional_id);
    return true;
  }).sort((a,b)=>{
    const ai=original.has(a.profissional_id)?0:1;
    const bi=original.has(b.profissional_id)?0:1;
    return ai-bi||priorityPersonName(a).localeCompare(priorityPersonName(b),'pt-BR');
  });
}
async function openOccurrenceCrewCorrection(occurrenceId){
  if(!canEditOpenShift()||!currentPlantao)return;
  const o=occurrences.find(x=>x.id===occurrenceId);
  if(!o||o.plantao_id!==currentPlantao.id||!['EM OCORRENCIA','RETORNANDO'].includes(norm(o.status))){
    alert('Esta ocorrência não está mais em atendimento. Atualize o painel.');
    return;
  }
  const v=vehicleById(o.viatura_id);
  if(!v||!['USA','USB'].includes(vehicleType(v))){
    alert('A correção de guarnição está disponível para USA e USB.');
    return;
  }
  if(o.creditou_revezamento){
    alert('O crédito de revezamento já foi lançado. Esta ocorrência não pode ter a equipe alterada por este atalho.');
    return;
  }
  await ensureProfessionals();
  const original=occurrenceMembers(o.id);
  selectedCrewCorrection={
    occurrenceId:o.id,plantaoId:o.plantao_id,vehicleId:v.id,
    oldIds:original.map(row=>row.profissional_id).sort(),
    oldRows:original
  };
  $('#occCrewCorrectContext').textContent=(v.nome||v.codigo)+' • OC. '+(o.numero||'—');
  $('#occCrewCorrectPrevious').textContent=original.map(m=>
    (m.nome_snapshot||professionalNameById(m.profissional_id)||'—')+' ('+(m.funcao||'—')+')'
  ).join(' • ')||'Nenhum profissional gravado';
  const required=requiredDispatchRoles(v);
  const adhocDoctor=original.find(row=>
    norm(row.tipo_escala_no_momento)==='AVULSO_ACIONAMENTO'&&
    correctionRoleMatchesRecorded(row,'doctor'));
  const roles=dispatchSlotRoles(v).filter(role=>role!=='doctor'||!adhocDoctor);
  $('#occCrewCorrectFields').innerHTML=roles.map(role=>{
    const options=correctionCrewOptions(v,role,o);
    const current=original.find(row=>correctionRoleMatchesRecorded(row,role));
    const match=options.find(m=>m.profissional_id===current?.profissional_id);
    const needed=required.includes(role);
    const html=options.map(m=>{
      const fixed=!isRotationMember(m)&&m.viatura_id===v.id;
      const elsewhere=!isRotationMember(m)&&m.viatura_id&&m.viatura_id!==v.id;
      const status=fixed?' • FIXO NESTA VIATURA':elsewhere
        ?' • FIXO '+(vehicleById(m.viatura_id)?.nome||'EM OUTRA VIATURA'):' • REVEZAMENTO';
      return '<option value="'+esc(m.id)+'"'+(match?.id===m.id?' selected':'')+'>'+
        esc(priorityPersonName(m))+status+'</option>';
    }).join('');
    return '<label class="occ-crew-correct-field"><span>'+esc(dispatchRoleName(role))+
      (needed?' • OBRIGATÓRIO':' • OPCIONAL')+'</span><select data-crew-correction-role="'+esc(role)+'">'+
      '<option value="">'+(needed?'SELECIONE UM PROFISSIONAL':'NÃO ESCALADO')+'</option>'+
      html+'</select></label>';
  }).join('')+(adhocDoctor?
    '<div class="occ-crew-adhoc-doctor"><b>MÉDICO AVULSO PRESERVADO</b><span>'+
      esc(adhocDoctor.nome_snapshot||professionalNameById(adhocDoctor.profissional_id)||'—')+
      '</span><small>O médico registrado no acionamento será mantido ao corrigir condutor ou enfermeiro.</small></div>':'');
  $('#occCrewCorrectStatus').textContent='Confira os nomes e salve apenas a equipe desta ocorrência.';
  openModal('occCrewCorrectModal');
}
async function saveOccurrenceCrewCorrection(...args){
  return offline.userAction('Corrigir equipe da ocorrência',()=>saveOccurrenceCrewCorrectionLocal(...args));
}
async function saveOccurrenceCrewCorrectionLocal(){
  const draft=selectedCrewCorrection;
  if(!draft||!canEditOpenShift()||!currentPlantao||currentPlantao.id!==draft.plantaoId){
    alert('O plantão mudou. Reabra a correção e confira os dados.');
    return;
  }
  const o=occurrences.find(x=>x.id===draft.occurrenceId);
  const v=vehicleById(draft.vehicleId);
  if(!o||!v||o.viatura_id!==v.id||!['EM OCORRENCIA','RETORNANDO'].includes(norm(o.status))){
    $('#occCrewCorrectStatus').textContent='A ocorrência mudou. Atualize o painel.';
    return;
  }
  const options=[...$('#occCrewCorrectFields').querySelectorAll('[data-crew-correction-role]')];
  const selected=[],names=[],ids=new Set();
  for(const el of options){
    const role=el.dataset.crewCorrectionRole;
    if(!el.value){
      if(requiredDispatchRoles(v).includes(role)){
        $('#occCrewCorrectStatus').textContent='Selecione '+dispatchRoleName(role)+' para continuar.';
        el.focus();
        return;
      }
      continue;
    }
    const m=correctionCrewOptions(v,role,o).find(m=>m.id===el.value);
    if(!m){
      $('#occCrewCorrectStatus').textContent='Profissional indisponível. Atualize o painel e reabra a correção.';
      return;
    }
    if(ids.has(m.profissional_id)){
      $('#occCrewCorrectStatus').textContent='Um profissional não pode ocupar duas funções.';
      return;
    }
    ids.add(m.profissional_id);
    selected.push({id:m.id,role});
    names.push(dispatchRoleName(role)+': '+priorityPersonName(m));
  }
  const newIds=selected.map(x=>activeTeamRows().find(m=>m.id===x.id)?.profissional_id).sort();
  const oldScheduledRows=draft.oldRows.filter(row=>
    norm(row.tipo_escala_no_momento)!=='AVULSO_ACIONAMENTO');
  const oldScheduledIds=oldScheduledRows.map(row=>row.profissional_id).sort();
  if(JSON.stringify(newIds)===JSON.stringify(oldScheduledIds)){
    // A correção de função sem trocar profissional também pode ser válida.
    const previousRoles=oldScheduledRows.map(x=>norm(x.funcao)).sort();
    const selectedRoles=selected.map(x=>norm(activeTeamRows().find(m=>m.id===x.id)?.funcao||
      (x.role==='tech'?'Técnico de Enfermagem':dispatchRoleName(x.role)))).sort();
    if(JSON.stringify(previousRoles)===JSON.stringify(selectedRoles)){
      closeModal('occCrewCorrectModal');
      selectedCrewCorrection=null;
      return;
    }
  }
  const shiftedFixed=selected.map(x=>activeTeamRows().find(m=>m.id===x.id))
    .filter(m=>m&&!isRotationMember(m)&&m.viatura_id&&m.viatura_id!==v.id);
  const fixedWarning=shiftedFixed.length?'\n\nATENÇÃO: '+
    shiftedFixed.map(m=>priorityPersonName(m)+' está FIXO na '+(vehicleById(m.viatura_id)?.nome||'outra viatura')).join('; ')+
    '. Confirme que essa pessoa realmente foi empenhada aqui. A escala de origem não será alterada.':'';
  const message='CONFIRMAR CORREÇÃO DA GUARNIÇÃO?\n\n'+
    $('#occCrewCorrectContext').textContent+'\n\n'+names.join('\n')+
    fixedWarning+'\n\nEssa correção altera apenas a equipe registrada nesta ocorrência. A escala, os horários, a viatura e a sequência do revezamento permanecem intactos.';
  if(!await uiConfirm(message))return;
  const btn=$('#saveOccCrewCorrectBtn');
  btn.disabled=true;btn.textContent='SALVANDO EQUIPE...';
  try{
    const {data,error}=await supabase.rpc('corrigir_equipe_ocorrencia',{
      p_ocorrencia_id:draft.occurrenceId,
      p_viatura_id:draft.vehicleId,
      p_escolhas:selected,
      p_anteriores:draft.oldIds
    });
    if(error)throw error;
    {const oid=draft.occurrenceId;if(!offline.afterCommit(()=>notifyCrewTelegram(oid,{atualizar:true})))notifyCrewTelegram(oid,{atualizar:true});}
    closeModal('occCrewCorrectModal');
    selectedCrewCorrection=null;
    // v64c: recarregar só depois de o banco confirmar (falha na tela não desfaz a gravação).
    const refresh=async()=>{
      try{await loadAll(selectedDate(),currentPlantao?.turno);setSync(data+' profissional(is) na equipe corrigida • ocorrência e escala preservadas.','ok');}
      catch(e){setSync('Equipe corrigida • recarregue o painel','warn');}
    };
    if(!offline.afterCommit(refresh))await refresh();
  }catch(error){
    $('#occCrewCorrectStatus').textContent='Não foi gravado: '+(error.message||String(error))+'. Tente de novo.';
  }finally{
    btn.disabled=false;btn.textContent='SALVAR EQUIPE CORRIGIDA';
  }
}

/* Corrigir apenas o número de uma ocorrência já empenhada, sem alterar os demais dados. */
function openNumberCorrection(id){
  if(!canEditOpenShift()||!currentPlantao)return;
  const o=occurrences.find(x=>x.id===id&&x.plantao_id===currentPlantao.id);
  if(!o||!['EM OCORRENCIA','RETORNANDO'].includes(norm(o.status))){
    alert('Esta ocorrência não está mais em andamento. Atualize o painel antes de corrigir.');
    return;
  }
  const v=vehicleById(o.viatura_id);
  selectedNumberCorrection={
    id:o.id,plantaoId:o.plantao_id,vehicleId:o.viatura_id,
    oldNumber:o.numero==null?null:String(o.numero)
  };
  $('#occNumberCorrectVehicle').textContent=v?.nome||v?.codigo||o.viatura_snapshot||'Viatura não identificada';
  $('#occNumberCorrectPrevious').textContent=o.numero||'NÃO INFORMADO';
  $('#occNumberCorrectInput').value=o.numero||'';
  $('#occNumberCorrectStatus').textContent='Altera somente o número da ocorrência.';
  openModal('occNumberCorrectModal');
  $('#occNumberCorrectInput').focus();
  $('#occNumberCorrectInput').select();
}
async function saveNumberCorrection(...args){
  return offline.userAction('Corrigir número da ocorrência',()=>saveNumberCorrectionLocal(...args));
}
async function saveNumberCorrectionLocal(){
  const draft=selectedNumberCorrection;
  if(!draft||!canEditOpenShift()||!currentPlantao||currentPlantao.id!==draft.plantaoId){
    alert('O plantão mudou. Reabra a correção e confira os dados.');
    return;
  }
  const corrected=$('#occNumberCorrectInput').value.trim();
  if(!corrected){
    $('#occNumberCorrectStatus').textContent='Informe o número correto para salvar.';
    $('#occNumberCorrectInput').focus();
    return;
  }
  if(corrected.length>60){
    $('#occNumberCorrectStatus').textContent='O número deve ter no máximo 60 caracteres.';
    return;
  }
  if(corrected===draft.oldNumber){
    closeModal('occNumberCorrectModal');
    selectedNumberCorrection=null;
    return;
  }
  const vehicleName=$('#occNumberCorrectVehicle').textContent;
  if(!await uiConfirm('CONFIRMAR CORREÇÃO DO NÚMERO?\n\n'+vehicleName+
    '\nNúmero anterior: '+(draft.oldNumber||'NÃO INFORMADO')+
    '\nNúmero correto: '+corrected+
    '\n\nA ocorrência, a viatura, a equipe e os horários serão preservados.'))return;
  const button=$('#saveOccNumberCorrectBtn');
  button.disabled=true;
  button.textContent='SALVANDO...';
  let saved=false;
  try{
    // Confere o plantão, a viatura, o status e o número anterior.
    // Se outro operador alterou o número, não sobrescreve silenciosamente.
    let query=supabase.from('ocorrencias')
      .update({numero:corrected})
      .eq('id',draft.id).eq('plantao_id',draft.plantaoId)
      .eq('viatura_id',draft.vehicleId)
      .in('status',['EM OCORRENCIA','RETORNANDO']);
    query=draft.oldNumber===null?query.is('numero',null):query.eq('numero',draft.oldNumber);
    const {data,error}=await query.select('id,numero').maybeSingle();
    if(error)throw error;
    if(!data)throw new Error('O número, o status ou a ocorrência mudaram. Atualize o painel antes de tentar novamente.');
    saved=true;
    selectedNumberCorrection=null;
    closeModal('occNumberCorrectModal');
    await loadAll(selectedDate(),currentPlantao?.turno);
    setSync('Número da ocorrência corrigido para '+corrected+' • equipe e horários preservados.','ok');
  }catch(error){
    if(saved){
      setSync('Número salvo no banco. Não foi possível atualizar o painel; recarregue a página.','warn');
      alert('O número foi corrigido no banco, mas a atualização da tela falhou: '+(error.message||error));
    }else{
      $('#occNumberCorrectStatus').textContent='Não foi possível salvar: '+(error.message||error);
    }
  }finally{
    button.disabled=false;
    button.textContent='SALVAR NÚMERO CORRETO';
  }
}
function openOccurrenceEdit(id){
  if(!isOperator())return;
  const o=occurrences.find(x=>x.id===id);if(!o)return;
  selectedEditOccurrence=o;
  $('#editOccNumber').value=o.numero||'';$('#editOccNature').value=o.natureza||'';$('#editOccBairro').value=o.bairro||'';$('#editOccDestino').value=o.destino||'';$('#editOccEndereco').value=o.endereco||'';$('#editOccObs').value=o.observacao||'';
  openModal('occEditModal');
}
async function saveOccurrenceEdit(...args){
  return offline.userAction('Editar ocorrência',()=>saveOccurrenceEditLocal(...args));
}
async function saveOccurrenceEditLocal(){
  if(!isOperator()||!selectedEditOccurrence)return;
  const payload={numero:$('#editOccNumber').value.trim()||null,natureza:$('#editOccNature').value.trim()||null,bairro:$('#editOccBairro').value.trim()||null,destino:$('#editOccDestino').value.trim()||null,endereco:$('#editOccEndereco').value.trim()||null,observacao:$('#editOccObs').value.trim()||null};
  const before=selectedEditOccurrence;
  const {error}=await supabase.from('ocorrencias').update(payload).eq('id',before.id);
  if(error)return alert(error.message);
  // v64c: endereço mudou numa ocorrência ativa → a equipe recebe o endereço novo no Telegram.
  const moved=(before.endereco||null)!==payload.endereco||(before.bairro||null)!==payload.bairro;
  if(moved&&!['FINALIZADA','QTA','CANCELADA'].includes(norm(before.status))){
    const send=()=>remoteSupabase.functions.invoke('acionar-equipe',{body:{ocorrencia_id:before.id,aviso:'ENDERECO'}})
      .then(({data,error:e})=>{if(e||data?.ok===false||data?.erros?.length)setSync('Telegram: endereço novo não chegou para todos. Avise pelo rádio.','warn');})
      .catch(()=>setSync('Telegram: endereço novo não enviado. Avise pelo rádio.','warn'));
    if(!offline.afterCommit(send))send();
  }
  closeModal('occEditModal');selectedEditOccurrence=null;await loadAll(selectedDate());
}
async function deleteOccurrence(...args){
  return offline.userAction('Excluir ocorrência',()=>deleteOccurrenceLocal(...args));
}
async function deleteOccurrenceLocal(id){
  if(!isOperator())return;
  const o=occurrences.find(x=>x.id===id);if(!o)return;
  if(!await uiConfirm('EXCLUIR A OCORRÊNCIA #'+(o.numero||'—')+'?\n\nEla será removida do histórico e esta ação não pode ser desfeita.'))return;
  const active=!['FINALIZADA','QTA','CANCELADA'].includes(norm(o.status));
  // v64c: avisa a equipe ANTES de apagar (as confirmações do Telegram somem junto com a ocorrência).
  if(active&&occurrenceConfirmations.filter(c=>c.ocorrencia_id===id).some(c=>norm(c.status)!=='RETIRADO')){
    try{await remoteSupabase.functions.invoke('acionar-equipe',{body:{ocorrencia_id:id,aviso:'EXCLUIDA'}});}
    catch(e){console.warn('Aviso de exclusão pelo Telegram',e);}
  }
  if(o.viatura_id&&active){
    const {error:ev}=await supabase.from('viaturas').update({status_atual:'BASE'}).eq('id',o.viatura_id);
    if(ev)return alert('Viatura não voltou para a base: '+ev.message);
  }
  try{await revertLateOccurrenceCredit(o);}catch(e){return alert('Não foi possível excluir: '+(e.message||e));}
  const {error}=await supabase.from('ocorrencias').delete().eq('id',id);
  if(error)alert(error.message);else await loadAll(selectedDate());
}

/* ---------- escala expressa ---------- */
async function loadExpressScale(){
  const scaleCtx=activeScaleReference();
  const ala=scaleCtx.ala,turno=scaleCtx.turno;
  updateScaleReferenceUI();

  const {data,error}=await supabase.from('escala_fixa_anapolis')
    .select('*,profissionais(id,nome_completo,nome_de_guerra,funcao_sistema)')
    .eq('ala',ala).eq('turno',turno).eq('ativo',true).order('ordem');
  if(error){
    scaleRows=[];
    renderExpressDrivers();
    $('#expressStatus').className='express-status warn';
    $('#expressStatus').textContent=error.message;
    return;
  }
  scaleRows=data||[];
  $('#expressStatus').className='express-status '+(manualScaleReference?'warn':'ok');
  // Sem texto repetido na tela: só avisa quando a referência foi trocada à mão (05/12).
  $('#expressStatus').innerHTML=manualScaleReference
    ? 'REFERÊNCIA MANUAL: ALA '+esc(ala)+' • '+esc(turno)+'. Confira os titulares; o plantão operacional não foi alterado.'
    : '';
  renderExpressDrivers();
}
function expressDecisionTime(m){
  return new Date(m?.saiu_em||m?.entrou_em||m?.criado_em||0).getTime()||0;
}
// A posição de origem da escala (titular + ala/turno + tipo de viatura)
// não é a mesma coisa que a pessoa que está cobrindo outro titular.
// Ex.: Gabriel, titular da USB 06, pode estar em serviço substituindo
// Robson na USA 01; isso NÃO torna sua escala da USA 01 a decisão da USB 06.
function expressReferenceOwnsMember(r,v,m,{includeAbsent=false}={}){
  if(!r?.profissional_id||!v||!m||
     m.titular_profissional_id!==r.profissional_id)return false;
  if(norm(m.ala_escala)!==norm(r.ala)||
     norm(m.turno_escala)!==norm(r.turno))return false;
  if(m.viatura_id)return m.viatura_id===v.id;
  if(includeAbsent&&norm(m.tipo_alteracao_escala)==='AUSENTE')return true;
  if(!isRotationMember(m))return false;
  const expected=vehicleType(v).includes('USA')?'USA':'USB';
  return norm(m.revezamento_tipo_viatura)===expected||
    norm(m.grupo_revezamento)===expected+'_CONDUTOR';
}
function expressMemberOwnsSeat(r,v,m){
  return !!m&&(
    (m.viatura_id===v?.id&&teamRoleKey(m)==='driver')||
    (isRotationMember(m)&&expressReferenceOwnsMember(r,v,m))||
    (!!m&&m===titularLooseRotation(r,v))
  );
}
/* v60d: o próprio titular já está no revezamento do mesmo tipo (USA/USB), mas a linha
   não tem a marca da escala (ex.: entrou pela janela de equipe ou saiu de outra viatura).
   O card reconhece como REVEZAMENTO em vez de "NÃO ESCALADO" e não trava o botão. */
function titularLooseRotation(r,v){
  if(!r?.profissional_id||!v)return null;
  const expected=vehicleType(v).includes('USA')?'USA':'USB';
  return activeTeamRows().find(m=>m.profissional_id===r.profissional_id&&teamRoleKey(m)==='driver'&&
    isRotationMember(m)&&!m.viatura_id&&(!m.titular_profissional_id||m.titular_profissional_id===r.profissional_id)&&
    (norm(m.revezamento_tipo_viatura)===expected||norm(m.grupo_revezamento)===expected+'_CONDUTOR'))||null;
}
function expressLatestDecision(r){
  const v=vehicleByCode(r.codigo_viatura);
  return team
    .filter(m=>expressReferenceOwnsMember(r,v,m,{includeAbsent:true}))
    .sort((a,b)=>expressDecisionTime(b)-expressDecisionTime(a))[0]||null;
}
function isServingInShift(id){
  return !!id&&(activeTeamRows().some(m=>m.profissional_id===id)||
    internalScaleRows.some(row=>row.plantao_id===currentPlantao?.id&&row.profissional_id===id&&
      norm(row.status)==='ATIVO'&&['FIXO','ESCALADO','PERMUTA'].includes(norm(row.tipo_alteracao))));
}
/* v72: viatura de onde o condutor saiu ao ir para o revezamento (marca aberta na observação).
   Quem foi escalado numa viatura e está no revezamento continua aparecendo no card dela. */
function rotationOriginVehicle(m){
  if(!m||teamRoleKey(m)!=='driver'||!isRotationMember(m)||m.viatura_id)return null;
  const marks=[...String(m.observacao||'').matchAll(/\[(?:ANTES-REV|POOL-ANTES):([0-9a-f-]{36})\]/gi)];
  const v=marks.length?vehicleById(marks[marks.length-1][1]):null;
  return v&&norm(m.revezamento_tipo_viatura||String(m.grupo_revezamento||'').slice(0,3))===vehicleType(v)?v:null;
}
function rotationDriverFrom(v){
  return v?activeTeamRows().find(m=>rotationOriginVehicle(m)?.id===v.id)||null:null;
}
// Ao ir do FIXO para o revezamento, anota a viatura de origem (e fecha marcas antigas).
function rotationOriginPatch(m){
  const v=vehicleById(m?.viatura_id);
  if(!v||isRotationMember(m)||teamRoleKey(m)!=='driver'||!isAnapolisVehicle(v))return {};
  const old=String(m.observacao||'').replace(/\[POOL-ANTES:/gi,'[POOL-FEITO:').replace(/\[ANTES-REV:/gi,'[REV-FEITO:');
  return {observacao:(old?old+'\n':'')+rotationStamp()+' Fixo em '+(v.nome||v.codigo)+' → revezamento [ANTES-REV:'+v.id+']'};
}
function seatModeHtml(m,disabled,extra=''){
  const rot=isRotationMember(m),off=disabled?' disabled':'';
  const b=(mode,label,on)=>'<button type="button"'+off+' class="'+(on?'active':'')+'" aria-pressed="'+on+'" data-seat-member="'+esc(m.id)+'" data-seat-mode="'+mode+'">'+label+'</button>';
  return '<div class="exp-seg" role="group" aria-label="Situação do condutor">'+b('FIXO','FIXO',!rot)+b('REVEZAMENTO','REVEZAR',rot)+extra+'</div>';
}
document.addEventListener('click',async e=>{
  const b=e.target.closest('[data-seat-mode]');
  if(!b||b.disabled)return;
  e.preventDefault();e.stopPropagation();
  const m=activeTeamRows().find(x=>x.id===b.dataset.seatMember),fix=b.dataset.seatMode==='FIXO';
  if(!m)return alert('A escala mudou. Clique em ATUALIZAR e tente de novo.');
  if(fix!==isRotationMember(m))return;
  const key=fix?rotationGroupKeyOf(m):bulkRotationGroup(m);
  if(key)await applyGroupRotation(key,fix,m.id);
},true);
function expressRowState(r){
  const v=vehicleByCode(r.codigo_viatura);
  const active=activeTeamRows();
  const isPermutaRow=m=>norm(m.tipo_alteracao_escala)==='PERMUTA';
  const movedAway=m=>{const o=m&&!isPermutaRow(m)?rotationOriginVehicle(m):null;return !!o&&o.id!==v?.id;};
  const loose=titularLooseRotation(r,v),from=rotationDriverFrom(v);
  const current=(v?currentByRole(v.id,'driver'):null)||active.find(m=>
    teamRoleKey(m)==='driver'&&isRotationMember(m)&&
    expressReferenceOwnsMember(r,v,m)&&!movedAway(m)
  )||(movedAway(loose)?null:loose)||(from&&!isPermutaRow(from)?from:null)||null;

  if(!r.profissional_id)return {state:'unresolved',label:'NÃO CADASTRADO',v,current};

  if(current){
    // Uma permuta registrada continua sendo permuta mesmo quando o titular
    // está substituindo alguém em outra viatura. A presença dele em outro
    // posto NÃO anula a identificação da permuta desta posição.
    const isPermuta=current.profissional_id!==r.profissional_id&&
      norm(current.tipo_alteracao_escala)==='PERMUTA';
    if(isPermuta){
      const mode=isRotationMember(current)?'REVEZAMENTO':'FIXO';
      return {state:'permuta',label:'PERMUTA • '+mode,v,current};
    }
    const moved=norm(current.tipo_alteracao_escala)==='TROCA_VIATURA'||
      (current.profissional_id!==r.profissional_id&&isServingInShift(r.profissional_id));
    if(moved&&!isRotationMember(current))return {state:'fixed',label:'TROCA DE VIATURA',v,current};
    if(isRotationMember(current)){
      const seat=!expressMemberOwnsSeat(r,v,current);
      return {state:'rotation',label:seat&&norm(current.tipo_alteracao_escala)==='EXTRA'?'EXTRA • REVEZAMENTO':'REVEZAMENTO',v,current,seat};
    }
    return {state:'fixed',label:'FIXO',v,current};
  }

  const previsto=v?team.find(m=>norm(m.status)==='PREVISTO'&&teamRoleKey(m)==='driver'&&
    (m.viatura_id===v.id||(isRotationMember(m)&&!m.viatura_id&&(expressReferenceOwnsMember(r,v,m)||m.profissional_id===r.profissional_id)))):null;
  if(previsto)return {state:'previsto',label:'⏳ AINDA NÃO CHEGOU',v,current:null,previsto};
  const decision=expressLatestDecision(r);
  if(norm(decision?.tipo_alteracao_escala)==='AUSENTE')return {state:'absent',label:'AUSENTE',v,current:null};
  return {state:'vacant',label:'NÃO ESCALADO',v,current:null};
}
/* v61: cartão limpo (pesquisa ISA-101 / NN/g): cada informação uma vez, cor só em exceção,
   à vista só FIXO | REVEZAR | AUSENTE; permuta, chegada, saída, nº, editar e desescalar no ⋯. */
function expressMoreMenuHtml(items){
  const list=items.filter(Boolean);
  if(!list.length)return '';
  // v63d: ações à vista numa faixa discreta (pedido do Leonardo), não mais escondidas no ⋯.
  return '<div class="exp-actions" role="group" aria-label="Outras ações">'+list.join('')+'</div>';
}
function expressOccCountHtml(m){
  if(!m)return '';
  const n=completedOccurrencesForMember(m).length;
  return '<span class="exp-occ-count'+(n?' has':'')+'" title="Ocorrências finalizadas no plantão">'+n+'</span>';
}
function expressCard(r){
  const st=expressRowState(r),v=st.v,current=st.current;
  const titular=fixedReferenceName(r);
  const person=current||st.previsto||null;
  const currentName=current?displayName(current.profissionais):st.previsto?(displayName(st.previsto.profissionais)||st.previsto.nome_snapshot||'—'):'';
  const isFixed=st.state==='fixed',permuta=st.state==='permuta'&&!!current;
  const editable=canEditQuiet();
  const open=isOperator()&&norm(currentPlantao?.status)==='ABERTO';
  const anapolisSeat=!!v&&isAnapolisVehicle(v)&&editable;
  const scaleNow=current&&editable?cachedDriverScale():null;
  const needsDecision=!!(scaleNow&&classifyDriverRow(current,scaleNow).state==='decide');
  const shown=currentName||titular||'SEM TITULAR';
  const sub=permuta?'permuta de '+(titular||'titular')
    :currentName&&titular&&norm(titular)!==norm(currentName)?'titular: '+titular:'';
  const rot=permuta&&isRotationMember(current);
  const seg0=st.previsto?'<div class="exp-seg" role="group" aria-label="Situação do condutor"><button type="button" class="absent" data-exp-absent="'+r.id+'">AUSENTE</button></div>':'<div class="exp-seg" role="group" aria-label="Situação do condutor">'+
    (permuta&&editable
      ?'<button type="button" class="'+(rot?'':'active')+'" data-exp-mode="'+esc(r.id)+'" data-mode="FIXO">FIXO</button>'+
       '<button type="button" class="'+(rot?'active':'')+'" data-exp-mode="'+esc(r.id)+'" data-mode="REVEZAMENTO">REVEZAR</button>'
      :'<button type="button" class="'+(isFixed?'active':'')+'" aria-pressed="'+isFixed+'" title="'+(isFixed?'Fixo nesta viatura':'Escalar o titular fixo nesta viatura')+'" data-exp-fixed="'+r.id+'">FIXO</button>'+
       '<button type="button" class="'+(st.state==='rotation'?'active':'')+'" data-exp-rotation="'+r.id+'">REVEZAR</button>')+
    '<button type="button" class="absent '+(st.state==='absent'?'active':'')+'" data-exp-absent="'+r.id+'">AUSENTE</button></div>';
  const seg=st.seat?seatModeHtml(current,!editable):editable?seg0:seg0.replace(/<button type="button"/g,'<button type="button" disabled');
  const more=open?expressMoreMenuHtml([
    st.seat?'':'<button type="button" class="exp-permuta" data-exp-swap="'+r.id+'"><span aria-hidden="true">⇄</span> PERMUTA</button>',
    current&&anapolisSeat?'<button type="button" data-exp-late="'+esc(current.id)+'"><span aria-hidden="true">⏳</span> Não chegou</button>':'',
    current&&anapolisSeat?'<button type="button" data-exp-exit="'+esc(current.id)+'" class="'+(anyExitScheduled(current)?'is-set':'')+(fixedExitInfo(current)?.due?' is-due':'')+'" title="'+esc(anyExitScheduled(current)?anyExitLabel(current):'Programar saída')+'"><span aria-hidden="true">⏱</span> '+(anyExitScheduled(current)?'Saída '+esc(earlyExitTimeLabel(current)):'Saída')+'</button>':'',
    current?'<button type="button" data-individual-occ="'+esc(current.id)+'">+ Nº ocorrência</button>':'',
    current&&v&&r.profissional_id&&!st.seat?'<button type="button" data-exp-edit="'+esc(r.id)+'"><span aria-hidden="true">✎</span> Editar</button>':'',
    current?'<button type="button" class="danger" data-unassign-member="'+esc(current.id)+'" data-unassign-vehicle="'+esc(current.viatura_id||'')+'">Desescalar</button>':''
  ]):'';
  return '<article class="express-driver-card '+(v&&vehicleType(v).includes('USA')?'kind-usa ':'')+st.state+(current&&st.state!=='absent'?' is-scaled':'')+(needsDecision?' needs-decision':'')+'"'+(v?' data-exp-vehicle="'+esc(v.id)+'"':'')+'>'+
    '<div class="express-driver-top"><div class="express-vtr">'+esc(v?.nome||r.codigo_viatura)+'</div>'+
      '<div class="express-driver-tools">'+(isFixed?'':'<span class="express-row-badge '+st.state+'">'+st.label+'</span>')+'</div></div>'+
    '<div class="exp-person'+(current?'':' muted')+'"><strong>'+esc(shown)+'</strong>'+expressOccCountHtml(current)+(current?exitBadgeHtml(current):'')+'</div>'+
    (sub?'<div class="exp-person-sub">'+esc(sub)+'</div>':'')+
    (needsDecision?'<button type="button" class="express-decide-btn" data-permuta-review="1">⚠ Não é o titular: PERMUTA ou EXTRA?</button>':'')+
    (st.previsto&&editable?'<div class="express-late-box is-only-btn">'+
      '<button type="button" class="crew-arrived-btn" data-arrived="'+esc(st.previsto.id)+'">✓ CHEGOU</button></div>':'')+
    seg+more+
  '</article>';
}
// v59: na permuta, troca FIXO <-> REVEZAMENTO com um clique, mantendo o titular.
async function expressQuickPermutaMode(rowId,mode){
  if(!canEditOpenShift())return;
  const r=scaleRows.find(x=>x.id===rowId),v=vehicleByCode(r?.codigo_viatura);
  const st=r?expressRowState(r):null,old=st?.current;
  if(!r||!v||!old||st.state!=='permuta')return alert('A escala mudou. Clique em ATUALIZAR e tente de novo.');
  const isRotation=mode==='REVEZAMENTO';
  if(isRotation===isRotationMember(old))return;
  if(memberIsBusy(old)||activeOccurrence(v))return alert('Aguarde o fim da ocorrência para alterar a escala.');
  const type=vehicleType(v).includes('USA')?'USA':'USB';
  const assignment={
    tipo_escala:isRotation?'REVEZAMENTO':'FIXO EM VIATURA',
    viatura_id:isRotation?null:v.id,
    viatura_snapshot:isRotation?null:v.nome,
    grupo_revezamento:isRotation?type+'_CONDUTOR':null,
    revezamento_tipo_viatura:isRotation?type:null,
    ...(isRotation?rotationOriginPatch(old):{})
  };
  let ok=false;
  try{
    ok=await offline.userAction('Permuta: fixo ou revezamento',async()=>{
      const {error}=await supabase.from('equipe_plantao').update(assignment).eq('id',old.id).eq('status','ATIVO');
      if(error)throw error;
      return true;
    });
  }catch(e){return alert('Não foi possível alterar: '+(e.message||e));}
  if(actionFailed(ok))return;
  markOperationalDirty();
  await loadAll(selectedDate());await loadExpressScale();
}
/* v60c: viatura de Anápolis sem condutor previsto na escala fixa também aparece
   em Montar equipe, para escalar um condutor (extra/permuta) pela janela de equipe. */
function vacantScaleVehicles(type){
  const withRow=new Set(scaleRows.map(r=>vehicleByCode(r.codigo_viatura)?.id).filter(Boolean));
  return vehicles.filter(v=>isAnapolisVehicle(v)&&vehicleType(v)===type&&!withRow.has(v.id))
    .sort((a,b)=>String(a.nome).localeCompare(String(b.nome),'pt-BR',{numeric:true}));
}
function vacantSeatDriver(v){
  return activeTeamRows().find(m=>m.viatura_id===v.id&&teamRoleKey(m)==='driver')||rotationDriverFrom(v);
}
function expressVacantCard(v){
  const current=vacantSeatDriver(v);
  const previsto=current?null:team.find(m=>norm(m.status)==='PREVISTO'&&teamRoleKey(m)==='driver'&&(m.viatura_id===v.id||rotationOriginVehicle(m)?.id===v.id))||null;
  const person=current||previsto,rot=!!current&&isRotationMember(current);
  const name=person?displayName(person.profissionais)||person.nome_snapshot:'';
  const open=isOperator()&&norm(currentPlantao?.status)==='ABERTO',editable=canEditQuiet();
  const permuta=norm(current?.tipo_alteracao_escala)==='PERMUTA';
  const badge=previsto?'⏳ AINDA NÃO CHEGOU':current?(permuta?'PERMUTA':'EXTRA')+(rot?' • REVEZAMENTO':''):'SEM CONDUTOR';
  const exitSet=current&&anyExitScheduled(current);
  const more=open&&current?expressMoreMenuHtml([
    editable?'<button type="button" data-exp-late="'+esc(current.id)+'"><span aria-hidden="true">⏳</span> Não chegou</button>':'',
    editable?'<button type="button" data-exp-exit="'+esc(current.id)+'" class="'+(exitSet?'is-set':'')+'"><span aria-hidden="true">⏱</span> '+(exitSet?'Saída '+esc(earlyExitTimeLabel(current)):'Saída')+'</button>':'',
    '<button type="button" data-individual-occ="'+esc(current.id)+'">+ Nº ocorrência</button>',
    '<button type="button" class="danger" data-unassign-member="'+esc(current.id)+'" data-unassign-vehicle="'+esc(current.viatura_id||'')+'">Desescalar</button>']):'';
  const assign=label=>'<button type="button" class="vacant-assign" data-exp-vacant="'+esc(v.id)+'">'+label+'</button>';
  const actions=previsto
    ?(editable?'<div class="express-late-box is-only-btn"><button type="button" class="crew-arrived-btn" data-arrived="'+esc(previsto.id)+'">✓ CHEGOU</button></div>':'')
    :current?seatModeHtml(current,!editable,!rot&&open?assign('TROCAR'):'')
    :open?'<div class="exp-seg single">'+assign('+ ESCALAR CONDUTOR')+'</div>':'';
  return '<article class="express-driver-card '+(vehicleType(v).includes('USA')?'kind-usa ':'')+(previsto?'previsto':rot?'rotation':'vacant')+(current?' has-driver is-scaled':'')+'" data-exp-vehicle="'+esc(v.id)+'">'+
    '<div class="express-driver-top"><div class="express-vtr">'+esc(v.nome||v.codigo)+'</div>'+
      '<div class="express-driver-tools"><span class="express-row-badge '+(previsto?'previsto':rot?'rotation':'vacant')+'">'+badge+'</span></div></div>'+
    '<div class="exp-person'+(current?'':' muted')+'"><strong>'+esc(name||'—')+'</strong>'+expressOccCountHtml(current)+(current?exitBadgeHtml(current):'')+'</div>'+
    actions+more+
  '</article>';
}
function renderExpressDrivers(){
  const usa=scaleRows.filter(r=>norm(r.codigo_viatura).startsWith('USA'));
  const usb=scaleRows.filter(r=>norm(r.codigo_viatura).startsWith('USB'));
  const group=(type,title,sub,list)=>{
    const ready=list.filter(r=>['fixed','rotation','permuta'].includes(expressRowState(r).state)).length;
    const groupBtns=groupRotationButtonsHtml(type+'_CONDUTOR');
    const vacant=vacantScaleVehicles(type);
    const vacantReady=vacant.filter(vacantSeatDriver).length;
    const total=list.length+vacant.length;
    return '<section class="express-vehicle-section" data-exp-type="'+type+'"><div class="express-vehicle-section-head"><div><h3>'+title+'</h3></div>'+(groupBtns?'<span class="group-rotation-actions">'+groupBtns+'</span>':'')+'<span>'+(ready+vacantReady)+' de '+total+' escalados</span></div><div class="express-driver-grid">'+(total?[...list.map(r=>({code:r.codigo_viatura,html:expressCard(r)})),...vacant.map(v=>({code:v.codigo||v.nome,html:expressVacantCard(v)}))]
      // v60q: viatura sem titular entra na ordem do prefixo (USB 01 antes da USB 02), não no fim.
      .sort((x,y)=>String(norm(x.code)).replace(/\s/g,'').localeCompare(String(norm(y.code)).replace(/\s/g,''),'pt-BR',{numeric:true}))
      .map(x=>x.html).join(''):'<div class="autocomplete-empty">Nenhum registro.</div>')+'</div></section>';
  };
  const motoTyping=document.activeElement?.matches?.('[data-moto-search]')?{slot:document.activeElement.dataset.motoSearch,value:document.activeElement.value}:null;
  $('#expressDriverGrid').innerHTML=expressPendingDriversHtml()+group('USA','USA — SUPORTE AVANÇADO','Condutores das Unidades de Suporte Avançado',usa)+group('USB','USB — SUPORTE BÁSICO','Condutores das Unidades de Suporte Básico',usb);
  $('#expressDriverGrid').insertAdjacentHTML('beforeend','<div id="expressMotoBlock"></div>'+sectionSaveButtonHtml('drivers'));
  renderExpressMoto();
  renderSectionSaveButtons();
  bindUnassignButtons($('#expressDriverGrid'));
  $('#expressDriverGrid').querySelectorAll('[data-exp-edit]').forEach(b=>b.onclick=()=>expressSwap(b.dataset.expEdit,true));
  $('#expressDriverGrid').querySelectorAll('[data-exp-fixed]').forEach(b=>b.onclick=()=>expressUseFixed(b.dataset.expFixed));
  $('#expressDriverGrid').querySelectorAll('[data-exp-rotation]').forEach(b=>b.onclick=()=>expressToggleRotation(b.dataset.expRotation));
  $('#expressDriverGrid').querySelectorAll('[data-exp-swap]').forEach(b=>b.onclick=()=>expressSwap(b.dataset.expSwap));
  $('#expressDriverGrid').querySelectorAll('[data-exp-mode]').forEach(b=>b.onclick=()=>expressQuickPermutaMode(b.dataset.expMode,b.dataset.mode));
  $('#expressDriverGrid').querySelectorAll('[data-exp-absent]').forEach(b=>b.onclick=()=>expressAbsent(b.dataset.expAbsent));
  $('#expressDriverGrid').querySelectorAll('[data-exp-vacant]').forEach(b=>b.onclick=()=>openTeamModal(b.dataset.expVacant,{driverOnly:true}));
  $('#expressDriverGrid').querySelectorAll('[data-individual-occ]').forEach(b=>b.onclick=()=>openIndividualOccurrence(b.dataset.individualOcc));
  // Recarregou no meio da digitação: devolve o texto e o cursor.
  if(motoTyping){const i=$('#expressMotoBlock [data-moto-search="'+motoTyping.slot+'"]');if(i){i.value=motoTyping.value;i.focus();if(i.value)motoAutocomplete(i);}}
}
/* v66: MOTOLÂNCIA na escala operacional — 2 vagas escolhidas a cada plantão, sem fila. */
let motoEditingSlot='';
function motoVehicle(){return vehicles.find(v=>isAnapolisVehicle(v)&&vehicleType(v).includes('MOTO'))||null;}
function motoSlotRow(v,n,status='ATIVO'){
  return team.find(m=>norm(m.status||'ATIVO')===status&&m.viatura_id===v.id&&norm(m.funcao)==='MOTOLANCIA '+n)||null;
}
function motoCardHtml(v,n){
  const current=motoSlotRow(v,n),previsto=current?null:motoSlotRow(v,n,'PREVISTO'),m=current||previsto,key=v.id+'|'+n;
  const open=canEditQuiet();
  const searching=open&&(!m||motoEditingSlot===key);
  const more=open&&m?expressMoreMenuHtml([
    current?'<button type="button" data-exp-late="'+esc(m.id)+'"><span aria-hidden="true">⏳</span> Não chegou</button>':'',
    current?'<button type="button" data-exp-exit="'+esc(m.id)+'" class="'+(anyExitScheduled(m)?'is-set':'')+'"><span aria-hidden="true">⏱</span> '+(anyExitScheduled(m)?'Saída '+esc(earlyExitTimeLabel(m)):'Saída')+'</button>':'',
    '<button type="button" data-moto-edit="'+esc(key)+'"><span aria-hidden="true">✎</span> Editar</button>',
    current?'<button type="button" class="danger" data-unassign-member="'+esc(m.id)+'" data-unassign-vehicle="'+esc(v.id)+'">Desescalar</button>':'']):'';
  return '<article class="express-driver-card kind-moto '+(current?'fixed is-scaled':previsto?'previsto':'vacant')+'" data-exp-vehicle="'+esc(v.id)+'">'+
    '<div class="express-driver-top"><div class="express-vtr">MOTOLÂNCIA '+n+'</div>'+(m?'':'<span class="express-row-badge vacant">NÃO ESCALADO</span>')+'</div>'+
    (m?'<div class="exp-person"><strong>'+esc(displayName(m.profissionais)||m.nome_snapshot||'—')+'</strong>'+(current?expressOccCountHtml(current)+exitBadgeHtml(current):'')+'</div>':'')+
    (previsto&&open?'<div class="express-late-box"><span>⏳ AINDA NÃO CHEGOU</span><button type="button" class="crew-arrived-btn" data-arrived="'+esc(previsto.id)+'">✓ CHEGOU</button></div>':'')+
    (searching?'<div class="autocomplete-shell"><input class="moto-search" data-moto-search="'+esc(key)+'" autocomplete="off" placeholder="Digite o nome" aria-label="Buscar motolância '+n+'"><div class="autocomplete-results floating" data-moto-results="'+esc(key)+'"></div></div>':'')+
    more+'</article>';
}
function renderExpressMoto(){
  const box=$('#expressMotoBlock'),v=motoVehicle();
  if(!box)return;
  if(!v){box.innerHTML='';return;}
  const n=[1,2].filter(i=>motoSlotRow(v,i)).length;
  box.innerHTML='<section class="express-vehicle-section" data-exp-type="MOTO"><div class="express-vehicle-section-head"><div><h3>MOTOLÂNCIA</h3></div><span>'+n+' de 2 escalados</span></div>'+
    '<div class="express-driver-grid">'+motoCardHtml(v,1)+motoCardHtml(v,2)+'</div></section>';
  box.querySelectorAll('[data-moto-edit]').forEach(b=>b.onclick=()=>{
    motoEditingSlot=motoEditingSlot===b.dataset.motoEdit?'':b.dataset.motoEdit;renderExpressMoto();bindUnassignButtons($('#expressMotoBlock'));
    $('#expressMotoBlock [data-moto-search="'+motoEditingSlot+'"]')?.focus();
  });
  box.querySelectorAll('[data-moto-search]').forEach(i=>i.oninput=()=>motoAutocomplete(i));
}
function motoAutocomplete(input){
  const box=input.closest('.autocomplete-shell').querySelector('.autocomplete-results'),q=norm(input.value);
  if(!q)return hideSuggestions(box);
  const list=searchForField('moto',p=>searchMatches(p,q),12,q);
  if(!list.length&&retryEmptySearch(box,()=>{if(document.body.contains(input))motoAutocomplete(input);}))return;
  box.innerHTML=list.length?list.map(p=>'<button type="button" class="autocomplete-result" data-moto-pick="'+esc(p.id)+'"><b>'+esc(displayName(p))+'</b>'+regionalPersonTag(p)+'<small>'+esc(p.nome_completo)+(hasProfessionalFunction(p,'Motolância')?' • Motolância':'')+'</small></button>').join('')
    :'<div class="autocomplete-empty">Nenhum profissional encontrado.</div>';
  box.classList.add('show');
  if(list.length)markFirstSuggestion(box);
  box.querySelectorAll('[data-moto-pick]').forEach(b=>b.onclick=()=>saveMotoSlot(input.dataset.motoSearch,b.dataset.motoPick));
}
async function saveMotoSlot(key,proId){
  if(!canEditOpenShift())return;
  const [vId,n]=key.split('|');
  const ok=await offline.userAction('Escalar motolância',async()=>{
    try{
      await closePrevistoRows(m=>m.viatura_id===vId&&norm(m.funcao)==='MOTOLANCIA '+n&&m.profissional_id!==proId);
      return await assignProfessionalToVehicle(proId,vId,'Motolância '+n,'ESCALA_EXPRESSA');
    }
    catch(e){alert('Não foi possível escalar: '+(e.message||e));return false;}
  });
  if(actionFailed(ok)||!ok)return;
  motoEditingSlot='';
  document.activeElement?.blur?.();
  markOperationalDirty();
  await loadAll(selectedDate());await loadExpressScale();await refreshBookProjection().catch(()=>{});
}
// v61: menu ⋯ fecha ao escolher uma ação ou clicar fora.
document.addEventListener('click',e=>{
  document.querySelectorAll('details.exp-more[open],details.card-more[open]').forEach(d=>{
    if(!d.contains(e.target)||e.target.closest('.exp-more-menu button,.card-more-menu button'))d.removeAttribute('open');
  });
});
async function expressUseFixed(...args){
  const r=await offline.userAction('Escalar condutor fixo',()=>expressUseFixedLocal(...args));
  await autoOffDriversPool().catch(()=>{});
  await settleNoDriver().catch(error=>alert(error.message||error));
  return r;
}
async function expressUseFixedLocal(rowId){
  if(!canEditOpenShift())return;
  if(!currentPlantao)await ensurePlantaoForBook();
  const r=scaleRows.find(x=>x.id===rowId),v=vehicleByCode(r?.codigo_viatura);
  if(!r?.profissional_id||!v)return alert('Titular ou viatura não vinculado ao banco.');
  try{
    const st=expressRowState(r);
    const now=new Date().toISOString();
    const own=st.current||titularLooseRotation(r,v);
    if(own&&isRotationMember(own)&&expressMemberOwnsSeat(r,v,own)){
      await assignProfessionalToVehicle(own.profissional_id,v.id,'Condutor','AJUSTE_FIXACAO',true,
        preservePermutaMetadata(own,driverScaleMetadata({...r,...activeScaleReference()},'FIXO')));
      markOperationalDirty();await loadAll(selectedDate());await loadExpressScale();await refreshBookProjection();return;
    }
    const titularEmOutroPosto=activeTeamRows().find(m=>
      m.profissional_id===r.profissional_id && m.id!==st.current?.id);
    if(st.state!=='fixed'&&titularEmOutroPosto){
      const other=vehicleById(titularEmOutroPosto.viatura_id);
      throw new Error((r.nome_referencia||'O titular')+' já está escalado '+ 
        (other?'na '+(other.nome||other.codigo):'em outro revezamento/permuta')+
        '. A escala dele será preservada. Corrija primeiro a posição de origem, se desejar transferi-lo.');
    }
    if(st.current&&!expressMemberOwnsSeat(r,v,st.current))
      throw new Error('A posição encontrada pertence a outra viatura. Nenhuma alteração realizada.');

    if(st.state==='fixed'&&st.current){
      return; // v64: FIXO já marcado é só estado; retirar é pelo botão Desescalar
    }else{
      // Ao trocar de REVEZAMENTO, PERMUTA ou AUSENTE para FIXO,
      // encerra a decisão anterior antes de escalar o titular na viatura.
      if(st.current)await deactivateTeamRow(st.current,now);
      const titularElsewhere=activeTeamRows().find(m=>m.profissional_id===r.profissional_id);
      if(titularElsewhere)await deactivateTeamRow(titularElsewhere,now);

      await assignProfessionalToVehicle(r.profissional_id,v.id,'Condutor','ESCALA_EXPRESSA');
      const cur=activeTeamRows().find(m=>m.viatura_id===v.id&&m.profissional_id===r.profissional_id&&teamRoleKey(m)==='driver');
      if(cur){
        const {error}=await supabase.from('equipe_plantao').update({
          titular_profissional_id:r.profissional_id,
          nome_titular_escala:r.nome_referencia,
          tipo_alteracao_escala:'FIXO',
          ala_escala:activeScaleReference().ala,
          turno_escala:activeScaleReference().turno
        }).eq('id',cur.id);
        if(error)throw error;
      }
    }
    markOperationalDirty();
    await loadAll(selectedDate());await loadExpressScale();
  }catch(e){alert(e.message||e)}
}
// Botões diretos FIXO / REVEZAMENTO mantêm o valor consumido pelo salvamento atual.
function setExpressPermutaMode(mode){
  // v59: nada vem marcado numa permuta nova; o rádio escolhe fixo ou revezamento.
  const chosen=mode==='REVEZAMENTO'?'REVEZAMENTO':mode==='FIXO'?'FIXO':'';
  $('#expressPermutaMode').value=chosen;
  $$('#expressPermutaModeButtons [data-permuta-mode]').forEach(button=>{
    const active=button.dataset.permutaMode===chosen;
    button.classList.toggle('is-selected',active);
    button.setAttribute('aria-pressed',String(active));
  });
}
function updateExpressPermutaModeLabels(){
  const r=selectedExpressPermutaRow,v=vehicleByCode(r?.codigo_viatura);
  if(!v)return;
  const type=vehicleType(v).includes('USA')?'USA':'USB';
  const pro=professionals.find(p=>p.id===$('#expressPermutaProId').value);
  const name=pro?(displayName(pro)||pro.nome_completo):'';
  const fixed=$('#expressPermutaModeButtons [data-permuta-mode="FIXO"]'),rot=$('#expressPermutaModeButtons [data-permuta-mode="REVEZAMENTO"]');
  // v60p: só FIXO / REVEZAMENTO, sem frase (pedido do Leonardo: menos texto).
  if(fixed)fixed.textContent='FIXO';
  if(rot)rot.textContent='REVEZAMENTO';
}
function expressSwap(rowId,editing=false){
  if(!canEditOpenShift())return;
  const r=scaleRows.find(x=>x.id===rowId),v=vehicleByCode(r?.codigo_viatura);
  if(!r||!v)return alert('Viatura não encontrada.');
  const state=expressRowState(r);
  const current=(editing||state.state==='permuta')?state.current:null;
  editing=editing||!!current;
  if(editing&&!current)return alert('A escala mudou. Atualize a equipe e tente novamente.');
  selectedExpressPermutaRow=r;
  expressDriverEdit=current?{memberId:current.id,plantaoId:currentPlantao.id}:null;
  const pro=current&&(professionals.find(p=>p.id===current.profissional_id)||current.profissionais);
  $('#expressPermutaTitle').textContent=(editing?'Editar condutor — ':'Permuta — ')+(v.nome||r.codigo_viatura);
  $('#expressPermutaKicker').textContent=editing?'ESCALA DE CONDUTORES':'PERMUTA DE CONDUTOR';
  $('#expressPermutaPersonLabel').textContent=editing?'Condutor em serviço':'Quem está substituindo';
  $('#saveExpressPermutaBtn').textContent=editing?'SALVAR ALTERAÇÕES':'SALVAR PERMUTA';
  $('#removeExpressDriverBtn').classList.toggle('hidden',!current);
  $('#expressPermutaTitular').innerHTML='<b>Titular:</b> '+esc(fixedReferenceName(r));
  $('#expressPermutaSearch').value=pro?professionalLabel(pro,'driver'):(current?.nome_snapshot||'');
  $('#expressPermutaProId').value=current?.profissional_id||'';
  setExpressPermutaMode(current?(isRotationMember(current)?'REVEZAMENTO':'FIXO'):'');
  updateExpressPermutaModeLabels();
  $('#expressPermutaResults').innerHTML='';
  $('#expressPermutaResults').classList.remove('show');
  openModal('expressPermutaModal');
  setTimeout(()=>$('#expressPermutaSearch').focus(),40);
}
function expressPermutaAutocomplete(){
  const q=norm($('#expressPermutaSearch').value);
  const box=$('#expressPermutaResults');
  $('#expressPermutaProId').value='';
  updateExpressPermutaModeLabels();
  if(!q)return hideSuggestions(box);
  const titularId=selectedExpressPermutaRow?.profissional_id;
  const list=searchForField('driver',p=>(expressDriverEdit||p.id!==titularId)&&searchMatches(p,q),15,q);
  if(!list.length&&retryEmptySearch(box,()=>{if(document.activeElement===$('#expressPermutaSearch'))expressPermutaAutocomplete();}))return;
  box.innerHTML=list.length
    ? list.map(p=>'<button type="button" class="autocomplete-result" data-express-perm-pro="'+p.id+'"><b>'+esc(professionalLabel(p,'driver'))+'</b>'+regionalPersonTag(p)+'<small>'+esc(p.funcao_sistema||'')+' • '+esc(p.nome_completo)+'</small></button>').join('')
    : '<div class="autocomplete-empty">Nenhum profissional compatível encontrado.</div><button type="button" class="autocomplete-register" data-register-new="1">+ CADASTRAR NOVO PROFISSIONAL</button>';
  box.classList.add('show');
  if(list.length)markFirstSuggestion(box);
  box.querySelectorAll('[data-express-perm-pro]').forEach(b=>b.onclick=()=>{
    const p=professionals.find(x=>x.id===b.dataset.expressPermPro);
    $('#expressPermutaSearch').value=professionalLabel(p,'driver');
    $('#expressPermutaProId').value=p.id;
    box.classList.remove('show');
    updateExpressPermutaModeLabels();
  });
  const add=box.querySelector('[data-register-new]');
  if(add)add.onclick=()=>openQuickRegistration($('#expressPermutaSearch').value,'driver',$('#expressPermutaSearch'),$('#expressPermutaProId'));
}
async function saveExpressPermuta(...args){
  const result=await offline.userAction('Salvar condutor e permuta',()=>saveExpressPermutaLocal(...args));
  await reviewDriverPermutas();
  await settleNoDriver().catch(error=>alert(error.message||error));
  return result;
}
async function saveExpressPermutaLocal(){
  const saveButton=$('#saveExpressPermutaBtn');
  if(saveButton.disabled||!canEditOpenShift()||!selectedExpressPermutaRow)return;
  if(!currentPlantao)await ensurePlantaoForBook();
  const r=selectedExpressPermutaRow,v=vehicleByCode(r.codigo_viatura);
  const proId=$('#expressPermutaProId').value;
  const mode=$('#expressPermutaMode').value;
  const pro=professionals.find(p=>p.id===proId);
  if(!pro)return alert('Selecione o condutor substituto.');
  if(!mode)return alert('Escolha no topo da janela: FIXO NA VIATURA ou REVEZAMENTO.');

  if(!v)return alert('Viatura não encontrada.');
  saveButton.disabled=true;
  try{
    const old=expressRowState(r).current;
    if(old&&!expressMemberOwnsSeat(r,v,old))
      throw new Error('Proteção da escala: a equipe encontrada pertence a outra viatura. Nenhum profissional foi desescalado.');
    const scale=activeScaleReference();
    if(scale.ala!==r.ala||scale.turno!==r.turno||
      (expressDriverEdit&&(expressDriverEdit.memberId!==old?.id||expressDriverEdit.plantaoId!==currentPlantao.id))){
      throw new Error('A escala mudou. Reabra o cartão para editar.');
    }
    const samePerson=!!expressDriverEdit&&old.profissional_id===proId;
    const type=vehicleType(v).includes('USA')?'USA':'USB';
    const isRotation=mode==='REVEZAMENTO';
    const changeType=proId===r.profissional_id?(isRotation?'REVEZAMENTO':'FIXO'):
      samePerson&&norm(old.tipo_alteracao_escala)!=='PERMUTA'?'TROCA_VIATURA':'PERMUTA';
    const assignment={
      tipo_escala:isRotation?'REVEZAMENTO':'FIXO EM VIATURA',
      viatura_id:isRotation?null:v.id,
      viatura_snapshot:isRotation?null:v.nome,
      grupo_revezamento:isRotation?type+'_CONDUTOR':null,
      revezamento_tipo_viatura:isRotation?type:null,
      ...driverScaleMetadata({...r,...scale},changeType)
    };
    if(samePerson){
      const changed=Object.entries(assignment).some(([field,value])=>(old[field]??null)!==value);
      if(changed){
        if(memberIsBusy(old)||activeOccurrence(v))throw new Error('Aguarde o fim da ocorrência para alterar a escala.');
        const {error}=await supabase.from('equipe_plantao').update(assignment).eq('id',old.id);
        if(error)throw error;
      }
    }else{
      const elsewhere=activeTeamRows().find(m=>m.profissional_id===proId&&m.id!==old?.id);
      if(elsewhere){
        const oldV=vehicleById(elsewhere.viatura_id);
        if(!await uiConfirm(pro.nome_completo+' já está em '+(oldV?.nome||elsewhere.viatura_snapshot||'outra escala')+
          '.\n\nDeseja transferir para esta escala?'))return;
      }
      if(activeOccurrence(v)||(old&&memberIsBusy(old))||(elsewhere&&memberIsBusy(elsewhere))){
        throw new Error('Aguarde o fim da ocorrência para trocar o condutor.');
      }
      const now=new Date().toISOString();
      if(old)await deactivateTeamRow(old,now);
      if(elsewhere)await deactivateTeamRow(elsewhere,now);
      const seatPrev=expressRowState(r).previsto;
      await closePrevistoRows(m=>m.profissional_id===proId||m.id===seatPrev?.id,now);
      const {error}=await supabase.from('equipe_plantao').insert({
        ...assignment,
        plantao_id:currentPlantao.id,profissional_id:pro.id,nome_snapshot:pro.nome_completo,
        funcao:'Condutor',status:'ATIVO',entrou_em:now,origem_escala:'PERMUTA_ESCALA_EXPRESSA'
      });
      if(error)throw error;
    }

    closeModal('expressPermutaModal');
    selectedExpressPermutaRow=null;
    expressDriverEdit=null;
    markOperationalDirty();
    await loadAll(selectedDate());await loadExpressScale();
  }catch(e){alert(e.message||e)}
  finally{saveButton.disabled=false}
}
async function removeExpressDriver(...args){
  return offline.userAction('Desescalar condutor',()=>removeExpressDriverLocal(...args));
}
async function removeExpressDriverLocal(){
  const button=$('#removeExpressDriverBtn'),saveButton=$('#saveExpressPermutaBtn');
  if(button.disabled||saveButton.disabled||!canEditOpenShift()||!selectedExpressPermutaRow||!expressDriverEdit)return;
  const row=selectedExpressPermutaRow;
  const vehicle=vehicleByCode(row.codigo_viatura);
  const current=expressRowState(row).current;
  if(currentPlantao?.id!==expressDriverEdit.plantaoId||current?.id!==expressDriverEdit.memberId||
    !expressMemberOwnsSeat(row,vehicle,current)){
    return alert('A escala mudou. Reabra o cartão antes de desescalar.');
  }
  if(memberIsBusy(current))return alert('O condutor está empenhado. Aguarde o fim da ocorrência.');
  const name=professionalNameById(current.profissional_id)||current.nome_snapshot||'este condutor';
  if(!await uiConfirm('Desescalar '+name+' desta posição? A posição ficará NÃO ESCALADO.'))return;
  button.disabled=true;saveButton.disabled=true;
  try{
    const {data,error}=await supabase.from('equipe_plantao').update({
      status:'INATIVO',saiu_em:new Date().toISOString(),tipo_alteracao_escala:'DESESCALADO'
    }).eq('id',current.id).eq('plantao_id',currentPlantao.id).eq('status','ATIVO').select('id').maybeSingle();
    if(error)throw error;
    if(!data)throw new Error('A escala já foi alterada. Atualize e confira a posição.');
    closeModal('expressPermutaModal');
    selectedExpressPermutaRow=null;expressDriverEdit=null;
    markOperationalDirty();
    await loadAll(selectedDate());await loadExpressScale();
    await refreshBookProjection();
  }catch(error){alert('Não foi possível desescalar: '+error.message)}
  finally{button.disabled=false;saveButton.disabled=false}
}


async function expressToggleRotation(...args){
  return offline.userAction('Alterar revezamento do condutor',()=>expressToggleRotationLocal(...args));
}
async function expressToggleRotationLocal(rowId){
  if(!canEditOpenShift())return;
  if(!currentPlantao)await ensurePlantaoForBook();
  const reference=scaleRows.find(row=>row.id===rowId),vehicle=vehicleByCode(reference?.codigo_viatura);
  if(!reference?.profissional_id||!vehicle)return alert('Titular ou viatura não vinculado ao banco.');
  try{
    const current=expressRowState(reference).current;
    if(current&&!expressMemberOwnsSeat(reference,vehicle,current))throw new Error('A escala pertence a outra posição. Confira antes de alterar.');
    if(current&&isRotationMember(current)){
      if(memberIsBusy(current))throw new Error('O condutor está em atendimento. Aguarde o retorno.');
      if(!await uiConfirm('Desescalar '+priorityPersonName(current)+' do revezamento?'))return;
      await deactivateTeamRow(current,new Date().toISOString());
    }else{
      const professional=current?.profissionais||professionals.find(p=>p.id===reference.profissional_id);
      if(!professional)throw new Error('Profissional não encontrado.');
      if(!current&&activeTeamRows().some(m=>m.profissional_id===professional.id))throw new Error('Este titular já está em outra posição. Use Reorganizar equipe ou edite a origem.');
      const type=vehicleType(vehicle).includes('USA')?'USA':'USB';
      const metadata=current?preservePermutaMetadata(current,null):driverScaleMetadata({...reference,...activeScaleReference()},'REVEZAMENTO');
      await putProfessionalInRotation(professional,type+'_CONDUTOR','Condutor',metadata);
    }
    markOperationalDirty();await loadAll(selectedDate());await loadExpressScale();await refreshBookProjection();
  }catch(error){alert(error.message||error);}
}
async function expressAbsent(...args){
  return offline.userAction('Registrar ausência',()=>expressAbsentLocal(...args));
}
async function expressAbsentLocal(rowId){
  if(!canEditOpenShift())return;
  if(!currentPlantao)await ensurePlantaoForBook();
  const r=scaleRows.find(x=>x.id===rowId),v=vehicleByCode(r?.codigo_viatura);
  if(!r?.profissional_id||!v)return;
  try{
    const now=new Date().toISOString();
    const st=expressRowState(r);
    if(st.current&&!expressMemberOwnsSeat(r,v,st.current))
      throw new Error('A equipe encontrada pertence a outra posição. Nenhuma alteração realizada.');
    if(st.state==='absent')return; // v64: já está AUSENTE (antes cada clique criava outra linha)
    if(st.previsto&&!await uiConfirm('Marcar '+(r.nome_referencia||'o condutor')+' como AUSENTE (não veio)?'))return;
    if(st.previsto)await closePrevistoRows(m=>m.id===st.previsto.id,now);
    if(st.current&&st.current.profissional_id===r.profissional_id&&
      !await uiConfirm('Marcar '+(r.nome_referencia||'o condutor')+' como AUSENTE e tirar da '+(v.nome||v.codigo)+'?'))return;
    if(st.current&&st.current.profissional_id!==r.profissional_id&&
      !await uiConfirm('O titular '+(r.nome_referencia||'')+
        ' tem uma permuta ativa com '+displayName(st.current.profissionais)+
        '. Marcar AUSENTE também retirará este substituto da posição '+
        (v.nome||v.codigo)+'. Deseja continuar?'))return;
    if(st.current)await deactivateTeamRow(st.current,now);

    const pro=professionals.find(p=>p.id===r.profissional_id);
    const {error}=await supabase.from('equipe_plantao').insert({
      plantao_id:currentPlantao.id,
      profissional_id:r.profissional_id,
      nome_snapshot:pro?.nome_completo||r.nome_referencia,
      funcao:'Condutor',
      tipo_escala:'AUSENTE',
      viatura_id:null,
      viatura_snapshot:null,
      status:'INATIVO',
      entrou_em:now,
      saiu_em:now,
      origem_escala:'ESCALA_EXPRESSA',
      titular_profissional_id:r.profissional_id,
      nome_titular_escala:r.nome_referencia,
      tipo_alteracao_escala:'AUSENTE',
      ala_escala:activeScaleReference().ala,
      turno_escala:activeScaleReference().turno
    });
    if(error)throw error;
    markOperationalDirty();
    await loadAll(selectedDate());await loadExpressScale();
  }catch(e){alert(e.message||e)}
}
function setAllDriversRotation(){
  openBulkRotationModal('CONDUTORES');
}

async function restoreFixedDrivers(...args){
  return offline.userAction('Restaurar condutores fixos',()=>restoreFixedDriversLocal(...args));
}
async function restoreFixedDriversLocal(){
  if(!canEditOpenShift()||!scaleRows.length)return;
  if(!currentPlantao)await ensurePlantaoForBook();
  if(!await uiConfirm('Restaurar todos os condutores fixos desta Ala/turno? As exceções atuais de condutor serão substituídas.'))return;
  for(const r of scaleRows){
    const v=vehicleByCode(r.codigo_viatura);
    if(v&&r.profissional_id)await assignProfessionalToVehicle(r.profissional_id,v.id,'Condutor','ESCALA_EXPRESSA');
  }
  markOperationalDirty();
  await loadAll(selectedDate());await loadExpressScale();
}
function expressSearch(role,q){
  const input=role==='tech'?$('#expressTechSearch'):$('#expressNurseSearch');
  const box=role==='tech'?$('#expressTechResults'):$('#expressNurseResults');
  const n=norm(q);
  if(!n)return hideSuggestions(box);
  const allowed=p=>role==='tech'?allowedForField(p,'tech'):canTakeField(p,'nurse');
  const selected=role==='tech'?expressTechSelected:expressNurseSelected;
  const list=rankPeople(professionals.filter(p=>allowed(p)&&searchMatches(p,n)&&!selected.has(p.id)),n,p=>techInNurseSlot(p,role)?-1000:0).slice(0,15);
  if(!list.length&&retryEmptySearch(box,()=>{if(norm(input?.value)===n&&!box.dataset.picker)expressSearch(role,input.value);}))return;
  box.innerHTML=list.length?list.map(p=>'<button type="button" class="autocomplete-result" data-exp-prof="'+esc(p.id)+'"><b>'+esc(displayName(p))+'</b>'+regionalPersonTag(p)+'<small>'+esc(p.nome_completo)+' • '+esc(p.funcao_sistema)+'</small></button>').join(''):'<div class="autocomplete-empty">Nenhum profissional encontrado.</div><button type="button" class="autocomplete-register" data-exp-register="1">+ CADASTRAR NOVO PROFISSIONAL</button>';
  box.classList.add('show');
  if(list.length)markFirstSuggestion(box);
  box.querySelectorAll('[data-exp-prof]').forEach(b=>b.onclick=()=>{
    const p=professionals.find(x=>x.id===b.dataset.expProf);
    if(p)selectExpressProfessional(p,role);
  });
  const register=box.querySelector('[data-exp-register]');
  if(register)register.onclick=()=>openExpressRegistration(role);
}
async function selectExpressProfessional(p,role){
  const selected=role==='tech'?expressTechSelected:expressNurseSelected;
  const other=role==='tech'?expressNurseSelected:expressTechSelected;
  if(other.has(p.id)){
    alert(displayName(p)+' já está selecionado para '+(role==='tech'?'USA':'USB')+'. Remova da outra lista antes de escolher esta função.');
    return;
  }
  if(!await confirmTechInNurseSlot(p,role))return;
  const input=role==='tech'?$('#expressTechSearch'):$('#expressNurseSearch');
  const box=role==='tech'?$('#expressTechResults'):$('#expressNurseResults');
  // v59: logo depois do nome, pergunta FIXO (primeira opção) ou REVEZAMENTO.
  showExpressModePicker(p,role);
}
let expressAutoSaving=false,expressAutoSaveAgain=false,expressLastSearchInput=null;
// v59: depois de escolher (teclado ou mouse) e de gravar, o cursor volta para a busca,
// a menos que o rádio já esteja digitando em outro campo ou com uma janela aberta.
/* ---------- v59v: botão SALVAR em cada parte da escala ----------
   Condutores e médicos já gravam a cada clique: o SALVAR espera terminar
   o que estiver gravando, recarrega e confirma. Enfermagem: o SALVAR grava
   os nomes escolhidos daquela parte (técnicos ou enfermeiros). */
let teamWritesInFlight=0,teamWritesIdle=[],sectionSaving=null;
const sectionSavedAt={};
{
  const original=offline.userAction.bind(offline);
  offline.userAction=async(label,cb)=>{
    teamWritesInFlight++;renderSectionSaveButtons();
    try{return await original(label,cb);}
    finally{
      teamWritesInFlight--;
      if(!teamWritesInFlight)teamWritesIdle.splice(0).forEach(r=>r());
      renderSectionSaveButtons();
    }
  };
}
const SECTION_SAVE_LABELS={drivers:'CONDUTORES',doctors:'EQUIPE MÉDICA',tech:'TÉCNICOS',nurse:'ENFERMEIROS'};
function sectionPendingCount(key){
  return key==='tech'?expressTechSelected.size:key==='nurse'?expressNurseSelected.size:0;
}
function sectionSaveButtonHtml(key){
  return '<div class="section-save-row"><button type="button" class="section-save-btn" data-section-save="'+key+'"></button><span class="section-save-note" data-section-save-note="'+key+'"></span></div>';
}
function renderSectionSaveButtons(){
  document.querySelectorAll('[data-section-save]').forEach(b=>{
    const key=b.dataset.sectionSave,name=SECTION_SAVE_LABELS[key]||'',pend=sectionPendingCount(key);
    const busy=sectionSaving===key||(teamWritesInFlight>0&&!pend);
    const at=sectionSavedAt[key];
    b.disabled=sectionSaving===key;
    b.classList.toggle('is-pending',pend>0);
    b.classList.toggle('is-busy',busy);
    b.classList.toggle('is-saved',!pend&&!busy&&!!at);
    b.textContent=busy?'⏳ SALVANDO…':pend?'💾 SALVAR '+name+' ('+pend+')':at?'✓ '+name+' SALVOS':'💾 SALVAR '+name;
    const note=document.querySelector('[data-section-save-note="'+key+'"]');
    if(note)note.textContent=busy?'Aguarde terminar antes de ir para o painel.':pend?pend+' nome(s) escolhido(s) ainda não salvo(s).':at?'Salvo às '+at.toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'})+'.':'';
  });
}
async function saveTeamSection(key){
  if(sectionSaving||!canEditOpenShift())return;
  sectionSaving=key;renderSectionSaveButtons();
  try{
    if(teamWritesInFlight)await new Promise(r=>teamWritesIdle.push(r));
    if((key==='tech'||key==='nurse')&&sectionPendingCount(key)){
      await confirmExpress({role:key});
      if(sectionPendingCount(key))return; // erro ou validação: os nomes continuam para corrigir
    }else{
      await loadAll(selectedDate());await loadExpressScale();
      await refreshBookProjection().catch(()=>{});
    }
    sectionSavedAt[key]=new Date();
  }catch(e){alert('Não foi possível salvar: '+(e.message||e));}
  finally{sectionSaving=null;renderSectionSaveButtons();setTimeout(restoreExpressSearchFocus,0);}
}
document.addEventListener('click',e=>{
  const b=e.target.closest('[data-section-save]');
  if(!b)return;
  e.preventDefault();e.stopPropagation();
  saveTeamSection(b.dataset.sectionSave);
},true);
function restoreExpressSearchFocus(){
  const input=expressLastSearchInput;
  if(!input||!document.body.contains(input)||!$('#team')?.classList.contains('active'))return;
  if(document.querySelector('.modal.show'))return;
  const a=document.activeElement;
  if(a===input)return;
  if(a&&a!==document.body&&a.matches('input,select,textarea,[contenteditable="true"]'))return;
  input.focus({preventScroll:true});
}
// v59: grava sozinho quando todos os nomes da prévia estão completos (fixo com viatura ou revezamento).
async function maybeAutoSaveExpress(){
  // v59v: salvamento automático desligado a pedido (demorava e o painel abria antes de gravar).
  // Agora cada parte da escala tem o seu botão SALVAR.
  return;
  const prepared=preparedExpressSelections();
  if(!prepared.length||!canEditOpenShift())return;
  if(prepared.some(item=>item.mode==='FIXO'&&!item.vehicleId))return;
  if(expressAutoSaving){expressAutoSaveAgain=true;return;}
  expressAutoSaving=true;
  try{await confirmExpress({auto:true});}
  finally{
    expressAutoSaving=false;
    if(expressAutoSaveAgain){expressAutoSaveAgain=false;maybeAutoSaveExpress();}
    setTimeout(restoreExpressSearchFocus,0);
    setTimeout(restoreExpressSearchFocus,400);
  }
}
function addExpressSelection(p,role,mode,vehicleId){
  const selected=role==='tech'?expressTechSelected:expressNurseSelected;
  const input=role==='tech'?$('#expressTechSearch'):$('#expressNurseSearch');
  const box=role==='tech'?$('#expressTechResults'):$('#expressNurseResults');
  selected.set(p.id,{professional:p,mode,vehicleId:vehicleId||''});
  delete box.dataset.picker;
  input.value='';
  box.innerHTML='';
  box.classList.remove('show');
  markOperationalDirty();
  renderExpressSelected();
  expressLastSearchInput=input;
  setTimeout(restoreExpressSearchFocus,0);
  maybeAutoSaveExpress();
}
function showExpressModePicker(p,role){
  const input=role==='tech'?$('#expressTechSearch'):$('#expressNurseSearch');
  const box=role==='tech'?$('#expressTechResults'):$('#expressNurseResults');
  const type=role==='tech'?'USB':'USA';
  box.dataset.picker='mode';
  input.value=displayName(p);
  box.innerHTML='<div class="express-picker-title">'+esc(displayName(p))+'</div>'+
    '<button type="button" class="autocomplete-result express-picker-opt is-kbd" data-pick-mode="FIXO"><b>FIXO EM VIATURA</b></button>'+
    '<button type="button" class="autocomplete-result express-picker-opt" data-pick-mode="REVEZAMENTO"><b>REVEZAMENTO</b><small>fila '+type+'</small></button>';
  box.classList.add('show');
  box.querySelector('[data-pick-mode="FIXO"]').onclick=()=>showExpressVehiclePicker(p,role);
  box.querySelector('[data-pick-mode="REVEZAMENTO"]').onclick=()=>addExpressSelection(p,role,'REVEZAMENTO','');
  setTimeout(()=>input.focus(),0);
}
function showExpressVehiclePicker(p,role){
  const input=role==='tech'?$('#expressTechSearch'):$('#expressNurseSearch');
  const box=role==='tech'?$('#expressTechResults'):$('#expressNurseResults');
  const chosen=new Set([...expressTechSelected.values(),...expressNurseSelected.values()].filter(x=>x.mode==='FIXO'&&x.vehicleId).map(x=>x.vehicleId));
  box.dataset.picker='vehicle';
  const occupant=v=>{
    const m=activeTeamRows().find(x=>x.viatura_id===v.id&&['tech','nurse'].includes(teamRoleKey(x)));
    if(m)return 'já tem '+(displayName(m.profissionais)||m.nome_snapshot||'alguém');
    return chosen.has(v.id)?'já selecionada nesta lista':'livre';
  };
  // v59: só aparecem as viaturas livres (sem ninguém escalado nem já escolhida nesta lista).
  const list=expressFixedVehicles(role).filter(v=>occupant(v)==='livre');
  const firstFree=0;
  box.innerHTML='<div class="express-picker-title">'+esc(displayName(p))+' • FIXO EM QUAL VIATURA?</div>'+
    (list.length?list.map((v,i)=>'<button type="button" class="autocomplete-result express-picker-opt'+(i===firstFree?' is-kbd':'')+'" data-pick-vehicle="'+esc(v.id)+'"><b>'+esc(v.nome||v.codigo)+'</b><small>livre</small></button>').join('')
      :'<div class="express-picker-empty">Todas as viaturas já têm alguém. Escolha REVEZAMENTO.</div>')+
    '<button type="button" class="autocomplete-result express-picker-opt'+(list.length?'':' is-kbd')+'" data-pick-back="1"><b>← voltar</b></button>';
  box.classList.add('show');
  box.querySelectorAll('[data-pick-vehicle]').forEach(b=>b.onclick=()=>addExpressSelection(p,role,'FIXO',b.dataset.pickVehicle));
  box.querySelector('[data-pick-back]').onclick=()=>showExpressModePicker(p,role);
  setTimeout(()=>input.focus(),0);
}
function openExpressRegistration(role){
  if(!isOperator())return alert('Somente operadores podem cadastrar profissionais.');
  const input=role==='tech'?$('#expressTechSearch'):$('#expressNurseSearch');
  const box=role==='tech'?$('#expressTechResults'):$('#expressNurseResults');
  openQuickRegistration(input.value,role,null,null);
  pendingQuickRegistration.expressRole=role;
  box.classList.remove('show');
}
function expressFixedVehicles(role){
  const type=role==='tech'?'USB':'USA';
  return vehicles.filter(v=>isAnapolisVehicle(v)&&vehicleType(v).includes(type))
    .sort((a,b)=>String(a.nome||a.codigo).localeCompare(String(b.nome||b.codigo),'pt-BR',{numeric:true}));
}
function renderExpressSelected(){
  const render=(map,element,role)=>{
    if(!element)return;
    const vehiclesForRole=expressFixedVehicles(role);
    element.innerHTML=[...map.entries()].map(([id,item])=>{
      const p=item.professional;
      const fixed=item.mode==='FIXO';
      const choices=vehiclesForRole.map(v=>
        '<option value="'+esc(v.id)+'"'+(item.vehicleId===v.id?' selected':'')+'>'+esc(v.nome||v.codigo)+'</option>'
      ).join('');
      return '<div class="express-person-card">'+
        '<div class="express-person-card-head"><strong>'+esc(displayName(p))+'</strong>'+
        '<button type="button" class="express-person-remove" data-exp-remove="'+esc(id)+'" aria-label="Remover '+esc(displayName(p))+'">×</button></div>'+
        '<select class="exp-place" data-exp-place="'+esc(id)+'" aria-label="Escala de '+esc(displayName(p))+'">'+
          (fixed&&!item.vehicleId?'<option value="" selected>ESCOLHA A VIATURA</option>':'')+
          '<option value="REV"'+(!fixed?' selected':'')+'>REVEZAMENTO</option>'+choices+
        '</select>'+
      '</div>';
    }).join('');
    element.querySelectorAll('[data-exp-remove]').forEach(btn=>btn.onclick=()=>{
      map.delete(btn.dataset.expRemove);
      markOperationalDirty();
      renderExpressSelected();
    });
    element.querySelectorAll('[data-exp-place]').forEach(select=>select.onchange=()=>{
      const item=map.get(select.dataset.expPlace);
      if(!item||!select.value)return;
      item.mode=select.value==='REV'?'REVEZAMENTO':'FIXO';
      item.vehicleId=select.value==='REV'?'':select.value;
      markOperationalDirty();
      renderExpressSelected();
      maybeAutoSaveExpress();
    });
    element.querySelectorAll('[data-exp-mode]').forEach(select=>select.onchange=()=>{
      const item=map.get(select.dataset.expMode);
      if(!item)return;
      item.mode=select.value==='FIXO'?'FIXO':'REVEZAMENTO';
      if(item.mode!=='FIXO')item.vehicleId='';
      markOperationalDirty();
      renderExpressSelected();
      maybeAutoSaveExpress();
    });
    element.querySelectorAll('[data-exp-vehicle]').forEach(select=>select.onchange=()=>{
      const item=map.get(select.dataset.expVehicle);
      if(!item)return;
      item.vehicleId=select.value;
      markOperationalDirty();
      renderExpressSelected();
      maybeAutoSaveExpress();
    });
  };
  render(expressTechSelected,$('#expressTechSelected'),'tech');
  render(expressNurseSelected,$('#expressNurseSelected'),'nurse');
  $('#confirmExpressBtn')?.classList.toggle('hidden',!(expressTechSelected.size||expressNurseSelected.size));
  $('#expressTechCount').textContent=expressTechSelected.size||'';
  $('#expressNurseCount').textContent=expressNurseSelected.size||'';
  updateNursingServingCounts();
  renderSectionSaveButtons();
}
// v59: mostra quantos já estão escalados em Anápolis, para não escalar a mais.
// v59: abaixo da busca, a equipe de enfermagem já gravada, para ver e ajustar.
function renderExpressSavedList(rows,role){
  const anchor=role==='tech'?$('#expressTechSelected'):$('#expressNurseSelected');
  if(!anchor)return;
  let box=anchor.parentNode.querySelector('.express-saved-list[data-role="'+role+'"]');
  if(!box){box=document.createElement('div');box.className='express-saved-list';box.dataset.role=role;anchor.after(box);}
  const pending=role==='tech'?expressTechSelected:expressNurseSelected;
  const list=rows.filter(m=>!pending.has(m.profissional_id)).sort((a,b)=>{
    const va=a.viatura_id?vehicleById(a.viatura_id):null,vb=b.viatura_id?vehicleById(b.viatura_id):null;
    return (va?0:1)-(vb?0:1)||String(va?.nome||'').localeCompare(String(vb?.nome||''),'pt-BR',{numeric:true})||String(displayName(a.profissionais)||a.nome_snapshot).localeCompare(String(displayName(b.profissionais)||b.nome_snapshot),'pt-BR');
  });
  if(!list.length){box.innerHTML='';return;}
  const busy=busyVehicleByPerson();
  const editable=canEditQuiet();
  const vehiclesForRole=expressFixedVehicles(role);
  box.innerHTML='<div class="express-saved-title">Escalados ('+list.length+')</div><div class="selected-chips express-saved-grid">'+list.map(m=>{
    const name=displayName(m.profissionais)||m.nome_snapshot||'—';
    const fixed=!isRotationMember(m)&&!!m.viatura_id;
    const lock=!editable||busy.has(m.profissional_id);
    const choices=vehiclesForRole.map(v=>'<option value="'+esc(v.id)+'"'+(m.viatura_id===v.id?' selected':'')+'>'+esc(v.nome||v.codigo)+'</option>').join('');
    return '<div class="express-person-card is-saved is-scaled">'+
      '<div class="express-person-card-head"><strong>'+esc(name)+'</strong>'+
      (editable?'<button type="button" class="express-person-remove" data-unassign-member="'+esc(m.id)+'" data-unassign-vehicle="'+esc(m.viatura_id||'')+'" title="Desescalar '+esc(name)+'"'+(lock?' disabled':'')+'>×</button>':'')+'</div>'+
      (busy.has(m.profissional_id)?'<span class="express-saved-badge busy">EM OCORRÊNCIA</span>':'')+
      '<select class="exp-place" data-saved-place="'+esc(m.id)+'" aria-label="Escala de '+esc(name)+'"'+(lock?' disabled':'')+'>'+
        '<option value="REV"'+(!fixed?' selected':'')+'>REVEZAMENTO</option>'+choices+'</select>'+
    '</div>';
  }).join('')+'</div>';
  bindUnassignButtons(box);
  const proOf=id=>{const m=list.find(x=>x.id===id);return m&&(professionals.find(p=>p.id===m.profissional_id)||null);};
  box.querySelectorAll('[data-saved-mode]').forEach(sel=>sel.onchange=()=>{
    const p=proOf(sel.dataset.savedMode);
    if(!p)return alert('Profissional não encontrado no cadastro. Atualize a página.');
    if(sel.value==='REVEZAMENTO')addExpressSelection(p,role,'REVEZAMENTO','');
    else showExpressVehiclePicker(p,role);
  });
  box.querySelectorAll('[data-saved-place]').forEach(sel=>sel.onchange=()=>{
    const p=proOf(sel.dataset.savedPlace);
    if(!p)return alert('Profissional não encontrado no cadastro. Atualize a página.');
    if(sel.value==='REV')addExpressSelection(p,role,'REVEZAMENTO','');
    else addExpressSelection(p,role,'FIXO',sel.value);
  });
  box.querySelectorAll('[data-saved-vehicle]').forEach(sel=>sel.onchange=()=>{
    const p=proOf(sel.dataset.savedVehicle);
    if(!p)return alert('Profissional não encontrado no cadastro. Atualize a página.');
    addExpressSelection(p,role,'FIXO',sel.value);
  });
}
function updateNursingServingCounts(){
  const rows=activeTeamRows().filter(m=>{
    const v=m.viatura_id?vehicleById(m.viatura_id):null;
    return v?isAnapolisVehicle(v):isRotationMember(m);
  });
  const kindOf=m=>{
    const v=m.viatura_id?vehicleById(m.viatura_id):null;
    if(v)return vehicleType(v).includes('USA')?'USA':'USB';
    return norm(m.grupo_revezamento).startsWith('USA')||norm(m.revezamento_tipo_viatura)==='USA'?'USA':'USB';
  };
  const usb=rows.filter(m=>['tech','nurse'].includes(teamRoleKey(m))&&kindOf(m)==='USB');
  const usa=rows.filter(m=>teamRoleKey(m)==='nurse'&&kindOf(m)==='USA');
  const show=(id,list,label)=>{
    const head=$('#'+id)?.closest('.nursing-card-head');
    if(!head)return;
    let box=head.querySelector('.nursing-serving');
    if(!box){box=document.createElement('span');box.className='nursing-serving';head.appendChild(box);}
    box.classList.toggle('has-serving',list.length>0);
    box.innerHTML='<strong>'+list.length+'</strong> '+label;
    box.title=list.map(m=>displayName(m.profissionais)||m.nome_snapshot).join(', ');
  };
  show('expressTechCount',usb,'já escalado(s) nas USB');
  renderExpressSavedList(usb,'tech');
  renderExpressSavedList(usa,'nurse');
  const allRot=$('#expressTechAllRotationBtn');
  if(allRot)allRot.hidden=true;
  [['expressTechSelected','USB_TECNICO'],['expressNurseSelected','USA_ENFERMEIRO']].forEach(([id,key])=>{
    const anchor=$('#'+id);
    if(!anchor)return;
    let bar=anchor.parentNode.querySelector('.express-group-actions[data-key="'+key+'"]');
    if(!bar){bar=document.createElement('div');bar.className='express-group-actions';bar.dataset.key=key;anchor.before(bar);}
    bar.innerHTML=groupRotationButtonsHtml(key);
  });
  show('expressNurseCount',usa,'já escalado(s) nas USA');
}
function preparedExpressSelections(){
  return [
    ...[...expressTechSelected.values()].map(item=>({...item,role:'tech',funcao:'Técnico de Enfermagem',group:'USB_TECNICO'})),
    ...[...expressNurseSelected.values()].map(item=>({...item,role:'nurse',funcao:'Enfermeiro',group:'USA_ENFERMEIRO'}))
  ];
}
async function validateExpressSelections(entries){
  const fixedPositions=new Set(),people=new Set();
  const warnings=[];
  for(const item of entries){
    const p=item.professional;
    if(!p?.id||!professionals.some(x=>x.id===p.id))throw new Error('Um dos profissionais selecionados não está disponível no cadastro. Atualize e confira.');
    if(people.has(p.id))throw new Error(displayName(p)+' está duplicado na seleção. Remova uma das entradas.');
    people.add(p.id);
    if(!canTakeField(p,item.role))throw new Error(displayName(p)+' não possui função compatível com '+(item.role==='tech'?'USB':'USA')+'.');
    if(!['FIXO','REVEZAMENTO'].includes(item.mode))throw new Error('Escolha FIXO ou REVEZAMENTO para '+displayName(p)+'.');
    if(item.mode==='FIXO'){
      const v=vehicleById(item.vehicleId);
      if(!v||!expressFixedVehicles(item.role).some(x=>x.id===v.id)){
        throw new Error('Selecione uma viatura '+(item.role==='tech'?'USB':'USA')+' de Anápolis para '+displayName(p)+'.');
      }
      const key=item.role+'|'+v.id;
      if(fixedPositions.has(key))throw new Error('A viatura '+v.nome+' recebeu dois profissionais FIXOS na mesma função. Escolha apenas um.');
      fixedPositions.add(key);
      const occupant=currentByRole(v.id,item.role);
      if(occupant&&occupant.profissional_id!==p.id){
        warnings.push((v.nome||v.codigo)+': '+displayName(occupant.profissionais)+' será substituído por '+displayName(p)+'.');
      }
    }
    const existing=activeTeamRows().find(m=>m.profissional_id===p.id);
    if(existing){
      const destination=item.mode==='FIXO'?item.vehicleId:null;
      const samePlacement=item.mode==='FIXO'
        ? existing.viatura_id===destination&&!isRotationMember(existing)&&teamRoleKey(existing)===item.role
        : isRotationMember(existing)&&norm(existing.grupo_revezamento)===norm(item.group);
      if(!samePlacement)warnings.push(displayName(p)+' já consta em outra posição da escala e será transferido.');
    }
  }
  if(warnings.length&&!await uiConfirm('ATENÇÃO — ALTERAÇÕES NA EQUIPE\n\n'+[...new Set(warnings)].join('\n')+'\n\nDeseja continuar com essas alterações?'))return false;
  return true;
}
async function putProfessionalInRotation(pro,group,funcao,driverMetadata=null){
  const now=new Date().toISOString();
  await closePrevistoRows(m=>m.profissional_id===pro.id,now);
  const existing=activeTeamRows().find(m=>m.profissional_id===pro.id);
  if(existing){
      const {error}=await supabase.from('equipe_plantao').update({funcao,tipo_escala:'REVEZAMENTO',grupo_revezamento:group,viatura_id:null,viatura_snapshot:null,revezamento_tipo_viatura:group.startsWith('USA')?'USA':'USB',origem_escala:'ESCALA_EXPRESSA',...rotationOriginPatch(existing),...preservePermutaMetadata(existing,driverMetadata)}).eq('id',existing.id).eq('status','ATIVO');
      if(error)throw error;
      markOperationalDirty();
      return;
  }
  const {error}=await supabase.from('equipe_plantao').insert({
    plantao_id:currentPlantao.id,profissional_id:pro.id,nome_snapshot:pro.nome_completo,funcao,tipo_escala:'REVEZAMENTO',status:'ATIVO',entrou_em:now,
    grupo_revezamento:group,revezamento_tipo_viatura:group.startsWith('USA')?'USA':'USB',origem_escala:'ESCALA_EXPRESSA',...driverMetadata
  });
  if(error)throw error;
  markOperationalDirty();
}
async function confirmExpress(...args){
  const result=await offline.userAction('Confirmar escala operacional',()=>confirmExpressLocal(...args));
  await reviewDriverPermutas();
  return result;
}
async function confirmExpressLocal(opts={}){
  const auto=opts?.auto===true;
  if(!canEditOpenShift())return;
  const prepared=preparedExpressSelections().filter(item=>!opts?.role||item.role===opts.role);
  if(!prepared.length){
    // v60m: condutores/médicos já gravam a cada clique. Sem enfermagem na prévia,
    // confirmar é só registrar a confirmação — antes saía sem fazer nada e o
    // "Escala operacional alterada, sem confirmação" travava o encerramento.
    if(opts?.role||!currentPlantao)return;
    if(!auto||!currentPlantao.escala_operacional_confirmada_em){
      const now=new Date().toISOString(),by=profile?.nome||session?.user?.email||'OPERADOR';
      const {error}=await supabase.from('plantoes').update({escala_operacional_confirmada_em:now,escala_operacional_confirmada_por:by}).eq('id',currentPlantao.id);
      if(error){alert('Erro ao confirmar escala: '+error.message);return;}
      currentPlantao={...currentPlantao,escala_operacional_confirmada_em:now,escala_operacional_confirmada_por:by};
    }
    clearOperationalDirty();
    renderScaleConfirmationStates();
    return;
  }
  try{
    if(!await validateExpressSelections(prepared))return;
  }catch(e){alert('Verifique a seleção de profissionais: '+(e.message||e));return}
  if(!currentPlantao){
    try{await ensurePlantaoForBook()}catch(e){alert(e.message||e);return}
  }
  const confirmButtons=[$('#confirmExpressBtn'),$('#confirmExpressTopBtn')].filter(Boolean);
  confirmButtons.forEach(b=>{b.disabled=true;b.textContent='CONFIRMANDO...'});
  let assignmentsApplied=0;
  try{
    for(const item of prepared){
      if(item.mode==='FIXO'){
        const applied=await assignProfessionalToVehicle(item.professional.id,item.vehicleId,item.funcao,'ESCALA_EXPRESSA',true);
        if(applied===false)throw new Error('Transferência cancelada para '+displayName(item.professional));
      }else{
        await putProfessionalInRotation(item.professional,item.group,item.funcao);
      }
      assignmentsApplied++;
    }

    const now=new Date().toISOString();
    // v59: no salvamento automático não marca a escala como confirmada.
    const {error}=auto?{error:null}:await supabase.from('plantoes').update({
      escala_operacional_confirmada_em:now,
      escala_operacional_confirmada_por:profile?.nome||session?.user?.email||'OPERADOR'
    }).eq('id',currentPlantao.id);
    if(error)throw error;

    if(!auto)currentPlantao={...currentPlantao,
      escala_operacional_confirmada_em:now,
      escala_operacional_confirmada_por:profile?.nome||session?.user?.email||'OPERADOR'
    };
    await loadAll(selectedDate());
    await loadExpressScale();
    await refreshBookProjection();
    // Só tira da prévia quem foi gravado agora (quem entrou durante o salvamento fica).
    prepared.forEach(item=>(item.role==='tech'?expressTechSelected:expressNurseSelected).delete(item.professional.id));
    renderExpressSelected();
    if(!expressTechSelected.size&&!expressNurseSelected.size)clearOperationalDirty();
    renderScaleConfirmationStates();
    $('#expressStatus').className='express-status ok';
    sectionSavedAt[opts?.role||'tech']=new Date();if(!opts?.role)sectionSavedAt.nurse=sectionSavedAt.tech;
    $('#expressStatus').innerHTML=opts?.role?'<b>✓ Salvo:</b> '+esc(prepared.map(item=>displayName(item.professional)+' ('+(item.mode==='FIXO'?(vehicleById(item.vehicleId)?.nome||'fixo'):'revezamento')+')').join(', ')):auto?'<b>Salvo automaticamente:</b> '+esc(prepared.map(item=>displayName(item.professional)+' ('+(item.mode==='FIXO'?(vehicleById(item.vehicleId)?.nome||'fixo'):'revezamento')+')').join(', '))+'.'
      :'<b>Escala operacional confirmada.</b> Profissionais fixos e em revezamento registrados; LIVRO sincronizado.';
  }catch(e){
    if(assignmentsApplied){
      try{await loadAll(selectedDate());await loadExpressScale()}catch(refreshError){console.error('Falha ao recarregar equipe após erro',refreshError)}
    }
    alert('Erro ao confirmar escala: '+(e.message||e)+(assignmentsApplied?'\n\nAlgumas alterações podem ter sido gravadas. Verifique a equipe antes de tentar novamente.':''));
  }
  finally{confirmButtons.forEach(b=>{b.disabled=false;b.textContent='ESCALAR ENFERMAGEM SELECIONADA'})}
}

/* ---------- Reorganização durante o plantão: preserva as pessoas e a ocorrência ---------- */
let crewReorganizationSnapshot=new Map();
function busyVehicleByPerson(rows=occurrenceTeam,events=[...occurrences,...externalActiveOccurrences]){
  const active=new Map(events.filter(o=>['EM OCORRENCIA','RETORNANDO'].includes(norm(o.status))).map(o=>[o.id,o.viatura_id]));
  return new Map(rows.filter(m=>active.has(m.ocorrencia_id)).map(m=>[m.profissional_id,active.get(m.ocorrencia_id)||'*']));
}
function crewPlacementSignature(m){
  return JSON.stringify([m.profissional_id,m.viatura_id,m.funcao,m.tipo_escala,m.status,m.grupo_revezamento,m.observacao]);
}
async function openCrewReorganization(){
  await Promise.all([...activeLoads]);
  if(!canEditOpenShift())return;
  if(expressTechSelected.size||expressNurseSelected.size)return uiAlert('Confirme ou limpe os nomes que ainda estão na prévia antes de reorganizar.');
  $('#crewReorganizationType').value='USB';$('#crewReorganizationMode').value='ROTATE';
  $('#crewReorganizationReason').value='';$('#crewReorganizationRotate').checked=true;
  renderCrewReorganization();openModal('crewReorganizationModal');
}
function previousVehicleOf(m){
  // Última anotação "Condutor fixo em X → revezamento" (feita ao mandar para o revezamento).
  const notes=String(m.observacao||'').split('\n').reverse();
  for(const line of notes){
    const hit=line.match(/Condutor fixo em (.+?) → revezamento/);
    if(hit){const v=vehicles.find(x=>norm(x.nome)===norm(hit[1]));if(v)return v;}
  }
  // Sem anotação: a viatura da escala do titular desta posição.
  const ref=(cachedDriverScale()||bookDriverFixedRows||[]).find(r=>r.profissional_id===(m.titular_profissional_id||m.profissional_id));
  return ref?vehicleByCode(ref.codigo_viatura)||null:null;
}
function renderCrewReorganization(){
  const type=$('#crewReorganizationType').value,mode=$('#crewReorganizationMode').value;
  const busy=busyVehicleByPerson(),active=activeTeamRows();
  const sameGroup=m=>{
    const v=vehicleById(m.viatura_id);
    return v?isAnapolisVehicle(v)&&vehicleType(v)===type:
      isRotationMember(m)&&['driver','tech','nurse'].includes(teamRoleKey(m))&&
      (teamRoleKey(m)==='driver'?driverRotationAllowsMember(m,type):norm(m.grupo_revezamento).startsWith(type+'_'));
  };
  const clinical=m=>type==='USA'?teamRoleKey(m)==='nurse':['tech','nurse'].includes(teamRoleKey(m));
  const groupVehicles=vehicles.filter(v=>isAnapolisVehicle(v)&&vehicleType(v)===type&&v.ativo!==false)
    .sort((a,b)=>Number(a.ordem_exibicao||999)-Number(b.ordem_exibicao||999)||a.nome.localeCompare(b.nome,'pt-BR',{numeric:true}));
  const candidates=active.filter(m=>{
    if(mode==='ROTATE')return sameGroup(m)&&teamRoleKey(m)==='driver'&&!isRotationMember(m)&&!!m.viatura_id;
    if(mode==='FIX')return sameGroup(m)&&teamRoleKey(m)==='driver'&&isRotationMember(m);
    if(mode==='LEAVE')return sameGroup(m)&&clinical(m)&&!!m.viatura_id&&!isRotationMember(m);
    const source=vehicleById(m.viatura_id),p=m.profissionais;
    return (type==='USA'?allowedForField(p,'nurse'):allowedForField(p,'tech'))&&
      ((source&&isAnapolisVehicle(source)&&vehicleType(source).includes('MOTO'))||
        (!source&&isRotationMember(m)&&norm(m.grupo_revezamento).startsWith(type+'_')&&clinical(m)));
  });
  if(mode==='FIX'){
    const ranks=new Map(priorityPeopleForRole('driver',type,{rotationOnly:true}).map((m,i)=>[m.id,i]));
    candidates.sort((a,b)=>(ranks.get(a.id)??999)-(ranks.get(b.id)??999));
  }
  crewReorganizationSnapshot=new Map(candidates.map(m=>[m.id,crewPlacementSignature(m)]));
  const claimed=new Set();
  $('#crewReorganizationSummary').textContent=groupVehicles.filter(v=>vehicleMembers(v).some(clinical)).length+
    ' '+type+' com enfermagem fixa · '+active.filter(m=>sameGroup(m)&&teamRoleKey(m)==='driver').length+' condutores escalados. Selecione as alterações abaixo.';
  if(mode==='CLINICAL'){
    const unqualified=active.filter(m=>{const v=vehicleById(m.viatura_id);return v&&isAnapolisVehicle(v)&&vehicleType(v).includes('MOTO')&&
      !allowedForField(m.profissionais,type==='USA'?'nurse':'tech');}).length;
    if(unqualified)$('#crewReorganizationSummary').textContent+=' '+unqualified+' integrante(s) da motolância não aparecem porque a habilitação de enfermagem não está confirmada no cadastro.';
  }
  const optionsFor=m=>groupVehicles.filter(v=>{
    const members=vehicleMembers(v),sameCall=busy.get(m.profissional_id)===v.id;
    return (['base','noCrew'].includes(statusInfo(v).key)||sameCall)&&
      (mode==='FIX'?members.some(clinical)&&!members.some(x=>teamRoleKey(x)==='driver'):
        !members.some(clinical));
  });
  // Voltar do revezamento: cada condutor volta para a viatura onde estava
  // (anotada ao ir para o revezamento, ou a da escala do titular). Quem não
  // tem origem livre recebe a próxima viatura com enfermagem (05/12).
  const fixSuggestions=new Map();
  if(mode==='FIX'){
    for(const m of candidates){
      if(busy.has(m.profissional_id))continue;
      const prev=previousVehicleOf(m);
      if(prev&&!claimed.has(prev.id)&&optionsFor(m).some(v=>v.id===prev.id)){fixSuggestions.set(m.id,prev);claimed.add(prev.id);}
    }
    for(const m of candidates){
      if(busy.has(m.profissional_id)||fixSuggestions.has(m.id))continue;
      const free=optionsFor(m).find(v=>!claimed.has(v.id));
      if(free){fixSuggestions.set(m.id,free);claimed.add(free.id);}
    }
    $('#crewReorganizationSummary').textContent='Cada condutor volta para a viatura onde estava. Para montar outro par, troque a viatura ao lado do nome.';
  }
  $('#crewReorganizationList').innerHTML=candidates.map(m=>{
    const source=vehicleById(m.viatura_id),isBusy=busy.has(m.profissional_id);
    const options=optionsFor(m);
    let suggested=null;
    if(mode==='FIX')suggested=fixSuggestions.get(m.id)||null;
    else if(mode==='CLINICAL'&&!isBusy){suggested=options.find(v=>!claimed.has(v.id))||null;if(suggested)claimed.add(suggested.id);}
    const blocked=isBusy&&['CLINICAL','LEAVE'].includes(mode);
    const checked=!blocked&&(mode==='ROTATE'||!!suggested);
    const destination=mode==='ROTATE'?'Revezamento '+type:mode==='LEAVE'?'Saída do plantão':
      '<select data-reorg-target="'+esc(m.id)+'"><option value="">Escolha a viatura</option>'+options.map(v=>
        '<option value="'+esc(v.id)+'"'+(suggested?.id===v.id?' selected':'')+'>'+esc(v.nome)+'</option>').join('')+'</select>';
    return '<div class="crew-reorganization-row"><input type="checkbox" data-reorg-member="'+esc(m.id)+'"'+(checked?' checked':'')+(blocked?' disabled':'')+
      ' aria-label="Alterar '+esc(priorityPersonName(m))+'"><div><strong>'+esc(priorityPersonName(m))+'</strong><small>'+
      esc(m.funcao)+' · '+esc(source?.nome||'Revezamento '+type)+
      (isBusy?' · EM ATENDIMENTO'+(mode==='ROTATE'?' — entra na fila após o retorno':' — aguarde o retorno'):'')+
      ' · '+personOccurrenceCount(m)+' ocorrências</small></div><div class="crew-reorganization-destination">'+destination+'</div></div>';
  }).join('')||'<p>Nenhum integrante precisa desta alteração no grupo selecionado.</p>';
  $('#crewReorganizationRotateWrap').classList.toggle('hidden',mode!=='LEAVE');
  $('#crewReorganizationError').textContent='';
  $('#crewReorganizationList').querySelectorAll('[data-reorg-target]').forEach(select=>select.onchange=()=>{
    const input=$('#crewReorganizationList [data-reorg-member="'+select.dataset.reorgTarget+'"]');input.checked=!!select.value;
  });
}
async function applyCrewReorganization(){
  const button=$('#crewReorganizationApply');button.disabled=true;
  let recorded=false;
  const type=$('#crewReorganizationType').value,mode=$('#crewReorganizationMode').value;
  const choices=[...$('#crewReorganizationList').querySelectorAll('[data-reorg-member]:checked')].map(input=>({
    id:input.dataset.reorgMember,kind:mode,vehicleId:$('#crewReorganizationList [data-reorg-target="'+input.dataset.reorgMember+'"]')?.value
  }));
  const reason=$('#crewReorganizationReason').value.trim();
  try{
    if(!choices.length)throw new Error('Selecione pelo menos um integrante.');
    const result=await offline.userAction('Reorganizar equipe durante o plantão',async()=>{
      if(!canEditOpenShift())throw new Error('O plantão não está aberto.');
      const [rosterResult,vehicleResult,eventResult]=await Promise.all([
        supabase.from('equipe_plantao').select('*').eq('plantao_id',currentPlantao.id).eq('status','ATIVO'),
        supabase.from('viaturas').select('*').eq('ativo',true),
        supabase.from('ocorrencias').select('id,status,viatura_id').in('status',['EM OCORRENCIA','RETORNANDO'])
      ]);
      if(rosterResult.error||vehicleResult.error||eventResult.error)throw rosterResult.error||vehicleResult.error||eventResult.error;
      const people=(rosterResult.data||[]).map(m=>({...m,profissionais:professionals.find(p=>p.id===m.profissional_id)}));
      const fleet=(vehicleResult.data||[]).map(v=>vehicleWithDisplayName({...v,bases:vehicleById(v.id)?.bases}));
      const linkResult=(eventResult.data||[]).length?await supabase.from('equipe_ocorrencia').select('ocorrencia_id,profissional_id').in('ocorrencia_id',eventResult.data.map(o=>o.id)):{data:[]};
      if(linkResult.error)throw linkResult.error;
      const busy=busyVehicleByPerson(linkResult.data||[],eventResult.data||[]);
      for(const choice of choices){
        const row=people.find(m=>m.id===choice.id);
        if(!row||crewReorganizationSnapshot.get(row.id)!==crewPlacementSignature(row))throw new Error('A equipe mudou. Feche e abra a reorganização para conferir.');
      }
      if(mode==='LEAVE'&&$('#crewReorganizationRotate').checked){
        choices.push(...people.filter(m=>rosterRole(m)==='driver'&&m.viatura_id&&
          fleet.some(v=>v.id===m.viatura_id&&isAnapolisVehicle(v)&&vehicleType(v)===type)&&!isRotationMember(m))
          .map(m=>({id:m.id,kind:'ROTATE'})));
      }
      const now=new Date().toISOString();
      const changes=buildCrewReorganization({members:people,vehicles:fleet,choices,type,busyByPerson:busy,reason,at:now,actor:profile?.nome||'OPERADOR'});
      for(const change of changes){
        const {data,error}=await supabase.from('equipe_plantao').update(change.patch).eq('id',change.id).eq('plantao_id',currentPlantao.id).eq('status','ATIVO').select('id').maybeSingle();
        if(error||!data)throw error||new Error('A escala foi alterada por outro operador.');
      }
      const final=people.map(m=>({...m,...changes.find(c=>c.id===m.id)?.patch})).filter(m=>norm(m.status)==='ATIVO');
      for(const v of fleet.filter(v=>statusInfo(v).key==='noCrew'&&changes.some(c=>c.patch.viatura_id===v.id))){
        const nursing=final.some(m=>m.viatura_id===v.id&&!isRotationMember(m)&&(type==='USA'?rosterRole(m)==='nurse':['tech','nurse'].includes(rosterRole(m))));
        const driver=final.some(m=>rosterRole(m)==='driver'&&!busy.has(m.profissional_id)&&
          (m.viatura_id===v.id||(isRotationMember(m)&&driverRotationAllowsMember(m,type))));
        if(nursing&&driver){const updated=await supabase.from('viaturas').update({status_atual:'BASE'}).eq('id',v.id).eq('status_atual',v.status_atual);if(updated.error)throw updated.error;}
      }
      const confirmed=await supabase.from('plantoes').update({escala_operacional_confirmada_em:now,escala_operacional_confirmada_por:profile?.nome||'OPERADOR'}).eq('id',currentPlantao.id).eq('status','ABERTO').select('id').maybeSingle();
      if(confirmed.error||!confirmed.data)throw confirmed.error||new Error('O plantão foi encerrado em outro computador.');
    });
    if(result?.error)throw new Error(result.error.message);
    recorded=true;
    await loadAll(selectedDate(),currentPlantao?.turno,true);await loadExpressScale();await refreshBookProjection();
    closeModal('crewReorganizationModal');
    clearOperationalDirty();setSync('Equipe reorganizada · histórico individual e Livro preservados');
  }catch(error){
    if(recorded){closeModal('crewReorganizationModal');uiAlert('As alterações foram salvas, mas a tela não terminou de atualizar. Atualize o painel; não é necessário confirmar novamente.');}
    else $('#crewReorganizationError').textContent=error.message||String(error);
  }
  finally{button.disabled=false;}
}
/* ---------- Conversão coletiva de fixos para revezamento ---------- */
const BULK_ROTATION_SCOPES={
  TODOS:'TODAS AS EQUIPES — USA + USB',
  USA:'TODOS OS FIXOS DAS USA',
  USB:'TODOS OS FIXOS DAS USB',
  CONDUTORES:'CONDUTORES DAS USA + USB',
  TECNICOS:'TÉCNICOS / ENFERMEIROS DAS USB',
  ENFERMEIROS:'ENFERMEIROS DAS USA'
};
function bulkRotationGroup(m){
  if(!m||norm(m.status||'ATIVO')!=='ATIVO'||!m.viatura_id||isRotationMember(m))return null;
  const v=vehicleById(m.viatura_id);
  if(!v||!isAnapolisVehicle(v)||v.ativo===false)return null;
  const type=vehicleType(v),role=teamRoleKey(m);
  if(!['USA','USB'].includes(type))return null;
  if(role==='driver')return type+'_CONDUTOR';
  if(type==='USA'&&role==='nurse')return 'USA_ENFERMEIRO';
  if(type==='USB'&&(role==='tech'||role==='nurse'))return 'USB_TECNICO';
  return null;
}
function bulkRotationCandidates(scope='TODOS'){
  return activeTeamRows().filter(m=>{
    const group=bulkRotationGroup(m);
    return group&&(
      scope==='TODOS'||(scope==='USA'&&group.startsWith('USA_'))||
      (scope==='USB'&&group.startsWith('USB_'))||
      (scope==='CONDUTORES'&&group.endsWith('_CONDUTOR'))||
      (scope==='TECNICOS'&&group==='USB_TECNICO')||
      (scope==='ENFERMEIROS'&&group==='USA_ENFERMEIRO')
    );
  }).sort((a,b)=>{
    const va=vehicleById(a.viatura_id),vb=vehicleById(b.viatura_id);
    return vehicleType(va).localeCompare(vehicleType(vb),'pt-BR')||
      Number(va?.ordem_exibicao||999)-Number(vb?.ordem_exibicao||999)||
      String(va?.codigo||'').localeCompare(String(vb?.codigo||''),'pt-BR',{numeric:true})||
      String(a.funcao).localeCompare(String(b.funcao),'pt-BR');
  });
}
function isCurrentOperationalPlantao(){
  return isOpenShift(currentPlantao);
}
function openBulkRotationModal(scope='TODOS'){
  if(!isOperator())return;
  if(!isCurrentOperationalPlantao()){
    alert('A conversão coletiva só está disponível no plantão atual e aberto.');
    return;
  }
  if(unsavedOperationalScale||expressTechSelected.size||expressNurseSelected.size){
    alert('Existem mudanças da escala ainda aguardando confirmação. Confirme a escala primeiro, para não perder as seleções preparadas.');
    return;
  }
  $('#bulkRotationScope').value=BULK_ROTATION_SCOPES[scope]?scope:'TODOS';
  renderBulkRotationPreview();
  openModal('bulkRotationModal');
}
function renderBulkRotationPreview(){
  const scope=$('#bulkRotationScope').value;
  const list=bulkRotationCandidates(scope);
  bulkRotationDraft={
    plantaoId:currentPlantao?.id||null,scope,
    ids:list.map(m=>m.id)
  };
  const total=list.length;
  const usa=list.filter(m=>bulkRotationGroup(m)?.startsWith('USA_')).length;
  const usb=total-usa;
  const busy=list.filter(memberIsBusy).length;
  $('#bulkRotationSummary').innerHTML=
    '<div class="bulk-rotation-stats"><strong>'+total+' profissional(is)</strong>'+
    '<span>'+usa+' USA</span><span>'+usb+' USB</span>'+
    (busy?'<span>'+busy+' em atendimento (só entram na fila após retorno)</span>':'')+
    '</div>';
  $('#bulkRotationList').innerHTML=total?list.map(m=>{
    const v=vehicleById(m.viatura_id);
    return '<div class="bulk-rotation-person"><span class="bulk-rotation-vehicle">'+
      esc(v?.nome||v?.codigo||'—')+'</span><div><strong>'+esc(priorityPersonName(m))+
      '</strong><small>'+esc(m.funcao||'')+' → '+esc(bulkRotationGroup(m).replace('_',' • '))+
      (memberIsBusy(m)?' • EM ATENDIMENTO':'')+'</small></div></div>';
  }).join(''):'<p class="bulk-rotation-empty">Não há profissionais fixos elegíveis nesta seleção.</p>';
  const usaNext=availableUsaTeams()[0]?.v;
  const usbNext=availableUsbTeams()[0]?.v;
  $('#bulkRotationQueueNote').textContent=
    'A fila das viaturas continuará independente: USA da vez '+
    (usaNext?.nome||usaNext?.codigo||'—')+' • USB da vez '+
    (usbNext?.nome||usbNext?.codigo||'—')+
    '. Critério de revezamento, prioridades manuais, ocorrências e relógios de base serão mantidos.';
  $('#bulkRotationAcknowledge').checked=false;
  $('#bulkRotationApplyBtn').disabled=true;
  $('#bulkRotationApplyBtn').textContent='CONFIRMAR '+total+' ALTERAÇÃO(ÕES)';
}
async function applyBulkRotation(...args){
  return offline.userAction('Converter equipe para revezamento',()=>applyBulkRotationLocal(...args));
}
async function applyBulkRotationLocal(){
  const draft=bulkRotationDraft;
  if(!draft||!draft.ids.length||!$('#bulkRotationAcknowledge').checked)return;
  if(!isOperator()||!isCurrentOperationalPlantao()||currentPlantao.id!==draft.plantaoId){
    alert('O plantão mudou. Abra novamente a conversão coletiva.');
    return;
  }
  const btn=$('#bulkRotationApplyBtn');
  btn.disabled=true;btn.textContent='SALVANDO REVEZAMENTO...';
  try{
    const {data,error}=await supabase.rpc('converter_fixos_para_revezamento',{
      p_plantao_id:draft.plantaoId,
      p_escopo:draft.scope,
      p_ids:draft.ids
    });
    if(error)throw error;
    bulkRotationDraft=null;
    closeModal('bulkRotationModal');
    const refresh=async()=>{
      try{
        await loadAll(selectedDate(),currentPlantao?.turno);
        await loadExpressScale();
        await refreshBookProjection();
        clearOperationalDirty();
        setSync(data+' profissional(is) passaram ao revezamento. Fila das viaturas preservada • escala confirmada.','ok');
      }catch(refreshError){setSync('Revezamento gravado • recarregue o painel','warn');}
    };
    if(!offline.afterCommit(refresh))await refresh();
  }catch(e){
    {
      alert('A conversão foi cancelada sem alterações porque: '+(e.message||e)+
        '\n\nAtualize a escala e confira os profissionais antes de tentar novamente.');
      try{await loadAll(selectedDate(),currentPlantao?.turno)}catch(refreshError){console.error(refreshError)}
      renderBulkRotationPreview();
    }
  }finally{
    btn.disabled=false;
    if(bulkRotationDraft)btn.textContent='CONFIRMAR '+bulkRotationDraft.ids.length+' ALTERAÇÃO(ÕES)';
  }
}

/* ---------- generic assignment ---------- */
function configureAssignModes(role){
  const allowed={
    driver:['FIXO','REVEZ_USA','REVEZ_USB'],
    tech:['FIXO','REVEZ_USB'],
    nurse:['FIXO','REVEZ_USA','REVEZ_USB'],
    doctor:['FIXO'],
    moto:['FIXO']
  }[role]||['FIXO'];
  [...$('#assignMode').options].forEach(o=>{
    const show=allowed.includes(o.value);
    o.hidden=!show;
    o.disabled=!show;
  });
  if(!allowed.includes($('#assignMode').value))$('#assignMode').value=allowed[0];
}
function assignmentModeForMember(m){
  if(!m||!isRotationMember(m))return 'FIXO';
  const group=norm(m.grupo_revezamento||m.revezamento_tipo_viatura||m.tipo_escala);
  return group.includes('USA')?'REVEZ_USA':'REVEZ_USB';
}
function assignmentRoleForMember(m,p){
  return m?teamRoleKey(m):professionalRoleKey(p);
}
function fixedFunctionForRole(role,p,v){
  if(role==='driver')return 'Condutor';
  if(role==='tech')return 'Técnico de Enfermagem';
  if(role==='nurse')return vehicleType(v).includes('USB')?'Técnico de Enfermagem':'Enfermeiro';
  if(role==='doctor')return 'Médico';
  if(role==='moto')return p?.funcao_sistema||'Motolância';
  return p?.funcao_sistema||'Profissional';
}
function validateFixedAssignment(role,v){
  const type=vehicleType(v);
  if(role==='driver'&&!type.includes('USA')&&!type.includes('USB'))return 'Condutor deve ficar em uma USA ou USB.';
  if(role==='tech'&&!type.includes('USB'))return 'Técnico deve ficar em uma USB.';
  if(role==='doctor'&&!type.includes('USA'))return 'Médico deve ficar em uma USA.';
  if(role==='nurse'&&!type.includes('USA')&&!type.includes('USB'))return 'Enfermeiro deve ficar em USA ou USB.';
  if(role==='moto'&&!type.includes('MOTO'))return 'Piloto de motolância deve ficar na Motolância.';
  return '';
}
function populateAssignRoles(p,selectedRole=null){
  const select=$('#assignRole');
  const choices=vehicleRoleChoices(p);
  // Não perde o papel já registrado numa escala antiga; apenas sinaliza
  // quando ele ainda não está entre as funções conferidas do cadastro.
  const legacy=selectedRole&&!choices.includes(selectedRole)?[selectedRole]:[];
  const roles=[...choices,...legacy];
  select.innerHTML=roles.map(role=>
    '<option value="'+esc(role)+'">'+esc(roleLabel(role))+
    (legacy.includes(role)?' • ESCALA ATUAL (CONFERIR)':'')+'</option>').join('');
  const primary=professionalRoleKey(p);
  select.value=selectedRole|| (roles.includes(primary)?primary:roles[0]||'');
  $('#assignRoleWrap').classList.toggle('hidden',roles.length<2);
  select.disabled=roles.length<2;
  configureAssignModes(select.value||primary);
  return roles.length>0;
}
function openAssignModal(proId){
  if(!isOperator())return;
  selectedAssignTeamRow=null;
  selectedAssignProfessional=professionals.find(p=>p.id===proId);if(!selectedAssignProfessional)return;
  if(!populateAssignRoles(selectedAssignProfessional)){
    return alert('Este profissional não possui função operacional habilitada para viatura. Confira o cadastro ou use a escala interna.');
  }
  $('#assignTitle').textContent='Escalar '+displayName(selectedAssignProfessional);
  $('#assignPersonInfo').textContent=selectedAssignProfessional.nome_completo+' • Funções: '+professionalFunctions(selectedAssignProfessional).join(' / ');
  populateVehicleSelect($('#assignVehicle'),null,false);
  $('#assignMode').value='FIXO';
  $('#assignVehicleWrap').classList.remove('hidden');
  $('#confirmAssignBtn').textContent='ESCALAR';
  openModal('assignModal');
}
function openEditTeamMember(teamId){
  if(!isOperator())return;
  const m=team.find(x=>x.id===teamId&&norm(x.status||'ATIVO')==='ATIVO');
  if(!m)return alert('Esse profissional não está mais ativo nesta escala.');
  const p=professionals.find(x=>x.id===m.profissional_id)||m.profissionais;
  if(!p)return alert('Profissional não encontrado no cadastro.');

  selectedAssignTeamRow=m;
  selectedAssignProfessional=p;
  const role=assignmentRoleForMember(m,p);
  populateAssignRoles(p,role);
  populateVehicleSelect($('#assignVehicle'),m.viatura_id||null,false);

  const mode=assignmentModeForMember(m);
  $('#assignMode').value=mode;
  $('#assignVehicleWrap').classList.toggle('hidden',mode!=='FIXO');
  $('#assignTitle').textContent='Editar '+displayName(p);

  const v=vehicleById(m.viatura_id);
  const current=v?.nome||m.viatura_snapshot||m.grupo_revezamento||m.tipo_escala||'SEM VIATURA';
  $('#assignPersonInfo').textContent=p.nome_completo+' • '+roleLabel(role)+' • Atual: '+current;
  $('#confirmAssignBtn').textContent='SALVAR ALTERAÇÃO';
  openModal('assignModal');
}
async function syncEditedMemberOccurrence(oldRow,newVehicle,funcao){
  // Escala futura não reescreve quem efetivamente atendeu. Alterações na
  // guarnição de uma ocorrência usam a correção específica daquela ocorrência.
  return;
}
async function confirmAssign(...args){
  const result=await offline.userAction('Editar escala individual',()=>confirmAssignLocal(...args));
  await reviewDriverPermutas();
  return result;
}
async function confirmAssignLocal(){
  const p=selectedAssignProfessional;if(!p||!currentPlantao)return;
  const mode=$('#assignMode').value;
  const editRow=selectedAssignTeamRow;
  const role=$('#assignRole').value||assignmentRoleForMember(editRow,p);
  if(!vehicleRoleChoices(p).includes(role)&&!(editRow&&role===assignmentRoleForMember(editRow,p))){
    return alert('A função selecionada não está habilitada neste cadastro. Abra Conferir / corrigir nomes das equipes.');
  }
  try{
    if(editRow){
      const now=new Date().toISOString();
      const sourceVehicle=vehicleById(editRow.viatura_id);
      const selectedVehicle=mode==='FIXO'?vehicleById($('#assignVehicle').value):null;
      const driverReference=role==='driver'?await quickDriverSlot(selectedVehicle||sourceVehicle,currentPlantao):null;
      const sameSlot=driverReference?.profissional_id===editRow.titular_profissional_id &&
        driverReference?.ala===editRow.ala_escala&&driverReference?.turno===editRow.turno_escala;
      const keepsPermuta=norm(editRow.tipo_alteracao_escala)==='PERMUTA'&&
        (sameSlot||(!sourceVehicle&&mode!=='FIXO'));
      const driverMetadata=role==='driver'?preservePermutaMetadata(editRow,driverReference?driverScaleMetadata(driverReference,
        keepsPermuta?'PERMUTA':editRow.profissional_id===driverReference.profissional_id?
          (mode==='FIXO'?'FIXO':'REVEZAMENTO'):'TROCA_VIATURA'):null):null;

      if(mode==='FIXO'){
        const v=vehicleById($('#assignVehicle').value);if(!v)return alert('Escolha uma viatura.');
        const invalid=validateFixedAssignment(role,v);if(invalid)return alert(invalid);
        const funcao=fixedFunctionForRole(role,p,v);
        const busyAt=busyVehicleByPerson().get(editRow.profissional_id);
        if((busyAt&&busyAt!==v.id)||(activeOccurrence(v)&&busyAt!==v.id))throw new Error('Aguarde o retorno para transferir. Para corrigir um atendimento, use o lápis da equipe da ocorrência.');

        const occupied=activeTeamRows().find(m=>m.id!==editRow.id&&m.viatura_id===v.id&&
          (vehicleType(v)==='USB'&&['tech','nurse'].includes(role)?['tech','nurse'].includes(teamRoleKey(m)):teamRoleKey(m)===teamRoleKey({...editRow,funcao})));
        if(occupied){
          if(!await uiConfirm('Já existe '+roleLabel(teamRoleKey(occupied))+' em '+v.nome+'.\n\nDeseja substituir '+displayName(occupied.profissionais)+'?'))return;
          await deactivateTeamRow(occupied,now);
        }

        const {error}=await supabase.from('equipe_plantao').update({
          funcao,
          tipo_escala:'FIXO EM VIATURA',
          viatura_id:v.id,
          viatura_snapshot:v.nome,
          grupo_revezamento:null,
          revezamento_tipo_viatura:null,
          origem_escala:'EDICAO_EQUIPE',
          status:'ATIVO',
          saiu_em:null,
          ...(role==='driver'?(driverMetadata||{
            titular_profissional_id:null,nome_titular_escala:null,tipo_alteracao_escala:null,
            ala_escala:null,turno_escala:null
          }):{})
        }).eq('id',editRow.id);
        if(error)throw error;
        await syncEditedMemberOccurrence(editRow,v,funcao);
      }else{
        if(role==='doctor'||role==='moto')return alert('Essa função não participa do revezamento.');
        if(mode==='REVEZ_USA'&&!['driver','nurse'].includes(role))return alert('Neste revezamento USA entram Condutor ou Enfermeiro.');
        if(mode==='REVEZ_USB'&&!['driver','tech','nurse'].includes(role))return alert('Neste revezamento USB entram Condutor, Técnico ou Enfermeiro.');

        const type=mode==='REVEZ_USA'?'USA':'USB';
        const funcao=role==='driver'?'Condutor':type==='USA'?'Enfermeiro':'Técnico de Enfermagem';
        const group=type+'_'+(role==='driver'?'CONDUTOR':type==='USA'?'ENFERMEIRO':'TECNICO');

        await syncEditedMemberOccurrence(editRow,null,funcao);
        const {error}=await supabase.from('equipe_plantao').update({
          funcao,
          tipo_escala:'REVEZAMENTO',
          viatura_id:null,
          viatura_snapshot:null,
          grupo_revezamento:group,
          revezamento_tipo_viatura:type,
          origem_escala:'EDICAO_EQUIPE',
          status:'ATIVO',
          saiu_em:null,
          ...rotationOriginPatch(team.find(m=>m.id===editRow.id)),
          ...driverMetadata
        }).eq('id',editRow.id);
        if(error)throw error;
      }

      markOperationalDirty();
      closeModal('assignModal');
      selectedAssignTeamRow=null;
      selectedAssignProfessional=null;
      await loadAll(selectedDate());
      await loadExpressScale();
      await refreshBookProjection();
      return;
    }

    if(mode==='FIXO'){
      const v=vehicleById($('#assignVehicle').value);if(!v)return alert('Escolha uma viatura.');
      const invalid=validateFixedAssignment(role,v);if(invalid)return alert(invalid);
      const funcao=fixedFunctionForRole(role,p,v);
      await assignProfessionalToVehicle(p.id,v.id,funcao,'BUSCA_EQUIPE');
    }else if(mode==='REVEZ_USA'){
      if(!['driver','nurse'].includes(role))return alert('Para revezamento USA, use condutor ou enfermeiro.');
      await putProfessionalInRotation(p,role==='driver'?'USA_CONDUTOR':'USA_ENFERMEIRO',role==='driver'?'Condutor':'Enfermeiro');
    }else{
      if(!['driver','tech','nurse'].includes(role))return alert('Para revezamento USB, use condutor, técnico ou enfermeiro.');
      await putProfessionalInRotation(p,role==='driver'?'USB_CONDUTOR':'USB_TECNICO',role==='driver'?'Condutor':'Técnico de Enfermagem');
    }
    closeModal('assignModal');
    selectedAssignProfessional=null;
    $('#teamSearch').value='';
    $('#teamSearchResults').classList.remove('show');
    await loadAll(selectedDate());
  }catch(e){alert(e.message||e)}
}
async function removeTeamMember(...args){
  return offline.userAction('Retirar profissional da escala',()=>removeTeamMemberLocal(...args));
}
async function removeTeamMemberLocal(id){
  return unassignMemberLocal(id);
}
function regionalScaleState(v){
  const need=requiredDispatchRoles(v),crew=[...vehicleMembers(v),...previstoRows().filter(m=>m.viatura_id===v.id)];
  if(!crew.length)return 'empty';
  return need.every(role=>crewHasRole(crew,role))?'complete':'partial';
}
function regionalScaleCardHtml(v){
  const st=statusInfo(v),state=regionalScaleState(v),open=isOperator()&&isOpenShift(currentPlantao),o=activeOccurrence(v);
  const need=requiredDispatchRoles(v),crew=vehicleMembers(v),late=previstoRows().filter(m=>m.viatura_id===v.id),used=new Set();
  const row=(label,m,isLate=false)=>'<div class="rs-slot'+(m?isLate?' is-late':' is-scaled':' is-vacant')+'"><small>'+esc(label)+'</small><b>'+esc(m?(displayName(m.profissionais)||m.nome_snapshot||'—'):'VAGO')+'</b>'+
    (isLate?'<span class="crew-late-tag">NÃO CHEGOU</span>':'')+
    (m&&open?(isLate?'<button type="button" class="crew-arrived-btn" data-arrived="'+esc(m.id)+'">✓ CHEGOU</button>'
      :'<button type="button" class="rs-remove" data-unassign-member="'+esc(m.id)+'" data-unassign-vehicle="'+esc(v.id)+'" aria-label="Desescalar '+esc(displayName(m.profissionais)||m.nome_snapshot||'')+'" title="Desescalar">✕</button>'):'')+'</div>';
  const match=(m,role)=>!used.has(m)&&(teamRoleKey(m)===role||(role==='tech'&&teamRoleKey(m)==='nurse'));
  const slots=expectedRoles(v).map(role=>{
    const m=crew.find(x=>match(x,role)),l=m?null:late.find(x=>match(x,role));
    if(m||l)used.add(m||l);
    return m||l||need.includes(role)?row(roleLabel(role),m||l||null,!!l):'';
  }).join('')+crew.filter(m=>!used.has(m)).map(m=>row(roleLabel(teamRoleKey(m)),m)).join('');
  const alert=open&&!o&&state!=='complete';
  const tag=o||st.key!=='base'?st.label:state==='complete'?(late.length?'FALTA CHEGAR':'QRV · APTA'):state==='empty'?'NÃO ESCALADO':'INCOMPLETO';
  return '<article class="rs-card is-'+state+(state==='complete'&&!late.length?' is-scaled':'')+(alert?' needs-crew':'')+(vehicleType(v).includes('USA')?' kind-usa':'')+'" data-team-card data-v="'+esc(v.id)+'">'+
    '<header><strong>'+esc(v.nome||v.codigo)+'</strong><span class="rs-tag'+(o||st.key!=='base'?' is-other':'')+'">'+esc(tag)+'</span></header>'+
    '<div class="rs-slots">'+slots+'</div>'+
    (open?'<div class="rs-actions"><button type="button" class="rs-edit" data-regional-team="'+esc(v.id)+'">'+(state==='empty'?'ESCALAR':'EDITAR EQUIPE')+'</button>'+
      '<button type="button" class="rs-paste" data-regional-import="'+esc(v.id)+'">COLAR DO WHATSAPP</button></div>':'')+
  '</article>';
}
function bindUnassignButtons(root){
  root?.querySelectorAll('[data-unassign-member]').forEach(button=>button.onclick=async()=>{
    if(button.disabled)return;
    button.disabled=true;
    try{await offline.userAction('Desescalar profissional',()=>unassignMemberLocal(button.dataset.unassignMember,button.dataset.unassignVehicle));}
    finally{button.disabled=false;}
  });
}
async function unassignMemberLocal(id,expectedVehicleId=null){
  if(!canEditOpenShift()||!currentPlantao)return;
  const m=team.find(row=>row.id===id&&row.plantao_id===currentPlantao.id&&norm(row.status)==='ATIVO');
  if(!m||(expectedVehicleId!==null&&(m.viatura_id||'')!==expectedVehicleId))return alert('A escala mudou. Atualize e confira o profissional antes de desescalar.');
  const v=vehicleById(m.viatura_id);
  if(memberIsBusy(m)||(v&&activeOccurrence(v)))return alert('Aguarde o encerramento da ocorrência antes de desescalar este profissional.');
  const name=displayName(m.profissionais)||m.nome_snapshot||'este profissional';
  if(!await uiConfirm('Desescalar '+name+(v?' da '+(v.nome||v.codigo):' da escala atual')+'? Os demais integrantes e o histórico serão mantidos.'))return;
  try{
    const {data,error}=await supabase.from('equipe_plantao').update({status:'INATIVO',saiu_em:new Date().toISOString(),tipo_alteracao_escala:'DESESCALADO'})
      .eq('id',m.id).eq('plantao_id',currentPlantao.id).eq('status','ATIVO').select('id').maybeSingle();
    if(error)throw error;
    if(!data)throw new Error('A escala já foi alterada. Atualize e confira a posição.');
    // Keep occurrence membership and its snapshots intact for the historical reports.
    expressTechSelected.delete(m.profissional_id);expressNurseSelected.delete(m.profissional_id);
    markOperationalDirty();
    await loadAll(selectedDate());await loadExpressScale();await refreshBookProjection();
  }catch(error){alert('Não foi possível desescalar: '+error.message);}
}

/* ---------- v80: ocorrência já atendida, lançada depois pelo card ----------
   Entra FINALIZADA: não empenha a viatura nem avisa a equipe no Telegram. */
const LATE_OCC_MARK='LANÇADA DEPOIS DO ATENDIMENTO';
let lateOccVehicleId=null;
function lateOccCrewOptions(v,role){
  const here=vehicleMembers(v).filter(m=>dispatchRoleMatch(m,role,v));
  const others=activeTeamRows().filter(m=>dispatchRoleMatch(m,role,v)&&!here.includes(m)&&
    (isRotationMember(m)?isAnapolisVehicle(v):vehicleById(m.viatura_id)?.base_id===v.base_id))
    .sort((a,b)=>Number(isRotationMember(b))-Number(isRotationMember(a))||priorityPersonName(a).localeCompare(priorityPersonName(b),'pt-BR'));
  return {here,others};
}
// Pelo card a viatura já vem escolhida; pelo Histórico (sem vid) ela é escolhida na janela.
function openLateOccurrence(vid=null){
  if(!canEditOpenShift())return;
  if(!currentPlantao)return alert('Selecione um plantão antes de lançar ocorrência.');
  const v=vehicleById(vid);if(vid&&!v)return;
  $('#lateOccTitle').textContent=v?v.nome||v.codigo:'Lançar ocorrência manual';
  $('#lateOccVehicleField').hidden=!!v;
  $('#lateOccVehicle').innerHTML=v?'':'<option value="">ESCOLHA A VIATURA</option>'+vehicles.filter(x=>x.ativo!==false).map(x=>{
    const busy=!!activeOccurrence(x);
    return '<option value="'+esc(x.id)+'"'+(busy?' disabled':'')+'>'+esc((x.nome||x.codigo)+(isAnapolisVehicle(x)||!x.bases?.nome?'':' • '+x.bases.nome)+(busy?' • EM OCORRÊNCIA':''))+'</option>';
  }).join('');
  $('#lateOccNumber').value='';$('#lateOccError').textContent='';
  $('#lateOccTime').value=datetimeLocal(new Date().toISOString()).slice(11,16);
  renderLateOccCrew(v?.id||null);
  // Mesma lista do destino normal, sem QTA (QTA não conta para a viatura).
  $('#lateOccDest').innerHTML='<option value="">NÃO INFORMAR</option>'+[...$('#victimDestinationChoice').options]
    .filter(op=>op.value&&op.value!=='QTA').map(op=>'<option value="'+esc(op.value)+'">'+esc(op.textContent)+'</option>').join('');
  $('#lateOccDestOther').value='';$('#lateOccDestOtherField').hidden=true;
  $('#lateOccNature').value='';renderLateOccNature();
  openModal('lateOccModal');
  setTimeout(()=>$(v?'#lateOccNumber':'#lateOccVehicle').focus(),40);
}
function renderLateOccNature(){
  const val=$('#lateOccNature').value.trim(),box=$('#lateOccNatureResults');
  const list=val?searchNaturezas(val,4).filter(n=>n.nome!==val):[];
  box.innerHTML=list.map(n=>'<button type="button" data-late-nat="'+esc(n.nome)+'"><b>'+esc(n.nome)+'</b></button>').join('');
  box.classList.toggle('show',!!list.length);
}
function renderLateOccCrew(vid){
  const v=vehicleById(vid);lateOccVehicleId=v?.id||null;
  if(!v){$('#lateOccCrew').innerHTML='';return;}
  const roles=dispatchSlotRoles(v),option=(m,selected)=>'<option value="'+esc(m.id)+'"'+(selected?' selected':'')+'>'+esc(priorityPersonName(m))+'</option>';
  // Sem fixo na função: já vem quem é o da vez na fila, o mesmo nome que o card mostra.
  const used=new Set(vehicleMembers(v).map(m=>m.profissional_id));
  $('#lateOccCrew').innerHTML=roles.length?roles.map(role=>{
    const {here,others}=lateOccCrewOptions(v,role);
    const next=here.length||!isAnapolisVehicle(v)?null:dispatchCandidateForVehicleRole(v,role,used);
    if(next){used.add(next.profissional_id);if(!others.some(m=>m.id===next.id))others.unshift(next);}
    return '<label>'+esc(dispatchRoleName(role))+'<select data-late-role="'+role+'"><option value="">NÃO INFORMAR</option>'+
      here.map((m,i)=>option(m,!i)).join('')+others.map(m=>option(m,m.id===next?.id)).join('')+'</select></label>';
  }).join(''):vehicleMembers(v).map(m=>'<label class="late-occ-check"><input type="checkbox" data-late-member="'+esc(m.id)+'" checked>'+esc(priorityPersonName(m))+'</label>').join('');
}
// Hora digitada vira a última vez que o relógio marcou essa hora (plantão da noite passa da meia-noite).
function lateOccMoment(time){
  const [h,m]=String(time||'').split(':').map(Number);
  if(!Number.isInteger(h)||!Number.isInteger(m))return null;
  const d=new Date();d.setHours(h,m,0,0);
  if(d.getTime()>Date.now())d.setDate(d.getDate()-1);
  return Date.now()-d.getTime()>14*3600000?null:d.toISOString();
}
async function saveLateOccurrence(){
  const v=vehicleById(lateOccVehicleId),fail=(text,el)=>{$('#lateOccError').textContent=text;el?.focus();};
  if(!canEditOpenShift()||$('#saveLateOccBtn').disabled)return;
  if(!v)return fail('Escolha a viatura.',$('#lateOccVehicle'));
  const numero=$('#lateOccNumber').value.trim(),at=lateOccMoment($('#lateOccTime').value);
  if(!numero)return fail('Informe o número da ocorrência.',$('#lateOccNumber'));
  if(!at)return fail('Confira a hora em que voltou à base.',$('#lateOccTime'));
  const other=$('#lateOccDest').value==='OUTROS',destino=(other?$('#lateOccDestOther').value.trim():$('#lateOccDest').value)||null;
  if(other&&!destino)return fail('Digite qual foi o destino.',$('#lateOccDestOther'));
  if(norm(destino)==='QTA')return fail('QTA não conta como ocorrência atendida.',$('#lateOccDestOther'));
  const ids=[...document.querySelectorAll('#lateOccCrew [data-late-role]')].map(el=>el.value)
    .concat([...document.querySelectorAll('#lateOccCrew [data-late-member]:checked')].map(el=>el.dataset.lateMember)).filter(Boolean);
  const same=occurrences.filter(o=>norm(o.numero)===norm(numero)&&norm(o.status)!=='CANCELADA');
  if(same.some(o=>o.viatura_id===v.id))return fail('O Nº '+numero+' já está lançado na '+(v.nome||v.codigo)+'.',$('#lateOccNumber'));
  $('#lateOccError').textContent='';$('#saveLateOccBtn').disabled=true;
  try{
    if(same.length&&!await uiConfirm('O Nº '+numero+' já está lançado em: '+same.map(o=>vehicleById(o.viatura_id)?.nome||o.viatura_snapshot||'lançamento individual').join(', ')+'.\n\nLançar também na '+(v.nome||v.codigo)+'?'))return;
    await offline.userAction('Lançar ocorrência já atendida',()=>saveLateOccurrenceLocal(v,numero,at,ids,destino,$('#lateOccNature').value.trim()||null));
  }catch(e){fail('Não foi possível lançar: '+(e.message||e));}
  finally{$('#saveLateOccBtn').disabled=false;}
}
async function saveLateOccurrenceLocal(v,numero,at,ids,destino=null,natureza=null){
  const check=r=>{if(r.error)throw r.error;return r.data;};
  const crew=ids.length?check(await supabase.from('equipe_plantao').select('*').eq('plantao_id',currentPlantao.id).in('id',ids)):[];
  if(crew.length!==ids.length)throw new Error('A escala mudou. Abra o lançamento de novo.');
  const o=check(await supabase.from('ocorrencias').insert({
    plantao_id:currentPlantao.id,viatura_id:v.id,viatura_snapshot:v.nome||null,base_snapshot:v.bases?.nome||null,numero,natureza,destino,
    status:'FINALIZADA',qth_nao_informado:true,retorno_base_em:at,finalizado_em:at,data_ocorrencia:currentPlantao.data_plantao,
    observacao:LATE_OCC_MARK,criado_por:profile?.nome||null,finalizado_por:profile?.nome||null,peso_ocorrencia:1,creditou_revezamento:true
  }).select().single());
  const later=old=>Date.parse(old||'')>Date.parse(at)?old:at;
  if(crew.length)check(await supabase.from('equipe_ocorrencia').insert(crew.map(m=>({
    ocorrencia_id:o.id,profissional_id:m.profissional_id,funcao:m.funcao,nome_snapshot:m.nome_snapshot||null,
    viatura_id:v.id,viatura_snapshot:v.nome||null,tipo_escala_no_momento:m.tipo_escala}))));
  for(const m of crew)check(await supabase.from('equipe_plantao').update({
    ocorrencias_validas:Number(m.ocorrencias_validas||0)+1,pontuacao_revezamento:Number(m.pontuacao_revezamento||0)+1,
    ultima_ocorrencia_em:later(m.ultima_ocorrencia_em),ultimo_retorno_em:later(m.ultimo_retorno_em)}).eq('id',m.id));
  closeModal('lateOccModal');
  await loadAll(selectedDate());
  setSync('Ocorrência '+numero+' lançada na '+(v.nome||v.codigo)+'.','ok');
}
// Excluir um lançamento desses devolve a contagem e o lugar na fila de quem foi creditado.
async function revertLateOccurrenceCredit(o){
  if(!String(o.observacao||'').includes(LATE_OCC_MARK)||o.plantao_id!==currentPlantao?.id)return;
  for(const link of occurrenceMembers(o.id)){
    const m=activeTeamRows().find(x=>x.profissional_id===link.profissional_id);if(!m)continue;
    const mine=new Set(occurrenceTeam.filter(x=>x.profissional_id===m.profissional_id&&x.ocorrencia_id!==o.id).map(x=>x.ocorrencia_id));
    const before=occurrences.filter(x=>mine.has(x.id)).map(x=>x.retorno_base_em||x.finalizado_em).filter(Boolean).sort((a,b)=>Date.parse(b)-Date.parse(a))[0]||null;
    const patch={ocorrencias_validas:Math.max(0,Number(m.ocorrencias_validas||0)-1),pontuacao_revezamento:Math.max(0,Number(m.pontuacao_revezamento||0)-1)};
    if(Date.parse(m.ultimo_retorno_em)===Date.parse(o.retorno_base_em))Object.assign(patch,{ultimo_retorno_em:before,ultima_ocorrencia_em:before});
    const {error}=await supabase.from('equipe_plantao').update(patch).eq('id',m.id);
    if(error)throw error;
  }
}

/* ---------- individual occurrence ---------- */
function openIndividualOccurrence(teamId){
  const m=team.find(x=>x.id===teamId);if(!m)return;
  selectedIndividualMember=m;$('#individualOccTitle').textContent='Ocorrência — '+displayName(m.profissionais);
  $('#individualOccNumber').value='';$('#individualOccNature').value='';$('#individualOccObs').value='';openModal('individualOccModal');
}
async function saveIndividualOccurrence(...args){
  return offline.userAction('Registrar ocorrência individual',()=>saveIndividualOccurrenceLocal(...args));
}
async function saveIndividualOccurrenceLocal(){
  const m=selectedIndividualMember;if(!m||!currentPlantao)return;
  const now=new Date().toISOString();
  const {data:o,error}=await supabase.from('ocorrencias').insert({
    plantao_id:currentPlantao.id,numero:$('#individualOccNumber').value.trim()||null,natureza:$('#individualOccNature').value.trim()||'LANÇAMENTO INDIVIDUAL',
    observacao:$('#individualOccObs').value.trim()||null,status:'FINALIZADA',acionada_em:now,saida_em:now,finalizado_em:now,data_ocorrencia:currentPlantao.data_plantao,
    criado_por:profile?.nome||null,finalizado_por:profile?.nome||null,creditou_revezamento:true
  }).select().single();
  if(error)return alert(error.message);
  const eo=await supabase.from('equipe_ocorrencia').insert({ocorrencia_id:o.id,profissional_id:m.profissional_id,funcao:m.funcao,nome_snapshot:m.nome_snapshot||m.profissionais?.nome_completo,tipo_escala_no_momento:m.tipo_escala});
  if(eo.error)return alert(eo.error.message);
  const {error:memberError}=await supabase.from('equipe_plantao')
    .update({ocorrencias_validas:Number(m.ocorrencias_validas||0)+1,ultima_ocorrencia_em:now,ultimo_retorno_em:now})
    .eq('id',m.id);
  if(memberError)return alert('Nada foi registrado: '+memberError.message+'. Tente de novo.');
  const {error:manualError}=await supabase.from('prioridade_manual_revezamento')
    .delete().eq('plantao_id',currentPlantao.id).eq('equipe_plantao_id',m.id);
  if(manualError)console.warn('Prioridade pontual invalidada pelo retorno individual:',manualError);
  closeModal('individualOccModal');selectedIndividualMember=null;await loadAll(selectedDate());
}

/* ---------- registry ---------- */
function renderRegistry(){
  const rows=professionals.slice(0,250);
  $('#registryTable').innerHTML=rows.map(p=>'<tr><td>'+esc(p.nome_completo||'—')+'</td><td>'+esc(p.nome_de_guerra||'—')+'</td><td>'+esc(p.funcao_sistema||'—')+'</td><td>'+esc(p.topico_ntfy||'—')+'</td><td>ATIVO</td></tr>').join('');
  $('#regWarWrap').classList.remove('hidden');
}
async function registerProfessional(...args){
  return offline.userAction('Cadastrar profissional',()=>registerProfessionalLocal(...args));
}
async function registerProfessionalLocal(){
  if(!isOperator())return;
  const nome=$('#regName').value.trim(),funcao=$('#regRole').value,war=$('#regWarName').value.trim(),topic=$('#regTopic').value.trim();
  if(!nome)return alert('Informe o nome completo.');
  const {error}=await supabase.from('profissionais').insert({
    nome_completo:nome,nome_de_guerra:war||null,funcao_sistema:funcao,topico_ntfy:topic||null,
    notificar_padrao:false,ativo:true,data_cadastro:new Date().toISOString(),atualizado_em:new Date().toISOString()
  });
  if(error)return alert(error.message);
  professionals=[];await ensureProfessionals();renderRegistry();
  $('#regName').value='';$('#regWarName').value='';$('#regTopic').value='';
  $('#registryStatus').textContent='Profissional cadastrado com sucesso.';$('#registryStatus').classList.remove('hidden');
  setTimeout(()=>$('#registryStatus').classList.add('hidden'),2500);
}


async function saveQuickRegistration(...args){
  return offline.userAction('Cadastrar profissional na equipe',()=>saveQuickRegistrationLocal(...args));
}
async function saveQuickRegistrationLocal(){
  if(!isOperator())return;
  const nome=$('#quickRegName').value.trim();
  const war=$('#quickRegWar').value.trim();
  const funcao=$('#quickRegRole').value;
  if(!nome)return alert('Informe o nome completo.');
  const pending=pendingQuickRegistration;
  if(pending?.dispatchDoctorVehicleId&&professionalRoleKey({funcao_sistema:funcao})!=='doctor'){
    return alert('No acionamento da USA, cadastre este profissional com a função Médico.');
  }
  if(pending?.expressRole){
    const roleKey=professionalRoleKey({funcao_sistema:funcao});
    if(pending.expressRole==='nurse'&&roleKey!=='nurse'){
      return alert('Para a USA, cadastre com a função Enfermeiro.');
    }
    if(pending.expressRole==='tech'&&!['tech','nurse'].includes(roleKey)){
      return alert('Para a USB, escolha Técnico de Enfermagem ou Enfermeiro.');
    }
  }
  // Não grave no banco com função incompatível com a posição solicitada.
  if(pending?.input&&pending?.hidden&&!allowedForField({funcao_sistema:funcao},pending.key)){
    return alert('A função selecionada não é compatível com este campo da equipe. Escolha a função correta antes de cadastrar.');
  }
  const {data,error}=await supabase.from('profissionais').insert({
    nome_completo:nome,nome_de_guerra:war||null,funcao_sistema:funcao,
    notificar_padrao:false,ativo:true,data_cadastro:new Date().toISOString(),atualizado_em:new Date().toISOString()
  }).select('id,legacy_id,nome_completo,nome_de_guerra,nome_exibicao,nomes_anteriores,funcao_sistema,funcoes_habilitadas,categoria_origem,topico_ntfy,ativo').single();
  if(error)return alert(error.message);

  professionals.push(data);
  professionals.sort((a,b)=>String(a.nome_completo).localeCompare(String(b.nome_completo),'pt-BR'));
  if(pending?.expressRole){
    selectExpressProfessional(data,pending.expressRole);
  }
  if(pending?.dispatchDoctorVehicleId &&
     $('#occVehicleSelect').value===pending.dispatchDoctorVehicleId){
    // Seleciona o recém-cadastrado sem alterar as escolhas do condutor
    // e enfermeiro que já estavam feitas na janela de acionamento.
    const v=vehicleById(pending.dispatchDoctorVehicleId);
    const select=$('#dispatchCrew_doctor');
    const doctor=v?dispatchCrewOptions(v,'doctor').find(m=>
      isDispatchAdhocDoctor(m)&&m.profissional_id===data.id):null;
    if(select&&doctor){
      select.insertAdjacentHTML('beforeend','<option value="'+esc(doctor.id)+'">'+
        esc(displayName(data))+' • MÉDICO AVULSO NESTA OCORRÊNCIA</option>');
      select.value=doctor.id;
      updateDispatchCrewStatus();
    }
  }
  if(pending?.input&&pending?.hidden){
    if(!allowedForField(data,pending.key)){
      alert('Profissional cadastrado, mas a função escolhida não é permitida neste campo.');
    }else{
      pending.input.value=professionalLabel(data,pending.key);
      pending.hidden.value=data.id;
      pending.hidden.dispatchEvent(new Event('change',{bubbles:true}));
      const results=quickCfg()[Object.keys(quickCfg()).find(key=>$(quickCfg()[key].input)===pending.input)]?.results;
      if(results){
        $(results).classList.remove('show');
        $(results).innerHTML='';
      }
    }
  }
  pendingQuickRegistration=null;
  closeModal('quickRegisterModal');
  renderRegistry();
}

async function ensureOperationalScaleFromFixed(){
  if(!currentPlantao||!vehicles.length||!professionals.length)return;
  const scaleCtx=currentScaleContext();
  const ala=scaleCtx.ala;
  const turno=scaleCtx.turno;
  const [fixRes,teamRes]=await Promise.all([
    supabase.from('escala_fixa_anapolis').select('*').eq('ala',ala).eq('turno',turno).eq('ativo',true).order('ordem'),
    supabase.from('equipe_plantao').select('*').eq('plantao_id',currentPlantao.id)
  ]);
  if(fixRes.error)throw fixRes.error;
  if(teamRes.error)throw teamRes.error;
  const fixedRows=fixRes.data||[];
  const existing=teamRes.data||[];
  const now=new Date().toISOString();

  for(const fixed of fixedRows){
    const v=vehicleByCode(fixed.codigo_viatura);
    if(!v||!fixed.profissional_id)continue;

    const historicalPosition=existing.find(m=>
      (m.titular_profissional_id===fixed.profissional_id && norm(m.ala_escala)===norm(ala) && norm(m.turno_escala)===norm(turno)) ||
      (norm(m.origem_escala)==='AUTO_ESCALA_FIXA' && norm(m.nome_titular_escala)===norm(fixed.nome_referencia))
    );
    if(historicalPosition)continue;

    const activeAtVehicle=existing.find(m=>norm(m.status)==='ATIVO'&&m.viatura_id===v.id&&norm(m.funcao).includes('CONDUTOR'));
    if(activeAtVehicle){
      const tipo=activeAtVehicle.profissional_id===fixed.profissional_id?'FIXO':'PERMUTA';
      const {error}=await supabase.from('equipe_plantao').update({
        titular_profissional_id:fixed.profissional_id,
        nome_titular_escala:fixedReferenceName(fixed),
        tipo_alteracao_escala:tipo,
        ala_escala:ala,turno_escala:turno
      }).eq('id',activeAtVehicle.id);
      if(error)throw error;
      continue;
    }

    const activeTitular=existing.find(m=>norm(m.status)==='ATIVO'&&m.profissional_id===fixed.profissional_id);
    if(activeTitular){
      const {error}=await supabase.from('equipe_plantao').update({
        titular_profissional_id:fixed.profissional_id,
        nome_titular_escala:fixedReferenceName(fixed),
        ala_escala:ala,turno_escala:turno
      }).eq('id',activeTitular.id);
      if(error)throw error;
      continue;
    }

    const pro=professionals.find(p=>p.id===fixed.profissional_id);
    const {data:inserted,error}=await supabase.from('equipe_plantao').insert({
      plantao_id:currentPlantao.id,
      profissional_id:fixed.profissional_id,
      nome_snapshot:pro?.nome_completo||fixed.nome_referencia,
      funcao:'Condutor',
      tipo_escala:'FIXO EM VIATURA',
      viatura_id:v.id,
      viatura_snapshot:v.nome,
      status:'ATIVO',
      entrou_em:currentPlantao.iniciado_em||now,
      ocorrencias_validas:0,
      origem_escala:'AUTO_ESCALA_FIXA',
      titular_profissional_id:fixed.profissional_id,
      nome_titular_escala:fixedReferenceName(fixed),
      tipo_alteracao_escala:'FIXO',
      ala_escala:ala,
      turno_escala:turno
    }).select('*').single();
    if(error)throw error;
    if(inserted)existing.push(inserted);
  }
}

/* ---------- livro do plantão / serviço interno ---------- */
async function showTeamScope(scope){
  const current=activeTeamScope();
  if(current!==scope){
    const allowed=current==='operational'
      ? await confirmUnsavedRisk({includeOperational:true,action:'abrir o Serviço Interno'})
      : await confirmUnsavedRisk({includeInternal:true,action:'voltar para a Escala Operacional'});
    if(!allowed)return false;
  }
  const internal=scope==='internal';
  $('#teamOperationalPanel')?.classList.toggle('hidden',internal);
  $('#teamInternalPanel')?.classList.toggle('hidden',!internal);
  $$('.scale-scope-btn').forEach(b=>b.classList.toggle('active',b.dataset.teamScope===scope));
  if(internal){
    loadBookData().then(()=>{renderInternalEditors();renderBook()}).catch(e=>alert(e.message||e));
  }
}
function internalStatusValue(row,fixed){
  const t=norm(row?.tipo_alteracao||'');
  if(t==='PERMUTA')return 'PERMUTA';
  if(t==='AUSENTE')return 'AUSENTE';
  if(t==='VAGO'||t==='DESESCALADO')return 'VAGO';
  if(t==='FIXO'||t==='ESCALADO')return 'ESCALADO';
  // O titular previsto aparece pré-carregado, mas só fica escalado após confirmação do rádio-operador.
  return 'VAGO';
}
function findProfessionalByReference(name){
  const n=norm(name);
  if(!n)return null;
  const matches=professionals.filter(p=>[
    p.nome_completo,p.nome_de_guerra,p.nome_exibicao,...(p.nomes_anteriores||[])
  ].some(alias=>alias&&norm(alias)===n));
  // Apelidos repetidos são ambíguos: nunca escalar o profissional errado.
  return matches.length===1?matches[0]:null;
}
function fixedReferenceName(reference){
  if(!reference)return '—';
  const person=professionals.find(p=>p.id===reference.profissional_id)||
    findProfessionalByReference(reference.nome_referencia);
  return person?displayName(person):(reference.nome_referencia||'—');
}
async function ensurePlantaoForBook(){
  if(currentPlantao&&norm(currentPlantao.status)==='ENCERRADO'){
    throw new Error('Plantão encerrado. Use INICIAR PRÓXIMA ESCALA antes de alterar os dados.');
  }
  if(currentPlantao&&norm(currentPlantao.status)==='ABERTO')return currentPlantao;
  const ctx=autoFollowCurrentShift?await resolveOperationalShiftContext():currentScaleContext();
  currentPlantao=await ensureOperationalPlantao(ctx.date,ctx.turno,ctx.ala||alaForDate(ctx.date));
  syncDateAndAla(ctx.date,currentPlantao.turno||ctx.turno);
  return currentPlantao;
}
const BOOK_SERVICE_CHIEF='MAJ BAZÍLIO';

async function loadBookData(){
  await ensureProfessionals();
  if(!currentPlantao)await ensurePlantaoForBook();
  const plantao=currentPlantao;
  const ala=plantao.ala||alaForDate(plantao.data_plantao);
  const turno=normalizeTurno(plantao.turno||operationalShiftContext().turno);
  const fixedReference=activeScaleReference();
  const [bm,di,fi,fd]=await Promise.all([
    supabase.from('livro_plantao').select('*').eq('plantao_id',plantao.id).maybeSingle(),
    supabase.from('escala_interna_plantao').select('*').eq('plantao_id',plantao.id).eq('status','ATIVO').order('ordem'),
    supabase.from('escala_fixa_interna_anapolis').select('*').eq('ala',ala).eq('turno',turno).eq('ativo',true).order('ordem'),
    supabase.from('escala_fixa_anapolis').select('*').eq('ala',fixedReference.ala).eq('turno',fixedReference.turno).eq('ativo',true).order('ordem')
  ]);
  if(bm.error)throw bm.error;if(di.error)throw di.error;if(fi.error)throw fi.error;if(fd.error)throw fd.error;
  if(currentPlantao?.id!==plantao.id)return;
  bookMeta=bm.data||null;internalScaleRows=di.data||[];fixedInternalRows=fi.data||[];bookDriverFixedRows=fd.data||[];

  // A escala fixa é apenas referência visual. A equipe ativa nasce somente após clique/confirmacão do operador.
  if(isOperator()&&norm(plantao.status)==='ABERTO')await ensureAutomaticBookNumber(plantao.id);
}
async function ensureInternalScaleFromFixed(){
  if(!currentPlantao||!fixedInternalRows.length)return;
  const existingCodes=new Set(internalScaleRows.map(x=>x.codigo_posicao));
  const inserts=[];
  for(const fixed of fixedInternalRows){
    if(existingCodes.has(fixed.codigo_posicao))continue;
    const resolved=fixed.profissional_id
      ? professionals.find(p=>p.id===fixed.profissional_id)
      : findProfessionalByReference(fixed.nome_referencia);
    inserts.push({
      plantao_id:currentPlantao.id,
      escala_fixa_id:fixed.id,
      setor:fixed.setor,
      codigo_posicao:fixed.codigo_posicao,
      funcao:fixed.funcao,
      profissional_id:resolved?.id||fixed.profissional_id||null,
      nome_snapshot:resolved?.nome_completo||fixed.nome_referencia||null,
      titular_profissional_id:resolved?.id||fixed.profissional_id||null,
      titular_nome_snapshot:fixed.nome_referencia||resolved?.nome_completo||null,
      tipo_alteracao:'ESCALADO',
      status:'ATIVO',
      ordem:fixed.ordem,
      atualizado_em:new Date().toISOString()
    });
  }
  if(!inserts.length)return;
  const {error}=await supabase.from('escala_interna_plantao').upsert(inserts,{onConflict:'plantao_id,codigo_posicao'});
  if(error)throw error;
  const {data,error:reloadError}=await supabase.from('escala_interna_plantao')
    .select('*').eq('plantao_id',currentPlantao.id).eq('status','ATIVO').order('ordem');
  if(reloadError)throw reloadError;
  internalScaleRows=data||[];
}
async function ensureAutomaticBookNumber(plantaoId){
  if(!plantaoId||currentPlantao?.id!==plantaoId)return;
  if(bookMeta?.plantao_id===plantaoId&&bookMeta.parte_diaria)return;

  const {data,error}=await supabase.rpc('garantir_livro_parte_diaria',{p_plantao_id:plantaoId});
  if(error)throw error;
  if(currentPlantao?.id===plantaoId&&data)bookMeta=data;
}
function internalRow(code){return internalScaleRows.find(x=>x.codigo_posicao===code)||null}
function fixedInternalRow(code){return fixedInternalRows.find(x=>x.codigo_posicao===code)||null}
function professionalNameById(id){const p=professionals.find(x=>x.id===id);return p?displayName(p):''}
function internalTitularName(code){
  const fixed=fixedInternalRow(code);
  return fixed?fixedReferenceName(fixed):'';
}
function internalDisplayNameByCode(code){
  const row=internalRow(code),fixed=fixedInternalRow(code),status=internalStatusValue(row,fixed);
  if(status==='AUSENTE')return 'AUSENTE';
  if(status==='VAGO')return '------';
  if(status==='PERMUTA'){
    return professionalNameById(row?.profissional_id)||row?.nome_snapshot||'------';
  }
  return professionalNameById(row?.profissional_id)||row?.nome_snapshot||
    (fixed?fixedReferenceName(fixed):'------');
}
function internalDisplayName(row){
  if(!row)return '------';
  if(norm(row.tipo_alteracao)==='AUSENTE')return 'AUSENTE';
  if(norm(row.tipo_alteracao)==='VAGO')return '------';
  return professionalNameById(row.profissional_id)||row.nome_snapshot||'------';
}
function bookDriverName(code,index=0){
  if(code==='MOTOLANCIA'){
    const v=vehicles.find(x=>isAnapolisVehicle(x)&&vehicleType(x).includes('MOTO'));
    const mem=v?vehicleMembers(v).filter(m=>['driver','moto'].includes(teamRoleKey(m))):[];
    return mem[index]?displayName(mem[index].profissionais):'------';
  }
  const v=vehicleByCode(code);
  if(!v||!isAnapolisVehicle(v))return '------';
  const m=vehicleMembers(v).find(x=>teamRoleKey(x)==='driver');
  if(m)return displayName(m.profissionais);
  const reference=bookDriverFixedRows.find(row=>vehicleByCode(row.codigo_viatura)?.id===v.id);
  const linked=reference?.profissional_id?linkedRotationDriver(reference):null;
  const type=vehicleType(v).includes('USA')?'USA':'USB';
  if(linked&&driverRotationAllowsMember(linked,type)){
    return (professionalNameById(linked.profissional_id)||linked.nome_snapshot||'------')+' (REVEZAMENTO)';
  }
  const q=priorityPeopleForRole('driver',type,{rotationOnly:true});
  return q.length?'REVEZAMENTO':'------';
}
function monthNamePt(dateIso){
  return new Intl.DateTimeFormat('pt-BR',{month:'long',timeZone:'UTC'}).format(new Date(dateIso+'T12:00:00Z')).toUpperCase();
}
const INTERNAL_BOOK_STATUS={
  VAGO:{style:'vacant',label:'NÃO ESCALADO'},
  ESCALADO:{style:'fixed',label:'ESCALADO'},
  AUSENTE:{style:'absent',label:'AUSENTE'},
  PERMUTA:{style:'permuta',label:'PERMUTA'}
};
/* v59z4: o operador escolhe qual rádio faz o 1º e o 2º horário.
   A escolha fica na observação da linha do plantão ([HORARIO:1]/[HORARIO:2]).
   Sem marca: RADIO 01 = 1º, RADIO 02 = 2º (como sempre foi). */
const RADIO_CODES=['RADIO-01','RADIO-02'];
function radioHorarioOf(code,rows=internalScaleRows){
  const row=(rows||[]).find(x=>x.codigo_posicao===code&&norm(x.status||'ATIVO')==='ATIVO');
  const m=/\[HORARIO:([12])\]/.exec(row?.observacao||'');
  if(m)return Number(m[1]);
  const other=RADIO_CODES.find(c=>c!==code);
  const om=/\[HORARIO:([12])\]/.exec((rows||[]).find(x=>x.codigo_posicao===other&&norm(x.status||'ATIVO')==='ATIVO')?.observacao||'');
  if(om)return 3-Number(om[1]);
  return code==='RADIO-02'?2:1;
}
function radioCodeForHorario(h,rows=internalScaleRows){
  return RADIO_CODES.find(c=>radioHorarioOf(c,rows)===h)||(h===1?'RADIO-01':'RADIO-02');
}
function radioHorarioPickerHtml(code){
  const h=radioHorarioOf(code);
  const btn=n=>'<button type="button" class="'+(h===n?'active h'+n:'')+'" data-radio-horario="'+code+'" data-h="'+n+'">'+n+'º HORÁRIO</button>';
  return '<div class="radio-horario-pick h'+h+'"><span>QUEM FAZ:</span>'+btn(1)+btn(2)+
    '<small>'+(h===1?'Abre o plantão':'Fecha e salva o livro')+'</small></div>';
}
async function setRadioHorario(code,h){
  if(radioHorarioOf(code)===h)return;
  if(!canEditOpenShift())return alert('Reabra o plantão para mudar o horário do rádio.');
  await ensurePlantaoForBook();
  const rows=RADIO_CODES.map(c=>internalRow(c));
  if(rows.some(r=>!r?.id))return alert('Escale os dois rádios antes de escolher os horários.');
  const now=new Date().toISOString();
  for(const r of rows){
    const nh=r.codigo_posicao===code?h:3-h;
    const obs=(String(r.observacao||'').replace(/\s*\[HORARIO:[12]\]/g,'').trim()+' [HORARIO:'+nh+']').trim();
    const {error}=await supabase.from('escala_interna_plantao').update({observacao:obs,atualizado_em:now}).eq('id',r.id);
    if(error)return alert('Não foi possível salvar o horário do rádio: '+error.message);
  }
  await loadBookData();
  await syncBookScaleMetadata();
  renderInternalEditors();renderBook();
}
document.addEventListener('click',e=>{
  const b=e.target.closest?.('[data-radio-horario]');
  if(!b)return;
  e.preventDefault();
  setRadioHorario(b.dataset.radioHorario,Number(b.dataset.h)).catch(err=>alert(err.message||err));
});
// Posição que ainda falta definir. EXTRA sem titular previsto não conta como pendência.
function internalSlotPending(slot){
  const fixed=fixedInternalRow(slot.code);
  return isOpenShift(currentPlantao)&&bookMeta?.plantao_id===currentPlantao?.id&&
    internalStatusValue(internalRow(slot.code),fixed)==='VAGO'&&(!!fixed||!/EXTRA/.test(slot.code+' '+slot.label));
}
function renderInternalPendingAlert(){
  const btn=document.querySelector('[data-team-scope="internal"]');if(!btn)return;
  const n=BOOK_INTERNAL_SLOTS.filter(internalSlotPending).length;
  btn.classList.toggle('needs-crew',n>0);
  btn.innerHTML='SERVIÇO INTERNO'+(n?' <span class="scope-alert">'+n+' NÃO ESCALADO'+(n===1?'':'S')+'</span>':'');
}
function internalSlotHtml(slot,bookLayout=false){
  const row=internalRow(slot.code),fixed=fixedInternalRow(slot.code);
  const titular=fixed?fixedReferenceName(fixed):'SEM TITULAR PREVISTO';
  const status=internalStatusValue(row,fixed);
  const substitute=status==='PERMUTA'?(professionalNameById(row?.profissional_id)||row?.nome_snapshot||''):'';
  const statusClass=status.toLowerCase();
  const badge=INTERNAL_BOOK_STATUS[status];
  const onDuty=['ESCALADO','PERMUTA'].includes(status)
    ? professionalNameById(row?.profissional_id)||row?.nome_snapshot||(status==='ESCALADO'?titular:'—')
    : '—';
  // v59z3: rádio mostra de qual horário é (1º abre, 2º fecha e salva o livro).
  const horarioTag=slot.funcao==='RADIO'?radioHorarioPickerHtml(slot.code):'';
  const header=(bookLayout
    ? '<div class="express-driver-top"><div class="express-vtr">'+esc(slot.label)+'</div>'+
      '<span class="express-row-badge '+badge.style+'" data-int-badge>'+badge.label+'</span></div>'+
      '<div class="express-person-line"><span class="express-fixed-label">Titular</span><strong class="express-fixed-name">'+
        esc(professionalNameById(fixed?.profissional_id)||titular)+'</strong></div>'+
      '<div class="express-person-line"><span class="express-current-label">Em serviço</span><strong class="express-current-name">'+
        esc(onDuty)+'</strong></div>'
    : '<div class="internal-slot-head"><b>'+esc(slot.label)+'</b><span>'+esc(slot.funcao)+'</span></div>'+
      (fixed?'<div class="internal-fixed-label">TITULAR</div>':'')+
      '<div class="internal-fixed-name '+(!fixed?'internal-empty-fixed':'')+'">'+esc(titular)+'</div>');
  const headerHtml=horarioTag+header;
  return '<div class="internal-slot '+slot.funcao.toLowerCase()+' status-'+statusClass+(substitute?' is-scaled':'')+(internalSlotPending(slot)?' needs-crew':'')+
    (bookLayout?' express-driver-card '+badge.style:'')+'" data-internal-slot="'+slot.code+'">'+
    headerHtml+
    '<input type="hidden" data-int-type="'+slot.code+'" value="'+status+'">'+
    '<input type="hidden" data-int-id="'+slot.code+'" value="'+esc(row?.profissional_id||'')+'">'+
    '<div class="internal-status-actions'+(bookLayout?' express-driver-actions':'')+'">'+
      '<button title="'+(status==='ESCALADO'?'Clique novamente para desescalar':'Clique para escalar')+'" type="button" class="escalado '+(status==='ESCALADO'?'active':'')+'" data-int-status="'+slot.code+'" data-value="ESCALADO">'+(status==='ESCALADO'?'✓ ESCALADO':'✓ ESCALAR')+'</button>'+
      '<button type="button" class="ausente '+(status==='AUSENTE'?'active':'')+'" data-int-status="'+slot.code+'" data-value="AUSENTE">✕ AUSENTE</button>'+
      '<button type="button" class="permuta '+(status==='PERMUTA'?'active':'')+'" data-int-status="'+slot.code+'" data-value="PERMUTA">⇄ PERMUTA</button>'+
    '</div>'+
    '<div class="internal-permuta-box '+(status==='PERMUTA'||(status==='ESCALADO'&&!fixed)?'show':'')+'" data-int-permuta="'+slot.code+'">'+
      '<label>'+(fixed?'QUEM ESTÁ NO LUGAR DE '+esc(titular):'QUEM VAI NESTA POSIÇÃO')+'</label>'+
      '<div class="autocomplete-shell"><input data-int-search="'+slot.code+'" autocomplete="off" placeholder="Digite o nome" value="'+esc(substitute||(status==='ESCALADO'&&!fixed?professionalNameById(row?.profissional_id)||row?.nome_snapshot||'':''))+'"><div class="autocomplete-results" data-int-results="'+slot.code+'"></div></div>'+
      '<div class="internal-permuta-selected">'+(substitute?'Substituto: '+esc(substitute):!fixed&&status==='ESCALADO'?'Escolhido: '+esc(professionalNameById(row?.profissional_id)||row?.nome_snapshot||''):fixed?'Selecione o substituto para registrar a permuta.':'Digite e escolha o nome.')+'</div>'+
    '</div>'+
    (bookLayout?'':'<div class="internal-card-footer"><small>Situação: <b>'+status+'</b> • salva sozinho</small></div>')+
  '</div>';
}
function renderInternalEditorTo(selector){
  const el=$(selector);if(!el)return;
  const bookLayout=selector==='#internalScaleEditor';
  const groups=[
    {key:'sanitarias',title:'AMBULÂNCIAS SANITÁRIAS',sub:'S 01, S 02 e posições extras',filter:s=>s.funcao==='SANITARIA'},
    {key:'radio',title:'RÁDIO-OPERADORES',sub:'1º e 2º horários do rádio',filter:s=>s.funcao==='RADIO'},
    {key:'tarm',title:'TARMs',sub:'Equipe de atendimento e regulação da central',filter:s=>s.funcao==='TARM'},
    {key:'lavadores',title:'LAVADORES',sub:'Equipe de higienização e apoio operacional',filter:s=>s.funcao==='LAVADOR'}
  ];
  el.innerHTML=groups.map(g=>{
    const slots=BOOK_INTERNAL_SLOTS.filter(g.filter);
    const defined=slots.filter(s=>{
      const row=internalRow(s.code),fixed=fixedInternalRow(s.code),status=internalStatusValue(row,fixed);
      return status!=='VAGO';
    }).length;
    return '<section class="internal-section-group '+g.key+'">'+
      '<div class="internal-section-head"><div><h3>'+g.title+'</h3><p>'+g.sub+'</p></div><span class="internal-section-count'+(slots.some(internalSlotPending)?' is-alert':'')+'">'+defined+'/'+slots.length+' definidos</span></div>'+
      '<div class="internal-section-body">'+slots.map(slot=>internalSlotHtml(slot,bookLayout)).join('')+'</div>'+
    '</section>';
  }).join('');
  el.querySelectorAll('[data-int-status]').forEach(b=>b.onclick=()=>{
    const code=b.dataset.intStatus,card=el.querySelector('[data-internal-slot="'+code+'"]');
    const typeEl=card.querySelector('[data-int-type="'+code+'"]');
    let value=b.dataset.value;
    if(value==='ESCALADO'&&typeEl.value==='ESCALADO')value='VAGO';
    typeEl.value=value;
    const noTitular=!fixedInternalRow(code);
    card.querySelectorAll('[data-int-status="'+code+'"]').forEach(x=>x.classList.toggle('active',value!=='VAGO'&&x.dataset.value===value));
    card.querySelector('[data-int-permuta="'+code+'"]').classList.toggle('show',value==='PERMUTA'||(value==='ESCALADO'&&noTitular));
    card.classList.remove('status-escalado','status-ausente','status-permuta','status-vago','needs-crew','is-scaled');
    card.classList.add('status-'+value.toLowerCase());
    const badge=card.querySelector('[data-int-badge]');
    if(badge){
      const styles=Object.values(INTERNAL_BOOK_STATUS).map(status=>status.style);
      const selected=INTERNAL_BOOK_STATUS[value];
      card.classList.remove(...styles);
      card.classList.add(selected.style);
      badge.classList.remove(...styles);
      badge.classList.add(selected.style);
      badge.textContent='SALVANDO…';
      badge.title=selected.label;
    }
    const footer=card.querySelector('.internal-card-footer small');
    if(footer)footer.innerHTML='Situação atual: <b>'+value+'</b>';
    if(value!=='PERMUTA'&&!(value==='ESCALADO'&&noTitular)){
      card.querySelector('[data-int-id="'+code+'"]').value='';
      const search=card.querySelector('[data-int-search="'+code+'"]');if(search)search.value='';
    }
    markInternalDirty(el);
  });
  el.querySelectorAll('[data-int-search]').forEach(inp=>inp.oninput=()=>{unsavedInternalScale=true;internalAutocomplete(inp.dataset.intSearch,inp.value,el)});
}
function renderInternalEditors(){
  const scaleCtx=currentScaleContext();
  if($('#internalAlaTurnoBadge'))$('#internalAlaTurnoBadge').textContent='ALA '+scaleCtx.ala+' • '+scaleCtx.turno;
  renderInternalEditorTo('#teamInternalEditor');
  renderInternalEditorTo('#internalScaleEditor');
  renderInternalPendingAlert();
}
function internalAutocomplete(code,q,root=document){
  const box=root.querySelector('[data-int-results="'+code+'"]'),n=norm(q);
  if(!box)return;
  const hidden=root.querySelector('[data-int-id="'+code+'"]');
  if(hidden)hidden.value='';
  if(!n)return hideSuggestions(box);
  const list=rankPeople(professionals.filter(p=>searchMatches(p,n)),n,p=>professionalCanFillSlot(p,code)?30:0).slice(0,15);
  if(!list.length&&retryEmptySearch(box,()=>{const i=root.querySelector('[data-int-search="'+code+'"]');if(i&&norm(i.value)===n)internalAutocomplete(code,i.value,root);}))return;
  const input=root.querySelector('[data-int-search="'+code+'"]'),idEl=root.querySelector('[data-int-id="'+code+'"]');
  box.innerHTML=list.length
    ? list.map(p=>'<button type="button" class="autocomplete-result" data-int-prof="'+p.id+'"><b>'+esc(professionalLabel(p,'other'))+'</b>'+regionalPersonTag(p)+'<small>'+esc(professionalFunctions(p).join(' / '))+'</small></button>').join('')
    : '<div class="autocomplete-empty">Nenhum profissional encontrado.</div><button type="button" class="autocomplete-register" data-register-new="1">+ CADASTRAR NOVO PROFISSIONAL</button>';
  box.classList.add('show');
  if(list.length)markFirstSuggestion(box);
  box.querySelectorAll('[data-int-prof]').forEach(b=>b.onclick=()=>{
    const p=professionals.find(x=>x.id===b.dataset.intProf);
    if(!p)return;
    input.value=professionalLabel(p,'other');if(idEl)idEl.value=p.id;box.classList.remove('show');
    const selected=input.closest('.internal-permuta-box')?.querySelector('.internal-permuta-selected');
    if(selected)selected.textContent=(fixedInternalRow(code)?'Substituto: ':'Escolhido: ')+displayName(p);
    markInternalDirty(root.id?root:root.closest?.('[id]'));
  });
  const add=box.querySelector('[data-register-new]');
  if(add)add.onclick=()=>openQuickRegistration(input.value,'other',input,idEl);
}
function buildInternalPayloadFromCard(slot,root){
  const fixed=fixedInternalRow(slot.code);
  const card=root.querySelector('[data-internal-slot="'+slot.code+'"]');
  if(!card)return null;
  const type=card.querySelector('[data-int-type="'+slot.code+'"]')?.value||'VAGO';
  let proId=card.querySelector('[data-int-id="'+slot.code+'"]')?.value||null;
  let snapshot=null;
  if(type==='ESCALADO'&&!fixed){
    if(!proId)throw new Error('Digite o nome de quem vai em '+slot.label+'.');
    snapshot=professionals.find(x=>x.id===proId)?.nome_completo||null;
    if(!snapshot)throw new Error('Profissional inválido em '+slot.label+'.');
  }else if(type==='ESCALADO'){
    const fixedPro=fixed?.profissional_id?professionals.find(x=>x.id===fixed.profissional_id):findProfessionalByReference(fixed?.nome_referencia);
    proId=fixedPro?.id||fixed?.profissional_id||null;
    snapshot=fixedPro?.nome_completo||fixed?.nome_referencia||null;
    if(!proId&&!snapshot)throw new Error('Não foi possível localizar o titular de '+slot.label+'.');
  }
  if(type==='PERMUTA'){
    if(!proId)throw new Error('Selecione quem está substituindo '+(fixed?.nome_referencia||'o titular')+' em '+slot.label+'.');
    snapshot=professionals.find(x=>x.id===proId)?.nome_completo||null;
    if(!snapshot)throw new Error('Substituto inválido em '+slot.label+'.');
  }
  if(type==='AUSENTE'||type==='VAGO'){proId=null;snapshot=null}
  const titularPro=fixed?.profissional_id?professionals.find(x=>x.id===fixed.profissional_id):findProfessionalByReference(fixed?.nome_referencia);
  return {
    plantao_id:currentPlantao.id,
    escala_fixa_id:fixed?.id||null,
    setor:slot.setor,codigo_posicao:slot.code,funcao:slot.funcao,
    profissional_id:proId,nome_snapshot:snapshot,
    titular_profissional_id:titularPro?.id||fixed?.profissional_id||null,
    titular_nome_snapshot:fixed?.nome_referencia||titularPro?.nome_completo||null,
    tipo_alteracao:type,status:'ATIVO',ordem:slot.order,
    atualizado_em:new Date().toISOString()
  };
}
async function confirmInternalTeam(...args){
  return offline.userAction('Confirmar serviço interno',()=>confirmInternalTeamLocal(...args));
}
async function confirmInternalTeamLocal(rootSelector='#teamInternalEditor',{auto=false}={}){
  if(!canEditOpenShift())return;
  await ensurePlantaoForBook();
  await ensureProfessionals();
  const root=$(rootSelector);
  if(!root)return;
  const btn=rootSelector==='#internalScaleEditor'?$('#confirmInternalBookBtn'):$('#confirmInternalBtn');
  if(btn&&!auto){btn.disabled=true;btn.textContent='CONFIRMANDO...'}
  let incomplete=0;
  try{
    const payloads=BOOK_INTERNAL_SLOTS.map(slot=>{
      if(!auto)return buildInternalPayloadFromCard(slot,root);
      try{return buildInternalPayloadFromCard(slot,root)}catch{incomplete++;return null}
    }).filter(Boolean);
    if(!payloads.length)throw new Error('Nenhuma posição interna encontrada para confirmar.');
    const {error}=await supabase.from('escala_interna_plantao').upsert(payloads,{onConflict:'plantao_id,codigo_posicao'});
    if(error)throw error;

    const now=new Date().toISOString();
    const confirmedBy=profile?.nome||session?.user?.email||'OPERADOR';
    const pr=await supabase.from('plantoes').update({
      escala_interna_confirmada_em:now,
      escala_interna_confirmada_por:confirmedBy
    }).eq('id',currentPlantao.id);
    if(pr.error)throw pr.error;
    currentPlantao={...currentPlantao,escala_interna_confirmada_em:now,escala_interna_confirmada_por:confirmedBy};

    await loadBookData();
    await syncBookScaleMetadata();
    if(incomplete){
      // Ainda falta escolher um nome: não apagar o que está sendo digitado.
      const other=rootSelector==='#internalScaleEditor'?'#teamInternalEditor':'#internalScaleEditor';
      renderInternalEditorTo(other);
      unsavedInternalScale=true;
    }else{
      clearInternalDirty();
      renderInternalEditors();
    }
    renderBook();
    renderScaleConfirmationStates();
    setSync('Equipe interna salva • LIVRO atualizado');
  }catch(e){
    if(auto)console.warn('Salvamento automático do serviço interno',e);
    alert('Não foi possível salvar a equipe interna: '+(e.message||e));
  }finally{
    if(btn&&!auto){btn.disabled=false;btn.textContent='CONFIRMAR EQUIPE INTERNA'}
  }
}
function confirmedInternalRow(code){
  const row=internalRow(code);
  if(!row)return null;
  const status=internalStatusValue(row,fixedInternalRow(code));
  return ['ESCALADO','PERMUTA'].includes(status)?row:null;
}
async function syncBookScaleMetadata(){
  const plantao=currentPlantao;
  if(!plantao)return;
  if(bookMeta?.plantao_id!==plantao.id)await loadBookData();
  if(currentPlantao?.id!==plantao.id||bookMeta?.plantao_id!==plantao.id)return;
  const c1=radioCodeForHorario(1),c2=radioCodeForHorario(2);
  const r1=confirmedInternalRow(c1);
  const r2=confirmedInternalRow(c2);
  const payload={
    chefe_servico:BOOK_SERVICE_CHIEF,
    radio_1_profissional_id:r1?.profissional_id||null,
    radio_1_nome_snapshot:r1?internalDisplayNameByCode(c1):null,
    radio_2_profissional_id:r2?.profissional_id||null,
    radio_2_nome_snapshot:r2?internalDisplayNameByCode(c2):null,
    atualizado_por:profile?.nome||session?.user?.email||null,
    atualizado_em:new Date().toISOString()
  };
  const {data,error}=await supabase.from('livro_plantao').update(payload)
    .eq('plantao_id',plantao.id).select().single();
  if(error)throw error;
  if(currentPlantao?.id===plantao.id)bookMeta=data;
}
async function refreshBookProjection(){
  if(!currentPlantao)return;
  await loadBookData();
  await syncBookScaleMetadata();
  if($('#book')?.classList.contains('active'))renderBook();
}
async function saveInternalSlot(...args){
  return offline.userAction('Salvar posição do serviço interno',()=>saveInternalSlotLocal(...args));
}
async function saveInternalSlotLocal(code,root=document){
  if(!canEditOpenShift())return;
  await ensurePlantaoForBook();
  const slot=BOOK_INTERNAL_SLOTS.find(x=>x.code===code),fixed=fixedInternalRow(code);
  const type=root.querySelector('[data-int-type="'+code+'"]')?.value||'ESCALADO';
  let proId=root.querySelector('[data-int-id="'+code+'"]')?.value||null;
  let snapshot=null;
  if(type==='ESCALADO'){
    const fixedPro=fixed?.profissional_id?professionals.find(x=>x.id===fixed.profissional_id):findProfessionalByReference(fixed?.nome_referencia);
    proId=fixedPro?.id||fixed?.profissional_id||null;
    snapshot=fixedPro?.nome_completo||fixed?.nome_referencia||null;
  }
  if(type==='PERMUTA'){
    if(!proId)return alert('Selecione quem está substituindo '+(fixed?.nome_referencia||'o titular')+'.');
    snapshot=professionals.find(x=>x.id===proId)?.nome_completo||null;
  }
  if(type==='AUSENTE'||type==='VAGO'){proId=null;snapshot=null}
  const titularPro=fixed?.profissional_id?professionals.find(x=>x.id===fixed.profissional_id):findProfessionalByReference(fixed?.nome_referencia);
  const payload={
    plantao_id:currentPlantao.id,escala_fixa_id:fixed?.id||null,setor:slot.setor,codigo_posicao:slot.code,funcao:slot.funcao,
    profissional_id:proId,nome_snapshot:snapshot,titular_profissional_id:titularPro?.id||fixed?.profissional_id||null,
    titular_nome_snapshot:fixed?.nome_referencia||titularPro?.nome_completo||null,tipo_alteracao:type,status:'ATIVO',ordem:slot.order,atualizado_em:new Date().toISOString()
  };
  const {error}=await supabase.from('escala_interna_plantao').upsert(payload,{onConflict:'plantao_id,codigo_posicao'});
  if(error)return alert(error.message);
  await loadBookData();
  await syncBookScaleMetadata();
  renderInternalEditors();renderBook();
}
function collectPermutas(){
  const out=[];
  const registrados=new Set();
  activeTeamRows().forEach(m=>{
    const titularId=m.titular_profissional_id;
    if(m.viatura_id&&!isAnapolisVehicle(vehicleById(m.viatura_id)))return;
    if(teamRoleKey(m)!=='driver'||norm(m.tipo_alteracao_escala)!=='PERMUTA'||
      !titularId||titularId===m.profissional_id||isServingInShift(titularId)||registrados.has(titularId))return;
    const titular=professionalNameById(titularId)||m.nome_titular_escala;
    const substituto=professionalNameById(m.profissional_id)||m.nome_snapshot;
    if(!titular||!substituto)return;
    registrados.add(titularId);
    out.push({funcao:'CONDUTOR',substituto,substituido:titular});
  });
  internalScaleRows.filter(r=>norm(r.status)==='ATIVO'&&norm(r.tipo_alteracao)==='PERMUTA'&&permutaIsReal(r)&&
    !(r.titular_profissional_id&&(registrados.has(r.titular_profissional_id)||isServingInShift(r.titular_profissional_id)))).forEach(r=>out.push({
    funcao:r.funcao==='SANITARIA'?'SANITARIA':r.funcao,
    substituto:professionalNameById(r.profissional_id)||r.nome_snapshot||'—',
    substituido:professionalNameById(r.titular_profissional_id)||r.titular_nome_snapshot||'—'
  }));
  return out;
}
/* v60f: permuta cujo titular não tem cadastro (ex.: RODRIGO SPINDOLA ROSA no rádio) fica só com o nome
   (titular_profissional_id nulo). Antes era descartada no Livro e nos PDFs. A chave passa a ser o id ou o nome. */
function permutaTitularKey(m){
  if(m?.titular_profissional_id)return 'ID:'+m.titular_profissional_id;
  const n=norm(m?.titular_nome_snapshot||m?.nome_titular_escala||'');
  return n?'NOME:'+n:'';
}
function permutaIsReal(m){
  const key=permutaTitularKey(m);
  if(!key)return false;
  if(m.titular_profissional_id)return m.titular_profissional_id!==m.profissional_id;
  const sub=norm(professionalNameById(m.profissional_id)||m.nome_snapshot||'');
  return !!(m.profissional_id||sub)&&sub!==key.slice(5);
}
function renderBook(){
  if(!$('#bookDocument'))return;
  const date=currentPlantao?.data_plantao||selectedDate(),ala=currentPlantao?.ala||alaForDate(date),turno=normalizeTurno(currentPlantao?.turno||operationalShiftContext().turno);
  const observations=$('#bookObs');
  const plantaoId=currentPlantao?.id||'';
  if(observations){
    if(observations.dataset.plantaoId!==plantaoId)unsavedBook=false;
    observations.dataset.plantaoId=plantaoId;
    if(!unsavedBook)observations.value=bookMeta?.plantao_id===plantaoId?bookMeta.observacoes||'':'';
  }
  $('#bookAlaTurno').textContent='ALA '+ala+' '+turno;
  $('#bookPartePreview').textContent=bookMeta?.parte_diaria||'—';
  $('#bookAnoPreview').textContent=bookMeta?.ano||date.slice(0,4);
  $('#bookDayPreview').textContent=String(Number(date.slice(8,10)));
  $('#bookMonthPreview').textContent=monthNamePt(date);
  $('#bookChefePreview').textContent=BOOK_SERVICE_CHIEF;

  $('#bookRadio1').textContent=internalDisplayNameByCode(radioCodeForHorario(1));
  $('#bookRadio2').textContent=internalDisplayNameByCode(radioCodeForHorario(2));

  const driverRows=[
    ['MOTOLANCIA',bookDriverName('MOTOLANCIA',0)],['MOTOLANCIA',bookDriverName('MOTOLANCIA',1)],
    ['USA 01',bookDriverName('USA01')],['USA 02',bookDriverName('USA02')],['USA 06',bookDriverName('USA06')],
    ['USB 01',bookDriverName('USB01')],['USB 02',bookDriverName('USB02')],['USB 03',bookDriverName('USB03')],
    ['USB 04',bookDriverName('USB04')],['USB 05',bookDriverName('USB05')],['USB 06',bookDriverName('USB06')],
    ['',''],['AMB - S1',internalDisplayNameByCode('AMB-S1')],['AMB - S2',internalDisplayNameByCode('AMB-S2')],
    ['AMB - 03 EXTRA',internalDisplayNameByCode('AMB-03-EXTRA')],['AMB - S4 EXTRA',internalDisplayNameByCode('AMB-S4-EXTRA')]
  ];
  $('#bookDriversBody').innerHTML=driverRows.map(r=>'<tr><td>'+esc(r[0])+'</td><td>'+esc(r[1])+'</td></tr>').join('');

  const central=BOOK_INTERNAL_SLOTS.filter(x=>x.setor==='CENTRAL');
  // v59z5: as linhas do rádio saem por horário (quem o operador marcou no 1º/2º).
  $('#bookInternalBody').innerHTML=central.map(s=>{
    const h=s.code==='RADIO-01'?1:s.code==='RADIO-02'?2:0;
    const code=h?radioCodeForHorario(h):s.code;
    return '<tr><td>'+esc(h?'RADIO '+h+'º HORÁRIO':s.label)+'</td><td>'+esc(internalDisplayNameByCode(code))+'</td></tr>';
  }).join('');

  const perm=collectPermutas(),template=['CONDUTOR','CONDUTOR','RADIO','RADIO','SANITARIA','SANITARIA','LAVADOR','LAVADOR'];
  const used=new Set();
  const rows=template.map(fn=>{
    const idx=perm.findIndex((p,i)=>!used.has(i)&&norm(p.funcao)===norm(fn));
    if(idx>=0){used.add(idx);return perm[idx]}
    return {funcao:fn,substituto:'',substituido:''};
  });
  perm.forEach((p,i)=>{if(!used.has(i))rows.push(p)});
  $('#bookPermutasBody').innerHTML=rows.map(p=>'<tr><th>'+esc(p.funcao)+'</th><td>'+esc(p.substituto)+'</td><td>'+esc(p.substituido)+'</td></tr>').join('');
  $('#bookObsPreview').textContent=[bookMeta?.observacoes||'',bookUnlistedDriverLine()].filter(Boolean).join('\n');
}
async function saveBook(...args){
  return offline.userAction('Salvar Livro do plantão',()=>saveBookLocal(...args));
}
async function saveBookLocal(){
  if(!canEditOpenShift())return;
  const button=$('#saveBookBtn');
  if(button.disabled)return;
  const observations=$('#bookObs');
  const draft=observations.value;
  button.disabled=true;
  try{
    const plantao=await ensurePlantaoForBook();
    if(bookMeta?.plantao_id!==plantao.id)await loadBookData();
    if(currentPlantao?.id!==plantao.id)throw new Error('O plantão mudou. Confira o Livro antes de salvar.');
    if(bookMeta?.plantao_id!==plantao.id)throw new Error('O Livro deste plantão não está disponível para edição.');

    const {data,error}=await supabase.from('livro_plantao').update({
      observacoes:draft.trim()||null,
      chefe_servico:BOOK_SERVICE_CHIEF,
      atualizado_por:profile?.nome||null,
      atualizado_em:new Date().toISOString()
    }).eq('plantao_id',plantao.id).select().single();
    if(error)throw error;
    if(currentPlantao?.id!==plantao.id)return;
    bookMeta=data;
    unsavedBook=observations.value!==draft;
    renderBook();
    setSync('Livro salvo.');
  }catch(error){
    alert('Não foi possível salvar o Livro: '+(error.message||error));
  }finally{
    button.disabled=false;
  }
}

/* Prévia do repasse: exibe quem está realmente empenhado na ocorrência.
   Não presume dobra de plantão nem muda a escala do próximo turno. */
function handoffIncomingIds(shift){
  return [...new Set((shift?.repasse_plantao?.incoming?.occurrence_ids||[]).filter(id=>typeof id==='string'))];
}
function nextManualShiftContext(old){
  if(TESTE_MESMO_TURNO)return {date:old.data_plantao||old.date,turno:normalizeTurno(old.turno),ala:old.ala||alaForDate(old.data_plantao||old.date)};
  const expected=nextShiftContext(old),clock=operationalShiftContext();
  return shiftExpectedStart(clock)>shiftExpectedStart(expected)?{...clock,ala:alaForDate(clock.date)}:expected;
}
function activeHandoffOccurrences(){
  return [...new Map([...occurrences,...externalActiveOccurrences].filter(o=>['EM OCORRENCIA','RETORNANDO'].includes(norm(o.status))).map(o=>[o.id,o])).values()];
}
function activeShiftHandoffPreview(){
  const active=activeHandoffOccurrences();
  const items=active.map(o=>{
    const v=vehicleById(o.viatura_id),crew=occurrenceMembers(o.id).map(m=>m.nome_snapshot||displayName(m.profissionais)||'Não identificado').join(' / ');
    return '<label class="shift-handoff-item"><input type="checkbox" data-handoff-occurrence="'+esc(o.id)+'"><span><strong>'+esc(v?.nome||o.viatura_snapshot||'SEM VIATURA')+' · Nº '+esc(o.numero||'—')+'</strong><small>'+esc(crew||'Equipe não registrada')+'</small></span></label>';
  }).join('');
  return '<section class="shift-handoff-review"><h3>Como começar o próximo plantão?</h3>'+
    '<small class="shift-closing-note">Nas bases descentralizadas, a equipe do diurno permanece no noturno do mesmo dia.</small>'+
    '<label class="handoff-mode"><input type="radio" name="shiftHandoffMode" value="clean" checked> Começar limpo</label>'+
    (active.length?'<label class="handoff-mode"><input type="radio" name="shiftHandoffMode" value="carry"> Manter equipes na rua ('+active.length+')</label><div data-handoff-list hidden><p>Selecione quem continuará:</p>'+items+'</div><small class="shift-closing-note">Viaturas ainda na rua continuam ocupadas, mesmo ao começar limpo.</small>':'')+'</section>';
}
function shiftClosingPending(){
  if(!isOpenShift(currentPlantao))return [];
  const pending=[];
  if(operatorNotes.pending())pending.push({key:'notes',label:'Rascunho do rádio aguardando salvar',page:'base',target:'saveOperatorNotes',action:'Ir para o rascunho'});
  for(const id of TRACKED_DRAFT_MODALS){
    if($('#'+id)?.classList.contains('show')&&modalHasUnsavedDraft(id)){
      const title=$('#'+id)?.querySelector('h2,h3')?.textContent?.trim()||'Formulário aberto';
      pending.push({key:'draft-'+id,label:title+' — alterações não salvas',draft:id,action:'Voltar ao formulário'});
    }
  }
  if(unsavedBook)pending.push({key:'book',label:'Livro com alterações não salvas',page:'book',target:'saveBookBtn',action:'Ir para salvar'});
  if(operationalNeedsConfirmation())pending.push({key:'operational',label:unsavedOperationalScale?'Escala operacional alterada, sem confirmação':'Escala operacional ainda não confirmada',page:'team',scope:'operational',target:'confirmExpressBtn',action:preparedExpressSelections().length?'Ir para confirmar':'Confirmar agora'});
  if(internalNeedsConfirmation())pending.push({key:'internal',label:unsavedInternalScale?'Serviço interno ainda salvando':'Serviço interno ainda não preenchido (rádio, TARM, sanitárias, lavadores)',page:'team',scope:'internal',target:'teamInternalEditor',action:'Ir para preencher'});
  return pending;
}
function renderShiftClosingPending(){
  const root=$('#shiftClosingPending');if(!root)return;
  const pending=shiftClosingPending();root.hidden=!pending.length;
  root.innerHTML=pending.length?'<strong>Antes de encerrar, resolva:</strong>'+pending.map(p=>'<div class="shift-pending-row"><span>'+esc(p.label)+'</span><button type="button" data-resolve-closing="'+esc(p.key)+'">'+esc(p.action)+'</button></div>').join(''):'';
  root.querySelectorAll('[data-resolve-closing]').forEach(button=>button.onclick=()=>resolveShiftClosingPending(button.dataset.resolveClosing));
}
function resolveShiftClosingPending(key){
  const item=shiftClosingPending().find(p=>p.key===key);if(!item)return;
  // v60m: escala operacional sem enfermagem pendente confirma ali mesmo, sem sair da janela.
  if(key==='operational'&&!preparedExpressSelections().length&&canEditOpenShift()){
    const btn=document.querySelector('[data-resolve-closing="operational"]');
    if(btn){btn.disabled=true;btn.textContent='Confirmando...';}
    confirmExpress().catch(e=>alert(e.message||e)).finally(()=>{renderShiftClosingPending();updateShiftTransitionButtons();});
    return;
  }
  closeModal('shiftTransitionModal');
  if(item.draft){$('#'+item.draft)?.querySelector('input,select,textarea,button')?.focus();return;}
  // Navigate to the existing fields without reloading or discarding their draft values.
  $$('.page').forEach(page=>page.classList.toggle('active',page.id===item.page));
  markActiveTab(item.page);
  if(item.page==='team'){
    $('#teamOperationalPanel')?.classList.toggle('hidden',item.scope==='internal');
    $('#teamInternalPanel')?.classList.toggle('hidden',item.scope!=='internal');
    $$('.scale-scope-btn').forEach(button=>button.classList.toggle('active',button.dataset.teamScope===item.scope));
  }
  const target=$('#'+item.target);target?.scrollIntoView({behavior:'smooth',block:'center'});target?.focus({preventScroll:true});
}
function readShiftHandoffDecision(old){
  const mode=document.querySelector('input[name="shiftHandoffMode"]:checked')?.value;
  if(!['clean','carry'].includes(mode))throw new Error('Escolha como iniciar o próximo plantão.');
  const ids=mode==='carry'?[...document.querySelectorAll('[data-handoff-occurrence]:checked')].map(e=>e.dataset.handoffOccurrence):[];
  if(mode==='carry'&&!ids.length)throw new Error('Selecione pelo menos um atendimento em continuidade.');
  const activeIds=new Set(activeHandoffOccurrences().map(o=>o.id));
  if(ids.some(id=>!activeIds.has(id)))throw new Error('Os atendimentos mudaram. Reabra a conferência.');
  return {mode,occurrence_ids:ids,pending_occurrence_ids:[...activeIds],source_shift_id:old.id,target:nextManualShiftContext(old),confirmed_at:new Date().toISOString(),confirmed_by:profile?.nome||null};
}
async function applyShiftHandoff(next,decision,{allowExisting=false}={}){
  const [tr,or,ir,rr]=await Promise.all([
    supabase.from('equipe_plantao').select('*').eq('plantao_id',next.id),
    supabase.from('ocorrencias').select('id').eq('plantao_id',next.id),
    supabase.from('escala_interna_plantao').select('id').eq('plantao_id',next.id),
    supabase.from('revezamento_plantao').select('id').eq('plantao_id',next.id)
  ]);
  if(tr.error||or.error||ir.error||rr.error)throw tr.error||or.error||ir.error||rr.error;
  if(!allowExisting&&((tr.data||[]).length||(or.data||[]).length||(ir.data||[]).length||(rr.data||[]).length||next.repasse_plantao?.incoming))throw new Error('O próximo plantão já contém registros. Nenhum dado foi apagado; confira o turno antes de continuar.');
  const ids=decision.mode==='carry'?decision.occurrence_ids:[];
  const selected=ids.length?await supabase.from('ocorrencias').select('*').in('id',ids):{data:[]};
  if(selected.error)throw selected.error;
  if(ids.some(id=>!(selected.data||[]).some(o=>o.id===id&&['EM OCORRENCIA','RETORNANDO'].includes(norm(o.status)))))throw new Error('Um atendimento selecionado já mudou de situação. Reabra o repasse.');
  const links=ids.length?await supabase.from('equipe_ocorrencia').select('*').in('ocorrencia_id',ids):{data:[]};
  if(links.error)throw links.error;
  if((selected.data||[]).some(o=>!o.viatura_id||!(links.data||[]).some(m=>m.ocorrencia_id===o.id)))throw new Error('Há atendimento sem viatura ou guarnição registrada. Corrija antes de incluir a continuidade.');
  const sourceShiftIds=[...new Set((selected.data||[]).map(o=>o.plantao_id))];
  const sourceRows=sourceShiftIds.length?await supabase.from('equipe_plantao').select('*').in('plantao_id',sourceShiftIds):{data:[]};
  if(sourceRows.error)throw sourceRows.error;
  const assigned=new Map((tr.data||[]).filter(m=>norm(m.status)==='ATIVO').map(m=>[m.profissional_id,m]));
  // Regional duty lasts 07h to 07h, including a clean Anápolis start.
  // Read saved rows so removed or replaced people are never resurrected.
  const regionalSource=await supabase.from('plantoes').select('id,data_plantao,turno').eq('id',decision.source_shift_id).maybeSingle();
  if(regionalSource.error)throw regionalSource.error;
  const regionalRows=regionalSource.data?.turno==='DIURNO'&&next.turno==='NOTURNO'&&regionalSource.data.data_plantao===next.data_plantao
    ?await supabase.from('equipe_plantao').select('*').eq('plantao_id',decision.source_shift_id).eq('status','ATIVO'):{data:[]};
  if(regionalRows.error)throw regionalRows.error;
  const regionalCarry=regionalRosterForNight(regionalSource.data,next,regionalRows.data||[],vehicles);
  for(const member of regionalCarry){
    const existing=assigned.get(member.profissional_id);
    if(existing){
      if(existing.viatura_id!==member.viatura_id||norm(existing.funcao)!==norm(member.funcao))throw new Error('Uma equipe regional já foi alterada no próximo turno. Confira antes de continuar.');
      continue;
    }
    const row={plantao_id:next.id,profissional_id:member.profissional_id,nome_snapshot:member.nome_snapshot,
      funcao:member.funcao,tipo_escala:'FIXO EM VIATURA',status:'ATIVO',viatura_id:member.viatura_id,
      viatura_snapshot:member.viatura_snapshot||vehicleById(member.viatura_id)?.nome,
      entrou_em:member.entrou_em||new Date().toISOString(),ultimo_retorno_em:member.ultimo_retorno_em||null,
      origem_escala:'REGIONAL_24H'};
    const saved=await supabase.from('equipe_plantao').insert(row).select('id').single();
    if(saved.error)throw saved.error;
    assigned.set(member.profissional_id,{...row,id:saved.data.id});
  }
  for(const o of selected.data||[]){
    // A guard also detects a conflicting status change during synchronization.
    const guard=await supabase.from('ocorrencias').update({status:o.status}).eq('id',o.id).eq('status',o.status).eq('viatura_id',o.viatura_id).select('id').maybeSingle();
    if(guard.error||!guard.data)throw guard.error||new Error('A ocorrência mudou durante o repasse.');
    for(const member of (links.data||[]).filter(m=>m.ocorrencia_id===o.id)){
      if(!member.profissional_id)throw new Error('Identifique os profissionais da ocorrência antes de continuar.');
      const existing=assigned.get(member.profissional_id);
      if(existing){if(existing.viatura_id!==o.viatura_id)throw new Error('Um profissional selecionado já está escalado em outra posição no novo turno.');continue;}
      const source=(sourceRows.data||[]).find(m=>m.plantao_id===o.plantao_id&&m.profissional_id===member.profissional_id&&norm(m.status)==='ATIVO');
      const rotation=source&&isRotationMember(source);
      const row={plantao_id:next.id,profissional_id:member.profissional_id,nome_snapshot:member.nome_snapshot,
        funcao:member.funcao,tipo_escala:rotation?source.tipo_escala:'FIXO EM VIATURA',status:'ATIVO',entrou_em:new Date().toISOString(),
        viatura_id:rotation?null:o.viatura_id,viatura_snapshot:rotation?null:(vehicleById(o.viatura_id)?.nome||o.viatura_snapshot),
        grupo_revezamento:rotation?source.grupo_revezamento:null,revezamento_tipo_viatura:rotation?source.revezamento_tipo_viatura:null,
        origem_escala:'CONTINUIDADE_PLANTAO'};
      const result=await supabase.from('equipe_plantao').insert(row).select('id').single();
      if(result.error)throw result.error;
      assigned.set(member.profissional_id,{...row,id:result.data.id,viatura_id:o.viatura_id});
    }
  }
  const incoming={source_shift_id:decision.source_shift_id,occurrence_ids:[...new Set([...(allowExisting?handoffIncomingIds(next):[]),...ids])],mode:decision.mode,confirmed_at:decision.confirmed_at,confirmed_by:decision.confirmed_by};
  const update=supabase.from('plantoes').update({repasse_plantao:{...(next.repasse_plantao||{}),incoming}}).eq('id',next.id).eq('status','ABERTO');
  if(next.repasse_plantao)update.eq('repasse_plantao',next.repasse_plantao);else update.is('repasse_plantao',null);
  const result=await update.select('id').maybeSingle();
  if(result.error||!result.data)throw result.error||new Error('O repasse foi alterado por outro operador. Atualize.');
}
/* ---------- Troca e encerramento manual de plantão ---------- */
function openShiftTransition(){
  if(!isOperator())return;
  if(!currentPlantao){
    // Primeiro plantão ou fim da escala anterior: só o operador cria a nova.
    const ctx=operationalShiftContext();
    $('#shiftTransitionTitle').textContent='Iniciar plantão';
    $('#shiftTransitionDetails').innerHTML='<p><b>Não há plantão aberto carregado.</b></p>'+
      '<p><b>Plantão a iniciar:</b> '+esc(shiftTitle(ctx))+'</p>'+
      '<p>O início depende da sua confirmação.</p>';
    $('#shiftTransitionAcknowledge').checked=false;
    $('#shiftEndOnlyBtn').classList.add('hidden');
    $('.shift-closing-more')?.classList.add('hidden');
    $('#shiftEndStartBtn').classList.add('hidden');
    $('#shiftStartOnlyBtn').classList.remove('hidden');
    $('#shiftReopenBtn').classList.add('hidden');
    ['#shiftEndOnlyBtn','#shiftEndStartBtn','#shiftStartOnlyBtn','#shiftReopenBtn']
      .forEach(id=>$(id).disabled=true);
    shiftTransitionPlantaoId=null;
    openModal('shiftTransitionModal');
    return;
  }
  const p=currentPlantao;
  const open=norm(p.status)==='ABERTO';
  const reopen=canReopenCurrentShift(p);
  const next=nextManualShiftContext(p);
  const earlyEnd=open&&Date.now()<shiftExpectedEnd(p).getTime();
  $('#shiftTransitionTitle').textContent=open?'Encerrar plantão':reopen?'Reabrir plantão':'Iniciar próximo plantão';
  $('#shiftTransitionDetails').innerHTML='<div class="shift-closing-current"><small>'+ (open?'Plantão a encerrar':'Plantão selecionado')+'</small><strong>'+esc(shiftTitle(p))+'</strong></div>'+
    (reopen?'<p>Reabra para continuar o turno vigente.</p>':'<p class="shift-closing-next"><b>Próximo:</b> '+esc(shiftTitle(next))+'</p>')+
    (earlyEnd&&!TESTE_MESMO_TURNO?'<p class="shift-closing-early">O horário previsto deste turno ainda não terminou.</p>':'')+
    (TESTE_MESMO_TURNO?'<p class="shift-closing-early"><b>MODO TESTE:</b> o próximo plantão continua no mesmo turno (painel limpo).</p>':'')+
    '<div id="shiftClosingPending" role="status" aria-live="polite" hidden></div>'+
    (open?activeShiftHandoffPreview()+'<small class="shift-closing-note">O Livro será gerado para baixar e enviar.</small>':'');
  renderShiftClosingPending();
  $('#shiftTransitionDetails').querySelectorAll('input').forEach(input=>input.onchange=()=>{
    if(input.matches('[data-handoff-occurrence]')&&input.checked)document.querySelector('input[name="shiftHandoffMode"][value="carry"]').checked=true;
    if(input.name==='shiftHandoffMode'&&input.value==='clean'&&input.checked)document.querySelectorAll('[data-handoff-occurrence]').forEach(box=>box.checked=false);
    updateShiftTransitionButtons();
  });
  $('#shiftTransitionAcknowledge').checked=false;
  $('#shiftEndOnlyBtn').classList.toggle('hidden',!open);
  $('.shift-closing-more')?.classList.toggle('hidden',!open);
  $('#shiftEndStartBtn').classList.toggle('hidden',!open);
  $('#shiftStartOnlyBtn').classList.toggle('hidden',open||reopen);
  $('#shiftReopenBtn').classList.toggle('hidden',!reopen);
  ['#shiftEndOnlyBtn','#shiftEndStartBtn','#shiftStartOnlyBtn','#shiftReopenBtn'].forEach(id=>$(id).disabled=true);
  shiftTransitionPlantaoId=p.id;
  openModal('shiftTransitionModal');
}
function updateShiftTransitionButtons(){
  const choice=document.querySelector('input[name="shiftHandoffMode"]:checked');
  const handoffReady=!isOpenShift(currentPlantao)||(choice&&(choice.value==='clean'||document.querySelector('[data-handoff-occurrence]:checked')));
  const list=$('[data-handoff-list]');if(list)list.hidden=choice?.value!=='carry';
  const pending=shiftClosingPending();
  const allowed=$('#shiftTransitionAcknowledge').checked&&!shiftTransitionBusy&&handoffReady&&!pending.length;
  ['#shiftEndOnlyBtn','#shiftEndStartBtn','#shiftStartOnlyBtn','#shiftReopenBtn'].forEach(id=>$(id).disabled=!allowed);
}
// O Livro é montado com a cópia deste computador. Antes de encerrar, com
// internet, envia as pendências e busca o que o outro computador lançou.
async function refreshBeforeShiftClosing(){
  const shift=currentPlantao;
  if(!shift||!isOpenShift(shift))return;
  if(!navigator.onLine||!offline.status().connected){
    setSync('Sem internet: o Livro será gerado com os dados deste computador. Lançamentos feitos em outro computador durante a queda podem não aparecer.','warn');
    return;
  }
  setSync('Conferindo os dados com o servidor antes de gerar o Livro…','warn');
  await offline.synchronize();
  await loadAll(shift.data_plantao,shift.turno,true);
  if(currentPlantao?.id!==shift.id)return;
  await loadBookData();
  await fetchSamuReportData(currentPlantao);
  setSync('Dados conferidos com o servidor às '+new Date().toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'})+'.','ok');
}
async function executeShiftTransition(mode){
  if(['end','end_start'].includes(mode)&&isOpenShift(currentPlantao)&&!shiftTransitionBusy){
    const listed=[...document.querySelectorAll('[data-handoff-occurrence]')].map(e=>e.dataset.handoffOccurrence).sort().join();
    shiftTransitionBusy=true;updateShiftTransitionButtons();
    try{await refreshBeforeShiftClosing();}
    catch(error){console.warn('Conferência antes do encerramento',error);setSync('Não foi possível conferir com o servidor agora. O Livro usará os dados deste computador.','warn');}
    finally{shiftTransitionBusy=false;}
    // Um atendimento novo do outro computador precisa aparecer na escolha da passagem.
    if(activeHandoffOccurrences().map(o=>o.id).sort().join()!==listed){
      openShiftTransition();
      return uiAlert('Os atendimentos em andamento mudaram ao conferir com o servidor. Confira a lista da passagem e confirme novamente.');
    }
    renderShiftClosingPending();updateShiftTransitionButtons();
  }
  return offline.userAction('Realizar troca de plantão',()=>executeShiftTransitionLocal(mode));
}
async function executeShiftTransitionLocal(mode){
  if(!isOperator()||shiftTransitionBusy||!$('#shiftTransitionAcknowledge').checked)return;
  if(!currentPlantao){
    if(mode!=='start'||shiftTransitionPlantaoId!==null)
      return alert('Nenhum plantão selecionado para encerrar.');
    shiftTransitionBusy=true;updateShiftTransitionButtons();
    try{
      const ctx=operationalShiftContext();
      const next=await ensureOperationalPlantao(ctx.date,ctx.turno,alaForDate(ctx.date));
      if(!next||norm(next.status)!=='ABERTO')throw new Error('O plantão ainda não foi aberto.');
      autoFollowCurrentShift=true;
      rememberShiftSelection(next);
      await loadAll(ctx.date,ctx.turno,true);
      await loadExpressScale();
      lastClockShiftKey=operationalShiftKey();
      lastOperationalShiftKey=plantaoShiftKey();
      closeModal('shiftTransitionModal');
      setSync('Plantão iniciado manualmente • '+shiftTitle(ctx),'ok');
    }catch(error){alert('Não foi possível iniciar o plantão: '+(error.message||error))}
    finally{shiftTransitionBusy=false;updateShiftTransitionButtons();}
    return;
  }
  if(shiftTransitionPlantaoId!==currentPlantao.id){
    alert('O plantão mudou. Abra novamente a janela para conferir os dados.');
    closeModal('shiftTransitionModal');
    return;
  }
  const old={...currentPlantao};
  const open=norm(old.status)==='ABERTO';
  if(mode==='reopen'&&!canReopenCurrentShift(old))return alert('Só é possível reabrir o turno vigente.');
  if(mode==='start'&&canReopenCurrentShift(old))return alert('O turno ainda está vigente. Reabra o plantão para continuar.');
  if(mode==='start'&&open)return alert('Encerre o plantão atual antes de iniciar o próximo.');
  if(mode!=='start'&&mode!=='reopen'&&!open)return alert('O plantão já foi encerrado.');
  if(open&&shiftClosingPending().length){
    renderShiftClosingPending();updateShiftTransitionButtons();
    $('#shiftClosingPending')?.scrollIntoView({behavior:'smooth',block:'nearest'});
    return;
  }
  let handoffDecision;
  try{handoffDecision=open?readShiftHandoffDecision(old):old.repasse_plantao?.outgoing;}catch(error){return alert(error.message);}
  shiftTransitionBusy=true;
  updateShiftTransitionButtons();
  let closed=false;
  try{
    if(mode==='reopen'){
      const next=nextShiftContext(old);
      const nextShift=await choosePlantao(next.date,next.turno,next.ala);
      if(norm(nextShift?.status)==='ABERTO')throw new Error('O próximo plantão já está aberto. Atualize o painel.');
      if(!canReopenCurrentShift(old)||currentPlantao?.id!==old.id)throw new Error('O turno mudou. Atualize o painel.');
      const reopening=supabase.from('plantoes')
        .update({status:'ABERTO',encerrado_em:null,operador_encerramento:null})
        .eq('id',old.id).eq('status','ENCERRADO');
      if(old.encerrado_em)reopening.eq('encerrado_em',old.encerrado_em);
      else reopening.is('encerrado_em',null);
      const {data,error}=await reopening.select('id').maybeSingle();
      if(error)throw error;
      if(!data)throw new Error('O plantão já foi modificado por outro operador. Atualize o painel.');
      autoFollowCurrentShift=true;
      closeModal('shiftTransitionModal');
      await synchronizeCurrentOperationalShift(true);
      return;
    }
    if(open){
      // O Livro e o relatório são preparados ANTES de gravar ENCERRADO.
      // Falha de rede/PDF não perde o trabalho e não libera a troca.
      const closeAt=new Date().toISOString();
      const prepared=await exportClosingReport(
        {...old,status:'ENCERRADO',encerrado_em:closeAt},
        {includeBook:true,download:false}
      );
      if(!prepared?.blob?.size||prepared.shiftId!==old.id)
        throw new Error('O Livro não ficou pronto. O plantão permanece aberto.');
      const {data,error}=await supabase.from('plantoes')
        .update({status:'ENCERRADO',encerrado_em:closeAt,repasse_plantao:{...(old.repasse_plantao||{}),outgoing:handoffDecision},operador_encerramento:profile?.nome||session?.user?.email||'OPERADOR'})
        .eq('id',old.id).eq('status','ABERTO').select('id,encerrado_em').maybeSingle();
      if(error)throw error;
      if(!data)throw new Error('Este plantão já foi modificado por outro operador. O plantão não foi encerrado por esta ação.');
      closed=true;
      // Com o modo offline, o arquivo só é disponibilizado para download
      // depois que a transação local for concluída com sucesso.
      downloadReadySamuPdf();
    }
    if(mode==='end'){
      rememberShiftSelection(old,{endedOnly:true});
      autoFollowCurrentShift=false;
      unsavedBook=false;
      await loadAll(old.data_plantao,old.turno);
      await loadExpressScale();
      clearOperationalDirty();
      clearInternalDirty();
      lastClockShiftKey=operationalShiftKey();
      closeModal('shiftTransitionModal');
      setSync('Plantão encerrado. Você pode iniciar o próximo quando quiser.','warn');
      return;
    }
    const next=open?handoffDecision.target:nextManualShiftContext(old);
    const np=await ensureOperationalPlantao(next.date,next.turno,next.ala,{novoMesmoTurno:TESTE_MESMO_TURNO});
    if(norm(np.status)!=='ABERTO')throw new Error('O próximo plantão não está aberto.');
    if(!open&&handoffDecision?.occurrence_ids?.length){
      const live=await supabase.from('ocorrencias').select('id,status').in('id',handoffDecision.occurrence_ids);
      if(live.error)throw live.error;
      handoffDecision={...handoffDecision,occurrence_ids:(live.data||[]).filter(o=>['EM OCORRENCIA','RETORNANDO'].includes(norm(o.status))).map(o=>o.id)};
    }
    await applyShiftHandoff(np,handoffDecision||{mode:'clean',occurrence_ids:[],source_shift_id:old.id,target:next,confirmed_at:new Date().toISOString(),confirmed_by:profile?.nome||null});
    expressTechSelected.clear();expressNurseSelected.clear();manualScaleReference=null;selectedExpressPermutaRow=null;expressDriverEdit=null;
    autoFollowCurrentShift=true;
    rememberShiftSelection(np);
    await loadAll(next.date,next.turno,true);
    await loadExpressScale();
    if(currentPlantao)await loadBookData();
    lastOperationalShiftKey=operationalShiftKey(next);
    lastClockShiftKey=operationalShiftKey();
    clearOperationalDirty();
    clearInternalDirty();
    unsavedBook=false;
    closeModal('shiftTransitionModal');
    setSync('Novo plantão iniciado • '+shiftTitle(next));
    setSync('Próximo plantão preparado neste computador. Confira a sincronização e a equipe.','warn');
  }catch(error){
    console.error('Falha ao trocar plantão',error);
    if(closed){
      autoFollowCurrentShift=true;currentPlantao=old;
      rememberShiftSelection(old);syncDateAndAla(old.data_plantao,old.turno);
      closeModal('shiftTransitionModal');
      alert('A passagem não foi concluída. As alterações desta tentativa serão canceladas e o plantão anterior será preservado.\n\n'+(error.message||error));
    }else{
      alert('Não foi possível realizar a troca: '+(error.message||error));
    }
  }finally{
    shiftTransitionBusy=false;
    updateShiftTransitionButtons();
  }
}
async function endShift(){
  openShiftTransition();
}
async function reportRows(makeQuery){
  const rows=[];
  for(let offset=0;;offset+=500){
    const {data,error}=await makeQuery().order('id').range(offset,offset+499);
    if(error)throw error;
    rows.push(...data);
    if(data.length<500)return rows;
  }
}
function closingReportHtml(shift,records){
  const {events,links,members,internal,book}=records;
  const time=new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',dateStyle:'short',timeStyle:'short'});
  const at=value=>value&&Number.isFinite(Date.parse(value))?time.format(new Date(value)):'—';
  const table=(headers,rows)=>'<table><thead><tr>'+headers.map(v=>'<th>'+esc(v)+'</th>').join('')+
    '</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(v=>'<td>'+esc(v??'—')+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
  const eventLinks=new Map();
  for(const link of links){
    if(!eventLinks.has(link.ocorrencia_id))eventLinks.set(link.ocorrencia_id,[]);
    eventLinks.get(link.ocorrencia_id).push(link);
  }
  const counted=events.filter(o=>norm(o.status)==='FINALIZADA');
  const numbers=list=>list.map(o=>o.numero||'Sem número').join(', ')||'—';
  const name=m=>m.nome_snapshot||m.profissionais?.nome_completo||'—';
  const base=m=>m.viaturas?.bases?.nome||(!m.viatura_id&&m.grupo_revezamento?'Anápolis':'—');
  const names=new Map();
  for(const m of [...members,...internal,...links]){
    if(m.profissional_id&&!names.has(m.profissional_id))names.set(m.profissional_id,name(m));
  }
  const perPerson=new Map();
  const perVehicle=new Map();
  for(const m of members){
    if(m.viatura_id&&!perVehicle.has(m.viatura_id)){
      perVehicle.set(m.viatura_id,{vehicle:m.viatura_snapshot||m.viaturas?.nome||'—',base:base(m),items:[]});
    }
  }
  for(const o of counted){
    if(o.viatura_id){
      if(!perVehicle.has(o.viatura_id))perVehicle.set(o.viatura_id,{vehicle:o.viatura_snapshot||o.viaturas?.nome||'—',base:o.base_snapshot||base(o),items:[]});
      perVehicle.get(o.viatura_id).items.push(o);
    }
    for(const id of new Set((eventLinks.get(o.id)||[]).map(m=>m.profissional_id).filter(Boolean))){
      if(!perPerson.has(id))perPerson.set(id,[]);
      perPerson.get(id).push(o);
    }
  }
  const confirmedInternal=internal.filter(m=>norm(m.status)==='ATIVO'&&['FIXO','ESCALADO','PERMUTA'].includes(norm(m.tipo_alteracao)));
  const anapolis=members.filter(m=>norm(base(m))==='ANAPOLIS'&&norm(m.status)==='ATIVO');
  const serving=new Set([...members.filter(m=>norm(m.status)==='ATIVO'),...confirmedInternal].map(m=>m.profissional_id));
  const permutas=new Map();
  for(const m of [...anapolis,...confirmedInternal]){
    const titular=m.titular_profissional_id,key=permutaTitularKey(m);
    const isPermuta=norm(m.tipo_alteracao_escala||m.tipo_alteracao)==='PERMUTA';
    if(!isPermuta||!permutaIsReal(m)||(titular&&serving.has(titular))||permutas.has(key))continue;
    permutas.set(key,[m.funcao,name(m),m.nome_titular_escala||m.titular_nome_snapshot||names.get(titular)||'—']);
  }
  const sorted=[...events].sort((a,b)=>String(a.acionada_em||a.criado_em||'').localeCompare(String(b.acionada_em||b.criado_em||'')));
  const occurrenceRows=sorted.map(o=>{
    const crew=eventLinks.get(o.id)||[];
    const individual=!o.viatura_id&&crew.length>0;
    return [
      o.numero||'Sem número',o.viatura_snapshot||o.viaturas?.nome||(individual?'Individual':'Sem viatura'),o.base_snapshot||base(o),
      o.natureza||'—',o.status||'—',crew.map(m=>name(m)+(m.funcao?' ('+m.funcao+')':'')).join(' • ')||'—',
      at(o.acionada_em),at(o.saida_em),o.qth_nao_informado?'Não informado':at(o.chegada_qth_em),
      o.qth_nao_informado?'—':fmtMinutes(minutesBetween(o.saida_em||o.acionada_em,o.chegada_qth_em)),
      at(o.inicio_retorno_em),at(o.retorno_base_em),at(o.finalizado_em),fmtMinutes(minutesBetween(o.saida_em||o.acionada_em,o.retorno_base_em||o.finalizado_em)),
      [o.endereco,o.bairro].filter(Boolean).join(' • ')||'—',o.destino||o.destino_ou_local||'Não informado',o.observacao||'—'
    ];
  });
  const summary=counted.length+' finalizadas · '+counted.filter(o=>!o.viatura_id&&(eventLinks.get(o.id)||[]).length).length+' individuais · '+
    events.filter(o=>norm(o.status)==='QTA').length+' QTA · '+events.filter(o=>norm(o.status)==='CANCELADA').length+' canceladas · '+
    events.filter(o=>!['FINALIZADA','QTA','CANCELADA'].includes(norm(o.status))).length+' em andamento';
  return '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
    '<title>Relatório do plantão</title><style>body{font:15px system-ui,sans-serif;margin:24px;color:#183447}h1,h2{color:#075985}table{border-collapse:collapse;width:100%;margin-bottom:20px;font-size:13px}th,td{padding:7px;border:1px solid #cbd5e1;text-align:left;vertical-align:top}th{background:#eaf3f8}td,p{white-space:pre-wrap}section{overflow-x:auto}tr{break-inside:avoid}@page{size:A4 landscape;margin:10mm}@media print{body{margin:0;font-size:10px}table{font-size:8px}th,td{padding:3px}section{overflow:visible}h2{break-after:avoid}}</style>'+
    '<h1>Relatório de fechamento do SAMU</h1><p>'+esc(shiftTitle(shift))+' · '+esc(shift.status)+' · Parte Diária '+esc(book?.parte_diaria||'—')+
    '<br>Abertura: '+esc(at(shift.iniciado_em))+' · Encerramento: '+esc(at(shift.encerrado_em))+'</p>'+
    '<h2>1. Parte Diária — Anápolis</h2><p>Responsável pelo Livro: '+esc(BOOK_SERVICE_CHIEF)+'</p>'+
    '<h3>Equipe operacional</h3>'+table(['Viatura / fila','Profissional','Função','Escala'],
      anapolis.map(m=>[m.viatura_snapshot||m.viaturas?.nome||m.grupo_revezamento||'—',name(m),m.funcao,m.tipo_escala]))+
    '<h3>Serviço interno</h3>'+table(['Posição','Função','Profissional'],confirmedInternal.map(m=>[m.codigo_posicao,m.funcao,name(m)]))+
    '<h3>Permutas</h3>'+(permutas.size?table(['Função','Substituto','Titular'],[...permutas.values()]):'<p>Sem permutas registradas.</p>')+
    '<h3>Observações do Livro</h3><p>'+esc(book?.observacoes||'—')+'</p>'+
    (shift.observacao?'<h3>Anotações do rádio</h3><p>'+esc(shift.observacao)+'</p>':'')+
    '<h2>2. Dados do plantão — Anápolis e bases descentralizadas</h2><p>'+esc(summary)+'</p>'+
    '<h2>Ocorrências por viatura</h2>'+table(['Base','Viatura','Finalizadas','Números'],[...perVehicle.values()].map(x=>[x.base,x.vehicle,x.items.length,numbers(x.items)]))+
    '<h2>Ocorrências por profissional</h2>'+table(['Profissional','Finalizadas com participação','Números'],[...names].map(([id,n])=>[n,(perPerson.get(id)||[]).length,numbers(perPerson.get(id)||[])]))+
    '<h2>Equipes operacionais</h2>'+table(['Base','Viatura / fila','Profissional','Função','Escala','Situação','Entrada','Saída'],members.map(m=>[base(m),m.viatura_snapshot||m.viaturas?.nome||m.grupo_revezamento||'—',name(m),m.funcao,m.tipo_escala,m.status,at(m.entrou_em),at(m.saiu_em)]))+
    '<h2>Detalhamento dos atendimentos</h2><section>'+table(['Nº','Viatura / tipo','Base','Natureza','Situação','Equipe','Acionamento','Saída','QTH','Até QTH','Início retorno','Chegada à base','Finalização','Tempo total','Local','Destino da vítima','Observações'],occurrenceRows)+'</section>'+
    '</html>';
}

/* Exportações separadas: Livro oficial (somente Anápolis) e relatório analítico.
   PDFs são gerados no navegador. A versão do Livro visual permanece inalterada. */
let samuPdfExportInProgress=false;
async function loadSamuPdfLibraries(){
  try{
    const jsPDF=window.jspdf?.jsPDF;
    const autoTable=(document,options)=>document.autoTable(options);
    if(typeof jsPDF!=='function'||typeof jsPDF.API?.autoTable!=='function')
      throw new Error('bibliotecas incompletas');
    return {jsPDF,autoTable};
  }catch(error){
    throw new Error('Não foi possível carregar o gerador local de PDFs. '+(error.message||error));
  }
}
async function fetchSamuReportData(shift){
  const id=shift.id;
  const [events,members,internal,bookResult]=await Promise.all([
    reportRows(()=>supabase.from('ocorrencias').select('*,viaturas(nome,bases(nome))').eq('plantao_id',id)),
    reportRows(()=>supabase.from('equipe_plantao').select('*,viaturas(nome,bases(nome))').eq('plantao_id',id)),
    reportRows(()=>supabase.from('escala_interna_plantao').select('*').eq('plantao_id',id)),
    supabase.from('livro_plantao').select('*').eq('plantao_id',id).maybeSingle()
  ]);
  if(bookResult.error)throw bookResult.error;
  const carryIds=handoffIncomingIds(shift).filter(id=>!events.some(o=>o.id===id));
  if(carryIds.length)events.push(...await reportRows(()=>supabase.from('ocorrencias').select('*,viaturas(nome,bases(nome))').in('id',carryIds)));
  const links=[];
  for(let i=0;i<events.length;i+=100){
    const ids=events.slice(i,i+100).map(o=>o.id);
    links.push(...await reportRows(()=>supabase.from('equipe_ocorrencia').select('*').in('ocorrencia_id',ids)));
  }
  // Complementa nomes da escala e da guarnição, inclusive profissionais que
  // saíram do cadastro ativo. Snapshots registrados prevalecem no relatório.
  let profList=[];
  try{
    profList=await reportRows(()=>supabase.from('profissionais')
      .select('id,nome_completo,nome_de_guerra'));
  }catch(error){
    console.warn('Cadastro de profissionais indisponível na exportação; usando nomes do plantão.',error);
    profList=professionals;
  }
  const profMap=new Map(profList.map(p=>[p.id,p]));
  const associate=rows=>rows.map(m=>({...m,profissionais:profMap.get(m.profissional_id)||null}));
  // Situação da frota: retrato do instante de emissão, NÃO registro histórico.
  return {events,links:associate(links),members:associate(members),
    internal:associate(internal),book:bookResult.data,vehicleSnapshot:[...vehicles]};
}
const SAMU_REPORT_TIME_DISCLAIMER='ATENÇÃO: Horários e durações são registros operacionais, sujeitos a atraso, omissão e inexatidão. Falhas de rádio, comunicação, rede ou lançamento tardio podem impedir o registro no momento exato. "Não informado" não significa que o atendimento não ocorreu. Conferir com as equipes antes de auditoria ou avaliação de desempenho.';
function samuPdfReportModel(shift,record){
  const linksByOccurrence=new Map();
  record.links.forEach(m=>{
    if(!linksByOccurrence.has(m.ocorrencia_id))linksByOccurrence.set(m.ocorrencia_id,[]);
    linksByOccurrence.get(m.ocorrencia_id).push(m);
  });
  const memberName=m=>m.nome_snapshot||m.profissionais?.nome_completo||'Não informado';
  const memberBase=m=>m.viaturas?.bases?.nome||(!m.viatura_id?'Anápolis':m.base_snapshot||'Base não informada');
  const occurrenceBase=o=>o.base_snapshot||o.viaturas?.bases?.nome||(
    o.viatura_id?record.vehicleSnapshot.find(v=>v.id===o.viatura_id)?.bases?.nome||'Base não informada':'Sem viatura');
  const completed=record.events.filter(o=>norm(o.status)==='FINALIZADA');
  const activeMembers=record.members.filter(m=>norm(m.status)==='ATIVO');
  const perPerson=new Map();
  for(const m of [...record.members,...record.internal,...record.links]){
    if(m.profissional_id&&!perPerson.has(m.profissional_id))
      perPerson.set(m.profissional_id,{name:memberName(m),events:new Map(),role:m.funcao||'—',base:memberBase(m)});
  }
  record.links.forEach(link=>{
    const p=perPerson.get(link.profissional_id);
    const occ=completed.find(o=>o.id===link.ocorrencia_id);
    if(p&&occ)p.events.set(occ.id,occ);
  });
  const perVehicle=new Map();
  record.vehicleSnapshot.forEach(v=>perVehicle.set(v.id,{
    name:v.nome||v.codigo||'—',base:v.bases?.nome||'Base não informada',
    state:statusInfo(v).label,stateKey:statusInfo(v).key,events:[],members:[]
  }));
  activeMembers.forEach(m=>{
    const v=perVehicle.get(m.viatura_id);
    if(v)v.members.push(m);
  });
  completed.forEach(o=>{
    if(!o.viatura_id)return;
    if(!perVehicle.has(o.viatura_id))perVehicle.set(o.viatura_id,{
      name:o.viatura_snapshot||o.viaturas?.nome||'—',base:occurrenceBase(o),
      state:'Não disponível na consulta',stateKey:'unknown',events:[],members:[]
    });
    perVehicle.get(o.viatura_id).events.push(o);
  });
  const crew=o=>(linksByOccurrence.get(o.id)||[]).map(m=>
    memberName(m)+(m.funcao?' ('+m.funcao+')':'')).join(' / ')||'Não registrada';
  const numbers=list=>list.map(o=>'Nº '+(o.numero||'não informado')).join(', ')||'—';
  const clock=value=>fmtTime(value);
  const qth=o=>o.qth_nao_informado?'NÃO INFORMADO':clock(o.chegada_qth_em);
  const toQth=o=>o.qth_nao_informado?null:minutesBetween(o.saida_em||o.acionada_em,o.chegada_qth_em);
  const total=o=>minutesBetween(o.saida_em||o.acionada_em,o.retorno_base_em||o.finalizado_em);
  const travel=completed.map(toQth).filter(n=>n!==null);
  const returnTimes=completed.map(o=>minutesBetween(o.inicio_retorno_em,o.retorno_base_em)).filter(n=>n!==null);
  const average=values=>values.length?fmtMinutes(Math.round(values.reduce((a,b)=>a+b,0)/values.length))+' ('+values.length+' registros)':'Não calculável (sem horários completos)';
  return {shift,record,linksByOccurrence,completed,activeMembers,perPerson,perVehicle,
    memberName,memberBase,occurrenceBase,crew,numbers,clock,qth,toQth,total,
    averageQth:average(travel),averageReturn:average(returnTimes)};
}
function samuPdfLayout(jsPDF,autoTable,landscape,title,subline){
  const doc=new jsPDF({orientation:landscape?'landscape':'portrait',unit:'mm',format:'a4',compress:true});
  const w=doc.internal.pageSize.getWidth();
  const state={doc,autoTable,w,y:14,margin:12};
  doc.setFillColor(6,66,101);doc.rect(0,0,w,11,'F');
  doc.setTextColor(255,255,255);doc.setFont('helvetica','bold');doc.setFontSize(10);
  doc.text('CENTRAL OPERACIONAL SAMU  |  ANÁPOLIS',12,7.5);
  doc.setTextColor(20,49,72);doc.setFontSize(16);doc.text(title,12,21);
  doc.setFont('helvetica','normal');doc.setFontSize(9);
  const subtitle=doc.splitTextToSize(subline,w-24);
  doc.text(subtitle,12,27);state.y=27+subtitle.length*4.5+5;
  return state;
}
function samuPdfParagraph(st,text,{size=9,warning=false}={}){
  const {doc,w,margin}=st;
  doc.setFont('helvetica',warning?'bold':'normal');doc.setFontSize(size);
  const lines=doc.splitTextToSize(String(text||'—'),w-margin*2);
  const needed=lines.length*(size*.42)+5;
  if(st.y+needed>doc.internal.pageSize.getHeight()-17){doc.addPage();st.y=16}
  if(warning){doc.setTextColor(146,65,14)}
  else doc.setTextColor(51,65,85);
  doc.text(lines,margin,st.y);st.y+=needed;
  doc.setTextColor(20,49,72);
}
function samuPdfSection(st,title,headers,rows){
  const {doc,autoTable,w,margin}=st;
  if(st.y>doc.internal.pageSize.getHeight()-42){doc.addPage();st.y=16}
  doc.setFillColor(232,242,249);doc.rect(margin,st.y-4,w-2*margin,8,'F');
  doc.setFont('helvetica','bold');doc.setFontSize(10);doc.setTextColor(10,68,104);
  doc.text(title,margin+2,st.y+1.2);st.y+=9;
  autoTable(doc,{
    startY:st.y,
    head:[headers],
    body:(rows.length?rows:[headers.map((_,i)=>i===0?'Sem registros':'—')]),
    margin:{left:margin,right:margin,top:14,bottom:15},
    styles:{font:'helvetica',fontSize:8.4,cellPadding:2.8,overflow:'linebreak',valign:'top',lineColor:[220,230,238],lineWidth:0.15},
    headStyles:{fillColor:[10,83,130],textColor:255,fontStyle:'bold',fontSize:8.8},
    rowPageBreak:'auto',
    alternateRowStyles:{fillColor:[246,249,252]},
    showHead:'everyPage',
    theme:'grid'
  });
  st.y=doc.lastAutoTable.finalY+9;
}
function samuPdfFinish(st,filename){
  const {doc,w}=st;
  const total=doc.internal.getNumberOfPages();
  for(let i=1;i<=total;i++){
    doc.setPage(i);doc.setFont('helvetica','normal');doc.setFontSize(7.5);
    doc.setTextColor(90,107,121);
    doc.line(12,doc.internal.pageSize.getHeight()-12,w-12,doc.internal.pageSize.getHeight()-12);
    doc.text('SAMU • Gerado em '+new Date().toLocaleString('pt-BR'),12,doc.internal.pageSize.getHeight()-8);
    doc.text('Página '+i+' / '+total,w-12,doc.internal.pageSize.getHeight()-8,{align:'right'});
  }
  return doc;
}
function samuReportFilename(prefix,shift){
  return prefix+'_'+String(shift.data_plantao||'').replace(/[^0-9-]/g,'')+'_'+norm(shift.turno||'PLANTAO')+'.pdf';
}
function samuBookPdf(shift,model,libs){
  const {record,activeMembers,memberName,memberBase}=model;
  const st=samuPdfLayout(libs.jsPDF,libs.autoTable,false,'LIVRO OFICIAL — SERVIÇO DE DIA',
    'ESTADO DE GOIÁS • PREFEITURA DE ANÁPOLIS • CBM-GO / SAMU 192\n'+
    shiftTitle(shift)+' • Parte Diária Nº '+(record.book?.parte_diaria||'Não informado'));
  samuPdfParagraph(st,'Responsável pelo serviço: '+BOOK_SERVICE_CHIEF+' | Rádio 1º: '+
    (record.internal.find(m=>m.codigo_posicao===radioCodeForHorario(1,record.internal)&&norm(m.status)==='ATIVO')?.nome_snapshot||'—')+
    ' | Rádio 2º: '+(record.internal.find(m=>m.codigo_posicao===radioCodeForHorario(2,record.internal)&&norm(m.status)==='ATIVO')?.nome_snapshot||'—'));
  samuPdfParagraph(st,'I — PARTE: SERVIÇO INTERNO. Escala e alterações verificadas no decorrer do serviço.');
  const anapolis=activeMembers.filter(m=>norm(memberBase(m))==='ANAPOLIS');
  const canon=v=>norm(v||'').replace(/[^A-Z0-9]/g,'').replace(/0(\d)$/,'$1');
  const drivers=anapolis.filter(m=>/CONDUTOR|MOTOLANCIA/.test(norm(m.funcao)));
  const driverSlots=['MOTOLÂNCIA','USA 01','USA 02','USA 06','USB 01','USB 02','USB 03','USB 04','USB 05','USB 06'];
  const driverRows=driverSlots.map(label=>{
    const team=drivers.filter(m=>canon(m.viatura_snapshot||m.viaturas?.nome)===canon(label));
    return [label,team.map(memberName).join(' / ')||'—'];
  });
  const sanitarySlots=BOOK_INTERNAL_SLOTS.filter(s=>s.setor==='SANITARIA');
  sanitarySlots.forEach(slot=>{
    const item=record.internal.find(m=>m.codigo_posicao===slot.code&&norm(m.status)==='ATIVO'&&
      !['AUSENTE','VAGO','DESESCALADO'].includes(norm(m.tipo_alteracao)));
    driverRows.push([slot.bookLabel||slot.label,item?memberName(item):'—']);
  });
  samuPdfSection(st,'A) CONDUTORES / AMBULÂNCIAS', ['VTR','NOME'],driverRows);
  samuPdfSection(st,'B) EQUIPE OPERACIONAL — ANÁPOLIS',
    ['Viatura / fila','Profissional','Função','Situação'],
    anapolis.map(m=>[m.viatura_snapshot||m.viaturas?.nome||m.grupo_revezamento||'Revezamento',
      memberName(m),m.funcao||'—',m.tipo_escala||'—']));
  const internal=BOOK_INTERNAL_SLOTS.filter(s=>s.setor==='CENTRAL').map(slot=>{
    const h=slot.code==='RADIO-01'?1:slot.code==='RADIO-02'?2:0;
    const code=h?radioCodeForHorario(h,record.internal):slot.code;
    const m=record.internal.find(x=>x.codigo_posicao===code&&norm(x.status)==='ATIVO'&&
      !['AUSENTE','VAGO','DESESCALADO'].includes(norm(x.tipo_alteracao)));
    return [h?'RADIO '+h+'º HORÁRIO':slot.label,m?memberName(m):'—'];
  });
  samuPdfSection(st,'C) RÁDIO-OPERADORES, TARM E LAVADORES',['Função','Profissional'],internal);
  const isServing=new Set([...activeMembers,...record.internal.filter(m=>norm(m.status)==='ATIVO')].map(m=>m.profissional_id));
  const permutas=[...anapolis,...record.internal].filter(m=>
    norm(m.tipo_alteracao_escala||m.tipo_alteracao)==='PERMUTA'&&
    norm(m.status||'ATIVO')==='ATIVO'&&permutaIsReal(m)&&
    !(m.titular_profissional_id&&isServing.has(m.titular_profissional_id))).map(m=>[
      m.funcao||'—',memberName(m),m.nome_titular_escala||m.titular_nome_snapshot||'—'
    ]);
  samuPdfSection(st,'PERMUTAS',['Função','Substituto','Substituído'],permutas);
  samuPdfParagraph(st,'OBSERVAÇÕES DO LIVRO: '+(record.book?.observacoes||'Sem observações registradas.'));
  samuPdfParagraph(st,'Faço ao meu substituto legal a quem transmito todas as ordens em vigor, bem como todas as alterações verificadas no decorrer do serviço.');
  return samuPdfFinish(st,samuReportFilename('SAMU_LIVRO_OFICIAL',shift)).output('blob');
}

/* Captura o Livro já diagramado no sistema quando o plantão está carregado.
   Preserva cabeçalho, tabelas, cores e as duas folhas do documento oficial.
   Se o ambiente impedir captura, usa o PDF semântico completo como reserva. */
async function samuOfficialBookPdf(shift,model,libs){
  if(currentPlantao?.id!==shift.id||!$('#bookDocument')){
    return samuBookPdf(shift,model,libs);
  }
  let isolated=null;
  try{
    if(bookMeta?.plantao_id!==shift.id)await loadBookData();
    renderBook();
    const html2canvas=window.html2canvas;
    if(typeof html2canvas!=='function')throw new Error('Renderizador do Livro indisponível');
    isolated=document.createElement('div');
    isolated.className='book-workspace';
    isolated.style.cssText='position:fixed;left:0;top:0;width:795px;background:white;z-index:-1;pointer-events:none';
    const clone=$('#bookDocument').cloneNode(true);
    clone.style.cssText='display:block;width:795px;max-width:none;background:white';
    isolated.appendChild(clone);
    document.body.appendChild(isolated);
    const pages=[...clone.querySelectorAll('.book-page')];
    if(pages.length!==2)throw new Error('Modelo oficial do Livro incompleto');
    const doc=new libs.jsPDF({orientation:'portrait',unit:'mm',format:'a4',compress:true});
    const maxWidth=190,maxHeight=277;
    for(let i=0;i<pages.length;i++){
      if(i)doc.addPage();
      const canvas=await html2canvas(pages[i],{
        backgroundColor:'#ffffff',scale:2,useCORS:true,logging:false,windowWidth:1100,windowHeight:1500,
        width:Math.ceil(pages[i].scrollWidth),height:Math.ceil(pages[i].scrollHeight)
      });
      if(!canvas.width||!canvas.height)throw new Error('Página oficial sem conteúdo');
      const proportion=Math.min(maxWidth/canvas.width,maxHeight/canvas.height);
      const width=canvas.width*proportion,height=canvas.height*proportion;
      doc.addImage(canvas.toDataURL('image/jpeg',0.94),'JPEG',
        (210-width)/2,Math.max(10,(297-height)/2),width,height);
    }
    return doc.output('blob');
  }catch(error){
    console.warn('Captura visual do Livro não disponível; usando composição tabular.',error);
    return samuBookPdf(shift,model,libs);
  }finally{
    isolated?.remove();
  }
}
function samuCompletePdf(shift,model,libs){
  const {record}=model;
  const st=samuPdfLayout(libs.jsPDF,libs.autoTable,true,'RELATÓRIO OPERACIONAL DO PLANTÃO',
    shiftTitle(shift)+'  |  Situação: '+(shift.status||'—')+
    '  |  Parte Diária Nº '+(record.book?.parte_diaria||'—'));
  const report=buildSamuCompleteReport(model,victimDestinationDisplay);
  const c=report.counts;
  const summary='REGISTROS DO PLANTÃO: '+c.total+
    '  |  Finalizadas: '+c.finalizadas+'  |  Em atendimento/retorno: '+c.andamento+
    '  |  QTA: '+c.qta+'  |  Canceladas: '+c.canceladas+
    '  |  Escalados: '+c.escalados+'  |  Viaturas: '+c.viaturas+'.';
  for(const section of report.sections){
    samuPdfSection(st,section.title,section.headers,section.rows);
    // Os indicadores vêm APÓS a escala e a situação da frota.
    if(section.title.startsWith('02') && section.title.includes('BASES DESCENTRALIZADAS')){
      samuPdfParagraph(st,summary,{size:9});
      samuPdfParagraph(st,'A situação das viaturas corresponde ao momento de emissão, não ao histórico de cada viatura.',{size:8});
    }
  }
  samuAgravosSections(st,model.completed,'do plantão');
  samuPdfParagraph(st,'TEMPOS MÉDIOS: deslocamento até QTH: '+c.mediaQth+
    '  |  Retorno à base: '+c.mediaRetorno+'. Médias incluem somente registros com horários suficientes.',{size:8});
  samuPdfParagraph(st,'CRITÉRIOS: Apenas ocorrências FINALIZADAS entram nas contagens de produtividade. '+
    'QTA, canceladas e em andamento continuam visíveis, sem crédito de atendimento finalizado.',{size:8});
  samuPdfParagraph(st,SAMU_REPORT_TIME_DISCLAIMER,{size:8,warning:true});
  return samuPdfFinish(st,samuReportFilename('SAMU_RELATORIO_COMPLETO',shift)).output('blob');
}

/* v59z6: natureza / agravos (classificação automática pelo texto) — plantão e mensal. */
const pct=(n,t)=>t?(Math.round(n*1000/t)/10).toString().replace('.',',')+'%':'—';
function samuAgravosSections(st,completed,label){
  const s=summarizeAgravos(completed);
  samuPdfSection(st,'ATENDIMENTOS POR NATUREZA — GRUPOS ('+label+', finalizadas)',['Grupo','Quantidade','%'],
    s.groups.map(g=>[g.grupo,g.total,pct(g.total,s.total)]));
  samuPdfSection(st,'ATENDIMENTOS POR NATUREZA — CATEGORIAS (agravos)',['Grupo','Categoria','Quantidade','%'],
    s.rows.map(r=>[r.grupo,r.categoria,r.total,pct(r.total,s.total)]));
  const mp=completed.filter(o=>classifyOccurrence(o).mariaDaPenha);
  samuPdfSection(st,'POSSÍVEL VIOLÊNCIA DOMÉSTICA (LEI MARIA DA PENHA) — CONFERIR: '+mp.length,['Nº','Data/hora','Viatura','Natureza digitada','Categoria'],
    mp.map(o=>[o.numero||'—',fmtDateTimeBR(o.acionada_em||o.criado_em),o.viatura_snapshot||o.viaturas?.nome||'—',o.natureza||'—',classifyOccurrence(o).categoria]));
  samuPdfParagraph(st,'COMO É CLASSIFICADO: o sistema lê a NATUREZA digitada e, se ela não bastar, a OBSERVAÇÃO da ocorrência. '+
    '"Possível Maria da Penha" aparece quando o texto fala em violência doméstica/medida protetiva ou junta agressão com companheiro, marido, ex, familiar ou mulher. '+
    'É um alerta para conferência, não substitui a avaliação do médico. Para corrigir uma categoria, corrija a natureza da ocorrência.',{size:8});
}
function fmtDateTimeBR(v){
  if(!v||!Number.isFinite(Date.parse(v)))return '—';
  return new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'}).format(new Date(v));
}
function hhmmss(sec){
  if(sec==null||!Number.isFinite(sec))return '—';
  sec=Math.round(sec);const h=Math.floor(sec/3600),m=Math.floor(sec%3600/60),x=sec%60;
  return String(h).padStart(2,'0')+':'+String(m).padStart(2,'0')+':'+String(x).padStart(2,'0');
}
// Intervalo em segundos; ignora negativo e acima de 6 h (lançamento fora de ordem ou esquecido).
function secondsBetween(a,b){
  if(!a||!b)return null;const n=(Date.parse(b)-Date.parse(a))/1000;
  return Number.isFinite(n)&&n>=0&&n<=21600?n:null;
}
function monthRange(month){
  const [y,m]=month.split('-').map(Number);
  const start=new Date(Date.UTC(y,m-1,1,3,0,0)),end=new Date(Date.UTC(m===12?y+1:y,m===12?0:m,1,3,0,0));
  return {start:start.toISOString(),end:end.toISOString(),label:String(m).padStart(2,'0')+'/'+y};
}
async function fetchMonthlyOccurrences(month){
  const {start,end}=monthRange(month);
  return reportRows(()=>supabase.from('ocorrencias')
    .select('id,numero,natureza,observacao,tipo_ocorrencia,status,viatura_id,viatura_snapshot,base_snapshot,acionada_em,saida_em,chegada_qth_em,inicio_retorno_em,retorno_base_em,finalizado_em,qta_em,qth_nao_informado,criado_em,destino,viaturas(nome,bases(nome))')
    .or('and(acionada_em.gte.'+start+',acionada_em.lt.'+end+'),and(acionada_em.is.null,criado_em.gte.'+start+',criado_em.lt.'+end+')'));
}
function monthlyVehicleTimes(completed){
  const map=new Map();
  for(const o of completed){
    const name=o.viatura_snapshot||o.viaturas?.nome||'Sem viatura';
    const base=o.base_snapshot||o.viaturas?.bases?.nome||'—';
    if(!map.has(name))map.set(name,{name,base,n:0,t:{env:[],loc:[],no:[],ret:[],tot:[]}});
    const r=map.get(name);r.n++;
    const push=(k,v)=>{if(v!=null)r.t[k].push(v)};
    push('env',secondsBetween(o.acionada_em,o.saida_em));
    if(!o.qth_nao_informado){push('loc',secondsBetween(o.saida_em,o.chegada_qth_em));push('no',secondsBetween(o.chegada_qth_em,o.inicio_retorno_em));}
    push('ret',secondsBetween(o.inicio_retorno_em,o.retorno_base_em));
    push('tot',secondsBetween(o.acionada_em||o.saida_em,o.retorno_base_em||o.finalizado_em));
  }
  const avg=a=>a.length?hhmmss(a.reduce((x,y)=>x+y,0)/a.length):'—';
  return [...map.values()].sort((a,b)=>a.base.localeCompare(b.base)||a.name.localeCompare(b.name,'pt-BR',{numeric:true}))
    .map(r=>[r.name,r.base,r.n,avg(r.t.env),avg(r.t.loc),avg(r.t.no),avg(r.t.ret),avg(r.t.tot)]);
}
async function exportMonthlyReport(){
  if(!isOperator())return;
  const month=$('#monthlyReportMonth')?.value;
  if(!/^\d{4}-\d{2}$/.test(month||''))return alert('Escolha o mês do relatório.');
  const btn=$('#monthlyReportBtn'),orig=btn?.textContent;
  if(btn){btn.disabled=true;btn.textContent='GERANDO RELATÓRIO MENSAL...';}
  try{
    const rows=await fetchMonthlyOccurrences(month);
    const {label}=monthRange(month);
    const libs=await loadSamuPdfLibraries();
    const completed=rows.filter(o=>norm(o.status)==='FINALIZADA');
    const qta=rows.filter(o=>norm(o.status)==='QTA'||o.qta_em).length;
    const canceladas=rows.filter(o=>norm(o.status).includes('CANCEL')).length;
    const st=samuPdfLayout(libs.jsPDF,libs.autoTable,true,'RELATÓRIO MENSAL DE OCORRÊNCIAS — '+label,
      'SAMU 192 Regional Anápolis • Central de rádio • Todas as viaturas (Anápolis e bases descentralizadas)');
    const s=summarizeAgravos(completed);
    samuPdfSection(st,'RESUMO DO MÊS',['Indicador','Quantidade'],[
      ['Ocorrências registradas no mês',rows.length],['Finalizadas (entram nas contagens)',completed.length],
      ['QTA',qta],['Canceladas',canceladas],['Em andamento / outras',rows.length-completed.length-qta-canceladas],
      ['Possível violência doméstica (Maria da Penha) — conferir',s.mariaDaPenha]]);
    const byBase=new Map();completed.forEach(o=>{const b=o.base_snapshot||o.viaturas?.bases?.nome||'—';byBase.set(b,(byBase.get(b)||0)+1)});
    samuPdfSection(st,'ATENDIMENTOS POR BASE (finalizadas)',['Base','Quantidade','%'],
      [...byBase.entries()].sort((a,b)=>b[1]-a[1]).map(([b,n])=>[b,n,pct(n,completed.length)]));
    samuAgravosSections(st,completed,'mês '+label);
    samuPdfSection(st,'TEMPO DE RESPOSTA POR VIATURA (médias, finalizadas)',
      ['Viatura','Base','Atend.','Empenho até saída (J9)','Deslocamento até o local (J9–J10)','No local (J10 até início do retorno)','Retorno à base','Tempo total'],
      monthlyVehicleTimes(completed));
    samuPdfParagraph(st,'TEMPOS: calculados com os horários lançados pelo rádio. Intervalos negativos ou acima de 6 h são descartados (lançamento fora de ordem ou esquecido). '+
      'O tempo "ligação até envio" depende do horário da ligação, que fica no sistema de regulação e não neste sistema.',{size:8});
    const unclassified=completed.filter(o=>classifyOccurrence(o).grupo==='NÃO CLASSIFICADO');
    samuPdfSection(st,'NÃO CLASSIFICADAS — CORRIGIR A NATUREZA: '+unclassified.length,['Nº','Data/hora','Viatura','Natureza digitada'],
      unclassified.map(o=>[o.numero||'—',fmtDateTimeBR(o.acionada_em||o.criado_em),o.viatura_snapshot||o.viaturas?.nome||'—',o.natureza||'(vazia)']));
    const ordered=[...rows].sort((a,b)=>String(a.acionada_em||a.criado_em).localeCompare(String(b.acionada_em||b.criado_em)));
    samuPdfSection(st,'TODAS AS OCORRÊNCIAS DO MÊS',['Nº','Data/hora','Viatura','Base','Natureza digitada','Categoria','Situação'],
      ordered.map(o=>{const c=classifyOccurrence(o);return [o.numero||'—',fmtDateTimeBR(o.acionada_em||o.criado_em),o.viatura_snapshot||o.viaturas?.nome||'—',
        o.base_snapshot||o.viaturas?.bases?.nome||'—',o.natureza||'—',c.categoria+(c.mariaDaPenha?' • POSSÍVEL M. DA PENHA':''),o.status||'—'];}));
    samuPdfParagraph(st,SAMU_REPORT_TIME_DISCLAIMER,{size:8,warning:true});
    const blob=samuPdfFinish(st,'x').output('blob');
    downloadSamuFile(blob,'SAMU_RELATORIO_MENSAL_'+month+'.pdf');
  }catch(e){alert('Não foi possível gerar o relatório mensal: '+(e.message||e));}
  finally{if(btn){btn.disabled=false;btn.textContent=orig;}}
}
async function exportMonthlyCsv(){
  if(!isOperator())return;
  const month=$('#monthlyReportMonth')?.value;
  if(!/^\d{4}-\d{2}$/.test(month||''))return alert('Escolha o mês do relatório.');
  try{
    const rows=await fetchMonthlyOccurrences(month);
    const q=v=>'"'+String(v??'').replace(/"/g,'""')+'"';
    const head=['Numero','Data/hora','Viatura','Base','Natureza digitada','Grupo','Categoria','Possivel Maria da Penha','Situacao','Empenho','Saida (J9)','Local (J10)','Inicio retorno','Retorno base'];
    const lines=[head.map(q).join(';')].concat([...rows].sort((a,b)=>String(a.acionada_em||a.criado_em).localeCompare(String(b.acionada_em||b.criado_em))).map(o=>{
      const c=classifyOccurrence(o);
      return [o.numero,fmtDateTimeBR(o.acionada_em||o.criado_em),o.viatura_snapshot||o.viaturas?.nome,o.base_snapshot||o.viaturas?.bases?.nome,o.natureza,c.grupo,c.categoria,c.mariaDaPenha?'SIM (conferir)':'',o.status,
        fmtDateTimeBR(o.acionada_em),fmtDateTimeBR(o.saida_em),o.qth_nao_informado?'NAO INFORMADO':fmtDateTimeBR(o.chegada_qth_em),fmtDateTimeBR(o.inicio_retorno_em),fmtDateTimeBR(o.retorno_base_em)].map(q).join(';');
    }));
    downloadSamuFile(new Blob(['\ufeff'+lines.join('\r\n')],{type:'text/csv;charset=utf-8'}),'SAMU_OCORRENCIAS_'+month+'.csv');
  }catch(e){alert('Não foi possível gerar a planilha: '+(e.message||e));}
}

let samuPdfReadyFile=null;
function setSamuPdfExportStatus(text,isError=false){
  const element=$('#samuPdfExportStatus');
  if(!element)return;
  element.textContent=text||'';
  element.className='samu-pdf-export-status'+(isError?' error':'')+(text?'':' hidden');
}
function clearSamuPdfReadyFile(){
  samuPdfReadyFile=null;
  $('#samuPdfRetryBtn')?.classList.add('hidden');
  setSamuPdfExportStatus('');
}
function downloadReadySamuPdf(){
  if(offline.afterCommit(()=>downloadReadySamuPdf()))return;
  if(!isOperator()||!samuPdfReadyFile)return;
  downloadSamuFile(samuPdfReadyFile.blob,samuPdfReadyFile.filename);
  setSamuPdfExportStatus('Arquivo '+samuPdfReadyFile.filename+' pronto. Confira a pasta Downloads ou use BAIXAR ARQUIVO PRONTO novamente.');
}
async function exportClosingReport(shift=currentPlantao,{includeBook=true,download=true}={}){
  if(!isOperator()||!shift?.id)return;
  if(samuPdfExportInProgress)return;
  samuPdfExportInProgress=true;
  clearSamuPdfReadyFile();
  const button=$('#closingReportBtn'),pdfButton=$('#exportBtn');
  const originalButton=button?.textContent,originalPdfButton=pdfButton?.textContent;
  if(button)button.disabled=true;
  if(pdfButton)pdfButton.disabled=true;
  try{
    setSamuPdfExportStatus('Preparando os dados do plantão…');
    if(includeBook && button)button.textContent='GERANDO DOCUMENTOS...';
    if(!includeBook && pdfButton)pdfButton.textContent='GERANDO PDF...';
    const record=await fetchSamuReportData(shift);
    const model=samuPdfReportModel(shift,record);
    const libs=await loadSamuPdfLibraries();
    let blob,filename;
    if(includeBook){
      setSamuPdfExportStatus('Gerando Livro oficial e relatório em um único download…');
      // Os dois PDFs permanecem independentes dentro do ZIP:
      // o navegador só precisa autorizar UM download.
      const officialBook=await samuOfficialBookPdf(shift,model,libs);
      const completeReport=samuCompletePdf(shift,model,libs);
      blob=await createSamuPdfArchive([
        {name:samuReportFilename('SAMU_LIVRO_OFICIAL',shift),blob:officialBook},
        {name:samuReportFilename('SAMU_RELATORIO_COMPLETO',shift),blob:completeReport}
      ]);
      filename=samuReportFilename('SAMU_LIVRO_E_RELATORIO',shift).replace(/\.pdf$/i,'.zip');
    }else{
      setSamuPdfExportStatus('Montando as páginas do relatório…');
      blob=samuCompletePdf(shift,model,libs);
      filename=samuReportFilename('SAMU_RELATORIO_COMPLETO',shift);
    }
    if(!blob?.size)throw new Error('O arquivo foi gerado vazio.');
    samuPdfReadyFile={blob,filename,shiftId:shift.id};
    $('#samuPdfRetryBtn')?.classList.remove('hidden');
    if(download)downloadReadySamuPdf();
    return samuPdfReadyFile;
  }catch(error){
    setSamuPdfExportStatus('Falha ao gerar o arquivo: '+(error.message||error),true);
    throw error;
  }finally{
    samuPdfExportInProgress=false;
    if(button){button.disabled=!isOperator()||!currentPlantao;button.textContent=originalButton}
    if(pdfButton){pdfButton.disabled=!isOperator()||!currentPlantao;pdfButton.textContent=originalPdfButton}
  }
}

function exportCSV(){
  const rows=[['Ocorrencia','Viatura','Natureza','Bairro','Destino da vitima','Endereco','Equipe','Status','Saida','QTH','Inicio retorno','Chegada base','Observacao'],
    ...occurrences.map(o=>{
      const v=vehicleById(o.viatura_id);
      return [o.numero||'',v?.nome||o.viatura_snapshot||'',o.natureza||'',o.bairro||'',o.destino||'',o.endereco||'',occurrenceCrewText(o),o.status||'',o.saida_em||'',o.qth_nao_informado?'NÃO INFORMADO':o.chegada_qth_em||'',o.inicio_retorno_em||'',o.retorno_base_em||'',o.observacao||''];
    })
  ];
  const csv=rows.map(r=>r.map(x=>'"'+String(x).replace(/"/g,'""')+'"').join(';')).join('\n');
  const blob=new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'});
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='samu_'+selectedDate()+'.csv';a.click();URL.revokeObjectURL(a.href);
}

/* ---------- realtime ---------- */
let remoteReloadPending=false;
function scheduleReload(){
 remoteReloadPending=true;
 if(reloadTimer)return;
 const refresh=async()=>{
  reloadTimer=null;
  if(!session||!remoteReloadPending)return;
  if(shiftTransitionBusy||offline.status().busy||activeLoads.size||anyDraftModalOpen()||document.querySelector('dialog[open]')||unsavedOperationalScale||unsavedInternalScale||unsavedBook||operatorNotes.pending()){reloadTimer=setTimeout(refresh,1000);return;}
  remoteReloadPending=false;
  try{if(autoFollowCurrentShift)await synchronizeCurrentOperationalShift(true);else await loadAll(selectedDate(),currentPlantao?.turno,true);}
  catch(error){console.warn('Atualização remota adiada',error);}
 };
 reloadTimer=setTimeout(refresh,300);
}
let lastProfessionalRefresh=Date.now();
// Com o tempo real ativo, as mudanças chegam na hora; a recarga periódica é só
// rede de segurança (60 s). Sem tempo real, volta a cada 10 s. Banco pequeno (Nano).
let realtimeLive=false,lastPeriodicReload=Date.now();
setInterval(()=>{if(session&&navigator.onLine&&document.visibilityState==='visible'){const every=realtimeLive?60000:10000;if(Date.now()-lastPeriodicReload<every)return;lastPeriodicReload=Date.now();if(Date.now()-lastProfessionalRefresh>=600000&&!document.querySelector('.modal.show,dialog[open]')){professionals=[];lastProfessionalRefresh=Date.now();}scheduleReload();}},10000);
window.addEventListener('focus',()=>{if(session)scheduleReload();});
window.addEventListener('online',()=>{if(session){offline.synchronize().then(scheduleReload);}});

// Aviso entre computadores SEM consultar o banco (broadcast). Antes, o tempo
// real vigiava 10 tabelas (postgres_changes) e mantinha o processador do banco
// Nano entre 75% e 93% o dia todo (01/12/2026). Quem grava avisa; quem recebe
// recarrega. Se um aviso se perder, a recarga de segurança (60 s) corrige.
function subscribeRealtime(){
  if(realtimeChannel)supabase.removeChannel(realtimeChannel);
  realtimeChannel=supabase.channel('samu-operacional-avisos',{config:{broadcast:{self:false}}})
    .on('broadcast',{event:'mudou'},scheduleReload)
    .subscribe(s=>{if(s==='SUBSCRIBED'){realtimeLive=true;setSync('Banco conectado • avisos entre computadores ativos');scheduleReload();}else if(['CHANNEL_ERROR','TIMED_OUT','CLOSED'].includes(s)){realtimeLive=false;setSync('Reconectando comunicação • atualização periódica ativa','warn');}});
}
function announceChange(){
  try{realtimeChannel?.send({type:'broadcast',event:'mudou',payload:{em:Date.now()}});}catch{}
}

/* ---------- session ---------- */
function showDeviceAccess(message='Este computador ainda precisa de liberação inicial.'){
  $('#auth').classList.remove('hidden');$('#app').classList.add('hidden');
  $('#deviceAccessHint').textContent=message;
  $('#authorizeDeviceBtn').classList.remove('hidden');$('#retryDeviceSessionBtn').classList.remove('hidden');
}
function openDeviceAuthorization(){
  $('#loginForm').classList.remove('hidden');$('#passwordRecoveryForm').classList.add('hidden');
  $('#authMsg').textContent='';
  openModal('deviceAuthorizationModal');$('#loginEmail').focus();
}
function showPasswordRecovery(){
  $('#auth').classList.remove('hidden');
  $('#app').classList.add('hidden');
  $('#loginForm').classList.add('hidden');
  $('#passwordRecoveryForm').classList.remove('hidden');
  $('#authMsg').textContent='Digite uma nova senha de pelo menos 8 caracteres.';
  openModal('deviceAuthorizationModal');
}
async function applySession(s){
  session=s;
  if(passwordRecoveryMode){
    stopOperationalShiftMonitor();
    showPasswordRecovery();
    return;
  }
  if(!s){
    profile=null;
    await offline.clearIdentity();
    stopOperationalShiftMonitor();
    lastOperationalShiftKey='';
    showDeviceAccess();return false;
  }
  requestedLogout=false;
  await offline.setUser(s.user.id,{offline:!!s.offline});
  const {data:p,error:profileError}=await supabase.from('usuarios_perfis').select('*').eq('user_id',s.user.id).maybeSingle();
  if(profileError||!p?.ativo){
    // Mostrar o motivo real: rede/banco fora é diferente de conta não liberada.
    const reason=profileError
      ?'Não foi possível confirmar o acesso agora ('+(profileError.message||'banco não respondeu')+'). Confira a internet e clique em Tentar reabrir.'
      :!p?'Esta conta ('+(s.user?.email||'sem e-mail')+') não tem perfil na central. Peça a liberação ao administrador.'
      :'Esta conta ('+(s.user?.email||'sem e-mail')+') está desativada na central. Peça a liberação ao administrador.';
    $('#authMsg').textContent=reason;
    showDeviceAccess(reason);return false;
  }
  profile=p;
  $('#roleBadge').textContent=p?.papel||'CONSULTA';
  $('#deviceSessionMenu').classList.toggle('hidden',norm(p?.papel)!=='ADMIN');
  $('#auth').classList.add('hidden');$('#app').classList.remove('hidden');
  $('#endShiftBtn').disabled=!isOperator();$('#manualOccBtn').disabled=!isOperator();
  if(!s.offline)await offline.prepare();
  if(!offline.status().prepared){
    $('#authMsg').textContent='A preparação local não terminou. Mantenha a conexão e tente entrar novamente.';
    showDeviceAccess('Não foi possível preparar os dados. Confira a conexão e tente reabrir.');return false;
  }

  // Segue automaticamente o plantão vigente. A virada 07:00/19:00
  // atualiza Escala Operacional e Serviço Interno juntos.
  autoFollowCurrentShift=true;
  manualScaleReference=null;
  pendingScaleReference=null;
  lastOperationalShiftKey='';
  await synchronizeCurrentOperationalShift(true);
  subscribeRealtime();
  startOperationalShiftMonitor();
  if(!s.offline)offline.synchronize();
  closeModal('deviceAuthorizationModal');
  return true;
}

/* ---------- events ---------- */
$('#authorizeDeviceBtn').onclick=openDeviceAuthorization;
$('#retryDeviceSessionBtn').onclick=async()=>{
  const button=$('#retryDeviceSessionBtn');button.disabled=true;
  try{
    const {data}=await supabase.auth.getSession();
    const saved=data?.session||await offline.resumeIdentity();
    await applySession(saved);
  }catch(error){showDeviceAccess(error.message||'Não foi possível reabrir. Confira a conexão.');}
  finally{button.disabled=false;}
};
$('#loginForm').onsubmit=async e=>{
  e.preventDefault();
  const msg=$('#authMsg');
  const btn=$('#loginForm button[type="submit"]');
  msg.textContent='Entrando...';
  if(btn)btn.disabled=true;
  try{
    const {data,error}=await supabase.auth.signInWithPassword({
      email:$('#loginEmail').value.trim(),
      password:$('#loginPass').value
    });
    if(error)throw error;
    if(!data?.session)throw new Error('A autorização não foi concluída. Tente novamente.');
    if(!await applySession(data.session))return;
    $('#loginPass').value='';
    msg.textContent='';
  }catch(error){
    console.error('Falha no login',error);
    msg.textContent=/invalid login credentials/i.test(error?.message||'')
      ? 'E-mail ou senha incorretos. Use Esqueci minha senha para recuperar o acesso.'
      : error?.message||'Não foi possível entrar. Tente novamente.';
  }finally{
    if(btn)btn.disabled=false;
  }
};
$('#forgotPasswordBtn').onclick=async()=>{
  const email=$('#loginEmail').value.trim();
  const msg=$('#authMsg');
  if(!email||!$('#loginEmail').checkValidity()){
    msg.textContent='Informe primeiro um e-mail válido no campo acima.';
    $('#loginEmail').focus();
    return;
  }
  const btn=$('#forgotPasswordBtn');
  btn.disabled=true;
  msg.textContent='Solicitando recuperação de senha...';
  try{
    const redirectTo=window.location.origin+window.location.pathname;
    const {error}=await supabase.auth.resetPasswordForEmail(email,{redirectTo});
    if(error)throw error;
    msg.textContent='Se o e-mail estiver cadastrado, você receberá um link para criar uma nova senha. Verifique também a pasta Spam.';
  }catch(error){
    msg.textContent='Não foi possível enviar o e-mail: '+(error.message||error);
  }finally{btn.disabled=false}
};
$('#passwordRecoveryForm').onsubmit=async e=>{
  e.preventDefault();
  const msg=$('#authMsg');
  const password=$('#recoveryPassword').value;
  const confirmPassword=$('#recoveryPasswordConfirm').value;
  if(password!==confirmPassword){msg.textContent='As duas senhas digitadas são diferentes.';return}
  if(password.length<8){msg.textContent='A nova senha precisa ter pelo menos 8 caracteres.';return}
  const btn=$('#passwordRecoveryForm button[type="submit"]');
  btn.disabled=true;
  msg.textContent='Atualizando senha...';
  try{
    const {error}=await supabase.auth.updateUser({password});
    if(error)throw error;
    passwordRecoveryMode=false;
    await supabase.auth.signOut();
    session=null;
    profile=null;
    $('#recoveryPassword').value='';
    $('#recoveryPasswordConfirm').value='';
    $('#passwordRecoveryForm').classList.add('hidden');
    $('#loginForm').classList.remove('hidden');
    $('#loginPass').value='';
    $('#auth').classList.remove('hidden');
    $('#app').classList.add('hidden');
    window.history.replaceState(null,'',window.location.pathname);
    showDeviceAccess('Senha atualizada. Autorize este computador usando a nova senha.');
    msg.textContent='Senha atualizada com sucesso. Autorize este computador com a nova senha.';
  }catch(error){
    msg.textContent='Não foi possível redefinir a senha: '+(error.message||error);
  }finally{btn.disabled=false}
};
$('#logoutBtn').onclick=async()=>{
  if(!await uiAsk('Desautorizar este computador? Será necessária uma nova liberação para abrir a central aqui.'))return;
  if(offline.status().pending&&!await uiAsk('Existem alterações ainda guardadas neste computador. Ao sair, elas continuarão pendentes nesta conta. Deseja sair?'))return;
  if(!await confirmUnsavedRisk({includeOperational:true,includeInternal:true,includeBook:true,action:'sair do sistema'}))return;
  if(anyDraftModalOpen()&&!await uiAsk('Há uma janela com dados não salvos. Sair mesmo assim?'))return;
  clearSamuPdfReadyFile();
  requestedLogout=true;
  supabase.auth.signOut({scope:'local'});
};
$('#offlineRetry').onclick=()=>offline.retryConflicts().catch(error=>uiAlert(error.message||error));
$('#offlineConflicts').onclick=async event=>{
  const retry=event.target.closest('[data-conflict-retry]'),discard=event.target.closest('[data-conflict-discard]');
  const discardAll=event.target.closest('[data-conflict-discard-all]');
  try{
    if(discardAll){
      const n=offline.status().conflicts.length;
      if(!await uiAsk('Descartar '+(n===1?'a ação que não foi aceita':'as '+n+' ações que não foram aceitas')+' pelo banco?\n\nO que já está gravado no banco não muda. As ações descartadas ficam guardadas em "Baixar cópia das pendências".'))return;
      await offline.discardConflicts();
      return;
    }
    if(retry)await offline.retryConflicts(retry.dataset.conflictRetry);
    if(discard){
      const item=offline.status().conflicts.find(c=>c.id===discard.dataset.conflictDiscard);
      if(!item)return;
      if(!await uiAsk('Descartar somente esta ação?\n\n'+item.label+'\n\nO banco mantém o que foi gravado no outro computador. A ação descartada fica guardada em "Baixar cópia das pendências". As outras ações continuam sendo enviadas.'))return;
      await offline.discardConflict(item.id);
    }
  }catch(error){uiAlert(error.message||error)}
};
$('#offlineExport').onclick=()=>offline.exportPending();
$('#offlineLogin').onclick=()=>{
  openDeviceAuthorization();
  $('#authMsg').textContent='Use a mesma conta que autorizou este computador para sincronizar suas alterações.';
};
$('#offlineArchive').onclick=async()=>{
  if(!await uiAsk('Arquivar TODAS as alterações pendentes deste computador e carregar os dados atuais do servidor? A cópia local será mantida no arquivo de pendências para conferência.'))return;
  await offline.archivePending();
  if(navigator.onLine)await offline.prepare();
  await loadAll(selectedDate(),currentPlantao?.turno);
};
$$('.tab').forEach(b=>b.onclick=()=>openPage(b.dataset.page));
$$('[data-history-view]').forEach(b=>b.onclick=()=>showHistoryView(b.dataset.historyView));

/* ---------- v65: calcular km da transferência (autonomia da viatura) ---------- */
const KM_LIMIT=500,KM_WARN=450;
// Fora de Goiás: destinos comuns de transferência (centro da cidade).
const KM_EXTRA_CITIES={
  'Brasília (DF)':[-15.7939,-47.8828],'Taguatinga (DF)':[-15.8333,-48.0564],'Ceilândia (DF)':[-15.8193,-48.1083],
  'Gama (DF)':[-16.0194,-48.0653],'Sobradinho (DF)':[-15.6531,-47.7916],'Planaltina (DF)':[-15.6203,-47.6526],
  'Uberlândia (MG)':[-18.9186,-48.2772],'Uberaba (MG)':[-19.7472,-47.9381],'Araguari (MG)':[-18.6456,-48.1934],
  'Ituiutaba (MG)':[-18.9689,-49.4653],'Patos de Minas (MG)':[-18.5789,-46.5181],'Paracatu (MG)':[-17.2222,-46.8747],
  'Unaí (MG)':[-16.3575,-46.9061],'Belo Horizonte (MG)':[-19.9167,-43.9345],
  'Palmas (TO)':[-10.1840,-48.3336],'Gurupi (TO)':[-11.7292,-49.0686],'Araguaína (TO)':[-7.1920,-48.2045],
  'Cuiabá (MT)':[-15.6014,-56.0979],'Barra do Garças (MT)':[-15.8900,-52.2567],'Rondonópolis (MT)':[-16.4673,-54.6372],
  'Campo Grande (MS)':[-20.4697,-54.6201],'Barreiras (BA)':[-12.1528,-44.9900],
  'Ribeirão Preto (SP)':[-21.1775,-47.8103],'Franca (SP)':[-20.5386,-47.4008],'São Paulo (SP)':[-23.5505,-46.6333]
};
let kmCities=null,kmReady=false;
const kmRouteCache=new Map();
async function kmLoadCities(){
  if(kmCities)return kmCities;
  if(!cbmData)cbmData=await import('./bombeiros-goias.js?v=20261130-offline-64');
  const goias=Object.entries(cbmData.GOIAS_MUNICIPIOS_COORD).map(([n,c])=>[n,c]);
  kmCities=new Map([...goias,...Object.entries(KM_EXTRA_CITIES)]);
  return kmCities;
}
function kmBaseCities(){
  return ['ANAPOLIS',...REGIONAL_ORDER].map(k=>REGIONAL_COVERAGE_CITY[k]?.label).filter(Boolean);
}
// v65d: busca tolerante — sem acento, palavra faltando ("aguas lindas"), erro pequeno ("anapolos"), sigla do estado.
const KM_SKIP=new Set(['DE','DA','DO','DOS','DAS','E','GO','GOIAS','CIDADE']);
const kmWords=t=>norm(t).replace(/[^A-Z0-9 ]/g,' ').split(/\s+/).filter(Boolean);
function kmEdit(a,b,max){
  if(Math.abs(a.length-b.length)>max)return max+1;
  let prev=Array.from({length:b.length+1},(_,i)=>i);
  for(let i=1;i<=a.length;i++){
    const cur=[i];let best=i;
    for(let j=1;j<=b.length;j++){cur[j]=Math.min(prev[j]+1,cur[j-1]+1,prev[j-1]+(a[i-1]===b[j-1]?0:1));best=Math.min(best,cur[j]);}
    if(best>max)return max+1;prev=cur;
  }
  return prev[b.length];
}
function kmScore(q,name){
  const qn=kmWords(q).join(' '),nn=kmWords(name).join(' ');
  if(!qn)return 0;
  if(nn===qn)return 1000;
  const base=kmWords(name.replace(/\s*\([A-Z]{2}\)$/,'')).join(' ');
  if(base===qn)return 950;
  if(nn.startsWith(qn))return 900-nn.length;
  const qs=kmWords(q).filter(w=>!KM_SKIP.has(w)),ns=kmWords(name);
  if(!qs.length)return 0;
  let total=0;
  for(const w of qs){
    let best=-1;
    for(const n of ns){
      if(n===w)best=Math.max(best,100);
      else if(n.startsWith(w)&&w.length>=2)best=Math.max(best,80);
      else if(w.length>=4){const d=kmEdit(w,n.slice(0,Math.max(w.length,n.length)),w.length>=7?2:1);if(d<=(w.length>=7?2:1))best=Math.max(best,60-d*10);}
    }
    if(best<0)return 0;
    total+=best;
  }
  return Math.round(total/qs.length)*5-ns.length;
}
function kmSearch(text,limit=8){
  if(!kmCities)return [];
  return [...kmCities.keys()].map(n=>({n,s:kmScore(text,n)})).filter(x=>x.s>0)
    .sort((a,b)=>b.s-a.s||a.n.localeCompare(b.n,'pt-BR')).slice(0,limit).map(x=>x.n);
}
function kmFindCity(text){
  const hits=kmSearch(text,2);if(!hits.length)return null;
  if(hits.length===1)return hits[0];
  // Só escolhe sozinho quando não há dúvida; senão pergunta "Qual destas?".
  const s1=kmScore(text,hits[0]),s2=kmScore(text,hits[1]);
  if(s1>=950)return hits[0];
  if(s1>=800&&s2>=800)return null;
  return s1-s2>=20?hits[0]:null;
}
let kmSuggIndex=-1;
function kmShowSugg(){
  const input=$('#kmTo'),list=$('#kmToList');
  const q=input.value.trim();
  const items=q?kmSearch(q):[];
  kmSuggIndex=-1;
  if(!items.length){list.hidden=true;list.innerHTML='';input.setAttribute('aria-expanded','false');input.removeAttribute('aria-activedescendant');
    if(q.length>=3)list.hidden=false,list.innerHTML='<li class="km-sugg-empty" role="option" aria-disabled="true">Nenhuma cidade parecida</li>',input.setAttribute('aria-expanded','true');
    return;}
  list.innerHTML=items.map((n,i)=>'<li id="kmSugg'+i+'" role="option" aria-selected="false" data-km-city="'+esc(n)+'">'+esc(n)+'</li>').join('');
  list.hidden=false;input.setAttribute('aria-expanded','true');
}
function kmHideSugg(){const list=$('#kmToList');list.hidden=true;$('#kmTo').setAttribute('aria-expanded','false');$('#kmTo').removeAttribute('aria-activedescendant');kmSuggIndex=-1;}
function kmPick(name){$('#kmTo').value=name;kmHideSugg();kmCalculate();}
function kmMoveSugg(step){
  const opts=[...$('#kmToList').querySelectorAll('[data-km-city]')];if(!opts.length)return;
  kmSuggIndex=(kmSuggIndex+step+opts.length)%opts.length;
  opts.forEach((o,i)=>o.setAttribute('aria-selected',String(i===kmSuggIndex)));
  $('#kmTo').setAttribute('aria-activedescendant',opts[kmSuggIndex].id);
  opts[kmSuggIndex].scrollIntoView({block:'nearest'});
}
async function initKmCalc(){
  const res=$('#kmResult');
  if(kmReady)return $('#kmTo')?.focus();
  $('#kmLimitText').textContent=KM_LIMIT;
  try{await kmLoadCities();}
  catch(e){res.innerHTML='<p class="km-msg warn">Não carregou a lista de cidades. Recarregue a página.</p>';return;}
  const from=$('#kmFrom');
  from.innerHTML=kmBaseCities().map(n=>{const k=kmFindCity(n)||n;return '<option value="'+esc(k)+'">'+esc(n)+'</option>';}).join('');
  const to=$('#kmTo'),list=$('#kmToList');
  to.oninput=()=>{to.removeAttribute('aria-invalid');kmShowSugg();};
  to.onkeydown=e=>{
    if(list.hidden)return;
    if(e.key==='ArrowDown'){e.preventDefault();kmMoveSugg(1);}
    else if(e.key==='ArrowUp'){e.preventDefault();kmMoveSugg(-1);}
    else if(e.key==='Escape'){kmHideSugg();}
    else if(e.key==='Enter'&&kmSuggIndex>=0){e.preventDefault();kmPick(list.querySelectorAll('[data-km-city]')[kmSuggIndex].dataset.kmCity);}
  };
  to.onblur=()=>setTimeout(kmHideSugg,150);
  // pointerdown: escolhe antes do blur fechar a lista (mouse e toque).
  list.onpointerdown=e=>{const li=e.target.closest('[data-km-city]');if(li){e.preventDefault();kmPick(li.dataset.kmCity);}};
  $('#kmForm').onsubmit=e=>{e.preventDefault();kmCalculate();};
  from.onchange=()=>{if($('#kmTo').value.trim())kmCalculate();};
  kmReady=true;
  $('#kmTo').focus();
}
async function kmRoute(a,b){
  const key=a.join(',')+'|'+b.join(',');
  if(kmRouteCache.has(key))return kmRouteCache.get(key);
  const ctrl=new AbortController();const t=setTimeout(()=>ctrl.abort(),9000);
  try{
    const url='https://router.project-osrm.org/route/v1/driving/'+a[1]+','+a[0]+';'+b[1]+','+b[0]+'?overview=false&alternatives=false&steps=false';
    const r=await fetch(url,{signal:ctrl.signal,referrerPolicy:'no-referrer',credentials:'omit'});
    const j=await r.json();
    if(j.code!=='Ok'||!j.routes?.[0])throw new Error(j.code||'sem rota');
    const out={km:j.routes[0].distance/1000,min:j.routes[0].duration/60,real:true};
    kmRouteCache.set(key,out);return out;
  }catch(e){
    // Sem o serviço de rotas: linha reta + 25% (marcado como estimativa).
    const km=cbmKm(a,b)*1.25;return {km,min:km/75*60,real:false};
  }finally{clearTimeout(t);}
}
function kmFmtTime(min){const h=Math.floor(min/60),m=Math.round(min%60);return h?h+' h '+String(m).padStart(2,'0'):m+' min';}
let kmSeq=0;
async function kmCalculate(){
  const res=$('#kmResult'),to=$('#kmTo'),btn=$('#kmGo');
  const from=$('#kmFrom').value,dest=kmFindCity(to.value);
  kmHideSugg();
  if(!dest){
    const opts=kmSearch(to.value,5);
    to.setAttribute('aria-invalid','true');
    res.innerHTML=opts.length
      ?'<div class="km-msg warn">Qual destas? '+opts.map(n=>'<button type="button" class="km-pick" data-km-city="'+esc(n)+'">'+esc(n)+'</button>').join('')+'</div>'
      :'<p class="km-msg warn">Cidade não encontrada. Confira o nome.</p>';
    res.querySelectorAll('[data-km-city]').forEach(b=>b.onclick=()=>kmPick(b.dataset.kmCity));
    to.focus();return;
  }
  if(norm(dest)===norm(from)){res.innerHTML='<p class="km-msg">Origem e destino são a mesma cidade.</p>';return;}
  to.value=dest;
  const seq=++kmSeq;btn.disabled=true;btn.textContent='CALCULANDO…';
  res.innerHTML='<p class="km-msg">Calculando a rota…</p>';
  try{
    const r=await kmRoute(kmCities.get(from),kmCities.get(dest));
    if(seq!==kmSeq)return;
    const ida=Math.round(r.km),total=ida*2;
    const st=total>KM_LIMIT?'no':total>KM_WARN?'limit':'ok';
    const label={ok:'DÁ PARA FAZER',limit:'NO LIMITE',no:'NÃO DÁ'}[st];
    const icon={ok:'✅',limit:'⚠️',no:'❌'}[st];
    const note=st==='no'?'Passa '+(total-KM_LIMIT)+' km do limite de '+KM_LIMIT+' km':
      st==='limit'?'Sobram só '+(KM_LIMIT-total)+' km de folga':'Sobram '+(KM_LIMIT-total)+' km de folga';
    const pct=Math.min(100,Math.round(total/KM_LIMIT*100));
    const maps='https://www.google.com/maps/dir/?api=1&origin='+encodeURIComponent(from.replace(/\s*\(([A-Z]{2})\)$/,', $1')+(/\([A-Z]{2}\)$/.test(from)?'':', Goiás')+', Brasil')+
      '&destination='+encodeURIComponent(dest.replace(/\s*\(([A-Z]{2})\)$/,', $1')+(/\([A-Z]{2}\)$/.test(dest)?'':', Goiás')+', Brasil')+'&travelmode=driving';
    res.innerHTML='<article class="km-card '+st+'">'+
      '<div class="km-route"><b>'+esc(kmBaseCities().find(n=>norm(n)===norm(from))||from)+'</b><span aria-hidden="true">→</span><b>'+esc(dest)+'</b>'+
        (r.real?'':'<span class="km-est">estimativa</span>')+'</div>'+
      '<dl class="km-nums"><div><dt>Ida</dt><dd>'+ida+' km</dd></div><div><dt>Volta</dt><dd>'+ida+' km</dd></div>'+
        '<div class="total"><dt>Total</dt><dd>'+total+' km</dd></div><div><dt>Tempo ida</dt><dd>≈ '+kmFmtTime(r.min)+'</dd></div></dl>'+
      '<div class="km-bar" role="img" aria-label="'+total+' de '+KM_LIMIT+' km"><span style="width:'+pct+'%"></span></div>'+
      '<div class="km-verdict"><span class="km-badge">'+icon+' '+label+'</span><span>'+note+'</span></div>'+
      '<a class="cbm-route" target="_blank" rel="noopener noreferrer" href="'+maps+'">Conferir rota no Maps ↗</a>'+
      '</article>';
  }finally{if(seq===kmSeq){btn.disabled=false;btn.textContent='CALCULAR';}}
}
// Telas mais limpas (05/12): blocos pouco usados ficam recolhidos.
$('#toggleScaleReferenceBtn')?.addEventListener('click',()=>{
  const box=$('#toggleScaleReferenceBtn').closest('.express-controls');
  box?.classList.toggle('is-open');
});
// v59: a lista da equipe escalada fica sempre aberta (botão Mostrar/Esconder retirado).
$$('[data-open-page]').forEach(b=>b.onclick=()=>openPage(b.dataset.openPage));
$$('[data-close-modal]').forEach(b=>b.onclick=()=>requestCloseModal(b.dataset.closeModal));
$$('.modal').forEach(m=>m.addEventListener('click',e=>{if(e.target===m)requestCloseModal(m.id)}));
$('#shiftDate').onchange=async()=>{
  const previous=currentPlantao?.data_plantao||operationalShiftContext().date;
  if(shouldBlockDateNavigation(currentPlantao,$('#shiftDate').value)){
    $('#shiftDate').value=previous;
    alert('PLANTÃO AINDA ABERTO\n\nPara proteger equipes, ocorrências e o Livro, a troca de data fica bloqueada enquanto o plantão não for encerrado. Use ENCERRAR PLANTÃO / ENVIAR LIVRO para concluir e avançar.');
    return;
  }
  if(!await confirmUnsavedRisk({includeOperational:true,includeInternal:true,includeBook:true,action:'trocar a data do plantão'})){
    $('#shiftDate').value=previous;
    return;
  }
  const ctx=operationalShiftContext();
  const date=$('#shiftDate').value;
  clearSamuPdfReadyFile();
  // Mudança deliberada de data/plantão restaura as referências automáticas.
  manualScaleReference=null;
  pendingScaleReference=null;
  autoFollowCurrentShift=date===ctx.date;
  if(autoFollowCurrentShift){
    await synchronizeCurrentOperationalShift(true);
  }else{
    lastOperationalShiftKey='';
    syncDateAndAla(date,$('#expressTurno')?.value||ctx.turno);
    await loadAll(date);
    await loadExpressScale();
  }
};
if($('#monthlyReportMonth')&&!$('#monthlyReportMonth').value){const d=new Date();d.setDate(1);d.setMonth(d.getMonth()-1);$('#monthlyReportMonth').value=d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0');}
if($('#monthlyReportBtn'))$('#monthlyReportBtn').onclick=()=>exportMonthlyReport();
if($('#monthlyCsvBtn'))$('#monthlyCsvBtn').onclick=()=>exportMonthlyCsv();
$('#exportBtn').onclick=()=>exportClosingReport(currentPlantao,{includeBook:false}).catch(error=>alert('Não foi possível gerar o PDF: '+(error.message||error)));
$('#closingReportBtn').onclick=()=>exportClosingReport().catch(error=>alert('Não foi possível gerar o relatório: '+(error.message||error)));$('#samuPdfRetryBtn').onclick=downloadReadySamuPdf;$('#endShiftBtn').onclick=endShift;$('#manualOccBtn').onclick=()=>openLateOccurrence();
$('#shiftTransitionAcknowledge').onchange=updateShiftTransitionButtons;
$('#shiftEndOnlyBtn').onclick=()=>executeShiftTransition('end');
$('#shiftEndStartBtn').onclick=()=>executeShiftTransition('end_start');
$('#shiftStartOnlyBtn').onclick=()=>executeShiftTransition('start');
$('#shiftReopenBtn').onclick=()=>executeShiftTransition('reopen');
$('#regionalBtn')?.addEventListener('click',()=>$('#regionalIntegrated').scrollIntoView({behavior:'smooth',block:'start'}));
$('#rotationCriterion').onchange=e=>persistRotationCriterion(e.target.value);
$('#earlyExitTime').oninput=updateEarlyExitPreview;
$('#earlyExitExtra').onchange=updateEarlyExitPreview;
$('#earlyExitSaveBtn').onclick=saveEarlyExit;
$('#earlyExitRemoveBtn').onclick=removeEarlyExit;
$('#manualRotationSave').onclick=()=>persistManualQueue();
$('#manualRotationReset').onclick=async()=>{if(await uiAsk('Cancelar a prioridade manual desta fila e voltar ao revezamento automático?'))persistManualQueue(true)};
$('#teamReloadBtn').onclick=async()=>{
  if(!await confirmUnsavedRisk({includeOperational:true,includeInternal:true,action:'atualizar a equipe'}))return;
  autoFollowCurrentShift?synchronizeCurrentOperationalShift(true):loadAll(selectedDate());
};
$('#saveOcc').onclick=async()=>actionFailed(await saveOccurrence());$('#occVehicleSelect').onchange=renderDispatchCrewPanel;
$('#occImportRaw').addEventListener('input', importRegulationText);
$('#occImportClearBtn').onclick=resetRegulationImport;
['occImportLogradouro','occImportComplemento','occImportReferencia'].forEach(id =>
  $('#' + id).addEventListener('input',syncRegulationAddress));
Object.values(regulationImportFieldIds).forEach(id => $('#' + id).addEventListener('input',paintImportMissing));
$('#saveTeam').onclick=saveQuickTeam;$('#saveOccEdit').onclick=saveOccurrenceEdit;
$('#occNumberCorrectForm').onsubmit=async e=>{e.preventDefault();await saveNumberCorrection()};
$('#occCrewCorrectForm').onsubmit=async e=>{e.preventDefault();await saveOccurrenceCrewCorrection()};
$$('input[name="occEffortWeight"]').forEach(r=>r.onchange=refreshEffortArrival);
$('#confirmOccEffortBtn').onclick=confirmEffortArrival;
$('#victimDestinationChoice').onchange=refreshVictimDestinationChoice;
$('#saveVictimDestinationBtn').onclick=saveVictimDestination;
$('#loadScaleBtn').onclick=askToApplyScaleReference;
$('#autoScaleReferenceBtn').onclick=()=>restoreAutomaticScaleReference().catch(e=>alert(e.message||e));
$('#scaleReferenceAcknowledge').onchange=()=>{$('#applyScaleReferenceBtn').disabled=!$('#scaleReferenceAcknowledge').checked};
$('#applyScaleReferenceBtn').onclick=()=>applyManualScaleReference().catch(e=>alert(e.message||e));
['#expressAla','#expressTurno'].forEach(sel=>{
  $(sel).addEventListener('change',()=>{
    $('#expressStatus').className='express-status warn';
    $('#expressStatus').textContent='Escolha preparada. Clique em APLICAR ESCALA para revisar o aviso e confirmar com CIENTE.';
  });
});
$('#openBulkRotationBtn').onclick=openCrewReorganization;
$('#crewReorganizationType').onchange=renderCrewReorganization;
$('#crewReorganizationMode').onchange=renderCrewReorganization;
$('#crewReorganizationApply').onclick=applyCrewReorganization;
$('#crewReorganizationAdvanced').onclick=()=>{closeModal('crewReorganizationModal');openBulkRotationModal('TODOS');};
$('#bulkRotationScope').onchange=renderBulkRotationPreview;
$('#bulkRotationAcknowledge').onchange=()=>{
  $('#bulkRotationApplyBtn').disabled=!$('#bulkRotationAcknowledge').checked||!bulkRotationDraft?.ids.length;
};
$('#bulkRotationApplyBtn').onclick=applyBulkRotation;
// v59: digitar cancela a pergunta fixo/revezamento; o foco não apaga a pergunta aberta.
// v59: um clique põe todos os técnicos selecionados em revezamento.
// v59: TODOS EM REVEZAMENTO vale para os técnicos já gravados fixos nas USB de Anápolis
// e para os que ainda estão na prévia. Quem está em ocorrência fica como está.
function fixedUsbNursingRows(){
  return activeTeamRows().filter(m=>{
    const v=m.viatura_id?vehicleById(m.viatura_id):null;
    return v&&isAnapolisVehicle(v)&&vehicleType(v).includes('USB')&&['tech','nurse'].includes(teamRoleKey(m))&&!isRotationMember(m);
  });
}
$('#expressTechAllRotationBtn')?.addEventListener('click',async()=>{
  if(!canEditOpenShift())return;
  expressTechSelected.forEach(item=>{item.mode='REVEZAMENTO';item.vehicleId='';});
  const busy=busyVehicleByPerson();
  const rows=fixedUsbNursingRows();
  const free=rows.filter(m=>!busy.has(m.profissional_id));
  const held=rows.filter(m=>busy.has(m.profissional_id));
  if(free.length&&!await uiAsk('Colocar em REVEZAMENTO:\n\n'+free.map(m=>(displayName(m.profissionais)||m.nome_snapshot)+' ('+(vehicleById(m.viatura_id)?.nome||'')+')').join('\n')+
    (held.length?'\n\nFicam como estão (em ocorrência): '+held.map(m=>displayName(m.profissionais)||m.nome_snapshot).join(', '):'')+'\n\nConfirma?'))return;
  try{
    await offline.userAction('Técnicos em revezamento',async()=>{
      for(const m of free){
        const pro=professionals.find(p=>p.id===m.profissional_id)||{id:m.profissional_id,nome_completo:m.nome_snapshot};
        await putProfessionalInRotation(pro,'USB_TECNICO',m.funcao||'Técnico de Enfermagem');
      }
      return true;
    });
  }catch(e){alert('Não foi possível colocar em revezamento: '+(e.message||e));}
  renderExpressSelected();
  if(free.length){await loadAll(selectedDate());await loadExpressScale();}
  maybeAutoSaveExpress();
});
$('#expressTechSearch').oninput=e=>{delete $('#expressTechResults').dataset.picker;expressSearch('tech',e.target.value);};$('#expressNurseSearch').oninput=e=>{delete $('#expressNurseResults').dataset.picker;expressSearch('nurse',e.target.value);};
$('#expressTechAddBtn').onclick=()=>openExpressRegistration('tech');
$('#expressNurseAddBtn').onclick=()=>openExpressRegistration('nurse');
$('#applyExpressPreviewBtn').onclick=()=>{$('#expressStatus').className='express-status ok';$('#expressStatus').innerHTML='<b>Prévia preparada:</b> '+expressTechSelected.size+' técnico(s)/enfermeiro(s) para USB e '+expressNurseSelected.size+' enfermeiro(s) para USA. Clique em CONFIRMAR para gravar.'};
$('#confirmExpressBtn').onclick=confirmExpress;
$('#confirmExpressTopBtn').onclick=confirmExpress;
$('#teamSearch').oninput=e=>renderTeamSearch(e.target.value);$('#clearTeamSearchBtn').onclick=()=>{$('#teamSearch').value='';$('#teamSearchResults').classList.remove('show');$('#teamSearchResults').innerHTML=''};
$('#assignRole').onchange=()=>{configureAssignModes($('#assignRole').value);$('#assignMode').value='FIXO';$('#assignVehicleWrap').classList.remove('hidden');};
$('#assignMode').onchange=()=>$('#assignVehicleWrap').classList.toggle('hidden',$('#assignMode').value!=='FIXO');
$('#confirmAssignBtn').onclick=confirmAssign;$('#saveIndividualOccBtn').onclick=saveIndividualOccurrence;
$('#lateOccVehicle').onchange=e=>{$('#lateOccError').textContent='';renderLateOccCrew(e.target.value);};
$('#lateOccNature').oninput=renderLateOccNature;
$('#lateOccNatureResults').onclick=e=>{const b=e.target.closest('[data-late-nat]');if(!b)return;
  $('#lateOccNature').value=b.dataset.lateNat;$('#lateOccNatureResults').classList.remove('show');$('#lateOccNature').focus();};
$('#lateOccDest').onchange=e=>{const other=e.target.value==='OUTROS';$('#lateOccDestOtherField').hidden=!other;if(other)$('#lateOccDestOther').focus();};
$('#lateOccForm').onsubmit=e=>{e.preventDefault();saveLateOccurrence();};
$('#regRole').onchange=renderRegistry;$('#registerProfessionalBtn').onclick=registerProfessional;
$$('.scale-scope-btn').forEach(b=>b.onclick=()=>showTeamScope(b.dataset.teamScope));
$('#internalReloadBtn').onclick=async()=>{
  if(!await confirmUnsavedRisk({includeInternal:true,action:'recarregar o Serviço Interno'}))return;
  loadBookData().then(()=>{renderInternalEditors();renderBook();renderScaleConfirmationStates()});
};
$('#confirmInternalBtn').onclick=()=>confirmInternalTeam('#teamInternalEditor');
$('#confirmInternalBookBtn').onclick=()=>confirmInternalTeam('#internalScaleEditor');
$('#saveBookBtn').onclick=saveBook;$('#printBookBtn').onclick=()=>window.print();
$('#bookObs').addEventListener('input',()=>{unsavedBook=true});
$('#expressPermutaSearch').oninput=expressPermutaAutocomplete;
$('#expressPermutaSearch').onfocus=()=>{if(!$('#expressPermutaProId').value)expressPermutaAutocomplete();};
$$('#expressPermutaModeButtons [data-permuta-mode]').forEach(button=>{
  button.onclick=()=>setExpressPermutaMode(button.dataset.permutaMode);
});
$('#saveExpressPermutaBtn').onclick=saveExpressPermuta;
document.addEventListener('click',e=>{
  const b=e.target.closest('[data-permuta-review]');
  if(!b)return;
  e.preventDefault();e.stopPropagation();
  // v59: a decisão de permuta/extra é feita na aba de montar equipe.
  if(b.closest('#team,.modal,dialog,[role="dialog"]'))reviewDriverPermutas({force:true});
  else goToTeamForVehicle(b.closest('[data-v]')?.dataset.v||'',{review:true});
},true);
$('#removeExpressDriverBtn').onclick=removeExpressDriver;
$('#regionalWhatsappParse').onclick=parseRegionalWhatsappIntoTeam;
$('#regionalWhatsappApply').onclick=saveRegionalWhatsappIntoTeam;
$('#regionalWhatsappClear').onclick=()=>{
  const v=vehicleById(selectedTeamVehicle);
  resetRegionalWhatsappImporter(v);
  if(v)openTeamModal(v.id).catch(error=>console.error(error));
};
function scheduleRegionalWhatsappParse(delay=200){
  clearTimeout(regionalWhatsappParseTimer);
  $('#regionalWhatsappApply').disabled=true;
  if($('#regionalWhatsappRaw').value.trim()){ $('#saveTeam').disabled=true;$('#saveTeam').classList.add('hidden');$('#teamModal .quick-team-grid').classList.add('hidden'); }
  regionalWhatsappParseTimer=setTimeout(parseRegionalWhatsappIntoTeam,delay);
}
$('#regionalWhatsappRaw').addEventListener('input',()=>scheduleRegionalWhatsappParse());
$('#regionalWhatsappRaw').addEventListener('paste',()=>scheduleRegionalWhatsappParse(0));
$('#saveQuickRegisterBtn').onclick=saveQuickRegistration;

window.addEventListener('beforeunload',e=>{
  const page=document.querySelector('.page.active')?.id||'';
  const unconfirmedScalePage=false;
  if(offline.status().busy||unsavedOperationalScale||unsavedInternalScale||unsavedBook||operatorNotes.pending()||anyDraftModalOpen()||unconfirmedScalePage){
    e.preventDefault();
    e.returnValue='';
  }
});

document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='visible'&&session&&autoFollowCurrentShift){
    const key=operationalShiftKey();
    if(key!==lastClockShiftKey || !currentPlantao){
      synchronizeCurrentOperationalShift().catch(console.error);
    }
  }
});

supabase.auth.onAuthStateChange((event,s)=>{
  // Consultas ao Supabase precisam ocorrer fora do callback de autenticação.
  setTimeout(async()=>{
    if(event==='PASSWORD_RECOVERY'){
      passwordRecoveryMode=true;
      showPasswordRecovery();
      return;
    }
    if(passwordRecoveryMode)return;
    if(!s&&!requestedLogout&&(!navigator.onLine||!offline.status().connected)){
      const cached=await offline.resumeIdentity();
      if(cached){await applySession(cached);return;}
    }
    if(session?.access_token===s?.access_token)return;
    applySession(s).catch(error=>{
      console.error('Falha ao carregar sessão',error);
      $('#authMsg').textContent=error?.message||'Não foi possível carregar o acesso. Tente novamente.';
    });
  },0);
});
prepareOfflineShell(value=>offline.setShellReady(value)).catch(error=>{
  console.error('Preparação da abertura offline:',error);
});
const initialAuth=await Promise.race([
  supabase.auth.getSession(),
  new Promise(resolve=>setTimeout(()=>resolve({data:{session:null}}),5000))
]);
const initialSession=initialAuth.data?.session||await offline.resumeIdentity();
await applySession(initialSession).catch(error=>{
  $('#authMsg').textContent='Não foi possível preparar os dados locais: '+error.message;
  showDeviceAccess('Não foi possível reabrir os dados locais. Confira a conexão e tente novamente.');
});

$('#reviewNamesBtn').onclick=()=>openNamesReview({client:remoteSupabase,canEdit:isOperator(),isReady:()=>navigator.onLine&&!offline.status().pending&&!offline.status().busy,afterSave:async()=>{await offline.prepare(currentPlantao?.id);professionals=[];await loadAll(selectedDate());}});

function bindSummaryEditors(root){
 root.querySelectorAll('[data-summary-occ-edit]').forEach(b=>b.onclick=()=>editOccurrenceTimes(b.dataset.summaryOccEdit));
 root.querySelectorAll('[data-summary-team-edit]').forEach(b=>b.onclick=()=>{
  const v=vehicleById(b.dataset.summaryTeamEdit),o=v?activeOccurrence(v):null;
  if(o)openOccurrenceCrewCorrection(o.id);else goToTeamForVehicle(b.dataset.summaryTeamEdit);
 });
}
function editOccurrenceTimes(id){
 if(!isOperator())return;
 const row=occurrences.find(o=>o.id===id);if(!row)return;
 openOccurrenceEditor(row,async values=>{
  const result=await offline.userAction('Corrigir dados e horários da ocorrência',async()=>{
   if(!canEditOpenShift())throw new Error('Reabra o plantão antes de corrigir seus registros.');
   let query=supabase.from('ocorrencias').update({...values,observacao:(row.observacao||'')+'\nCorreção em '+new Date().toISOString()+': '+JSON.stringify({antes:Object.fromEntries(Object.keys(values).map(key=>[key,row[key]??null])),depois:values}),qth_nao_informado:values.chegada_qth_em?false:row.qth_nao_informado}).eq('id',row.id).eq('status',row.status);
   for(const key of ['numero','natureza','observacao','acionada_em','saida_em','chegada_qth_em','inicio_retorno_em','retorno_base_em'])query=row[key]==null?query.is(key,null):query.eq(key,row[key]);
   const result=await query.select('id').maybeSingle();if(result.error)throw result.error;if(!result.data)throw new Error('Registro alterado em outro computador. Reabra a edição.');
   await loadAll(selectedDate(),currentPlantao?.turno,true);
  });if(result?.error)throw new Error(result.error.message);
 });
}

/* v59: navegar nas listas de busca pelo teclado (setas + Enter), sem mouse (15/12).
   Vale para todo campo de busca com lista suspensa. Depois de escolher,
   o cursor continua no mesmo campo para buscar o próximo nome. */
function keyboardResultsBox(input){
  if(input.id==='teamSearch')return $('#teamSearchResults');
  const shell=input.closest('.autocomplete-shell')?.querySelector('.autocomplete-results');
  if(shell)return shell;
  // v59y: janela "Editar equipe" (inclusive bases descentralizadas): lista fica no mesmo quadro do campo.
  return input.closest('.quick-team-field')?.querySelector('.autocomplete-results')||null;
}
document.addEventListener('keydown',e=>{
  const input=e.target;
  if(!(input instanceof HTMLInputElement)||!['ArrowDown','ArrowUp','Enter','Escape'].includes(e.key))return;
  const box=keyboardResultsBox(input);
  if(!box)return;
  const items=[...box.querySelectorAll('button')].filter(b=>!b.disabled&&b.offsetParent!==null);
  if(!items.length)return;
  let index=items.findIndex(b=>b.classList.contains('is-kbd'));
  if(e.key==='Escape'){box.classList.remove('show');items.forEach(b=>b.classList.remove('is-kbd'));if(box.dataset.picker){delete box.dataset.picker;input.value='';}return;}
  if(e.key==='Enter'){
    const pick=index>=0?items[index]:(items.filter(b=>b.classList.contains('autocomplete-result')).length===1?items.find(b=>b.classList.contains('autocomplete-result')):null);
    if(!pick)return;
    e.preventDefault();e.stopPropagation();
    pick.click();
    setTimeout(()=>{
      if(!document.body.contains(input))return;
      const otherModal=[...document.querySelectorAll('.modal.show')].some(m=>!m.contains(input));
      if(!otherModal)input.focus();
    },0);
    return;
  }
  e.preventDefault();
  index=e.key==='ArrowDown'?(index+1)%items.length:(index<=0?items.length-1:index-1);
  items.forEach((b,i)=>b.classList.toggle('is-kbd',i===index));
  items[index].scrollIntoView({block:'nearest'});
},true);
// v59: clicar com o mouse num nome/opção da lista não tira o cursor do campo de busca.
document.addEventListener('mousedown',e=>{
  if(e.button===0&&e.target.closest('.autocomplete-results button,.team-search-results button'))e.preventDefault();
},true);

/* ---------- v59: TODOS EM REVEZAMENTO / VOLTAR AO NORMAL por grupo (16/12) ----------
   Grupos de Anápolis: USA_CONDUTOR, USB_CONDUTOR, USB_TECNICO, USA_ENFERMEIRO.
   Ao ir para o revezamento, a viatura de cada um fica anotada na observação
   ([ANTES-REV:id]); "voltar ao normal" devolve cada um para a mesma viatura.
   v59t: quem está em ocorrência também vai para o revezamento; a ocorrência
   em andamento conta para ele ao finalizar (creditOccurrence, por profissional).
   No "voltar ao normal" quem está em ocorrência fica como está. A marca de permuta é preservada. */
const GROUP_ROTATION_LABELS={USA_CONDUTOR:'condutores das USA',USB_CONDUTOR:'condutores das USB',USB_TECNICO:'técnicos e técnicas das USB',USA_ENFERMEIRO:'enfermeiros e enfermeiras das USA'};
function groupFixedRows(key){return activeTeamRows().filter(m=>bulkRotationGroup(m)===key);}
function rotationGroupKeyOf(m){
  if(!isRotationMember(m))return null;
  const g=String(m.grupo_revezamento||'').toUpperCase();
  if(teamRoleKey(m)==='driver')return g.startsWith('USA')?'USA_CONDUTOR':g.startsWith('USB')?'USB_CONDUTOR':null;
  if(g.includes('USB_TECNICO'))return 'USB_TECNICO';
  if(teamRoleKey(m)==='nurse'&&g.startsWith('USA'))return 'USA_ENFERMEIRO';
  return null;
}
function previousFixedVehicle(m){
  const marks=[...String(m.observacao||'').matchAll(/\[(?:ANTES-REV|POOL-ANTES):([0-9a-f-]{36})\]/gi)];
  const last=marks.length?vehicleById(marks[marks.length-1][1]):null;
  if(last)return last;
  return teamRoleKey(m)==='driver'?previousVehicleOf(m):null;
}
function groupRestorableRows(key){
  return activeTeamRows().filter(m=>rotationGroupKeyOf(m)===key&&previousFixedVehicle(m));
}
function groupRotationButtonsHtml(key){
  if(!key||!canEditQuiet())return '';
  const fixed=groupFixedRows(key).length,back=groupRestorableRows(key).length;
  return (fixed?'<button type="button" class="group-rotation-btn" data-group-rotate="'+key+'">↻ TODOS EM REVEZAMENTO ('+fixed+')</button>':'')+
    (back?'<button type="button" class="group-restore-btn" data-group-restore="'+key+'">↩ VOLTAR AO NORMAL ('+back+')</button>':'');
}
function rotationStamp(){
  return '['+new Date().toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'})+' — Brasília]';
}
function sameSeatRole(m,key){
  const r=teamRoleKey(m);
  if(key.endsWith('_CONDUTOR'))return r==='driver';
  if(key==='USB_TECNICO')return r==='tech'||r==='nurse';
  return r==='nurse';
}
let groupRotationBusy=false;
async function applyGroupRotation(key,restore,onlyId=null){
  if(groupRotationBusy)return;
  groupRotationBusy=true;
  try{return await applyGroupRotationInner(key,restore,onlyId);}finally{groupRotationBusy=false;}
}
async function applyGroupRotationInner(key,restore,onlyId=null){
  if(!canEditOpenShift())return;
  const busy=busyVehicleByPerson();
  const label=GROUP_ROTATION_LABELS[key]||key;
  const rows=(restore?groupRestorableRows(key):groupFixedRows(key)).filter(m=>!onlyId||m.id===onlyId);
  const free=restore?rows.filter(m=>!busy.has(m.profissional_id)):rows,held=restore?rows.filter(m=>busy.has(m.profissional_id)):[];
  const name=m=>displayName(m.profissionais)||m.nome_snapshot||'—';
  const plan=[],blocked=[];
  if(restore){
    const taken=new Set();
    for(const m of free){
      const v=previousFixedVehicle(m);
      const occupied=activeTeamRows().some(x=>x.id!==m.id&&x.viatura_id===v.id&&!isRotationMember(x)&&sameSeatRole(x,key));
      if(occupied||taken.has(v.id)){blocked.push(name(m)+' (a '+v.nome+' já tem alguém)');continue;}
      taken.add(v.id);plan.push({m,v});
    }
  }else free.forEach(m=>plan.push({m,v:vehicleById(m.viatura_id)}));
  if(!plan.length)return alert('Nada para alterar nos '+label+'.'+(held.length?'\n\nEm ocorrência (ficam como estão): '+held.map(name).join(', '):'')+(blocked.length?'\n\nNão voltaram: '+blocked.join(', '):''));
  const text=(restore?'VOLTAR AO NORMAL — '+label+'\n\n':'TODOS EM REVEZAMENTO — '+label+'\n\n')+
    plan.map(({m,v})=>restore?name(m)+' → volta fixo na '+(v.nome||v.codigo):name(m)+' (sai da '+(v?.nome||'viatura')+') → revezamento'+
      (busy.has(m.profissional_id)?'  — EM OCORRÊNCIA: entra na fila quando voltar, já contando esta ocorrência':'')).join('\n')+
    (held.length?'\n\nFicam como estão (em ocorrência): '+held.map(name).join(', '):'')+
    (blocked.length?'\n\nNão voltam agora: '+blocked.join(', '):'')+'\n\nConfirma?';
  if(!onlyId&&!await uiAsk(text))return;
  const type=key.slice(0,3);
  try{
    await offline.userAction(restore?'Voltar ao normal ('+label+')':'Todos em revezamento ('+label+')',async()=>{
      for(const {m,v} of plan){
        const prevObs=restore?String(m.observacao||'').replace(/\[POOL-ANTES:/gi,'[POOL-FEITO:').replace(/\[ANTES-REV:/gi,'[REV-FEITO:'):m.observacao;
        const obs=(prevObs?prevObs+'\n':'')+rotationStamp()+(restore
          ?' Voltou do revezamento para '+(v.nome||v.codigo)+'.'
          :' Fixo em '+(v?.nome||'viatura')+' → revezamento '+type+' [ANTES-REV:'+(v?.id||'')+']');
        const patch=restore
          ?{tipo_escala:'FIXO EM VIATURA',viatura_id:v.id,viatura_snapshot:v.nome,grupo_revezamento:null,revezamento_tipo_viatura:null,observacao:obs}
          :{tipo_escala:'REVEZAMENTO',viatura_id:null,viatura_snapshot:null,grupo_revezamento:key,revezamento_tipo_viatura:type,observacao:obs,
            ordem_inicial:m.ordem_inicial??(Number.isFinite(Number(v?.ordem_exibicao))?Number(v.ordem_exibicao):null)};
        const {data,error}=await supabase.from('equipe_plantao').update(patch).eq('id',m.id).eq('status','ATIVO').select('id').maybeSingle();
        if(error||!data)throw error||new Error('A escala de '+name(m)+' foi alterada. Atualize e tente de novo.');
      }
      return true;
    });
  }catch(e){alert('Não foi possível concluir: '+(e.message||e)+'\n\nAtualize a escala e confira.');}
  markOperationalDirty();
  await loadAll(selectedDate());await loadExpressScale();
  if(restore&&key.endsWith('_CONDUTOR'))await autoOffDriversPool(!onlyId);
  if(restore&&onlyId)await settleNoDriver().catch(error=>alert(error.message||error));
  await refreshBookProjection().catch(()=>{});
}
// v60w: condutores de USA e USB de volta ao normal → modo extraordinário desliga sozinho.
async function autoOffDriversPool(force=false){
  if(!driversPooled())return;
  // v62: desliga quando nenhum condutor que era FIXO continua no revezamento esperando voltar (marcas ainda abertas).
  const waiting=activeTeamRows().some(m=>teamRoleKey(m)==='driver'&&isRotationMember(m)&&/\[(?:POOL-ANTES|ANTES-REV):/i.test(String(m.observacao||'')));
  if(waiting)return;
  // Ligado sem mover ninguém: um FIXO isolado não desliga; VOLTAR AO NORMAL (force) desliga.
  if(!force&&!String(currentPlantao.obs_revezamento||'').includes(DRIVERS_POOL_AUTO))return;
  const {error}=await writeObsRevezamento(obs=>obs.split(DRIVERS_POOL_TAG).join('').split(DRIVERS_POOL_AUTO).join(''));
  if(error)return;
  setSync('Modo extraordinário desligado: todos os fixos voltaram','warn');
  await loadAll(selectedDate());await loadExpressScale().catch(()=>{});
}
document.addEventListener('click',e=>{
  const rot=e.target.closest('[data-group-rotate]'),back=e.target.closest('[data-group-restore]');
  if(!rot&&!back)return;
  e.preventDefault();e.stopPropagation();
  applyGroupRotation((rot||back).dataset.groupRotate||(rot||back).dataset.groupRestore,!!back);
},true);
