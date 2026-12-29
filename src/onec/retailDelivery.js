// В УТ у розничной доставки определены и точка партнёра, и зона рейса.
// Совпадения только по адресу, фамилии или номеру телефона недостаточно.
const {condition,read}=require('./audit');
const {check}=require('./exchange');
const {guid}=require('./identity');
const {normPhone}=require('../input');
const {numbers}=require('./retail');
const {paymentNote,onReceipt}=require('../paymentMethods');
const clean=s=>String(s||'').trim().toLowerCase().replace(/ё/g,'е').replace(/\s+/g,' ');
const address=d=>d.addr?.city&&d.addr.street?
 require('../checkout').composeAddress({city:d.addr.city,street:d.addr.street,flat:d.addr.flat}):d.address;
const pointAddress=d=>require('./deliveryPoints').addressHash(address(d));
const sameAddress=(d,s)=>!!clean(s)&&[clean(d.address),clean(address(d))].includes(clean(s));
async function references(db,d,warehouse){
 const phone=normPhone(d.phone);
 if(!phone||!guid(warehouse)||!d.address)return [];
 const rows=(await db.query(`SELECT ref,data->>'address' AS address FROM archive_orders
  WHERE posted AND NOT (data ? 'redacted') AND phones @> ARRAY[$1]::text[] AND data->>'store'=$2
  ORDER BY ordered DESC LIMIT 101`,[phone,warehouse])).rows;
 if(rows.length>100)return [];
 return rows.filter(r=>sameAddress(d,r.address)).map(r=>r.ref).slice(0,8);
}
async function pointChoices(db,o,m,query=read){
 return require('./deliveryPoints').choices(db,o.details,m,address(o.details),query,o.created_by);
}
async function resolve(db,d,m,query,writer,{createdBy}){
 const pointsApi=require('./deliveryPoints');
 if(pointsApi.eligible(d,createdBy)){
  const {p,zone,store}=await pointsApi.resolve(db,d,m,address(d),query,writer,createdBy);
  return deliveryFields(d,m,p,store,zone);
 }
 check(m.pointChoice==null,'Проверьте адрес выбранной точки доставки в 1С.');
 const keys=await references(db,d,m.warehouse);
 if(!keys.length)return null;
 const fields=['Ref_Key','Склад_Key','ЗонаДоставки_Key','ТочкаДоставки_Key','Комментарий','АдресДоставки',
  'СпособДоставки25','СпособУказанияДоставки','ВидПланированияДоставки','СкладыСведенияДоставки'];
 const rows=await query('Document_ЗаказКлиента',fields,'Posted eq true and DeletionMark eq false and ТребуетсяДоставка eq true and '+
  condition([m.partner],'Партнер_Key')+' and '+condition([m.party],'Контрагент_Key')+' and ('+condition(keys,'Ref_Key')+')',keys.length);
 const valid=rows.filter(r=>keys.includes(r.Ref_Key)&&r.Склад_Key===m.warehouse&&sameAddress(d,r.АдресДоставки)&&
  numbers(r.Комментарий).has(normPhone(d.phone).slice(-10))&&guid(r.ТочкаДоставки_Key)&&guid(r.ЗонаДоставки_Key)&&
  r.СпособДоставки25==='НашимиСилами'&&r.СпособУказанияДоставки==='НаВесьДокумент'&&r.ВидПланированияДоставки==='ТекущимДокументом');
 if(!valid.length||new Set(valid.map(r=>r.ТочкаДоставки_Key+'/'+r.ЗонаДоставки_Key)).size!==1)return null;
 const r=valid[0],stores=r.СкладыСведенияДоставки,store=stores?.[0];
 if(stores?.length!==1||store.Склад_Key!==m.warehouse||!guid(store.ТочкаСклада_Key)||!guid(store.ЗонаСклада_Key))return null;
 const points=await query('Catalog_ТочкиДоставки',['Ref_Key','Owner','Owner_Type','НеИспользуется','ЗонаДоставки_Key','Адрес','АдресЗначение','АдресЗначенияПолей'],
  'DeletionMark eq false and '+condition([r.ТочкаДоставки_Key],'Ref_Key'),2);
 const p=points[0];
 if(points.length!==1||p.Ref_Key!==r.ТочкаДоставки_Key||p.НеИспользуется||p.Owner!==m.partner||p.Owner_Type!=='StandardODATA.Catalog_Партнеры'||
   !sameAddress(d,p.Адрес)||!p.АдресЗначение||!p.АдресЗначенияПолей||guid(p.ЗонаДоставки_Key)&&p.ЗонаДоставки_Key!==r.ЗонаДоставки_Key)return null;
 return deliveryFields(d,m,p,store,r.ЗонаДоставки_Key);
}
// Формируем заново для каждого заказа, даже если точку уже использовали.
// Контакты и подробности проезда остаются в документе, отдельно от справочника.
function courierInfo(d){
 const collect=onReceipt(d.payment)&&!d.payment_review;
 const day=require('../checkout').deliveryDay(d).replace(/^[^,]+(?=,)/,wd=>wd.toUpperCase());
 return [
  'Курьером · '+d.address,
  'Когда: '+[day,d.slot].filter(Boolean).join(', '),
  [d.name,d.phone].filter(Boolean).join(', '),
  'Оплата: '+paymentNote(d.payment,d.paymentLabel),
  !collect && 'Перед выдачей проверьте оплату у менеджера. Деньги при доставке не принимайте.',
  d.addr_note && 'Для курьера: '+d.addr_note
 ].filter(Boolean).join('\n');
}
function deliveryFields(d,m,p,store,zone){
 return {СпособДоставки:'ДоКлиента',ТребуетсяДоставка:true,СпособДоставки25:'НашимиСилами',СпособУказанияДоставки:'НаВесьДокумент',
  ВидПланированияДоставки:'ТекущимДокументом',ТочкаДоставки_Key:p.Ref_Key,ЗонаДоставки_Key:zone,
  АдресДоставки:p.Адрес,АдресДоставкиЗначение:p.АдресЗначение,АдресДоставкиЗначенияПолей:p.АдресЗначенияПолей,
  ДополнительнаяИнформацияПоДоставке:courierInfo(d),
  СкладыСведенияДоставки:[{LineNumber:1,Склад_Key:m.warehouse,ТочкаСклада_Key:store.ТочкаСклада_Key,ЗонаСклада_Key:store.ЗонаСклада_Key}]};
}
module.exports={references,resolve,pointChoices,pointAddress};
