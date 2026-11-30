import test from 'node:test';
import assert from 'node:assert/strict';
import {vehicleWithDisplayName,replacementName} from '../vehicle-substitution.js';
test('substituta compõe o nome sem alterar prefixo, código ou base',()=>{
  const saved={id:'v',nome:'USB 01',codigo:'USB01',base_id:'anapolis',tipo:'USB',nome_substituta:'RT05'};
  const view=vehicleWithDisplayName(saved);
  assert.equal(view.nome,'USB 01 / RT05');assert.equal(view.nome_original,'USB 01');
  assert.equal(view.codigo,'USB01');assert.equal(view.base_id,'anapolis');assert.equal(saved.nome,'USB 01');
  assert.equal(vehicleWithDisplayName(view).nome,'USB 01 / RT05');
});
test('retirar substituta recupera exatamente o nome registrado',()=>{
  const view=vehicleWithDisplayName({nome:'USA ABADIÂNIA',nome_substituta:'RT03',base_id:'abadiania'});
  assert.equal(vehicleWithDisplayName({...view,nome_substituta:null}).nome,'USA ABADIÂNIA');
  assert.equal(replacementName('USB 01 / RT05','USB 01'),'RT05');
  assert.equal(replacementName('USB 01','USB 01'),'');
});
test('recusa nome excessivo ou marcação de HTML',()=>{
  assert.throws(()=>replacementName('x'.repeat(61)));
  assert.throws(()=>replacementName('<script>'));
});
