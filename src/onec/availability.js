// Отдельный снимок трёх регистров для сверки. Цены, карточки и витрина не меняются.
const key = 'Номенклатура_Key';
const store = 'Склад_Key';
const have = 'ВНаличииBalance', held = 'РезервироватьНаСкладеBalance';
const incoming = 'ПоступитBalance', dispatch = 'КОтгрузкеBalance';
const blocked = 'ЗаблокированоВНаличииBalance';
const sets = [
  ['ТоварыНаСкладах',store,[have]],
  ['ТоварыКОтгрузке',store,[dispatch,'ВРезервеBalance']],
  ['ЗапасыИПотребности','Склад',[have,held,incoming,blocked]],
];
const guid = /[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/i;
function day(value) {
  const d = String(value).slice(0,10);
  return /^20\d\d-\d\d-\d\d$/.test(d) && Number.isFinite(Date.parse(d)) ? d : '';
}
function group(stock,orders,supply) {
  const pairs = new Map();
  for (const [i,rows] of [stock,orders,supply].entries()) for (const r of rows) {
    const id = r[key] + '/' + r[store];
    if (!pairs.has(id)) pairs.set(id,{ [key]:r[key], [store]:r[store], parts:[[],[],[]] });
    pairs.get(id).parts[i].push(r);
  }
  const sum = (rows,f) => rows.reduce((v,r)=>v+Number(r[f]),0);
  return [...pairs.values()].map(({parts:[a,b,c],...identity})=>{
    const physical = sum(a,have), shipping = sum(b,dispatch);
    const reserved = c.length ? sum(c,held) : sum(b,'ВРезервеBalance');
    const net = sum(c,have);
    const check = c.some(r=>+r[blocked]!==0 || (r.Назначение_Key && !/^0{8}-0000-0000-0000-0{12}$/.test(r.Назначение_Key)));
    // У полностью отгружаемого остатка в третьем регистре может не быть строки.
    const zero = physical===shipping && !reserved;
    const free = check ? null : c.length ? net-reserved : zero ? 0 : null;
    const plan = new Map();
    for (const r of c) {
      if (!Number(r[incoming])) continue;
      const d = day(r.ДатаСобытия);
      const k = JSON.stringify([d,r.senderKey||r.sender]);
      if (!plan.has(k)) plan.set(k,r.sender ? [d,0,r.sender] : [d,0]);
      plan.get(k)[1]+=Number(r[incoming]);
    }
    const dates = [...plan.values()].filter(([,n])=>n!==0).sort(([a],[b])=>a.localeCompare(b));
    return {...identity,values:[physical,reserved,shipping,free],dates,expected:sum(c,incoming),
      mismatch:free==null || Math.abs(physical-shipping-reserved-free)>0.000001};
  });
}
async function refresh(db,items,read,condition,log,meta) {
  const ids = items.map(p=>p.Ref_Key);
  const all=[[],[],[]];
  const at=new Date();
  for (let i=0;i<ids.length;i+=10) {
    const batch=ids.slice(i,i+10);
    for (const [j,[name,field,metrics]] of sets.entries()) {
      const fields=[key,field,...metrics];
      if (j===2) fields.push('ДатаСобытия','Назначение_Key','Заказ','Заказ_Type');
      const data=await read('AccumulationRegister_'+name+'/Balance',fields,condition(batch),2000);
      if (data.length>=2000) throw Error('limit');
      for (const row of data) {
        const id=String(row[field]).match(guid)?.[0].toLowerCase();
        if (!id || !batch.includes(row[key]) || metrics.some(f=>row[f]==null || row[f]==='' || !Number.isFinite(+row[f]))) throw Error('format');
        all[j].push({...row,[store]:id});
      }
    }
  }
  if (!all[0].length || !all[2].length) throw Error('empty');
  await require('./senders').senders(all[2],meta,read,condition,log);
  const rows=group(...all);
  const plans=rows.filter(r=>r.expected>0);
  const data={at,rows};
  const { table,load }=require('./table');
  const args=await load(db);
  args[1].availability=data;
  const output=String(table(...args,{}));
  if (output.split('class="kt-row"').length-1!==items.length) throw Error('render');
  await db.query("INSERT INTO settings (key,value) VALUES ('klatz_availability',$1) ON CONFLICT (key) DO UPDATE SET value=excluded.value,updated_at=now()",[JSON.stringify(data)]);
  log('availability',{items:items.length,lines:rows.length,checks:rows.filter(r=>r.mismatch).length,
    incoming:plans.length,products:new Set(plans.map(r=>r[key])).size,warehouses:new Set(plans.map(r=>r[store])).size,
    dated:plans.filter(r=>r.dates.every(([d])=>d)).length, dates:[...new Set(plans.flatMap(r=>r.dates.map(([d])=>d)))].slice(0,10),
    rendered:String(table(...args,{scope:'incoming'})).split('class="kt-row"').length-1});
}
module.exports={ refresh,group };
