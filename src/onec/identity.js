const zero = '00000000-0000-0000-0000-000000000000';
const guid = v => typeof v === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(v) && v !== zero;
const ref = v => guid(v) ? v.toLowerCase() : null;
const owner = p => p.Owner_Type === 'StandardODATA.Catalog_Номенклатура' ? ref(p.Owner) : null;
const variant = v => v == null || v === '' || v === zero ? zero : ref(v);
const lineKey = t => [ref(t.Номенклатура_Key), ref(t.Упаковка_Key), variant(t.Характеристика_Key)].join('/');
const stockKey = t => [ref(t.Номенклатура_Key), variant(t.Характеристика_Key)].join('/');
function units(pack) {
  const n = Number(pack.Числитель), d = Number(pack.Знаменатель);
  return n > 0 && d > 0 && Number.isSafeInteger(n/d) && n/d <= 1000000 ? n/d : null;
}
const packFields = ['Ref_Key','Owner','Owner_Type','Числитель','Знаменатель','ВА_ИдентификаторСайта'];
function checkPack(p, pack) {
  return guid(p.onec_ref) && guid(p.onec_pack) && ref(pack?.Ref_Key) === p.onec_pack &&
    owner(pack) === p.onec_ref && p.onec_units > 0 && units(pack) === p.onec_units && !pack.DeletionMark;
}
module.exports = { zero, guid, ref, owner, variant, lineKey, stockKey, units, packFields, checkPack };
