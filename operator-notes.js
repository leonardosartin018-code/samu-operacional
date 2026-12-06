// Draft is saved on every keystroke; the existing offline transaction saves it
// to the shift and synchronizes when a connection is available.
export function createOperatorNotes({input,status,button,storage,getUserId,save,delay=700}){
  let shift=null,key='',base=null,dirty=false,busy=false,timer=null,editable=false;
  const message=text=>{status.textContent=text;};
  const stash=()=>{try{storage.setItem(key,JSON.stringify({value:input.value,base}));return true;}catch{message('Não foi possível guardar o rascunho. Use Salvar agora.');return false;}};
  const schedule=()=>{clearTimeout(timer);timer=setTimeout(flush,delay);};
  async function flush(){
    clearTimeout(timer);
    if(!dirty||!editable||!shift||busy)return;
    const id=shift.id,draftKey=key,value=input.value,expected=base;
    const typing=typeof document!=='undefined'&&document.activeElement===input;
    const caret=typing?[input.selectionStart,input.selectionEnd]:null;
    busy=true;button.disabled=true;message('Salvando anotação…');
    try{
      await save({id,value,base:expected});
      if(shift?.id!==id)return;
      base=value||null;
      dirty=input.value!==value;
      if(!dirty){try{storage.removeItem(draftKey);}catch{}message('Salvo');}
      else{stash();schedule();}
    }catch(error){message('Não salvo: '+(error.message||error)+'. Seu texto continua aqui.');}
    finally{
      busy=false;button.disabled=!editable;
      if(caret&&typeof document!=='undefined'&&document.activeElement!==input){
        setTimeout(()=>{try{input.focus({preventScroll:true});input.setSelectionRange(caret[0],caret[1]);}catch{}},0);
      }
    }
  }
  input.addEventListener('input',()=>{dirty=true;if(stash())message('Rascunho guardado neste computador');schedule();});
  input.addEventListener('blur',flush);
  button.addEventListener('click',flush);
  return {
    destroy:()=>clearTimeout(timer),
    pending:()=>dirty||busy,
    flush,
    setShift(next,canEdit){
      editable=!!canEdit;
      input.readOnly=!editable;button.disabled=!editable||busy;
      const nextKey='samu:operator-notes:'+String(getUserId()||'')+':'+String(next?.id||'');
      if(nextKey===key&&(dirty||busy))return;
      // Mesmo plantão e o rádio está escrevendo: não troca o texto do campo.
      if(nextKey===key&&typeof document!=='undefined'&&document.activeElement===input)return;
      clearTimeout(timer);shift=next;dirty=false;
      key=nextKey;
      base=next?.observacao??null;input.value=base||'';
      if(!next){message('Inicie um plantão para anotar.');return;}
      try{
        const draft=JSON.parse(storage.getItem(key)||'null');
        if(draft&&typeof draft.value==='string'&&draft.value!==(base||'')){
          input.value=draft.value;base=draft.base??null;dirty=true;
        }else if(draft){storage.removeItem(key);}
      }catch{}
      message(dirty?'Rascunho recuperado · aguardando salvar':editable?'Salvamento automático':'Plantão encerrado · somente leitura');
      if(dirty&&editable)schedule();
    }
  };
}
