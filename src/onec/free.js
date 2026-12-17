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
  async function fetchRows(path,fields,batch) {
    try { return await read(path,fields,condition(batch),2000); }
    catch (e) {
      if(e.message!=='HTTP400'||!fields.some(f=>f.endsWith('_Type'))) throw e;
      return read(path,fields.filter(f=>!f.endsWith('_Type')),condition(batch),2000);
    }
  }
  const ids = items.map(p=>p.Ref_Key);
  const all=[[],[]], supply=[];
  const resources=['ВНаличии','РезервироватьНаСкладе','ЗаблокированоВНаличии',
    'РезервироватьНаСкладеИзЗаблокированных','КОбеспечению','РезервироватьПоМереПоступления','Заказано','Поступит'];
  const stages=['КОформлению','КСборке','Собирается','Собрано'];
  const metrics = ['ВНаличииBalance','ВРезервеBalance'];
  for (let i=0;i<ids.length;i+=10) {
    const batch = ids.slice(i,i+10);
    for (const [j,name] of names.entries()) {
      const fields=[key,store,metrics[j],'КОтгрузкеBalance'];
      if (j===1) fields.push('ДокументОтгрузки_Type',...stages.map(f=>f+'Balance'));
      const data=await fetchRows(name+'/Balance',fields,batch);
      if (data.length>=2000||data.some(r=>!batch.includes(r[key])||!r[store]||fields.slice(0,4).some(f=>r[f]==null))) throw Error('format');
      all[j].push(...data);
    }
    const set='AccumulationRegister_ЗапасыИПотребности/Balance';
    const rows=await fetchRows(set,[key,'Склад','Склад_Type','Назначение_Key',...resources.map(f=>f+'Balance')],batch);
    if(rows.length>=2000||rows.some(r=>!batch.includes(r[key]))) throw Error('format');
    supply.push(...rows);
  }
  const fresh=compare(...all);
  summary('current',fresh);
  const repeated=old.filter(r=>['different','missingOther'].includes(r.category)).filter(r=>fresh.some(s=>s.item===r.item&&s.warehouse===r.warehouse&&s.first===r.first&&s.second===r.second));
  log('repeated',repeated.length);
  const guid = row => String(row.Склад).toLowerCase().match(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/)?.[0];
  const type = row => String(row.ДокументОтгрузки_Type).split('.').pop().replace(/[^а-яА-Яa-zA-Z_]/g,'').slice(0,60);
  log('supply',{rows:supply.length,mapped:supply.filter(r=>stores.has(guid(r))).length,
    extra:supply.filter(r=>!fresh.some(s=>s.item===r[key]&&s.warehouse===guid(r))).length,
    assigned:supply.filter(r=>r.Назначение_Key&& !/^0{8}-0000-0000-0000-0{12}$/.test(r.Назначение_Key)).length,
    types:[...new Set(all[1].map(type))],nonzero:resources.map(f=>supply.filter(r=>+r[f+'Balance']!==0).length)});
  const sum=(arr,f)=>arr.reduce((v,r)=>v+Number(r[f+'Balance']),0);
  const calc=fresh.map(r=>{
    const a=supply.filter(s=>s[key]===r.item&&guid(s)===r.warehouse);
    const b=all[1].filter(s=>s[key]===r.item&&s[store]===r.warehouse);
    const [available,held,blocked,blockedHeld,need,later,ordered,incoming]=resources.map(f=>sum(a,f));
    const docs=Object.fromEntries([...new Set(b.map(type))].map(t=>[t,sum(b.filter(s=>type(s)===t),'КОтгрузке')]));
    const work=stages.map(f=>sum(b,f));
    return {...r,available,held,blocked,blockedHeld,need,later,ordered,incoming,docs,work,
      missing:!a.length,free:available-held-blocked+blockedHeld};
  });
  log('stages',{
    count:calc.length,missing:calc.filter(r=>r.missing).slice(0,3).map(short),
    firstAssembly:calc.filter(r=>(r.first??0)===r.work[2]+r.work[3]).length,
    firstAssemblyPending:calc.filter(r=>(r.first??0)===r.work[1]+r.work[2]+r.work[3]).length,
    reserved:calc.filter(r=>r.reserve>0).slice(0,2).map(short),
    extraWithStock:supply.filter(r=>+r.ВНаличииBalance!==0&&!fresh.some(s=>s.item===r[key]&&s.warehouse===guid(r))).length
  });
  const selected=calc.filter(r=>!r.missing);
  for(const [name,arr] of [['covered',selected],['different',selected.filter(r=>r.category==='different')]]) {
    const count=f=>arr.filter(f).length;
    log(name,{n:arr.length,physical:count(r=>r.available===r.stock),afterFirst:count(r=>r.available===r.stock-r.first),
      afterSecond:count(r=>r.available===r.stock-r.second),heldReserve:count(r=>r.held===(r.reserve||0)),
      heldGap:count(r=>r.held===r.second-r.first+r.reserve),
      freeFirst:count(r=>r.free===r.stock-r.first-r.reserve),freeSecond:count(r=>r.free===r.stock-r.second-r.reserve),
      freeHigher:count(r=>r.free>r.stock-r.second-r.reserve),
      negative:count(r=>r.free<0),gapOrder:count(r=>r.second-r.first===(r.docs.Document_ЗаказКлиента||0)),
      stages:stages.map((_,i)=>count(r=>r.work[i]===r.second-r.first))});
  }
  for(const r of calc.filter(r=>r.reserve>0||['231268','231299'].includes(sku.get(r.item))&&r.first!==r.second&&r.second!=null).slice(0,6)) log('detail',short(r));
}
module.exports={inspect,compare};
