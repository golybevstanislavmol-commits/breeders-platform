const {configuration}=require('./metadata');
const {read,condition}=require('./audit');
const {check,guid}=require('./exchange');
const {onReceipt}=require('../paymentMethods');

const P='Catalog_Партнеры', C='Catalog_Контрагенты';
const phoneOf=v=>{
 const n=String(v||'').replace(/\D/g,'');
 return /^(?:7|8)?9\d{9}$/.test(n)?'+7'+n.slice(-10):null;
};
const canonical=v=>String(v||'').trim().toLowerCase().replace(/ё/g,'е').split(/\s+/).sort().join(' ');
const matches=(r,phone)=>r.КонтактнаяИнформация.some(c=>
 [c.НомерТелефона,c.НомерТелефонаБезКодов,c.Представление].some(v=>phoneOf(v)===phone));

async function candidate(db,o,env=process.env){
 const d=o.details||{};
 if(require('./intake').retail(env)||env.ONEC_NEW_CLIENTS!=='1'||d.method!=='pickup'||!onReceipt(d.payment)||!d.point)return null;
 if(o.status!=='confirmed')return null;
 const warehouse=require('./intake').warehouseFor(d.orderWarehouse||d.point,env);
 if(!guid(warehouse))return null;
 // Only a confirmed site order starts enrollment. Never backfill from the archive.
 const {rowCount}=await db.query(`SELECT 1 FROM users u JOIN orders o ON o.user_id=u.id
  WHERE o.id=$1 AND o.status='confirmed' AND u.id=$2 AND u.role='breeder' AND NOT u.is_admin AND NOT u.desk_guest
  AND NOT EXISTS (SELECT 1 FROM orders a JOIN ut_orders b ON a.id=b.order_id
   WHERE a.user_id=u.id AND b.job->>'ref' IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM ut_clients c WHERE c.uid=u.id AND c.phase='ready'))`,[o.id,o.user_id]);
 if(!rowCount)return null;
 await db.query('INSERT INTO ut_clients(uid) VALUES($1) ON CONFLICT(uid) DO NOTHING',[o.user_id]);
 return {warehouse};
}
async function identity(db,o){
 const buyer=o.details.for_other?o.details.buyer:o.details;
 const phone=phoneOf(buyer?.phone),name=String(buyer?.name||'').trim().replace(/\s+/g,' ');
 check(phone&&name.length<=60&&/^[\p{L}]+(?:[- '’][\p{L}]+)+$/u.test(name),'Нужны ФИО и мобильный телефон покупателя');
 const {rows:[row]}=await db.query(`SELECT c.*,u.name account_name,u.phone account_phone,
  ARRAY(SELECT phone FROM verified_phones WHERE uid=c.uid) phones
  FROM ut_clients c JOIN users u ON u.id=c.uid
  WHERE c.uid=$1 AND NOT u.is_admin AND u.role='breeder'`,[o.user_id]);
 check(row&&phoneOf(row.account_phone)===phone&&canonical(row.account_name)===canonical(name)&&
  row.phones.some(v=>phoneOf(v)===phone),'Проверьте ФИО и подтверждённый телефон владельца кабинета');
 check(!row.phone||row.phone===phone&&row.name===name,'Изменились данные клиента. Нужна ручная сверка');
 const phones=[...new Set(row.phones.map(phoneOf).filter(Boolean))];
 const conflict=await db.query(`SELECT 1 FROM ut_clients WHERE uid<>$1 AND phone=ANY($2::text[])
   UNION ALL SELECT 1 FROM orders a JOIN ut_orders b ON a.id=b.order_id
    WHERE a.user_id=$1 AND b.job->>'ref' IS NOT NULL AND
    (b.job->'map'->>'partner' IS DISTINCT FROM $3 OR b.job->'map'->>'party' IS DISTINCT FROM $4)
   LIMIT 1`,[o.user_id,phones,row.partner,row.party]);
 check(!conflict.rowCount,'Есть другая привязка сайта. Нужна ручная сверка');
 return {row,name,phone};
}

// Only POST new cards. Never adopt a legacy directory entry by name or phone.
async function insert(set,data){
 const {url,authorization}=configuration(process.env);
 const r=await fetch(new URL(set+'?$format=json',url),{method:'POST',redirect:'error',
  headers:{Authorization:authorization,Accept:'application/json','Content-Type':'application/json;charset=utf-8'},
  body:JSON.stringify(data),signal:AbortSignal.timeout(30000)});
 if(!r.ok){await r.body?.cancel();check(false,'Создание карточки · HTTP '+r.status+'. Проверьте 1С')}
 const json=await r.json();
 return json.Ref_Key||json.d?.Ref_Key;
}
async function contact(query,phone){
 const samples=await query(P,['КонтактнаяИнформация'],"DeletionMark eq false and Клиент eq true and ЮрФизЛицо eq 'ЧастноеЛицо'",100);
 for(const c of samples.flatMap(r=>r.КонтактнаяИнформация||[])){
  if(c.Тип!=='Телефон'||!guid(c.Вид_Key)||!c.НомерТелефона)continue;
  let fmt;
  try{fmt=JSON.parse(c.Значение)}catch{continue}
  if(!['number','string'].includes(typeof fmt?.version)||!/^[a-zа-я]{2,30}$/i.test(fmt.type||''))continue;
  return {LineNumber:1,Тип:'Телефон',Вид_Key:c.Вид_Key,ВидДляСписка_Key:c.ВидДляСписка_Key,
   Представление:phone,НомерТелефона:phone,НомерТелефонаБезКодов:phone.slice(-10),
   Значение:JSON.stringify({version:fmt.version,type:fmt.type,value:phone,number:phone.slice(1)})};
 }
 check(false,'В 1С не определён вид телефона партнёра');
}
async function provision(db,o,query=read,create=insert){
 const {row,name,phone}=await identity(db,o);
 const save=async(phase,partner=row.partner,party=row.party)=>{
  const updated=await db.query(`UPDATE ut_clients SET phase=$3,partner=$4,party=$5,name=$6,phone=$7,
   updated_at=now() WHERE uid=$1 AND phase=$2 RETURNING *`,[o.user_id,row.phase,phase,partner,party,name,phone]);
  check(updated.rowCount===1,'Другой процесс уже создаёт клиента');
  Object.assign(row,updated.rows[0]);
 };
 check(!row.phase.endsWith('_pending'),'Нет подтверждённого ответа 1С. Сверьте карточки до повторной отправки');
 if(row.phase==='new'){
  const info=await contact(query,phone);
  await identity(db,o);
  await save('partner_pending');
  const key=await create(P,{Description:name,НаименованиеПолное:name,Клиент:true,ЮрФизЛицо:'ЧастноеЛицо',
   ДатаРегистрации:new Date(Date.now()+10800000).toISOString().slice(0,19),КонтактнаяИнформация:[info]});
  check(guid(key),'Не получен идентификатор партнёра');
  await save('partner',key);
 }
 const [p]=await query(P,['Ref_Key','DeletionMark','Description','Клиент','ЮрФизЛицо','КонтактнаяИнформация'],condition([row.partner],'Ref_Key'),2);
 check(p?.Ref_Key===row.partner&&p.DeletionMark===false&&p.Клиент&&p.ЮрФизЛицо==='ЧастноеЛицо'&&p.Description===name&&matches(p,phone),'Партнёр не прошёл проверку');
 if(row.phase==='partner'){
  check(!(await query(C,['Ref_Key'],condition([row.partner],'Партнер_Key'),1)).length,'У партнёра уже есть контрагент');
  await identity(db,o);
  await save('party_pending');
  const key=await create(C,{Description:name,НаименованиеПолное:name,Партнер_Key:row.partner,ЮрФизЛицо:'ФизЛицо'});
  check(guid(key),'Не получен идентификатор контрагента');
  await save('verify',row.partner,key);
 }
 const [c]=await query(C,['Ref_Key','DeletionMark','Description','Партнер_Key','ЮрФизЛицо'],condition([row.party],'Ref_Key'),2);
 check(c?.Ref_Key===row.party&&c.DeletionMark===false&&c.Партнер_Key===row.partner&&c.ЮрФизЛицо==='ФизЛицо'&&c.Description===name,'Контрагент не прошёл проверку');
 if(row.phase==='verify')await save('ready');
 return {partner:row.partner,party:row.party};
}
module.exports={candidate,provision};
