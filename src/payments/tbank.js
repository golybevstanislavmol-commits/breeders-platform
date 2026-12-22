const {createHash,timingSafeEqual} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {networkCode,withCertificate,russianRootFingerprint} = require('./bankTransport');
const {paymentURL} = require('./tbankURL');

// https://developer.tbank.ru/eacq/intro/errors/test-cases
// Терминал DEMO работает на общем адресе API. Боевые ключи здесь недопустимы.
function credentials(env) {
  const key=env.TBANK_TEST_TERMINAL_KEY?.trim(), password=env.TBANK_TEST_PASSWORD;
  if (!key || !/^[a-zA-Z0-9_-]{1,60}DEMO$/.test(key) || !password?.trim()) return null;
  return {key,password};
}

// Подписываются простые значения верхнего уровня. Password не передаём в запросе.
function token(data,password) {
  const fields={...data,Password:password};
  const values=Object.keys(fields).filter(k=>k!=='Token' &&
    ['string','number','boolean'].includes(typeof fields[k])).sort().map(k=>fields[k]);
  return createHash('sha256').update(values.join(''),'utf8').digest('hex');
}
function verified(body,env) {
  const auth=credentials(env);
  if (!auth || body?.TerminalKey!==auth.key || typeof body.Token!=='string' ||
      !/^[a-f0-9]{64}$/i.test(body.Token) || Object.hasOwn(body,'Password')) return false;
  return timingSafeEqual(Buffer.from(body.Token,'hex'),Buffer.from(token(body,auth.password),'hex'));
}

// Публичный корень https://gu-st.ru/content/Other/doc/russian_trusted_root_ca.cer
// Подключаем дополнительно только к API Т-Банка, без изменения доверия других клиентов.
let root;
function gateway(env, send) {
  return {async call(method,params) {
    const auth=credentials(env);
    if (!auth || !['Init','GetState','CheckOrder'].includes(method)) throw new Error('Недоступная операция Т-Банка');
    const data={...params,TerminalKey:auth.key};
    if (method==='Init' && (data.PayType!=='O' || data.Recurrent || data.CustomerKey || data.Receipt)) {
      throw new Error('Недоступный сценарий оплаты');
    }
    data.Token=token(data,auth.password);
    const url='https://securepay.tinkoff.ru/v2/'+method;
    const options={
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),
      signal:AbortSignal.timeout(10000),redirect:'error',
    };
    try {
      if (process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0') throw Object.assign(new Error(),{code:'tls'});
      if (send) {
        const r=await send(url,options);
        if (!r.ok || r.redirected) throw Object.assign(new Error(),{code:'http'});
        return await r.json();
      }
      if (!root) {
        try { root=readFileSync(join(__dirname,'russian-trusted-root.pem'),'utf8'); }
        catch { throw Object.assign(new Error(),{code:'tls'}); }
      }
      return await withCertificate(url,options,root,russianRootFingerprint);
    } catch (err) {
      // Не передаём в журнал текст исключения, заголовки или тело ответа.
      const code=err?.code==='http' ? 'http' : err instanceof SyntaxError ? 'response' : networkCode(err,options.signal);
      throw Object.assign(new Error('Нет подтверждённого ответа Т-Банка.'),{code});
    }
  }};
}

const paymentId=v=>(typeof v==='string' || Number.isSafeInteger(v)) && /^[1-9]\d{0,19}$/.test(String(v)) ? String(v) : null;
const errorCode=r=>typeof r?.ErrorCode==='string' || Number.isSafeInteger(r?.ErrorCode)
  ? (/^\d{1,10}$/.test(String(r.ErrorCode)) ? String(r.ErrorCode) : null) : null;
const success=r=>r?.Success===true && errorCode(r)==='0';
function matches(r,bill,key) {
  const id=paymentId(r?.PaymentId);
  return !!id && r.TerminalKey===key && r.OrderId===bill.number &&
    (r.Amount===bill.amount || r.Amount===String(bill.amount)) && (!bill.payment_id || id===bill.payment_id);
}
function stateOf(r) {
  // AUTHORIZED означает блокировку. Списание подтверждает только CONFIRMED.
  if (r?.Status==='REJECTED' && typeof r.Success==='boolean') return 'rejected';
  if (!success(r)) return 'review';
  switch (r.Status) {
    case 'CONFIRMED': return 'paid';
    case 'AUTHORIZED': case 'CONFIRMING': case 'CONFIRM_CHECKING': return 'authorized';
    case 'NEW': case 'FORM_SHOWED': case 'AUTHORIZING': case 'PREAUTHORIZING':
    case '3DS_CHECKING': case '3DS_CHECKED': case 'PAY_CHECKING': case 'AUTH_FAIL': return 'pending';
    case 'DEADLINE_EXPIRED': case 'ATTEMPTS_EXPIRED': return 'expired';
    case 'REVERSED': case 'CANCELED': return 'reversed';
    case 'REFUNDED': return 'refunded';
    case 'PARTIAL_REVERSED': case 'PARTIAL_REFUNDED': return 'partial';
    default: return 'review';
  }
}

module.exports={credentials,token,verified,paymentURL,gateway,paymentId,errorCode,success,matches,stateOf};
