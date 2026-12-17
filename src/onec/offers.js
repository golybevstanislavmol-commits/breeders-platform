const zlib = require('node:zlib');
const { filled } = require('./products');
const catalog='Catalog_СкидкиНаценки';
const storage='ХранилищеНастроекКомпоновкиДанных';
const klatz=s=>/klatz|клат[цзс]|клац/i.test(s);
function decoded(value) {
  if(typeof value!=='string'||!value||value.length>1500000) return '';
  const b=Buffer.from(value,'base64');
  // Только чтение текста, без исполнения настроек или внешних обработок.
  const limit={maxOutputLength:2*1024*1024};
  for(const start of [0,2,6,8,4,10]) {
    const bytes=b.subarray(start);
    for(const decode of [x=>x,zlib.unzipSync,zlib.inflateRawSync]) {
      try {
        const data=decode(bytes,limit);
        for(const format of ['utf8','utf16le']) {
          const s=data.toString(format);
          if(/Номенклатура|<[^>]{0,40}settings|Сегмент|Отбор|<[^>]{0,30}filter|Партнер|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}/i.test(s)) return s;
        }
      } catch {}
    }
  }
  return '';
}
async function inspect(db,meta,items,read,condition,log) {
  const obj=name=>meta.objects.find(o=>o.name===name);
  const links=meta.objects.filter(o=>/акции|акция|маркетингов|скидк|наценк/i.test(o.name)||o.fields.some(f=>/СкидкаНаценка|МаркетинговоеМероприятие/.test(f)));
  log('links',links.map(o=>o.name).slice(0,40));
  for (const o of links.filter(o=>/^(InformationRegister|Catalog_МаркетинговыеМероприятия$|Catalog_СкидкиНаценки_)/.test(o.name)).slice(0,12)) log(o.name,o.fields.slice(0,35));
  const fields=['Ref_Key','Description','Parent_Key','IsFolder','СпособПредоставления','ЗначениеСкидкиНаценки',
    'СегментНоменклатурыОграничения_Key','УстановленДополнительныйОтбор','ВариантОтбораНоменклатуры','УсловияПредоставления','ЦеновыеГруппы'];
  const rules=await read(catalog,fields,'DeletionMark eq false',1000);
  const list=rules.filter(r=>!r.IsFolder);
  log('stats',{count:rules.length,rules:list.length,filter:list.filter(r=>r.УстановленДополнительныйОтбор).length,
    segments:list.filter(r=>filled(r.СегментНоменклатурыОграничения_Key)).length,groups:list.filter(r=>r.ЦеновыеГруппы?.length).length,
    conditions:list.filter(r=>r.УсловияПредоставления?.length).length,
    dates:list.filter(r=>/\d{1,2}[./]\d{1,2}/.test(r.Description)).length});
  log('storageTypes',Object.entries(obj(catalog).fieldTypes).filter(([k])=>k.startsWith(storage)));
  for(const r of list.filter(r=>klatz(r.Description)).slice(0,3)){
    for(const field of [storage+'_Base64Data',storage]){
      try{
        const [row]=await read(catalog,['Ref_Key',field,storage+'_Type'],condition([r.Ref_Key],'Ref_Key'),1);
        const value=row[field],s=decoded(value);
        log('payload',{field,format:typeof value,size:value?.length,decoded:s.length,
          tags:[...new Set(s.match(/Номенклатура|Сегмент|Производитель|Партнер|ЦеноваяГруппа|ВГруппе|ВИерархии|Равно|ВСписке|НеРавно|Марка|ВидНоменклатуры|ДатаНачала|ДатаОкончания|Клиент|<filter|<settings|KLATZ|Equal|InList/gi)||[])],
          ids:new Set(s.match(/[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}/gi)).size,
          refs:items.filter(i=>s.toLowerCase().includes(i.Ref_Key)).length,
          folders:items.filter(i=>filled(i.Parent_Key)&&s.toLowerCase().includes(i.Parent_Key)).length});
      }catch(e){log('fieldFailure',/^HTTP\d+$/.test(e.message)?e.message:'failed');}
    }
  }
}
const uuid=/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/ig;
function parseFilter(s,known) {
  const keys=[...new Set((s.match(uuid)||[]).map(id=>id.toLowerCase()))];
  const operations=s.match(/\b(?:NotInListByHierarchy|InListByHierarchy|NotInList|InList|Equal|NotEqual|GreaterOrEqual|LessOrEqual|Contains|NotContains|InHierarchy|NotInHierarchy)\b/g)||[];
  const direct=[],partners=[],segments=[];
  for(const match of s.matchAll(uuid)){
    const id=match[0].toLowerCase();
    const prefix=s.slice(Math.max(0,match.index-300),match.index);
    const type=prefix.match(/(СегментыПартнеров|СегментыНоменклатуры|Номенклатура)[^<>]{0,80}>\s*$/)?.[1];
    if(type==='Номенклатура')direct.push(id);
    if(type==='СегментыНоменклатуры')segments.push(id);
    if(type==='СегментыПартнеров')partners.push(id);
  }
  const refs=[...new Set([...direct,...keys.filter(k=>known.has(k))])];
  const blocks=[...s.matchAll(/<dcsset:filter\b[^>]*>([\s\S]*?)<\/dcsset:filter>/g)].map(m=>m[1]);
  const simple=(blocks.length?blocks:[s]).every(b=>{
    const ops=b.match(/\b(InListByHierarchy|InList)\b/g)||[];
    return ops.length===1 && !/NotIn|<(?:\w+:)?use>(false|0)<|>Not<|Исключить/i.test(b) &&
      refs.every(id=>b.toLowerCase().includes(id)) && (b.match(/<dcsset:comparisonType>/g)||[]).length<=1;
  });
  return {refs,partners,segments,operations,simple,typed:direct.length,keys:keys.length};
}
const date=v=>/^20\d\d-\d\d-\d\d/.test(v)?v.slice(0,10):'';
async function collect(db,meta,items,read,condition,log) {
  const known=new Map(items.map(p=>[p.Ref_Key,p]));
  const fields=['Ref_Key','Description','IsFolder','СпособПредоставления','ЗначениеСкидкиНаценки',
    'СегментНоменклатурыОграничения_Key','УстановленДополнительныйОтбор','УсловияПредоставления'];
  const all=await read(catalog,fields,'DeletionMark eq false',1000);
  if(!all.length||all.length>=1000)throw Error('limit');
  const list=all.filter(r=>!r.IsFolder);
  const filters=new Map();
  for(let i=0;i<list.length;i+=8){
    const keys=list.slice(i,i+8).map(r=>r.Ref_Key);
    const rows=await read(catalog,['Ref_Key',storage+'_Base64Data'],condition(keys,'Ref_Key'),10);
    for(const row of rows){
      const s=decoded(row[storage+'_Base64Data']);
      if(!s)continue;
      const parsed=parseFilter(s,known);
      filters.set(row.Ref_Key,parsed);
      if(parsed.refs.some(id=>known.has(id))){
        log('filterParts',[...s.matchAll(/<dcsset:filter\b[^>]*>([\s\S]*?)<\/dcsset:filter>/g)].map(m=>({
          disabled:/<[^>]*use>(false|0)</.test(m[1]),ops:m[1].match(/\b(InListByHierarchy|InList|Equal|NotEqual|NotInList)\b/g),
          refs:new Set(m[1].match(uuid)||[]).size,items:[...known.keys()].filter(id=>m[1].toLowerCase().includes(id)).length})));
        const tags=[...new Set([...s.matchAll(/<([a-zA-Z0-9:]+)[ >]/g)].map(m=>m[1]))].slice(0,30);
        log('selection',{tags,ops:parsed.operations,keys:parsed.keys,typed:parsed.typed,refs:parsed.refs.length,
          disabled:/<[^>]*use>(false|0)</.test(s),simple:parsed.simple,sku:parsed.refs.map(id=>known.get(id)?.Артикул).filter(a=>/^\d{1,10}$/.test(a))});
      }
    }
  }
  const names=new Map(known);
  const missing=[...new Set([...filters.values()].flatMap(f=>f.refs))].filter(id=>!names.has(id));
  for(let i=0;i<Math.min(1200,missing.length);i+=12) {
    const keys=missing.slice(i,i+12);
    const rows=await read('Catalog_Номенклатура',['Ref_Key','Description','Артикул','IsFolder','DeletionMark'],condition(keys,'Ref_Key'),12);
    for(const p of rows)names.set(p.Ref_Key,p);
  }
  const lookup=async(name,cols)=>{
    if(!meta.objects.some(o=>o.name===name))return [];
    return read(name,cols,'DeletionMark eq false',1000);
  };
  const labels=['Ref_Key','Description'];
  const conditions=await lookup('Catalog_УсловияПредоставленияСкидокНаценок',[...labels,'СегментПартнеров_Key','СегментНоменклатурыОграничения_Key']);
  const buyers=await lookup('Catalog_СегментыПартнеров',labels);
  const groups=await lookup('Catalog_СегментыНоменклатуры',labels);
  const events=await lookup('Catalog_МаркетинговыеМероприятия',[...labels,'ПлановаяДатаНачала','ПлановаяДатаОкончания','ДатаНачала','ДатаОкончания','Завершено','СегментПартнеров_Key','СегментНоменклатуры_Key']);
  const describe=(rows,id)=>rows.find(r=>r.Ref_Key===id)?.Description||'Название недоступно';
  const titles=(rows,keys)=>[...new Set(keys.filter(filled))].map(k=>describe(rows,k));
  const rules=list.map(r=>{
    const f=filters.get(r.Ref_Key);
    const linked=(r.УсловияПредоставления||[]).map(c=>conditions.find(t=>t.Ref_Key===c.УсловиеПредоставления_Key)).filter(Boolean);
    const products=(f?.refs||[]).map(id=>{
      const p=names.get(id);
      return {name:p?.Description||'Название недоступно',sku:p?.Артикул,folder:p?.IsFolder,deleted:p?.DeletionMark,brand:known.has(id)};
    });
    const segments=titles(groups,[r.СегментНоменклатурыОграничения_Key,...(f?.segments||[]),...linked.map(c=>c.СегментНоменклатурыОграничения_Key)]);
    const audience=titles(buyers,[...(f?.partners||[]),...linked.map(c=>c.СегментПартнеров_Key)]);
    return {name:r.Description,brand:klatz(r.Description)||products.some(p=>p.brand),mode:r.СпособПредоставления,
      rate:r.ЗначениеСкидкиНаценки,conditions:linked.map(c=>c.Description),segments,audience,products,
      simple:f?.simple&&f.typed>=products.length&&products.every(p=>p.name&&!p.folder),filtered:r.УстановленДополнительныйОтбор};
  }).sort((a,b)=>Number(b.brand)-Number(a.brand)||a.name.localeCompare(b.name,'ru'));
  const campaigns=events.map(e=>({name:e.Description,from:date(e.ДатаНачала),until:date(e.ДатаОкончания),
    planFrom:date(e.ПлановаяДатаНачала),planUntil:date(e.ПлановаяДатаОкончания),closed:e.Завершено,
    segments:titles(groups,[e.СегментНоменклатуры_Key]),audience:titles(buyers,[e.СегментПартнеров_Key])}));
  // Для акции по цене проверяем ссылку в самом регистре, не сопоставляем по совпадению дат.
  const priced=[];
  try {
    const ids=[...known.keys()];
    for(let i=0;i<ids.length;i+=10){
      const batch=ids.slice(i,i+10);
      const rows=await read('InformationRegister_ЦеныНоменклатуры25_RecordType',
        ['Номенклатура_Key','МаркетинговоеМероприятие_Key','Period','Active'],condition(batch),2000);
      if(rows.length>=2000||rows.some(r=>!batch.includes(r.Номенклатура_Key)))throw Error('limit');
      priced.push(...rows);
    }
    const linked=priced.filter(r=>filled(r.МаркетинговоеМероприятие_Key));
    for(const [i,e] of events.entries()){
      const keys=new Set(linked.filter(r=>r.МаркетинговоеМероприятие_Key===e.Ref_Key).map(r=>r.Номенклатура_Key));
      campaigns[i].items=[...keys].map(id=>known.get(id).Артикул||known.get(id).Description);
    }
    log('eventLinks',{checked:priced.length,linked:linked.length,events:campaigns.map(c=>({from:c.from,until:c.until,planFrom:c.planFrom,planUntil:c.planUntil,closed:c.closed,skus:c.items.length,segments:c.segments.length,audience:c.audience.length})).slice(0,4)});
  }catch(e){ log('eventLinks',/^HTTP\d+$/.test(e.message)?e.message:'incomplete'); }
  const report={at:new Date(),rules,campaigns};
  await db.query("INSERT INTO settings (key,value) VALUES ('onec_offers',$1) ON CONFLICT (key) DO UPDATE SET value=excluded.value,updated_at=now()",[JSON.stringify(report)]);
  log('offers',{rules:rules.length,parsed:filters.size,extra:missing.length,found:names.size-known.size,
    withItems:rules.filter(r=>r.products.length).length,withSegment:rules.filter(r=>r.segments.length||r.audience.length).length,
    klatz:rules.filter(r=>r.brand).map(r=>({rate:r.rate,items:r.products.length,known:r.products.filter(p=>p.brand).length,simple:r.simple})).slice(0,15),
    events:campaigns.length,dates:campaigns.filter(c=>c.from||c.planFrom).length});
}
module.exports={inspect,collect,decoded,parseFilter};
