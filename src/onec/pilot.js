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
 const fields=obj(O).fields.filter(f=>!f.endsWith('_Type')&&!obj(O).tables.some(t=>t.name===f)&&!f.includes('ЗначенияПолей'));
 const test=exact(await find());
 const docs=[{},{}];for(let i=0;i<fields.length;i+=14){const chunk=await read(O,['Ref_Key',...(i?[]:['Товары']),...fields.slice(i,i+14),condition([recent[0].Ref_Key,test.Ref_Key],'Ref_Key'),2);for(const d of chunk)Object.assign(docs[+(d.Ref_Key===test.Ref_Key)],d);}
 const ref=docs.find(x=>x.Ref_Key===recent[0].Ref_Key),t=docs.find(x=>x.Ref_Key===test.Ref_Key);
 const missing=(x,y)=>Object.keys(x).filter(k=>filled(x[k])&&x[k]!==false&&x[k]!==0&&!String(x[k]).startsWith('0001-')&&(!filled(y[k])||y[k]===false||y[k]===0||String(y[k]).startsWith('0001-')));
 log('diff17',missing(ref,t));
 log('line17',missing(ref.Товары.find(x=>x.ВариантОбеспечения==='СоСклада'),t.Товары[0]));
 log('values17',{org:ref.Организация_Key===a.Организация_Key,agreement:ref.Соглашение_Key===a.Ref_Key,tax:ref.НалогообложениеНДС,pay:ref.ФормаОплаты,operation:ref.ХозяйственнаяОперация});
}
async function run(db){
 if(process.env.UT_PILOT_INPUT!=='retry18')return;
 const {rows:[{phone,name}={}]}=await db.query("SELECT phone,name FROM users WHERE id=135 AND source='ut-pilot' AND NOT is_admin");
 if(!/^\+7\d{10}$/.test(phone)||!/^\p{L}+ \p{L}+$/u.test(name))return;
 if(!(await db.query("INSERT INTO settings(key,value) VALUES ('ut_pilot_scan_18','started') ON CONFLICT DO NOTHING")).rowCount)return;
 try{await prepare(db,name,phone);log('scan','done')}catch(e){log('scan',/^(HTTP\d+|schema|count\d+|duplicate|size|target|type|limit|verify)$/.test(e.message)?e.message:'failed')}
}
module.exports={run};
