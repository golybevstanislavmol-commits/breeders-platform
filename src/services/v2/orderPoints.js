'use strict';
const {html,pts}=require('../../html');

function amounts({earned,restored,reversed},projected,{staff,settledAndShipped}){
  if(earned!==null)return html`<dl class="ord-break">
    <dt>Начислено за покупку</dt><dd>${pts(earned)}</dd>
    ${restored!==null&&html`
      <dt>Возврат списанных баллов</dt><dd>${restored?'+'+pts(restored):'0'}</dd>
      <dt>Корректировка начисления</dt><dd>${reversed?'−'+pts(reversed):'0'}</dd>
      <dt><strong>Итого начислено</strong></dt><dd>${pts(earned-reversed)}</dd>`}
  </dl>`;
  if(settledAndShipped)return html`<p>Проверяем начисление баллов.</p>`;
  return html`<dl class="ord-break"><dt>Ожидаемое начисление</dt><dd>${pts(projected)}</dd></dl>
    ${projected>0&&html`<p>Баллы поступят после полной оплаты и отгрузки заказа.
      ${staff&&'Обе операции должна подтвердить 1С.'}</p>`}`;
}

async function orderPoints(db,o,options){
  // Each refund already includes all earlier returns for this purchase.
  const {rows:[points]}=await db.query(`SELECT s.snapshot,c.earned,c.rate_bps,r.restored,r.reversed
    FROM led_debits s LEFT JOIN led_credits c USING(order_id)
    LEFT JOIN led_refunds r ON r.order_id=c.order_id
    WHERE s.order_id=$1 AND s.user_id=$2 AND s.kind=$3
    ORDER BY s.revision DESC,r.id DESC LIMIT 1`,[o.id,o.user_id,o.details.kind]);
  if(!points)return '';
  const q=points.snapshot;
  const rate=points.earned===null?
    await require('./led').purchaseRate(db,o.user_id,o.details.kind,q):points.rate_bps??q.rateBps;
  const adjusted=rate!==q.rateBps;
  const projected=adjusted?require('./level').reward(q.turnover,rate):q.earned??o.details.earned;
  return html`<section class="panel ord-points">
    <h2>Баллы за заказ</h2>
    ${amounts(points,projected,options)}
    ${adjusted&&html`<p>Надбавка за первую покупку уже учтена в другом заказе.
      Здесь действует ставка вашего уровня. При оформлении ожидалось ${pts(q.earned)}.</p>`}
    ${!options.staff&&html`<a href="/app/home/points">Баланс и история баллов</a>`}
  </section>`;
}
module.exports=orderPoints;
