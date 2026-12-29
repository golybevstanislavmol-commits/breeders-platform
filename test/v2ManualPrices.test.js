'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {purchase}=require('./v2PurchaseFixture');

const pickup={method:'pickup',point:'TEST-MSK',payment:'online',redeem:'0'};
const desk='/manager/v2-orders';
const drafts='/manager/v2-drafts';
const manual=id=>'manual_'+id;
const qty=id=>'qty_'+id;
const option=(html,id)=>[...html.matchAll(/<option\b([^>]*)>([^<]*)<\/option>/g)]
  .find(m=>m[1].includes('value="'+id+'"'));
const input=(html,name)=>[...html.matchAll(/<input\b[^>]*>/g)]
  .find(m=>m[0].includes('name="'+name+'"'))?.[0];

test('ORD-06 · ручная цена менеджера только для фасовки без цены в группе покупателя',async t=>{
  const {manager,one,browser}=await purchase(t);
  const owner=await browser('owner'), breeder=await browser('breeder');
  const visit=manager.visit;
  const path=desk+'/create/'+owner.uid;
  const product=async(sku,price,active=true)=>(await one(`INSERT INTO products
    (brand,name,sku,pack,price,in_stock,stock,active,onec_ref,onec_pack,onec_units)
    VALUES ('Клуб','Корм по телефону',$1,'2 кг',$2,true,50,$3,gen_random_uuid(),gen_random_uuid(),2)
    RETURNING id`,sku,price,active)).id;
  const fixed=await product('FIXED-1',560);
  const missing=await product('MANUAL-1',7981);
  const unpriced=await product('MANUAL-2',0,false);
  const inactive=await product('RETIRED-1',400,false);
  const hidden=await product('HIDDEN-1',0,false);
  const unlinked=await product('UNLINKED-1',0,false);
  const archived=await product('АРХИВ-1',0,false);
  const deleted=await product('DEL MANUAL',0,false);
  const issue=await product('ISSUE-1',0,false);
  await one("UPDATE products SET onec_issue='broken' WHERE id=$1",issue);
  const unavailable=[inactive,hidden,unlinked,archived,deleted,issue];
  await one("UPDATE products SET onec_pack=NULL WHERE id=$1",unlinked);
  await one("INSERT INTO sku_content(product_id,latest,hidden) VALUES($1,'{}',true)",hidden);
  await one('UPDATE sku_config SET price_version=1,stock_version=1');
  await one(`INSERT INTO sku_prices(product_id,price_type,item,variant,pack,coefficient,cents,version)
    SELECT p.id,g.price_type,p.onec_ref,'00000000-0000-0000-0000-000000000000',p.onec_pack,p.onec_units,g.cents,1
    FROM products p CROSS JOIN sku_config c CROSS JOIN LATERAL
      (VALUES($1::int,c.owner,41025),($1,c.breeder,56000),($2,c.breeder,798100)) g(id,price_type,cents)
    WHERE p.id=g.id`,fixed,missing);
  await one(`INSERT INTO sku_stock(item,variant,warehouse,version,available,lots)
    SELECT p.onec_ref,'00000000-0000-0000-0000-000000000000',(c.cities->>'москва')::uuid,1,50,'[]'
    FROM products p CROSS JOIN sku_config c WHERE p.id=ANY($1)`,[fixed,missing,unpriced]);
  const open=async link=>({...pickup,...(await visit(link)).hidden,action:'recalc'});
  const quote=async token=>(await one('SELECT quote FROM ord_attempts WHERE token=$1',token)).quote;

  await t.test('В форме доступны активные позиции, чужие цены не подставляются',async()=>{
    const {html}=await visit(path);
    const custom=option(html,missing);
    assert.ok(custom,'нет фасовки без цены в списке');
    assert.match(custom[1],/data-manual="true"/);
    assert.match(custom[2],/MANUAL-1/);
    assert.match(custom[2],/Без цены/i);
    assert.doesNotMatch(custom[2],/7\s?981/);
    assert.match(option(html,fixed)[2],/410,25/);
    assert.match(option(html,unpriced)[1],/data-manual="true"/);
    for(const id of unavailable)assert.ok(!option(html,id));
    assert.match(html,/id="df-product"/);
    assert.match(html,/id="df-filters-open"/);
    assert.match(html,/v2DeskPicker.js/);
    assert.ok(input(html,'addPrice'));
    const other=(await visit(desk+'/create/'+breeder.uid)).html;
    assert.match(option(other,missing)[2],/7\s?981/);
    assert.doesNotMatch(option(other,missing)[1],/data-manual="true"/);
  });

  await t.test('Недопустимые цены, скрытые фасовки и подмена действующего прайса блокируются',async()=>{
    const form=await open(path);
    for(const addPrice of ['', '0','-3','123.456','1e2','NaN','99999999999999999']){
      await visit(path,{...form,addProduct:missing,addPrice},422);
    }
    for(const id of unavailable)await visit(path,{...form,addProduct:id,addPrice:'2.00'},422);
    await visit(path,{...form,addProduct:fixed,addPrice:'1.00'},422);
    await visit(path,{...form,addProduct:missing,addPrice:'1.00',[qty(missing)]:2,[manual(missing)]:'2'},422);
    await visit(path,{...form,[qty(fixed)]:1,[manual(fixed)]:'0.01'},422);
    assert.equal(await one('SELECT FROM orders WHERE user_id=$1',owner.uid),undefined);
  });

  await t.test('Нет действующего прайса группы или сохранена устаревшая строка — ручной обход закрыт',async()=>{
    const form=await open(path);
    await one('UPDATE sku_config SET price_version=2');
    try{
      assert.ok(!option((await visit(path)).html,missing));
      await visit(path,{...form,addProduct:missing,addPrice:'120.35'},422);
      await one('UPDATE sku_prices SET version=2 WHERE product_id=$1',fixed);
      const {html}=await visit(desk+'/create/'+breeder.uid);
      assert.ok(!option(html,missing));
    }finally{
      await one('UPDATE sku_prices SET version=1 WHERE product_id=$1',fixed);
      await one('UPDATE sku_config SET price_version=1');
    }
  });

  await t.test('Покупатель не может назначить цену через рабочее место или своё оформление',async()=>{
    const mgrForm=await open(path);
    await owner.visit(path,{...mgrForm,addProduct:missing,addPrice:'1'},403);
    await one("INSERT INTO iam_cart_items(user_id,kind,product_id,qty,selected) VALUES($1,'owner',$2,1,true)",owner.uid,fixed);
    const checkout='/app/checkout';
    const page=await owner.visit(checkout);
    assert.doesNotMatch(page.html,/name="(?:addPrice|manual_\d+)"/);
    const b={...page.hidden,...pickup,action:'recalc',[manual(fixed)]:'1.00',addProduct:missing,addPrice:'1'};
    await owner.visit(checkout,b,422);
    const q=await quote(page.hidden.attempt);
    assert.equal(q.total,41025);
    assert.deepEqual(q.items.map(i=>[i.id,!!i.manualPrice]),[[fixed,false]]);
    assert.equal(await one('SELECT FROM orders WHERE user_id=$1',owner.uid),undefined);
  });

  await t.test('Заявка по телефону хранит только фасовку и количество до ввода цены',async()=>{
    const buyer=await browser('owner');
    const {phone}=await one('SELECT phone FROM users WHERE id=$1',buyer.uid);
    const page=await visit(desk+'/create?mode=draft');
    const key=page.html.match(new RegExp('<option value="('+missing+'[.][0-9a-f]+)"'))?.[1];
    assert.ok(key);
    assert.doesNotMatch(page.html,/name="(?:addPrice|manual_\d+)"|₽/);
    const token=page.hidden.token;
    await visit(drafts,{phone,kind:'owner',token,product:key,qty:3});
    const {to}=await visit(drafts+'/open',{phone,draft:token});
    const pending=await visit(to);
    assert.match(input(pending.html,manual(missing)),/value=""/);
    assert.match(input(pending.html,qty(missing)),/value="3"/);
    assert.match(pending.html,/Итог после ввода цены/);
    const form={...pickup,...pending.hidden,[qty(missing)]:3};
    await visit(to,{...form,action:'submit'},422);
    assert.equal((await one('SELECT order_id FROM ord_call_drafts WHERE token=$1',token)).order_id,null);
    form[manual(missing)]='100.01';
    const checked=await visit(to,{...form,action:'recalc'},200);
    assert.equal((await quote(checked.hidden.attempt)).total,30003);
    await visit(to,{...form,...checked.hidden,action:'submit'});
    const order=await one('SELECT id,total,items FROM orders WHERE user_id=$1',buyer.uid);
    assert.equal(+order.total,300.03);
    assert.equal(order.items[0].manualPrice,true);
    assert.equal((await one('SELECT order_id FROM ord_call_drafts WHERE token=$1',token)).order_id,order.id);
  });

  await t.test('Фасовка с нулевой ценой вне витрины доступна для отдельного заказа',async()=>{
    const link=desk+'/create/'+breeder.uid;
    const start=await open(link);
    const checked=await visit(link,{...start,addProduct:unpriced,addPrice:'980'},200);
    assert.match(checked.html,/Ручная цена/);
    const data={...pickup,...checked.hidden,[qty(unpriced)]:1,[manual(unpriced)]:'980.00'};
    await visit(link,{...data,action:'confirm'});
    const order=await one('SELECT status,total,items FROM orders WHERE user_id=$1',breeder.uid);
    assert.equal(order.status,'confirmed');
    assert.equal(+order.total,980);
    assert.equal(order.items[0].unit,98000);
    assert.deepEqual(await one('SELECT active,price::int FROM products WHERE id=$1',unpriced),{active:false,price:0});
    assert.doesNotMatch((await breeder.visit('/app/shop?q=MANUAL-2')).html,new RegExp('id="item-'+unpriced+'"'));
  });

  await t.test('Смешанный заказ пересчитывается в копейках, изменение требует новой проверки',async()=>{
    await one(`INSERT INTO v2_campaigns(title,params,starts,ends,actor) VALUES
      ('Скидка','{"mode":"percent","bps":5000,"skus":["MANUAL-1"]}',now()-interval '1 day',now()+interval '2 days',$1),
      ('1+1','{"mode":"bundle","buy":1,"free":1,"mix":true,"repeat":5,"skus":["MANUAL-1"]}',now()-interval '1 day',now()+interval '2 days',$1)`,manager.uid);
    const first={...await open(path),[qty(fixed)]:1,addProduct:missing,addPrice:'120,35'};
    const added=await visit(path,first,200);
    assert.match(input(added.html,manual(missing)),/value="120,35"/);
    assert.ok(!input(added.html,manual(fixed)));
    assert.equal((await quote(added.hidden.attempt)).total,53060);
    const lines={...added.hidden,...pickup,[qty(fixed)]:1,[qty(missing)]:2,[manual(missing)]:'110.26'};
    await visit(path,{...lines,[manual(missing)]:'-20',action:'recalc'},422);
    const checked=await visit(path,{...lines,action:'recalc'},200);
    const q=await quote(checked.hidden.attempt);
    assert.equal(q.total,63077);
    assert.equal(q.items.find(i=>i.id===missing).manualPrice,true);
    assert.ok(!q.items.find(i=>i.id===fixed).manualPrice);
    const save={...lines,...checked.hidden,action:'submit'};
    await visit(path,{...save,[manual(missing)]:'119.00'},409);
    assert.equal(await one('SELECT FROM orders WHERE user_id=$1',owner.uid),undefined);
    // Publishing the missing price between the preview and submission revokes manual entry.
    await one(`INSERT INTO sku_prices(product_id,price_type,item,variant,pack,coefficient,cents,version)
      SELECT product_id,owner,item,variant,pack,coefficient,40000,version FROM sku_prices CROSS JOIN sku_config
      WHERE product_id=$1 AND price_type=breeder`,missing);
    try{
      await visit(path,save,422);
      assert.equal(await one('SELECT FROM orders WHERE user_id=$1',owner.uid),undefined);
    }finally{
      await one('DELETE FROM sku_prices USING sku_config WHERE product_id=$1 AND price_type=owner',missing);
    }
    const created=await visit(path,save);
    const order=await one('SELECT * FROM orders WHERE user_id=$1',owner.uid);
    assert.equal(created.to,desk+'/'+order.id);
    assert.equal(order.created_by,manager.uid);
    assert.equal(+order.total,630.77);
    assert.equal(order.details.gross,63077);
    const item=order.items.find(i=>i.id===missing);
    assert.deepEqual([item.manualPrice,item.qty,item.price,item.unit,item.gross,item.cash],[true,2,110.26,11026,22052,22052]);
    assert.deepEqual([item.manual,item.base_price,item.discount,item.gift],[true,0,0,0]);
    assert.deepEqual(order.details.applied,[]);
    assert.equal(order.items.find(i=>i.id===fixed).unit,41025);
    assert.equal(await one('SELECT FROM sku_prices,sku_config WHERE product_id=$1 AND price_type=owner',missing),undefined);
    assert.equal(+(await one('SELECT price FROM products WHERE id=$1',missing)).price,7981);
    assert.deepEqual(await one('SELECT product_id,qty FROM iam_cart_items WHERE user_id=$1',owner.uid),{product_id:fixed,qty:1});
  });

  await t.test('Правка состава сохраняет ручную цену и не даёт назначить её повторно',async()=>{
    const {id}=await one('SELECT id FROM orders WHERE user_id=$1',owner.uid);
    const buyerPath='/app/orders/'+id+'/edit';
    const customer=await owner.visit(buyerPath);
    assert.doesNotMatch(customer.html,/name="(?:addPrice|manual_\d+)"/);
    const fields={[qty(fixed)]:1,[qty(missing)]:3,action:'recalc'};
    await owner.visit(buyerPath,{...customer.hidden,...pickup,...fields,[manual(missing)]:'0.01'},422);
    const work='/manager/crm/orders/'+id;
    await visit(work,{action:'start',version:(await visit(work)).hidden.version},302);
    const editPath=desk+'/'+id+'/edit';
    const editor=await visit(editPath);
    assert.doesNotMatch(editor.html,/name="(?:addPrice|manual_\d+)"/);
    await visit(editPath,{...editor.hidden,...fields,[manual(missing)]:'1'},422);
    const preview=await visit(editPath,{...editor.hidden,...fields},200);
    const changed=await quote(preview.hidden.attempt);
    assert.equal(changed.total,74103);
    await visit(editPath,{...preview.hidden,...fields,action:'submit'});
    const order=await one('SELECT total,items FROM orders WHERE id=$1',id);
    const item=order.items.find(i=>i.id===missing);
    assert.equal(+order.total,741.03);
    assert.deepEqual([item.manualPrice,item.qty,item.unit],[true,3,11026]);
    assert.deepEqual([item.manual,item.base_price,item.discount,item.gift],[true,0,0,0]);
  });
});

test('Ручную позицию нельзя сделать отдельным подарком даже после публикации такой же цены',()=>{
  const {quote}=require('../src/services/v2/calc');
  const paid={id:1,sku:'A',unit:42000,qty:2};
  const gift={id:2,sku:'B',unit:1000,qty:1};
  const rule={id:1,mode:'gift',skus:['A'],giftId:2,giftSku:'B',award:gift,buy:2,free:1,repeat:1};
  assert.equal(quote([paid,gift],[rule]).gifts,1);
  assert.equal(quote([paid,{...gift,manualPrice:true}],[rule]).gifts,0);
  assert.equal(quote([{...paid,manualPrice:true},gift],[rule]).gifts,0);
});
