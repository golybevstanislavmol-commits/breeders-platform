'use strict';
const {returnPayments} = require('./rules');
const {currentBalance} = require('./evidence');

const columns = {
  ord_events: 'order_id snapshot',
  orders: 'id user_id',
  msg_contacts: 'user_id email email_verified_at orders_email repeat_email care_email marketing_email',
  msg_outbox: 'id order_id channel recipient kind status attempts sent_at',
  msg_receipts: 'envelope accepted_at',
  ret_claims: 'id order_id kind status approved_at closed_at',
  ret_units: 'id order_id claim_id manual external accepted_at issue corrected_at cash voided kept',
  ret_events: 'id claim_id action info',
  ret_payouts: 'unit_id origin operation amount paid_at'
};
const names = Object.keys(columns);

// The caller owns the read-only snapshot. Prefer typed flags to copying the
// original order snapshots, messages, contacts, receipts or operation keys.
async function loadHistory(db, schema) {
  const out = new Map();
  const has = (table, fields=columns[table]) => fields.split(' ').every(k => schema.get(table)?.has(k));
  async function read(key, sql) {
    const {rows} = await db.query(sql);
    for (const {order_id, ...data} of rows) {
      if (!/^[1-9]\d*$/.test(order_id)) continue;
      const id = String(order_id);
      if (!out.has(id)) out.set(id, {});
      (out.get(id)[key] ??= []).push(data);
    }
  }
  if (has('ord_events')) {
    await read('snapshots', `SELECT e.order_id, e.snapshot->'details'->>'kind' AS kind,
      i.line->'qty' AS qty, i.line->'unit' AS unit, i.line->'price' AS price, i.line->'gross' AS gross,
      (e.snapshot->'details'->'recipientOther'='true'::jsonb AND
       p.buyer ~ '^([78])?[0-9]{10}$' AND p.other ~ '^([78])?[0-9]{10}$' AND
       right(p.buyer,10)<>right(p.other,10)) AS distinct_recipient
      FROM public.ord_events e
      CROSS JOIN LATERAL (SELECT
        regexp_replace(e.snapshot->'details'->>'buyer_phone','[^0-9]','','g') AS buyer,
        regexp_replace(e.snapshot->'details'->>'recipientPhone','[^0-9]','','g') AS other) p
      LEFT JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(e.snapshot->'items')='array'
        THEN e.snapshot->'items' ELSE '[]'::jsonb END) i(line) ON true
      WHERE e.snapshot->'details'->>'version'='2'`);
  }
  if (has('msg_outbox')) {
    const receipts = has('msg_receipts');
    const contacts = has('orders') && has('msg_contacts') && has('msg_outbox','user_id destination');
    await read('messages', `SELECT m.order_id, m.channel, m.kind, m.recipient, m.status, m.attempts,
      m.sent_at IS NOT NULL AS sent,
      ${receipts ? 'r.accepted_at IS NOT NULL' : 'NULL'} AS accepted,
      ${contacts ? `(c.email_verified_at<=m.sent_at AND c.email=m.destination AND btrim(c.email)<>''
        AND CASE m.kind WHEN 'repeat' THEN c.repeat_email WHEN 'marketing' THEN c.marketing_email
          WHEN 'care' THEN c.care_email ELSE c.orders_email END)` : 'NULL'} AS verified
      FROM public.msg_outbox m
      ${receipts ? 'LEFT JOIN public.msg_receipts r ON r.envelope=m.id' : ''}
      ${contacts ? `LEFT JOIN public.orders o ON o.id=m.order_id AND o.user_id=m.user_id
        LEFT JOIN public.msg_contacts c ON c.user_id=o.user_id AND m.recipient='buyer' AND m.channel='email'` : ''}
      WHERE m.order_id IS NOT NULL AND m.attempts>0`);
  }
  if (has('ret_claims') && has('ret_units')) {
    const events = has('ret_events');
    const payouts = has('ret_payouts');
    await read('returns', `SELECT u.order_id, c.kind, c.status, u.cash, u.issue,
      c.approved_at IS NOT NULL AS approved, u.accepted_at IS NOT NULL AS accepted,
      c.closed_at IS NOT NULL AS closed, u.corrected_at IS NOT NULL AS corrected,
      (u.manual->>'actor' ~ '^[1-9][0-9]*$' AND btrim(u.manual->>'receiver')<>''
        AND btrim(u.manual->>'place')<>'' AND btrim(u.manual->>'at')<>'') AS manual,
      (btrim(u.external->>'event')<>'' AND btrim(u.external->>'place')<>''
        AND btrim(u.external->>'at')<>'') AS warehouse,
      ${events ? `EXISTS(SELECT 1 FROM public.ret_events m JOIN public.ret_events w
          ON w.claim_id=m.claim_id AND w.id>m.id AND w.action='warehouse'
          WHERE m.claim_id=u.claim_id AND m.action='receipt' AND m.info->'ids' @> jsonb_build_array(u.id)
            AND w.info->'proof'->>'event'=u.external->>'event') AS later,
        ev.dispute IS NOT NULL AS disputed, ev.resolution>ev.dispute AS resolved`
        : 'NULL AS later, NULL AS disputed, NULL AS resolved'},
      ${payouts ? 'p.paid, p.identified' : 'NULL AS paid, NULL AS identified'}
      FROM public.ret_units u JOIN public.ret_claims c ON c.id=u.claim_id AND c.order_id=u.order_id
      ${events ? `LEFT JOIN LATERAL (SELECT max(e.id) FILTER (WHERE e.action='dispute') AS dispute,
          max(e.id) FILTER (WHERE e.action IN ('resolve','resolveExcess')) AS resolution
          FROM public.ret_events e WHERE e.claim_id=u.claim_id AND e.info->>'unit'=u.id::text) ev ON true` : ''}
      ${payouts ? `LEFT JOIN LATERAL (SELECT sum(r.amount) AS paid,
          bool_and(r.paid_at IS NOT NULL AND r.amount>0 AND btrim(r.origin)<>'' AND btrim(r.operation)<>'') AS identified
          FROM public.ret_payouts r WHERE r.unit_id=u.id) p ON true` : ''}
      WHERE NOT u.voided AND u.kept IS NULL`);
  }
  return out;
}

const historyLabels = Object.freeze({
  priceGroup: 'В заказе сохранились группа V2 и цена единицы товара',
  listedPrice: 'Сохранилась цена товара без подтверждения группы V2',
  credit: 'Сумма к оплате указана с учётом ранее внесённых средств',
  topUp: 'Сбер зафиксировал выдачу ссылки на доплату',
  overpaid: 'В журнале или расчётах есть переплата без подтверждения причины',
  amountEdit: 'Менялись сумма товаров или стоимость доставки',
  revisedBalance: 'После оплаты изменилась сумма того же заказа 1С при прежнем зачёте',
  expired: 'Зафиксировано истечение отдельной попытки оплаты',
  renewed: 'В журнале попыток V2 есть запись о продлении',
  closedAttempt: 'Платёж закрыт без списания, срок попытки не подтверждён',
  multiple: 'Сохранены две разные оплаченные операции банка',
  changedCharge: 'По одному идентификатору банка сохранены разные оплаченные суммы',
  cancelledPaid: 'Оплата и отмена зарегистрированы по одному заказу',
  latePayment: 'Подтверждение оплаты поступило для отменённого заказа',
  paymentReview: 'Есть отметка о необходимости проверки платежа',
  emailPurpose: 'Подтверждённая почта покупателя, текущая настройка цели и квитанция отправки совпадают',
  emailAttempt: 'Есть попытка отправки на почту без подтверждения согласия',
  smsAttempt: 'Журнал содержит попытку отправки платёжного СМС',
  smsNote: 'Есть запись сотрудника об отправке ссылки по СМС',
  messageAttempt: 'Попытка отправки есть в очереди уведомлений',
  messageRetry: 'В очереди зафиксированы повторы одного уведомления',
  recipient: 'У покупателя и получателя разные телефоны',
  samePhone: 'Указан другой получатель с тем же телефоном',
  recipientEdit: 'В журнале менялся телефон получателя',
  recipientNotice: 'Уведомление адресовано другому получателю',
  paymentRecipient: 'Платёжное СМС адресовано другому получателю',
  receipt: 'Есть подтверждение приёмки конкретной единицы возврата',
  shortage: 'Подтверждена недостача по одобренной заявке',
  returnMention: 'В истории есть упоминание возврата или недостачи',
  quantityCut: 'Количество товара уменьшилось при изменении заказа',
  lateDocument: 'После ручной приёмки та же единица подтверждена складским документом',
  receiptPair: 'Обе приёмки есть, порядок подтверждения неизвестен',
  payout: 'Операция выплаты привязана к единице возврата',
  refund: 'Банк зафиксировал возврат по платежу без привязки к единице',
  refundNote: 'В журнале есть сообщение о возврате средств',
  dispute: 'Есть спор по принятой единице возврата',
  topUpMention: 'В заметках упоминается доплата или переплата',
  expiryMention: 'В заметках упоминается истечение или продление платёжной ссылки',
  duplicateMention: 'В заметках упоминается повторное списание',
  consentMention: 'В заметках упоминается согласие на сообщения или отказ от них',
  retryMention: 'В заметках упоминается повторная отправка или сбой уведомления',
  receiptMention: 'В заметках упоминается документ возврата',
  disputeMention: 'В заметках упоминается спор по возврату',
  disputeClosed: 'После разрешения спора заявка закрыта с выплатой и коррекцией баллов'
});

const list = xs => Array.isArray(xs) ? xs.filter(v => v && typeof v === 'object') : [];
const stamp = t => typeof t === 'string' && /^\d{4}-\d\d-\d\dT/.test(t) && Number.isFinite(Date.parse(t));
function integer(x) {
  if (typeof x === 'string' && /^\d+$/.test(x)) x = Number(x);
  return Number.isSafeInteger(x) && x >= 0 ? x : null;
}
function phone(x) {
  if (typeof x !== 'string' || !/^[+()0-9\s-]+$/.test(x)) return null;
  const digits = x.replace(/\D/g,'');
  return /^(?:[78])?\d{10}$/.test(digits) ? digits.slice(-10) : null;
}
const identifier = v => returnPayments.identifier(v);
const rub = v => typeof v === 'string' && /^(?:\d{1,3}(?:[\u00a0\u202f ]\d{3})*|\d+)(?:,\d{1,2})? ₽$/u.test(v)
  && /[1-9]/.test(v);
const belongs = (id, v) => v.order_id == null || String(v.order_id) === id;

function prices(group, lines, {fact,cue}) {
  for (const line of lines) {
    if ((typeof line.price !== 'number' && typeof line.price !== 'string') ||
        !/^\d+(?:\.\d+)?$/.test(line.price)) continue;
    const cents = Math.round(Number(line.price)*100);
    if (!Number.isSafeInteger(cents)) continue;
    if (['owner','breeder'].includes(group) && Number.isSafeInteger(line.unit)) {
      fact('SKU-01','priceGroup',line.unit<=0 || line.unit>=1e14 || line.unit!==cents ||
        (integer(line.qty)>0 && line.gross!=null && line.gross!==line.unit*line.qty));
    } else if (cents>0) cue('SKU-01','listedPrice');
  }
}

function payments(v, attempts, collected, {fact,cue}) {
  const cancelled = v.order.status==='cancelled';
  for (const p of attempts) {
    const id = identifier(p.bank_id);
    const amount = integer(p.amount_kopecks), total = integer(p.total_kopecks), credit = integer(p.credit_kopecks);
    const state = p.bank_state || p.state;
    if (p.managed===true && credit>0 && total!==null && amount!==null)
      fact('PAY-04','credit',amount===0 || total-credit!==amount);
    const v2 = Number(v.order.details?.version)===2 && integer(p.id)>0 && stamp(p.until_at);
    if (v2 && p.renewed===true) fact('PAY-05','renewed');
    if (state==='expired' && ((id && stamp(p.expires_at)) || v2))
      fact('PAY-05','expired',!!p.paid_at);
    else if (state==='expired') cue('PAY-05','closedAttempt');
    if (state==='paid' && id && amount>0) {
      if (cancelled) fact('PAY-06','cancelledPaid');
      // A payment may reappear in any number of snapshots. Only the bank
      // identity distinguishes charges. These may include legitimate top-ups.
      if (collected.has(id) && collected.get(id)!==amount) fact('PAY-06','changedCharge',true);
      collected.set(id,amount);
      if (collected.size>1) fact('PAY-06','multiple');
    }
    if (state==='partial' || state==='refunded') {
      const refunded = integer(p.refunded_kopecks);
      if (id && amount>0 && refunded!==null)
        fact('RET-07','refund',state==='refunded' ? refunded!==amount : !(refunded>0 && refunded<amount));
      else cue('RET-07','refundNote');
    }
  }
  // This is an aggregate in the legacy ledger. It may describe one of the
  // attempts above, so it must never increment the number of charges.
  const summary = v.related?.payment;
  if (summary && belongs(String(v.id),summary) && identifier(summary.bank_id)) {
    if (summary.state==='paid' && integer(summary.amount_kopecks)>0 && cancelled)
      fact('PAY-06','cancelledPaid');
    if (summary.state==='expired' && attempts.some(p => p.bank_number && p.bank_number===summary.bank_number &&
        stamp(p.expires_at) && p.closed_at && (!p.bank_id || identifier(p.bank_id)===identifier(summary.bank_id))))
      fact('PAY-05','expired');
  }
}

// Both balances must be fresh for their own captured revision. A change of
// list price, order total or quantity alone cannot establish a top-up.
function balance(v, prior, {fact,cue}) {
  if (!currentBalance(v)) return;
  const p = v.related.ut_payment, ref = identifier(p.ref);
  const total = integer(p.total), paid = integer(p.paid), due = Number(p.due);
  if (!ref || total===null || !(paid>0) || total-paid!==due ||
      !(due===0 && p.state==='paid' || due<0 && p.state==='extra' || due>0 && p.state==='partial')) return;
  if (due<0) cue('PAY-04','overpaid');
  const revision = integer(v.order.edit_revision);
  if (!p.source_version || revision===null) return;
  if (prior && prior.ref===ref && prior.revision<revision && prior.due===0 &&
      prior.paid===paid && due!==0) fact('PAY-04','revisedBalance');
  return {ref,revision,paid,due};
}

// Free text only nominates records for review. In particular, a manager can
// paste a bank status, or discuss a proposed return that never took place.
function mentions(text, cue) {
  if (typeof text!=='string' || !text) return;
  if (/доплат|переплат/iu.test(text)) cue('PAY-04','topUpMention');
  if (/(?:ист[её]к|истеч|продл|просроч).{0,25}(?:ссылк|оплат)|(?:ссылк|оплат).{0,25}(?:ист[её]к|истеч|продл|просроч)/iu.test(text))
    cue('PAY-05','expiryMention');
  if (/(?:повторн|двойн).{0,20}(?:оплат|списан)|(?:списал|оплат).{0,20}дважды/iu.test(text))
    cue('PAY-06','duplicateMention');
  if (/отписк|(?:соглас|отказ|не присылать).{0,25}(?:рассыл|уведом|письм|смс)/iu.test(text))
    cue('MSG-01','consentMention');
  if (/повтор.{0,18}(?:смс|сообщен|письм)|(?:смс|сообщен|письм).{0,20}(?:ошибк|не дошл|не пришл)/iu.test(text))
    cue('MSG-02','retryMention');
  if (/(?:возврат|вернул[аи]? |недостач|недовоз)/iu.test(text)) cue('RET-03','returnMention');
  if (/(?:акт|корректир).{0,22}возврат|возврат.{0,22}(?:акт|корректир)/iu.test(text))
    cue('RET-05','receiptMention');
  if (/(?:возврат|вернуть|вернул).{0,22}(?:средств|денег|деньги|сумм)/iu.test(text))
    cue('RET-07','refundNote');
  if (/(?:спор|претензи|балл).{0,22}возврат|возврат.{0,22}(?:спор|претензи|балл)/iu.test(text))
    cue('RET-08','disputeMention');
}

function orderEvents(v, attempts, {fact,cue}) {
  const d = v.order.details || {};
  const different = d.for_other===true || d.recipientOther===true;
  let buyer = phone(d.buyer_phone || d.buyer?.phone || (!different && d.phone));
  let other = different ? phone(d.recipientPhone || d.phone) : null;
  if (different && buyer && other) fact('MSG-04',buyer===other ? 'samePhone' : 'recipient');
  for (const text of [v.order.comment,v.order.manager_note,d.comment,d.onecNotes?.order,d.onecNotes?.delivery])
    mentions(text,cue);

  // Numeric event IDs come from the order journal. V2 ledger events have a
  // separate, prefixed ID. Never interpret a staff note as a bank event.
  const events = list(v.events).filter(e => belongs(String(v.id),e));
  for (const e of events) {
    const note = typeof e.note==='string' ? e.note : '';
    if (/^v2-[1-9]\d*$/.test(e.id) && Number(d.version)===2) {
      if (note==='late_payment') fact('PAY-06','latePayment');
      if (note==='refund') cue('RET-07','refundNote');
    }
    if (e.source==='sber') {
      const [action,number,value,...tail] = note.split(' · ');
      if (number?.trim() && !tail.length && rub(value)) {
        if (action==='Готова доплата') fact('PAY-04','topUp');
        if (action==='Платёж закрыт без списания') {
          const entry = attempts.find(p => p.bank_number===number && identifier(p.bank_id) && stamp(p.expires_at));
          if (entry) fact('PAY-05','expired',!!entry.paid_at);
          else cue('PAY-05','closedAttempt');
        }
        if (action==='Оплата подтверждена' && e.status==='cancelled') fact('PAY-06','latePayment');
        if (action==='Требуется сверка с банком') cue('PAY-06','paymentReview');
        if (action==='Частичный возврат' || action==='Оплата возвращена') cue('RET-07','refundNote');
      }
      if (note.startsWith('Переплата ')) cue('PAY-04','overpaid');
    } else if (integer(e.actor)>0 &&
        /^(?:СМСЦ принял СМС со ссылкой на оплату|СМСЦ не подтвердил отправку ссылки) · (?:Покупатель|Получатель) · …\d{4}$/u.test(note)) {
      cue('MSG-02','smsNote');
      if (note.includes(' · Получатель · ')) cue('MSG-04','smsNote');
    }
    if (e.source!=='sber') mentions(note,cue);
    for (const c of list(e.changes)) {
      if (c.from!==c.to && ['Сумма товаров','Доставка'].includes(c.label)) cue('PAY-04','amountEdit');
      if (c.label==='Проверка оплаты' && (c.to==='Требуется' || c.from==='Требуется')) cue('PAY-06','paymentReview');
      if (integer(c.item?.toQty)!==null && integer(c.item.fromQty)>integer(c.item.toQty))
        cue('RET-03','quantityCut');
      if (/^(?:Комментарий|Дополнительная информация по доставке)/u.test(c.label)) {
        mentions(c.from,cue);
        mentions(c.to,cue);
      }
    }
  }

  // orderAudit.diff stores a recipient phone only for a different recipient.
  // Walk backwards over matching before/after pairs. A discontinuity invalidates
  // the unchanged side rather than pairing two contacts from unrelated edits.
  const edits = events.filter(e => /^[1-9]\d*$/.test(e.id) && Array.isArray(e.changes))
    .sort((a,b) => String(b.id).length-String(a.id).length || String(b.id).localeCompare(String(a.id)));
  for (const e of edits) {
    const changes = list(e.changes).filter(c=>c.personal===true);
    const b = changes.find(c => c.label==='Телефон покупателя');
    const r = changes.find(c => c.label==='Телефон получателя');
    if (!b && !r) continue;
    if (r && (phone(r.from) || phone(r.to))) cue('MSG-04','recipientEdit');
    if (phone(b?.to) && phone(r?.to)) fact('MSG-04',phone(b.to)===phone(r.to) ? 'samePhone' : 'recipient');
    const linked = (!b || phone(b.to)===buyer) && (!r || (r.to==='' ? !other : phone(r.to) && phone(r.to)===other));
    if (!linked) buyer = other = null;
    if (b) buyer = phone(b.from);
    if (r) other = phone(r.from);
    if (buyer && other) fact('MSG-04',buyer===other ? 'samePhone' : 'recipient');
  }
}

function notifications(extra, {fact,cue}) {
  const sms = extra.sms;
  if (integer(sms?.attempts)>0) {
    const accepted = integer(sms.accepted), uncertain = integer(sms.uncertain);
    fact('MSG-02','smsAttempt',accepted===null || uncertain===null || accepted+uncertain>sms.attempts);
    if (sms.other===true) fact('MSG-04','paymentRecipient',true);
  }
  for (const m of list(extra.messages)) {
    if (!(integer(m.attempts)>0)) continue;
    const accepted = m.status==='sent' && m.sent===true && m.accepted===true;
    fact('MSG-02',m.attempts>1 ? 'messageRetry' : 'messageAttempt',
      m.status==='sent' && (m.sent!==true || m.accepted===false));
    if (m.channel==='email' && m.recipient==='buyer') {
      if (accepted && m.verified===true) fact('MSG-01','emailPurpose');
      else cue('MSG-01','emailAttempt');
    }
    if (m.recipient==='other') {
      const payment = ['manual','payment_ready','payment_reminder','refund'].includes(m.kind);
      fact('MSG-04',payment && m.channel==='sms' ? 'paymentRecipient' : 'recipientNotice',payment);
    }
  }
}

function returns(units, {fact,cue}) {
  for (const u of list(units)) {
    const cash = integer(u.cash), paid = integer(u.paid);
    const payment = u.identified===true && paid>0;
    if (payment) fact('RET-07','payout',cash===null || paid>cash);
    if (u.approved!==true || u.accepted!==true || !['approved','closed'].includes(u.status)) continue;
    if (u.kind==='shortage') fact('RET-03','shortage');
    if (u.kind==='physical' && (u.manual===true || u.warehouse===true)) {
      fact('RET-03','receipt');
      if (u.manual===true && u.warehouse===true) {
        if (u.later===true) fact('RET-05','lateDocument');
        else cue('RET-05','receiptPair');
      }
    }
    if (u.disputed===true || u.issue==='dispute') {
      const closed = u.closed===true && u.status==='closed';
      if (closed && u.resolved===true && !u.issue && u.corrected===true && payment && paid===cash)
        fact('RET-08','disputeClosed');
      else cue('RET-08','dispute');
    }
  }
}

// One observation per order and task, regardless of how often a source event
// appeared. Prefer a verified conflict to a clean example, then newest first.
function historyEvidence(row, history=[], extra={}) {
  const facts = {}, cues = {};
  const id = String(row.id);
  const versions = list(history).filter(v => integer(v.revision)>0 && v.revision<row.revision)
    .sort((a,b) => a.revision-b.revision);
  const collected = new Map();
  let prior;
  for (const v of [...versions,row]) {
    const revision = integer(v.revision);
    if (!revision || v.removed || !v.order || String(v.id)!==id ||
        (v.order.id!=null && String(v.order.id)!==id)) continue;
    function fact(key, code, conflict=false) {
      const previous = facts[key];
      if (!previous || (conflict && !previous.conflict) ||
          (previous.conflict===conflict && previous.revision<revision)) {
        facts[key] = {fact:code,revision,conflict};
        delete cues[key];
      }
    }
    function cue(key, code) {
      if (!facts[key] && (!cues[key] || cues[key].revision<revision))
        cues[key] = {cue:code,revision};
    }
    const sink = {fact,cue};
    const details = v.order.details || {};
    prices(Number(details.version)===2 && details.kind,list(v.order.items),sink);
    const attempts = list(v.related?.payments).filter(p => belongs(id,p));
    payments(v,attempts,collected,sink);
    prior = balance(v,prior,sink);
    orderEvents(v,attempts,sink);
    if (v===row) {
      for (const s of list(extra.snapshots)) {
        prices(s.kind,[s],sink);
        if (s.distinct_recipient===true) fact('MSG-04','recipient');
      }
      notifications(extra,sink);
      returns(extra.returns,sink);
    }
  }
  return {facts,cues};
}

module.exports = {historyEvidence,historyLabels,names,loadHistory};
