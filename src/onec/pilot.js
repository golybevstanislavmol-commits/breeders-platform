const {read,condition}=require('./audit');
const {configuration}=require('./metadata');
const {check}=require('./probe');
const {filled}=require('./products');
const {randomBytes}=require('node:crypto');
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
 const filter=condition([partner],'Партнер_Key');
 const find=()=>q(O,['Ref_Key','Number','Posted','Статус','СуммаДокумента','Товары','НомерПоДаннымКлиента','Контрагент_Key','Склад_Key','Комментарий'],filter,2);
 if((await find()).length)throw Error('duplicate');
 const whid=exact(wh).Ref_Key;
 const now=new Date(Date.now()+10800000).toISOString().slice(0,19);
 if(!a.ЦенаВключаетНДС||!filled(a.Организация_Key)||!filled(a.Валюта_Key)||!filled(l.Упаковка_Key)||Math.abs(l.СуммаНДС/l.СуммаСНДС-22/122)>.001||l.СтавкаНДС_Key!==sku.СтавкаНДС_Key)throw Error('verify');
 const token=randomUUID(),rowid=randomUUID();
 const note='ТЕСТ НЕ ОТГРУЖАТЬ. Самовывоз Варшавка, оплата при получении. '+token;
 const lines=(qty,cancel=false)=>[{LineNumber:1,Номенклатура_Key:sku.Ref_Key,Склад_Key:whid,Упаковка_Key:l.Упаковка_Key,КоличествоУпаковок:qty,Количество:qty,Цена:512,Сумма:512*qty,СуммаСНДС:512*qty,СтавкаНДС_Key:l.СтавкаНДС_Key,СуммаНДС:Math.round(512*qty*22/122*100)/100,Отменено:cancel}];
 const conn=await db.connect();
 try{
 await conn.query('BEGIN');
 const result=exact((await conn.query("SELECT id FROM orders WHERE id=4 AND user_id=135 AND status='cancelled' AND total=1024")).rows);
 await conn.query('COMMIT');
 log('site11',result);
 const ext='KM-'+String(result.id).padStart(6,'0');
 if((await q(O,['Ref_Key'],"НомерПоДаннымКлиента eq '"+ext+"'",1)).length)throw Error('duplicate');
 let key;
 const get=async()=>{
   const r=exact(await find());
   if(r.Posted!==false||r.Комментарий!==note||r.Контрагент_Key!==party||r.НомерПоДаннымКлиента!==ext||r.Склад_Key!==whid||!r.Ref_Key||key&&r.Ref_Key!==key)throw Error('verify');
   key=r.Ref_Key;
   log('order11',{id:r.Number,status:r.Статус,posted:r.Posted,total:r.СуммаДокумента,qty:r.Товары[0]?.Количество,cancel:r.Товары[0]?.Отменено});
   return r;
 };
 try{
   await post(O,{Date:now,Posted:false,НомерПоДаннымКлиента:ext,Партнер_Key:partner,Контрагент_Key:party,Соглашение_Key:a.Ref_Key,Организация_Key:a.Организация_Key,Валюта_Key:a.Валюта_Key,Склад_Key:whid,СуммаДокумента:512,ЦенаВключаетНДС:true,НалогообложениеНДС:'ПродажаОблагаетсяНДС',ХозяйственнаяОперация:'РеализацияКлиенту',ФормаОплаты:'Безналичная',СпособДоставки:'Самовывоз',ТребуетсяДоставка:false,Комментарий:note,Товары:lines(1)});
   const r=await get();
   if(r.Товары.length!==1||r.Товары[0].Количество!==1||r.СуммаДокумента!==512)throw Error('verify');
   await post(O,{СуммаДокумента:1024,Товары:lines(2)},key);
   const second=await get();
   if(second.Товары[0].Количество!==2||second.СуммаДокумента!==1024)throw Error('verify');
 }finally{
   const found=await find();
   log('exists11',found.length);
   if(found.length){
     const x=await get();
     await post(O,{Статус:'Закрыт',СуммаДокумента:0,Товары:lines(x.Товары[0].Количество,true)},key);
     const z=await get();
     if(!z.Товары[0].Отменено||z.Статус!=='Закрыт')throw Error('verify');
     await db.query("UPDATE orders SET manager_note=$1 WHERE id=$2 AND user_id=135",['Проверка обмена. Заказ 1С '+z.Number+' закрыт, строки отменены.',result.id]);
   }
 }
 }catch(e){await conn.query('ROLLBACK');throw e}finally{conn.release()}
}
const {randomUUID}=require('node:crypto');
const {parseCheckout}=require('../checkout');
async function exercise(db,name,phone){
 const a=await db.query("SELECT id,name,phone FROM users WHERE phone=$1 AND name=$2 AND source='ut-pilot' AND NOT is_admin FOR UPDATE",[phone,name]);
 if(a.rowCount!==1)throw Error('account');
 const buyer=a.rows[0];
 if((await db.query('SELECT 1 FROM orders WHERE user_id=$1',[buyer.id])).rowCount)throw Error('duplicate');
 const r=await db.query("SELECT id,brand,name,pack,price FROM products WHERE sku='230810' AND active AND in_stock AND (stock IS NULL OR stock>=2) FOR SHARE");
 if(r.rowCount!==1||r.rows[0].price!==512)throw Error('sku');
 const product=r.rows[0];
 const cfg={pickup:true,courier:false,pickup_points:['Варшавка'],payments:['card']};
 const {errors,details}=parseCheckout({method:'pickup',point:'0',payment:'card'},cfg,buyer,[]);
 if(errors.length||details.method!=='pickup')throw Error('checkout');
 details.delivery_price=0;
 const line=qty=>JSON.stringify([{product_id:product.id,name:product.brand+' — '+product.name+(product.pack?' ('+product.pack+')':''),qty,price:product.price}]);
 const key=randomUUID();
 const result=await db.query(`INSERT INTO orders(user_id,items,address,comment,total,details,checkout_key)
 VALUES ($1,$2,$3,'ТЕСТ — НЕ ОТГРУЖАТЬ. Проверка обмена, самовывоз, оплата при получении.',512,$4,$5) RETURNING id`,
 [buyer.id,line(1),details.address,JSON.stringify(details),key]);
 const id=result.rows[0].id;
 const check=async(qty,status)=>{
   const {rows:[row]}=await db.query("SELECT items,total,status,points_used FROM orders WHERE id=$1 AND user_id=$2 AND checkout_key=$3",[id,buyer.id,key]);
   if(row?.items?.length!==1||row.items[0].qty!==qty||row.total!==512*qty||row.status!==status||row.points_used!==0)throw Error('check');
   return [qty,row.total,status];
 };
 const first=await check(1,'new');
 await db.query("UPDATE orders SET items=$2,total=1024,updated_at=clock_timestamp() WHERE id=$1 AND status='new'",[id,line(2)]);
 const second=await check(2,'new');
 await db.query(`UPDATE orders SET status='cancelled',updated_at=clock_timestamp(),
 manager_note='Тест обмена. Создано 1 шт. за 512 ₽, изменено на 2 шт. за 1024 ₽, отменено. Проверить передачу в 1С.' WHERE id=$1 AND status='new'`,[id]);
 const cancelled=await check(2,'cancelled');
 return {id,first,second,cancelled};
}
async function post(set,body,key){
 if(set!==O||key&&!/^[a-f0-9-]{36}$/i.test(key))throw Error('type');
 const {url,authorization}=configuration(process.env);
 if(url.origin!=='https://1c.kotmatros.ru'||url.pathname!=='/distr/odata/standard.odata/$metadata')throw Error('target');
 const res=await fetch(new URL(set+(key?"(guid'"+key+"')":"")+'?$format=json' ,url),{method:key?'PATCH':'POST',redirect:'error',headers:{Authorization:authorization,Accept:'application/json','Content-Type':'application/json;charset=utf-8'},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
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
 if(!raw)return null;
 const r=JSON.parse(raw);
 return r.Ref_Key||r.d?.Ref_Key;
}
async function run(db){
 if(process.env.UT_PILOT_INPUT!=='retry12')return;
 const {rows:[{phone,name}={}]}=await db.query("SELECT phone,name FROM users WHERE id=135 AND source='ut-pilot' AND NOT is_admin");
 if(!/^\+7\d{10}$/.test(phone)||!/^\p{L}+ \p{L}+$/u.test(name))return;
 if(!(await db.query("INSERT INTO settings(key,value) VALUES ('ut_pilot_scan_12','started') ON CONFLICT DO NOTHING")).rowCount)return;
 try{await prepare(db,name,phone);log('scan','done')}catch(e){log('scan',/^(HTTP\d+|schema|count\d+|duplicate|size|target|type|limit|verify)$/.test(e.message)?e.message:'failed')}
}
module.exports={run};
