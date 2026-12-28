'use strict';
const {iamEnabled}=require('../../config');
const {ensure,lockAdmin,audit}=require('./sku');

// Никаких идентификаторов, цен или количеств из формы.
const samples=require('../../../data/test-catalog.json').map(({external_id,sku,brand,name,pack,price},i)=>({
  external_id,sku,brand,name,pack,price,owner_price:3100+i*25,available:[12,5,1,0][i%4]
}));
const eligible=`SELECT p.id,p.external_id,p.sku,p.warehouse,f.available
  FROM jsonb_to_recordset($1) AS f(external_id text,sku text,brand text,name text,pack text,
    price numeric,owner_price numeric,available int)
  JOIN sku_demo_eligible p USING (external_id,sku,brand,name,pack,price,owner_price)
  WHERE NOT EXISTS (SELECT FROM sku_content m WHERE m.product_id=p.id)`;

async function installed(db){
  return (await db.query("SELECT FROM sku_history WHERE action='demo-stock'")).rowCount>0;
}

async function status(db){
  const applied=await installed(db);
  const query=applied?'SELECT count(*)::int AS n FROM sku_inventory WHERE demo':
    `SELECT count(*)::int AS n FROM (${eligible}) candidates`;
  const {rows:[{n}]}=await db.query(query,applied?[]:[JSON.stringify(samples)]);
  return {applied,count:n};
}

async function install(db,actor,body){
  ensure(iamEnabled(),'Нет доступа.',403);
  ensure(body.confirm==='yes','Подтвердите загрузку тестовых остатков.');
  // Та же блокировка, что и у импорта, настроек и правок карточек.
  const cfg=await lockAdmin(db,actor);
  if(await installed(db))return;
  ensure(body.revision===String(cfg.revision),'Настройки изменились. Обновите страницу.',409);
  const {rowCount}=await db.query(`INSERT INTO sku_demo_stock(product_id,external_id,sku,warehouse,available)
    ${eligible} ORDER BY p.id ON CONFLICT DO NOTHING`,[JSON.stringify(samples)]);
  ensure(rowCount,'Нет подходящих тестовых товаров. Проверьте настройки и импорт.',409);
  await audit(db,actor,'demo-stock',null,String(rowCount));
}
module.exports={samples,status,install};
