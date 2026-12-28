'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {purchase,val}=require('./v2PurchaseFixture');
const {tick}=require('../src/services/v2/sandbox');

test('ORD PAY · отмена подтверждённого заказа по запросу покупателя',async t=>{
  const {one,admin,manager,browser,run}=await purchase(t);
  const buyer=await browser('owner'),other=await browser('manager');
  const {id:pid}=await one(`INSERT INTO products(brand,name,sku,pack,price,in_stock,stock)
    VALUES ('Марка','Сухой корм','STOP','1 кг',4600,true,100) RETURNING id`);
  await one('INSERT INTO iam_owner_prices(product_id,price) VALUES($1,4600)',pid);

  async function request(redeem=0){
    const checkout='/manager/v2-orders/create/'+buyer.uid;
    const fields={...(await manager.visit(checkout)).hidden,method:'pickup',point:'TEST-MSK',
      payment:'online',redeem,['qty_'+pid]:1};
    const quote=await manager.visit(checkout,{...fields,action:'recalc'},200);
    const created=await manager.visit(checkout,{...fields,...quote.hidden,action:'confirm'});
    const desk=created.to,id=+desk.split('/').at(-1),stop=desk+'/cancel';
    const card='/app/orders/'+id,link='/p/'+id;
    const advance=action=>admin.visit('/admin/exchange',{id,revision:1,action});
    await advance('accept');
    await advance('ready');
    const {ticket}=(await buyer.visit(link)).hidden;
    assert.ok(ticket);
    assert.equal((await one('SELECT points_used FROM orders WHERE id=$1',id)).points_used,redeem);
    assert.doesNotMatch((await manager.visit(desk)).html,/value="stopConfirmed"/);
    await buyer.visit(card+'/cancel',{action:'cancel',revision:1,reason:'Не подходит дата'});
    const orderStatus=async()=> (await one('SELECT status FROM orders WHERE id=$1',id)).status;
    const task=()=>one(`SELECT done_at FROM crm_tasks WHERE order_id=$1 AND title='Проверить возможность отмены'`,id);
    assert.equal(await orderStatus(),'confirmed');
    assert.equal((await task()).done_at,null);
    const page=await manager.visit(desk);
    const form=page.html.match(/<form\b[^>]*>[\s\S]*?<\/form>/g)?.find(f=>f.includes('action="'+stop+'"'));
    assert.ok(form,'После запроса покупателя у ответственного появляется форма отмены подтверждённого заказа');
    assert.match(form,/name="action" value="stopConfirmed"/);
    assert.match(form,/name="stopped"/);
    assert.match(form,/name="reason"/);
    const hidden=val(form);
    assert.equal(hidden.revision,'1');
    assert.ok(hidden.requestId&&hidden.workVersion);
    const data={...hidden,action:'stopConfirmed',reason:'Остановили сборку, проверка 182',stopped:1};
    // Change the simulated bank directly so the manager's POST has to recheck the attempt.
    const bank=status=>one(`UPDATE pay_sandbox s SET status=$2 FROM pay_attempts a
      WHERE a.ticket=$1 AND a.id=s.attempt_id RETURNING s.status`,ticket,status);
    return {id,card,desk,stop,link,ticket,data,bank,advance,orderStatus,task};
  }

  await t.test('AC-51-05 · остановка, один возврат баллов, позднее поступление и задача на возврат денег',async()=>{
    const {id,card,desk,stop,link,ticket,data,bank,orderStatus,task}=await request(50);
    await other.visit(stop,data,403);
    const {reason,stopped,...hidden}=data;
    await manager.visit(stop,{...hidden,stopped},422);
    await manager.visit(stop,{...hidden,reason},422);
    await manager.visit(stop,{...data,revision:2},409);
    await manager.visit(stop,{...data,workVersion:data.workVersion+'x'},409);
    await manager.visit(stop,{...data,requestId:999999},409);
    assert.equal(await orderStatus(),'confirmed');
    assert.equal((await task()).done_at,null);
    assert.equal((await buyer.visit(link)).hidden.ticket,ticket);
    await manager.visit(stop,data,303);
    await manager.visit(stop,data,[404,409]);
    assert.equal(await orderStatus(),'cancelled');
    assert.ok((await task()).done_at);
    assert.equal((await one('SELECT state FROM ut_queue WHERE order_id=$1',id)).state,'cancelled');
    assert.equal((await one('SELECT posted FROM ut_state WHERE order_id=$1',id)).posted,false);
    assert.equal((await one('SELECT status FROM pay_attempts WHERE ticket=$1',ticket)).status,'closed');
    assert.equal((await buyer.visit(link)).hidden.ticket,undefined);
    await buyer.visit('/pay/confirm',{number:id,ticket},409);
    const receipt=await buyer.visit(card);
    assert.match(receipt.html,/Заказ отменён/);
    assert.ok(!receipt.html.includes(reason));
    assert.equal((await one('SELECT count(*)::int n FROM led_cancellations WHERE order_id=$1',id)).n,1);
    assert.equal((await one('SELECT sum(amount)::int n FROM level_lots WHERE source LIKE $1','restore:'+id+':cancel:%')).n,50);
    await bank('paid');
    await run(tick);
    await run(tick);
    const late=await one(`SELECT count(*)::int n FROM crm_tasks WHERE order_id=$1
      AND title LIKE '%После отмены%' AND done_at IS NULL`,id);
    assert.equal(late.n,1);
    const review=await manager.visit(desk);
    assert.match(review.html,/Заказ отменён/);
    assert.match(review.html,/Поступило · 4\s550 ₽/);
    assert.doesNotMatch(review.html,/value="stopConfirmed"|action="\/pay\/confirm"/);
    assert.equal(await orderStatus(),'cancelled');
    assert.equal((await buyer.visit(link)).hidden.ticket,undefined);
    assert.equal(await one('SELECT FROM led_credits WHERE order_id=$1',id),undefined);
  });

  for(const [change,label] of [['unknown','нет ответа банка'],['paid','банк подтвердил платёж'],['shipped','заказ отгружен'],['rollback','статус самовывоза вернулся с отгрузки на сборку']]){
    await t.test('Очередная сверка перед отменой · '+label,async()=>{
      const {id,stop,data,bank,advance,orderStatus,task}=await request();
      if(change==='rollback'){
        await advance('shipped');
        // The upstream warehouse can retract a shipment. An old admin button
        // must not be capable of doing so, which BankAudit checks separately.
        await one(`UPDATE ut_sandbox SET packages=jsonb_set(packages,'{0,stage}','"ready"')
          WHERE order_id=$1`,id);
        await advance('accept');
        assert.deepEqual(await one('SELECT shipped,ready FROM ut_state WHERE order_id=$1',id),
          {shipped:false,ready:true});
      }
      else if(change==='shipped')await advance('shipped');
      else assert.equal((await bank(change)).status,change);
      await manager.visit(stop,data,409);
      assert.equal(await orderStatus(),'confirmed');
      assert.equal((await task()).done_at,null);
      assert.equal((await one('SELECT posted FROM ut_state WHERE order_id=$1',id)).posted,true);
      assert.equal(await one('SELECT FROM led_cancellations WHERE order_id=$1',id),undefined);
    });
  }
});
