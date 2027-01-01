'use strict';
import type {Db} from '../serverTypes.cts';
import type {Extra, Line, Payment, Row, Schema} from './types.cts';
const {itemChange}: import('./discrepancy.cts').Discrepancy=require('./discrepancy.cts');
type Code = keyof typeof historyLabels;
type Fact = {fact: Code; revision: number; conflict: boolean};
type Cue = {cue: Code; revision: number};
type Sink = {
  fact(key: string, code: Code, conflict?: boolean): void;
  cue(key: string, code: Code): void;
};
type Balance = {ref: string; revision: number; paid: number; due: number};

const {returnPayments}: import('./rules.cts').Rules=require('./rules.cts');
const {currentBalance}: import('./evidence.cts').Evidence=require('./evidence.cts');

const columns = {
  ord_events: 'order_id snapshot',
  orders: 'id user_id',
  users: 'id role is_admin staff_login desk_guest',
  analytics_actions: 'id subject result',
  tg_admin_orders: 'order_id attempts',
  order_payment_links: 'order_id managed bank_id bank_state expires_at bank_checked_at closed_at paid_at',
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
async function loadHistory(db: Db, schema: Schema) {
  const out = new Map<string,Extra>();
  const has = (table: keyof typeof columns, fields: string=columns[table]) => fields.split(' ').every(k => schema.get(table)?.has(k));
  async function read<K extends Exclude<keyof Extra,'sms'>>(key: K, sql: string) {
    type Entry = NonNullable<Extra[K]>[number];
    const {rows} = await db.query<{order_id: string} & Entry>(sql);
    for (const {order_id, ...data} of rows) {
      if (!/^[1-9]\d*$/.test(order_id)) continue;
      const id = String(order_id);
      if (!out.has(id)) out.set(id, {});
      const rowsByKind: Partial<Record<Exclude<keyof Extra,'sms'>,Record<string,unknown>[]>> = out.get(id)!;
      const entries: Record<string,unknown>[] = rowsByKind[key] ??= [];
      entries.push(data);
    }
  }
  if (has('orders') && has('users')) {
    // Match the current subject in deskData, including a guest attached to
    // an archived contact. An assignment can carry over a previous stop.
    const crm = has('users','desk_contact_id') && has('analytics_actions');
    const profile = has('users','tg_chat_id tg_freq email');
    if (crm || profile) {
      await read('contacts', `SELECT o.id AS order_id, NOT u.desk_guest AS personal,
        ${crm ? `(SELECT a.result='stop' FROM public.analytics_actions a
          WHERE a.subject=coalesce('c'||u.desk_contact_id,'u'||u.id)
          ORDER BY a.id DESC LIMIT 1)` : 'NULL'} AS stopped,
        ${profile ? `u.tg_chat_id>0 AS telegram, u.tg_chat_id IS NULL AS unlinked,
          u.tg_freq='off' AS digest_off, NULLIF(btrim(u.email),'') IS NOT NULL AS email_present`
          : 'NULL AS telegram, NULL AS unlinked, NULL AS digest_off, NULL AS email_present'}
        FROM public.orders o JOIN public.users u ON u.id=o.user_id
        WHERE u.role='breeder' AND NOT u.is_admin AND u.staff_login IS NULL`);
    }
  }
  if (has('tg_admin_orders')) {
    // Attempts increment on worker claim, before checking staff access.
    await read('staff', `SELECT DISTINCT a.order_id, true AS reclaimed FROM public.tg_admin_orders a
      WHERE a.order_id IS NOT NULL AND a.attempts>1`);
  }
  if(has('order_payment_links','order_id method_changed')){
    await read('methodChanged','SELECT DISTINCT order_id,true AS changed FROM public.order_payment_links WHERE method_changed');
  }
  if (has('order_payment_links')) {
    // Use the bank check timestamp, never elapsed wall time on the replica.
    await read('lateChecks', `SELECT DISTINCT l.order_id, true AS unresolved FROM public.order_payment_links l
      WHERE l.managed AND l.bank_id IS NOT NULL AND l.bank_checked_at>=l.expires_at
        AND l.bank_state IN ('pending','review') AND l.closed_at IS NULL AND l.paid_at IS NULL`);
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
      WHERE m.order_id IS NOT NULL AND (m.attempts>0 OR
        (m.status='cancelled' AND m.kind='payment_reminder' AND m.recipient='buyer'))`);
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
  staffRenewal: 'Сотрудник продлил оплату после истечения попытки. Самостоятельное продление покупателем не подтверждено',
  reissued: 'После срока первой попытки зарегистрирована ещё одна на ту же сумму. Причина повторной выдачи неизвестна',
  lateConfirmation: 'Сайт зафиксировал оплату после срока попытки. Время списания и продление неизвестны',
  expiredPending: 'Срок наступил, а проверка банка ещё не подтвердила исход платежа',
  closedAttempt: 'Платёж закрыт без списания, срок попытки не подтверждён',
  multiple: 'Сохранены две разные оплаченные операции банка',
  changedCharge: 'По одному идентификатору банка сохранены разные оплаченные суммы',
  cancelledPaid: 'Оплата и отмена зарегистрированы по одному заказу',
  latePayment: 'Подтверждение оплаты поступило для отменённого заказа',
  paymentReview: 'Есть отметка о необходимости проверки платежа',
  emailPurpose: 'Подтверждённая почта покупателя, текущая настройка цели и квитанция отправки совпадают',
  emailAttempt: 'Есть попытка отправки на почту без подтверждения согласия',
  contactStop: 'В CRM действует запрет инициативной связи. Согласие на отдельные рассылки неизвестно',
  noChannels: 'Сейчас в прежнем кабинете нет привязки Telegram и адреса почты. На дату заказа каналы неизвестны',
  telegramLinked: 'Сейчас в прежнем кабинете подключён Telegram. Получение сообщений о заказах неизвестно',
  calendarDisabled: 'В подключённом Telegram выключена сводка календаря. Настройки заказов и рассылок неизвестны',
  legacyEmail: 'Адрес в прежнем кабинете сохранён без сведений о подтверждении и согласиях',
  smsAttempt: 'Журнал содержит попытку отправки платёжного СМС',
  smsNote: 'Есть запись сотрудника об отправке ссылки по СМС',
  messageAttempt: 'Попытка отправки есть в очереди уведомлений',
  messageRetry: 'В очереди зафиксированы повторы одного уведомления',
  reminderStopped: 'В очереди снято напоминание покупателю для отменённого заказа. Причина снятия неизвестна',
  cancelledOrder: 'Отмена подтверждена в журнале заказа. Сведения об оповещении покупателя отсутствуют',
  cancelPoints: 'При отмене есть запись о возврате баллов. Уведомление покупателя не подтверждено',
  staffRetry: 'Повторная обработка в очереди администратора. Отправку покупателю это не подтверждает',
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

const list = <T extends object>(xs: T[] | undefined): T[] => Array.isArray(xs) ? xs.filter(v => v && typeof v === 'object') : [];
const stamp = (t: unknown): t is string => typeof t === 'string' && /^\d{4}-\d\d-\d\dT/.test(t) && Number.isFinite(Date.parse(t));
function integer(x: unknown) {
  if (typeof x === 'string' && /^\d+$/.test(x)) x = Number(x);
  return typeof x === "number" && Number.isSafeInteger(x) && x >= 0 ? x : null;
}
function phone(x: unknown) {
  if (typeof x !== 'string' || !/^[+()0-9\s-]+$/.test(x)) return null;
  const digits = x.replace(/\D/g,'');
  return /^(?:[78])?\d{10}$/.test(digits) ? digits.slice(-10) : null;
}
const identifier = (v: unknown) => returnPayments.identifier(v);
const rub = (v: unknown) => typeof v === 'string' && /^(?:\d{1,3}(?:[\u00a0\u202f ]\d{3})*|\d+)(?:,\d{1,2})? ₽$/u.test(v)
  && /[1-9]/.test(v);
const belongs = (id: string, v: {order_id?: number}) => v.order_id == null || String(v.order_id) === id;

function prices(group: string | false | undefined, lines: Line[], {fact,cue}: Sink) {
  for (const line of lines) {
    if ((typeof line.price !== 'number' && typeof line.price !== 'string') ||
        !/^\d+(?:\.\d+)?$/.test(String(line.price))) continue;
    const cents = Math.round(Number(line.price)*100);
    if (!Number.isSafeInteger(cents)) continue;
    if (group && ['owner','breeder'].includes(group) && line.unit != null && Number.isSafeInteger(line.unit)) {
      fact('SKU-01','priceGroup',line.unit<=0 || line.unit>=1e14 || line.unit!==cents ||
        ((integer(line.qty)??0)>0 && line.gross!=null && line.gross!==line.unit*line.qty));
    } else if (cents>0) cue('SKU-01','listedPrice');
  }
}

function paymentTiming(attempts: Payment[], {fact,cue}: Sink) {
  const issued = attempts.filter(p => p.managed===true && identifier(p.bank_id) &&
    (integer(p.amount_kopecks)??0)>0 && stamp(p.created_at) && stamp(p.expires_at) &&
    Date.parse(p.created_at)<Date.parse(p.expires_at)).sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at));
  for (const [i,p] of issued.entries()) {
    // paid_at is the first observation by orderLedger.saveBank, not the
    // provider's timestamp of the original debit.
    if (stamp(p.paid_at) && Date.parse(p.paid_at)>Date.parse(p.expires_at) &&
        ['paid','partial','refunded','reversed'].includes(p.bank_state))
      fact('PAY-05','lateConfirmation');
    const old = issued[i-1];
    if (!old || !identifier(old.ut_ref) || identifier(old.ut_ref)!==identifier(p.ut_ref) ||
        identifier(old.bank_id)===identifier(p.bank_id) || integer(old.edit_revision)===null ||
        integer(old.edit_revision)!==integer(p.edit_revision) ||
        integer(old.amount_kopecks)!==integer(p.amount_kopecks) ||
        Date.parse(old.expires_at)>Date.parse(p.created_at)) continue;
    // Only the staff renew action passes an actor to managedLinks.issue.
    // Amended totals, retries of the same registration and replacement of
    // invalidated links cannot establish a renewal.
    if ((integer(p.actor)??0)>0 && old.bank_state==='expired' && stamp(old.closed_at) &&
        Date.parse(old.closed_at)<=Date.parse(p.created_at) && !old.invalidated_at && !old.paid_at &&
        !old.failed_at && !old.refused && !p.failed_at && !p.refused &&
        (integer(old.total_kopecks)??0)>0 && integer(old.total_kopecks)===integer(p.total_kopecks) &&
        integer(old.credit_kopecks)!==null && integer(old.credit_kopecks)===integer(p.credit_kopecks) &&
        integer(p.total_kopecks)!-integer(p.credit_kopecks)! ===integer(p.amount_kopecks))
      fact('PAY-05','staffRenewal');
    else cue('PAY-05','reissued');
  }
}

function payments(v: Row, attempts: Payment[], collected: Map<string,number>, {fact,cue}: Sink) {
  const cancelled = v.order.status==='cancelled';
  paymentTiming(attempts,{fact,cue});
  for (const p of attempts) {
    const id = identifier(p.bank_id);
    const amount = integer(p.amount_kopecks), total = integer(p.total_kopecks), credit = integer(p.credit_kopecks);
    const state = p.bank_state || p.state;
    if (p.managed===true && credit!==null && credit>0 && total!==null && amount!==null)
      fact('PAY-04','credit',amount===0 || total-credit!==amount);
    const v2 = Number(v.order.details?.version)===2 && (integer(p.id)??0)>0 && stamp(p.until_at);
    if (v2 && p.renewed===true) fact('PAY-05','renewed');
    if (state==='expired' && ((id && stamp(p.expires_at)) || v2))
      fact('PAY-05','expired',!!p.paid_at);
    else if (state==='expired') cue('PAY-05','closedAttempt');
    if (state==='paid' && id && amount!==null && amount>0) {
      if (cancelled) fact('PAY-06','cancelledPaid');
      // A payment may reappear in any number of snapshots. Only the bank
      // identity distinguishes charges. These may include legitimate top-ups.
      if (collected.has(id) && collected.get(id)!==amount) fact('PAY-06','changedCharge',true);
      collected.set(id,amount);
      if (collected.size>1) fact('PAY-06','multiple');
    }
    if (state==='partial' || state==='refunded') {
      const refunded = integer(p.refunded_kopecks);
      if (id && amount!==null && amount>0 && refunded!==null)
        fact('RET-07','refund',state==='refunded' ? refunded!==amount : !(refunded>0 && refunded<amount));
      else cue('RET-07','refundNote');
    }
  }
  // This is an aggregate in the legacy ledger. It may describe one of the
  // attempts above, so it must never increment the number of charges.
  const summary = v.related?.payment;
  if (summary && belongs(String(v.id),summary) && identifier(summary.bank_id)) {
    if (summary.state==='paid' && (integer(summary.amount_kopecks)??0)>0 && cancelled)
      fact('PAY-06','cancelledPaid');
    if (summary.state==='expired' && attempts.some(p => p.bank_number && p.bank_number===summary.bank_number &&
        stamp(p.expires_at) && p.closed_at && (!p.bank_id || identifier(p.bank_id)===identifier(summary.bank_id))))
      fact('PAY-05','expired');
  }
}

// Both balances must be fresh for their own captured revision. A change of
// list price, order total or quantity alone cannot establish a top-up.
function balance(v: Row, prior: Balance | undefined, {fact,cue}: Sink): Balance | undefined {
  if (!currentBalance(v)) return;
  const p = v.related.ut_payment, ref = identifier(p.ref);
  const total = integer(p.total), paid = integer(p.paid), due = Number(p.due);
  if (!ref || total===null || paid===null || paid<=0 || total-paid!==due ||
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
function mentions(text: unknown, cue: Sink['cue']) {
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

function orderEvents(v: Row, attempts: Payment[], {fact,cue}: Sink) {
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
  if (v.order.status==='cancelled' && events.some(e => e.status==='cancelled' &&
      ['new','confirmed','warehouse','to_ship','prepared'].includes(e.from_status || '') &&
      ((e.source==='onec' && e.note==='Отмена подтверждена в 1С') || (!e.source && (integer(e.actor)??0)>0)))) {
    const used = integer(v.order.points_used);
    const refund = used!==null && used>0 && (integer(v.order.user_id)??0)>0 && list(v.related?.points).some(p =>
      p.reason==='refund' && String(p.ref_id)===String(v.id) && String(p.user_id)===String(v.order.user_id) &&
      integer(p.amount)===used);
    cue('MSG-02',refund ? 'cancelPoints' : 'cancelledOrder');
  }
  for (const e of events) {
    const note = typeof e.note==='string' ? e.note : '';
    if (/^v2-[1-9]\d*$/.test(String(e.id)) && Number(d.version)===2) {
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
    } else if ((integer(e.actor)??0)>0 &&
        /^(?:СМСЦ принял СМС со ссылкой на оплату|СМСЦ не подтвердил отправку ссылки) · (?:Покупатель|Получатель) · …\d{4}$/u.test(note)) {
      cue('MSG-02','smsNote');
      if (note.includes(' · Получатель · ')) cue('MSG-04','smsNote');
    }
    if (e.source!=='sber') mentions(note,cue);
    for (const c of list(e.changes)) {
      if (c.from!==c.to && ['Сумма товаров','Доставка'].includes(c.label)) cue('PAY-04','amountEdit');
      if (c.label==='Проверка оплаты' && (c.to==='Требуется' || c.from==='Требуется')) cue('PAY-06','paymentReview');
      const change=!c.personal&&itemChange(c,list(v.order.items));
      if (change && change[0]>change[1]) cue('RET-03','quantityCut');
      if (/^(?:Комментарий|Дополнительная информация по доставке)/u.test(c.label)) {
        mentions(c.from,cue);
        mentions(c.to,cue);
      }
    }
  }

  // orderAudit.diff stores a recipient phone only for a different recipient.
  // Walk backwards over matching before/after pairs. A discontinuity invalidates
  // the unchanged side rather than pairing two contacts from unrelated edits.
  const edits = events.filter(e => /^[1-9]\d*$/.test(String(e.id)) && Array.isArray(e.changes))
    .sort((a,b) => String(b.id).length-String(a.id).length || String(b.id).localeCompare(String(a.id)));
  for (const e of edits) {
    const changes = list(e.changes).filter(c=>c.personal===true);
    const b = changes.find(c => c.label==='Телефон покупателя');
    const r = changes.find(c => c.label==='Телефон получателя');
    if (!b && !r) continue;
    if (r && (phone(r.from) || phone(r.to))) cue('MSG-04','recipientEdit');
    if (b && r && phone(b.to) && phone(r.to)) fact('MSG-04',phone(b.to)===phone(r.to) ? 'samePhone' : 'recipient');
    const linked = (!b || phone(b.to)===buyer) && (!r || (r.to==='' ? !other : phone(r.to) && phone(r.to)===other));
    if (!linked) buyer = other = null;
    if (b) buyer = phone(b.from);
    if (r) other = phone(r.from);
    if (buyer && other) fact('MSG-04',buyer===other ? 'samePhone' : 'recipient');
  }
}

function notifications(v: Row, extra: Extra, {fact,cue}: Sink) {
  for (const profile of list(extra.contacts)) {
    if (profile.stopped===true) fact('MSG-01','contactStop');
    if (profile.personal!==true || Number(v.order.details?.version)===2) continue;
    // Legacy channels describe the account now. There is no historical
    // verification timestamp for email or purpose-specific mailing consent.
    if (profile.unlinked===true && profile.email_present===false) fact('MSG-01','noChannels');
    else if (profile.telegram===true && profile.digest_off===true) fact('MSG-01','calendarDisabled');
    else if (profile.telegram===true) cue('MSG-01','telegramLinked');
    else if (profile.email_present===true) cue('MSG-01','legacyEmail');
  }
  if (list(extra.staff).some(r=>r.reclaimed===true)) cue('MSG-02','staffRetry');
  const sms = extra.sms;
  if (sms && (integer(sms.attempts)??0)>0) {
    const accepted = integer(sms.accepted), uncertain = integer(sms.uncertain);
    fact('MSG-02','smsAttempt',accepted===null || uncertain===null || accepted+uncertain>sms.attempts);
    if (sms.other===true) fact('MSG-04','paymentRecipient',true);
  }
  for (const m of list(extra.messages)) {
    if (v.order.status==='cancelled' && m.recipient==='buyer' && m.kind==='payment_reminder' &&
        m.status==='cancelled' && m.accepted===false && m.sent===false)
      fact('MSG-02','reminderStopped');
    if (!((integer(m.attempts)??0)>0)) continue;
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

function returns(units: Extra['returns'], {fact,cue}: Sink) {
  for (const u of list(units)) {
    const cash = integer(u.cash), paid = integer(u.paid);
    const payment = u.identified===true && paid!==null && paid>0;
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
function historyEvidence(row: Row, history: Row[]=[], extra: Extra={}) {
  const facts: Record<string,Fact> = {}, cues: Record<string,Cue> = {};
  const id = String(row.id);
  const versions = list(history).filter(v => (integer(v.revision)??0)>0 && v.revision<row.revision)
    .sort((a,b) => a.revision-b.revision);
  const collected = new Map<string,number>();
  let prior: Balance | undefined;
  for (const v of [...versions,row]) {
    const revision = integer(v.revision) ?? 0;
    if (!revision || v.removed || !v.order || String(v.id)!==id ||
        (v.order.id!=null && String(v.order.id)!==id)) continue;
    function fact(key: string, code: Code, conflict=false) {
      const previous = facts[key];
      if (!previous || (conflict && !previous.conflict) ||
          (previous.conflict===conflict && previous.revision<revision)) {
        facts[key] = {fact:code,revision,conflict};
        delete cues[key];
      }
    }
    function cue(key: string, code: Code) {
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
      if (list(extra.lateChecks).some(r=>r.unresolved===true)) cue('PAY-05','expiredPending');
      notifications(v,extra,sink);
      returns(extra.returns,sink);
    }
  }
  return {facts,cues};
}

export type History = {historyEvidence: typeof historyEvidence; loadHistory: typeof loadHistory; historyLabels: typeof historyLabels; names: typeof names};
module.exports = {historyEvidence,historyLabels,names,loadHistory};
