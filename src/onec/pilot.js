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
 log('res13',{variants:[...new Set(orders.flatMap(x=>x.Товары.map(y=>y.ВариантОбеспечения)))],statuses:[...new Set(orders.map(x=>x.Статус))],fields:obj('AccumulationRegister_ЗапасыИПотребности')?.fields.filter(f=>/Заказ|Резерв|Регистратор|Recorder/.test(f)),pay:Object.keys(example?.ЭтапыГрафикаОплаты?.[0]||{}),terms:example?.ЭтапыГрафикаОплаты?.[0]?.ВариантОтсчета,agree:a.ЭтапыГрафикаОплаты?.map(x=>x.ВариантОплаты)});
 const rows=await read('AccumulationRegister_ТоварыКОтгрузке/Balance',['Склад_Key','ДокументОтгрузки','ВРезервеBalance','КОтгрузкеBalance'],condition([sku.Ref_Key]),2000);
 log('stock13',rows.filter(r=>r.Склад_Key===exact(wh).Ref_Key).map(r=>[typeof r.ДокументОтгрузки,r.ВРезервеBalance,r.КОтгрузкеBalance]).slice(0,8));
}
async function run(db){
 if(process.env.UT_PILOT_INPUT!=='retry13')return;
 const {rows:[{phone,name}={}]}=await db.query("SELECT phone,name FROM users WHERE id=135 AND source='ut-pilot' AND NOT is_admin");
 if(!/^\+7\d{10}$/.test(phone)||!/^\p{L}+ \p{L}+$/u.test(name))return;
 if(!(await db.query("INSERT INTO settings(key,value) VALUES ('ut_pilot_scan_13','started') ON CONFLICT DO NOTHING")).rowCount)return;
 try{await prepare(db,name,phone);log('scan','done')}catch(e){log('scan',/^(HTTP\d+|schema|count\d+|duplicate|size|target|type|limit|verify)$/.test(e.message)?e.message:'failed')}
}
module.exports={run};
