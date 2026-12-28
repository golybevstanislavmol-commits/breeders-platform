'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {purchase}=require('./v2PurchaseFixture');
const {tick}=require('../src/services/v2/sandbox');

const visible=html=>html.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ');
function noCharge(html){
  assert.doesNotMatch(html,/action="(?:\/pay\/confirm|\/p\/\d+\/extend|\/manager\/v2-orders\/\d+\/sms)"|name="ticket"/);
}

test('PAY · карточка заказа покупателя и сотрудника',async t=>{
  const {one,admin,manager,lead,browser,run}=await purchase(t);
  const buyer=await browser('owner'),colleague=await browser('manager');
  const {id:pid}=await one(`INSERT INTO products(brand,name,sku,pack,price,in_stock,stock)
    VALUES ('Марка','Сухой корм','CARD','1 кг',4550,true,100) RETURNING id`);
  await one('INSERT INTO iam_owner_prices(product_id,price) VALUES($1,4550)',pid);

  async function order(){
    const checkout='/manager/v2-orders/create/'+buyer.uid;
    const fields={...(await manager.visit(checkout)).hidden,method:'pickup',point:'TEST-MSK',
      payment:'online',redeem:0,['qty_'+pid]:1};
    const preview=await manager.visit(checkout,{...fields,action:'recalc'},200);
    const result=await manager.visit(checkout,{...fields,...preview.hidden,action:'confirm'});
    const id=+result.to.split('/').at(-1);
    const advance=action=>admin.visit('/admin/exchange',{id,revision:1,action});
    await advance('accept');
    await advance('ready');
    const path='/app/orders/'+id,desk='/manager/v2-orders/'+id;
    const card=async()=> (await buyer.visit(path)).html;
    const staff=async(actor=manager)=> (await actor.visit(desk)).html;
    assert.match(await card(),/action="\/pay\/confirm"/);
    async function bank(status){
      await one(`UPDATE pay_sandbox s SET status=$2 FROM pay_attempts a
        WHERE a.order_id=$1 AND s.attempt_id=a.id`,id,status);
      await run(tick);
    }
    return {id,advance,bank,card,staff,desk};
  }

  await t.test('AC-51-05 · поступление после отмены не возобновляет сборку, оплату или начисление',async()=>{
    const {id,card,bank}=await order();
    await one("UPDATE orders SET status='cancelled' WHERE id=$1",id);
    assert.doesNotMatch(visible(await card()),/Поступило|согласует возврат/);
    await bank('paid');
    const html=await card(),text=visible(html);
    assert.match(text,/Заказ отменён/);
    assert.match(text,/Поступило · 4 550 ₽/);
    assert.match(text,/Менеджер .{0,45}возврат/);
    assert.match(html,/href="\/help">Связаться с менеджером/);
    assert.doesNotMatch(text,/Состав собран|Можно забирать|Начислим баллов|Страница оплаты|Возврат подтверждён/);
    noCharge(html);
    assert.equal((await one('SELECT status FROM orders WHERE id=$1',id)).status,'cancelled');
  });

  await t.test('AC-51-05 · позднее поступление открывает ответственному и руководителю только просмотр',async()=>{
    const {id,bank,desk,staff}=await order();
    await one("UPDATE orders SET status='cancelled' WHERE id=$1",id);
    await manager.visit(desk,null,404);
    await bank('paid');
    await colleague.visit(desk,null,403);
    await manager.visit(desk,{action:'approve',revision:1,agreed:1},404);
    for(const actor of [manager,lead]){
      const html=await staff(actor),text=visible(html);
      assert.match(text,/Заказ отменён/);
      assert.match(text,/Поступило · 4 550 ₽/);
      assert.match(text,/Согласуйте .{0,40}возврат/);
      assert.doesNotMatch(text,/Ждём отражения|Обработка заказа|Состав собран/);
      assert.doesNotMatch(html,/action="\/manager\/v2-orders\//);
      noCharge(html);
    }
  });

  await t.test('AC-09-06 · неизвестный результат и уточнение после подтверждения не предлагают платить снова',async()=>{
    const {id,bank,card,staff,advance}=await order();
    await bank('unknown');
    const checking=await card();
    assert.match(visible(checking),/Не платите повторно/);
    noCharge(checking);
    await bank('paid');
    const receipt=await staff();
    assert.match(visible(receipt),/Сбер · Оплачено · 4 550 ₽ Ждём отражения в 1С/);
    assert.match(visible(await card()),/Оплачено · 4 550 ₽/);
    noCharge(receipt);
    assert.equal(await one('SELECT FROM led_credits WHERE order_id=$1',id),undefined);
    await bank('unknown');
    const review=await staff();
    assert.match(visible(review),/Уточняем оплату/);
    assert.doesNotMatch(visible(review),/Сбер · Оплачено|Ждём отражения в 1С/);
    noCharge(review);
    await bank('paid');
    await advance('settle');
    assert.doesNotMatch(visible(await staff()),/Ждём отражения в 1С/);
    assert.match(visible(await card()),/Оплачено · 4 550 ₽/);
  });

  await t.test('AC-51-04 · два разных списания, переплата ровно 4 550 ₽ и рабочий телефон менеджера',async()=>{
    const {id,card,staff,bank}=await order();
    await one(`INSERT INTO ops_contacts(manager,phone,actor) VALUES($1,'+79001112233',$1)`,manager.uid);
    await one("UPDATE pay_attempts SET until_at=now()-interval '1 minute' WHERE order_id=$1",id);
    await buyer.visit('/p/'+id+'/extend',{});
    await bank('paid');
    await run(tick);
    for(const html of [await card(),await staff()]){
      const text=visible(html);
      assert.match(text,/Переплата · 4 550 ₽/);
      assert.match(text,/Поступило · 9 100 ₽/);
      assert.doesNotMatch(text,/Переплата · 9 100 ₽|Возврат подтверждён/);
      noCharge(html);
    }
    assert.match(await card(),/href="tel:\+79001112233"/);
    assert.equal((await one("SELECT count(*)::int n FROM v2_events WHERE order_id=$1 AND kind='bank_paid'",id)).n,2);
  });
});
