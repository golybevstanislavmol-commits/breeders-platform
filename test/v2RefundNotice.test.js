'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {purchase,val,confirmBank}=require('./v2PurchaseFixture');
const msg=require('../src/services/v2/msg');

test('MSG RET · не сообщать об оплате после возврата и до сверки поступления',async t=>{
  const {one,admin,lead,manager,browser,run}=await purchase(t);
  const buyer=await browser('owner');
  await one('INSERT INTO msg_contacts(user_id,sandbox_tg) VALUES($1,true)',buyer.uid);
  const {id:product}=await one(`INSERT INTO products(brand,name,sku,pack,price,in_stock,stock)
    VALUES ('Марка','Корм','REFUND-MSG','2 кг',1200,true,50) RETURNING id`);
  await one('INSERT INTO iam_owner_prices(product_id,price) VALUES($1,1200)',product);
  const notify=(at=new Date(),send)=>run(db=>msg.processQueue(db,{at,send}));
  const later=()=>new Date(Date.now()+6*60000);
  const delay=r=>r.kind==='received'?'temporary':'sent';
  async function make(payment){
    const path='/manager/v2-orders/create/'+buyer.uid;
    const body={...(await manager.visit(path)).hidden,payment,method:'pickup',point:'TEST-MSK',redeem:0,['qty_'+product]:1};
    const preview=await manager.visit(path,{...body,action:'recalc'},200);
    const order=await manager.visit(path,{...body,...preview.hidden,action:'confirm'});
    const id=+order.to.split('/').at(-1);
    const act=action=>admin.visit('/admin/exchange',{id,revision:1,action});
    await act('accept');
    if(payment==='online'){
      await act('ready');
      await confirmBank(admin,id,1);
    }
    await act('shipped');
    await act(payment==='online'?'settle':'transfer');
    const ret='/manager/v2-returns/'+id;
    const form=async(actor,op)=>{
      const inputs=((await actor.visit(ret)).html.match(/<form\b[^>]*>[^]*?<\/form>/g)||[]).map(val);
      const fields=inputs.find(f=>f.operation===op);
      assert.ok(fields,'Нужна форма '+op);
      return fields;
    };
    const refund=async(op='demoSettle')=>{
      await manager.visit(ret,{...await form(manager,'request'),kind:'shortage',verified:1,
        ['qty'+product]:1,reason:'Проверена недостача'});
      await lead.visit(ret,await form(lead,'approve'));
      await admin.visit(ret,await form(admin,op));
    };
    const row=kind=>one('SELECT status,attempts FROM msg_outbox WHERE order_id=$1 AND kind=$2',id,kind);
    const waiting=async()=>Number((await one(`SELECT count(*) n FROM msg_waiting w
      JOIN v2_events e ON e.id=w.event_id WHERE e.order_id=$1 AND e.kind IN ('settled','bank_paid','ready','payment_ready','accepted')`,id)).n);
    return {id,refund,row,waiting};
  }
  for(const method of ['qr_cash','online']){
    await t.test(method+' · за время паузы уже вернули всю сумму, событие оплаты закрывается',async()=>{
      const o=await make(method);
      await o.refund();
      await notify();
      await notify();
      assert.deepEqual(await o.row('refund'),{status:'sent',attempts:1});
      for(const kind of ['received','accepted','ready','payment_ready'])assert.equal(await o.row(kind),undefined,kind);
      assert.equal(await o.waiting(),0);
    });
  }
  await t.test('Частичный возврат отменяет отложенное подтверждение полной суммы',async()=>{
    const o=await make('qr_cash');
    await notify(new Date(),delay);
    assert.deepEqual(await o.row('received'),{status:'queued',attempts:1});
    await o.refund('demoPartial');
    await notify(later());
    assert.deepEqual(await o.row('refund'),{status:'sent',attempts:1});
    assert.deepEqual(await o.row('received'),{status:'cancelled',attempts:1});
  });
  for(const retry of [false,true]){
    await t.test('QR · поступление изменилось перед '+(retry?'повтором':'постановкой в очередь'),async()=>{
      const o=await make('qr_cash');
      if(retry)await notify(new Date(),delay);
      const {payments}=await one('SELECT payments FROM ut_sandbox WHERE order_id=$1',o.id);
      const update=rows=>one('UPDATE ut_sandbox SET payments=$2 WHERE order_id=$1',o.id,JSON.stringify(rows));
      await update([{...payments[0],ПроведеноБанком:false}]);
      await notify(later());
      assert.deepEqual(await o.row('received'),retry?{status:'queued',attempts:1}:undefined);
      await update(payments);
      await notify(later());
      await notify(later());
      assert.deepEqual(await o.row('received'),{status:'sent',attempts:retry?2:1});
      assert.equal(await o.waiting(),0);
    });
  }
});
