const test=require('node:test');
const assert=require('node:assert/strict');
const {calculate,active,orderItems,publicRule}=require('../src/productOffers');
const {totalFor}=require('../src/money');
const redeem=require('../public/deskRedemption');
const {startLocal}=require('../scripts/local-test');

const rule={id:1,version:1,title:'Корм',brands:['KLATZ!'],ids:[2],exclude:[3],mode:'pct',pct:20};
const food={id:1,brand:'KLATZ!',price:2530.45,qty:3};
const extra={id:2,brand:'FINT',price:150,qty:1};

test('Скидки по марке и артикулу, исключения, свои цены, порог и выбор одной акции',()=>{
 const basket=[food,extra,{...food,id:3,price:100,qty:1},{...extra,id:4,brand:food.brand,base_price:200}];
 const original=structuredClone(basket);
 const percent=calculate(basket,[rule]);
 assert.equal(percent.saving,1548.27);
 assert.equal(percent.items[2].offerPrice,undefined);
 assert.equal(percent.items[3].offerPrice,undefined);
 const threshold={...rule,id:2,mode:'min',scope:'items',min:7900,pct:25};
 assert.equal(calculate(basket,[threshold]).offer,null);
 const offer={...threshold,scope:'cart'};
 assert.equal(calculate(basket,[rule,offer]).offer.id,2);
 assert.equal(calculate(basket,[{...rule,id:3},rule]).offer.id,1);
 const fixed={...rule,mode:'fixed',fixed:1800,id:3};
 const q=calculate(basket,[rule,fixed,offer]);
 assert.equal(q.offer.id,3);
 assert.equal(q.total,5800);
 assert.equal(q.total,totalFor(orderItems(q.items)));
 assert.deepEqual(basket,original);
 assert.equal(calculate(basket,[{...rule,enabled:false}]).offer,null);
});

test('1 + 1 и 2 + 1, смешанные наборы, повторы и списание баллов после скидки',()=>{
 const r={...rule,mode:'two',group:'sku',repeat:true};
 const q=calculate([food],[r]);
 assert.equal(q.total,5060.9);
 assert.equal(q.offer.freeQty,1);
 assert.equal(redeem(q.items,{maxPct:10,earnPct:5,balance:600},200).limit,506);
 assert.equal(redeem.fits(q.items,q.total,200),true);
 assert.equal(redeem.fits([{qty:3,price:10}],30,1),false);
 const lines=[{...food,qty:2},{...extra,qty:4}];
 assert.equal(calculate([{...food,qty:2,price:0.01}],[{...r,mode:'one'}]).offer,null);
 const mix={...r,group:'mix'};
 assert.equal(calculate(lines,[mix]).saving,300);
 assert.equal(calculate(lines,[{...mix,repeat:false}]).saving,150);
 const one=calculate(lines,[{...r,mode:'one'}]);
 assert.equal(one.saving,2830.45);
 assert.equal(one.total,totalFor(one.items));
 const prices=b=>calculate(b,[mix]).items.map(p=>[p.id,p.offerTotal]).sort();
 assert.deepEqual(prices(lines),prices([...lines].reverse()));
});

test('Подарок сохраняет сумму и единицы, ограничен наличием, не участвует в своём условии',()=>{
 const gift={...rule,mode:'gift',buy:1,bonus:2,gift:extra.id,giftProduct:{...extra,stockLimit:7},repeat:true};
 const q=calculate([food,extra],[gift]);
 assert.equal(q.items.length,2);
 assert.equal(q.items[1].qty,7);
 assert.equal(q.items[1].offerGiftQty,6);
 assert.equal(q.total,7741.35);
 assert.equal(totalFor(q.items),q.total);
 assert.equal(q.saving,900);
 assert.equal(calculate([{...food,qty:4}],[gift]).offer,null);
 assert.equal(calculate([extra],[gift]).offer,null);
 assert.equal(calculate([food],[{...gift,giftProduct:null}]).offer,null);
});

test('Выбор по московскому дню, каналу, складу, уровню и первому заказу',async t=>{
 const {db,close}=await startLocal();
 t.after(close);
 const userId=(await db.query('SELECT id FROM users WHERE is_admin LIMIT 1')).rows[0].id;
 const insert=async(r,start=0,end=0)=>db.query(`INSERT INTO product_offers(title,starts_on,ends_on,rule)
  SELECT 'Тест',d+$1::int,d+$2::int,$3 FROM (SELECT (now() AT TIME ZONE 'Europe/Moscow')::date d) t`,[start,end,r]);
 await insert({channel:'all'},1,3);
 await insert({channel:'all'},-2,-1);
 await insert({channel:'desk',warehouse:'Краснодар',tier:7,first:true,brands:['KLATZ!'],mode:'two'});
 const opts={channel:'desk',userId,tierId:7,warehouse:'Краснодар'};
 const rules=await active(db,opts);
 assert.equal(rules.length,1);
 assert.equal(publicRule(rules[0]).tier,undefined);
 assert.equal((await active(db,{...opts,channel:'shop'})).length,0);
 assert.equal((await active(db,{...opts,tierId:6})).length,0);
 assert.equal((await active(db,{...opts,warehouse:'СПБ'})).length,0);
 await db.query("INSERT INTO orders(user_id,items,address,total) VALUES ($1,'[]','',100)",[userId]);
 assert.equal((await active(db,opts)).length,0);
});
