'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {openMemory}=require('../v2Memory.cts');
const ledger=require('../v2Ledger.cts');
const {runs,moscowDay}=require('../../src/delivery/runs');
const {render,summary}=require('../logisticsRuns.cts');

test('Рейсы в отдельной БД V2',async t=>{
  const local=await openMemory();
  t.after(()=>local.close());
  await local.query('CREATE SCHEMA v2');
  await ledger.install(local);
  await local.exec(`INSERT INTO users(id,phone,name,password_hash,referral_code)
    VALUES(1,'+79000000001','Покупатель','!','ref1');
    INSERT INTO products(id,brand,name,sku,pack,weight,price)
      VALUES(1,'Тест','Корм','A','2 кг',2.1,100),(2,'Тест','Банка','B','100 г',NULL,20);
  `);
  const day='2027-01-08',later='2027-01-09';
  const zone={warehouse:'Москва',route:'Центр <1>',zoneId:'42'};
  const legacy=(id,details,item,status='new',warehouse=null)=>local.query(
    `INSERT INTO public.orders(id,user_id,items,address,total,points_used,status,details,warehouse_status)
    VALUES($1,1,$2,'Дом <1>',200.15,10,$3,$4,$5)`,
    [id,JSON.stringify([item]),status,details,warehouse]);
  const a={sku:'A',product_id:1,qty:2};
  const b={sku:'B',id:2,qty:3};
  const courier={method:'courier',delivery:zone,date:day,delivery_price:100};
  await legacy(1,courier,a,'confirmed','to_ship');
  await legacy(2,{...zone,method:'delivery',date:day,version:2,gross:25100,discount:1000,
    feeCents:5000,interval:'11–12'},b);
  await legacy(3,{...courier,method:'pickup'},a);
  await legacy(4,courier,a,'cancelled');
  await legacy(5,{...courier,date:later},a,'delivered');
  await legacy(6,{method:'courier'},a);

  const insert=async(id,actor,details={},item=b,status='new')=>{
    const key=randomUUID();
    await local.query(`INSERT INTO v2.orders(id,number,checkout_key,request_hash,channel,actor_id,
      actor_role,acting,user_id,kind,items,details,goods_cents,fee_cents,total_cents,status)
      VALUES($1,$2,$3,repeat('a',64),'desk',$4,'admin',false,1,'owner',$5,$6,12345,505,12850,$7)`,
      [id,ledger.number(id),key,actor,JSON.stringify([item]),{
        version:2,method:'delivery',orderWarehouse:'Варшавка',route:zone.route,zoneId:42,date:day,
        street:'Секретная '+id,recipientPhone:'+79000000001',intercom:'Скрытый код',...details},status]);
    return key;
  };
  const own=await insert(101,7,{requestedDate:true});
  const other=await insert(102,8,{route:'Юг',zoneId:'22',orderWarehouse:'СПБ'}, {id:1,sku:'Z',qty:4,pack:'500 мл'},'prepared');
  const assigned=await insert(103,8,{onec_manager_id:7,date:later});
  await insert(104,7,{method:'pickup'});
  await insert(105,7,{},b,'delivered');
  await insert(106,7,{},b,'cancelled');
  await insert(107,7,{date:'',route:'Запад'},{id:1,sku:'A',qty:2,pack:'0,75 кг'});
  const db={query(sql,values){
    assert.match(sql,/^\s*SELECT\b/i);
    assert.doesNotMatch(sql,/\b(?:INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE|CREATE)\b/i);
    return local.query(sql,values);
  }};

  await t.test('Отчёт старого сайта сохраняет формат, расчёт и ссылки',async()=>{
    const original=String(await runs(local,day));
    assert.match(original,/Заказов — 2 · 441,15 ₽ · 4,2 кг/);
    assert.match(original,/href="\/admin\/desk\/1"/);
    assert.match(original,/href="\/manager\/v2-orders\/2"/);
    assert.match(original,/без данных о весе — 3 шт/);
  });
  await local.query('SET search_path=pg_catalog');
  await t.test('Один рейс объединяет оба формата копии и новые заказы, не включает самовывоз и закрытые',async()=>{
    const page=await render({db,day,viewerId:'7'});
    assert.match(page,/Заказов в работе — 4/);
    assert.match(page,/Москва · Центр &lt;1&gt;/);
    assert.match(page,/Заказов — 3 · 564,6 ₽ · 4,8 кг/);
    assert.match(page,/из них по фасовке ≈ 0,6 кг/);
    assert.match(page,/без данных о весе — 4 шт/);
    assert.match(page,/К отгрузке/);
    assert.match(page,/Подготовлен/);
    assert.match(page,/11–12/);
    assert.match(page,/дата на согласовании/);
    assert.match(page,/\/orders\/1"/);
    assert.match(page,/\/orders\/2"/);
    assert.match(page,/Дом &lt;1&gt;/);
    assert.ok(page.includes('/v2/orders/'+own));
    assert.match(page,/Секретная 101/);
    assert.match(page,/KM-000102/);
    assert.ok(!page.includes(other));
    assert.doesNotMatch(page,/Секретная 102|Скрытый код|79000000001|KM-00010[3456]|style=|\/admin\/desk|\/manager\/v2-orders/);
    assert.match(page,/Без даты · 2/);
    const assignedPage=await render({db,day:later,viewerId:7});
    assert.ok(assignedPage.includes('/v2/orders/'+assigned));
    const anonymous=await render({db,day});
    assert.doesNotMatch(anonymous,/\/v2\/orders|Секретная/);
  });
  await t.test('Один фильтр по дню, складу и маршруту сохраняет выбор при переходе по календарю',async()=>{
    const page=await render({db,day,viewerId:7});
    const form=page.match(/<form[^>]*>[\s\S]*?<\/form>/)[0];
    assert.equal((form.match(/<button/g)||[]).length,1);
    assert.match(form,/name="day"[\s\S]*name="warehouse"[\s\S]*name="route"/);
    assert.doesNotMatch(form,/Дом &lt;|Секретная|Скрытый код|79000000001/);
    const warehouse=form.match(/value="([a-f0-9]{16})">Москва</)[1];
    const route=form.match(/value="([a-f0-9]{16})">Центр &lt;1&gt;</)[1];
    const spb=form.match(/value="([a-f0-9]{16})">Санкт-Петербург</)[1];
    const filtered=await render({db,day,warehouse,route,viewerId:7});
    assert.match(filtered,/Заказов в работе — 3/);
    assert.match(filtered,/08.01.2027 · 3/);
    assert.match(filtered,/09.01.2027 · 1/);
    assert.ok(filtered.includes('?day='+later+'&amp;warehouse='+warehouse+'&amp;route='+route));
    assert.match(filtered,/selected="">Центр &lt;1&gt;/);
    assert.doesNotMatch(filtered,/KM-000102/);
    assert.match(await render({db,day,warehouse:spb}),/Заказов в работе — 1/);
    assert.match(await render({db,day,route,warehouse:spb}),/Заказов в работе — 0/);
    const pending=await render({db,day:'pending',route:'none'});
    assert.match(pending,/Заказов в работе — 1/);
    assert.doesNotMatch(pending,/<input name="day"[^>]*required/);
    const bad=await render({db,day,route:'<script>invalid</script>'});
    assert.doesNotMatch(bad,/invalid|<script>|KM-00010/);
  });
  await t.test('Диагностика содержит только даты и счётчики, стоимость товаров без доставки',async()=>{
    assert.deepEqual(await summary({db,day}),{day,orders:4,runs:2,grams:4800,estimatedGrams:600,
      missingUnits:4,totalCents:68805,activeOrders:7,latestDay:later,historicalDay:later,historicalOrders:2});
    assert.equal((await summary({db,day:later})).historicalOrders,1);
    assert.equal((await summary({db,day:'2027-02-30'})).day,moscowDay(1));
  });
  await t.test('Копия без колонки веса, фасовки, дата не согласована',async()=>{
    await local.query('ALTER TABLE public.products DROP COLUMN weight');
    const s=await summary({db,day:'pending'});
    assert.equal(s.orders,2);
    assert.equal(s.grams,5500);
    assert.equal(s.estimatedGrams,s.grams);
    assert.equal(s.missingUnits,0);
    const page=await render({db,day:'pending',viewerId:7});
    assert.match(page,/Согласовать дату/);
    assert.match(page,/согласовать стоимость доставки/);
    assert.match(page,/Без назначенного маршрута/);
    assert.match(page,/≈ 1,5 кг/);
    assert.doesNotMatch(page,/NaN|Infinity/);
  });
  await t.test('Без открытых рейсов дата истории остаётся проверяемой, без сведений о получателе',async()=>{
    await local.query("UPDATE public.orders SET status='delivered' WHERE status<>'cancelled'");
    await local.query("UPDATE v2.orders SET status='delivered'");
    const info=await summary({db,day:later});
    assert.equal(info.activeOrders,0);
    assert.equal(info.latestDay,null);
    assert.equal(info.historicalDay,later);
    assert.equal(info.historicalOrders,1);
    assert.equal(info.orders,0);
    assert.equal(info.runs,0);
    const page=await render({db,day:later,viewerId:7});
    assert.match(page,/Заказов в работе — 0/);
    assert.doesNotMatch(page,/KM-|Секретная|Дом &lt;1&gt;|\/orders\//);
  });
});
