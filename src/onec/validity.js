// Проверка истории применения. Дата документа не задаёт период действия правила.
const { decoded,parseFilter }=require('./offers');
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
  const ids=rules.map(r=>r.Ref_Key);
  log('types',meta.offerSources.map(s=>s.name).slice(0,45));
  log('dated',meta.offerSources.filter(s=>s.dates.length&& !s.name.startsWith('Document_')).slice(0,16));
  const rows=await read(catalog,['Ref_Key',storage],condition(ids,'Ref_Key'),10);
  const verified=[];
  const prices=await read('Catalog_ВидыЦен',['Ref_Key','Description'],'DeletionMark eq false',100);
  for(const r of rules){
    const xml=decoded(rows.find(s=>s.Ref_Key===r.Ref_Key)?.[storage]);
    const filters=[...xml.matchAll(/<dcsset:filter\b[^>]*>([\s\S]*?)<\/dcsset:filter>/g)].map(([,s])=>({
      names:[...new Set(s.match(/Номенклатура|Склад|Партнер|Сегмент|ВидЦен|Соглашение|Организация|Подразделение|ВидКарты|Контрагент|Магазин|Дата|Документ|Клиент/gi)||[])],
      catalog:[...new Set([...s.matchAll(/CatalogRef\.([А-Яа-яЁё_]+)/g)].map(m=>m[1]))],
      disabled:/<[^>]*use>(false|0)</.test(s)
    }));
    const {refs}=parseFilter(xml,known);
    const hits=refs.filter(k=>known.has(k)).length;
    const types=prices.filter(p=>xml.toLowerCase().includes(p.Ref_Key.toLowerCase()));
    const months=r.Description.match(/январ[а-я]*|феврал[а-я]*|март[а-я]*|апрел[а-я]*|ма[йя]|июн[а-я]*|июл[а-я]*|август[а-я]*|сентябр[а-я]*|октябр[а-я]*|ноябр[а-я]*|декабр[а-я]*|20[12]\d/ig);
    if(hits) verified.push({id:r.Ref_Key,size:refs.length});
    log('rule',{size:refs.length,hits,months,prices:types.map(p=>p.Description.match(/опт[а-я]*|розни[а-я]*|ррц|мрц|дилер[а-я]*|базов[а-я]*/ig)),rate:r.ЗначениеСкидкиНаценки,period:r.ПериодДействия,n:r.КоличествоПериодовДействия,
      dates:[...new Set(xml.match(/20\d\d-\d\d-\d\d/g)||[])].slice(0,8),filters});
  }
  for(const {id,size} of verified){
    for(const name of sources){
      const detail=name+'_СкидкиНаценки';
      if(!meta.objects.some(o=>o.name===detail))continue;
      try{
        const refs=new Set();
        let offset=0,complete=false;
        while(offset<10000){
          const batch=await read(detail,['Ref_Key','LineNumber','СкидкаНаценка_Key'],
            condition([id],'СкидкаНаценка_Key'),1000,'Ref_Key,LineNumber',offset);
          if(!batch.length){complete=true;break;}
          if(batch.some(r=>r.СкидкаНаценка_Key!==id))throw Error('filter');
          for(const d of batch)refs.add(d.Ref_Key);
          offset+=batch.length;
        }
        const keys=[...refs];
        if(keys.length>1000)complete=false;
        const documents=[];
        for(let i=0;i<Math.min(keys.length,1000);i+=16){
          const part=keys.slice(i,i+16);
          const data=await read(name,['Ref_Key','Date','Posted','DeletionMark'],condition(part,'Ref_Key'),16);
          if(data.length!==part.length)complete=false;
          documents.push(...data.filter(d=>d.Posted&&!d.DeletionMark));
        }
        documents.sort((a,b)=>b.Date.localeCompare(a.Date));
        const latest=[];
        for(let i=0;i<Math.min(documents.length,80);i+=8){
          const part=documents.slice(i,i+8).map(d=>d.Ref_Key);
          latest.push(...await read(name,['Date','Posted','DeletionMark','СкидкиНаценки','Товары'],condition(part,'Ref_Key'),8));
          if(usage(latest,id,known).matched>0)break;
        }
        log(name,{size,complete,count:keys.length,posted:documents.length,newest:documents[0]?.Date?.slice(0,10),
          oldest:documents.at(-1)?.Date?.slice(0,10),tested:latest.length,...usage(latest,id,known)});
      }catch(e){log(name,{size,error:/^HTTP\d+$/.test(e.message)?e.message:'failed'});}
    }
  }
  log('done',true);
}
module.exports={inspect,usage};
