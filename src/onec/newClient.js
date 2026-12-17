const {createHmac}=require('node:crypto');
const {configuration}=require('./metadata');
const {read,condition}=require('./audit');
const {check,guid}=require('./exchange');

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
 if(env.ONEC_NEW_CLIENTS!=='1'||d.method!=='pickup'||!['cash','card'].includes(d.payment)||!d.point)return null;
 const {rows:[row]}=await db.query(`SELECT c.phase FROM ut_clients c WHERE c.uid=$1
  AND NOT EXISTS (SELECT 1 FROM orders a JOIN ut_orders b ON a.id=b.order_id
   WHERE a.user_id=c.uid AND b.job->>'ref' IS NOT NULL AND c.phase<>'ready')`,[o.user_id]);
 if(!row)return null;
 let warehouse;
 try{warehouse=JSON.parse(env.ONEC_PICKUP_WAREHOUSES||'{}')[d.point]}catch{return null}
 return guid(warehouse)?{warehouse}:null;
}
async function identity(db,o){
 const buyer=o.details.for_other?o.details.buyer:o.details;
 const phone=phoneOf(buyer?.phone),name=String(buyer?.name||'').trim().replace(/\s+/g,' ');
 check(phone&&name.length<=60&&/^[\p{L}]+(?:[- '’][\p{L}]+)+$/u.test(name),'Нужны ФИО и мобильный телефон покупателя');
 const {rows:[row]}=await db.query(`SELECT c.*,u.name account_name,u.phone account_phone,k.secret,
  ARRAY(SELECT phone FROM verified_phones WHERE uid=c.uid) phones
  FROM ut_clients c JOIN users u ON u.id=c.uid CROSS JOIN archive_filter_key k
  WHERE c.uid=$1 AND NOT u.is_admin AND u.role='breeder'`,[o.user_id]);
 check(row&&phoneOf(row.account_phone)===phone&&canonical(row.account_name)===canonical(name)&&
  row.phones.some(v=>phoneOf(v)===phone),'Проверьте ФИО и подтверждённый телефон владельца кабинета');
 check(!row.phone||row.phone===phone&&row.name===name,'Изменились данные клиента. Нужна ручная сверка');
 const phones=[...new Set(row.phones.map(phoneOf).filter(Boolean))];
 const hashes=phones.map(n=>createHmac('sha256',row.secret).update(n).digest('hex'));
 const old=await db.query(`SELECT 1 FROM archive_contacts WHERE phone=ANY($1::text[])
   UNION ALL SELECT 1 FROM archive_exclusions WHERE digest=ANY($2::text[])
   UNION ALL SELECT 1 FROM ut_clients WHERE uid<>$3 AND phone=ANY($1::text[])
   UNION ALL SELECT 1 FROM orders a JOIN ut_orders b ON a.id=b.order_id
    WHERE a.user_id=$3 AND b.job->>'ref' IS NOT NULL AND
    (b.job->'map'->>'partner' IS DISTINCT FROM $4 OR b.job->'map'->>'party' IS DISTINCT FROM $5)
   LIMIT 1`,[phones,hashes,o.user_id,row.partner,row.party]);
 check(!old.rowCount,'Есть история или другая привязка. Автосоздание остановлено');
 return {row,name,phone,phones};
}

// No PATCH, PUT or deletion for either directory. Require the reference returned by 1C.
async function insert(set,data){
 const {url,authorization}=configuration(process.env);
 const r=await fetch(new URL(set+'?$format=json',url),{method:'POST',redirect:'error',
  headers:{Authorization:authorization,Accept:'application/json','Content-Type':'application/json;charset=utf-8'},
  body:JSON.stringify(data),signal:AbortSignal.timeout(30000)});
 if(!r.ok){await r.body?.cancel();check(false,'Создание карточки · HTTP '+r.status+'. Проверьте 1С')}
 const json=await r.json();
 return json.Ref_Key||json.d?.Ref_Key;
}
async function unique(query,set,name,phones){
 const fields=['Ref_Key','Description','КонтактнаяИнформация'];
 // Include deletion-marked records. Do not send personal data in OData URLs.
 const seen=new Set();
 for(let offset=0;offset<100000;){
  const batch=await query(set,fields,'',200,'Ref_Key',offset);
  if(!batch.length)return;
  for(const r of batch){
   check(guid(r.Ref_Key)&&!seen.has(r.Ref_Key)&&typeof r.Description==='string'&&Array.isArray(r.КонтактнаяИнформация),'Неполная проверка справочника');
   seen.add(r.Ref_Key);
   check(canonical(r.Description)!==canonical(name)&&!phones.some(n=>matches(r,n)),'Совпадение имени или телефона в 1С. Проверьте клиента вручную');
  }
  offset+=batch.length;
 }
 check(false,'Превышен лимит проверки справочника');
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
 const {row,name,phone,phones}=await identity(db,o);
 const save=async(phase,partner=row.partner,party=row.party)=>{
  const updated=await db.query(`UPDATE ut_clients SET phase=$3,partner=$4,party=$5,name=$6,phone=$7,
   updated_at=now() WHERE uid=$1 AND phase=$2 RETURNING *`,[o.user_id,row.phase,phase,partner,party,name,phone]);
  check(updated.rowCount===1,'Другой процесс уже создаёт клиента');
  Object.assign(row,updated.rows[0]);
 };
 check(!row.phase.endsWith('_pending'),'Нет подтверждённого ответа 1С. Сверьте карточки до повторной отправки');
 if(row.phase==='new'){
  const info=await contact(query,phone);
  await unique(query,P,name,phones);
  await unique(query,C,name,phones);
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
  await unique(query,C,name,phones);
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
