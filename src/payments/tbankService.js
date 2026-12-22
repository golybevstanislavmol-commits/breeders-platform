const {randomUUID,createHash} = require('node:crypto');
const {pool} = require('../db');
const {origin} = require('./orderBill');
const {check,uuid} = require('./model');
const T = require('./tbank');
const {inspectPaymentURL} = require('./tbankURL');

// В БД попадают только числовой код банка или собственная категория ошибки.
// Тексты банка и исключений могут содержать реквизиты и ссылки.
const linkIssues = {
  missing:'Т-Банк зарегистрировал платёж, но не вернул ссылку на оплату. Проверьте статус в банке.',
  unsafe:'Ссылка Т-Банка не прошла проверку адреса и не сохранилась. Проверьте статус в банке.',
  unsafe_format:'Ссылка на оплату скрыта. Формат адреса не соответствует требованиям безопасности.',
  unsafe_domain:'Ссылка на оплату скрыта. Домен отсутствует в списке разрешённых адресов Т-Банка.',
  unsafe_path:'Ссылка на оплату скрыта. Сайт не распознал путь к платёжной форме Т-Банка.',
  unsafe_query:'Ссылка на оплату скрыта. В адресе есть неподдерживаемые или повторяющиеся параметры.',
};
const issues = {
  ...linkIssues,
  tls:'Не удалось проверить защищённое соединение с Т-Банком. Проверьте сертификат на сервере и повторите сверку.',
  timeout:'Т-Банк не ответил вовремя. Проверьте статус этого платежа перед созданием нового.',
  network:'Не удалось связаться с Т-Банком. Повторите проверку статуса позже.',
  http:'Шлюз Т-Банка вернул ошибку HTTP. Повторите проверку статуса позже.',
  response:'Не удалось распознать ответ Т-Банка. Сверьте платёж в кабинете банка.',
  mismatch:'Данные платежа в ответе Т-Банка не совпали с заявкой. Сверьте номер и сумму в кабинете банка.',
  335:'Т-Банк не нашёл заказ на этом тестовом терминале. Проверьте выбранный терминал и номер заказа.',
};
function transportCode(err) {
  return ['tls','timeout','http','response'].includes(err?.code) ? err.code : 'network';
}
function bankCode(response) {
  const code=T.errorCode(response);
  return code && code!=='0' ? code : null;
}
function issueFor(b,url) {
  if (b.state==='pending' && b.expires_at<=Date.now()) return 'Срок ссылки истёк. Проверьте статус платежа.';
  if (Object.hasOwn(issues,b.error_code)) return issues[b.error_code];
  if (b.state==='failed') return 'Т-Банк отклонил создание платежа. Проверьте настройки тестового терминала.';
  if (b.state==='rejected') return 'Т-Банк отклонил оплату. Проверьте результат в кабинете банка.';
  if (b.state==='pending' && !url) return linkIssues[inspectPaymentURL(b.form_url).error];
  if (b.state==='review' && b.error_code) return 'Т-Банк вернул ошибку при сверке. Проверьте платёж в кабинете банка.';
  return null;
}
const terminal = ['paid','partial','refunded','reversed','expired','rejected','failed'];

function service({db=pool,env=process.env,bank=T.gateway(env)}={}) {
  const auth=T.credentials(env), base=origin(env);
  const ready=!!(base && auth);
  const keyHash=auth && createHash('sha256').update(auth.key).digest('hex');
  const enabled=b=>ready && b.terminal_hash===keyHash;
  function view(b) {
    const url=b.state==='pending' && b.expires_at>Date.now() ? T.paymentURL(b.form_url) : null;
    return {
      id:b.id,number:b.number,amount:b.amount,state:b.state,payment_id:b.payment_id,
      created_at:b.created_at,checked_at:b.checked_at,expires_at:b.expires_at,
      error_code:bankCode({ErrorCode:b.error_code}),issue:issueFor(b,url),
      url:enabled(b) ? url : null,ready:enabled(b),
    };
  }

  async function find(id) {
    check(uuid(id),'Платёж не найден.');
    const {rows:[b]}=await db.query('SELECT * FROM tbank_test_bills WHERE id=$1',[id]);
    check(b,'Платёж не найден.');
    return b;
  }
  const detail=async id=>view(await find(id));
  const list=async()=> (await db.query('SELECT * FROM tbank_test_bills ORDER BY created_at DESC LIMIT 50')).rows.map(view);

  async function save(b,state,{id=b.payment_id,url=b.form_url,error=null}={}) {
    // Не откатываем подтверждённое списание, если пришло запоздалое уведомление.
    if (terminal.includes(b.state) && !(
      b.state==='paid' && ['partial','refunded','reversed'].includes(state) ||
      b.state==='partial' && state==='refunded'
    )) {
      state=b.state;
      error=b.error_code;
    }
    if (b.state==='authorized' && state==='pending') state=b.state;
    const again=!terminal.includes(state) && b.expires_at.getTime()+300000>Date.now();
    const {rows:[saved]}=await db.query(`UPDATE tbank_test_bills SET state=$3,
      payment_id=coalesce(payment_id,$4),form_url=$5,error_code=$6,version=version+1,checked_at=now(),
      next_check=CASE WHEN next_check IS NOT NULL AND next_check<=now() THEN next_check
        WHEN $7 THEN now()+interval '1 minute' END
      WHERE id=$1 AND version=$2 AND (payment_id IS NULL OR $4::text IS NULL OR payment_id=$4) RETURNING *`,
      [b.id,b.version,state,id,['pending','review'].includes(state)?T.paymentURL(url):null,error,again]);
    return saved ? view(saved) : detail(b.id);
  }

  async function create(actor,body) {
    check(ready,'Укажите реквизиты тестового терминала Т-Банка.');
    check(uuid(body.nonce),'Обновите страницу платежей.');
    check(typeof body.amount==='string' && /^\d{1,5}([,.]\d{1,2})?$/.test(body.amount),'Проверьте сумму.');
    const amount=Math.round(Number(body.amount.replace(',','.'))*100);
    check(amount>=100 && amount<=1000000,'Введите сумму от 1 до 10 000 ₽.');
    const id=randomUUID(),number='LLT'+id.replaceAll('-','');
    // Сохраняем номер до Init. Повтор формы, даже после таймаута, не выставит второй счёт.
    const {rows:[b]}=await db.query(`INSERT INTO tbank_test_bills
      (id,actor_id,nonce,terminal_hash,number,amount,state,next_check)
      SELECT $1,id,$3,$4,$5,$6,'starting',now()+interval '1 minute' FROM users
      WHERE id=$2 AND is_admin AND NOT desk_guest AND role NOT IN ('manager','lead_manager')
      ON CONFLICT(actor_id,nonce) DO NOTHING RETURNING *`,[id,actor,body.nonce,keyHash,number,amount]);
    if (!b) {
      const {rows:[prior]}=await db.query('SELECT * FROM tbank_test_bills WHERE actor_id=$1 AND nonce=$2',[actor,body.nonce]);
      check(prior && prior.amount===amount && enabled(prior),'Откройте форму заново.');
      return view(prior);
    }
    const back=base+'/admin/payments/tbank/'+b.id;
    let result;
    try {
      result=await bank.call('Init',{
        OrderId:number,Amount:amount,Description:'Тестовый платёж',PayType:'O',Language:'ru',
        DATA:{OperationInitiatorType:'0'},SuccessURL:back,FailURL:back,NotificationURL:base+'/hooks/tbank/test',
        RedirectDueDate:b.expires_at.toISOString().slice(0,19)+'+00:00',
      });
    } catch (err) { return save(b,'review',{error:transportCode(err)}); }
    const code=bankCode(result);
    if (result?.Success===false && code) return save(b,'failed',{error:code});
    if (!T.success(result) || result.Status!=='NEW') return save(b,'review',{error:'response'});
    if (!T.matches(result,b,auth.key)) return save(b,'review',{error:'mismatch'});
    const {url,error}=inspectPaymentURL(result.PaymentURL);
    return save(b,url?'pending':'review',{id:T.paymentId(result.PaymentId),url,error});
  }

  async function sync(id) {
    const b=await find(id);
    check(enabled(b),'Для сверки нужны реквизиты исходного тестового терминала.');
    let payment=b.payment_id, result;
    try {
      if (!payment) {
        // Восстанавливаем связь после потери ответа Init только по однозначному совпадению.
        const order=await bank.call('CheckOrder',{OrderId:b.number});
        const p=order?.Payments;
        if (!T.success(order)) return save(b,'review',{error:bankCode(order)||'response'});
        if (order.OrderId!==b.number || order.TerminalKey!==auth.key ||
            !Array.isArray(p) || p.length!==1 || String(p[0]?.Amount)!==String(b.amount) ||
            !T.paymentId(p[0].PaymentId)) return save(b,'review',{error:'mismatch'});
        payment=T.paymentId(p[0].PaymentId);
      }
      result=await bank.call('GetState',{PaymentId:payment});
    } catch (err) {
      const error=transportCode(err);
      // При временном сбое сверки сохраняем подтверждённый статус и действующую ссылку.
      if (terminal.includes(b.state) || b.state==='authorized' || Object.hasOwn(linkIssues,b.error_code) ||
          (b.state==='pending' && b.expires_at>Date.now() && T.paymentURL(b.form_url))) check(false,issues[error]);
      return save(b,'review',{error});
    }
    const code=bankCode(result);
    if (!T.matches(result,{...b,payment_id:payment},auth.key)) {
      if (T.success(result)) return save(b,'review',{error:'mismatch'});
      return save(b,'review',{error:code || 'response'});
    }
    const state=T.stateOf(result);
    if (state==='pending') {
      // GetState обычно не возвращает PaymentURL. В этом случае сохраняем
      // проверенную ссылку или причину её отклонения при Init.
      const supplied=result.PaymentURL!=null && result.PaymentURL!=='';
      const {url,error}=inspectPaymentURL(supplied ? result.PaymentURL : b.form_url);
      const priorIssue=!supplied && !url && Object.hasOwn(linkIssues,b.error_code);
      return save(b,state,{id:payment,url,error:priorIssue ? b.error_code : error});
    }
    return save(b,state,{id:payment,error:code || (state==='review' ? 'response' : null)});
  }

  // Уведомление лишь запрашивает сверку. Банк ждёт OK до завершения одностадийной оплаты.
  async function notify(body) {
    if (!ready || !T.verified(body,env) || typeof body.OrderId!=='string' || !T.paymentId(body.PaymentId) ||
        typeof body.Status!=='string' || !body.Status) return false;
    const {rows:[b]}=await db.query('SELECT * FROM tbank_test_bills WHERE number=$1',[body.OrderId]);
    if (!b || !enabled(b) || !T.matches(body,b,auth.key)) return false;
    // Сохраняем только идентификатор, без карточных данных и тела уведомления.
    const {rowCount}=await db.query(`UPDATE tbank_test_bills SET next_check=now(),
      payment_id=coalesce(payment_id,$2)
      WHERE id=$1 AND (payment_id IS NULL OR payment_id=$2)`,[b.id,T.paymentId(body.PaymentId)]);
    return rowCount===1;
  }

  async function tick() {
    if (!ready) return;
    const {rows}=await db.query(`UPDATE tbank_test_bills SET next_check=now()+interval '1 minute'
      WHERE id IN (SELECT id FROM tbank_test_bills WHERE next_check<=now() AND terminal_hash=$1
        ORDER BY next_check LIMIT 5 FOR UPDATE SKIP LOCKED) RETURNING id,expires_at`,[keyHash]);
    for (const b of rows) {
      try { await sync(b.id); }
      catch {
        if (b.expires_at.getTime()+300000<=Date.now()) {
          await db.query(`UPDATE tbank_test_bills SET next_check=NULL,
            state=CASE WHEN state IN ('starting','pending','authorized') THEN 'review' ELSE state END
            WHERE id=$1 AND next_check>now()`,[b.id]);
        }
      }
    }
  }
  return {ready,create,list,detail,sync,notify,tick};
}

module.exports={service};
