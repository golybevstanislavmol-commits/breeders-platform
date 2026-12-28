const test=require('node:test');
const assert=require('node:assert/strict');
const bcrypt=require('bcryptjs');
const {startLocal}=require('../scripts/local-test');

test('CALC CAT CART · реальные маршруты изолированной версии',async t=>{
 const {base,db,password,adminPhone,close}=await startLocal({iam:true,onBlocked(){assert.fail('outbound')}});
 t.after(close);
 const one=async(sql,args)=>(await db.query(sql,args)).rows[0];
 function browser(){
  let cookie='';
  return async(path,data)=>{
    const r=await fetch(base+path,{redirect:'manual',headers:{cookie,origin:base},
     ...(data?{method:'POST',body:new URLSearchParams(data)}:{})});
    if(r.headers.has('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];
    return {status:r.status,location:r.headers.get('location'),text:await r.text()};
  };
 }
 const admin=browser(),u=browser(),other=browser();
 await admin('/login',{phone:adminPhone,password});
 const phone='+79000008890';
 const {id}=await one(`insert into users(phone,password_hash,name,referral_code)
  values ($1,$2,'Тест','shopnext') returning id`,[phone,await bcrypt.hash(password,4)]);
 await db.query("insert into iam_memberships(user_id,kind,status,basis) values ($1,'owner','approved','application')",[id]);
 for(const user of [u,other])await user('/login',{phone,password});
 const data=await db.query(`INSERT INTO products(brand,name,sku,pack,price,in_stock,stock,category,variant_group)
   VALUES ('Пример','Банка для щенков','xA','250 г',170,true,30,'Влажный корм',912),
    ('Пример','Банка для щенков','xB','500 г',240,true,8,'Влажный корм',912)
    RETURNING id`);
 const [a,b]=data.rows.map(p=>p.id);
 await db.query('insert into iam_owner_prices(product_id,price) values($1,146),($2,150)',[a,b]);
 await db.query(`UPDATE products SET image='https://example.invalid/cat.png',images='["https://example.invalid/cat.png"]' WHERE id=$1`,[a]);
 const page='/app/product/'+a,cart='/app/cart',staff='/manager/terms';
 const settings={title:'Вкусный набор',mode:'bundle',skus:'xA, xB',kind:'owner',starts:'2020-01-01',ends:'2030-01-01',
   buy:2,free:1,method:'lowest',mix:'1',combine:'1',repeat:9,priority:1};
 const form=async(user=u,pid=a)=>{
  const view=await user(cart);
  const role=JSON.parse((await user('/app/shop/status')).text);
  return {...role,product_id:pid,version:view.text.match(/data-cart-version="(\d+)"/)?.[1]};
 };
 await t.test('CALC-01 CALC-04 AC-18-02 AC-34-01 AC-61-02 · запрет клиенту, условия по дате и группе',async()=>{
  assert.equal((await u(staff,settings)).status,403);
  assert.equal((await admin(staff,settings)).status,303);
  assert.match((await u(page)).text,/Вкусный набор/);
  assert.match((await u(page)).text,/2030/);
  assert.match((await u(page)).text,/Взять 6 за 584/);
 });
 await t.test('CAT-05 AC-36-07 · две сессии и очистка просмотров',async()=>{
  await u(page);
  assert.doesNotMatch((await u(page)).text,/https:\/\/example\.invalid/);
  assert.doesNotMatch((await u('/app/shop/suggest?q=xA')).text,/https:\/\/example\.invalid/);
  const saved='/app/shop/saved';
  assert.equal((await u(saved,{...await form(),action:'favorite'})).status,303);
  assert.match((await other(saved)).text,/xA/);
  await other(saved,{...await form(other),action:'clear'});
  assert.equal((await one('select count(*)::int n from v2_views')).n,0);
  assert.equal((await one('select count(*)::int n from v2_favorites')).n,1);
 });
 await t.test('CART-02 CART-05 AC-38-06 AC-41-05 · частичный выбор и две вкладки',async()=>{
  const stale=await form(other);
  assert.equal((await u(cart,{...await form(),qty:5})).status,303);
  assert.equal((await other(cart,{...stale,set:1,qty:10})).status,409);
  assert.equal((await u(cart+'/select',{...await form(),on:0})).status,303);
  assert.match((await u(cart,{...await form(),qty:1})).text,/Заказать все 6/);
  await u(cart,{...await form(),qty:1,choice:'new'});
  const view=await u(cart);
  assert.match(view.text,/Отложено · 5/);
  assert.match(view.text,/146 ₽/);
  assert.equal((await one('select qty from iam_cart_items where user_id=$1',[id])).qty,1);
 });
 await t.test('CART-02 CALC-03 AC-38-07 AC-40-02 AC-34-06 · снимаем подарок и возвращаем выбор',async()=>{
  await u(cart,{...await form(),set:1,qty:2});
  assert.match((await u('/app/product/'+b)).text,/Добавить за 4 ₽/);
  await u(cart,{...await form(u,b),qty:1});
  assert.match((await u(cart)).text,/296 ₽/);
  await u(cart+'/select',{...await form(u,b),on:0});
  const changed=await u(cart);
  assert.match(changed.text,/Подарок пропал/);
  await u(cart+'/action',{...await form(),action:'undo'});
  assert.match((await u(cart)).text,/296 ₽/);
  assert.equal((await one('select count(*)::int n from orders')).n,0);
 });
 await t.test('CART-03 AC-39-01 AC-39-02 AC-39-03 AC-39-05 · подтверждённая замена с пересчётом',async()=>{
  const action=cart+'/action',edit={...await form(),action:'replace',target:b,qty:3};
  const r=await u(action,edit);
  assert.match(r.text,/Добавить ещё 3/);
  assert.equal((await one('select qty from iam_cart_items where product_id=$1',[a])).qty,2);
  assert.equal((await u(action,{...edit,mode:'add',confirm:'1'})).status,409);
  const fingerprint=[...r.text.matchAll(/name="fingerprint" value="([^"]+)"/g)].at(-1)[1];
  assert.equal((await u(action,{...edit,mode:'add',confirm:'1',fingerprint})).status,303);
  assert.equal((await one('select qty from iam_cart_items where product_id=$1',[b])).qty,4);
  await db.query("update products set active=false where id=$1",[b]);
  const hidden=await u(cart);
  assert.match(hidden.text,/Временно недоступен/);
  assert.doesNotMatch(hidden.text,/150 ₽/);
 });
 await t.test('CART-04 AC-41-03 · AJAX без промежуточного GET не возвращает прежнее ручное списание',async()=>{
  await db.query('UPDATE products SET active=true WHERE id=$1',[b]);
  const add=await form(u,b);
  const bump=(v)=>String(+add.version+v);
  const r=await u(cart+'/action',{...add,action:'redeem',amount:30});
  assert.equal(r.status,303);
  assert.equal((await u(cart,{...add,set:1,version:bump(1),qty:1})).status,303);
  assert.equal((await u(cart,{...add,set:1,version:bump(2),qty:4})).status,303);
  assert.equal((await one('SELECT intent FROM v2_baskets WHERE user_id=$1',[id])).intent,'15');
  assert.match((await u('/app/checkout')).text,/435 ₽/);
 });
 await t.test('CART-03 AC-39-02 · замена отложенной позиции не затрагивает выбранную упаковку',async()=>{
  const action=cart+'/action',edit={...await form(),action:'replace',target:b,qty:3};
  const r=await u(action,edit);
  const fingerprint=[...r.text.matchAll(/name="fingerprint" value="([^"]+)"/g)][0][1];
  assert.equal((await u(action,{...edit,mode:'set',confirm:'1',fingerprint})).status,303);
  const actual=await one(`SELECT qty,selected,held FROM iam_cart_items c JOIN v2_baskets USING(user_id,kind)
    WHERE user_id=$1 AND product_id=$2`,[id,b]);
  assert.deepEqual(actual,{qty:4,selected:true,held:{[b]:3}});
 });
 await t.test('CALC-03 AC-34-04 AC-40-01 · прогноз с максимальным списанием и подарок прямо в корзине',async()=>{
  const path='/app/product/'+b;
  const info=()=>form(u,b);
  const post=async data=>u(cart+'/action',{...await info(),...data});
  assert.equal((await post({action:'redeem',mode:'max'})).status,303);
  assert.match((await u(path)).text,/Взять 6 за 540 ₽/);
  assert.equal((await u(cart,{...await info(),set:1,qty:2})).status,303);
  assert.match((await u(cart)).text,/Добавить третью бесплатно/);
  await db.query('UPDATE v2_campaigns SET enabled=false');
  assert.match((await u(path)).text,/Взять 6 за 810 ₽/);
 });
 await t.test('CAT-01 AC-35-01 · покупки из сверенного архива, отмена при возврате, группа и фильтр',async()=>{
  // Without the qualified purchase, this independent SKU must win the
  // default sort. Do not rely on demo catalog ordering or seeded fixtures.
  const control=await one(`INSERT INTO products(brand,name,sku,pack,price,in_stock,stock,category,sort)
    VALUES ('Пример','Другой товар','ctrl','400 г',175,true,10,'Влажный корм',-9000) RETURNING id`);
  await db.query('INSERT INTO iam_owner_prices(product_id,price) VALUES($1,175)',[control.id]);
  await db.query(`INSERT INTO level_purchases(ref,user_id,kind,revision,credited_at,archive,cash,returned)
    VALUES('CAT-V2',$1,'owner',1,now(),true,30000,0)`,[id]);
  await db.query("INSERT INTO rep_archive_lines(ref,pid,revision,qty,ordered_at) VALUES('CAT-V2',$1,1,2,now())",[b]);
  const first=async(path='/app/shop')=>Number((await u(path)).text.match(/class="iam-tiles"><article class="iam-tile" id="item-(\d+)"/)?.[1]);
  // B bought before, A is the cheapest pack on the same card.
  assert.equal(await first(),a);
  assert.equal(await first('/app/shop?q=xA'),a);
  await db.query("UPDATE level_purchases SET returned=cash WHERE ref='CAT-V2'");
  assert.equal(await first(),control.id);
 });
 await t.test('IAM-06 CART-01 · старое сообщение о баллах и цены в данных XML скрыты на уточнении',async()=>{
  const old=await form(u,b);
  await db.query("UPDATE iam_memberships SET status='clarify',revision=revision+1 WHERE user_id=$1",[id]);
  await db.query("UPDATE v2_baskets SET notice='Списание уменьшено до 15 баллов.' WHERE user_id=$1",[id]);
  await db.query('UPDATE products SET features=$1 WHERE id=$2',[JSON.stringify([['Состав','Цена 1234 руб.'],['Вкус','Рис']]),a]);
  assert.equal((await u(cart,{...old,qty:1})).status,409);
  assert.equal((await u('/app/checkout')).status,403);
  assert.doesNotMatch((await u(cart)).text,/Списание уменьшено|баллов|Вкусный набор/);
  assert.doesNotMatch((await u(page)).text,/Цена 1234|Вкусный набор/);
 });
});
