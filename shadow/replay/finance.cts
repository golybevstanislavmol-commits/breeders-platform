'use strict';
import type {Context, Payment, Result, Results, Row} from './types.cts';

const assert: typeof import('node:assert/strict')=require('node:assert/strict');
const {pay, ret, returnPayments, retPoints}: import('./rules.cts').Rules=require('./rules.cts');

// The source mixes bigint strings from PostgreSQL with JS numbers. In particular,
// an absent amount must never turn into a zero payment or a full refund.
function cents(value: unknown) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
const list = <T extends object>(xs: (T | undefined)[] | undefined): T[] => Array.isArray(xs) ? xs.filter((x): x is T => !!x && typeof x === 'object') : [];
const state = (p: Payment) => p.bank_state || p.state;
const id = (p: Payment) => returnPayments.identifier(p.bank_id);
const paidAmount = (p: Payment) => cents(p.amount_kopecks);
const stamp = (t: unknown): t is string => typeof t === 'string' && Number.isFinite(Date.parse(t));

// Only assertions on V2 rules count as probes. A failed comparison between two
// real facts is reported separately, never turned into a successful simulation.
module.exports = async function finance(row: Row, {order, total, goods, fee, revision}: Context) {
  const result: Results = {};
  function task(key: string) {
    const entry: Result = result[key] = {checks:0, observed:false, conflict:false};
    return {
      check(ok: unknown) {
        assert.equal(ok, true, key);
        entry.checks++;
      },
      observe(conflict = false) {
        entry.observed = true;
        if (conflict) entry.conflict = true;
      }
    };
  }
  const amount = task('PAY-01'), link = task('PAY-02'), poll = task('PAY-03');
  const delta = task('PAY-04'), renewal = task('PAY-05'), duplicate = task('PAY-06');
  const receipt = task('RET-03'), match = task('RET-05'), payout = task('RET-07'), close = task('RET-08');
  if (!Number.isSafeInteger(total) || total <= 0 || total > Number.MAX_SAFE_INTEGER / 2) return result;
  const attempts = list(row.related?.payments);
  const ref = row.related?.ut?.ref;
  const doc = !row.failed && typeof ref === 'string' && ref &&
    ref.toLowerCase() === String(row.ut?.ref).toLowerCase() ? row.ut : null;
  const active = list(doc?.invoices).filter(b => b.posted && !b.annulled && !b.deleted);
  if (doc?.posted && !doc.deleted && active.length && cents(doc.totalCents) !== null &&
      active.every(b => cents(b.totalCents) !== null)) {
    // Test agreement within 1C. A legacy site may have excluded delivery from
    // its document, so comparing the bill to today's site total is not proof.
    const invoice = cents(active[0]!.totalCents);
    amount.observe(active.length !== 1 || invoice !== cents(doc.totalCents));
    for (const p of attempts) {
      if (!p.managed || p.invalidated_at || p.closed_at || state(p) !== 'pending' ||
          !p.ut_ref || p.ut_ref !== doc.ref || p.edit_revision == null || p.edit_revision !== row.order?.edit_revision ||
          !doc.version || row.related.ut!.observed_version || row.related.ut!.version !== doc.version) continue;
      const issued = cents(p.total_kopecks);
      if (issued !== null) amount.observe(issued !== invoice);
    }
  }

  // Probe a top-up equal to the actual fee if possible. Without a delivery fee
  // split the actual order into two parts only for the counterfactual.
  const extra = fee > 0 && fee < total && goods + fee === total ? fee : Math.ceil(total / 2);
  const initial = total - extra;
  const terms = {total, paid:initial, invoice:total, revision, invoiceRevision:revision,
    posted:true, goodsCovered:true};
  const ready = pay.eligibility({}, terms);
  amount.check(ready.canPay && ready.due === extra);
  for (const patch of [{goodsCovered:false}, {posted:false}, {invoice:initial},
    {invoiceRevision:revision + 1}, {cancelled:true}, {manual:true}, {paid:total}]) {
    amount.check(!pay.eligibility({}, {...terms, ...patch}).canPay);
  }

  const gate = {verifiedOwner:true, covered:true, canPay:ready.canPay};
  link.check(pay.launch({},gate).redirect);
  for (const key of Object.keys(gate)) link.check(!pay.launch({}, {...gate,[key]:false}).redirect);
  const created = row.order?.created_at;
  if (stamp(created)) {
    const localDay = Math.floor((Date.parse(created) + 10800000) / 86400000);
    link.check(+pay.expiry(created) === (localDay + 8) * 86400000 - 10800001);
  }
  for (const p of attempts) {
    if (!p.managed || !stamp(p.created_at) || !stamp(p.expires_at)) continue;
    // Previous links expired at :59.000, V2 at :59.999 of the same second.
    link.observe(Math.floor(+pay.expiry(p.created_at) / 1000) !== Math.floor(Date.parse(p.expires_at) / 1000));
  }

  poll.check(pay.poll({}, {bank:'paid', matched:true}).state === 'paid');
  poll.check(pay.poll({}, {bank:'pending', matched:true}).canPay);
  for (const bank of ['pending', 'unknown']) {
    const review = pay.poll({}, {bank, matched:false});
    poll.check(review.state === 'review' && !review.canPay);
  }
  // order_payment_checks is an order summary, not another independent payment.
  const statuses = attempts.length ? attempts : list([row.related?.payment]);
  for (const p of statuses) {
    const bank = state(p);
    if (!id(p) || !['paid','pending','review'].includes(bank)) continue;
    const checked = pay.poll({}, {bank, matched:true});
    poll.check(checked.state === bank && checked.canPay === (bank === 'pending'));
    poll.observe();
  }
  const mirrored = (bankId: string,n: number) => pay.combine([{bankId,paid:n}], [{bankId,amount:n}]);
  const reflected = mirrored('card-a', total);
  poll.check(reflected.paid === total && !reflected.manual);
  poll.check(pay.combine([{bankId:'card-a',paid:total}], [{bankId:'card-a',amount:total+1}]).manual);

  const base = doc?.number || row.related?.ut?.number || String(order.id);
  delta.check(pay.number(base,0) === base && pay.number(base,1) === base + '/1');
  const increase = pay.balance({}, {total, paid:initial});
  const decrease = pay.balance({}, {total:initial, paid:total});
  delta.check(increase.due === extra && increase.over === 0);
  delta.check(decrease.over === extra && decrease.due === 0);
  for (const p of attempts) {
    // Compare the immutable amounts at issue, not the current order revision.
    const bill = cents(p.total_kopecks), credit = cents(p.credit_kopecks), issued = paidAmount(p);
    if (p.managed && bill !== null && credit !== null && credit > 0 && issued !== null) {
      const limit = pay.balance({}, {total:bill, paid:credit});
      delta.observe(issued !== limit.due || issued === 0);
    }
  }

  const expired = {expired:true, verifiedUnpaid:true, used:false, cancelled:false};
  const first = pay.renew({}, expired).renewals;
  renewal.check(first === 1);
  for (const patch of [{used:first === 1}, {expired:false}, {verifiedUnpaid:false}, {cancelled:true}]) {
    renewal.check(pay.renew({}, {...expired,...patch}).renewals === 0);
  }
  for (const p of attempts) {
    if (state(p) !== 'expired' || !stamp(p.expires_at) || !id(p)) continue;
    // A status of "expired" alone cannot authorize a second charge.
    const cancelled = row.order?.status === 'cancelled';
    const used = p.renewed === true;
    const verifiedUnpaid = !!p.closed_at && !p.paid_at && !p.invalidated_at && !p.failed_at;
    renewal.observe(!!p.paid_at);
    renewal.check(pay.renew({}, {...expired, cancelled, used, verifiedUnpaid}).renewals ===
      Number(verifiedUnpaid && !used && !cancelled));
  }

  const paid = attempts.filter(p => state(p) === 'paid' && id(p) && (paidAmount(p) ?? 0) > 0);
  const equal = pay.combine([], [{bankId:'a',amount:total}, {bankId:'a',amount:total}, {bankId:'b',amount:total}]);
  duplicate.check(equal.paid === 2 * total && !equal.manual);
  duplicate.check(pay.anomaly({}, {cancelled:true, bankIds:['a','a','b']}).cases === 2);
  duplicate.check(!pay.eligibility({}, {...terms,paid:equal.paid,cancelled:true}).canPay);
  if (paid.length) {
    const rows = paid.map(p => ({bankId:id(p)!,amount:paidAmount(p)!}));
    const unique = new Map(rows.map(p => [p.bankId,p.amount]));
    const inconsistent = rows.some(p => unique.get(p.bankId) !== p.amount);
    const cancelled = row.order?.status === 'cancelled';
    const combined = pay.combine([],rows);
    duplicate.check(combined.manual === inconsistent);
    if (!inconsistent) {
      duplicate.check(combined.paid === [...unique.values()].reduce((a,b) => a+b,0));
      poll.check(pay.combine(rows,rows).paid === combined.paid);
    }
    if (paid.length > 1 || cancelled) duplicate.observe(inconsistent);
    if (cancelled) duplicate.check(pay.anomaly({}, {cancelled,bankIds:rows.map(p => p.bankId)}).cases === unique.size);
  }

  // A charge-level refund is observable, but carries no payout operation ID
  // or receipt for a particular item. Never fabricate a matched return.
  for (const p of attempts) {
    const refunded = cents(p.refunded_kopecks), charge = paidAmount(p);
    if (!id(p) || charge === null || refunded === null || !['refunded','partial'].includes(state(p))) continue;
    payout.observe(state(p) === 'refunded' ? refunded !== charge : !(refunded > 0 && refunded < charge));
  }

  const line = list(order.items).find(x => Number.isSafeInteger(x.qty) && x.qty > 0 &&
    Number.isSafeInteger(x.cash) && x.cash > 0 && x.cash <= total);
  const chargeValue = paid.length && paidAmount(paid[0]!)! <= Number.MAX_SAFE_INTEGER/2
    ? paidAmount(paid[0]!)! : (line?.cash ?? total);
  const card = {method:'card',ref:'ut-a',bankId:'bank-a',paid:chargeValue};
  const book = returnPayments.charges([card],chargeValue);
  payout.check(!!book && !!book.find('ut-a') && book.find('ut-a') === book.find('bank-a'));
  payout.check(!book!.find('unknown') && !returnPayments.charges([{...card,bankId:null}],chargeValue));
  payout.check(!returnPayments.charges([card,{...card,ref:'ut-b'}],2*chargeValue));
  const pair = returnPayments.charges([card,{...card,ref:'ut-b',bankId:'bank-b'}],2*chargeValue);
  payout.check(!!pair && pair.find('ut-a') !== pair.find('ut-b'));
  payout.check((await ret.evidence({}, {operations:['one','two','one',null]})).distinct === 2);

  if (!line) return result;
  const {qty,cash} = line;
  const unit = Math.floor(cash / qty);
  receipt.check((await ret.request({}, {ordered:qty,claimed:0,extra:qty})).accepted);
  receipt.check(!(await ret.request({}, {ordered:qty,claimed:qty,extra:1})).accepted);
  const approval = {kind:'physical', status:'approved', method:'warehouse'};
  receipt.check(retPoints.needsPoint(approval));
  receipt.check(!retPoints.needsPoint({...approval,method:'courier'}));
  receipt.check(!retPoints.needsPoint({...approval,parent:1}));
  receipt.check((await ret.receipt({}, {...approval,verified:true,approved:true})).needsReceipt);
  receipt.check(!(await ret.receipt({}, {kind:'shortage',verified:true,approved:true})).needsReceipt);
  receipt.check((await ret.receipt({}, {kind:'shortage',verified:false,approved:true})).needsReceipt);
  for (const proof of [{manual:true}, {external:true}, {paid:cash}, {issue:'dispute'}]) {
    receipt.check(!ret.canKeep(approval,proof));
  }

  // A line can contain two unit values after allocating residual kopecks.
  // V2 allocates floor(cash*i/qty) cumulatively, so the last item is the
  // more expensive one whenever the division is inexact.
  const remainder = cash % qty;
  const received = async (missing: number) => {
    let sum = 0;
    for (const [count,price] of [[remainder,unit+1],[qty-remainder,unit]] as const) {
      if (!count) continue;
      const lost = Math.min(missing,count);
      sum += (await ret.match({}, {manual:count, onec:count-lost, unit:price})).undisputed;
      missing -= lost;
    }
    return sum;
  };
  const agreed = await received(0);
  match.check(agreed === cash);
  match.check(await received(0) === agreed);
  const short = await received(1);
  match.check(agreed - short === Math.ceil(cash/qty));
  match.check((await ret.tranche({}, {approved:cash,received:short,paid:short})).dueForControl === 0);
  match.check((await ret.tranche({}, {approved:cash,received:agreed,paid:short})).dueForControl === cash-short);

  const due = (await ret.tranche({}, {approved:cash, received:cash, paid:cash})).dueForControl;
  close.check(due === 0);
  close.check((await ret.complete({}, {paid:due===0,dispute:false})).closed);
  close.check(!(await ret.complete({}, {paid:due===0,dispute:true})).closed);
  close.check(!(await ret.complete({}, {paid:false,dispute:false})).closed);
  close.check(!ret.canKeep(approval,{corrected_at:true}));
  return result;
};
