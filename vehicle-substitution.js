// The registered name/code and base always remain unchanged in the database.
export function replacementName(value,original=''){
  let name=String(value||'').trim().replace(/\s+/g,' ');
  const base=String(original||'').trim();
  if(base&&name.toUpperCase()===base.toUpperCase())return '';
  if(base&&name.slice(0,base.length).toUpperCase()===base.toUpperCase()&&/^\s*\//.test(name.slice(base.length))){
    name=name.slice(base.length).replace(/^\s*\/\s*/,'');
  }
  if(name.length>60||/[\u0000-\u001f\u007f<>]/.test(name))throw new Error('Informe somente o nome da substituta, com até 60 caracteres.');
  return name;
}
export function vehicleWithDisplayName(vehicle){
  const original=vehicle.nome_original??vehicle.nome??vehicle.codigo??'';
  const substitute=String(vehicle.nome_substituta||'').trim();
  return {...vehicle,nome_original:original,nome:substitute?original+' / '+substitute:original};
}
