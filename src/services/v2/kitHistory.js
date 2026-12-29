'use strict';
const {createHash}=require('node:crypto');
const {html,date,dateTime}=require('../../html');
const {hash}=require('../../phones');
const {isLead}=require('../../department');
const {validDay,moscowDay}=require('../../delivery/runs');
const {positiveInt}=require('./iamShop');
const {stop}=require('./crmCalendar');
const base='/manager/v2-kits/history';

// Legacy approval and the instruction to pack one kit per baby are not
// evidence of shipment or delivery. Show only the customer's own order link.
const member=`SELECT l.id,l.breed,l.birth_date,l.puppies,l.handover_date,l.status,
    (SELECT o.id FROM orders o WHERE o.id=l.order_id AND o.user_id=l.user_id
      AND coalesce(o.details->>'kind','breeder')='breeder') AS order_id,r.quantity,r.handed_on
    FROM litters l LEFT JOIN kit_legacy_records r ON r.litter_id=l.id
    WHERE l.user_id=$1 AND r.site_litter_id IS NULL AND (r.user_id IS NULL OR r.user_id=l.user_id)
      AND NOT EXISTS(SELECT FROM kit_litters k WHERE k.legacy_id=l.id)`;
function receipt(r){
  return html`<p>Отгрузка наборов со склада · нет подтверждения</p>
    <p>Выдача покупателю · ${r.quantity?html`по документу ${r.quantity} шт. · ${date(r.handed_on)}`:'неизвестно'}</p>`;
}
const query=`SELECT l.id,l.user_id,l.breed,l.birth_date::text AS born,l.puppies,l.order_id,c.subject,c.assignment,
  r.quantity,r.handed_on,r.actor,r.recorded_at,r.document_number,r.evidence_type
  FROM litters l JOIN crm_clients c ON c.uid=l.user_id
  JOIN users u ON u.id=l.user_id JOIN iam_memberships m ON m.user_id=u.id AND m.kind='breeder' AND m.status='approved'
  LEFT JOIN kit_legacy_records r ON r.litter_id=l.id
  WHERE l.status='confirmed' AND l.puppies BETWEEN 1 AND 30 AND NOT u.desk_guest
    AND u.home_closed_at IS NULL AND NOT u.is_admin AND u.staff_login IS NULL
    AND ($1::boolean OR (c.manager=$2 AND c.lease IS NULL))
    AND r.site_litter_id IS NULL AND (r.user_id IS NULL OR r.user_id=l.user_id)
    AND NOT EXISTS(SELECT FROM kit_litters k WHERE k.legacy_id=l.id)
    AND (l.order_id IS NULL OR EXISTS(SELECT FROM orders o WHERE o.id=l.order_id AND o.user_id=l.user_id
      AND o.status<>'cancelled' AND o.details->>'version' IS DISTINCT FROM '2'
      AND coalesce(o.details->>'kind','breeder')='breeder'
      AND NOT EXISTS(SELECT FROM kit_bookings b WHERE b.order_id=o.id)))`;
const scope=u=>[u.is_admin||isLead(u),u.id];
const version=(u,r)=>hash(JSON.stringify(['legacy-kit',u.id,r.id,r.user_id,r.breed,r.born,r.puppies,r.order_id,r.assignment]));
async function page(db,u,before){
  const end=positiveInt(before);
  const {rows}=await db.query(query+` AND ($3::int IS NULL OR l.id<$3)
    ORDER BY l.id DESC LIMIT 21`,[...scope(u),end]);
  return html`<h1>Прежние выдачи наборов</h1>
    <p><a href="/manager/v2-kits">К заявкам на наборы</a></p>
    <p>Укажите основание фактической выдачи. Подойдёт складской документ или запись ответственного сотрудника. Для одной заявки доступна одна запись.
      После сохранения количество нельзя изменить. Заказы, склад и баллы останутся без изменений.</p>
    ${!rows.length&&html`<p>Нет доступных подтверждённых заявок.</p>`}
    ${rows.slice(0,20).map(r=>html`<section class="panel"><h2>Заявка № ${r.id} · ${r.breed}</h2>
      <p>Клиент № ${r.user_id} · ${r.born.split('-').reverse().join('.')} · малышей ${r.puppies}
        ${r.order_id&&html` · заказ № ${r.order_id}`}</p>
      ${receipt(r)}
      ${r.quantity?html`<p>${r.evidence_type==='employee'?'Запись ответственного сотрудника':r.evidence_type==='warehouse'?'Складской документ':'Документ о выдаче'}. Внёс сотрудник № ${r.actor} · ${dateTime(r.recorded_at)} · документ № ${r.document_number||'не указан'}</p>`:
        html`<details><summary>Зафиксировать прежнюю выдачу</summary>
          <form method="post" class="form" action="${base}">
            <input type="hidden" name="litter" value="${r.id}">
            <input type="hidden" name="version" value="${version(u,r)}">
            <label>Основание<select name="evidence" required>
              <option value="">Выберите подтверждение</option>
              <option value="warehouse">Складской документ</option>
              <option value="employee">Запись ответственного сотрудника</option>
            </select></label>
            <label>Номер документа<input name="document" required maxlength="40" autocomplete="off"></label>
            <small>Укажите номер без имён и телефонов. Он будет доступен ответственному сотруднику.</small>
            <label>Дата выдачи<input name="handed" type="date" required min="${r.born}" max="${moscowDay()}"></label>
            <label>Фактически передано комплектов<input name="qty" type="number" min="1" max="${r.puppies}" required></label>
            <label><input name="checked" type="checkbox" value="1" required>Подтверждаю выдачу по этой заявке. Номер документа, дата и количество верны</label>
            <button class="btn">Зафиксировать выдачу</button>
          </form></details>`}
    </section>`)}
    ${end&&html`<a href="${base}">К началу</a> `}
    ${rows.length>20&&html`<a href="${base}?before=${rows[19].id}">Более ранние заявки</a>`}`;
}
async function record(db,u,b){
  const id=positiveInt(b.litter);
  const {rows:[r]}=await db.query(query+' AND l.id=$3 FOR UPDATE OF l',[...scope(u),id]);
  if(!r)stop(403,'Заявка недоступна.');
  if(r.quantity||version(u,r)!==b.version)stop(409,'Обновите историю выдач.');
  const qty=positiveInt(b.qty);
  const doc=typeof b.document==='string'&&b.document.length<=40?b.document.normalize('NFKC').trim():'';
  const key=doc.toUpperCase().replace(/[ ./-]/g,'');
  if(!['warehouse','employee'].includes(b.evidence)||b.checked!=='1'||!qty||qty>r.puppies||!validDay(b.handed)||b.handed<r.born||b.handed>moscowDay()||
    doc.length>40||!/^[А-ЯЁA-Z0-9]{2,32}$/.test(key)||!/\d/.test(key)||/^(?:[78])?9\d{9}$/.test(key))
    stop(422,'Проверьте номер подтверждающего документа, дату и число полученных комплектов.');
  const digest=createHash('sha256').update('kit-handover|'+key).digest('hex');
  const saved=await db.query(`INSERT INTO kit_legacy_records
    (litter_id,user_id,order_id,quantity,handed_on,document_digest,actor,document_number,evidence_type)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,[id,r.user_id,r.order_id,qty,b.handed,digest,u.id,doc,b.evidence]);
  if(saved.rowCount!==1)stop(409,'Эта заявка, документ или заказ уже учтены. Проверьте историю.');
  await db.query(`INSERT INTO crm_events(subject,order_id,actor,action,category,note,details)
    VALUES($1,$2,$3,'kit_handover','orders','Подтверждена прежняя выдача наборов',$4)`,
    [r.subject,r.order_id,u.id,{litter:id,quantity:qty,handed:b.handed,evidence:b.evidence}]);
}
module.exports={member,receipt,page,record,base};
