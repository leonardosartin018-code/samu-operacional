const fold=value=>String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/[^A-Z0-9]+/g,' ').trim().replace(/\s+/g,' ');
const neighborhood=value=>fold(value).replace(/^JD /,'JARDIM ').replace(/^VL /,'VILA ').replace(/^PQ /,'PARQUE ').replace(/^ST /,'SETOR ');
export function addressFingerprint(value){
  let main=String(value||'').split(/[•\n]/)[0].replace(/\bREFER[EÊ]NCIA\s*:.*$/i,'').trim();
  let house='';
  const tagged=main.match(/(?:\bN(?:[º°.]|[UÚ]MERO)?\s*[:.]?\s*|,\s*)(\d+[A-Za-z]?)(?=\s|,|$)/i);
  if(tagged){house=fold(tagged[1]);main=main.slice(0,tagged.index);}
  let street=fold(main).replace(/^R\s/,'RUA ').replace(/^AVENIDA\s/,'AV ').replace(/^TRAVESSA\s/,'TV ').replace(/^ALAMEDA\s/,'AL ').replace(/^RODOVIA\s/,'ROD ').replace(/^PRACA\s/,'PCA ');
  if(!house){
    const parts=street.split(' ');
    if(parts.length>=3&&/^\d+[A-Z]?$/.test(parts.at(-1))){house=parts.pop();street=parts.join(' ');}
  }
  const meaningful=street.replace(/^(RUA|AV|TV|AL|ROD|PCA)\s*/,'');
  return {street,house,valid:meaningful.length>=3||/^(RUA|AV|TV|AL|ROD|PCA) \d+$/.test(street)};
}
function municipality(row){
  return fold(row.municipio||String(row.observacao||'').match(/Munic[ií]pio:\s*([^\n]+)/i)?.[1]);
}
export function findAddressConflicts(target,occurrences){
  const address=addressFingerprint(target.endereco);
  if(!address.valid)return [];
  const city=municipality(target),area=neighborhood(target.bairro);
  const seen=new Set();
  return (occurrences||[]).flatMap(row=>{
    if(!row.id||seen.has(row.id)||!row.viatura_id||row.id===target.id||
      !['EM OCORRENCIA','RETORNANDO'].includes(fold(row.status)))return [];
    seen.add(row.id);
    const other=addressFingerprint(row.endereco),otherCity=municipality(row),otherArea=neighborhood(row.bairro);
    if(!other.valid||other.street!==address.street)return [];
    if(city&&otherCity&&city!==otherCity)return [];
    if(area&&otherArea&&area!==otherArea)return [];
    if(address.house&&other.house&&address.house!==other.house)return [];
    return [{...row,addressMatch:address.house&&other.house?'same-number':'possible'}];
  });
}
