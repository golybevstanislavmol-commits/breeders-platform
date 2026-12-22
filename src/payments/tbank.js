const {createHash,timingSafeEqual} = require('node:crypto');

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

function paymentURL(value) {
  if (typeof value!=='string' || value.length>2048 || /[\s\\]/.test(value)) return null;
  try {
    const url=new URL(value);
    if (url.protocol!=='https:' || url.username || url.password || url.port || url.hash) return null;
    if (['pay.tbank.ru','pay.tinkoff.ru'].includes(url.hostname) &&
        /^\/new\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname)) return url.href;
    if (['securepay.tinkoff.ru','securepay.tbank.ru'].includes(url.hostname) &&
        /^\/rest\/Authorize\/[a-zA-Z0-9_-]+\/?$/.test(url.pathname)) return url.href;
  } catch {}
  return null;
}

function gateway(env, send=fetch) {
  return {async call(method,params) {
    const auth=credentials(env);
    if (!auth || !['Init','GetState','CheckOrder'].includes(method)) throw new Error('Недоступная операция Т-Банка');
    if (send===fetch && process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0') throw new Error('Не настроена проверка сертификата банка');
    const data={...params,TerminalKey:auth.key};
    if (method==='Init' && (data.PayType!=='O' || data.Recurrent || data.CustomerKey || data.Receipt)) {
      throw new Error('Недоступный сценарий оплаты');
    }
    data.Token=token(data,auth.password);
    const r=await send('https://securepay.tinkoff.ru/v2/'+method,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),
      signal:AbortSignal.timeout(10000),redirect:'error',
    });
    if (!r.ok) throw new Error('Нет ответа от банка');
    return r.json();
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
