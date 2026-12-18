const test = require('node:test');
const assert = require('node:assert/strict');
const { startLocal } = require('../scripts/local-test');

test('Прежние пункты могут повторять город и сохраняют порядок и ключи', () => {
  const { config } = require('../src/checkout');
  const { locations } = require('../src/pickup');
  const points=['СПБ','Москва, Первая, 1 · Пн–Пт','Москва, Вторая, 2 · Сб','Самарский пункт'];
  const read=pickup=>config(JSON.stringify({pickup,pickup_points:points}));
  const active=locations(read(true));
  assert.deepEqual(active.map(p=>p.point),points);
  assert.deepEqual(active.map(p=>p.city),['Санкт-Петербург','Москва','Москва','Самарский пункт']);
  assert.equal(active[1].address,'Первая, 1');
  assert.equal(active[2].hours,'Сб');
  assert.deepEqual(locations(read(false)),[]);
});

test('Самовывоз со складов магазина', async t => {
  const { base, db, adminPhone, password, close } = await startLocal();
  t.after(close);
  const session = () => {
    let cookie = '';
    return async (url, data) => {
      const res = await fetch(base + url, {
        redirect:'manual', headers:{ cookie, origin:base },
        method:data ? 'POST' : 'GET', body:data && new URLSearchParams(data),
      });
      cookie = res.headers.get('set-cookie')?.split(';')[0] || cookie;
      return { status:res.status, location:res.headers.get('location'), html:await res.text() };
    };
  };
  const buyer = session(), admin = session();
  assert.equal((await admin('/login',{ phone:adminPhone, password })).location,'/admin');
  assert.equal((await buyer('/register',{ name:'Тест', phone:'70000000001', password, consent:'1' })).location,'/app');

  const one = async (sql,args) => (await db.query(sql,args)).rows[0];
  const product = await one(`INSERT INTO products(brand,name,price,in_stock,stock)
    VALUES ('Тест','Корм',250,false,0) RETURNING id`);
  const add = () => buyer('/app/cart',{ product_id:product.id, qty:2 });
  const input = (page,name) => {
    const value = page.html.match(new RegExp('name="'+name+'" value="([^"]+)"'))?.[1];
    assert.ok(value, name);
    return value;
  };
  const url = '/admin/checkout';
  const settings = async () => {
    const page = await admin(url);
    assert.equal(page.status,200);
    return { token:input(page,'token'), revision:input(page,'revision'), courier:1, courier_price:450, payments:'card' };
  };
  const moscow = { pickup_enabled_0:1, pickup_address_0:'Тестовый проезд, 4', pickup_hours_0:'Пн–пт 10–18',
    pickup_note_0:'Въезд <А>' };
  const store = { ...moscow, pickup_address_1:'Скрытый адрес, 2', pickup_enabled_2:1, pickup_address_2:'Пробная улица, 9',
    pickup_hours_2:'Вт–сб 12–19', pickup_note_2:'Вторые ворота' };
  const submit = (page,point) => buyer('/app/order',{ checkout_key:input(page,'checkout_key'),
    method:'pickup', payment:'card', point, expected_goods:50000, city:'Другой город', street:'Другая улица, 3',
    pickup_address_0:'Подмена', pickup_location:'Подмена', delivery_price:1000 });

  await t.test('Изменение настроек требует прав, токена, актуальной формы и адреса открытого склада', async () => {
    const form = { ...await settings(), ...store };
    assert.equal((await buyer(url)).status,403);
    assert.equal((await buyer(url,form)).status,403);
    assert.equal((await admin(url,{ ...form,token:'bad' })).status,403);
    assert.equal((await admin(url,{ ...form,pickup_address_0:'  ' })).status,400);
    assert.equal((await admin(url,{ ...form,courier:'',pickup_enabled_0:'',pickup_enabled_2:'' })).status,400);
    assert.equal((await admin(url,form)).status,303);
    assert.equal((await admin(url,{ ...form,pickup_enabled_1:1 })).status,409);
    assert.match((await admin(url)).html,/Скрытый адрес, 2/);
  });

  await t.test('У покупателя видны только открытые пункты. Выдача бесплатна и не требует наличия или личного адреса', async () => {
    await add();
    const page = await buyer('/app/checkout');
    assert.match(page.html,/Тестовый проезд, 4/);
    assert.match(page.html,/Въезд &lt;А&gt;/);
    assert.match(page.html,/Пробная улица, 9/);
    assert.match(page.html,/Вт–сб 12–19/);
    assert.doesNotMatch(page.html,/Скрытый адрес|Въезд <А>/);
    assert.equal((await submit(page,2)).status,200);
    assert.equal((await one('SELECT count(*)::int AS n FROM orders')).n,0);
    const placed = await submit(page,1);
    assert.match(placed.location,/^\/app\/orders\/\d+\?new=1$/);
    const { details, total } = await one('SELECT details,total FROM orders');
    assert.equal(total,500);
    assert.equal(details.point,'СПБ');
    assert.equal(details.method,'pickup');
    assert.equal(details.delivery_price,0);
    assert.equal(details.addr,undefined);
    assert.deepEqual(details.pickup_location,{ point:'СПБ',city:'Санкт-Петербург',
      address:store.pickup_address_2,hours:store.pickup_hours_2,note:store.pickup_note_2 });
    assert.equal((await one('SELECT count(*)::int AS n FROM user_addresses')).n,0);
    assert.equal((await one("SELECT address FROM users WHERE phone='+70000000001'")).address,null);
    assert.equal((await one('SELECT count(*)::int AS n FROM ut_orders')).n,0);
  });

  await t.test('Переезд склада сохраняет прежний заказ и требует подтверждения новой формы', async () => {
    await add();
    const opened = await buyer('/app/checkout');
    const moved = { ...await settings(), ...store, pickup_address_2:'Новая улица, 11' };
    assert.equal((await admin(url,moved)).status,303);
    const refreshed = await submit(opened,1);
    assert.match(refreshed.html,/Подтвердите заказ ещё раз/);
    assert.match(refreshed.html,/Новая улица, 11/);
    assert.doesNotMatch(refreshed.html,/name="point" value="1" checked/);
    assert.equal((await one('SELECT count(*)::int AS n FROM orders')).n,1);
    const original = await buyer('/app/orders/'+(await one('SELECT id FROM orders')).id);
    assert.match(original.html,/Пробная улица, 9/);
    assert.doesNotMatch(original.html,/Новая улица, 11/);
    assert.match((await submit(refreshed,1)).location,/^\/app\/orders\//);
    const { details } = await one('SELECT details FROM orders ORDER BY id DESC LIMIT 1');
    assert.equal(details.point,'СПБ');
    assert.equal(details.pickup_location.address,moved.pickup_address_2);
  });

  await t.test('Закрытый склад исчезает из выбора без подмены склада в старой форме', async () => {
    await add();
    const opened = await buyer('/app/checkout');
    assert.equal((await admin(url,{ ...await settings(), ...moscow })).status,303);
    const refreshed = await submit(opened,1);
    assert.match(refreshed.html,/Подтвердите заказ ещё раз/);
    assert.doesNotMatch(refreshed.html,/Новая улица, 11/);
    assert.equal((await one('SELECT count(*)::int AS n FROM orders')).n,2);
    assert.match((await submit(refreshed,0)).location,/^\/app\/orders\//);
    const { details } = await one('SELECT details FROM orders ORDER BY id DESC LIMIT 1');
    assert.equal(details.point,'Варшавка');
    assert.equal(details.pickup_location.city,'Москва');
  });

  await t.test('Только самовывоз. Единственный склад выбран, адрес покупателя не нужен', async () => {
    const form = await settings();
    delete form.courier;
    assert.equal((await admin(url,{ ...form,pickup_enabled_1:1,pickup_address_1:'Садовая, 10' })).status,303);
    await add();
    const page = await buyer('/app/checkout');
    assert.equal(input(page,'method'),'pickup');
    assert.match(page.html,/name="point" value="0" checked/);
    assert.doesNotMatch(page.html,/name="street"|name="method" value="courier"/);
    const placed = await buyer('/app/order',{ checkout_key:input(page,'checkout_key'),method:'pickup',point:0,payment:'card' });
    assert.match(placed.location,/^\/app\/orders\//);
    const detail = await buyer(placed.location);
    assert.equal(detail.status,200);
    assert.match(detail.html,/Краснодар, Садовая, 10/);
    assert.equal((await one('SELECT details FROM orders ORDER BY id DESC LIMIT 1')).details.point,'Краснодар');
  });

  await t.test('При настройке старого пункта его ключ для обмена остаётся прежним', async () => {
    await db.query("UPDATE settings SET value=$1 WHERE key='checkout'",[JSON.stringify({ pickup:true,pickup_points:['Москва'] })]);
    assert.equal((await admin(url,{ ...await settings(), ...moscow })).status,303);
    await add();
    const page = await buyer('/app/checkout');
    assert.match(page.html,/Тестовый проезд, 4/);
    assert.match((await submit(page,0)).location,/^\/app\/orders\//);
    const { details } = await one('SELECT details FROM orders ORDER BY id DESC LIMIT 1');
    assert.equal(details.point,'Москва');
    assert.equal(details.pickup_location.city,'Москва');
  });
});
