// Проверка истории применения. Дата документа не задаёт период действия правила.
const { decoded }=require('./offers');
const catalog='Catalog_СкидкиНаценки';
const storage='ХранилищеНастроекКомпоновкиДанных_Base64Data';
const sources=['Document_ЗаказКлиента','Document_РеализацияТоваровУслуг','Document_ЧекККМ'];
function usage(docs,id,known) {
  const dates=[],skus=new Set();
  let total=0,matched=0,lines=0;
  for(const d of docs){
    if (!d.Posted || d.DeletionMark) continue;
    const rows=(d.СкидкиНаценки||[]).filter(r=>r.СкидкаНаценка_Key===id && +r.Сумма>0);
    if (!rows.length) continue;
    total++;
    const products=(d.Товары||[]).filter(p=>!p.Отменено && known.has(p.Номенклатура_Key) &&
      +p.СуммаАвтоматическойСкидки>0 && p.КлючСвязи!=null && rows.some(r=>r.КлючСвязи===p.КлючСвязи));
    if(!products.length) continue;
    matched++;
    lines+=products.length;
    if(/^20\d\d-\d\d-\d\d/.test(d.Date)) dates.push(d.Date.slice(0,10));
    for(const p of products) {
      const sku=known.get(p.Номенклатура_Key);
      if(/^\d{1,10}$/.test(sku))skus.add(sku);
    }
  }
  dates.sort();
  return {total,matched,lines,first:dates[0],last:dates.at(-1),skus:[...skus].slice(0,6)};
}
async function inspect(db,meta,items,read,condition,log) {
  const known=new Map(items.map(p=>[p.Ref_Key,p.Артикул]));
  const saved=JSON.parse((await db.query("SELECT value FROM settings WHERE key='onec_offers'")).rows[0].value);
  const target=saved.rules.filter(r=>r.brand);
  const all=await read(catalog,['Ref_Key','Description','IsFolder','ЗначениеСкидкиНаценки','ПериодДействия','КоличествоПериодовДействия'],'DeletionMark eq false',1000);
  const rules=all.filter(r=>!r.IsFolder&&target.some(t=>t.name===r.Description));
  if(!rules.length||rules.length>10)throw Error('rules');
  const label=r=>target.find(t=>t.name===r.Description).products.length;
  const ids=rules.map(r=>r.Ref_Key);
  log('types',meta.offerSources.map(s=>s.name).slice(0,45));
  log('dated',meta.offerSources.filter(s=>s.dates.length&& !s.name.startsWith('Document_')).slice(0,16));
  const rows=await read(catalog,['Ref_Key',storage],condition(ids,'Ref_Key'),10);
  for(const r of rules){
    const xml=decoded(rows.find(s=>s.Ref_Key===r.Ref_Key)?.[storage]);
    const filters=[...xml.matchAll(/<dcsset:filter\b[^>]*>([\s\S]*?)<\/dcsset:filter>/g)].map(([,s])=>({
      names:[...new Set(s.match(/Номенклатура|Склад|Партнер|Сегмент|ВидЦен|Соглашение|Организация|Подразделение|ВидКарты|Контрагент|Магазин|Дата|Документ|Клиент/gi)||[])],
      catalog:[...new Set([...s.matchAll(/CatalogRef\.([А-Яа-яЁё_]+)/g)].map(m=>m[1]))],
      disabled:/<[^>]*use>(false|0)</.test(s)
    }));
    log('rule',{size:label(r),rate:r.ЗначениеСкидкиНаценки,period:r.ПериодДействия,n:r.КоличествоПериодовДействия,
      dates:[...new Set(xml.match(/20\d\d-\d\d-\d\d/g)||[])].slice(0,8),filters});
  }
  for(const name of sources){
    const obj=meta.objects.find(o=>o.name===name);
    if(!obj?.fields.includes('СкидкиНаценки')||!obj.fields.includes('Товары'))continue;
    const cols=['Date','Posted','DeletionMark','Товары','СкидкиНаценки'];
    const report=(mode,docs)=>log(name+' '+mode,{docs:docs.length,latest:docs.map(d=>String(d.Date).slice(0,10)).filter(v=>/^20\d\d-\d\d-\d\d$/.test(v)).sort().at(-1),
      rules:rules.map(r=>({size:label(r),...usage(docs,r.Ref_Key,known)}))});
    try{
      const latest=await read(name,cols,'Posted eq true and DeletionMark eq false',200,'Date desc');
      report('recent',latest);
    }catch{log(name,'recent failed');}
    try{
      const detail=await read(name+'_СкидкиНаценки',['Ref_Key','СкидкаНаценка_Key'],condition(ids,'СкидкаНаценка_Key'),1000);
      if(detail.some(r=>!ids.includes(r.СкидкаНаценка_Key)))throw Error('filter');
      const docs=[...new Set(detail.map(d=>d.Ref_Key))];
      log(name+' links',{records:detail.length,documents:docs.length});
      const selected=[];
      for(let i=0;i<Math.min(docs.length,120);i+=8){
        const batch=docs.slice(i,i+8);
        selected.push(...await read(name,cols,condition(batch,'Ref_Key'),8));
      }
      report('direct',selected);
    }catch(e){ log(name+' direct',/^HTTP\d+$/.test(e.message)?e.message:'failed'); }
  }
  log('done',true);
}
module.exports={inspect,usage};
