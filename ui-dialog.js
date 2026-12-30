// v66: janela própria de aviso, confirmação e pergunta (substitui alert/confirm/prompt do navegador).
// Uma por vez, em fila. Enter confirma, Esc cancela. Usa <dialog>, que fica por cima de tudo.
let queue = Promise.resolve(), openCount = 0;
export const uiDialogOpen = () => openCount > 0;

const KIND = {
  info: {title: 'AVISO', icon: 'i'}, warn: {title: 'ATENÇÃO', icon: '!'},
  error: {title: 'ERRO', icon: '×'}, confirm: {title: 'CONFIRMAR', icon: '?'}, danger: {title: 'CONFIRMAR', icon: '!'}
};
// "TÍTULO CURTO\n\ntexto" vira título + texto.
export function splitDialogText(message, kind) {
  let text = String(message ?? '').trim(), title = KIND[kind]?.title || 'ATENÇÃO';
  const cut = text.indexOf('\n\n'), first = cut > 0 ? text.slice(0, cut).trim() : '';
  if (first && first.length <= 60 && !first.includes('\n') && first === first.toLocaleUpperCase('pt-BR')) {
    title = first.replace(/^[⚠★\s]+/, ''); text = text.slice(cut + 2).trim();
  }
  return {title, text};
}
export function alertKind(message) {
  return /^(erro|falha)\b|não foi possível|nao foi possivel|não foi gravad|não gravada/i.test(String(message ?? '')) ? 'error' : 'warn';
}
function show({kind = 'warn', title, text = '', bodyHtml = '', buttons, cancelValue, input}) {
  return new Promise(resolve => {
    const d = document.createElement('dialog');
    d.className = 'ui-dialog is-' + kind;
    d.setAttribute('role', buttons.length > 1 ? 'dialog' : 'alertdialog');
    d.setAttribute('aria-labelledby', 'uiDialogTitle');
    const head = document.createElement('div'); head.className = 'ui-dialog-head';
    const icon = document.createElement('span'); icon.className = 'ui-dialog-icon'; icon.setAttribute('aria-hidden', 'true'); icon.textContent = KIND[kind]?.icon || '!';
    const h = document.createElement('h2'); h.id = 'uiDialogTitle'; h.textContent = title;
    head.append(icon, h);
    const body = document.createElement('div'); body.className = 'ui-dialog-body';
    if (text) { const p = document.createElement('p'); p.textContent = text; body.append(p); }
    if (bodyHtml) body.insertAdjacentHTML('beforeend', bodyHtml);
    let field = null;
    if (input) {
      field = document.createElement('input'); field.className = 'ui-dialog-input';
      field.setAttribute('aria-label', input.label || title); field.placeholder = input.placeholder || ''; field.value = input.value || '';
      body.append(field);
    }
    const foot = document.createElement('div'); foot.className = 'ui-dialog-actions';
    let done = false, main = null;
    const finish = value => {
      if (done) return; done = true;
      openCount--; if (d.open) d.close(); d.remove();
      resolve(input && value === true ? field.value : value);
    };
    for (const b of buttons) {
      const el = document.createElement('button'); el.type = 'button'; el.textContent = b.label;
      el.className = 'ui-dialog-btn ' + (b.style || 'plain'); el.dataset.uiValue = String(b.value);
      el.onclick = () => finish(b.value);
      if (b.main) main = el;
      foot.append(el);
    }
    d.append(head, body, foot);
    d.addEventListener('cancel', e => { e.preventDefault(); finish(cancelValue); });
    d.addEventListener('close', () => finish(cancelValue));
    d.addEventListener('keydown', e => {
      e.stopPropagation();
      // Tecla ainda pressionada da tela anterior não confirma sozinha.
      if (e.key === 'Enter' && e.repeat) { e.preventDefault(); return; }
      if (e.key === 'Enter' && e.target === field) { e.preventDefault(); finish(true); return; }
      const all = [...foot.querySelectorAll('button')], i = all.indexOf(document.activeElement);
      if (i >= 0 && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { e.preventDefault(); all[(i + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length].focus(); }
    });
    document.body.append(d);
    openCount++;
    d.showModal();
    (field || main || foot.querySelector('button')).focus();
  });
}
export function uiDialog(options) {
  const run = queue.then(() => show(options));
  queue = run.catch(() => {});
  return run;
}
export function uiAlert(message) {
  const text = message?.message || message, kind = alertKind(text);
  return uiDialog({kind, ...splitDialogText(text, kind), buttons: [{label: 'OK', value: true, style: 'primary', main: true}], cancelValue: true});
}
export function uiAsk(message, {ok = 'CONFIRMAR', cancel = 'CANCELAR', danger = /EXCLUIR|Excluir|Descartar|Desautorizar|perdid|Arquivar TODAS/.test(String(message))} = {}) {
  const kind = danger ? 'danger' : 'confirm';
  return uiDialog({kind, ...splitDialogText(message, kind), cancelValue: false,
    buttons: [{label: cancel, value: false}, {label: ok, value: true, style: danger ? 'danger' : 'primary', main: true}]});
}
export function uiPrompt(message, {placeholder = '', value = '', ok = 'CONFIRMAR'} = {}) {
  return uiDialog({kind: 'confirm', ...splitDialogText(message, 'confirm'), cancelValue: null, input: {placeholder, value},
    buttons: [{label: 'CANCELAR', value: null}, {label: ok, value: true, style: 'primary', main: true}]});
}
