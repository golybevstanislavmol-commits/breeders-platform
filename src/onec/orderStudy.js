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
 for(const [i,name] of [partner,party].entries())await step(name,async()=>{
   const k=fields(name).filter(f=>/^(Партнер_Key|ЮрФизЛицо|Клиент|ФизЛицо|ГоловнойКонтрагент_Key|ОсновнойМенеджер_Key|КонтактнаяИнформация|ИНН|ДополнительныеРеквизиты|ГруппаДоступа_Key|РегистрационныйНомер|ОсновнойКонтрагент_Key)$/.test(f));
   const retail=await take(name,['Ref_Key',...k],condition([...found[i]],'Ref_Key'),1);
   const other=await take(name,['Ref_Key',...k],'DeletionMark eq false'+(fields(name).includes('IsFolder')?' and IsFolder eq false':''),50,'Code desc');
   log(name,{retail:counts(retail,k),sample:counts(other,k),linked:i===1&&found[0].has(retail[0]?.Партнер_Key),
    contactFields:obj(name).tables.find(t=>t.name==='КонтактнаяИнформация')?.fields});
 });
 const sales='Document_РеализацияТоваровУслуг';
 const state='InformationRegister_СостоянияЗаказовКлиентов';
 for(const name of [sales,state,'Catalog_СоглашенияСКлиентами','Catalog_КонтактныеЛицаПартнеров']){
   log('links',{name,published:!!obj(name),fields:fields(name).filter(f=>/заказ|состояни|оплач|отгруж|оплат|соглашен|партнер|контрагент|клиент|владелец|цен|организац|валют|менеджер|основани|контакт/i.test(f)).slice(0,30),
   links:obj(name)?.tables.find(t=>t.name==='Товары')?.fields.filter(k=>/заказ|основани|строк/i.test(k))});
 }
 for(const name of [sales,state]){
   const k=fields(name).find(f=>/^(ЗаказКлиента|Заказ|ДокументЗаказа)(_Key)?$/.test(f));
   if(!k)continue;
   await step(name,async()=>{
     const polymorph=fields(name).includes(k+'_Type');
     const f=polymorph?ids.slice(0,10).map(id=>k+" eq cast(guid'"+id+"', 'Document_ЗаказКлиента')").join(' or '):condition(ids.slice(0,10),k);
     const result=await take(name,[k,'Состояние','Posted','Ref_Key'],'('+f+')',100);
     log('related',{name,rows:result.length,matched:new Set(result.map(x=>x[k]).filter(x=>ids.includes(x))).size,posted:result.filter(r=>r.Posted).length});
   });
 }
}
async function run(db){
 if(!process.env.RAILWAY_ENVIRONMENT_ID)return;
 const r=await db.query("INSERT INTO settings(key,value) VALUES ('order_study_1','started') ON CONFLICT DO NOTHING");
 if(!r.rowCount)return;
 const log=(k,v)=>console.log('order-study-1',k,JSON.stringify(v));
 const meta=await check();
 if(!meta.ok)return log('schema',false);
 await inspect(meta,read,log);
 log('done',true);
}
module.exports={run,counts,inspect};
