const {read,condition}=require('./audit');
const {configuration}=require('./metadata');
const {check}=require('./probe');
const {filled}=require('./products');
const {randomBytes,randomUUID}=require('node:crypto');
const P='Catalog_Партнеры',C='Catalog_Контрагенты',O='Document_ЗаказКлиента',A='Catalog_СоглашенияСКлиентами';
const active='DeletionMark eq false';
const log=(k,v)=>console.log('ut-pilot',k,JSON.stringify(v));
const exact=a=>{if(a.length!==1)throw Error('count'+a.length);return a[0]};
async function prepare(db,name,phone){
 const meta=await check();
 if(!meta.ok)throw Error('schema');
 log('registers8',meta.objects.map(x=>x.name).filter(k=>k.startsWith('InformationRegister_ДополнительныеСведения')));
 const obj=k=>meta.objects.find(o=>o.name===k);
 const q=async(k,keys,filter=active,max=100,sort='')=>read(k,keys.filter(x=>obj(k).fields.includes(x)),filter,max,sort);
 const user=await db.query("SELECT id FROM users WHERE phone=$1 OR lower(name)=lower($2) OR lower(name)=lower($3)",[phone,name,name.split(' ').reverse().join(' ')]);
 const product=await db.query("SELECT id,price,stock,in_stock FROM products WHERE sku='230810' AND active");
 log('site',{users:user.rowCount,products:product.rows});
 const sku=exact(await q('Catalog_Номенклатура',['Ref_Key','Description','ЕдиницаИзмерения_Key','СтавкаНДС_Key'],active+" and IsFolder eq false and Артикул eq '230810'",3));
 const stores=await q('Catalog_Склады',['Description','Ref_Key'],active,100);
 const all=stores.filter(x=>/варшавк/i.test(x.Description));
 log('storeNames',all.map(x=>x.Description));
 const wh=all.filter(x=>x.Description.trim()==='Варшавка');
 log('sku',{title:sku.Description,store:wh.length,unit:filled(sku.ЕдиницаИзмерения_Key)});
 const balance=await read('AccumulationRegister_ЗапасыИПотребности/Balance',['Номенклатура_Key','Склад','ВНаличииBalance','РезервироватьНаСкладеBalance','ЗаблокированоВНаличииBalance','Назначение_Key'],condition([sku.Ref_Key]),2000);
 log('qty',wh.map(x=>balance.filter(b=>String(b.Склад).includes(x.Ref_Key)&&!filled(b.Назначение_Key)).reduce((s,b)=>s+Number(b.ВНаличииBalance)-Number(b.РезервироватьНаСкладеBalance)-Number(b.ЗаблокированоВНаличииBalance),0)));
 const orders=await q(O,['Соглашение_Key','ХозяйственнаяОперация','НалогообложениеНДС','Организация_Key','ФормаОплаты','ЦенаВключаетНДС','Валюта_Key','Склад_Key','Товары','Подразделение_Key','Менеджер_Key','Статус','ТребуетсяДоставка','СпособДоставки','СпособДоставки25','ЭтапыГрафикаОплаты'],active+' and Posted eq true and '+condition([exact(wh).Ref_Key],'Склад_Key'),60,'Date desc');
 let l=orders.flatMap(x=>x.Товары).find(x=>x.Номенклатура_Key===sku.Ref_Key);
 const old=(await db.query("SELECT ref FROM archive_orders WHERE data->'lines' @> $1::jsonb AND posted ORDER BY ordered DESC LIMIT 5",[JSON.stringify([{ref:sku.Ref_Key}])])).rows;
 if(old.length)l=(await q(O,['Товары'],condition(old.map(x=>x.ref),'Ref_Key'),5)).flatMap(x=>x.Товары).find(x=>x.Номенклатура_Key===sku.Ref_Key&&!x.Отменено)||l;
 log('line',{match:!!l,pack:l?.Упаковка_Key===sku.ЕдиницаИзмерения_Key,vat:l?.СтавкаНДС_Key===sku.СтавкаНДС_Key,rate:l?.СуммаНДС/l?.СуммаСНДС,fields:obj(O).tables.find(t=>t.name==='Товары').fields.filter(x=>/Отмен|Заказ|Обеспеч/.test(x))});
 const pickup=orders.filter(x=>!x.ТребуетсяДоставка);
 log('pickup',{n:pickup.length,types:[...new Set(pickup.map(x=>x.СпособДоставки))],types25:[...new Set(pickup.map(x=>x.СпособДоставки25))]});
 const a=(await require('./simulator').lookup(['230810'],'KM-PILOT135',read)).template;
 const example=pickup.find(x=>x.СпособДоставки==='Самовывоз');
 const refs=Object.fromEntries((await db.query("SELECT key,value FROM settings WHERE key LIKE 'ut_pilot_135_%'")).rows.map(x=>[x.key,x.value]));
 const partner=refs.ut_pilot_135_partner,party=refs.ut_pilot_135_party;
 if(!partner||!party||!a||!l||l.Количество!==l.КоличествоУпаковок)throw Error('verify');
 const p=exact(await q(P,['Description','КонтактнаяИнформация'],active+' and '+condition([partner],'Ref_Key'),2));
 const c=exact(await q(C,['Description','Партнер_Key'],active+' and '+condition([party],'Ref_Key'),2));
 if(p.Description!==name||c.Description!==name||c.Партнер_Key!==partner||!p.КонтактнаяИнформация.some(x=>x.НомерТелефона?.replace(/\D/g,'').endsWith(phone.slice(-10))))throw Error('verify');
 const ext='KM-R135-01';
 const filter="НомерПоДаннымКлиента eq '"+ext+"'";
 const find=()=>q(O,['Ref_Key','Number','Posted','Статус','СуммаДокумента','Товары','НомерПоДаннымКлиента','Контрагент_Key','Партнер_Key','Склад_Key','Комментарий'],filter,2);
 const whid=exact(wh).Ref_Key;
 let key;
 async function snapshot(step){
 const f=condition([sku.Ref_Key]);
 const rows=await read('AccumulationRegister_ТоварыКОтгрузке/Balance',['Склад_Key','ДокументОтгрузки','ВРезервеBalance','КОтгрузкеBalance'],f,2000);
 const b=await read('AccumulationRegister_ЗапасыИПотребности/Balance',['Склад','ВНаличииBalance','РезервироватьНаСкладеBalance','ЗаблокированоВНаличииBalance','Назначение_Key'],f,2000);
 if(rows.length>=2000||b.length>=2000)throw Error('limit');
 const w=rows.filter(x=>x.Склад_Key===whid);
 const s=b.filter(x=>String(x.Склад).includes(whid)&&!filled(x.Назначение_Key));
 const sum=(arr,k)=>arr.reduce((v,r)=>v+Number(r[k+'Balance']),0);
 const own=w.filter(x=>key&&String(x.ДокументОтгрузки).includes(key));
 const free=sum(s,'ВНаличии')-sum(s,'РезервироватьНаСкладе')-sum(s,'ЗаблокированоВНаличии');
 log('rs14',{step,free,stock:sum(s,'ВНаличии'),hold:sum(s,'РезервироватьНаСкладе'),reserve:sum(w,'ВРезерве'),ship:sum(w,'КОтгрузке'),own:sum(own,'ВРезерве'),ownShip:sum(own,'КОтгрузке')});
 return free;
 }
 const now=new Date(Date.now()+10800000).toISOString().slice(0,19);
 if(!a.ЦенаВключаетНДС||!filled(a.Организация_Key)||!filled(a.Валюта_Key)||!filled(l.Упаковка_Key)||Math.abs(l.СуммаНДС/l.СуммаСНДС-22/122)>.001||l.СтавкаНДС_Key!==sku.СтавкаНДС_Key)throw Error('verify');
 const token=randomUUID(),rowid=randomUUID();
 const note='ТЕСТ НЕ ОТГРУЖАТЬ. Самовывоз Варшавка, оплата при получении. '+token;
 const held=await read('AccumulationRegister_ТоварыКОтгрузке/Balance',['ДокументОтгрузки','Номенклатура_Key','ВРезервеBalance'],"ВРезервеBalance gt 0",100);
 const ids=[...new Set(held.map(r=>String(r.ДокументОтгрузки).match(/[a-f0-9-]{36}/i)?.[0]).filter(Boolean))].slice(0,12);
 const recent=ids.length?await q(O,['Ref_Key','Товары','Статус'],condition(ids,'Ref_Key'),12):[];
 const opts=[...new Set(recent.flatMap(r=>r.Товары.filter(x=>held.some(h=>String(h.ДокументОтгрузки).includes(r.Ref_Key)&&h.Номенклатура_Key===x.Номенклатура_Key)).map(x=>x.ВариантОбеспечения)))];
 log('opts16',{n:held.length,orders:recent.length,opts,status:[...new Set(recent.map(x=>x.Статус))]});
 const variant=opts.find(x=>/Резерв/i.test(x)&&!/Поступ|Мере|Обособ/i.test(x))||'СоСклада';
 const lines=(qty,cancel=false)=>[{LineNumber:1,ВариантОбеспечения:variant,ДатаОтгрузки:now,Номенклатура_Key:sku.Ref_Key,Склад_Key:whid,Упаковка_Key:l.Упаковка_Key,КоличествоУпаковок:qty,Количество:qty,Цена:512,Сумма:512*qty,СуммаСНДС:512*qty,СтавкаНДС_Key:l.СтавкаНДС_Key,СуммаНДС:Math.round(512*qty*22/122*100)/100,Отменено:cancel}];
 const get=async()=>{
   const r=exact(await find());
   if(r.Партнер_Key!==partner||r.Товары.length!==1||r.Товары[0].Номенклатура_Key!==sku.Ref_Key||r.Комментарий!==note||r.Контрагент_Key!==party||r.НомерПоДаннымКлиента!==ext||r.Склад_Key!==whid||!r.Ref_Key||key&&r.Ref_Key!==key)throw Error('verify');
   key=r.Ref_Key;
   log('order14',{supply:r.Товары[0].ВариантОбеспечения,id:r.Number,status:r.Статус,posted:r.Posted,total:r.СуммаДокумента,qty:r.Товары[0]?.Количество,cancel:r.Товары[0]?.Отменено});
   return r;
 };

 const pay=n=>[{LineNumber:1,ВариантОплаты:'КредитСдвиг',ВариантОтсчета:'ОтДатыОтгрузки',ДатаОтгрузки:now,ДатаПлатежа:now,СуммаПлатежа:512*n,ПроцентПлатежа:100}];
 if((await find()).length||!((await snapshot('before'))>=2))throw Error('verify');
 try{
   await post(O,{Date:now,Posted:false,Статус:"КОбеспечению",ДатаОтгрузки:now,ЭтапыГрафикаОплаты:pay(1),НомерПоДаннымКлиента:ext,Партнер_Key:partner,Контрагент_Key:party,Соглашение_Key:a.Ref_Key,Организация_Key:a.Организация_Key,Валюта_Key:a.Валюта_Key,Склад_Key:whid,СуммаДокумента:512,ЦенаВключаетНДС:true,НалогообложениеНДС:'ПродажаОблагаетсяНДС',ХозяйственнаяОперация:'РеализацияКлиенту',ФормаОплаты:'Безналичная',СпособДоставки:'Самовывоз',ТребуетсяДоставка:false,Комментарий:note,Товары:lines(1)});

   for(const n of [1,2]){
     let r=await get();
     if(n===2){
       await post(O,{СуммаДокумента:1024,ЭтапыГрафикаОплаты:pay(2),Товары:lines(2)},key);
       r=await get();
     }
     if(r.Товары[0].Количество!==n||r.Товары[0].ВариантОбеспечения!==variant||r.СуммаДокумента!==512*n)throw Error('verify');
     await post(O,null,key,'Post');
     r=await get();
     if(!r.Posted)throw Error('verify');
     await snapshot(n);
   }
 }finally{
   const found=await find();
   log('exists14',found.length);
   if(found.length){
     const x=await get();
     const close={Статус:'Закрыт',СуммаДокумента:0,ЭтапыГрафикаОплаты:[],Товары:lines(x.Товары[0].Количество,true)};
     try{
       await post(O,close,key);
       if((await get()).Posted)await post(O,null,key,'Post');
     }catch{log('fallback14',true)}
     let z=await get();
     if(z.Posted&&(!z.Товары[0].Отменено||z.Статус!=='Закрыт')){
       await post(O,null,key,'UndoPosting');
       z=await get();
     }
     if(!z.Posted&&!z.Товары[0].Отменено)await post(O,close,key);
     z=await get();
     await snapshot('cancel');
     if(!z.Товары[0].Отменено||z.Статус!=='Закрыт')throw Error('verify');
   }
 }
}
async function post(set,body,key,action){
 if(set!==O||key&&!/^[a-f0-9-]{36}$/i.test(key))throw Error('type');
 const {url,authorization}=configuration(process.env);
 if(url.origin!=='https://1c.kotmatros.ru'||url.pathname!=='/distr/odata/standard.odata/$metadata')throw Error('target');
 const res=await fetch(new URL(set+(key?"(guid'"+key+"')":"")+(action?'/'+action+(action==='Post'?'?PostingModeOperational=true':''):'?$format=json') ,url),{method:action?'POST':key?'PATCH':'POST',redirect:'error',headers:{Authorization:authorization,Accept:'application/json','Content-Type':'application/json;charset=utf-8'},body:action?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
 const raw=await res.text();
 if(!res.ok){
   const safe=raw.replace(/[0-9+]{5,}|[a-f0-9-]{20,}|https?:[^ ]+|[a-zA-Z]+@[a-zA-Z.]+/gi,'…');
   log('err12',safe.replace(/[a-f0-9-]{8,}/gi,'…').slice(0,320));
   log('detail9',{objects:raw.match(/(?:РегистрСведений|Справочник|ОбщийМодуль)\.[а-яА-ЯёЁa-zA-Z0-9_]+/g)?.slice(0,10),alias:/КАК\s+ДополнительныеСведенияПартнеры/i.test(raw),query:raw.match(/(?:ИЗ|СОЕДИНЕНИЕ)\s+РегистрСведений\.[а-яА-ЯёЁa-zA-Z0-9_]+/gi)?.slice(0,3)});
   log('cause8',safe.split(/[^а-яА-ЯёЁa-zA-Z]+/).filter(w=>/выполн|прочита|выбра|получи|регистр|дополн|удален|измен|записа|сведен|справоч|выгруз|ошиб|провер|запис|создан|обработ|объект|доступ|прав|заполн|указа|пуст|отказ|значен|менедж|дат|групп|поле|телефон|партнер|расшир|контакт|наимен|вид|формат|данн|свойств|валид|недостат|невер|пользоват|обязат|регистрац|контраген|операци|код|определ|чтени|сериализ|строк|област|уникал|требует|запрещ|роли|категор|исключен|событ|недопуст|метод|конфликт|ссылк|обмен|параметр|модул|приведен|отсутств|перед|тип|сохран|информац|разрешен|дубли|действ|имени|изменен|добавл|xml|json/i.test(w)).slice(0,50));
   log('denied',{set,http:res.status,reasons:['прав','доступ','заполн','значени','формат','контакт','дубл','телефон','реквизит','запис','поле','менеджер','обработчик','ИНН'].filter(k=>raw.toLowerCase().includes(k.toLowerCase()))});
   throw Error('HTTP'+res.status);
 }
 log('created',{set,status:res.status});
 if(action||!raw)return null;
 const r=JSON.parse(raw);
 return r.Ref_Key||r.d?.Ref_Key;
}
async function run(db){
 if(process.env.UT_PILOT_INPUT!=='retry16')return;
 const {rows:[{phone,name}={}]}=await db.query("SELECT phone,name FROM users WHERE id=135 AND source='ut-pilot' AND NOT is_admin");
 if(!/^\+7\d{10}$/.test(phone)||!/^\p{L}+ \p{L}+$/u.test(name))return;
 if(!(await db.query("INSERT INTO settings(key,value) VALUES ('ut_pilot_scan_16','started') ON CONFLICT DO NOTHING")).rowCount)return;
 try{await prepare(db,name,phone);log('scan','done')}catch(e){log('scan',/^(HTTP\d+|schema|count\d+|duplicate|size|target|type|limit|verify)$/.test(e.message)?e.message:'failed')}
}
module.exports={run};
