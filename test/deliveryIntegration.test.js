const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startLocal } = require('../scripts/local-test');
const { applyDelivery, issueTicket } = require('../src/delivery/ticket');
const { ckadFile, mkadFile } = require('../src/delivery/config');

test('После 14:00 МСК старый расчёт не даёт заказать закрытый рейс', () => {
  const before = new Date('2026-12-18T10:59:50Z'), after = new Date('2026-12-18T11:00:00Z');
  const addr = {city:'Москва',street:'Ленина, 10'};
  const cfg = {delivery:{enabled:true, revision:'test', zones:[{id:'one',active:true,days:[1,2,3,4,5,6,7],price:100}]}};
  const ticket = { delivery_ticket: issueTicket(1,'test',addr,300,'one',before) };
  const submit = (date, time) => applyDelivery(cfg, { addr, method:'courier',date }, ticket, 300, 1, time);
  assert.equal(submit('2026-12-19',before),undefined);
  assert.match(submit('2026-12-19',after), /рейс недоступен/);
  assert.equal(submit('2026-12-20',after),undefined);
  assert.match(submit('2026-12-20',new Date('2026-12-18T11:30:00Z')), /устарел/);
  const pickup = {method:'pickup'};
  assert.equal(applyDelivery(cfg, pickup, {}, 300, 1),undefined);
  assert.equal(pickup.delivery_price,0);
});

test('Логистика, оформление и работа с рейсами в локальной PostgreSQL', async t => {
  const { base, db, adminPhone, password, close } = await startLocal();
  t.after(close);
  function session() {
    let cookie = '';
    return async (url, data, json = false) => {
      const headers = { cookie, origin:base };
      if (json) headers['content-type']='application/json';
      const r = await fetch(base + url, { redirect:'manual', headers, method:data?'POST':'GET',
        body:data && (json?JSON.stringify(data):new URLSearchParams(data)) });
      cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
      const text = await r.text();
      return { status:r.status, to:r.headers.get('location'), text, data:r.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : null };
    };
  }
  const guest=session(), buyer=session(), admin=session(), manager=session();
  const post=async(call,url,data,status=200)=>{
    const r=await call(url,data,true);
    assert.equal(r.status,status,r.text.slice(0,200));
    return r.data;
  };
  const one=async(sql,params)=>(await db.query(sql,params)).rows[0];
  const root='/admin/delivery', quote='/app/delivery/quote', desk='/manager/orders';
  assert.equal((await admin('/login',{phone:adminPhone,password})).to,'/admin');
  assert.equal((await buyer('/register',{phone:'70000000001',password,consent:1,name:'Тест'})).to,'/app');
  const {id}=await one("SELECT id FROM users WHERE phone='+70000000001'");
  const m=await one(`INSERT INTO users (phone, name, role, password_hash, referral_code)
    SELECT '+79000000011','Менеджер','manager',password_hash,$1 FROM users WHERE is_admin LIMIT 1 RETURNING id,phone`,[randomUUID()]);
  await db.query("INSERT INTO analytics_actions(subject,manager,result,note) VALUES ($1,$2,'assigned','')",['u'+id,m.id]);
  assert.equal((await manager('/login',{phone:m.phone,password})).to,'/manager/orders');
  const p=await one(`INSERT INTO products(brand,name,sku,pack,price,stock,weight)
    VALUES ('KLATZ!', 'Корм', '987654321', '1,5 кг', 512.29, 0,1.55) RETURNING id,price`);
  await buyer('/app/cart',{product_id:p.id,qty:1});
  const page=await admin(root);
  assert.equal(page.status,200);
  const token=page.text.match(/id="delivery-admin"[^>]+data-token="([^"]+)"/)[1];
  const {config, revision}=JSON.parse(page.text.match(/data-state="([^"]+)"/)[1].replaceAll('&quot;','"'));
  const input={city:'Рязанская область, Рязань', street:'ул. Ленина, д. 5', goods:p.price};
  const query=input.city+', '+input.street;
  const check=(data={})=>post(admin,root+'/check',{token,query,goods:input.goods,...data});
  const zone=config.zones.find(z=>z.id==='mk-2-3');
  const checkout=async()=>{
    const page=await buyer('/app/checkout');
    assert.equal(page.status,200);
    return page.text.match(/name="checkout_key" value="([^"]+)"/)[1];
  };
  const initialKey=await checkout();

  await t.test('Сводка и пробный расчёт по исходному контуру ЦКАД не включают расчёт клиентам', async()=>{
    assert.match(page.text,/Сводка маршрутов/);
    assert.match(page.text,/Проверить с ЦКАД/);
    const file = await fetch(base + '/' + ckadFile);
    assert.equal(file.status,200);
    const { geometry, properties } = await file.json();
    assert.match(properties.attribution,/OpenStreetMap/);
    const template = config.zones.find(z => z.id === 'mk-ckad');
    assert.deepEqual(geometry.coordinates[0], [...template.polygon,template.polygon[0]]);
    const inner = config.zones.find(z => z.id === 'mk-mkad');
    const source = await (await fetch(base + '/' + mkadFile)).json();
    assert.deepEqual(source.geometry.coordinates[0],[...inner.polygon,inner.polygon[0]]);
    const trial = structuredClone(config);
    trial.zones.find(z => z.id === template.id).active = false;
    const inside = {query:'55.75, 37.61'};
    assert.equal((await check({...inside, config:trial})).quote.zoneId, inner.id);
    assert.equal((await check({query:'55.814, 37.079',config:trial})).quote.matched,false);
    assert.equal((await check({query:'55.814, 37.079'})).quote.zoneId,template.id);
    assert.equal((await check({query:'56.344, 37.556',config:trial})).quote.matched, false);
    assert.equal((await check(inside)).quote.zoneId,inner.id);
    await post(buyer,quote,input,409);
    assert.equal((await one("SELECT count(*)::int AS n FROM settings WHERE key='delivery_zones'")).n, 0);
  });

  await t.test('Закрытые настройки, проверка черновика без сохранения и без ключей',async()=>{
    for (const client of [guest,buyer,manager]) {
      assert.equal((await client(root)).status,403);
      assert.equal((await client(root+'/runs')).status,403);
      await post(client,root,{config,revision,token},403);
      await post(client,root+'/check',{token,query},403);
    }
    await post(guest,quote,input,302);
    await post(admin,root,{config,revision},403);
    await post(admin,root+'/check',{query},403);
    await post(admin,root+'/check',{token,query,goods:-1},400);
    await post(admin,root+'/check',{token,query,compare:true},409);
    await post(buyer,root+'/check',{token,query,compare:true},403);
    await post(buyer,quote,input,409);
    assert.equal((await check()).quote.zoneId,zone.id);
    assert.equal(config.enabled,false);
    const draft=structuredClone(config);
    const ring=draft.zones.find(z=>z.id==='mk-ckad');
    Object.assign(ring,{active:true,price:200,freeFrom:600,polygon:[[37,55],[38,55],[38,56],[37,56]]});
    const result=await check({config:draft,query:'55.814, 37.079'});
    assert.equal(result.quote.zoneId,ring.id);
    assert.equal(result.quote.price,200);
    assert.equal((await check({config:draft,query:'55.814, 37.079',goods:600})).quote.price,0);
    assert.equal((await check({query:'55.75, 37.61'})).quote.zoneId,'mk-mkad');
    assert.equal((await one("SELECT count(*)::int AS n FROM settings WHERE key='delivery_zones'")).n,0);
    assert.equal((await one('SELECT count(*)::int AS n FROM orders')).n,0);
  });

  await t.test('Проверка ревизии, минимума, подписи, суммы и даты при оформлении',async()=>{
    config.enabled=true;
    Object.assign(zone,{price:199.90,freeFrom:1000,min:600});
    const saved=await post(admin,root,{config,token,revision});
    await post(admin,root,{config,token,revision},409);
    await post(admin,root,{token,revision:saved.revision,config:{enabled:true,zones:[{}]}},400);
    const form={method:'courier',payment:'qr_cash',addr:'new',city:input.city,street:input.street};
    const place=fields=>buyer('/app/order',{...form,...fields});
    const small=await post(buyer,quote,input);
    assert.match((await place({checkout_key:initialKey})).text,/Условия заказа изменились/);
    const first={checkout_key:await checkout(),date:small.quote.dates[0],delivery_ticket:small.ticket};
    assert.match((await place(first)).text,/ниже минимальной/);
    zone.min=300;
    await post(admin,root,{config,token,revision:saved.revision});
    const {quote:q,ticket}=await post(buyer,quote,input);
    assert.equal(q.warehouse,'Москва');
    assert.equal(q.price,199.9);
    assert.equal(q.dates.length,3);
    const fields={checkout_key:await checkout(),date:q.dates[1],delivery_ticket:ticket};
    const wrongTotal=await post(buyer,quote,{...input,goods:2000});
    assert.equal(wrongTotal.quote.price,0);
    const wrongUser=await post(manager,quote,input);
    for(const override of [{delivery_ticket:small.ticket},{delivery_ticket:wrongTotal.ticket},
      {delivery_ticket:wrongUser.ticket},{street:'Другой дом'},{delivery_ticket:''},{slot:'ночью'},
      {date:'1999-01-01'},{date:''},{date:'2099-12-01',staffDates:'true'}]) {
      assert.equal((await place({...fields,...override})).status,200);
      assert.equal((await one('SELECT count(*)::int AS n FROM orders')).n,0);
    }
    const result=await place({...fields,delivery_price:0,warehouse:'Краснодар'});
    assert.match(result.to,/^\/app\/orders\/\d+/);
    assert.equal((await place(fields)).to,result.to);
    const o=await one('SELECT * FROM orders');
    assert.equal(o.details.date,fields.date);
    assert.equal(o.details.delivery_price,199.9);
    assert.equal(o.details.delivery.zoneId,zone.id);
    assert.equal(o.details.delivery.warehouse,'Москва');
    assert.doesNotMatch(JSON.stringify(o.details),/delivery_ticket|polygon|geo_lat/);
    const runs=await admin(root+'/runs?day='+fields.date);
    assert.equal(runs.status,200);
    assert.ok(runs.text.includes(q.route));
    assert.match(runs.text,/1,55 кг/);
  });

  await t.test('Покупатель вне маршрута оформляет бесплатную доставку без даты',async()=>{
    await buyer('/app/cart',{product_id:p.id,qty:1});
    const addr={city:'Приморский край, Владивосток',street:'Тестовая 1'};
    const {quote:q,ticket}=await post(buyer,quote,{...addr,goods:p.price});
    assert.equal(q.matched,false);
    assert.equal(q.price,0);
    const result=await buyer('/app/order',{checkout_key:await checkout(),method:'courier',payment:'qr_cash',
      addr:'new',...addr,delivery_ticket:ticket,date:''});
    assert.match(result.to,/^\/app\/orders\/\d+/);
    const {details}=await one('SELECT details FROM orders WHERE id=$1',[new URL(result.to,base).pathname.split('/').pop()]);
    assert.equal(details.date,'');
    assert.equal(details.delivery.matched,false);
    assert.equal(details.delivery.price,0);
    assert.equal(details.delivery_price,0);
  });

  await t.test('Менеджер назначает дату без доплаты, цену может согласовать только для старого заказа',async()=>{
    const html=(await manager(desk+'/new')).text;
    assert.match(html,/type="date" name="date" data-desk-date/);
    const field=k=>html.match(new RegExp('name="'+k+'" value="([^"]+)"'))[1];
    const addr={city:'Москва',street:'Тестовая 1', goods:1024.58};
    const {quote:q,ticket}=await post(manager,quote,addr);
    assert.equal(q.matched,false);
    assert.equal(q.price,0);
    const token=field('token');
    const order={token,key:randomUUID(),revision:field('revision'),subject:'u'+id,method:'courier',
      lines:JSON.stringify([{id:p.id,qty:2,price:p.price}]),city:addr.city,street:addr.street,payment:'qr_cash',
      date:'',delivery_ticket:ticket,expected_delivery:'0'};
    assert.equal((await manager(desk+'/new',{...order,expected_delivery:'1'})).status,409);
    const created=await manager(desk+'/new',order);
    assert.equal(created.status,200,created.text.slice(0,150));
    const url=created.data.url, number=Number(url.split('/').pop());
    assert.match((await admin(root+'/runs?day=pending')).text,new RegExp('Заказ № '+number));
    const run=(await manager(url)).text.match(/value="mk-2-3\/(\d{4}-\d\d-\d\d)"/)[1];
    const agreed_day=new Date(Date.now()+5*86400000).toISOString().slice(0,10);
    const change={token,from:'new',status:'new',agreed_day};
    assert.equal((await manager(url+'/status',{...change,fee:'100,50'})).status,409);
    assert.equal((await manager(url+'/status',{...change,agreed_day:'',agreed_run:'mk-2-3/2000-01-01'})).status,409);
    assert.equal((await manager(url+'/status',change)).status,303);
    assert.equal((await manager(url+'/status',change)).status,409);
    const o=await one('SELECT * FROM orders WHERE id=$1',[number]);
    assert.equal(o.details.date,agreed_day);
    assert.equal(o.details.delivery_price,0);
    assert.doesNotMatch((await admin(root+'/runs?day=pending')).text,new RegExp('Заказ № '+number));
    const second=await manager(desk+'/new',{...order,key:randomUUID()});
    const next=second.data.url;
    // До перехода на бесплатную доставку оба поля могли хранить null.
    await db.query(`UPDATE orders SET details=jsonb_set(jsonb_set(details,'{delivery_price}','null'),'{delivery,price}','null')
      WHERE id=$1`,[next.split('/').pop()]);
    const assign={...change,fee:'100,50',agreed_day:'',agreed_run:'mk-2-3/'+run};
    assert.equal((await manager(next+'/status',assign)).status,303);
    const updated=await one('SELECT details FROM orders WHERE id=$1',[next.split('/').pop()]);
    assert.equal(updated.details.delivery.route,zone.name);
    assert.equal(updated.details.delivery.warehouse,'Москва');
    assert.equal(updated.details.date,run);
    assert.equal(updated.details.delivery_price,100.50);
    const date=require('../src/delivery/runs').moscowDay();
    const manual=await manager(desk+'/new',{...order,key:randomUUID(),date});
    assert.equal(manual.status,200);
    const free=await one('SELECT details FROM orders WHERE id=$1',[manual.data.url.split('/').pop()]);
    assert.equal(free.details.date,date);
    assert.equal(free.details.delivery.matched,false);
    assert.equal(free.details.delivery_price,0);
  });

  await t.test('После сохранения рейс исключает только север Майкопа, расчёт магазина остаётся выключенным',async()=>{
    const readSettings=async()=>{
      const response=await admin(root);
      assert.equal(response.status,200);
      return JSON.parse(response.text.match(/data-state="([^"]+)"/)[1].replaceAll('&quot;','"'));
    };
    const current=await readSettings();
    const north='44.63, 40.10', south='44.60, 40.10';
    const route={id:'maykop',name:'Майкоп',warehouse:'Краснодар',active:true,days:[2],price:350,
      polygon:[[40,44.55],[40.2,44.55],[40.2,44.68],[40,44.68]]};
    const draft={enabled:false,zones:[...current.config.zones,route],splits:[{
      id:'part-north',parent:'1850091',name:'Майкоп, север',
      polygon:[[39.7,44.61],[40.6,44.61],[40.6,44.95],[39.7,44.95]],
    }]};
    assert.equal((await check({config:draft,query:north})).quote.zoneId,route.id);
    route.omitDistricts=['part-north'];
    assert.equal((await check({config:draft,query:north})).quote.matched,false);
    const saved=await post(admin,root,{config:draft,revision:current.revision,token});
    const reloaded=await readSettings();
    assert.equal(reloaded.revision,saved.revision);
    assert.equal(reloaded.config.enabled,false);
    assert.deepEqual(reloaded.config.splits,draft.splits);
    assert.deepEqual(reloaded.config.zones.find(z=>z.id===route.id).omitDistricts,route.omitDistricts);
    assert.equal((await check({query:north})).quote.matched,false);
    const result=(await check({query:south})).quote;
    assert.equal(result.zoneId,route.id);
    assert.equal(result.warehouse,route.warehouse);
    assert.equal(result.price,route.price);
    await post(buyer,quote,input,409);
  });
});
