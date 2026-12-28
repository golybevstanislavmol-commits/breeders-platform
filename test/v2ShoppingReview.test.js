'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {purchase,val}=require('./v2PurchaseFixture');

test('CAT и CART · проверка пути выбора и замены фасовки', async t=>{
 const {one,browser}=await purchase(t);
 const buyer=await browser('breeder');
 const {uid,visit}=buyer;
 const cart='/app/cart',action=cart+'/action';
 await one('UPDATE products SET active=false');
 const pack=async (sku,pack,price,group)=> (await one(`INSERT INTO products(brand,name,sku,pack,price,category,variant_group,features)
    VALUES ('Клуб','Корм для собак',$1,$2,$3,'dry',$4,'[["Размер породы","Крупная"],["Особые потребности","Чувствительное пищеварение"]]') RETURNING id`,
    sku,pack,price,group)).id;
 const a=await pack('SHOP-A','10 кг',1500,701), b=await pack('SHOP-B','15 кг',2000,701);
 const c=await pack('SHOP-C','3 кг',900,702);
 async function data(pid=a){
  const {html}=await visit(cart);
  return {...JSON.parse((await visit('/app/shop/status')).html),version:html.match(/data-cart-version="(\d+)"/)[1],product_id:pid};
 }
 const state=pid=>one('SELECT qty,selected FROM iam_cart_items WHERE user_id=$1 AND product_id=$2',uid,pid);
 const forms=html=>[...html.matchAll(/<form[^>]*>[\s\S]*?<\/form>/g)].map(m=>val(m[0]));
 await visit(cart,{...await data(),qty:6});
 await t.test('CAT-02 CAT-04 AC-33-03 AC-33-04 AC-33-07 AC-36-02 · выбор в выдаче без замены корзины',async()=>{
   const home=(await visit('/app/shop')).html;
   assert.match(home,/class="iam-categories"/);
   assert.match(home,/aria-label="Увеличить на 1"/);
   assert.match(home,/aria-label="Уменьшить на 1"/);
   const second=(await visit('/app/shop?variant='+b)).html;
   assert.match(second,new RegExp('class="iam-tile" id="item-'+b+'"'));
   assert.match(second,/SHOP-B/);
   assert.doesNotMatch(second,/SHOP-A/);
   const request='/app/shop?variant='+b+'&tile='+b;
   const part=JSON.parse((await visit(request)).html);
   assert.equal(part.html,second.match(new RegExp('<article class="iam-tile" id="item-'+b+'">[^]*?</article>'))[0]);
   assert.equal(part.cartVersion,(await data()).version);
   assert.equal(part.context,(await data()).context);
   for(const extra of ['&tile='+b,'&q=missingproduct','&part=1'])await visit(request+extra,null,409);
   await visit('/app/shop?variant='+a+'&tile='+b,null,409);
   const product=(await visit('/app/product/'+b)).html;
   assert.match(product,/Чувствительное пищеварение/);
   assert.match(product,/Крупная/);
   assert.deepEqual(await state(a),{qty:6,selected:true});
   assert.equal(await state(b),undefined);
 });
 await t.test('CART-03 AC-39-01 AC-39-02 · сохранить 60 кг, число упаковок или свой вариант с пересчётом',async()=>{
   const edit={...await data(),action:'replace',target:b,qty:5};
   const odd=await pack('SHOP-D','7 кг',950,701);
   assert.doesNotMatch((await visit(action,{...edit,target:odd},200)).html,/Сохранить вес/);
   const {html}=await visit(action,edit,200);
   assert.match(html,/Сохранить вес/);
   assert.match(html,/Сохранить количество/);
   assert.match(html,/4 шт. · 60 кг/);
   assert.match(html,/6 шт. · 90 кг/);
   assert.match(html,/5 шт. · 75 кг/);
   const choose=forms(html).find(x=>x.qty==='4');
   assert.ok(choose?.fingerprint);
   assert.equal((await state(a)).qty,6);
   assert.equal(await state(b),undefined);
   await visit(action,{...choose,qty:6,confirm:1},409);
   await one('UPDATE products SET price=2300 WHERE id=$1',b);
   await visit(action,{...choose,confirm:1},409);
   const fresh=forms((await visit(action,edit,200)).html).find(x=>x.qty==='4');
   await visit(action,{...fresh,confirm:1});
   assert.equal((await state(b)).qty,4);
   await visit(action,{...await data(b),action:'undo'});
 });
 await t.test('CART-02 AC-38-04 AC-38-07 AC-41-05 · выбор всех, счётчик, отмена, другая вкладка',async()=>{
   await visit(cart,{...await data(c),qty:2});
   const before=await data();
   const page=(await visit(cart)).html;
   assert.match(page,/Снять все/);
   assert.match(page,/role="checkbox" aria-checked="true"/);
   await one('UPDATE products SET active=false WHERE id=$1',c);
   await visit(action,{...before,action:'deleteSelected',confirm:1});
   assert.equal((await state(c))?.qty,2);
   await visit(action,{...await data(),action:'undo'});
   await one('UPDATE products SET active=true WHERE id=$1',c);
   await visit(action,{...await data(),action:'selectAll',on:0});
   assert.equal((await state(c)).selected,false);
   assert.equal((await state(a)).selected,false);
   assert.doesNotMatch((await visit(cart)).html,/href="\/app\/checkout"/);
   await visit(action,{...before,action:'selectAll',on:1},409);
   await one('UPDATE products SET active=false WHERE id=$1',c);
   await visit(action,{...await data(),action:'selectAll',on:1});
   assert.equal((await state(c)).selected,false);
   assert.equal((await state(a)).selected,true);
   await visit(cart,{...await data(),set:1,qty:6,step:'inc'});
   assert.equal((await state(a)).qty,7);
   await visit(cart,{...await data(),set:1,qty:7,step:'dec'});
   assert.equal((await state(a)).qty,6);
   await visit(cart,{...await data(),set:1,qty:6,step:'bad'},422);
   await visit(action,{...await data(),action:'selectAll',on:'bad'},422);
   await visit(cart,{...await data(),set:1,qty:1});
   await visit(cart,{...await data(),set:1,qty:1,step:'dec'});
   assert.equal(await state(a),undefined);
   await visit(action,{...await data(),action:'undo'});
   assert.deepEqual(await state(a),{qty:1,selected:true});
 });
 await t.test('CART-01 AC-05-03 AC-38-01 · подсказка и выбор без суммы и оформления',async()=>{
   await one("UPDATE iam_memberships SET status='pending',revision=revision+1 WHERE user_id=$1",uid);
   const {html}=await visit(cart);
   assert.match(html,/Корзина сохранена. После одобрения/);
   assert.doesNotMatch(html,/₽|баллов|К оформлению/);
   const pending=JSON.parse((await visit('/app/shop?variant='+a+'&tile='+a)).html);
   assert.equal(pending.status,'pending');
   assert.doesNotMatch(pending.html,/₽|баллов|К оформлению/);
 });
});

test('CART-04 AC-20-05 AC-40-06 · у списания видны полученный уровень и защита порога',()=>{
 const {cartPage}=require('../src/v2ShopViews');
 const loyalty={current:{name:'Старт'},tier:{name:'Золото'},protectedThreshold:true,
    rateBps:500,maxRedeem:150,redeem:150,earned:50};
 const html=String(cartPage({status:'approved'},{selected:[],rows:[],total:1000,
    q:{gross:115000,gifts:0,discount:0,alternatives:[]},loyalty},false));
 assert.match(html,/С этим заказом уровень «Золото» · начислим 5%/);
 assert.match(html,/Чтобы сохранить повышение уровня, можно списать не больше 150 баллов/);
});
