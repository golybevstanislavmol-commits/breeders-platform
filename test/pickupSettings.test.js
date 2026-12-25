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
  const stored = async () => JSON.parse((await one("SELECT value FROM settings WHERE key='checkout'")).value);
  const optionsFor = (page, name) => page.html.match(new RegExp('<select[^>]*name="'+name+'"[^>]*>([\\s\\S]*?)</select>'))[1];
  const paymentSettings = async (fields = {}, enabled = []) => {
    const params = new URLSearchParams({ ...await settings(), ...moscow, ...fields });
    for (const key of enabled) params.append('payments',key);
    return admin(url,params);
  };
  const settings = async () => {
    const page = await admin(url);
    assert.equal(page.status,200);
    return { token:input(page,'token'), revision:input(page,'revision'), courier:1, courier_price:450, payments:'qr_cash' };
  };
  const moscow = { pickup_enabled_0:1, pickup_address_0:'Тестовый проезд, 4', pickup_hours_0:'Пн–пт 10–18',
    pickup_note_0:'Въезд <А>' };
  const store = { ...moscow, pickup_address_1:'Скрытый адрес, 2', pickup_enabled_2:1, pickup_address_2:'Пробная улица, 9',
    pickup_hours_2:'Вт–сб 12–19', pickup_note_2:'Вторые ворота' };
  const submit = (page,point) => buyer('/app/order',{ checkout_key:input(page,'checkout_key'),
    method:'pickup', payment:'qr_cash', point, expected_goods:50000, city:'Другой город', street:'Другая улица, 3',
    pickup_address_0:'Подмена', pickup_location:'Подмена', delivery_price:1000 });

  await t.test('Изменение настроек требует прав, токена, актуальной формы и адреса открытого склада', async () => {
    const form = { ...await settings(), ...store };
    const options = [...(await admin(url)).html.matchAll(/name="payments" value="([^"]+)"/g)];
    assert.deepEqual(options.map(m=>m[1]), ['qr_cash','online']);
    assert.equal((await buyer(url)).status,403);
    assert.equal((await buyer(url,form)).status,403);
    assert.equal((await admin(url,{ ...form,token:'bad' })).status,403);
    assert.equal((await admin(url,{ ...form,payments:'invoice' })).status,400);
    assert.equal((await admin(url,{ ...form,pickup_address_0:'  ' })).status,400);
    assert.equal((await admin(url,{ ...form,courier:'',pickup_enabled_0:'',pickup_enabled_2:'' })).status,400);
    assert.equal((await admin(url,form)).status,303);
    assert.equal((await admin(url,{ ...form,pickup_enabled_1:1 })).status,409);
    assert.match((await admin(url)).html,/Скрытый адрес, 2/);
  });

  await t.test('У покупателя видны только открытые пункты. Выдача бесплатна и не требует наличия или личного адреса', async () => {
    await add();
    const page = await buyer('/app/checkout');
    assert.match(page.html,/name="payment" value="qr_cash" checked/);
    assert.doesNotMatch(page.html,/name="payment" value="online"/);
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
    const placed = await buyer('/app/order',{ checkout_key:input(page,'checkout_key'),method:'pickup',point:0,payment:'qr_cash' });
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

  await t.test('Форму оплаты 1С задаёт администратор. При повторе заказа берётся текущая настройка', async () => {
    const save = fields => paymentSettings(fields,['online']);
    const mapping = async () => (await stored()).onecPaymentForms;
    const page = await admin(url);
    assert.deepEqual(await mapping(), {qr_cash:'',online:''});
    for (const name of ['onec_form_qr_cash','onec_form_online','new_payment_onec']) {
      const options = optionsFor(page,name);
      const values = [...options.matchAll(/<option[^>]*value="([^"]*)"/g)].map(m=>m[1]);
      assert.deepEqual(values, ['Наличная','Безналичная','ПлатежнаяКарта','СистемаБыстрыхПлатежей','']);
      assert.match(options, /value="" selected>Любая/);
    }
    const fields = { onec_form_qr_cash:'СистемаБыстрыхПлатежей', onec_form_online:'Безналичная' };
    assert.equal((await save(fields)).status,303);
    for (const value of ['Некорректно','ПодарочныйСертификат','Взаимозачет','БонусныеБаллы']) {
      assert.equal((await save({onec_form_online:value})).status,400);
    }
    const duplicate = new URLSearchParams({ ...await settings(), ...moscow, ...fields });
    duplicate.append('onec_form_qr_cash','Наличная');
    assert.equal((await admin(url,duplicate)).status,400);
    // Сохранение прежней формы без этих полей не должно сбросить привязки.
    assert.equal((await save({})).status,303);
    assert.deepEqual(await mapping(), {qr_cash:'СистемаБыстрыхПлатежей',online:'Безналичная'});
    const saved = await admin(url);
    assert.match(optionsFor(saved,'onec_form_qr_cash'),/value="СистемаБыстрыхПлатежей" selected/);
    assert.match(optionsFor(saved,'onec_form_online'),/value="Безналичная" selected/);

    const place = async payment => {
      const checkout = await buyer('/app/checkout');
      assert.doesNotMatch(checkout.html, /name="onec_form_|name="onecPaymentForm"/);
      const placed = await buyer('/app/order',{ checkout_key:input(checkout,'checkout_key'),
        method:'pickup', point:0, payment, onecPaymentForm:'Наличная', ['onec_form_'+payment]:'Наличная' });
      assert.match(placed.location,/^\/app\/orders\/\d+\?new=1$/);
      const id = placed.location.match(/orders\/(\d+)/)[1];
      return one('SELECT id,details FROM orders WHERE id=$1',[id]);
    };
    await add();
    assert.equal((await place('qr_cash')).details.onecPaymentForm,'СистемаБыстрыхПлатежей');
    await add();
    const original = await place('online');
    assert.equal(original.details.onecPaymentForm,'Безналичная');

    assert.equal((await save({onec_form_online:''})).status,303);
    assert.deepEqual(await mapping(), {qr_cash:'СистемаБыстрыхПлатежей',online:''});
    await buyer('/app/orders/'+original.id+'/repeat',{});
    assert.equal((await place('online')).details.onecPaymentForm,undefined);
    assert.deepEqual((await one('SELECT details FROM orders WHERE id=$1',[original.id])).details,original.details);
  });

  await t.test('Новый способ оплаты доступен только после включения, старые заказы сохраняют название', async () => {
    const blank = {new_payment_label:'',new_payment_hint:'',new_payment_mode:'receipt',new_payment_onec:''};
    assert.equal((await paymentSettings(blank)).status,303);
    assert.deepEqual((await stored()).customPayments,[]);
    const first = { ...blank, new_payment_label:'Терминал курьера', new_payment_hint:'Приложите карту к терминалу',
      new_payment_onec:'ПлатежнаяКарта', new_payment_enabled:1 };
    assert.equal((await paymentSettings({...first,new_payment_onec:'БонусныеБаллы'})).status,400);
    assert.equal((await paymentSettings({...first,new_payment_mode:'invalid'})).status,400);
    assert.equal((await paymentSettings(first)).status,303);
    const {customPayments:[{key}]} = await stored();
    assert.match(key,/^custom_r_[0-9a-f]{16}$/);
    assert.match(optionsFor(await admin(url),'onec_form_'+key),/value="ПлатежнаяКарта" selected/);

    const place = (page,payment) => buyer('/app/order',{checkout_key:input(page,'checkout_key'),
      method:'pickup', point:0, payment, paymentLabel:'Подмена', onecPaymentForm:'Наличная',
      ['payment_label_'+payment]:'Подмена', ['onec_form_'+payment]:'Наличная'});
    await add();
    const page = await buyer('/app/checkout');
    assert.ok(page.html.includes('name="payment" value="'+key+'"'));
    assert.match(page.html,/Терминал курьера/);
    assert.match(page.html,/Приложите карту к терминалу/);
    const placed = await place(page,key);
    assert.match(placed.location,/^\/app\/orders\/\d+\?new=1$/);
    const details = async location => (await one('SELECT details FROM orders WHERE id=$1',[location.match(/orders\/(\d+)/)[1]])).details;
    const original = await details(placed.location);
    assert.equal(original.payment,key);
    assert.equal(original.paymentLabel,first.new_payment_label);
    assert.equal(original.onecPaymentForm,'ПлатежнаяКарта');

    const rename = { ['payment_label_'+key]:'Оплата у водителя', ['payment_hint_'+key]:'Подготовьте наличные',
      ['onec_form_'+key]:'Наличная' };
    assert.equal((await paymentSettings(rename,[key])).status,303);
    await add();
    const renamed = await buyer('/app/checkout');
    assert.match(renamed.html,/Оплата у водителя/);
    assert.match(renamed.html,/Подготовьте наличные/);
    assert.doesNotMatch(renamed.html,/Терминал курьера/);

    // Снятая галочка скрывает способ, а его название и подсказка сохраняются.
    assert.equal((await paymentSettings()).status,303);
    const disabled = await stored();
    assert.deepEqual(disabled.customPayments,[{key,label:'Оплата у водителя',hint:'Подготовьте наличные'}]);
    assert.equal(disabled.onecPaymentForms[key],'Наличная');
    assert.ok(!disabled.payments.includes(key));
    const next = await buyer('/app/checkout');
    assert.doesNotMatch(next.html,/Оплата у водителя/);
    assert.match((await place(next,key)).html,/Выберите доступный способ оплаты/);
    assert.deepEqual(await details(placed.location),original);
    const history = await buyer(placed.location);
    assert.match(history.html,/Терминал курьера/);
    assert.doesNotMatch(history.html,/Оплата у водителя|Подмена/);
  });
});
