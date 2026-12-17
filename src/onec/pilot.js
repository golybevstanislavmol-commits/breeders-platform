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
 const wh=stores.filter(x=>/варшавк/i.test(x.Description));
 log('sku',{title:sku.Description,store:wh.length,unit:filled(sku.ЕдиницаИзмерения_Key)});
 const balance=await read('AccumulationRegister_ЗапасыИПотребности/Balance',['Номенклатура_Key','Склад','ВНаличииBalance','РезервироватьНаСкладеBalance','ЗаблокированоВНаличииBalance','Назначение_Key'],condition([sku.Ref_Key]),2000);
 log('qty',wh.map(x=>balance.filter(b=>String(b.Склад).includes(x.Ref_Key)&&!filled(b.Назначение_Key)).reduce((s,b)=>s+Number(b.ВНаличииBalance)-Number(b.РезервироватьНаСкладеBalance)-Number(b.ЗаблокированоВНаличииBalance),0)));
 const orders=await q(O,['Склад_Key','Товары','Подразделение_Key','Менеджер_Key','Статус','ТребуетсяДоставка','СпособДоставки','СпособДоставки25','ЭтапыГрафикаОплаты'],active+' and Posted eq true and '+condition([exact(wh).Ref_Key],'Склад_Key'),60,'Date desc');
 const l=orders.flatMap(x=>x.Товары).find(x=>x.Номенклатура_Key===sku.Ref_Key);
 log('line',{match:!!l,pack:l?.Упаковка_Key===sku.ЕдиницаИзмерения_Key,vat:l?.СтавкаНДС_Key===sku.СтавкаНДС_Key,rate:l?.СуммаНДС/l?.СуммаСНДС,fields:obj(O).tables.find(t=>t.name==='Товары').fields.filter(x=>/Отмен|Заказ|Обеспеч/.test(x))});
 const pickup=orders.filter(x=>!x.ТребуетсяДоставка);
 log('pickup',{n:pickup.length,types:[...new Set(pickup.map(x=>x.СпособДоставки))],types25:[...new Set(pickup.map(x=>x.СпособДоставки25))]});
 log('fields',{p:obj(P).fields,c:obj(C).fields});
 const samples=await q(P,['КонтактнаяИнформация'],active+" and Клиент eq true and ЮрФизЛицо eq 'ЧастноеЛицо'",100);
 const contacts=samples.flatMap(x=>x.КонтактнаяИнформация||[]).filter(x=>filled(x.НомерТелефона));
 const v=contacts[0];
 log('contact',{type:v?.Тип,n:contacts.length,keys:Object.keys(v||{}),json:(()=>{try{return Object.keys(JSON.parse(v.Значение)).filter(k=>/^[a-zA-Zа-яА-Я]+$/.test(k))}catch{return []}})(),kind:filled(v?.Вид_Key),same:v?.Вид_Key===v?.ВидДляСписка_Key});
 const dup=await read(P+'_КонтактнаяИнформация',['Ref_Key','НомерТелефона'],"НомерТелефона eq '"+phone+"' or НомерТелефона eq '"+phone.slice(1)+"' or НомерТелефонаБезКодов eq '"+phone.slice(-10)+"'",2);
 log('phone',{matches:dup.length});
}
async function run(db){
 if(!process.env.UT_PILOT_INPUT)return;
 const {phone,name}=JSON.parse(process.env.UT_PILOT_INPUT);
 if(!/^\+7\d{10}$/.test(phone)||!/^\p{L}+ \p{L}+$/u.test(name))return;
 if(!(await db.query("INSERT INTO settings(key,value) VALUES ('ut_pilot_scan_1','started') ON CONFLICT DO NOTHING")).rowCount)return;
 try{await prepare(db,name,phone);log('scan','done')}catch(e){log('scan',/^(HTTP\d+|schema|count\d+|duplicate|size)$/.test(e.message)?e.message:'failed')}
}
module.exports={run};
