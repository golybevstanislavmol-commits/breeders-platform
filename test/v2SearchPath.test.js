'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {purchase}=require('./v2PurchaseFixture');

test('CAT-03 · поиск по фасовке, снятие фильтра, прямой поиск и подсказки для каждой роли',async t=>{
  const {one,browser}=await purchase(t);
  const breeder=await browser('breeder'),owner=await browser('owner');
  await one('UPDATE products SET active=false');
  const {id}=await one(`INSERT INTO products(brand,name,sku,pack,price,category)
      VALUES('Клуб','Сухой корм для собак','DOG-17','15 кг',700,'dry') RETURNING id`);
  await one('INSERT INTO iam_owner_prices(product_id,price) VALUES($1,999)',id);
  const path='/app/shop',q='15 кг';
  const hints=async (who,word)=>JSON.parse((await who.visit(path+'/suggest?'+new URLSearchParams({q:word}))).html);
  for(const [who,kind,price] of [[breeder,'breeder',700],[owner,'owner',999]]){
    const data=await hints(who,'DOG-17');
    assert.equal(data.kind,kind);
    assert.equal(data.total,1);
    assert.equal(data.products[0].sku,'DOG-17');
    assert.equal(data.products[0].href,'/app/product/'+id);
    assert.equal(Number(data.products[0].price),price);
    const {html}=await who.visit(path+'?'+new URLSearchParams({q}));
    assert.ok(html.includes('class="q-note"'));
    assert.ok(html.includes('class="chip-x" href="/app/shop">15 кг '));
    assert.ok(html.includes('Искать только по словам'));
    const literal=await who.visit(path+'?'+new URLSearchParams({q,qs:q}));
    assert.ok(!literal.html.includes('class="q-note"'));
    const smart=await hints(who,q);
    const params=new URL(smart.allHref,'https://example.org').searchParams;
    assert.equal(params.get('wmin'),'15000');
    assert.equal(params.get('wmax'),'15000');
    assert.equal(params.get('qs'),q);
    const fromHint=await who.visit(smart.allHref);
    assert.ok(fromHint.html.includes('class="chip-x" href="/app/shop">15 кг '));
  }
  await one("UPDATE iam_memberships SET status='pending' WHERE user_id=$1",owner.uid);
  const pending=await hints(owner,'DOG-17');
  assert.equal(pending.status,'pending');
  assert.equal(pending.products[0].sku,'DOG-17');
  assert.ok(!('price' in pending.products[0]));
});

test('CAT-03 · буквальный поиск сохраняется при снятии фильтра и подгрузке',async t=>{
  const {one,browser}=await purchase(t);
  const {visit}=await browser('breeder');
  await one('UPDATE products SET active=false');
  await one(`INSERT INTO products(brand,name,sku,pack,price,category)
    SELECT 'Клуб','Корм для собак весом до 15 кг','LITERAL-'||n,'2 кг',128,'dry'
    FROM generate_series(1,37) n`);
  const q='15 кг';
  const {html}=await visit('/app/shop?'+new URLSearchParams({q,qs:q,brand:'Клуб'}));
  const more=html.match(/data-more href="([^"#]+)/)?.[1]?.replaceAll('&amp;','&');
  const remove=html.match(/class="chip-x" href="([^"]+)">Клуб /)?.[1]?.replaceAll('&amp;','&');
  assert.ok(more&&remove);
  for(const href of [remove,more]){
    const params=new URL(href,'https://example.org').searchParams;
    assert.equal(params.get('q'),q);
    assert.equal(params.get('qs'),q);
  }
  assert.match((await visit(remove)).html,/37 товаров/);
  const next=JSON.parse((await visit(more+'&part=1')).html);
  assert.match(next.html,/LITERAL-/);
  assert.equal(next.more,null);
  assert.equal(new URL(next.url,'https://example.org').searchParams.get('qs'),q);
});

test('CAT-03 · товары без цены идут последними и не входят в счётчики при фильтре по цене',async()=>{
  const {search}=require('../src/services/v2/iamShop');
  const iam={kind:'owner',status:'approved'};
  const all=[null,680,450].map((price,id)=>({
    id:id+1,brand:'Клуб',name:'Корм для собак',pack:'5 кг',category:'dry',price,features:[],in_stock:true,
  }));
  for(const query of [{pmax:'700'},{q:'до 700 руб'}]){
    const limited=await search(all,iam,query);
    assert.equal(limited.cards.length,2);
    assert.equal(limited.facets.brand.get('Клуб'),2);
    const hints=await search(all,iam,query,null,false);
    assert.equal(hints.cards.length,2);
  }
  for(const [sort,prices] of [['cheap',[450,680,null]],['expensive',[680,450,null]]]){
    const {cards}=await search(all,iam,{sort});
    assert.deepEqual(cards.map(p=>p.price),prices);
  }
});
