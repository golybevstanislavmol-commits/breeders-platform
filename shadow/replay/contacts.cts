'use strict';
import type {Context, Result, Results, Row} from './types.cts';

const {currentBalance}: import('./evidence.cts').Evidence=require('./evidence.cts');
const assert: typeof import('node:assert/strict')=require('node:assert/strict');
const {msg, msgContent, sku, skuStock}: import('./rules.cts').Rules=require('./rules.cts');
const {amounts}: typeof import('../amount.mts')=require('../amount.mts');

// Observed marks an input from this order, never a receipt from a provider.
// Only counts and booleans leave this module. No customer strings enter templates.
function probe(results: Results, key: string) {
  const state: Result = results[key] = {checks: 0, observed: false, conflict: false};
  return {
    fact(conflict = false) {
      state.observed = true;
      if (conflict) state.conflict = true;
    },
    check(ok: unknown) {
      assert.ok(ok, key);
      state.checks++;
    },
    async rejects(promise: Promise<unknown>, reason: Record<string, number>) {
      await assert.rejects(promise, reason, key);
      state.checks++;
    }
  };
}
const lower = (v: unknown) => typeof v === 'string' ? v.toLowerCase() : '';
const linked = (row: Row) => !!(row.ut?.ref && lower(row.related?.ut?.ref) === lower(row.ut.ref) &&
  row.ut.posted === true && row.ut.deleted === false && !row.failed);
const positive = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
const array = <T extends object>(a: T[] | undefined): T[] => Array.isArray(a) ? a.filter(x => x && typeof x === 'object') : [];
const guid = (n: number) => '00000000-0000-0000-0000-' + String(n).padStart(12,'0');
const zero = guid(0), item = guid(1), small = guid(2), box = guid(3), wh = guid(4), lot = guid(5);
const cfg = {owner: guid(6), breeder: guid(7)};
const product = (id: number, pack: string, units: number) => ({
  id, onec_ref: item, onec_pack: pack, onec_variant: zero, onec_units: units
});

async function prices(row: Row, ctx: Context, p: ReturnType<typeof probe>) {
  const raw = array(row.order.items);
  const kind = row.order.details?.kind ?? '';
  const grouped = ['owner', 'breeder'].includes(kind) && Number(row.order.details?.version) === 2;
  let price;
  for (const line of raw) {
    const amount = line.price == null ? NaN : Math.round(Number(line.price) * 100);
    if (grouped && line.unit != null && Number.isSafeInteger(line.unit) && Number.isSafeInteger(amount)) {
      const chosen = await sku.price({}, {group:kind, [kind+'Price']:line.unit});
      p.check(chosen.purchasable === (line.unit > 0 && line.unit < 1e14));
      p.fact(amount !== line.unit || !chosen.purchasable ||
        (positive(line.qty) && Number.isSafeInteger(line.gross) && line.gross !== line.qty * line.unit));
    }
    if (positive(amount) && amount < 1e9) price ??= amount;
  }
  if (!price) {
    const line = ctx.order.items.find(x => positive(x.qty) && positive(x.cash));
    if (line) price = Math.round(line.cash / line.qty);
  }
  if (!positive(price)) return;
  // Quote conversion multiplies by six in fractional currency. At very high
  // amounts retain the integer test and skip the decimal conversion probe.
  if (price >= 1e9) {
    p.check(!(await sku.price({}, {group:'owner', ownerPrice:0, breederPrice:price})).purchasable);
    return;
  }
  // These type IDs and the neighbouring quote are controls, not a live price list.
  const products = [product(1,small,1), product(2,box,6)];
  const quote = (type: string, pack: string, n: number) => ({
    Номенклатура_Key:item, ВидЦены_Key:type, Цена:n/100, Period:'2020-01-01T00:00:00Z',
    ХарактеристикаЦО_Key:zero, УпаковкаЦО_Key:pack, Упаковка_Key:pack
  });
  const source = [quote(cfg.owner,small,price),quote(cfg.breeder,zero,price+1)];
  const records = await sku.priceRecords(cfg, source, products, []);
  const pick = (id: number,kind: keyof typeof cfg) => records.find(r => r.id === id && r.kind === cfg[kind])?.cents;
  p.check(pick(1,'owner') === price && pick(1,'breeder') === price+1);
  p.check(pick(2,'owner') === undefined && pick(2,'breeder') === (price+1)*6);
  for (const n of [null, 0]) {
    p.check(!(await sku.price({}, {group:'owner', ownerPrice:n, breederPrice:price})).purchasable);
    p.check(!(await sku.price({}, {group:'breeder', breederPrice:n, ownerPrice:price})).purchasable);
  }
  await p.rejects(sku.priceRecords(cfg,[...source,quote(cfg.owner,small,price+1)],products,[]),{skuStatus:422});
}

async function stock(row: Row, ctx: Context, p: ReturnType<typeof probe>) {
  for (const line of array(row.order.items)) {
    const choices = array(line.seriesChoice);
    if (!positive(line.qty) || !choices.length || !choices.every(c => c.id && positive(c.packs))) continue;
    p.fact(new Set(choices.map(c => String(c.id).toLowerCase())).size !== choices.length ||
      choices.reduce((n,c) => n+c.packs, 0) !== line.qty);
  }
  // Use a posted line's actual package dimensions if available. A sale alone
  // cannot establish free inventory, so the three balance registers are probes.
  const lines = linked(row) ? array(row.ut!.items) : [];
  const source = array(row.order.items).find(l => l.ref && l.packRef && positive(l.units) && l.units <= 1e6 && positive(l.qty));
  // Use the catalogue coefficient only to scale a boundary test when the
  // order has no usable posted quantity. It is not evidence about the sale.
  const pack = lines.find(l => !l.cancelled && l.pack && l.product && positive(l.packs) &&
    positive(l.quantity/l.packs) && l.quantity/l.packs <= 1e6 &&
    (!source || lower(l.product) === lower(source.ref) && lower(l.pack) === lower(source.packRef) &&
      (lower(l.variant)||zero) === (lower(source.variantRef)||zero)));
  if (pack) p.fact();
  const count = pack?.packs ?? source?.qty ?? ctx.order.items.find(l=>positive(l.qty))?.qty;
  if (!positive(count)) return;
  const factor = pack && pack.quantity > pack.packs ? pack.quantity/pack.packs :
    source?.units && source.units > 1 ? source.units : 6;
  const units = count*factor + factor-1;
  if (units > 2147483647) return;
  const products = [product(1,small,1), product(2,box,factor)];
  const base = {Номенклатура_Key:item, Характеристика_Key:zero, Назначение_Key:zero};
  const physical = {...base, Склад_Key:wh, Серия_Key:lot, КОтгрузкеBalance:0};
  const registers = [
    [{...physical, ВНаличииBalance:units}],
    [{...physical, ВРезервеBalance:0}],
    [{...base, Склад:wh, ВНаличииBalance:units, РезервироватьНаСкладеBalance:0,
      ЗаблокированоВНаличииBalance:0, ПоступитBalance:0}]
  ];
  const calculate = (parts: typeof registers) => skuStock.calculate({
    warehouses:[wh], series:[{id:lot,expiry:'2030-12-31'}], registers:parts
  }, products, false, [wh]);
  const snapshot = await calculate(registers);
  p.check(snapshot.length === 1 && snapshot[0]!.available === units);
  await p.rejects(calculate(registers.slice(0,2)),{skuStatus:422});
  await p.rejects(calculate([registers[0]!,[],registers[2]!]),{skuStatus:422});
  const sample = (day: string) => skuStock.sample(products,snapshot,day);
  const before = sample('2030-12-30');
  p.check(before.length === 2 && before[0]!.qty === units && before[1]!.qty === count);
  p.check(sample('2031-01-01').every(x=>x.qty === 0));
}

function phone(value: unknown) {
  if (typeof value !== 'string') return null;
  const digits = value.replace(/\D/g,'');
  return /^(?:[78])?\d{10}$/.test(digits) ? digits.slice(-10) : null;
}
const money = new Intl.NumberFormat('ru-RU');
const rub = (n: number) => money.format(n/100)+' ₽';
const logisticsOnly = (text: string) => !/(?:₽|\/p\/|https?:|@|оплат|балл|PRIVATE)/i.test(text);
function notices(row: Row, ctx: Context, results: Results) {
  const details = row.order.details || {};
  const method = ctx.order.details.method;
  const date = typeof details.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(details.date) ? details.date : null;
  const items = ctx.order.items.map((l,i) => ({
    name:'Товар '+(i+1), pack:'уп.', qty:l.qty, gross:l.cash, unit:Math.round(l.cash/l.qty)
  }));
  const o = {id:'trial', total:ctx.total/100, points_used:0, items,
    manager_note:'PRIVATE', details:{method,date,address:'Пункт',payment:'online',
      feeCents:ctx.fee,gross:ctx.goods,discount:0}};
  const paid = row.related?.ut_payment;
  const eligible = currentBalance(row) && !!paid && ['paid','partial','unpaid','extra'].includes(paid.state) &&
    Number(paid.total) === ctx.total && Number(paid.total) === Number(paid.paid)+Number(paid.due);
  const due = eligible ? Math.max(0,Number(paid.due)) : ctx.total;
  const shipment = row.related?.ut?.shipment;
  const stage = !row.failed && !shipment?.uncertain && (shipment?.stage ?? row.order.warehouse_status);
  const accepted = linked(row);
  const contact = {id:1,email:'trial@example.invalid',sandbox_tg:true};
  const verified = {...contact,email_verified_at:true,repeat_email:true,marketing_tg:true};
  const a = probe(results,'MSG-01');
  // The presence of an address in a copied order cannot verify that address.
  const saved = row.related?.buyer?.email ? {email:contact.email} : {};
  a.check(!msg.destinations(saved,'accepted').email);
  a.check(!msg.preferences({},{verifiedEmail:false,tg:false}).autoBuyerOrderSms);
  a.check(!msg.destinations(contact,'accepted').email);
  a.check(msg.destinations(verified,'accepted').email === contact.email);
  a.check(!msg.destinations({...verified,orders_email:false},'accepted').email);
  a.check(!msg.destinations(verified,'care').telegram && !msg.destinations(verified,'repeat').telegram);
  a.check(msg.destinations(verified,'repeat').email === contact.email);
  for (const kind of ['marketing','repeat']) a.check(!Object.keys(msg.destinations({...verified,stopped:true},kind)).length);
  const b = probe(results,'MSG-02');
  const sms=row.related?.sms;
  if(sms && sms.attempts>0){
    b.fact(sms.accepted+sms.uncertain>sms.attempts);
    if(sms.uncertain)b.check(msg.outbox({},{tg:'unknown',mail:'unknown',retry:true}).newEmail===0);
  }
  for (const [tg,mail,retry,x,y] of [['sent','failed',true,0,1],['failed','sent',true,1,0],
    ['review','unknown',true,0,0],['sent','sent',true,0,0],['failed','failed',false,0,0]] as const) {
    const r = msg.outbox({},{tg,mail,retry});
    b.check(r.newTelegram === x && r.newEmail === y);
  }
  const c = probe(results,'MSG-03');
  if (accepted) c.fact();
  c.check(msg.confirmation({},{accepted}).messages === Number(accepted));
  c.check(msg.confirmation({},{accepted:false,managerApproved:true}).messages === 0);
  const email = msgContent.content(o,'accepted','email',{})!;
  const tg = msgContent.content(o,'accepted','telegram',{})!;
  c.check(email.includes('Товары '+rub(ctx.goods)) && email.includes('Итого '+rub(ctx.total)));
  c.check(!tg.includes('Товары ') && tg.includes('Итого '+rub(ctx.total)));
  c.check(!email.includes('PRIVATE') && !tg.includes('PRIVATE'));
  const snapshot = {items:items.map((i,n) => ({lineId:'line-'+n,qty:i.qty,cash:i.gross})),total:ctx.total,method};
  // Replay an actual change if the archive contains one. Otherwise probe the
  // one-kopeck boundary without marking a real change as observed.
  let previous = ctx.total+1;
  for (const saved of array(ctx.history)) {
    const old = saved.order && amounts(saved.order);
    if (!saved.removed && old && !old.provisional && old.total !== ctx.total) {
      previous = old.total;
      break;
    }
  }
  const change = msgContent.changes({before:{...snapshot,total:previous},after:snapshot});
  c.check(change.before === previous && !change.items);
  c.check(msgContent.content(o,'changed','email',{change})!.includes('Было '+rub(previous)));
  c.check(logisticsOnly(msgContent.content(o,'cancelled','telegram',{})!));
  const d = probe(results,'MSG-04');
  // Old orders could have allowed the recipient. Flag such history for
  // comparison with the buyer-only policy, not as an actual V2 delivery.
  if(sms && sms.attempts>0)d.fact(sms.other===true);
  const buyer = phone(details.buyer_phone || details.buyer?.phone);
  const other = phone(details.recipientPhone || details.phone);
  if ((details.recipientOther || details.for_other) && buyer && other) {
    d.fact();
    d.check(msg.recipient({}, {different:buyer!==other,phoneOnly:true,event:'courier'}).recipientSms === Number(buyer!==other));
  }
  for (const event of ['courier','ready','delivery_date']) {
    d.check(msg.recipient({},{different:true,phoneOnly:true,event}).recipientSms === 1);
    d.check(msg.recipient({},{different:false,phoneOnly:true,event}).recipientSms === 0);
  }
  for (const event of ['manual','payment_ready','payment_reminder','refund']) {
    d.check(msg.recipient({},{different:true,phoneOnly:true,event}).recipientSms === 0);
  }
  for (const event of ['ready','shipped','changed','withdraw_recipient']) {
    const text = msgContent.short(o,event,{hours:'10–18'});
    d.check(logisticsOnly(text) && text.length <= 70);
  }
  const e = probe(results,'MSG-05');
  if (eligible) e.fact();
  const blocked = {dispatched:stage==='shipped'||['shipped','delivered'].includes(row.order.status),cancelled:row.order.status==='cancelled',
    review:paid?.state==='review'||!!details.payment_review};
  e.check(msg.paymentNotice({}, {due,...blocked}).reminders === Number(due>0 && !blocked.dispatched && !blocked.cancelled && !blocked.review));
  for (const stop of ['review','expired','cancelled','dispatched']) {
    e.check(msg.paymentNotice({}, {due:Math.max(1,ctx.total),[stop]:true}).reminders === 0);
  }
  e.check(msg.paymentNotice({}, {due:0}).reminders === 0);
  if (ctx.total>1) {
    const increment=eligible && due>0 && due<ctx.total ? due : 1;
    const bank={due:increment,paid:ctx.total-increment,expires:'2030-01-01T20:59:59Z'};
    const body=msgContent.content(o,'payment_reminder','email',{bank})!;
    e.check(body.includes('доплата') && body.includes('К оплате '+rub(increment)) && body.includes('МСК'));
  }
  const f = probe(results,'MSG-06');
  const pickup = method==='pickup';
  if (['prepared','partial','shipped'].includes(stage || "") && ['pickup','delivery'].includes(method || "")) {
    f.fact();
    f.check(msg.handoff({},{pickup,fullyReady:stage==='prepared'}).invite === (pickup && stage==='prepared'));
  }
  f.check(!msg.handoff({},{pickup:true,fullyReady:false}).invite);
  f.check(msg.handoff({},{pickup:true,fullyReady:true,paid:false}).invite);
  f.check(!msg.handoff({},{pickup:false,fullyReady:true}).invite);
  if (due>0) {
    const bank = {canPay:true,due};
    const ready = msgContent.content(o,'ready','email',{bank})!;
    const shipped = msgContent.content(o,'shipped','telegram',{bank})!;
    f.check(ready.includes('Можно оплатить на месте.') && ready.includes(rub(due)));
    f.check(shipped.includes('К оплате '+rub(due)) && logisticsOnly(msgContent.short(o,'shipped')));
  } else {
    f.check(!msgContent.content(o,'shipped','telegram',{bank:{state:'paid'}})!.includes('/p/'));
  }
  return d;
}

module.exports = async function contacts(row: Row,ctx: Context) {
  const results: Results = {};
  await prices(row,ctx,probe(results,'SKU-01'));
  await stock(row,ctx,probe(results,'SKU-02'));
  const recipient = notices(row,ctx,results);
  // A forbidden payment SMS must fail before even looking up a contact.
  await recipient.rejects(msg.manual(null,{body:{recipient:'recipient'}}), {iamStatus:403});
  return results;
};
