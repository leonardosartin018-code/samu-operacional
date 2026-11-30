import {hasProfessionalFunction} from './professional-functions.js';
const norm=value=>String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().trim();
export const rosterRole=row=>{
  const value=norm(row.funcao);
  return value.includes('MOTOL')?'moto':value.includes('COND')?'driver':
    value.includes('TECN')?'tech':value.includes('ENFER')?'nurse':value.includes('MED')?'doctor':'other';
};
const rotating=row=>norm(row.tipo_escala).includes('REVEZ');
export function buildCrewReorganization({members,vehicles,choices,type='USB',busyByPerson=new Map(),reason='',at,actor='OPERADOR'}){
  if(!['USB','USA'].includes(type))throw new Error('Grupo de viaturas inválido.');
  const people=new Map(members.map(m=>[m.id,m])),fleet=new Map(vehicles.map(v=>[v.id,v]));
  const changes=[],used=new Set(),touched=new Set(),next=new Map(members.map(m=>[m.id,{...m}]));
  const anapolis=v=>v&&norm(v.bases?.nome)==='ANAPOLIS'&&v.ativo!==false;
  for(const choice of choices){
    const row=people.get(choice.id);
    if(!row||norm(row.status)!=='ATIVO'||used.has(row.id))throw new Error('A seleção mudou ou contém um integrante repetido.');
    if(members.filter(m=>m.profissional_id===row.profissional_id&&norm(m.status)==='ATIVO').length!==1)throw new Error('Há mais de um registro ativo deste profissional. Confira a escala.');
    used.add(row.id);
    const source=fleet.get(row.viatura_id),role=rosterRole(row),busy=busyByPerson.get(row.profissional_id);
    if(source&&!anapolis(source))throw new Error('Bases descentralizadas não são alteradas nesta janela.');
    if(!source&&(!rotating(row)||![type,'BOTH','AMB'].some(key=>norm(row.grupo_revezamento+' '+row.revezamento_tipo_viatura).includes(key))))throw new Error('O integrante não pertence a este grupo de revezamento.');
    let patch,description;
    if(choice.kind==='ROTATE'){
      if(role!=='driver'||!source||norm(source.tipo)!==type)throw new Error('Escolha condutores fixos deste grupo.');
      patch={tipo_escala:'REVEZAMENTO',viatura_id:null,viatura_snapshot:null,grupo_revezamento:type+'_CONDUTOR',revezamento_tipo_viatura:type};
      description='Condutor fixo em '+source.nome+' → revezamento '+type+(busy?' (disponível após retorno)':'');
    }else if(choice.kind==='LEAVE'){
      if(!source||norm(source.tipo)!==type||!['tech','nurse'].includes(role))throw new Error('Escolha a enfermagem fixa deste grupo.');
      if(busy)throw new Error('Aguarde o retorno antes de registrar a saída deste integrante.');
      if(reason.trim().length<5)throw new Error('Informe o motivo da saída, com pelo menos 5 caracteres.');
      patch={status:'INATIVO',saiu_em:at};description='Saída da equipe de '+source.nome;
    }else{
      const target=fleet.get(choice.vehicleId);
      if(!anapolis(target)||norm(target.tipo)!==type)throw new Error('Escolha uma viatura de Anápolis deste grupo.');
      if(busy&&(choice.kind!=='FIX'||busy!==target.id))throw new Error('Integrante em atendimento: aguarde o retorno para transferir.');
      if([...busyByPerson.values()].includes(target.id)&&busy!==target.id)throw new Error('A viatura está em atendimento. Aguarde o retorno para alterar sua escala.');
      const state=norm(target.status_atual);
      if(/OCOR|RETORN|ASSEP|PANE|MECAN|MACA/.test(state)&&busy!==target.id)throw new Error('A viatura de destino não está disponível na base.');
      if(choice.kind==='FIX'){
        if(role!=='driver'||!rotating(row))throw new Error('Escolha condutores já escalados no revezamento.');
        patch={};
      }else if(choice.kind==='CLINICAL'){
        const p=row.profissionais;
        if(type==='USA'&&!hasProfessionalFunction(p,'Enfermeiro'))throw new Error('Esta posição exige enfermeiro habilitado no cadastro.');
        if(!hasProfessionalFunction(p,'Enfermeiro')&&!hasProfessionalFunction(p,'Técnico de Enfermagem'))throw new Error('Confirme a habilitação de enfermagem no cadastro antes de transferir.');
        if(source&&!norm(source.tipo).includes('MOTO'))throw new Error('Nesta transferência escolha a equipe da motolância ou enfermagem em revezamento.');
        patch={funcao:hasProfessionalFunction(p,'Enfermeiro')?'Enfermeiro':'Técnico de Enfermagem'};
      }else throw new Error('Alteração inválida.');
      Object.assign(patch,{tipo_escala:'FIXO EM VIATURA',viatura_id:target.id,viatura_snapshot:target.nome,grupo_revezamento:null,revezamento_tipo_viatura:null});
      description=(source?.nome||'Revezamento')+' → fixo em '+target.nome;
      touched.add(target.id);
    }
    const stamp=new Date(at).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'});
    const note='['+stamp+' — Brasília] REORGANIZAÇÃO por '+actor+': '+description+'.'+(reason.trim()?' Motivo: '+reason.trim():'');
    patch.observacao=[row.observacao,note].filter(Boolean).join('\n');
    changes.push({id:row.id,before:row,patch,description});
    next.set(row.id,{...row,...patch});
  }
  for(const id of touched){
    const assigned=[...next.values()].filter(m=>norm(m.status)==='ATIVO'&&!rotating(m)&&m.viatura_id===id);
    const drivers=assigned.filter(m=>rosterRole(m)==='driver'),clinical=assigned.filter(m=>['tech','nurse'].includes(rosterRole(m)));
    if(drivers.length>1||clinical.length>1)throw new Error('Há duas pessoas na mesma posição. Escolha outra viatura.');
    if(changes.some(c=>c.patch.viatura_id===id&&rosterRole(c.before)==='driver')&&!clinical.length)throw new Error('Fixe o condutor em uma viatura que já tenha enfermagem confirmada.');
  }
  return changes;
}
