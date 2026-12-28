'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {purchase,confirmBank}=require('./v2PurchaseFixture');
const led=require('../src/services/v2/led');

test('ORD · баллы покупателя в двух карточках заказа',async t=>{
  const {one,admin,manager,browser,run}=await purchase(t);
  const buyer=await browser('owner'),inviter=await browser('breeder');
  await one(`WITH pet AS (INSERT INTO iam_pets(owner_id,breeder_id) VALUES ($1,$2) RETURNING *)
    INSERT INTO iam_attribution SELECT owner_id,id,breeder_id FROM pet`,buyer.uid,inviter.uid);
  const {id:pid}=await one(`INSERT INTO products(brand,name,sku,pack,price,in_stock,stock)
    VALUES ('Марка','Корм','POINTS','1 кг',1854,true,100) RETURNING id`);
  await one('INSERT INTO iam_owner_prices(product_id,price) VALUES($1,1854)',pid);
  const checkout='/manager/v2-orders/create/'+buyer.uid;
  const fields={...(await manager.visit(checkout)).hidden,method:'pickup',point:'TEST-MSK',
    payment:'online',redeem:450,['qty_'+pid]:10};
  const preview=await manager.visit(checkout,{...fields,action:'recalc'},200);
  assert.match(preview.html,/Начислим баллов<\/dt><dd>723<\/dd>/);
  const {to}=await manager.visit(checkout,{...fields,...preview.hidden,action:'confirm'});
  const id=+to.split('/').at(-1),path='/app/orders/'+id;
  const advance=action=>admin.visit('/admin/exchange',{id,revision:1,action});
  async function cards(){
    const result=[];
    for(const [actor,url] of [[buyer,path],[manager,to]]){
      const {html}=await actor.visit(url);
      assert.doesNotMatch(html,/Начислим баллов/);
      const panel=html.match(/<section class="panel ord-points">[\s\S]*?<\/section>/)?.[0];
      assert.ok(panel,'Баллы за заказ · '+url);
      assert.equal(panel.includes('href="/app/home/points"'),actor===buyer);
      assert.doesNotMatch(panel,/referral|sale:|refund\.|private|500|Контрольный участник|7900003/);
      result.push(panel.replace(/<[^>]+>/g,' ').replace(/\s+/g,' '));
    }
    return result;
  }
  await advance('accept');
  await advance('ready');
  await confirmBank(admin,id,1);
  await t.test('AC-09-03 · до полной оплаты и отгрузки в 1С виден только прогноз',async()=>{
    for(const text of await cards()){
      assert.match(text,/Ожидаемое начисление 723/);
      assert.match(text,/после полной оплаты и отгрузки/i);
      assert.doesNotMatch(text,/Начислено/);
    }
  });
  await advance('settle');
  await t.test('AC-15-07 · оплата без отгрузки не даёт баллов',async()=>{
    for(const text of await cards())assert.match(text,/Ожидаемое начисление 723/);
    assert.equal(await one('SELECT FROM led_credits WHERE order_id=$1',id),undefined);
  });
  const {packages}=await one('SELECT packages FROM ut_sandbox WHERE order_id=$1 AND revision=1',id);
  assert.equal(packages.length,1);
  assert.equal(packages[0].stage,'ready');
  const setPackages=rows=>one('UPDATE ut_sandbox SET packages=$2 WHERE order_id=$1 AND revision=1',
    id,JSON.stringify(rows));
  await one('UPDATE ut_state SET ready=false,shipped=true WHERE order_id=$1',id);
  try{
    await t.test('AC-09-03 · отметка отгрузки расходится с расходником, остаётся прогноз',async()=>{
      for(const text of await cards()){
        assert.match(text,/Ожидаемое начисление 723/);
        assert.doesNotMatch(text,/Начислено|Проверяем начисление/);
      }
      assert.equal(await one('SELECT FROM led_credits WHERE order_id=$1',id),undefined);
    });
    await t.test('AC-09-03 · даже при обоих признаках в 1С статус не заменяет запись начисления',async()=>{
      await setPackages(packages.map(x=>({...x,stage:'shipped'})));
      for(const text of await cards()){
        assert.match(text,/Проверяем начисление баллов/);
        assert.doesNotMatch(text,/Ожидаемое|Начислено|723/);
      }
      assert.equal(await one('SELECT FROM led_credits WHERE order_id=$1',id),undefined);
    });
  }finally{
    await setPackages(packages);
    await one('UPDATE ut_state SET ready=true,shipped=false WHERE order_id=$1',id);
  }
  await advance('shipped');
  await advance('shipped');
  // A stale order preview must not override the recorded credit.
  await one(`UPDATE orders SET details=jsonb_set(details,'{earned}','999') WHERE id=$1`,id);
  await t.test('AC-15-07 · единственное начисление, без вознаграждения пригласившего',async()=>{
    assert.deepEqual(await one('SELECT amount FROM level_lots WHERE user_id=$1 AND source LIKE $2',
      inviter.uid,'referral:'+id+':%'),{amount:500});
    await inviter.visit(path,null,403);
    await buyer.visit('/app/home/points');
    for(const text of await cards()){
      assert.equal(text.match(/Начислено за покупку 723/g)?.length,1);
      assert.doesNotMatch(text,/Ожидаемое|Корректировка|Возврат/);
    }
  });
  const refund=(qty,matched=true)=>run(db=>led.refund(db,{orderId:id,ref:'private-'+qty,
    confirmed:true,matched,lines:[{id:pid,qty}],cash:180900*qty}));
  await t.test('AC-13-04 AC-13-05 · учитывается только последний сверенный накопительный возврат',async()=>{
    await refund(1,false);
    for(const text of await cards())assert.doesNotMatch(text,/Корректировка|Возврат/);
    await refund(1);
    await refund(1);
    for(const text of await cards()){
      assert.match(text,/Начислено за покупку 723/);
      assert.match(text,/Возврат списанных баллов \+45/);
      assert.match(text,/Корректировка начисления −72/);
      assert.match(text,/Итого начислено 651/);
    }
  });
  await t.test('AC-13-05 · после полного возврата заработано ноль',async()=>{
    await refund(10);
    for(const text of await cards()){
      assert.match(text,/Возврат списанных баллов \+450/);
      assert.match(text,/Корректировка начисления −723/);
      assert.match(text,/Итого начислено 0/);
      assert.doesNotMatch(text,/Ожидаемое/);
    }
  });
});
