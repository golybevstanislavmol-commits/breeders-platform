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
 for(const set of [P,C]){
   const rows=await q(set,['Ref_Key','Description'],"Description eq '"+name+"' or Description eq '"+name.split(' ').reverse().join(' ')+"'",2);
   log('duplicates',{set,n:rows.length});
   if(rows.length)throw Error('duplicate');
 }
 const sku=exact(await q('Catalog_Номенклатура',['Ref_Key','Description','ЕдиницаИзмерения_Key','СтавкаНДС_Key'],active+" and IsFolder eq false and Артикул eq '230810'",3));
 const stores=await q('Catalog_Склады',['Description','Ref_Key'],active,100);
 const all=stores.filter(x=>/варшавк/i.test(x.Description));
 log('storeNames',all.map(x=>x.Description));
 const wh=all.filter(x=>x.Description.trim()==='Варшавка');
 log('sku',{title:sku.Description,store:wh.length,unit:filled(sku.ЕдиницаИзмерения_Key)});
 const balance=await read('AccumulationRegister_ЗапасыИПотребности/Balance',['Номенклатура_Key','Склад','ВНаличииBalance','РезервироватьНаСкладеBalance','ЗаблокированоВНаличииBalance','Назначение_Key'],condition([sku.Ref_Key]),2000);
 log('qty',wh.map(x=>balance.filter(b=>String(b.Склад).includes(x.Ref_Key)&&!filled(b.Назначение_Key)).reduce((s,b)=>s+Number(b.ВНаличииBalance)-Number(b.РезервироватьНаСкладеBalance)-Number(b.ЗаблокированоВНаличииBalance),0)));
 const orders=await q(O,['Склад_Key','Товары','Подразделение_Key','Менеджер_Key','Статус','ТребуетсяДоставка','СпособДоставки','СпособДоставки25','ЭтапыГрафикаОплаты'],active+' and Posted eq true and '+condition([exact(wh).Ref_Key],'Склад_Key'),60,'Date desc');
 let l=orders.flatMap(x=>x.Товары).find(x=>x.Номенклатура_Key===sku.Ref_Key);
 const old=(await db.query("SELECT ref FROM archive_orders WHERE data->'lines' @> $1::jsonb AND posted ORDER BY ordered DESC LIMIT 5",[JSON.stringify([{ref:sku.Ref_Key}])])).rows;
 if(old.length)l=(await q(O,['Товары'],condition(old.map(x=>x.ref),'Ref_Key'),5)).flatMap(x=>x.Товары).find(x=>x.Номенклатура_Key===sku.Ref_Key&&!x.Отменено)||l;
 log('line',{match:!!l,pack:l?.Упаковка_Key===sku.ЕдиницаИзмерения_Key,vat:l?.СтавкаНДС_Key===sku.СтавкаНДС_Key,rate:l?.СуммаНДС/l?.СуммаСНДС,fields:obj(O).tables.find(t=>t.name==='Товары').fields.filter(x=>/Отмен|Заказ|Обеспеч/.test(x))});
 const pickup=orders.filter(x=>!x.ТребуетсяДоставка);
 log('pickup',{n:pickup.length,types:[...new Set(pickup.map(x=>x.СпособДоставки))],types25:[...new Set(pickup.map(x=>x.СпособДоставки25))]});
 log('fields',{p:obj(P).fields,c:obj(C).fields});
 const samples=await q(P,['КонтактнаяИнформация'],active+" and Клиент eq true and ЮрФизЛицо eq 'ЧастноеЛицо'",100);
 const contacts=samples.flatMap(x=>x.КонтактнаяИнформация||[]).filter(x=>filled(x.НомерТелефона));
 const v=contacts[0];
 log('contact',{type:v?.Тип,n:contacts.length,keys:Object.keys(v||{}),json:(()=>{try{return Object.keys(JSON.parse(v.Значение)).filter(k=>/^[a-zA-Zа-яА-Я]+$/.test(k))}catch{return []}})(),kind:filled(v?.Вид_Key),same:v?.Вид_Key===v?.ВидДляСписка_Key});
 const contact={Тип:'Телефон',Вид_Key:v?.Вид_Key,ВидДляСписка_Key:v?.ВидДляСписка_Key,LineNumber:1,Представление:phone,НомерТелефона:phone,НомерТелефонаБезКодов:phone.slice(-10)};
 if(!v||v.Тип!=='Телефон'||!filled(v.Вид_Key))throw Error('type');
 const kinds=await q('Catalog_ВидыКонтактнойИнформации',['Description','Ref_Key'],condition([v.Вид_Key],'Ref_Key'),1);
 log('phoneKind',{phone:/телефон/i.test(kinds[0]?.Description),partner:/партнер/i.test(kinds[0]?.Description)});
 if(user.rowCount!==1||product.rowCount!==1||product.rows[0].price!==512)throw Error('duplicate');
 let phoneRows;
 try{
   phoneRows=await read(P+'_КонтактнаяИнформация',['Ref_Key','НомерТелефона'],"НомерТелефона eq '"+phone+"' or НомерТелефона eq '"+phone.slice(1)+"' or НомерТелефонаБезКодов eq '"+phone.slice(-10)+"'",2);
 }catch{
   phoneRows=[];
   for(let i=0;i<100;i++){
     const batch=await read(P,['Ref_Key','КонтактнаяИнформация'],active+' and Клиент eq true',200,'Ref_Key',i*200);
     if(!batch.length)break;
     if(batch.some(x=>x.КонтактнаяИнформация?.some(c=>String(c.НомерТелефона||c.Представление).replace(/\D/g,'').endsWith(phone.slice(-10)))))throw Error('duplicate');
     if(i===99)throw Error('limit');
   }
 }
 log('phone',{matches:phoneRows.length});
 if(phoneRows.length)throw Error('duplicate');
 const {rows:[account]}=await db.query("SELECT id FROM users WHERE phone=$1 AND name=$2 AND source='ut-pilot' AND NOT is_admin",[phone,name]);
 const fmt=JSON.parse(v.Значение);
 if(!['string','number'].includes(typeof fmt.version)||!/^[a-zA-Zа-яА-Я]{2,30}$/.test(fmt.type))throw Error('type');
 contact.Значение=JSON.stringify({version:fmt.version,type:fmt.type,value:phone,number:phone.slice(1)});
 if(!account)throw Error('duplicate');
 log('account',{id:account.id});
 const io={read,create:async(set,data)=>{
   if(set===P){
     data.НаименованиеПолное=name;
     data.ДатаРегистрации=new Date(Date.now()+10800000).toISOString().slice(0,19);
     data.КонтактнаяИнформация=[contact];
   }else if(obj(C).fields.includes('НаименованиеПолное'))data.НаименованиеПолное=name;
   try{return await post(set,data)}catch(e){
     const rows=await q(set,['Ref_Key','DeletionMark'],"Description eq '"+name+"'",2);
     log('readback',{set,found:rows.length});
     throw e;
   }
 },remember:async(set,id)=>{
   const key='ut_pilot_'+account.id+(set===P?'_partner':'_party');
   await db.query('INSERT INTO settings(key,value) VALUES($1,$2)',[key,id]);
   log('verified',{set});
 }};
 const pair=await require('./clientPilot').createClient(name,io);
 const [p]=await q(P,['Code','КонтактнаяИнформация'],condition([pair.partner],'Ref_Key'),1);
 const [c]=await q(C,['Code','Партнер_Key'],condition([pair.party],'Ref_Key'),1);
 log('result',{partnerCode:p.Code,partyCode:c.Code,linked:c.Партнер_Key===pair.partner,phone:p.КонтактнаяИнформация.some(x=>x.НомерТелефона?.replace(/\D/g,'').endsWith(phone.slice(-10)))});

}
async function post(set,body){
 if(![P,C].includes(set))throw Error('type');
 const {url,authorization}=configuration(process.env);
 if(url.origin!=='https://1c.kotmatros.ru'||url.pathname!=='/distr/odata/standard.odata/$metadata')throw Error('target');
 const res=await fetch(new URL(set+'?$format=json',url),{method:'POST',redirect:'error',headers:{Authorization:authorization,Accept:'application/json','Content-Type':'application/json;charset=utf-8'},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
 const raw=await res.text();
 if(!res.ok){
   const safe=raw.replace(/[0-9+]{5,}|[a-f0-9-]{20,}|https?:[^ ]+|[a-zA-Z]+@[a-zA-Z.]+/gi,'…');
   log('detail8',{objects:raw.match(/(?:РегистрСведений|Справочник|ОбщийМодуль)\.[а-яА-ЯёЁa-zA-Z0-9_]+/g)?.slice(0,10),alias:/КАК\s+ДополнительныеСведенияПартнеры/i.test(raw),query:raw.match(/(?:ИЗ|СОЕДИНЕНИЕ)\s+РегистрСведений\.[а-яА-ЯёЁa-zA-Z0-9_]+/gi)?.slice(0,3)});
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
 if(process.env.UT_PILOT_INPUT!=='retry8')return;
 const {rows:[{phone,name}={}]}=await db.query("SELECT phone,name FROM users WHERE id=135 AND source='ut-pilot' AND NOT is_admin");
 if(!/^\+7\d{10}$/.test(phone)||!/^\p{L}+ \p{L}+$/u.test(name))return;
 if(!(await db.query("INSERT INTO settings(key,value) VALUES ('ut_pilot_scan_8','started') ON CONFLICT DO NOTHING")).rowCount)return;
 try{await prepare(db,name,phone);log('scan','done')}catch(e){log('scan',/^(HTTP\d+|schema|count\d+|duplicate|size|target|type|limit|verify)$/.test(e.message)?e.message:'failed')}
}
module.exports={run};
