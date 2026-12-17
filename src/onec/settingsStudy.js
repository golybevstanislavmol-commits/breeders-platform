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
 for(const name of names.filter(k=>/^Document_(СчетНаОплатуКлиенту|СчетНаОплатуПокупателю|ПоступлениеБезналичныхДенежныхСредств|ПриходныйКассовыйОрдер)$/.test(k))){
   await step(name,async()=>{
     const keys=fields(name).filter(f=>/^(Ref_Key|Контрагент_Key|Партнер_Key|ЗаказКлиента(_Type|_Key)?|Основание(_Type|_Key)?|ХозяйственнаяОперация|РасшифровкаПлатежа|СчетНаОплату(_Type|_Key)?|ОбъектРасчетов(_Type|_Key)?)$/.test(f));
     const sample=await take(name,keys,posted,100,'Date desc');
     const people=await byId(C,sample.map(x=>x.Контрагент_Key),['ЮрФизЛицо']);
     const lines=sample.flatMap(x=>x.РасшифровкаПлатежа||[]);
     const links=[...sample,...lines];
     const types=Object.keys(links.reduce((a,x)=>Object.assign(a,x),{})).filter(k=>/_Type$/.test(k)&&/Документ|Объект|Заказ|Счет|Основание/.test(k));
     log('payment',{name,records:sample.length,retail:n(sample,x=>x.Контрагент_Key===first.Контрагент_Key),personal:n(sample,x=>people.some(c=>c.Ref_Key===x.Контрагент_Key&&c.ЮрФизЛицо==='ФизЛицо')),
       operations:enums(sample,'ХозяйственнаяОперация'),lines:lines.length,refs:types.map(k=>[k,[...new Set(links.map(x=>x[k]).filter(t=>/^(Document|Catalog)_[А-Яа-яЁё]+$/.test(t)))].slice(0,8)])});
   });
 }
}
async function run(db){
 if(!process.env.RAILWAY_ENVIRONMENT_ID)return;
 if(!(await db.query("INSERT INTO settings(key,value) VALUES ('ut_settings_1','started') ON CONFLICT DO NOTHING")).rowCount)return;
 const meta=await check();
 if(!meta.ok)throw Error('schema');
 await inspect(meta,read,(tag,data)=>console.log('ut-config1',tag,JSON.stringify(data)));
 console.log('ut-config1 done');
}
module.exports={run,inspect,enums,populated};
