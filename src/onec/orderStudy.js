// Diagnostics use only the OData GET reader. No records, contact details or IDs in output.
const {check}=require('./probe');
const {read,condition}=require('./audit');
const {identify}=require('./retail');
const {filled}=require('./products');
const order='Document_ЗаказКлиента',partner='Catalog_Партнеры',party='Catalog_Контрагенты';
const valid=v=>Array.isArray(v)?v.length>0:v!=null&&filled(v)&&!String(v).startsWith('0001-01-01')&&(!Array.isArray(v)||v.length>0);
function counts(rows,cols){
 return Object.fromEntries(cols.map(k=>{
   const values=rows.map(r=>r[k]).filter(valid);
   return [k,[values.length,new Set(values.map(v=>Array.isArray(v)?v.length:v)).size]];
 }));
}
const head=['Партнер_Key','Контрагент_Key','Организация_Key','Склад_Key','Соглашение_Key','Договор_Key','Валюта_Key','Менеджер_Key','Подразделение_Key','Касса_Key','БанковскийСчетОрганизации_Key','КонтактноеЛицо_Key','Грузополучатель_Key','НомерПоДаннымКлиента','ДатаПоДаннымКлиента','ИдентификаторПлатежа','КартаЛояльности_Key','АдресДоставки','ДополнительнаяИнформацияПоДоставке','Комментарий','ДатаОтгрузки','СпособДоставки','ФормаОплаты','ХозяйственнаяОперация','НалогообложениеНДС','ЦенаВключаетНДС','Статус','ЭтапыГрафикаОплаты','ДополнительныеРеквизиты','СкидкиНаценки'];
const line=['Номенклатура_Key','Склад_Key','Характеристика_Key','Упаковка_Key','Количество','КоличествоУпаковок','ВидЦены_Key','Цена','Сумма','СуммаСНДС','СуммаНДС','СтавкаНДС_Key','ВариантОбеспечения','ДатаОтгрузки','КодСтроки','ИдентификаторСтроки','Отменено'];
async function inspect(meta,query,log){
 const obj=name=>meta.objects.find(o=>o.name===name);
 const fields=name=>obj(name)?.fields||[];
 const take=(name,cols,filter,limit,sort)=>query(name,cols.filter(k=>fields(name).includes(k)),filter,limit,sort);
 const step=async(key,f)=>{try{await f()}catch(e){log(key,/^HTTP\d+$/.test(e.message)?e.message:'unavailable')}};
 const {found,clauses}=await identify(fields,query,condition,()=>{});
 if(found.some(s=>s.size!==1))throw Error('identity');
 const filter='DeletionMark eq false and Posted eq true and ('+clauses.join(' or ')+')';
 const cols=[...new Set([...head,...fields(order).filter(k=>/внешн|интернет|сайта|обмен|источник|идентификатор|доставк|перевозчик|оплат|поДанным/i.test(k))])].filter(k=>fields(order).includes(k));
 log('fields',cols);
 log('tables',obj(order).tables.map(t=>t.name));
 log('lineFields',obj(order).tables.find(t=>t.name==='Товары')?.fields.filter(k=>/строк|обеспеч|отгруз|сумм|цен|скид|ставк|колич|упаков|номенклатур|склад|характери|отмен/i.test(k)));
 let rows;
 for(const limit of [100,30,10]){
   try{rows=await take(order,['Ref_Key','Date','СуммаДокумента','Товары',...cols],filter,limit,'Date desc,Ref_Key');break}
   catch(e){if(limit===10)throw e}
 }
 if(!rows.length)throw Error('missing');
 const ids=rows.map(r=>r.Ref_Key);
 const lines=rows.flatMap(r=>r.Товары||[]);
 log('sample',{n:rows.length,lines:lines.length,both:rows.filter(r=>found[0].has(r.Партнер_Key)&&found[1].has(r.Контрагент_Key)).length,
   matchTotal:rows.filter(r=>Math.abs(r.Товары.filter(t=>!t.Отменено).reduce((s,t)=>s+Number(t.Сумма),0)-r.СуммаДокумента)<.01).length,
   multiStore:rows.filter(r=>new Set(r.Товары.map(t=>t.Склад_Key).filter(valid)).size>1).length,
   lineStore:rows.filter(r=>r.Товары.every(t=>t.Склад_Key===r.Склад_Key)).length,
   discounted:lines.filter(t=>+t.СуммаРучнойСкидки||+t.СуммаАвтоматическойСкидки).length,
   packDiff:lines.filter(t=>+t.Количество!==+t.КоличествоУпаковок).length});
 for(let i=0;i<cols.length;i+=15)log('head'+i,counts(rows,cols.slice(i,i+15)));
 log('lines',counts(lines,line));
 for(const [list,keys] of [[rows,['Статус','ХозяйственнаяОперация','СпособДоставки','ФормаОплаты','НалогообложениеНДС','ЦенаВключаетНДС']],[lines,['ВариантОбеспечения']]]){
   for(const k of keys){
     const choices=[...new Set(list.map(r=>r[k]).filter(valid))].filter(v=>/^[а-яёА-ЯЁ]{2,60}$|^(true|false)$/.test(v));
     log(k,choices.slice(0,10).map(v=>[v,list.filter(r=>r[k]===v).length]));
   }
 }
 const sales='Document_РеализацияТоваровУслуг';
 log('partyFields',fields(party).filter(k=>/Партнер|Владел|Owner|ЮрФиз|Контакт|Головн|ВидКонтрагента|Контрагент|ИНН/.test(k)));
 const ref=rows[0].Контрагент_Key,pid=rows[0].Партнер_Key;
 for(const [name,id] of [[party,ref],[partner,pid]]){
   const keys=['Партнер_Key','Owner_Key','ЮрФизЛицо','Клиент','ВидКонтрагента','ОсновнойМенеджер_Key','КонтактнаяИнформация'];
   const readInfo=async(filter,limit)=>take(name,['Ref_Key',...keys],filter,limit);
   const report=(kind,items)=>{
     const contacts=items.flatMap(r=>r.КонтактнаяИнформация||[]);
     log(kind+name,{n:items.length,fields:counts(items,keys.filter(k=>fields(name).includes(k))),
      retailLink:items.filter(r=>r.Партнер_Key===pid||r.Owner_Key===pid).length,
      retailBuyer:items.filter(r=>r.Клиент===true).length,contactLines:contacts.length,
      withPhone:items.filter(r=>r.КонтактнаяИнформация?.some(c=>valid(c.НомерТелефона))).length,
      legal:items.filter(r=>r.ЮрФизЛицо==='ЮрЛицо').length,personal:items.filter(r=>r.ЮрФизЛицо==='ФизЛицо').length});
   };
   await step('retail'+name,async()=>report('retail',await readInfo(condition([id],'Ref_Key'),1)));
   await step('other'+name,async()=>report('other',await readInfo("DeletionMark eq false",50)));
   if(name===party)await step('minimal',async()=>{
     const keys=fields(name).filter(k=>['Партнер_Key','Owner_Key','ЮрФизЛицо','ВидКонтрагента'].includes(k));
     for(const k of keys){
       const [value]=await take(name,['Ref_Key',k],condition([id],'Ref_Key'),1);
       log('direct'+k,{filled:valid(value?.[k]),matches:value?.[k]===pid,person:value?.[k]==='ФизЛицо'});
     }
   });
 }
 const agreement='Catalog_СоглашенияСКлиентами';
 await step('agreement',async()=>{
   const keys=['Контрагент_Key','Партнер_Key','Организация_Key','Валюта_Key','ВидЦен_Key','ЦенаВключаетНДС','ИспользуютсяДоговорыКонтрагентов','ГрафикОплаты_Key','ФормаОплаты','СегментПартнеров_Key'];
   const [a]=await take(agreement,['Ref_Key',...keys],condition([rows[0].Соглашение_Key],'Ref_Key'),1);
   log('agreement',{filled:keys.filter(k=>valid(a[k])),partner:a.Партнер_Key===pid,party:a.Контрагент_Key===ref,usesContract:a.ИспользуютсяДоговорыКонтрагентов===true});
 });
 const pay=rows.flatMap(r=>r.ЭтапыГрафикаОплаты||[]);
 log('pay',{n:pay.length,fields:Object.keys(pay[0]||{}),match:rows.filter(r=>r.ЭтапыГрафикаОплаты?.length===1&&+r.ЭтапыГрафикаОплаты[0].СуммаПлатежа===+r.СуммаДокумента).length});
 for(const k of ['СпособДоставки25','СпособУказанияДоставки','ВидПланированияДоставки','ТребуетсяДоставка']){
   const values=rows.map(r=>r[k]).filter(x=>valid(x)&&/^[а-яёА-ЯЁ]{2,60}$|^(true|false)$/.test(x));
   log(k,[...new Set(values)].slice(0,6).map(v=>[v,values.filter(x=>x===v).length]));
 }
 await step('lookup',async()=>{
   const found=await take(order,['Ref_Key'],"НомерПоДаннымКлиента eq 'LIGALAP-PROBE-NO-ORDER'",1);
   log('lookup',{supported:true,hits:found.length});
 });
 await step('fulfilment',async()=>{
   const result=[];
   for(let i=0;i<ids.length;i+=10){
    const f=ids.slice(i,i+10).map(id=>"ЗаказКлиента eq cast(guid'"+id+"', 'Document_ЗаказКлиента')").join(' or ');
    const batch=await take(sales,['Ref_Key','Posted','ЗаказКлиента','СуммаДокумента','Товары'],"Posted eq true and DeletionMark eq false and ("+f+")",100);
    result.push(...batch);
   }
   const count=fn=>rows.filter(r=>fn(r,result.filter(x=>x.ЗаказКлиента===r.Ref_Key))).length;
   const byStatus=status=>count((r,a)=>r.Статус===status&&a.length);
   const saleLines=result.flatMap(s=>s.Товары||[]);
   log('fulfilment',{sales:result.length,orders:count((r,a)=>a.length),closed:byStatus('Закрыт'),active:byStatus('КОбеспечению'),
    multiple:count((r,a)=>a.length>1),equal:count((r,a)=>a.length&&Math.abs(a.reduce((s,x)=>s+Number(x.СуммаДокумента),0)-r.СуммаДокумента)<.01),
    lines:saleLines.length,linked:saleLines.filter(l=>ids.includes(l.ЗаказКлиента)).length});
 });
}
async function run(db){
 if(!process.env.RAILWAY_ENVIRONMENT_ID)return;
 const r=await db.query("INSERT INTO settings(key,value) VALUES ('order_study_2','started') ON CONFLICT DO NOTHING");
 if(!r.rowCount)return;
 const log=(k,v)=>console.log('order-study-2',k,JSON.stringify(v));
 const meta=await check();
 if(!meta.ok)return log('schema',false);
 await inspect(meta,read,log);
 log('done',true);
}
module.exports={run,counts,inspect};
