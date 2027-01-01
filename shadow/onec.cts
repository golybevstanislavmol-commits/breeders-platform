'use strict';
import type { Credentials, ODataRow as Row, Reader } from './onecRead.cts';
import type { Delivery, FieldReads, Inventory } from './replay/fieldReads.cts';
import type { Order } from './replay/archiveReview.cts';

// No dependency on the application's exchange queue or its write-capable gateway.
// Accept only typed GUIDs from an existing order link or imported archive row.
const onecRead:import('./onecRead.cts').Module = require('./onecRead.cts');

const ORDERS = 'Document_ЗаказКлиента';
const INVOICES = 'Document_СчетНаОплатуКлиенту';
const HEADER = 'Ref_Key,DataVersion,Number,Date,Posted,DeletionMark,СуммаДокумента';
const MAX_BYTES = 2 * 1024 * 1024;
const ZERO = '00000000-0000-0000-0000-000000000000';

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('onec_data');
}

function guid(value:unknown):string;
function guid(value:unknown,optional:boolean):string|null;
function guid(value:unknown,optional=false) {
  if (optional && (value == null || value === '' || value === ZERO)) return null;
  check(typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) && value !== ZERO);
  return value.toLowerCase();
}

function text(value: unknown, empty = false) {
  check(typeof value === 'string' && (empty || value.trim()) && value.length <= 128 && !/[\x00-\x1f]/.test(value));
  return value;
}

function flag(value: unknown) {
  check(typeof value === 'boolean');
  return value;
}

function date(raw:unknown) {
  const value=text(raw);
  check(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?$/.test(value) &&
    Number.isFinite(Date.parse(value)));
  return value;
}

function decimal(value: unknown, money = false) {
  check(typeof value === 'string' || typeof value === 'number');
  const match = /^(\d{1,12})(?:\.(\d{1,6}))?$/.exec(String(value));
  check(match);
  if (!money) return Number(value);
  const fraction = match[2] || '';
  check(!/[1-9]/.test(fraction.slice(2)));
  return Number(match[1]) * 100 + Number(fraction.slice(0, 2).padEnd(2, '0'));
}

function header(row: Row) {
  return {
    ref: guid(row.Ref_Key), version: text(row.DataVersion), number: text(row.Number, true),
    date: date(row.Date), posted: flag(row.Posted), deleted: flag(row.DeletionMark),
    totalCents: decimal(row.СуммаДокумента, true)
  };
}

function item(row: Row) {
  const line = decimal(row.LineNumber);
  check(Number.isInteger(line) && line > 0);
  return {
    line, product: guid(row.Номенклатура_Key), pack: guid(row.Упаковка_Key, true),
    variant: guid(row.Характеристика_Key, true), warehouse: guid(row.Склад_Key, true),
    series: guid(row.Серия_Key, true), quantity: decimal(row.Количество), packs: decimal(row.КоличествоУпаковок),
    amountCents: decimal(row.Сумма, true), cancelled: flag(row.Отменено)
  };
}

type ReadOrder=ReturnType<typeof header>&{
  status:string;
  shippingDate:string|null;
  items:ReturnType<typeof item>[];
  invoices:(ReturnType<typeof header>&{annulled:boolean})[];
  diagnostic?:import('./invoice.cts').Report;
};

function createOnec({ url, user, password }:Credentials={}) {
  let get:Reader;
  try {
    get = onecRead.reader({url,user,password},{source:'documents',check,maxBytes:MAX_BYTES});
  } catch {
    throw new Error('onec_config');
  }

  function requests(){
    const signal = AbortSignal.timeout(18000);
    return (entity: string, fields: string, filter: string, limit: number) => get({entity,fields,filter,top:limit+1,limit,signal,
      onStatus:(status: number)=>{if([401,403,429].includes(status))throw Error('onec_pause')}});
  }
  async function read(ref: string,{inspect=false}: { inspect?: boolean }={}):Promise<ReadOrder> {
    try {
      const id = guid(ref),get=requests();
      const orders = await get(ORDERS, HEADER + ',Статус,ДатаОтгрузки,Товары', "Ref_Key eq guid'" + id + "'", 1);
      const order = orders[0]!;
      check(orders.length === 1 && guid(order.Ref_Key) === id && Array.isArray(order.Товары) &&
        order.Товары.length <= 2000 && !order['Товары@odata.nextLink'] && !order['Товары@odata.nextLinkUrl']);
      const document = {
        ...header(order), status: text(order.Статус, true),
        shippingDate: order.ДатаОтгрузки == null ? null : date(order.ДатаОтгрузки),
        items: (order.Товары as Row[]).map(item).sort((a,b) => a.line - b.line)
      };
      check(new Set(document.items.map(i => i.line)).size === document.items.length);
      const bills = await get(INVOICES, HEADER + ',ДокументОснование,ДокументОснование_Type,Аннулирован',
        "ДокументОснование eq cast(guid'" + id + "', '" + ORDERS + "')", 32);
      const invoices = bills.map((bill: Row) => {
        check(guid(bill.ДокументОснование) === id && bill.ДокументОснование_Type === 'StandardODATA.' + ORDERS);
        return { ...header(bill), annulled: flag(bill.Аннулирован) };
      }).sort((a,b) => a.ref.localeCompare(b.ref));
      check(new Set(invoices.map(b => b.ref)).size === invoices.length);
      if(inspect){
        const diagnostic=await (require('./invoice.cts') as import('./invoice.cts').Module).inspectInvoice(get,document,invoices,{sales:true});
        if(diagnostic)return {...document,invoices,diagnostic};
      }
      return { ...document, invoices };
    } catch (cause) {
      if((cause as Error).message==='onec_pause')throw Error('onec_pause');
      // Node URL, socket, XML/JSON and TLS errors can contain credentials or customer data.
      throw new Error('onec_read');
    }
  }
  const fields=():FieldReads=>require('./replay/fieldReads.cts');
  read.delivery=(sample:Delivery[])=>fields().delivery(requests(),sample);
  read.stock=(sample:Inventory[])=>fields().stock(requests(),sample);
  read.directory=(warehouses: Row)=>{
    const get=requests();
    // Only the two fixed catalogues used by V1. No order or recipient lookup.
    return require('../src/onec/orderRouting').load((entity: string,fields: string[],filter: string,limit: number)=>{
      check(['Catalog_СтруктураПредприятия','Catalog_Склады'].includes(entity)&&limit<=501);
      return get(entity,fields.join(','),filter,limit);
    },warehouses);
  };
  read.movements=(orders:import('./movements.cts').Input[])=>(require('./movements.cts') as import('./movements.cts').Module).movements(requests(),orders);
  read.prices=(orders: Order[])=>require('./replay/priceHistory.cts').inspectPrices(requests(),orders);
  return read;
}

const api={createOnec};
export type Module=typeof api;
module.exports=api;
