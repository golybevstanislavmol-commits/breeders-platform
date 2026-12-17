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
 log('plan10',{agreement:!!a,org:filled(a?.Организация_Key),vat:a?.ЦенаВключаетНДС,same:example?.Соглашение_Key===a?.Ref_Key,operation:example?.ХозяйственнаяОперация,tax:example?.НалогообложениеНДС,form:example?.ФормаОплаты,pay:example?.ЭтапыГрафикаОплаты?.[0]?.ВариантОплаты,pack:filled(l?.Упаковка_Key),ratio:l?.Количество/l?.КоличествоУпаковок,supply:l?.ВариантОбеспечения,fields:obj(O).fields.filter(f=>/Отмен|Закры|Достав|Оплат|Сумма|Отгруз/.test(f)),line:Object.keys(l||{}).filter(f=>/Сумма|Колич|Ключ|Идентиф|Цена/.test(f))});
 log('refs10',(await db.query("SELECT key FROM settings WHERE key LIKE 'ut_pilot_135_%'")).rows);
 log('cancel10',meta.objects.map(x=>x.name).filter(n=>/Причин.*Отмен/.test(n)));
}
async function post(set,body){
 if(![P,C].includes(set))throw Error('type');
 const {url,authorization}=configuration(process.env);
 if(url.origin!=='https://1c.kotmatros.ru'||url.pathname!=='/distr/odata/standard.odata/$metadata')throw Error('target');
 const res=await fetch(new URL(set+'?$format=json',url),{method:'POST',redirect:'error',headers:{Authorization:authorization,Accept:'application/json','Content-Type':'application/json;charset=utf-8'},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
 const raw=await res.text();
 if(!res.ok){
   const safe=raw.replace(/[0-9+]{5,}|[a-f0-9-]{20,}|https?:[^ ]+|[a-zA-Z]+@[a-zA-Z.]+/gi,'…');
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
 if(process.env.UT_PILOT_INPUT!=='retry10')return;
 const {rows:[{phone,name}={}]}=await db.query("SELECT phone,name FROM users WHERE id=135 AND source='ut-pilot' AND NOT is_admin");
 if(!/^\+7\d{10}$/.test(phone)||!/^\p{L}+ \p{L}+$/u.test(name))return;
 if(!(await db.query("INSERT INTO settings(key,value) VALUES ('ut_pilot_scan_10','started') ON CONFLICT DO NOTHING")).rowCount)return;
 try{await prepare(db,name,phone);log('scan','done')}catch(e){log('scan',/^(HTTP\d+|schema|count\d+|duplicate|size|target|type|limit|verify)$/.test(e.message)?e.message:'failed')}
}
module.exports={run};
