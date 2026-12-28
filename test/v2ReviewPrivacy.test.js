'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {purchase}=require('./v2PurchaseFixture');
const path='/app/reviews';
async function setup(t){
  const {one,admin,browser}=await purchase(t);
  const author=await browser('breeder');
  const {id:productId}=await one(`INSERT INTO products(brand,name,sku,pack,price,in_stock,stock)
    VALUES ('Тест','Корм','RATING','1 кг',1000,true,100) RETURNING id`);
  const review={action:'submit',productId,rating:1,body:'Не подошло. Заказ на 2 кг, привезли домой за 3 дня.'};
  const current=()=>one('SELECT id,revision,status,body FROM home_reviews WHERE user_id=$1',author.uid);
  return {admin,browser,author,one,review,current,product:'/app/product/'+productId};
}

test('HOME-05 AC-59-01 AC-59-02 · адрес и код заказа не проходят в отзыв или правку',async t=>{
  const {admin,author,review,current}=await setup(t);
  for(const body of ['ул. Лесная, д. 12','Привезли на улицу Лесную, 12','Лесная, дом 12',
    'Заказ LL-12345','Номер заказа АБ-1287','Номер 00УТ-019771','ул.Лесная 12']){
    const res=await author.visit(path,{...review,body},422);
    assert.match(res.html,/Уберите контакты, адрес и номер заказа/);
  }
  assert.equal(await current(),undefined);
  await author.visit(path,review);
  const {id,revision}=await current();
  await author.visit(path,{...review,action:'draft',id,revision,body:'Заказ LL-12345'},422);
  assert.deepEqual(await current(),{id,revision,status:'pending',body:review.body});
  await admin.visit('/admin/home',{id,revision,action:'approve'});
  assert.equal((await current()).status,'approved');
});

test('HOME-06 AC-36-05 AC-59-05 · жалоба только на чужую публикацию, скрытие до сверки',async t=>{
  const {admin,browser,author,one,review,current,product}=await setup(t);
  const reader=await browser('breeder');
  await author.visit(path,review);
  const pending=await current();
  await admin.visit('/admin/home',{action:'approve',id:pending.id,revision:pending.revision});
  const {id,revision}=await current();
  const article=async actor=>(await actor.visit(product+'?viewer='+reader.uid)).html.match(/<article class="panel" id="review-\d+">[^]*?<\/article>/)?.[0];
  assert.match(await article(author),/Не подошло/);
  assert.doesNotMatch(await article(author),/Пожаловаться|value="report"/);
  assert.match(await article(reader),/Пожаловаться/);
  const report={action:'report',id,revision,reason:'Фотография другого участника'};
  await author.visit(path,report,404);
  assert.equal((await current()).status,'approved');
  await reader.visit(path,report);
  assert.equal((await current()).status,'reported');
  assert.equal(await article(reader),undefined);
  assert.equal((await one('SELECT count(*)::int AS n FROM home_reports WHERE review_id=$1',id)).n,1);
});

test('HOME-05 HOME-06 AC-59-01 AC-59-02 · адрес в ранее отправленном отзыве требует правки до публикации',async t=>{
  const {one,author,admin,review,current,product}=await setup(t);
  const {id,revision}=await one(`INSERT INTO home_reviews(user_id,kind,product_id,rating,body)
    VALUES($1,'breeder',$2,3,'Доставка на ул. Лесная, д. 12') RETURNING id,revision`,author.uid,review.productId);
  await admin.visit('/admin/home',{action:'approve',id,revision},422);
  assert.equal((await current()).status,'pending');
  assert.doesNotMatch((await author.visit(product)).html,/Лесная/);
  await admin.visit('/admin/home',{action:'return',id,revision,reason:'Уберите адрес доставки'});
  assert.match((await author.visit(path)).html,/Уберите адрес доставки/);
  assert.equal((await one("SELECT count(*)::int AS n FROM level_lots WHERE source LIKE 'review:%'")).n,0);
});
