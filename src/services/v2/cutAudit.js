'use strict';
const {one}=require('./ut');
const {migrate}=require('./cut');

// Static table/column names only. The database emits two fingerprints per key.
// Ignore poll timestamps but retain business state, amounts and idempotency keys.
const original=[
 ['orders','Заказы','id'],
 ['crm_order_work','Работа с заказами','order_id'],
 ['crm_clients','Ответственные','subject','uid,manager,archive,needs_lead,assignment,stopped'],
 ['iam_memberships','Доступ к клубу','user_id,kind'],
 ['users','Роли и права','id','id,role,is_admin,desk_guest,access_epoch,staff_epoch,desk_contact_id,home_closed_at'],
 ['iam_active','Выбор группы','user_id'],
 ['verified_phones','Подтверждённые номера','uid,verified_at,phone'],
 ['order_payment_links','Ранее выданные ссылки','code',null,['next_check','bank_checked_at']],
 ['order_payment_pages','Страницы старых заказов','order_id',null,['ut_checked_at']],
 ['points','Прежние операции с баллами','id'],
 ['ord_approval','Подтверждения','order_id'],
 ['ut_queue','Очередь 1С','order_id',null,['checked_at']],
 ['ut_state','Документы 1С','order_id',null,['updated_at']],
 ['ut_payment_keys','Ключи зачислений','payment_key'],
 ['pay_attempts','Попытки оплаты','id',null,['checked_at']],
 ['pay_sandbox','Операции тестового банка','attempt_id',null,['bank_dirty']],
 ['v2_events','События обмена','id'],
 ['msg_outbox','Сообщения','id'],
 ['msg_receipts','Подтверждения отправки','envelope'],
 ['msg_seen','Обработанные уведомления','key'],
 ['level_versions','Версии правил','id'],
 ['level_lots','Баллы','id'],
 ['level_purchases','Покупки для уровня','ref'],
 ['led_debits','Списания и корректировки','order_id,revision'],
 ['led_credits','Начисления','order_id'],
 ['led_refunds','Пересчёт баллов','id'],
 ['ret_claims','Заявки на возврат','id'],
 ['ret_units','Возвращаемые товары','id'],
 ['ret_sources','Подтверждения возврата','source,event'],
 ['ret_payouts','Выплаты','id'],
 ['sku_config','Правила цен и наличия','id'],
 ['sku_prices','Цены по группам','product_id,price_type'],
 ['sku_stock','Остатки','item,variant,warehouse'],
 ['kit_bookings','Заявки на наборы','id'],
 ['kit_shipments','Отгрузки наборов','kit_id,revision']
];
// A checkpoint records its own coverage. A previous capture can still be
// checked, but it must never claim to cover data it did not record.
const sources=[...original,
 ['ord_events','История заказов','id'],
 ['ord_attempts','Предложения и оформленные заказы','token',null,[],' WHERE proposed IS NOT NULL OR result IS NOT NULL'],
 ['crm_tasks','Задачи сотрудников','id'],
 ['ut_sandbox','Документы тестового обмена','order_id'],
 ['pay_case_tasks','Задачи по платежам','event_id'],
 // led_debits already includes original lines and later amendments.
 ['level_spending','Версии правил в заказах','order_id','order_id,version_id'],
 ['led_cancellations','Отмены списаний','order_id'],
 ['v2_campaigns','Условия акций','id'],
 ['products','Связи фасовок и артикулов','id','id,sku,pack,active,onec_ref,onec_variant,onec_pack,onec_units,onec_issue'],
 ['sku_content','Настройки и правки карточек','product_id'],
 ['iam_cart_items','Товары в корзинах','user_id,kind,product_id'],
 ['v2_baskets','Настройки корзин','user_id,kind','user_id,kind,version,held,intent,preferred']
];
const fingerprint=expr=>`encode(sha256(convert_to((${expr})::text,'UTF8')),'hex')`;
const sql=sources.map(([table,,key,fields,skip=[],where=''])=>{
  const content=fields?`jsonb_build_array(${fields})`:'to_jsonb(t)'+skip.map(name=>`-'${name}'`).join('');
  return `SELECT '${table}' AS scope,${fingerprint('jsonb_build_array('+key+')')} AS k,${fingerprint(content)} AS v FROM ${table} t${where}`;
}).join(' UNION ALL ');

// Run in a single snapshot. This manifest can also remain outside the database
// during a local recovery rehearsal. It cannot restore or mutate any record.
async function manifest(db){
  await db.query("SET LOCAL TIME ZONE 'UTC'");
  const data=Object.fromEntries(sources.map(([table])=>[table,[]]));
  const {rows}=await db.query(sql);
  for(const {scope,k,v} of rows)data[scope].push([k,v]);
  return {version:2,data};
}
async function compare(before,after){
  const schema=version=>version===1?original:version===2?sources:null;
  for(const snapshot of [before,after]){
    const known=schema(snapshot?.version),data=snapshot?.data;
    if(!known||!data||Object.keys(data).length!==known.length)return null;
    for(const [key] of known){
      if(!Array.isArray(data[key])||data[key].some(row=>!Array.isArray(row)||row.length!==2||
        row.some(x=>typeof x!=='string'||!/^[0-9a-f]{64}$/.test(x))))return null;
    }
  }
  if(before.version>after.version)return null;
  const total={missing:0,changed:0,extra:0,duplicates:0};
  const rows=[];
  for(const [key,label] of schema(before.version)){
    const loaded=before.data[key],replayed=after.data[key];
    const stats=await migrate({},{loaded,replayed});
    for(const field of Object.keys(total))total[field]+=stats[field];
    rows.push({label,count:loaded.length,now:replayed.length,...stats});
  }
  return {total,rows,legacy:before.version===1,matches:rows.every(r=>r.matches)};
}

const switches=['notifications','payment_registration','ut_dispatch'];
async function paused(db,lock=false){
  const {rows}=await db.query('SELECT name,revision,enabled FROM v2_controls ORDER BY name'+(lock?' FOR SHARE':''));
  if(rows.length!==switches.length||!switches.every(k=>rows.some(r=>r.name===k&&!r.enabled)))return null;
  return switches.map(name=>rows.find(r=>r.name===name).revision).join('.');
}
async function overview(db){
  const metrics=await one(db,`WITH prior AS (
    SELECT o.id,o.user_id FROM orders o WHERE o.details->>'version' IS DISTINCT FROM '2'
      AND o.status NOT IN ('cancelled','delivered')
    ) SELECT
    (SELECT count(*) FROM prior) AS open,
    (SELECT count(*) FROM prior p WHERE NOT EXISTS(SELECT FROM crm_clients c WHERE c.uid=p.user_id AND c.manager IS NOT NULL)) AS unassigned,
    (SELECT count(*) FROM order_payment_links WHERE closed_at IS NULL AND invalidated_at IS NULL
      AND paid_at IS NULL AND NOT refused AND failed_at IS NULL AND expires_at>now()) AS live,
    (SELECT count(*) FROM (SELECT user_id FROM points GROUP BY user_id HAVING sum(amount)<0) debt) AS negative,
    (SELECT count(*) FROM orders o WHERE o.details->>'version' IS DISTINCT FROM '2' AND
       (EXISTS(SELECT FROM ut_queue WHERE order_id=o.id) OR EXISTS(SELECT FROM pay_attempts WHERE order_id=o.id))) AS mixed`);
  const cycle=await paused(db);
  const {rows}=await db.query('SELECT id,saved_at,cycle FROM cut_checkpoints ORDER BY id DESC LIMIT 10');
  return {metrics,cycle,history:rows};
}
async function execute(db,user,body){
  if(!user?.is_admin)return {status:403};
  // Begin before the first query. Concurrent capture is serialized by the
  // unique pause cycle, including when the same form is sent by two admins.
  await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  if(!await one(db,'SELECT FROM users WHERE id=$1 AND is_admin AND NOT desk_guest AND access_epoch=$2 FOR SHARE',
      [user.id,user.access_epoch]))return {status:403};
  const cycle=await paused(db,true);
  if(!cycle)return {status:409};
  if(body.action==='capture'){
    if(body.cycle!==cycle||await one(db,'SELECT FROM cut_checkpoints WHERE cycle=$1',[cycle]))return {status:409};
    const data=await manifest(db);
    const saved=await one(db,`INSERT INTO cut_checkpoints(actor,cycle,manifest) VALUES($1,$2,$3)
      ON CONFLICT(cycle) DO NOTHING RETURNING id`,[user.id,cycle,data]);
    return {status:saved?303:409};
  }
  if(body.action!=='compare'||typeof body.checkpoint!=='string'||!/^[1-9][0-9]{0,9}$/.test(body.checkpoint)||+body.checkpoint>2147483647)
    return {status:400};
  const row=await one(db,'SELECT id,manifest FROM cut_checkpoints WHERE id=$1',[body.checkpoint]);
  if(!row)return {status:404};
  const comparison=await compare(row.manifest,await manifest(db));
  if(!comparison)return {status:409};
  return {status:200,id:row.id,comparison};
}
module.exports={manifest,compare,overview,execute};
