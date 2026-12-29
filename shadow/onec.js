'use strict';

// No dependency on the application's exchange queue or its write-capable gateway.
// Accept only typed GUIDs from an existing order link or imported archive row.
const https = require('node:https');

const ORDERS = 'Document_ЗаказКлиента';
const INVOICES = 'Document_СчетНаОплатуКлиенту';
const HEADER = 'Ref_Key,DataVersion,Number,Date,Posted,DeletionMark,СуммаДокумента';
const MAX_BYTES = 2 * 1024 * 1024;
const ZERO = '00000000-0000-0000-0000-000000000000';

function check(ok) {
  if (!ok) throw new Error('onec_data');
}

function guid(value, optional = false) {
  if (optional && (value == null || value === '' || value === ZERO)) return null;
  check(typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) && value !== ZERO);
  return value.toLowerCase();
}

function text(value, empty = false) {
  check(typeof value === 'string' && (empty || value.trim()) && value.length <= 128 && !/[\x00-\x1f]/.test(value));
  return value;
}

function flag(value) {
  check(typeof value === 'boolean');
  return value;
}

function date(value) {
  check(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?$/.test(text(value)) &&
    Number.isFinite(Date.parse(value)));
  return value;
}

function decimal(value, money = false) {
  check(typeof value === 'string' || typeof value === 'number');
  const match = /^(\d{1,12})(?:\.(\d{1,6}))?$/.exec(String(value));
  check(match);
  if (!money) return Number(value);
  const fraction = match[2] || '';
  check(!/[1-9]/.test(fraction.slice(2)));
  return Number(match[1]) * 100 + Number(fraction.slice(0, 2).padEnd(2, '0'));
}

function header(row) {
  return {
    ref: guid(row.Ref_Key), version: text(row.DataVersion), number: text(row.Number, true),
    date: date(row.Date), posted: flag(row.Posted), deleted: flag(row.DeletionMark),
    totalCents: decimal(row.СуммаДокумента, true)
  };
}

function item(row) {
  const line = decimal(row.LineNumber);
  check(Number.isInteger(line) && line > 0);
  return {
    line, product: guid(row.Номенклатура_Key), pack: guid(row.Упаковка_Key, true),
    variant: guid(row.Характеристика_Key, true), warehouse: guid(row.Склад_Key, true),
    series: guid(row.Серия_Key, true), quantity: decimal(row.Количество), packs: decimal(row.КоличествоУпаковок),
    amountCents: decimal(row.Сумма, true), cancelled: flag(row.Отменено)
  };
}

async function rows(target, authorization, limit, signal) {
  // https.get never follows redirects or sends a request body. Neither continuation
  // links nor any URL returned by 1C is used as a request target.
  const res = await new Promise((resolve, reject) => {
    https.get(target, {
      method: 'GET', rejectUnauthorized: true, signal,
      headers: { Authorization: authorization, Accept: 'application/json', 'Accept-Encoding': 'identity' }
    }, resolve).once('error', reject);
  });
  try {
    if([401,403,429].includes(res.statusCode))throw Error('onec_pause');
    check(res.statusCode === 200 && /^application\/json(?:\s*;|$)/i.test(res.headers['content-type']));
    check(!res.headers['content-length'] || Number(res.headers['content-length']) <= MAX_BYTES);
    const chunks = [];
    let bytes = 0;
    for await (const chunk of res) {
      bytes += chunk.length;
      check(bytes <= MAX_BYTES);
      chunks.push(chunk);
    }
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    const result = data.value ?? data.d?.results;
    check(Array.isArray(result) && result.length <= limit &&
      !data['odata.nextLink'] && !data['@odata.nextLink'] && !data.d?.__next);
    const count = data['odata.count'] ?? data['@odata.count'] ?? data.d?.__count;
    check(count == null || String(result.length) === String(count));
    return result;
  } finally {
    res.destroy();
  }
}

function createOnec({ url, user, password } = {}) {
  let root;
  try {
    check([url, user, password].every(v => typeof v === 'string' && v.trim() && !/[\x00-\x1f]/.test(v)));
    check(!user.includes(':') && !/[?#\\]/.test(url));
    root = new URL(url);
    check(root.protocol === 'https:' && root.hostname && !root.username && !root.password);
    root.pathname = root.pathname.replace(/\/+$/, '').replace(/\/\$metadata$/i, '') + '/';
  } catch {
    throw new Error('onec_config');
  }
  const authorization = 'Basic ' + Buffer.from(user + ':' + password, 'utf8').toString('base64');

  function requests(){
    const signal = AbortSignal.timeout(18000);
    return (entity, select, filter, limit) => {
        const target = new URL(entity, root);
        target.search = '?$format=json&$top=' + (limit + 1) + '&$select=' + select +
          '&$filter=' + encodeURIComponent(filter);
        return rows(target, authorization, limit, signal);
    };
  }
  async function read(ref,{inspect=false}={}) {
    try {
      const id = guid(ref),get=requests();
      const orders = await get(ORDERS, HEADER + ',Статус,ДатаОтгрузки,Товары', "Ref_Key eq guid'" + id + "'", 1);
      const order = orders[0];
      check(orders.length === 1 && guid(order.Ref_Key) === id && Array.isArray(order.Товары) &&
        order.Товары.length <= 2000 && !order['Товары@odata.nextLink'] && !order['Товары@odata.nextLinkUrl']);
      const document = {
        ...header(order), status: text(order.Статус, true),
        shippingDate: order.ДатаОтгрузки == null ? null : date(order.ДатаОтгрузки),
        items: order.Товары.map(item).sort((a, b) => a.line - b.line)
      };
      check(new Set(document.items.map(i => i.line)).size === document.items.length);
      const bills = await get(INVOICES, HEADER + ',ДокументОснование,ДокументОснование_Type,Аннулирован',
        "ДокументОснование eq cast(guid'" + id + "', '" + ORDERS + "')", 32);
      const invoices = bills.map(bill => {
        check(guid(bill.ДокументОснование) === id && bill.ДокументОснование_Type === 'StandardODATA.' + ORDERS);
        return { ...header(bill), annulled: flag(bill.Аннулирован) };
      }).sort((a, b) => a.ref.localeCompare(b.ref));
      check(new Set(invoices.map(b => b.ref)).size === invoices.length);
      if(inspect){
        const diagnostic=await require('./invoice').inspectInvoice(get,document,invoices,{sales:true});
        if(diagnostic)return {...document,invoices,diagnostic};
      }
      return { ...document, invoices };
    } catch (error) {
      if(error.message==='onec_pause')throw Error('onec_pause');
      // Node URL, socket, XML/JSON and TLS errors can contain credentials or customer data.
      throw new Error('onec_read');
    }
  }
  for(const type of ['delivery','stock'])read[type]=sample=>require('./replay/fieldReads')[type](requests(),sample);
  read.directory=warehouses=>{
    const get=requests();
    // Only the two fixed catalogues used by V1. No order or recipient lookup.
    return require('../src/onec/orderRouting').load((entity,fields,filter,limit)=>{
      check(['Catalog_СтруктураПредприятия','Catalog_Склады'].includes(entity)&&limit<=501);
      return get(entity,fields.join(','),filter,limit);
    },warehouses);
  };
  read.movements=orders=>require('./movements').movements(requests(),orders);
  read.prices=orders=>require('./replay/priceHistory').inspectPrices(requests(),orders);
  return read;
}

module.exports = { createOnec };
