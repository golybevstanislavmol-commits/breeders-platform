const test = require('node:test');
const assert = require('node:assert/strict');
const { startLocal } = require('../scripts/local-test');
const { onOrderDelivered } = require('../src/points');

test('Оформление на изолированной базе PostgreSQL', async t => {
  const { base, db, adminPhone, password, close } = await startLocal();
  t.after(close);
  function session() {
    let cookie = '';
    return async (url, data) => {
      const res = await fetch(base + url, {
        redirect: 'manual', headers: { cookie },
        method: data ? 'POST' : 'GET', body: data && new URLSearchParams(data),
      });
      if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
      return { status: res.status, location: res.headers.get('location'), html: await res.text() };
    };
  }
  const guest = session(), buyer = session(), manager = session(), other = session();
  const register = phone => ({ name: 'Тест', phone, password, consent: '1' });
  assert.equal((await buyer('/register', register('70000000001'))).location, '/app');
  assert.equal((await other('/register', register('70000000002'))).location, '/app');
  assert.equal((await manager('/login', { phone: adminPhone, password })).location, '/admin');
  const one = async sql => (await db.query(sql)).rows[0];
  const { id } = await one("SELECT id FROM users WHERE phone='+70000000001'");
  const product = await one('SELECT id FROM products WHERE active AND in_stock ORDER BY id LIMIT 1');
  await db.query('UPDATE products SET price=1000, stock=10 WHERE id=$1', [product.id]);
  const add = () => buyer('/app/cart', { product_id: product.id, qty: 1 });
  const keyOf = page => page.html.match(/name="checkout_key" value="([^"]+)"/)[1];
  async function key() {
    const page = await buyer('/app/checkout');
    assert.equal(page.status, 200);
    return keyOf(page);
  }
  const form = { method: 'courier', payment: 'qr_cash', city: 'Москва', street: 'Тестовая 1' };
  const submit = params => buyer('/app/order', { ...form, ...params });
  const adjust = amount => manager('/admin/users/' + id + '/points', { amount, comment: 'Тест' });
  const balance = async () => (await one('SELECT sum(amount)::int AS n FROM points WHERE user_id=' + id)).n;

  let imported;
  await t.test('Архив не дублирует заказы и не объединяет цепочки номеров',async()=>{
    const archive=require('../src/onec/archive');
    const before=await one('SELECT (SELECT count(*) FROM users) u,(SELECT count(*) FROM orders) o,(SELECT count(*) FROM points) p');
    const docs=['89000000001 89000000002','курьер: 89000000002, 89000000001','89000000002 89000000003','Без контакта','89000000001'].map((note,i)=>archive.project({
      Ref_Key:'00000000-0000-0000-0000-00000000000'+i,Number:'Тест-'+i,Date:'2025-11-30T12:15:00',Статус:'Закрыт',СуммаДокумента:150,
      Товары:[{Количество:2,Цена:75,Сумма:150}],Posted:true,Комментарий:note+' <script>test</script>'}));
    imported=docs;
    const saved=await archive.save(db,docs);
    assert.deepEqual(await archive.save(db,docs),saved);
    assert.deepEqual(saved,{orders:5,posted:5,groups:2,single:1,multiple:3,missing:1,suspect:1,contacts:3,lines:5});
    assert.deepEqual(await one('SELECT (SELECT count(*) FROM users) u,(SELECT count(*) FROM orders) o,(SELECT count(*) FROM points) p'),before);
  });

  await t.test('Архив закрыт, доступен поиск и правки только внутри группы',async()=>{
    const root='/admin/breeders';
    const group=(await one("SELECT id FROM archive_groups ORDER BY id LIMIT 1")).id;
    const c=(await one("SELECT id FROM archive_contacts ORDER BY id LIMIT 1")).id;
    const order=(await one("SELECT id FROM archive_orders ORDER BY id LIMIT 1")).id;
    for(const url of [root,root+'/value',root+'/group/'+group,root+'/contact/'+c,root+'/order/'+order]){
      assert.equal((await guest(url)).status,403);
      assert.equal((await buyer(url)).status,403);
      assert.equal((await buyer(url,{})).status,403);
      assert.equal((await manager(url)).status,200,url);
    }
    for(const view of ['groups','contacts','missing','suspect','orders']){
      const response=await manager(root+'?view='+view);
      assert.equal(response.status,200,view);
      assert.doesNotMatch(response.html,/<script>test<\/script>/);
    }
    assert.match((await manager(root,{q:'8 (900) 000-00-01'})).html,/Найдено · 1/);
    const detail=await manager(root+'/order/'+order);
    assert.match(detail.html,/&lt;script&gt;test/);
    const url=root+'/group/'+group;
    const token=(await manager(url)).html.match(/name="token" value="([^"]+)"/)[1];
    const form={role0:'primary',role1:'delivery',revision:'0',token};
    assert.equal((await manager(url,{...form,token:'missing'})).status,403);
    assert.equal((await manager(url,{...form,role1:'primary'})).status,400);
    assert.equal((await manager(url,form)).status,302);
    assert.equal((await manager(url,form)).status,409);
    assert.equal((await one("SELECT count(*)::int AS n FROM archive_groups WHERE revision=1")).n,1);
    assert.equal((await manager(root+'/contact/'+c,{token,revision:'0',status:'customer',name:'<test>'})).status,302);
    assert.match((await manager(root+'/contact/'+c)).html,/&lt;test&gt;/);
    assert.doesNotMatch((await buyer('/app/orders')).html,/Тест-0/);
  });

  await t.test('Удаление из архива, защита общих заказов и повторный импорт',async()=>{
    const root='/admin/breeders';
    const {id,revision}=await one("SELECT id,revision FROM archive_contacts WHERE phone='+79000000001'");
    const url=root+'/contact/'+id;
    const body=(await manager(url)).html;
    assert.match(body,/Удалить из базы/);
    const token=body.match(/name="token" value="([^"]+)"/)[1];
    const form={action:'remove',confirm:'yes',token,revision};
    assert.equal((await buyer(url,form)).status,403);
    assert.equal((await manager(url,{...form,confirm:''})).status,400);
    assert.equal((await manager(url,{...form,token:'bad'})).status,403);
    assert.equal((await manager(url,{...form,revision:99})).status,409);
    assert.equal((await manager(url,form)).location,root);
    assert.equal((await manager(url)).status,404);
    const counts=await require('../src/onec/archive').save(db,imported);
    assert.equal(counts.contacts,2);
    assert.equal(counts.orders,4);
    assert.equal(counts.groups,1);
    assert.equal((await one("SELECT count(*)::int AS n FROM archive_orders WHERE data ? 'redacted' AND NOT data ? 'note' AND phones=ARRAY['+79000000002']")).n,2);
    assert.equal((await manager(root)).status,200);
  });

  await t.test('Суточный отчёт обновляет историю без дублей и исключённых номеров',async()=>{
    const analytics=require('../src/analytics');
    const today=analytics.day(Date.parse('2025-12-01'));
    const changed=imported.map((r,i)=>i===2?{...r,total:550}:r);
    const result=await analytics.refresh(db,today,changed);
    assert.equal(result.sources.all.windows[30].current.rub,700);
    await analytics.refresh(db,today,changed);
    assert.equal((await one('SELECT count(*)::int AS n FROM analytics_daily')).n,1);
    assert.equal((await one('SELECT count(*)::int AS n FROM archive_orders')).n,4);
    assert.equal((await one('SELECT count(*)::int AS n FROM archive_contacts')).n,2);
  });

  await t.test('Аналитика только администраторам, запись контакта и защита версий',async()=>{
    const root='/admin/analytics';
    assert.equal((await guest(root)).status,403);
    assert.equal((await buyer(root,{})).status,403);
    for(const tab of ['overview','clients','lost','forecast','brands','products','team']){
       const page=await manager(root+'?tab='+tab);
       assert.equal(page.status,200,tab);
       assert.match(page.html,/Источники и методика/);
    }
    const catalog=await manager(root+'?tab=products');
    const link=catalog.html.match(/item=([a-f0-9]{24})/);
    assert.ok(link);
    const detail=root+'?tab=products&item='+link[1];
    assert.equal((await guest(detail)).status,403);
    const chart=await manager(detail+'&m=count');
    assert.match(chart.html,/Спрос на товар/);
    assert.match(chart.html,/Перестали брать/);
    assert.match((await manager(detail+'&from='+chart.html.match(/from=(\d+)/)[1])).html,/Сбросить даты/);
    const uid=(await one('SELECT id FROM users WHERE is_admin LIMIT 1')).id;
    const client={key:'u'+uid,age:30,count:4,life:500,rub:150,kg:1,last:20400,state:'due',brands:[],avg:125};
    await db.query("UPDATE analytics_daily SET summary=jsonb_set(summary,'{clients}',$1::jsonb)",[JSON.stringify([client])]);
    const page=await manager(root+'?tab=clients');
    const token=page.html.match(/name="token" value="([^"]+)"/)[1];
    const form={subject:client.key,token,manager:uid,result:'retry',last:0,due:'2026-03-12',note:'<test>'};
    assert.equal((await manager(root,{...form,token:'error'})).status,403);
    assert.equal((await manager(root,form)).status,303);
    assert.equal((await manager(root,form)).status,409);
    assert.match((await manager(root+'?tab=team')).html,/&lt;test&gt;/);
  });

  await t.test('Гость, участник, администратор', async () => {
    assert.equal((await guest('/app/orders')).location, '/login');
    assert.equal((await guest('/app/order', form)).location, '/login');
    assert.equal((await buyer('/admin')).status, 403);
    for (const type of ['orders', 'points', 'users']) {
      assert.equal((await buyer('/admin/export/' + type + '.csv')).status, 403);
    }
    assert.equal((await buyer('/admin/users/' + id + '/points', { amount: 10, comment: 'Тест' })).status, 403);
    assert.equal((await manager('/admin')).location, '/admin/orders');
    assert.equal((await manager('/admin/orders')).status, 200);
  });

  await t.test('Диагностика 1С доступна только администратору и не принимает адрес из формы', async () => {
    assert.equal((await guest('/admin/onec')).status, 403);
    for (const url of ['/admin/onec/offers','/admin/onec/klatz/table','/admin/onec/klatz','/admin/onec/klatz.csv','/admin/onec/klatz-audit.json']) {
      assert.equal((await guest(url)).status, 403);
      assert.equal((await buyer(url)).status, 403);
    }
    assert.equal((await manager('/admin/onec/klatz.csv')).status, 404);
    const snapshot = { stats: { matched: 1 }, items: [{ Description: 'KLATZ! <script>', reasons: ['название'] }] };
    await db.query("INSERT INTO settings (key,value) VALUES ('onec_klatz',$1)", [JSON.stringify(snapshot)]);
    assert.match((await manager('/admin/onec/klatz?scope=new')).html, /KLATZ! &lt;script&gt;/);
    assert.doesNotMatch((await manager('/admin/onec/klatz?scope=site')).html, /&lt;script&gt;/);
    const record = { Номенклатура_Key: 'a', Склад_Key:'w', ВНаличииBalance:10, ВРезервеBalance:2 };
    snapshot.items[0].Ref_Key='a';
    await db.query("UPDATE settings SET value=$1 WHERE key='onec_klatz'",[JSON.stringify(snapshot)]);
    const audit = { at:'2026-03-01T12:00:00Z', Catalog_ВидыЦен:{data:[{Ref_Key:'p', Description:'Клуб'}]},
      Catalog_Склады:{data:[{Ref_Key:'w',Description:'Север'},{Ref_Key:'x',Description:'Юг'}]},
      AccumulationRegister_ТоварыНаСкладах:{data:[record]}, AccumulationRegister_ТоварыКОтгрузке:{data:[record]},
      InformationRegister_ЦеныНоменклатуры25:{data:[{...record,Period:'2026-02-01T00:00:00',ВидЦены_Key:'p',Цена:123}]} };
    await db.query("INSERT INTO settings (key,value) VALUES ('klatz_audit',$1)",[JSON.stringify(audit)]);
    const offers={at:new Date(),campaigns:[],rules:[{name:'<KLATZ>',brand:true,conditions:[],segments:[],audience:[],products:[{sku:'00123',name:'Корм'}]}]};
    await db.query("INSERT INTO settings (key,value) VALUES ('onec_offers',$1)",[JSON.stringify(offers)]);
    assert.match((await manager('/admin/onec/offers?scope=klatz&q=00123')).html,/&lt;KLATZ&gt;/);
    assert.doesNotMatch((await manager('/admin/onec/offers?q=unknown')).html,/&lt;KLATZ&gt;/);
    const table = await manager('/admin/onec/klatz/table?scope=reserve');
    assert.equal(table.status,200);
    assert.match(table.html,/KLATZ! &lt;script&gt;/);
    assert.match(table.html,/<summary>123<\/summary>/);
    assert.match(table.html,/class="minus">2<\/td>/);
    assert.match((await manager('/admin/onec/klatz/table?scope=reserve&store=x')).html,/Показано 0 из 1/);
    assert.match((await manager('/admin/onec/klatz.csv')).html, /KLATZ! <script>/);
    assert.equal((await buyer('/admin/onec/check', {})).status, 403);
    assert.equal((await guest('/admin/onec/products', {})).status, 403);
    assert.equal((await buyer('/admin/onec/products', {})).status, 403);
    assert.equal((await manager('/admin/onec/products', {})).status, 200);
    const res = await manager('/admin/onec/check', { ONEC_ODATA_URL: 'https://example.invalid/' });
    assert.equal(res.status, 200);
    assert.match(res.html, /ONEC_ODATA_URL/);
    assert.doesNotMatch(res.html, /example.invalid/);
  });

  await t.test('Черновик питомника виден только владельцу', async () => {
    assert.equal((await buyer('/app/site', { title: 'Питомник', slug: 'test-kennel' })).location, '/app/site');
    assert.equal((await buyer('/k/test-kennel')).status, 200);
    assert.equal((await guest('/k/test-kennel')).status, 404);
    assert.equal((await other('/k/test-kennel')).status, 404);
  });

  await adjust(800);
  await add();
  async function checkSearch(url, status=200) {
    const page = await buyer(url);
    assert.equal(page.status,status,url);
    assert.equal((page.html.match(/role="search"/g)||[]).length,1,url);
    assert.match(page.html,/<form class="search" method="get" action="\/app\/shop"/);
    assert.equal((page.html.match(/id="sugg"/g)||[]).length,1,url);
  }
  await t.test('Поиск товаров с подсказками на страницах магазина', async () => {
    for(const url of ['/app/shop','/app/product/'+product.id,'/app/cart','/app/checkout','/app/orders','/app/reviews']) await checkSearch(url);
    await checkSearch('/app/product/999999999',404);
  });
  await t.test('Покупатель выбирает между оплатой при получении и ссылкой', async () => {
    const page = await buyer('/app/checkout');
    const choices = [...page.html.matchAll(/name="payment" value="([^"]+)"([^>]*)>/g)];
    assert.deepEqual(choices.map(([,value,attrs]) => [value, attrs.includes('checked')]),
      [['qr_cash', true], ['online', false]]);
    assert.match(page.html, /QR или наличные при получении/);
    assert.match(page.html, /Оплата по ссылке/);
  });
  const first = await key();
  await t.test('Пять отправок одной формы, одно списание в пределах 50%', async () => {
    const responses = await Promise.all(Array.from({ length: 5 }, () =>
      submit({ checkout_key: first, use_points: 1, points: 700 })));
    for (const r of responses) assert.equal(r.location, '/app/orders/1?new=1');
    assert.deepEqual((await db.query('SELECT total, points_used FROM orders')).rows, [{ total: 1000, points_used: 500 }]);
    assert.equal(await balance(), 300);
    assert.equal((await other('/app/orders/1')).status, 404);
    await checkSearch('/app/orders/1');
    const exchange='/admin/onec/orders';
    assert.equal((await guest(exchange)).status,403);
    assert.equal((await buyer(exchange+'/1')).status,403);
    assert.equal((await buyer(exchange+'/1/confirm',{})).status,403);
    assert.equal((await manager(exchange)).status,200);
    assert.match((await manager(exchange+'/1')).html,/Запись отключена/);
    const preview='/admin/onec/simulator';
    assert.equal((await guest(preview)).status,403);
    assert.equal((await buyer(preview+'?id=1')).status,403);
    assert.equal((await manager(preview+'?id=9999999')).status,404);
    assert.equal((await manager(preview+'?id=-1')).status,400);
    const page=await manager(preview+'?id=1');
    assert.equal(page.status,200);
    assert.match(page.html,/KM-000001/);
    assert.match(page.html,/500 ₽/);
    assert.match(page.html,/Тестовая 1/);
    assert.doesNotMatch(page.html,/method="post"[^>]+action="[^"]*simulator/);
    assert.equal(await balance(),300);
    assert.equal((await one('SELECT count(*)::int AS n FROM orders')).n,1);
  });
  await t.test('Повтор после пополнения корзины и два запроса на отмену', async () => {
    await add();
    assert.equal((await submit({ checkout_key: first })).location, '/app/orders/1?new=1');
    assert.equal((await one('SELECT qty FROM cart_items')).qty, 1);
    const token = (await manager('/admin/orders')).html.match(/name="token" value="([^"]+)"/)[1];
    const cancel = () => manager('/admin/desk/1/status', { token, from: 'new', status: 'cancelled', reviewed:'yes', note: 'Отказ покупателя' });
    assert.equal((await cancel()).status, 303);
    assert.equal((await cancel()).status, 409);
    assert.equal(await balance(), 800);
  });
  await t.test('Отрицательный баланс и две вкладки с разными ключами', async () => {
    await adjust(-900);
    const keys = [await key(), await key()];
    assert.notEqual(keys[0], keys[1]);
    const responses = await Promise.all(keys.map(checkout_key => submit({ checkout_key })));
    assert.deepEqual(responses.map(r => r.location).sort(), ['/app/cart', '/app/orders/2?new=1']);
    assert.deepEqual(await one('SELECT total, points_used FROM orders WHERE id=2'), { total: 1000, points_used: 0 });
    assert.equal(await balance(), -100);
  });
  await t.test('Старая форма, исправление адреса и начисление при доставке', async () => {
    await add();
    const updated = await submit({});
    assert.match(updated.html, /Подтвердите заказ ещё раз/);
    const corrected = await submit({ checkout_key: keyOf(updated), street: '' });
    assert.match(corrected.html, /Укажите улицу и дом/);
    assert.equal((await submit({ checkout_key: keyOf(corrected), use_points: 1, points: 100 })).location, '/app/orders/3?new=1');
    const saved = await one('SELECT points_used,details FROM orders WHERE id=3');
    assert.equal(saved.points_used, 0);
    assert.equal(saved.details.delivery_price, 0);
    const token = (await manager('/admin/orders')).html.match(/name="token" value="([^"]+)"/)[1];
    assert.equal((await manager('/admin/orders/3', { token, from: 'new', status: 'confirmed' })).status, 303);
    assert.equal((await manager('/admin/desk/3/status', { token, from: 'confirmed', status: 'shipped' })).status, 303);
    const shipped = await one('SELECT * FROM orders WHERE id=3');
    assert.equal(shipped.status, 'shipped');
    assert.equal((await manager('/admin/orders/3', { token, from: 'shipped', status: 'delivered' })).status, 409);
    assert.deepEqual(await one('SELECT * FROM orders WHERE id=3'), shipped);
    assert.equal(await balance(), -100);
    await db.query('BEGIN');
    try {
      const completed = await one("UPDATE orders SET status='delivered' WHERE id=3 RETURNING *");
      await onOrderDelivered(db, completed);
      await db.query('COMMIT');
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    }
    assert.equal(await balance(), -50);
  });

  await t.test('Нулевой остаток не меняет заказ. Сохраняются количество, повтор заказа и неотмеченный товар', async () => {
    const second = await one('SELECT id FROM products WHERE active AND in_stock ORDER BY id OFFSET 1 LIMIT 1');
    await buyer('/app/cart', { product_id: second.id, qty: 1 });
    await buyer('/app/cart/select', { product_id: second.id, on: 0 });
    await buyer('/app/cart', { product_id: product.id, qty: 3 });
    const checkout_key = await key();
    await db.query("UPDATE products SET stock=0,in_stock=false,store_stock='{}' WHERE id=$1", [product.id]);
    assert.equal((await submit({ checkout_key })).location, '/app/orders/4?new=1');
    const order = await one('SELECT items,total FROM orders WHERE id=4');
    assert.equal(order.items[0].qty, 3);
    assert.equal(order.total,3000);
    assert.deepEqual((await db.query('SELECT product_id, selected FROM cart_items')).rows,
      [{ product_id: second.id, selected: false }]);
    // Имитируем сохранённый заказ с прежним способом оплаты.
    await db.query(`UPDATE orders SET details=jsonb_set(details,'{payment}','"invoice"') WHERE id=4`);
    assert.match((await buyer('/app/orders/4')).html, /По счёту для ИП/);
    await buyer('/app/orders/4/repeat', {});
    const repeat = await buyer('/app/checkout');
    assert.doesNotMatch(repeat.html, /name="payment" value="invoice"/);
    assert.match(repeat.html, /name="payment" value="qr_cash" checked/);
    assert.equal((await one('SELECT qty FROM cart_items WHERE selected')).qty, 3);
    await buyer('/app/cart', { product_id: product.id, set: 1, qty: 6 });
    assert.equal((await one('SELECT qty FROM cart_items WHERE selected')).qty, 6);
    assert.ok(await key());
    await buyer('/app/cart/remove', {});
  });
  await t.test('Совместный доступ менеджеров, передача контакта и отзыв роли',async()=>{
    const first=session(),second=session(),root='/manager';
    const tokenOf=p=>p.html.match(/name="token" value="([^"]+)"/)[1];
    const role=async(uid,role)=>{
      const url='/admin/users/'+uid;
      const token=tokenOf(await manager(url));
      return manager(url+'/staff',{role,confirm:'yes',token});
    };
    assert.equal((await buyer(root)).status,403);
    const ids=[];
    for(const [i,s] of [first,second].entries()){
      const phone='7900000900'+i;
      await s('/register',register(phone));
      const uid=(await one("SELECT id FROM users WHERE phone='+"+phone+"'")).id;
      ids.push(uid);
      assert.equal((await buyer('/admin/users/'+uid+'/staff',{role:'manager'})).status,403);
      assert.equal((await role(uid,'manager')).status,303);
      assert.equal((await s(root)).location,'/login');
      assert.equal((await s('/login',{phone,password})).location,root+'/orders');
      for(const path of ['/admin','/admin/users','/admin/analytics','/admin/breeders'])assert.equal((await s(path)).status,403);
    }
    const key='u'+id,url=root+'/'+key;
    const token=tokenOf(await manager('/admin/users/'+id));
    const assign=(uid,last)=>manager('/admin/staff/assign',{token,subject:key,manager:uid,last,result:'assigned',note:'Отдельная задача',due:'2026-03-01'});
    assert.equal((await assign(ids[0],0)).status,303);
    const clients=(await first(root)).html;
    assert.ok(clients.includes(url));
    assert.doesNotMatch(clients,/Отдельная задача|Задачи|Просрочено|view=tasks/);
    const others=(await second(root)).html;
    assert.doesNotMatch(others,/Отдельная задача|Задачи|Просрочено|view=tasks/);
    assert.ok(!others.includes(url+'"'));
    assert.equal((await second(url)).status,200);
    const page=await first(url);
    assert.doesNotMatch(page.html,/name="due"|value="task"|value="assigned"/);
    const form={token:tokenOf(page),last:page.html.match(/name="last" value="(\d+)"/)[1],intent:'contact',result:'call',note:'Личная заметка'};
    assert.equal((await first(url,{...form,manager:ids[1]})).status,403);
    assert.equal((await first(url,form)).status,303);
    assert.match((await first(url)).html,/Личная заметка/);
    const latest=(await one("SELECT max(id) id FROM analytics_actions WHERE subject='"+key+"'")).id;
    assert.equal((await assign(ids[1],latest)).status,303);
    assert.equal((await first(url)).status,200);
    assert.match((await second(url)).html,/Личная заметка/);
    const last=(await one("SELECT max(id) id FROM analytics_actions WHERE subject='"+key+"'")).id;
    assert.equal((await first(url,{...form,last})).status,409);
    assert.equal((await role(ids[1],'breeder')).status,303);
    assert.equal((await second(root)).status,403);
    assert.equal((await one("SELECT is_admin FROM users WHERE id=(SELECT manager FROM analytics_actions WHERE subject='"+key+"' ORDER BY id DESC LIMIT 1)")).is_admin,true);
  });

  await t.test('Изменение условий требует повторного подтверждения, не затрагивая корзину и баллы', async () => {
    const uid = (await one("SELECT id FROM users WHERE phone='+70000000002'")).id;
    await db.query("INSERT INTO points(user_id,reason,amount) VALUES($1,'manual',100)", [uid]);
    const products = (await db.query(`INSERT INTO products(brand,name,price,stock)
      VALUES ('А','Корм',100.10,10),('Б','Корм',200.20,10) RETURNING id`)).rows;
    for (const p of products) await other('/app/cart', { product_id: p.id, qty: 1 });
    const config = { pickup: true, pickup_points: ['Север', 'Юг'], courier_price: 150, slots: ['10–12'] };
    const set = fields => db.query(`INSERT INTO settings (key,value) VALUES ('checkout',$1)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`, [JSON.stringify({ ...config, ...fields })]);
    const post = (checkout_key, values = {}) => other('/app/order', {
      ...form, expected_goods: 30030, use_points: 1, points: 50, comment: 'Позвонить заранее', checkout_key, ...values
    });
    const open = async () => keyOf(await other('/app/checkout'));
    const count = async () => (await db.query('SELECT count(*)::int AS n FROM orders WHERE user_id=$1', [uid])).rows[0].n;
    const pickup = { method: 'pickup', point: '0' };
    for (const [changes, selected] of [
      [{ courier_price: 250 }, {}], [{ free_from: 250 }, {}], [{ paymentOptionsVersion: 3, payments: ['online'] }, {}],
      [{ slots: ['12–14'] }, { slot: '10–12' }], [{ courier: false }, {}],
      [{ pickup: false }, pickup], [{ pickup_points: ['Юг', 'Север'] }, pickup],
    ]) {
      await set({});
      const old = await open();
      await set(changes);
      const refreshed = await post(old, selected);
      assert.match(refreshed.html, /Подтвердите заказ ещё раз/);
      assert.match(refreshed.html, /Позвонить заранее/);
      assert.notEqual(keyOf(refreshed), old);
      assert.doesNotMatch(refreshed.html, /name="point" value="0" checked/);
      assert.equal(await count(), 0);
    }

    await set({});
    const old = await open();
    assert.match((await post(old.split('.')[0])).html, /Подтвердите заказ ещё раз/);
    assert.match((await post(old, { date: '2000-01-01' })).html, /Дата доставки недоступна/);
    assert.match((await post(old, { slot: 'ночь' })).html, /Интервал доставки недоступен/);
    assert.match((await post(old, { method: 'post' })).html, /Выберите доступный способ получения/);
    for (const payment of ['unknown','invoice','card','cash','qr']) {
      assert.match((await post(old, { payment })).html, /Выберите доступный способ оплаты/);
      assert.equal(await count(), 0);
    }
    assert.match((await post(old, { ...pickup, point: '0x' })).html, /Выберите пункт самовывоза/);
    // Цена каждой позиции изменилась, но сумма осталась прежней.
    await db.query('UPDATE products SET price=300.30-price WHERE id=ANY($1::int[])', [products.map(p => p.id)]);
    assert.equal((await post(old)).location, '/app/cart');
    assert.equal(await count(), 0);
    assert.equal((await db.query('SELECT qty FROM cart_items WHERE user_id=$1', [uid])).rowCount, 2);
    assert.equal((await db.query('SELECT amount FROM points WHERE user_id=$1', [uid])).rowCount, 1);
    assert.equal((await db.query('SELECT id FROM user_addresses WHERE user_id=$1', [uid])).rowCount, 0);
    const current = await open();
    await set({ courier_price: 175 });
    const confirmedKey = keyOf(await post(current));
    const a = await post(confirmedKey,{payment:'online'});
    assert.match(a.location, /^\/app\/orders\/\d+\?new=1$/);
    await set({ courier_price: 400 });
    assert.equal((await post(confirmedKey,{payment:'online'})).location, a.location);
    assert.equal(await count(), 1);
    const saved = (await db.query('SELECT details, points_used FROM orders WHERE user_id=$1', [uid])).rows[0];
    assert.equal(saved.details.delivery_price, 175);
    assert.equal(saved.details.payment,'online');
    assert.match((await other(a.location)).html,/Оплата по ссылке/);
    assert.equal(saved.points_used, 50);
  });
});

test('Без маршрутизации пустой тариф бесплатный, заданный действует до порога', () => {
  const { deliveryPrice } = require('../src/checkout');
  const cfg = { courier_price: 250, free_from: 1000 };
  assert.equal(deliveryPrice({}, 'courier', 900), 0);
  assert.equal(deliveryPrice({ ...cfg, courier_price: null }, 'courier', 900), 0);
  assert.equal(deliveryPrice(cfg, 'courier', 999.99), 250);
  assert.equal(deliveryPrice(cfg, 'courier', 1000), 0);
  assert.equal(deliveryPrice(cfg, 'pickup', 900), 0);
});

test('Старые настройки переходят на два способа оплаты, администратор может оставить один',()=>{
  const {config,configFromForm,parseCheckout}=require('../src/checkout');
  const both=['qr_cash','online'];
  assert.deepEqual(config().payments,both);
  assert.deepEqual(config(JSON.stringify({payments:['card','cash','online']})).payments,both);
  assert.deepEqual(config(JSON.stringify({paymentOptionsVersion:2,payments:['qr','cash','invoice']})).payments,both);
  for (const payment of both) {
    const settings=configFromForm({courier:1,payments:payment});
    assert.equal(settings.paymentOptionsVersion,3);
    const cfg=config(JSON.stringify(settings));
    assert.deepEqual(cfg.payments,[payment]);
    const other=both.find(k=>k!==payment);
    assert.ok(parseCheckout({method:'courier',payment:other},cfg,{},[]).errors.includes('Выберите доступный способ оплаты'));
  }
  assert.deepEqual(configFromForm({payments:['invoice','card','cash','qr']}).payments,[]);
});

test('Способ с предоплатой можно добавить выключенным и затем включить без смены ключа',()=>{
  const {config,configFromForm,parseCheckout}=require('../src/checkout');
  const {onReceipt}=require('../src/paymentMethods');
  const errors=[];
  const fields={courier:'1',payments:'qr_cash'};
  const created=configFromForm({...fields,new_payment_label:'Перевод до выдачи',new_payment_hint:'Дождитесь подтверждения',
    new_payment_mode:'prepaid',new_payment_onec:'Безналичная'},config(),errors);
  assert.deepEqual(errors,[]);
  const disabled=config(JSON.stringify(created));
  const [{key}]=disabled.customPayments;
  assert.match(key,/^custom_p_[0-9a-f]{16}$/);
  assert.equal(onReceipt(key),false);
  assert.deepEqual(disabled.payments,['qr_cash']);
  const checkout=(cfg,payment)=>parseCheckout({method:'courier',city:'Москва',street:'Тестовая 1',payment,
    paymentLabel:'Подмена',onecPaymentForm:'Наличная'},cfg,{name:'Тест',phone:'+79000000001'},[]);
  assert.ok(checkout(disabled,key).errors.includes('Выберите доступный способ оплаты'));
  const updated=configFromForm({...fields,payments:['qr_cash',key]},disabled,errors);
  assert.deepEqual(errors,[]);
  const enabled=config(JSON.stringify(updated));
  assert.deepEqual(enabled.customPayments,disabled.customPayments);
  const placed=checkout(enabled,key);
  assert.deepEqual(placed.errors,[]);
  assert.equal(placed.details.payment,key);
  assert.equal(placed.details.paymentLabel,'Перевод до выдачи');
  assert.equal(placed.details.onecPaymentForm,'Безналичная');
  assert.ok(checkout(enabled,key.replace('custom_p_','custom_r_')).errors.includes('Выберите доступный способ оплаты'));
});
