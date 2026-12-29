'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {purchase}=require('./v2PurchaseFixture');
const {moscowDay}=require('../src/delivery/runs');
const ut=require('../src/services/v2/ut');

test('E05 · правка ранее проведённого неоплаченного онлайн-заказа в имитаторе',async t=>{
  const {db,one,manager,browser,run}=await purchase(t);
  const buyer=await browser('owner'),other=await browser('manager');
  const warehouse=randomUUID();
  await one("UPDATE ship_points SET warehouse=$1 WHERE point='TEST-MSK'",warehouse);
  await one("UPDATE sku_config SET cities=$1",{'москва':warehouse});
  const {id:pid}=await one("INSERT INTO products(brand,name,sku,price,pack) VALUES('Тест','Корм','LINKED-EDIT',400,'2 кг') RETURNING id");
  await one('INSERT INTO iam_owner_prices(product_id,price) VALUES($1,500)',pid);
  const path='/app/checkout',fields={method:'pickup',point:'TEST-MSK',payment:'online',redeem:50};
  async function approved(){
    await one("INSERT INTO iam_cart_items(user_id,kind,product_id,qty) VALUES($1,'owner',$2,4)",buyer.uid,pid);
    const first=await buyer.visit(path);
    const preview=await buyer.visit(path,{...first.hidden,...fields,action:'recalc'},200);
    const {to}=await buyer.visit(path,{...preview.hidden,...fields,action:'submit'});
    const id=Number(to.split('/').at(-1)),desk='/manager/v2-orders/'+id;
    const work='/manager/crm/orders/'+id;
    if((await one('SELECT worker FROM crm_open_orders WHERE order_id=$1',id)).worker)
      await manager.visit(work,{action:'start',version:(await manager.visit(work)).hidden.version},302);
    else await manager.visit(work,{action:'claim'},302);
    const card=await manager.visit(desk);
    const extra=card.html.includes('name="pickupDate"')?{pickupDate:moscowDay(2)}:{};
    await manager.visit(desk,{...card.hidden,...extra,action:'approve',agreed:1,revision:1});
    assert.equal((await run(c=>ut.processJob(c,id,ut.simulation))).ok,true);
    return {id,desk,edit:desk+'/edit',order:()=>one('SELECT * FROM orders WHERE id=$1',id)};
  }
  const change=async (edit,qty=5)=>{
    const first=await manager.visit(edit);
    const input={['qty_'+pid]:qty,redeem:'0',payment:'cash',recipientName:'Неверное имя',total:1};
    const recalc=await manager.visit(edit,{...first.hidden,...input,action:'recalc'},200);
    return {...recalc.hidden,...input,action:'submit'};
  };
  const {id,desk,edit,order}=await approved();
  const before=await order(),prior=await ut.state(db,id);
  await other.visit(edit,null,403);
  await buyer.visit(edit,null,403);
  const submit=await change(edit);
  assert.match((await manager.visit(desk)).html,/Изменить состав/);
  await t.test('Правка сохраняет условия и исходные ссылки, сумма заказа совпадает со счётом',async()=>{
    await manager.visit(edit,submit);
    await manager.visit(edit,submit);
    const o=await order(),s=await ut.state(db,id);
    assert.equal(o.edit_revision,2);
    assert.equal(o.items[0].qty,5);
    assert.equal(o.points_used,50);
    assert.equal(Number(o.total),2450);
    assert.equal(o.status,'confirmed');
    for(const key of ['date','point','recipientName','payment','feeCents','buyer_phone','warehouse','contact'])
      assert.equal(o.details[key],before.details[key],key);
    assert.equal(s.ref,prior.ref);
    assert.equal(s.bill,prior.bill);
    assert.equal(Number(s.bill_total),245000);
    const remote=await one('SELECT * FROM ut_sandbox WHERE order_id=$1',id);
    assert.equal(remote.bills.length,1);
    assert.equal(remote.bills[0].total,245000);
    assert.equal(remote.documents[0].items[0].qty,5);
    assert.equal((await one('SELECT revision FROM ord_approval WHERE order_id=$1',id)).revision,2);
    assert.equal((await one('SELECT snapshot FROM led_amendments WHERE order_id=$1 AND revision=2',id)).snapshot.redeem,50);
    assert.equal(await one('SELECT FROM pay_attempts WHERE order_id=$1',id),undefined);
    assert.equal(await one('SELECT FROM ut_orders WHERE order_id=$1',id),undefined);
  });
  await t.test('Сбой при обновлении тестового счёта откатывает заказ, баллы, журнал и попытку',async()=>{
    const data=await change(edit,6);
    const capture=async()=>one(`SELECT to_jsonb(o) AS order_row,to_jsonb(a) AS approval,
        to_jsonb(q) AS queue,to_jsonb(t) AS remote,to_jsonb(s) AS snapshot,
        (SELECT count(*) FROM ord_events WHERE order_id=$1) AS events,
        (SELECT count(*) FROM led_debits WHERE order_id=$1) AS debits,
        (SELECT count(*) FROM level_lots WHERE user_id=o.user_id) AS lots,
        (SELECT result FROM ord_attempts WHERE token=$2) AS posted
      FROM orders o JOIN ord_approval a ON a.order_id=o.id JOIN ut_queue q ON q.order_id=o.id
      JOIN ut_sandbox t ON t.order_id=o.id JOIN ut_state s ON s.order_id=o.id WHERE o.id=$1`,id,data.attempt);
    const unchanged=await capture();
    await db.query(`CREATE FUNCTION linked_edit_fault() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN NEW.bills:=OLD.bills; RETURN NEW; END $$;
      CREATE TRIGGER linked_edit_fault BEFORE UPDATE OF bills ON ut_sandbox
        FOR EACH ROW EXECUTE FUNCTION linked_edit_fault()`);
    await manager.visit(edit,data,409);
    assert.deepEqual(await capture(),unchanged);
    await db.query('DROP TRIGGER linked_edit_fault ON ut_sandbox');
  });
  await t.test('Оплата, склад, история попыток и неоднозначный счёт останавливают сохранение',async()=>{
    const next=await approved(),data=await change(next.edit);
    const original=await next.order();
    const blocked=async()=>{
      await manager.visit(next.edit,data,409);
      assert.deepEqual(await next.order(),original);
      assert.equal(await one('SELECT FROM led_amendments WHERE order_id=$1',next.id),undefined);
      assert.equal((await ut.state(db,next.id)).revision,1);
    };
    const r=await one('SELECT * FROM ut_sandbox WHERE order_id=$1',next.id);
    await one('UPDATE ut_sandbox SET bills=bills||bills WHERE order_id=$1',next.id);
    await blocked();
    await one("UPDATE ut_sandbox SET bills=$2,packages='[{}]' WHERE order_id=$1",next.id,JSON.stringify(r.bills));
    await blocked();
    await one("UPDATE ut_sandbox SET packages='[]',payments='[{\"paid\":500,\"posted\":true}]' WHERE order_id=$1",next.id);
    await blocked();
    await one("UPDATE ut_sandbox SET payments='[]' WHERE order_id=$1",next.id);
    await one("UPDATE ut_sandbox SET payments_dirty=false WHERE order_id=$1",next.id);
    assert.match((await manager.visit(next.desk)).html,/Изменить состав/);
    await one(`INSERT INTO pay_attempts(order_id,revision,merchant_number,status,amount,until_at,created_at)
      VALUES($1,1,'TEST-E05','closed',195000,now(),now())`,next.id);
    await blocked();
    assert.doesNotMatch((await manager.visit(next.desk)).html,/Изменить состав/);
  });
});
