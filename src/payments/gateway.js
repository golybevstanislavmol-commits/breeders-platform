const { billingWrites } = require('../services/v2/iso');
const { networkCode, readJson, withCertificate, russianRootFingerprint } = require('./bankTransport');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

// Учебные операции всегда остаются на тестовом хосте.
const origin = 'https://ecomtest.sberbank.ru';
const paths = {
  register: 'v1/register.do',
  getOrderStatusExtended: 'v1/getOrderStatusExtended.do',
  decline: 'v1/decline.do',
  reverse: 'v1/reverse.do',
  refund: 'v1/refund.do',
  autoRefund: 'v1/autoRefund',
  doReceipt: 'ofd/v1/doReceipt',
  getReceiptStatus: 'ofd/v1/getReceiptStatus',
  retryReceipt: 'ofd/v1/retryReceipt',
};

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const uuid = value => typeof value === 'string' &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const validAmount = n => Number.isSafeInteger(n) && n >= 0 && n <= 999999999999;
const success = code => code === 0 || code === '0';

function configured(env = process.env) {
  return [env.SBER_TEST_USERNAME, env.SBER_TEST_PASSWORD].every(s => typeof s === 'string' && !!s.trim());
}

function validForm(value, orderId) {
  if (!uuid(orderId) || typeof value !== 'string' || !value.startsWith(origin + '/pp/') ||
      /[\s\\\x00-\x1f\x7f]/.test(value)) return false;
  try {
    const url = new URL(value);
    const ids = url.searchParams.getAll('orderId');
    return url.origin === origin && !url.username && !url.password &&
      url.pathname.startsWith('/pp/') && ids.length === 1 && ids[0] === orderId;
  } catch {
    return false;
  }
}

function failure(code = 'unknown', reason = code) {
  // Тексты ошибок банка и fetch могут содержать платёжные данные и пароль.
  return Object.assign(new Error('Не удалось подтвердить результат запроса к Сберу.'), { code, reason });
}

// Ошибка 5 также приходит при отказе в доступе и неверных параметрах.
// Разрешение на повтор даёт только однозначный ответ на запрос по номеру.
function bankReason(operation, data, result) {
  if (String(result.errorCode) === '5' && typeof result.errorMessage === 'string') {
    const message = result.errorMessage.trim();
    if (operation === 'getOrderStatusExtended' && data.orderNumber && !data.orderId &&
        /^Заказ не найден\.?$/i.test(message) &&
        // Рабочий шлюз добавляет пустой attributes. В непустом может быть mdOrder.
        Object.keys(result).every(key => ['errorCode','errorMessage'].includes(key) ||
          (key === 'attributes' && Array.isArray(result.attributes) && result.attributes.length === 0)))
      return 'order_not_found';
    if (/^Доступ запрещен\.?$/i.test(message)) return 'access_denied';
  }
  return 'bank_rejected';
}

// Не переносим в журнал произвольные поля исключений, номера карт, URL или тексты ответов.
function diagnostic(err) {
  const code = typeof err?.code === 'string' && /^(?:[1-9]\d{0,3}|timeout|tls)$/.test(err.code) ? err.code : 'unknown';
  const reason = typeof err?.reason === 'string' &&
    /^(?:http_[1-5]\d\d|invalid_json|invalid_response|invalid_form|invalid_id|number_mismatch|order_not_found|bank_rejected|access_denied|network|timeout|tls)$/.test(err.reason)
    ? err.reason : 'unknown';
  return {code,reason};
}

function createGateway(env = process.env, request = fetch) {
  return gateway({origin,paths,request,validForm,username:env.SBER_TEST_USERNAME,
    password:env.SBER_TEST_PASSWORD,ca:env.SBER_TEST_CA_PEM});
}

// Только формы, которые вернул шлюз по HTTPS при регистрации платежа.
function liveForm(value, id) {
  return uuid(id) && (value === 'https://payeko.ru/new/pay_ru?orderId=' + id ||
    value === 'https://epay.sberbank.ru/pp/pay_ru?orderId=' + id);
}

function createOrderGateway(env=process.env,request=fetch) {
  // Рабочее соединение не зависит от переменных тестового банка.
  const ca=env.SBER_PROD_CA_PEM?.trim();
  const allowed = { getOrderStatusExtended: paths.getOrderStatusExtended };
  if (billingWrites(env)) {
    allowed.register = paths.register;
    allowed.decline = paths.decline;
  }
  return gateway({origin:'https://epay.sberbank.ru',request,validForm:liveForm,ca,production:true,
    username:env.SBER_PROD_USERNAME,password:env.SBER_PROD_PASSWORD,paths:allowed});
}

function gateway({origin,paths,request,validForm,username,password,ca,production=false}) {
  async function call(operation, data) {
    if (!username?.trim() || !password?.trim() || typeof operation !== 'string' || !Object.hasOwn(paths, operation) ||
        !object(data) || (data.orderId != null && !uuid(data.orderId))) throw failure();
    const path = paths[operation], url = origin + '/ecomm/gw/partner/api/' + path;
    const signal = AbortSignal.timeout(10000);
    let result;
    try {
      // Шлюз запрещает null. Не отправляем запрос повторно при потере ответа.
      const body = JSON.stringify({ ...data, userName: username, password },
        function (key, value) {
          if (Array.isArray(this) && value == null) throw failure();
          return value === null ? undefined : value;
        });
      const options = {
        method: 'POST', redirect: 'error', signal,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body,
      };
      if (request === fetch && (production || ca?.trim())) {
        const root = ca || readFileSync(join(__dirname,'russian-trusted-root.pem'),'utf8');
        result = await withCertificate(url, options, root, ca ? undefined : russianRootFingerprint);
      } else {
        if (request === fetch && process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw failure('tls');
        const res = await request(url, options);
        if (!res.ok || res.redirected || res.status !== 200) throw Object.assign(new Error(),{code:'http',status:res.status});
        result = res.body ? await readJson(res.body) : await res.json();
      }
    } catch (e) {
      if (e?.code === 'http' && Number.isInteger(e.status) && e.status>=100 && e.status<600)
        throw failure('unknown','http_'+e.status);
      if (e instanceof SyntaxError) throw failure('unknown','invalid_json');
      const code = networkCode(e, signal);
      throw failure(code,code==='unknown'?'network':code);
    }

    if (!object(result)) throw failure('unknown','invalid_response');
    if (Object.hasOwn(result, 'errorCode') && !success(result.errorCode)) {
      const code = result.errorCode;
      if ((typeof code === 'string' || Number.isInteger(code)) && /^[1-9]\d{0,3}$/.test(String(code))) {
        throw failure(String(code),bankReason(operation,data,result));
      }
      throw failure('unknown','invalid_response');
    }
    // У API кассы успешный ответ без errorCode. Состояние конкретного чека
    // проверяет вызывающий код, успешный HTTP-ответ его не гарантирует.
    if (result.success === false || (path.startsWith('v1/') && !success(result.errorCode))) throw failure('unknown','invalid_response');
    if (operation === 'getReceiptStatus' && !Array.isArray(result.receipts) ||
        operation === 'retryReceipt' && !Array.isArray(result.retryResult) ||
        operation === 'doReceipt' && !uuid(result.orderId)) throw failure();
    if (result.orderId !== undefined && (!uuid(result.orderId) || (data.orderId && data.orderId !== result.orderId))) throw failure('unknown','invalid_id');
    if (result.orderNumber !== undefined && data.orderNumber && data.orderNumber !== result.orderNumber) throw failure('unknown','number_mismatch');
    if (operation === 'register' && !uuid(result.orderId)) throw failure('unknown','invalid_id');
    if (operation === 'register' && !validForm(result.formUrl, result.orderId)) throw failure('unknown','invalid_form');
    return result;
  }
  return { call };
}

// В примере getOrderStatusExtended у Сбера идентификатор шлюза находится
// в attributes, хотя callback присылает его как mdOrder в корне объекта.
function checkedId(response, expected) {
  const ids = [];
  for (const key of ['orderId', 'mdOrder']) if (Object.hasOwn(response, key)) ids.push(response[key]);
  if (response.attributes !== undefined) {
    if (!Array.isArray(response.attributes)) return null;
    for (const item of response.attributes) if (item?.name === 'mdOrder') ids.push(item.value);
  }
  // При запросе по orderNumber после потери ответа register нужен ID банка.
  const id = expected || ids[0];
  return uuid(id) && ids.every(v => v === id) ? id : null;
}

function inspectStatus(response, expected) {
  const review = { state: 'review', cash: 0, bonus: 0, refunded: 0 };
  if (!object(response) || !object(expected) || !success(response.errorCode) || response.success === false) return review;
  const { amount, orderNumber } = expected;
  if (!validAmount(amount) || !amount || amount !== response.amount ||
      typeof orderNumber !== 'string' || !orderNumber.trim() || orderNumber.length > 36 ||
      response.orderNumber !== orderNumber || !['643', 643].includes(response.currency)) return review;
  const id = checkedId(response, expected.orderId);
  if (!id) return review;
  const base = expected.orderId ? {} : { orderId: id };
  const { orderStatus, actionCode, paymentAmountInfo: info, loyaltyOperations = [] } = response;
  if (info !== undefined && !object(info)) return review;
  if (info?.approvedAmount !== undefined && (!validAmount(info.approvedAmount) || info.approvedAmount > amount)) return review;
  if (info?.reversedAmount !== undefined && info.reversedAmount !== 0 &&
      !(orderStatus === 3 && info.reversedAmount === amount)) return review;
  // Не считаем разницу между суммой заказа и списанием скидкой СберСпасибо.
  // До сверки формата на стенде допускаем только явную разбивку в копейках.
  if (!Array.isArray(loyaltyOperations) || loyaltyOperations.length > 1) return review;
  const loyalty = loyaltyOperations[0];
  if (loyaltyOperations.length && (loyalty?.serviceName !== 'sbrf_spasibo' ||
      !validAmount(loyalty.depositedAmount) || !validAmount(loyalty.refundedAmount))) return review;
  for (const entry of [response, info]) {
    if (entry && Object.keys(entry).some(k => /bonus|loyalty|spasibo/i.test(k) &&
        !(entry === response && k === 'loyaltyOperations'))) return review;
  }
  const bonus = loyalty ? loyalty.depositedAmount : 0;
  const bonusBack = loyalty ? loyalty.refundedAmount : 0;
  const state = info?.paymentState;
  if (orderStatus !== 2 && orderStatus !== 4) {
    // У ожидающего заказа блок суммы может отсутствовать. Любой признак
    // списания требует сверки перед новой попыткой или отменой.
    if (bonus || bonusBack || (info && ['depositedAmount', 'refundedAmount'].some(k =>
      info[k] !== undefined && info[k] !== 0))) return review;
    const empty = name => ({ ...base, state: name, cash: 0, bonus: 0, refunded: 0 });
    if (orderStatus === 3 && [undefined, 'REVERSED'].includes(state)) return empty('reversed');
    if (orderStatus === 6 && [undefined, 'DECLINED', 'EXPIRED'].includes(state)) return empty('expired');
    if ([0, 1, 5].includes(orderStatus) && [undefined, 'CREATED', 'REGISTERED', 'APPROVED', 'PENDING'].includes(state)) {
      return empty('pending');
    }
    return review;
  }

  const cash = info?.depositedAmount, cashBack = info?.refundedAmount;
  if (actionCode !== 0 || !validAmount(cash) || !validAmount(cashBack) ||
      cash + bonus !== amount || cashBack > cash || bonusBack > bonus ||
      (info.approvedAmount !== undefined && info.approvedAmount < cash)) return review;
  const refunded = cashBack + bonusBack;
  const result = { ...base, cash, bonus, refunded };
  if (orderStatus === 2 && state === 'DEPOSITED' && !refunded) return { ...result, state: 'paid' };
  if (orderStatus === 4 && state === 'REFUNDED' && refunded === amount) return { ...result, state: 'refunded' };
  if (refunded > 0 && refunded < amount &&
      [orderStatus === 2 ? 'DEPOSITED' : 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(state)) {
    return { ...result, state: 'partial' };
  }
  return review;
}

// Для уточнения схемы тестового ответа. Только известные имена, без значений,
// платёжных реквизитов и произвольных ключей, поступивших от банка.
const visibleFields = new Set([
  'orderId', 'mdOrder', 'orderNumber', 'attributes', 'orderStatus', 'actionCode', 'currency', 'amount',
  'paymentAmountInfo', 'paymentState', 'approvedAmount', 'depositedAmount', 'refundedAmount', 'reversedAmount',
  'loyaltyInfo', 'loyaltyOperations', 'loyaltyAmount', 'loyaltyAmountInfo', 'bonusAmount', 'bonusBalance',
  'bonusAmountInfo', 'bonusOperations', 'compositeAmount', 'serviceName', 'bonus', 'bonuses', 'discountAmount',
  'approvedBonusAmount', 'depositedBonusAmount', 'refundedBonusAmount', 'operations', 'type', 'state', 'status',
]);
function statusShape(response) {
  const fields = new Set();
  function collect(obj, prefix = '', depth = 0) {
    if (depth > 4 || !object(obj)) return;
    for (const [key, value] of Object.entries(obj)) {
      if (!visibleFields.has(key)) continue;
      const path = prefix + key + (Array.isArray(value) ? '[]' : '');
      fields.add(path);
      for (const item of Array.isArray(value) ? value : [value]) collect(item, path + '.', depth + 1);
    }
  }
  collect(response);
  return [...fields].sort();
}

module.exports = { createGateway, configured, inspectStatus, statusShape, validForm, createOrderGateway, liveForm, diagnostic };
