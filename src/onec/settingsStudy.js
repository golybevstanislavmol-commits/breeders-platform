const {read,condition}=require('./audit');
const {check}=require('./probe');
const {identify}=require('./retail');
const {filled}=require('./products');
const A='Catalog_СоглашенияСКлиентами', P='Catalog_Партнеры', C='Catalog_Контрагенты', O='Document_ЗаказКлиента', S='Catalog_СегментыПартнеров';
const active='DeletionMark eq false',posted=active+' and Posted eq true';
const breeder=/заводчик|бридер|питомник|breeder|лига лап/i;
const n=(r,f)=>r.filter(f).length;
const populated=(r,keys)=>Object.fromEntries(keys.map(k=>[k,n(r,x=>Array.isArray(x[k])?x[k].length:filled(x[k]))]));
function enums(r,k){
 const result={};
 for(const x of r){
   const v=x[k];
   if(typeof v==='string'&&/^[А-ЯЁа-яё]{2,52}$/.test(v))result[v]=(result[v]||0)+1;
 }
 return Object.entries(result).slice(0,12);
}
async function inspect(meta,query,log){
 const obj=name=>meta.objects.find(o=>o.name===name);
 const fields=name=>obj(name)?.fields||[];
 const take=(name,cols,filter=active,limit=100,sort='',skip=0)=>{
   const keys=[...new Set(cols.filter(k=>fields(name).includes(k)))];
   if(!keys.length)throw Error('missing');
   return query(name,keys,filter,limit,sort,skip);
 };
 const step=async(k,fn)=>{try{await fn()}catch(e){log(k,/^HTTP\d+$|^size$|^missing$/.test(e.message)?e.message:'unavailable')}};
 const byId=async(name,ids,keys)=>{
   const result=[];
   const refs=[...new Set(ids.filter(filled))].slice(0,100);
   for(let i=0;i<refs.length;i+=10)result.push(...await take(name,['Ref_Key',...keys],condition(refs.slice(i,i+10),'Ref_Key'),10));
   return result;
 };
 const names=meta.objects.map(o=>o.name);
 const important=names.filter(k=>/^(Catalog_(ТочкиДоставки|ЗоныДоставки|ВидыКонтактнойИнформации|ОбъектыРасчетов|ГруппыПартнеров|СегментыПартнеров)|Document_(СчетНаОплату|СчетКлиент|ПоступлениеБезналичн|ПриходныйКассовый)|InformationRegister_(СостоянияЗаказ|СостоянияОплат|СоставСегмент)|AccumulationRegister_(РасчетыСКлиент|ОплатаЗаказ))/i.test(k)&&!k.includes('_RecordType'));
 log('objects',important.slice(0,35));
 log('schema',names.filter(k=>/счетнаоплат|точкидостав|праводоступа|правадоступа|группыпартнер|партнерысегмент|партнерывсегмент/i.test(k)).slice(0,25));
 log('methods',meta.functions.filter(x=>/печат|счетнаоплат|праводоступа|правадоступа/i.test(x)).slice(0,15));
 for(const name of [P,C,A,O,'Catalog_ТочкиДоставки'])if(obj(name)){
   const o=obj(name);
   log('constraints',{name,total:o.fields.length,notNull:o.notNull?.length,first:o.notNull?.slice(0,12),access:o.access,max:o.numberLength,
     fields:o.fields.filter(k=>/^(Parent_Key|IsFolder|Owner_Key|Владелец_Key|Группа.*_Key|.*Сегмент.*_Key|Типовое.*|Индивидуальное.*|Статус|ВидСоглашения|.*Внешн.*|.*Сайт.*|.*Нов.*Клиент.*|.*Интернет.*)$/.test(k))});
 }
 for(const name of important.filter(k=>/ТочкиДоставки|ЗоныДоставки|СчетНаОплат|Безналичных|ОбъектыРасчетов|РасчетыСКлиентам$|ВидыКонтактной/.test(k)).slice(0,12)){
   const o=obj(name),link=/заказ|основан|счетнаоплат|оплат|объектрасч|расшифров|контрагент|партнер|плательщик|документрасч|зона|адрес|owner|ссылк|объект_|группа|видоперации/i;
   log('layout',{name,header:o.fields.filter(f=>link.test(f)).slice(0,22),tables:o.tables.filter(t=>/Расшифров|Оплат|Товары|Состав/.test(t.name)).map(t=>[t.name,t.fields.filter(f=>link.test(f)).slice(0,15)])});
 }
 const {found,clauses}=await identify(fields,query,condition,()=>{});
 if(found.some(s=>s.size!==1))throw Error('identity');
 const retail=posted+' and ('+clauses.join(' or ')+')';
 const orders=await take(O,['Ref_Key','ДатаОтгрузки','Соглашение_Key','Организация_Key','Партнер_Key','Контрагент_Key','Склад_Key','ТочкаДоставки_Key','ЗонаДоставки_Key','ТребуетсяДоставка','ЭтапыГрафикаОплаты','АдресДоставкиЗначение','АдресДоставкиЗначенияПолей','СкладыСведенияДоставки','СпособДоставки25'],retail,100,'Date desc');
 const first=orders[0];
 const pay=orders.flatMap(d=>d.ЭтапыГрафикаОплаты||[]);
 log('terms',{orders:orders.length,pay:enums(pay,'ВариантОплаты'),basis:enums(pay,'ВариантОтсчета'),full:n(pay,x=>+x.ПроцентПлатежа===100),
  dueShip:n(pay,x=>x.ДатаПлатежа===x.ДатаОтгрузки),request:n(orders,x=>x.ТребуетсяДоставка),
  noPoint:n(orders,x=>x.ТребуетсяДоставка&&!filled(x.ТочкаДоставки_Key)),structured:n(orders,x=>typeof x.АдресДоставкиЗначение==='string'&&/^[{<]/.test(x.АдресДоставкиЗначение.trim())),
  deliveryFields:Object.keys(orders.find(x=>x.СкладыСведенияДоставки?.length)?.СкладыСведенияДоставки[0]||{})});
 let agreements=[];
 await step('agreements',async()=>{
   const keys=['Ref_Key','IsFolder','Партнер_Key','Контрагент_Key','Организация_Key','Шаблон','Типовое','Индивидуальное','Соглашение_Key','ВидЦен_Key','Статус','СегментПартнеров_Key','ДатаНачалаДействия','ДатаОкончанияДействия','ИспользуютсяДоговорыКонтрагентов','ГрафикОплаты_Key','ФормаОплаты','Валюта_Key','ЦенаВключаетНДС'];
   for(let skip=0;skip<5000;){
    const part=await take(A,keys,active,500,'Ref_Key',skip);
    if(!part.length)break;
    agreements.push(...part);skip+=part.length;
   }
   const retailA=agreements.find(x=>x.Ref_Key===first.Соглашение_Key);
   const free=agreements.filter(x=>!x.IsFolder&&!filled(x.Партнер_Key)&&!filled(x.Контрагент_Key));
   const candidates=free.filter(x=>x.Статус==='Действует'&&(!filled(x.Организация_Key)||x.Организация_Key===first.Организация_Key));
   log('agreements',{all:agreements.length,status:enums(agreements,'Статус'),unbound:free.length,freeStatus:enums(free,'Статус'),fields:populated(free,['СегментПартнеров_Key','ВидЦен_Key','ГрафикОплаты_Key','Организация_Key']),
    baseLink:filled(retailA?.Соглашение_Key),parentFree:free.some(x=>x.Ref_Key===retailA?.Соглашение_Key),candidates:candidates.length,samePrice:n(candidates,x=>x.ВидЦен_Key===retailA?.ВидЦен_Key),
    simple:n(candidates,x=>!filled(x.СегментПартнеров_Key)&&!x.ИспользуютсяДоговорыКонтрагентов),linked:n(agreements,x=>filled(x.Соглашение_Key))});
 });
 await step('segments',async()=>{
   const segments=await take(S,['Ref_Key','Description','СпособФормирования','IsFolder'],active,1000);
   const target=segments.filter(x=>!x.IsFolder&&breeder.test(x.Description));
   const groups=await byId(S,target.map(x=>x.Ref_Key),['ПартнерыПоСегменту']);
   const members=new Set(groups.flatMap(g=>(g.ПартнерыПоСегменту||[]).map(r=>r.Партнер_Key).filter(filled)));
   log('segments',{all:segments.length,target:target.length,method:enums(target,'СпособФормирования'),explicit:members.size,retail:members.has(first.Партнер_Key),
    agreements:n(agreements,a=>target.some(t=>t.Ref_Key===a.СегментПартнеров_Key))});
 });
 await step('points',async()=>{
   const name='Catalog_ТочкиДоставки';
   const keys=fields(name).filter(k=>/^(Owner_Key|Партнер_Key|ЗонаДоставки_Key|Адрес.*|Контрагент_Key|Владелец_Key|Склад_Key|Клиент_Key|КонтактноеЛицо_Key)$/.test(k));
   const points=await byId(name,orders.map(x=>x.ТочкаДоставки_Key),keys);
   const matched=orders.filter(d=>points.some(p=>p.Ref_Key===d.ТочкаДоставки_Key&&filled(p.ЗонаДоставки_Key)&&p.ЗонаДоставки_Key===d.ЗонаДоставки_Key));
   log('points',{found:points.length,populated:populated(points,keys),partner:n(points,p=>[p.Партнер_Key,p.Owner_Key,p.Владелец_Key].includes(first.Партнер_Key)),zones:matched.length});
 });
 const docs=await take(O,['Ref_Key','Партнер_Key','Контрагент_Key','Соглашение_Key','Договор_Key','ЭтапыГрафикаОплаты','ТочкаДоставки_Key'],posted,150,'Date desc');
 const clients=await byId(C,docs.map(x=>x.Контрагент_Key),['ЮрФизЛицо','Партнер_Key']);
 const persons=clients.filter(c=>c.ЮрФизЛицо==='ФизЛицо'&&c.Ref_Key!==first.Контрагент_Key);
 const other=docs.filter(d=>persons.some(x=>x.Ref_Key===d.Контрагент_Key));
 log('personal',{checked:docs.length,clients:clients.length,types:enums(clients,'ЮрФизЛицо'),persons:persons.length,orders:other.length,contracts:n(other,x=>filled(x.Договор_Key)),
   generic:n(other,d=>agreements.some(a=>a.Ref_Key===d.Соглашение_Key&&!filled(a.Партнер_Key)&&!filled(a.Контрагент_Key))),pay:enums(other.flatMap(d=>d.ЭтапыГрафикаОплаты||[]),'ВариантОплаты')});
 const invoice='Document_СчетНаОплатуКлиенту',bank='Document_ПоступлениеБезналичныхДенежныхСредств',settle='Catalog_ОбъектыРасчетов';
 const classes=(rows,k)=>Object.fromEntries(['ЗаказКлиента','РеализацияТоваровУслуг','СчетНаОплатуКлиенту','ДоговорыКонтрагентов','Партнеры','Контрагенты','Склады','Организации','СоглашенияСКлиентами'].map(label=>[label,n(rows,x=>String(x[k]||'').endsWith('_'+label))]).filter(x=>x[1]));
 const distinct=(rows,k)=>new Set(rows.map(r=>r[k]).filter(filled)).size;
 log('available',{partner:fields(P).filter(k=>/ВА_|Пользователь|Группа|Parent|Сайт|Менеджер|Состояние|Клиент/.test(k)),siteType:obj(P).fieldTypes.ВА_ИдентификаторСайта,
  order:fields(O).filter(k=>/ВА_|Идентификатор|Внешн|^КМД/.test(k)),invoice:fields(invoice).filter(k=>/Документ|Платеж|Оплат|Сумма|Печат|Товар|Основан/.test(k)),point:fields('Catalog_ТочкиДоставки')});
 await step('template',async()=>{
   const details=await byId(A,agreements.filter(x=>x.Типовое||(!filled(x.Партнер_Key)&&!filled(x.Контрагент_Key))).map(x=>x.Ref_Key),
   ['Типовое','Статус','ДатаНачалаДействия','ДатаОкончанияДействия','ВидЦен_Key','Валюта_Key','СегментПартнеров_Key','СегментНоменклатуры_Key','ДоступноВнешнимПользователям','ИспользуютсяДоговорыКонтрагентов','Организация_Key','Партнер_Key','Контрагент_Key','ЦенаВключаетНДС','ЭтапыГрафикаОплаты','ГрафикОплаты_Key','ФормаОплаты']);
   const free=details.filter(x=>!filled(x.Партнер_Key)&&!filled(x.Контрагент_Key));
   const a=free[0],r=agreements.find(x=>x.Ref_Key===first.Соглашение_Key);
   log('template',{typical:n(agreements,x=>x.Типовое),freeTypical:n(free,x=>x.Типовое),based:n(agreements,x=>x.Соглашение_Key===a.Ref_Key),sameOrg:a.Организация_Key===first.Организация_Key,
    sameCurrency:a.Валюта_Key===r.Валюта_Key,vat:a.ЦенаВключаетНДС,public:a.ДоступноВнешнимПользователям,productSegment:filled(a.СегментНоменклатуры_Key),
    start:String(a.ДатаНачалаДействия).slice(0,10),end:String(a.ДатаОкончанияДействия).slice(0,10),stages:a.ЭтапыГрафикаОплаты?.length,terms:enums(a.ЭтапыГрафикаОплаты||[],'ВариантОплаты'),
    usedDirect:n(docs,d=>d.Соглашение_Key===a.Ref_Key),individual:n(docs,d=>agreements.some(x=>x.Ref_Key===d.Соглашение_Key&&x.Партнер_Key===d.Партнер_Key))});
 });
 await step('partners',async()=>{
   const keys=['Parent_Key','ГруппаДоступа_Key','ВА_ИдентификаторСайта','Клиент','ОсновнойМенеджер_Key','ЮрФизЛицо'];
   const recent=await byId(P,docs.map(d=>d.Партнер_Key),keys);
   const more=await take(P,keys,active+' and Клиент eq true',1000);
   log('partners',{sample:more.length,types:enums(more,'ЮрФизЛицо'),set:populated(more,keys),siteDistinct:distinct(more,'ВА_ИдентификаторСайта'),recent:recent.length,recentSet:populated(recent,keys),parents:distinct(recent,'Parent_Key')});
 });
 await step('physical',async()=>{
   const sample=await take(C,['Ref_Key','Партнер_Key','ИНН','КонтактнаяИнформация'],active+" and ЮрФизЛицо eq 'ФизЛицо'",100);
   const others=sample.filter(x=>x.Ref_Key!==first.Контрагент_Key);
   const ps=await byId(P,others.map(c=>c.Партнер_Key),['Клиент','ЮрФизЛицо','ОсновнойМенеджер_Key','КонтактнаяИнформация']);
   log('physical',{n:others.length,contacts:populated(others,['Партнер_Key','ИНН','КонтактнаяИнформация']),linked:ps.length,buyers:n(ps,p=>p.Клиент),types:enums(ps,'ЮрФизЛицо'),phones:n(ps,p=>p.КонтактнаяИнформация?.some(c=>filled(c.НомерТелефона)))});
   const ids=others.filter(x=>ps.some(p=>p.Ref_Key===x.Партнер_Key&&p.Клиент)).map(x=>x.Ref_Key).slice(0,20);
   if(ids.length)for(const name of [invoice,O]){
     await step('individualCheck',async()=>{
       const matches=await take(name,['Контрагент_Key','Соглашение_Key','Договор_Key','ДокументОснование_Type'],posted+' and ('+condition(ids,'Контрагент_Key')+')',100);
       log('individualCheck',{name,checked:ids.length,n:matches.length,unique:distinct(matches,'Контрагент_Key'),basis:classes(matches,'ДокументОснование_Type'),withContract:n(matches,m=>filled(m.Договор_Key))});
     });
   }
 });
 await step('pointOwner',async()=>{
   const points=await byId('Catalog_ТочкиДоставки',orders.map(x=>x.ТочкаДоставки_Key),['Owner','Owner_Type','ЗонаДоставки_Key','ИдентификаторАдреса']);
   log('pointOwner',{owners:classes(points,'Owner_Type'),partner:n(points,p=>p.Owner===first.Партнер_Key),party:n(points,p=>p.Owner===first.Контрагент_Key),hasOwner:n(points,p=>filled(p.Owner)),addressIds:distinct(points,'ИдентификаторАдреса'),zone:distinct(points,'ЗонаДоставки_Key'),orderZone:distinct(orders,'ЗонаДоставки_Key')});
 });
 await step('bill',async()=>{
   const bills=await take(invoice,['Ref_Key','Контрагент_Key','ДокументОснование_Type','ДокументОснование','СуммаДокумента','ЧастичнаяОплата','ФормаОплаты'],posted,300,'Date desc');
   const retailBills=bills.filter(b=>b.Контрагент_Key===first.Контрагент_Key);
   const linked=await byId(O,retailBills.map(b=>b.ДокументОснование).filter(x=>/^[\da-f-]{36}$/i.test(x)),['Контрагент_Key','СуммаДокумента']);
   log('bill',{all:bills.length,retail:retailBills.length,basis:classes(bills,'ДокументОснование_Type'),retailBasis:classes(retailBills,'ДокументОснование_Type'),partial:n(retailBills,b=>b.ЧастичнаяОплата),payment:enums(retailBills,'ФормаОплаты'),linked:linked.length,
   same:n(linked,o=>retailBills.some(b=>b.ДокументОснование===o.Ref_Key&&b.Контрагент_Key===o.Контрагент_Key&&+b.СуммаДокумента===+o.СуммаДокумента))});
 });
 for(const name of [bank,'Document_ПриходныйКассовыйОрдер'])await step('settlement',async()=>{
   const sample=await take(name,['Ref_Key','Контрагент_Key','ДокументОснование_Type','ОбъектРасчетов_Key','РасшифровкаПлатежа','СуммаДокумента','ПроведеноБанком'],posted+' and '+condition([first.Контрагент_Key],'Контрагент_Key'),60,'Date desc');
   const lines=sample.flatMap(b=>b.РасшифровкаПлатежа||[]);
   const ids=lines.map(l=>l.ОбъектРасчетов_Key);
   log('receipt',{name,n:sample.length,bankConfirmed:n(sample,r=>r.ПроведеноБанком),basis:classes(sample,'ДокументОснование_Type'),lines:lines.length,split:n(sample,r=>r.РасшифровкаПлатежа?.length>1),base:classes(lines,'ОснованиеПлатежа_Type'),fields:populated(lines,['ОбъектРасчетов_Key','Сумма','СуммаВзаиморасчетов']),distinct:distinct(lines,'ОбъектРасчетов_Key')});
   const objects=await byId(settle,ids,['Объект','Объект_Type','Партнер_Key']);
   log('settle',{name,found:objects.length,partner:n(objects,x=>x.Партнер_Key===first.Партнер_Key),types:classes(objects,'Объект_Type')});
   const targets=objects.filter(x=>String(x.Объект_Type).endsWith('_ЗаказКлиента'));
   const matched=await byId(O,targets.map(x=>x.Объект),['СуммаДокумента','Контрагент_Key']);
   log('reconcile',{name,orders:matched.length,retail:n(matched,x=>x.Контрагент_Key===first.Контрагент_Key),equal:n(matched,x=>Math.abs(lines.filter(l=>targets.some(t=>t.Ref_Key===l.ОбъектРасчетов_Key&&t.Объект===x.Ref_Key)).reduce((v,l)=>v+Number(l.Сумма),0)-x.СуммаДокумента)<.01)});
 });

}
async function individual(meta,query,log){
 const fields=name=>meta.objects.find(o=>o.name===name)?.fields||[];
 const {found}=await identify(fields,query,condition,()=>{});
 if(found.some(s=>s.size!==1))throw Error('identity');
 const groups=await query(S,['Ref_Key','Description','СпособФормирования','ПартнерыПоСегменту'],active,20);
 log('manual',groups.map(x=>({club:breeder.test(x.Description),members:x.ПартнерыПоСегменту?.length,fields:Object.keys(x.ПартнерыПоСегменту?.[0]||{})})));
 const physical=new Map();
 for(let i=0;i<10;i++){
   const batch=await query(C,['Ref_Key','Партнер_Key'],active+" and ЮрФизЛицо eq 'ФизЛицо'",1000,'Ref_Key',i*1000);
   for(const c of batch)if(!found[1].has(c.Ref_Key))physical.set(c.Ref_Key,c.Партнер_Key);
   if(batch.length<1000)break;
 }
 const keys=['Ref_Key','Типовое','Контрагент_Key','Партнер_Key','Соглашение_Key','ИспользуютсяДоговорыКонтрагентов','ВидЦен_Key','Статус'];
 const agreements=await query(A,keys,active,1500,'Ref_Key');
 const template=agreements.find(x=>x.Типовое);
 const privateA=agreements.filter(x=>physical.has(x.Контрагент_Key));
 log('personAgreements',{individuals:physical.size,all:agreements.length,personal:privateA.length,based:n(privateA,x=>x.Соглашение_Key===template?.Ref_Key),
   genericParty:n(agreements,x=>!filled(x.Контрагент_Key)),contracts:n(privateA,x=>x.ИспользуютсяДоговорыКонтрагентов)});
 const payment='Document_ПоступлениеБезналичныхДенежныхСредств';
 const bills='Document_СчетНаОплатуКлиенту';
 for(const name of [bills,O,payment]){
   const cols=['Ref_Key','Контрагент_Key','Партнер_Key','Соглашение_Key','Договор_Key','ДокументОснование_Type','ПроведеноБанком'].filter(k=>fields(name).includes(k));
   const docs=[];
   const filter=posted+" and Контрагент_Key ne guid'"+[...found[1]][0]+"'";
   try{
    for(let i=0;i<6;i++){
      const part=await query(name,cols,filter,500,'Date desc,Ref_Key',i*500);
      docs.push(...part);
      if(part.length<500)break;
    }
    const candidates=docs.filter(x=>physical.has(x.Контрагент_Key));
    const typ=docs.filter(x=>x.Соглашение_Key===template?.Ref_Key);
    log('nonretail',{name,checked:docs.length,unique:new Set(docs.map(x=>x.Контрагент_Key)).size,privateRecords:candidates.length,
      privateClients:new Set(candidates.map(x=>x.Контрагент_Key)).size,matching:n(candidates,x=>x.Партнер_Key===physical.get(x.Контрагент_Key)),
      invoiceOrder:n(candidates,x=>String(x.ДокументОснование_Type).endsWith('_ЗаказКлиента')),
      confirmed:n(candidates,x=>x.ПроведеноБанком),contracts:n(candidates,x=>filled(x.Договор_Key)),
      typical:typ.length,personalAgreement:n(candidates,x=>privateA.some(a=>a.Ref_Key===x.Соглашение_Key))});
   }catch(e){log('unavailable',{name,checked:docs.length,error:/^HTTP\d+$/.test(e.message)?e.message:'failed'})}
 }
}

async function run(db){
 if(!process.env.RAILWAY_ENVIRONMENT_ID)return;
 if(!(await db.query("INSERT INTO settings(key,value) VALUES ('ut_settings_3','started') ON CONFLICT DO NOTHING")).rowCount)return;
 const meta=await check();
 if(!meta.ok)throw Error('schema');
 await individual(meta,read,(tag,data)=>console.log('ut-config3',tag,JSON.stringify(data)));
 console.log('ut-config3 done');
}
module.exports={run,inspect,enums,populated};
