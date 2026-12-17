// Проверка двух регистров без изменения рабочего снимка.
const { balances } = require('./table');
const key = 'Номенклатура_Key';
const store = 'Склад_Key';
const names = ['AccumulationRegister_ТоварыНаСкладах','AccumulationRegister_ТоварыКОтгрузке'];
function compare(a,b) {
  const groups = new Map();
  for (const [i,rows] of [a,b].entries()) for (const r of rows) {
    const id = r[key] + '/' + r[store];
    if (!groups.has(id)) groups.set(id,[[],[]]);
    groups.get(id)[i].push(r);
  }
  return [...groups].map(([id,[x,y]])=>{
    const [item,warehouse] = id.split('/');
    const [stock,reserve,first,second] = balances(x,y,warehouse);
    const category = first==null || second==null
      ? (first??second)===0 ? 'missingZero' : 'missingOther'
      : first===second ? 'same' : 'different';
    return {item,warehouse,stock,reserve,first,second,category,counts:[x.length,y.length]};
  });
}
async function inspect(db, meta, items, read, condition, log) {
  const saved = JSON.parse((await db.query("SELECT value FROM settings WHERE key='klatz_audit'")).rows[0].value);
  const stores = new Map(saved.Catalog_Склады.data.map(w=>[w.Ref_Key,w.Description]));
  const sku = new Map(items.map(p=>[p.Ref_Key,/^\d{1,12}$/.test(p.Артикул)?p.Артикул:null]));
  const candidate = /свободн|доступн|обеспечени|запасыипотребности|распределениезапасов|резерв|остатк/i;
  log('sources',meta.objects.map(o=>o.name).filter(n=>/^(Accumulation|Information)Register_[^_]+$/.test(n)&&candidate.test(n)));
  const types = meta.balanceTypes.filter(t=>/_Balance$/.test(t.name)||/_Balance_/.test(t.name));
  for (const t of types.filter(t=>names.some(n=>t.name.startsWith(n))||candidate.test(t.name))) {
    log(t.name,Object.keys(t.fieldTypes));
  }
  const short = row => ({...row,item:sku.get(row.item),warehouse:['Варшавка','Выставка','Краснодар','СПБ'].includes(stores.get(row.warehouse))?stores.get(row.warehouse):[...stores.keys()].indexOf(row.warehouse)});
  function summary(label,rows) {
    const different=rows.filter(r=>r.category==='different');
    const missing=rows.filter(r=>r.category==='missingOther');
    const diff=[...different,...missing];
    log(label,{ total:rows.length, same:rows.filter(r=>r.category==='same').length,different:different.length,
      missingZero:rows.filter(r=>r.category==='missingZero').length, missingOther:missing.length,
      firstLarger:diff.filter(r=>r.first>r.second).length, withReserve:diff.filter(r=>r.reserve>0).length,
      gaps:[...new Set(diff.map(r=>(r.first||0)-(r.second||0)))].slice(0,20),
      examples:diff.filter(r=>sku.get(r.item)).slice(0,3).map(short),reserved:rows.filter(r=>r.reserve>0).slice(0,2).map(short)});
  }
  const old = compare(...names.map(n=>saved[n].data));
  summary('snapshot',old);
  const ids = items.map(p=>p.Ref_Key);
  const all=[[],[]];
  const metrics = ['ВНаличииBalance','ВРезервеBalance'];
  for (let i=0;i<ids.length;i+=10) {
    const batch = ids.slice(i,i+10);
    for (const [j,name] of names.entries()) {
      const fields=[key,store,metrics[j],'КОтгрузкеBalance'];
      const data=await read(name+'/Balance',fields,condition(batch),2000);
      if (data.length>=2000||data.some(r=>!batch.includes(r[key])||!r[store]||fields.some(f=>r[f]==null))) throw Error('format');
      all[j].push(...data);
    }
  }
  const fresh=compare(...all);
  summary('current',fresh);
  const repeated=old.filter(r=>['different','missingOther'].includes(r.category)).filter(r=>fresh.some(s=>s.item===r.item&&s.warehouse===r.warehouse&&s.first===r.first&&s.second===r.second));
  log('repeated',repeated.length);
}
module.exports={inspect,compare};
