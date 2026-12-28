'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {purchase}=require('./v2PurchaseFixture');

test('CAT-03 AC-35-02 AC-35-04 AC-35-05 AC-35-06 AC-35-07 · свойства фасовки, подсказки, счётчик и закрытые акции',async t=>{
 const {one,manager,browser}=await purchase(t);
 const {visit}=await browser('breeder');
 const pending=await browser('owner');
 await one("UPDATE iam_memberships SET status='pending' WHERE user_id=$1",pending.uid);
 await one('UPDATE products SET active=false');
 async function pack(sku,weight,size,need){
   return (await one(`INSERT INTO products(brand,name,sku,pack,price,variant_group,features)
     VALUES('Клуб','Корм для собак',$1,$2,1200,701,$3) RETURNING id`,sku,weight,
     JSON.stringify([['Размер породы',size],['Особые потребности',need],['Назначение','Для щенков']]))).id;
 }
 const a=await pack('TRAIT-A','10 кг','Крупная','Чувствительное пищеварение');
 const b=await pack('TRAIT-B','15 кг','Средняя','Контроль веса');
 await one(`INSERT INTO v2_campaigns (title,params,starts,ends,actor) VALUES
   ('Для щенков','{"mode":"percent","bps":1500,"skus":["TRAIT-A"]}',now()-interval '1 day',now()+interval '2 days',$1)`,manager.uid);
 const shop='/app/shop';
 const count=async(filters,request=visit)=>JSON.parse((await request(shop+'/count?'+new URLSearchParams(filters))).html).n;
 const {html}=await visit(shop);
 for(const s of ['Размер породы','Назначение','Особые потребности','Крупная','Средняя','Чувствительное пищеварение','Наличие','Акции','type="range"','10000,15000','Поиск по брендам','data-filter-open'])
   assert.ok(html.includes(s),s);
 assert.equal(await count({}),1);
 assert.equal(await count({wmin:15000,breedSize:'Крупная'}),0);
 assert.equal(await count({wmin:15000,breedSize:'Средняя'}),1);
 assert.equal(await count({wmin:15000,promo:'1'}),0);
 assert.equal(await count({promo:'1'}),1);
 assert.equal(await count({purpose:'Для щенков',need:'Контроль веса',breedSize:'Средняя'}),1);
 assert.equal(await count([['breedSize','Крупная'],['breedSize','Средняя'],['need','Контроль веса']]),1);
 const match=await visit(shop+'?'+new URLSearchParams({need:'Контроль веса'}));
 assert.ok(match.html.includes('id="item-'+b+'"'));
 assert.ok(match.html.includes('data-variant="'+a+'"'));
 const suggest=JSON.parse((await visit(shop+'/suggest?'+new URLSearchParams({q:'TRAIT-A',need:'Контроль веса'}))).html);
 assert.equal(suggest.total,0);
 const hidden=await pending.visit(shop+'?promo=1');
 assert.doesNotMatch(hidden.html,/name="promo"|Акци|₽|pmin|pmax/);
 assert.equal(await count({promo:'1',wmin:15000},pending.visit),1);
});
