const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startLocal } = require('../scripts/local-test');
const { onOrderDelivered } = require('../src/points');

test('Рабочее место менеджера на изолированной базе PostgreSQL', async t => {
  const { base, db, adminPhone, password, close } = await startLocal();
  t.after(close);
  const one = async (sql, args) => (await db.query(sql, args)).rows[0];
  const desk = '/manager/orders', adminDesk = '/admin/desk';
  function session() {
    let cookie = '';
    return async (url, data) => {
      const res = await fetch(base + url, {
        redirect: 'manual', headers: { cookie },
        method: data ? 'POST' : 'GET', body: data && new URLSearchParams(data),
      });
      if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
      const text = await res.text();
      return { status: res.status, location: res.headers.get('location'), text };
    };
  }
  function denied(res) {
    assert.ok(res.status >= 400 && res.status < 500, 'Ожидался отказ, HTTP ' + res.status);
  }
  function json(res) {
    assert.ok(res.status === 200 || res.status === 201, res.status + ' ' + res.text.slice(0, 250));
    return JSON.parse(res.text);
  }
  async function login(phone, path) {
    const request = session();
    assert.equal((await request('/login', { phone, password })).location, path);
    return request;
  }
  async function tokenOf(request, root) {
    const page = await request(root + '/new');
    assert.equal(page.status, 200);
    assert.doesNotMatch(page.text,/Остатки справочные|df-points-earn|Заказ появится в списке новых|Подтвердите его отдельно/);
    assert.match(page.text,/>Создать заказ<\/button>/);
    assert.match(page.text,/id="df-points-input"/);
    assert.match(page.text,/id="df-buyer-lookup"/);
    assert.match(page.text,/id="df-phone-conflict"/);
    assert.doesNotMatch(page.text,/name="consent"|Клиент согласился|Без личного кабинета и СМС/);
    assert.match(page.text,/deskBuyerLookup\.js[^]*deskForm\.js/);
    return page.text.match(/(?:name="token"\s+value|data-token)="([^"]+)"/)[1];
  }
  const user = (phone, name, role = 'breeder') => one(
    `INSERT INTO users (phone, name, role, password_hash, referral_code)
     SELECT $1,$2,$3,password_hash,$4 FROM users WHERE is_admin LIMIT 1 RETURNING id,phone,name`,
    [phone, name, role, randomUUID()]);
  const assign = (subject, manager) => db.query(
    "INSERT INTO analytics_actions(subject,manager,result,note) VALUES ($1,$2,'assigned','')", [subject, manager.id]);
  const first = await user('+79000000011', 'Менеджер А', 'manager');
  const second = await user('+79000000012', 'Менеджер Б', 'manager');
  const buyer = await user('+79000000013', 'Покупатель Анна');
  const other = await user('+79000000014', 'Покупатель Борис');
  const archived = await one(`INSERT INTO archive_contacts(phone,display_name,disposition)
    VALUES ('+79000000015','Покупатель Вера','customer') RETURNING id,phone`);
  const subject = 'u' + buyer.id;
  await assign(subject, first);
  await assign('u' + other.id, second);
  await assign('c' + archived.id, first);
  const product = await one(`INSERT INTO products(brand,name,sku,pack,price,stock,store_stock)
    VALUES ('KLATZ!', 'Корм с индейкой', '987654321', '1,5 кг', 512.29, 3, '{"Варшавка":3}')
    RETURNING id,sku,price,stock`);
  const admin = await login(adminPhone, '/admin'), customer = await login(buyer.phone, '/app');
  await db.query(`INSERT INTO settings(key,value) VALUES ('checkout','{"payments":["cash","card","online","invoice"]}')
    ON CONFLICT (key) DO UPDATE SET value=excluded.value`);
  const a = await login(first.phone, '/manager/orders'), b = await login(second.phone, '/manager/orders');
  const token = await tokenOf(a, desk), tokenB = await tokenOf(b, desk), adminToken = await tokenOf(admin, adminDesk);
  const clients = async (request, root, token, q) => json(await request(root + '/clients', { token, q })).items;
  const revision = (await a(desk + '/new')).text.match(/name="revision" value="([^"]+)"/)[1];
  const line = { id: product.id, qty: 2, price: product.price };
  const delivery = { method: 'courier', city: 'Москва', street: 'Тестовая 1', payment: 'qr_cash', expected_delivery: '0' };
  const form = (changes = {}) => ({ token, key: randomUUID(), revision, subject,
    lines: JSON.stringify([line]), ...delivery, comment: '<script>desk()</script>', ...changes });
  const create = changes => a(desk + '/new', form(changes));
  const order = id => one('SELECT * FROM orders WHERE id=$1', [id]);
  // До перехода на бесплатную доставку цена могла остаться несогласованной.
  const legacyFee = (...ids) => db.query(
    "UPDATE orders SET details=jsonb_set(details,'{delivery_price}','null') WHERE id=ANY($1)", [ids]);
  const status = (id, from, status, extra) => a(desk + '/' + id + '/status',
    { token, from, status, note: 'Согласовано с клиентом', ...extra });
  async function queue(request, query) {
    const page = await request(desk + '?' + new URLSearchParams({ view: 'all', ...query }));
    assert.equal(page.status, 200);
    return [...page.text.matchAll(/href="\/manager\/orders\/(\d+)(?:\?[^"]*)?"/g)].map(m => Number(m[1]));
  }

  await t.test('Доступ, поиск закреплённых клиентов, архив и остатки товара', async () => {
    for (const path of [desk, desk + '/new', desk + '/products?q=987654321', desk+'/product-series', adminDesk]) {
      assert.equal((await customer(path)).status, 403);
    }
    assert.equal((await a(adminDesk)).status, 403);
    assert.equal((await a(desk)).status, 200);
    assert.equal((await admin(adminDesk)).status, 200);
    denied(await a(desk + '/clients', { token: tokenB, q: buyer.phone }));
    const subjects = rows => rows.map(c => c.subject).sort();
    assert.deepEqual(subjects(await clients(a, desk, token, 'Покупатель')), ['c' + archived.id, subject, 'u'+other.id].sort());
    assert.deepEqual(subjects(await clients(a, desk, token, buyer.phone)), [subject]);
    assert.deepEqual(subjects(await clients(b,desk,tokenB,buyer.phone)),[subject]);
    assert.deepEqual(subjects(await clients(admin, adminDesk, adminToken, other.phone)), ['u' + other.id]);
    const [item] = json(await a(desk + '/products?q=' + product.sku)).items;
    assert.equal((await a(desk+'/product-series?ids=1&store=invalid')).status,400);
    assert.equal((await a(desk+'/product-series?ids='+item.id+'&store='+encodeURIComponent('Варшавка'))).status,200);
    for (const field of ['id', 'sku', 'price', 'stock']) assert.equal(item[field], product[field]);
    assert.equal(Object.values(item.store_stock).reduce((x, y) => x + y, 0), 3);
  });

  await t.test('Подбор по названию из «Мой питомник» различает владельцев, учитывает переименование и не раскрывает данные сайта', async () => {
    const x=await user('+79000000384','Первый заводчик');
    const y=await user('+79000000385','Второй заводчик');
    await assign('u'+x.id,first);
    await assign('u'+y.id,second);
    await db.query(`INSERT INTO kennel_sites(user_id,slug,title,email) VALUES
      ($1,'two-1','Клён  у озера',NULL),($1,'two-2','КЛЕН у озера',NULL),
      ($2,'two-3','Клён у озера','private@example.org'),($2,'two-4','Звезда 5%_А',NULL),
      ($3,'staff-kennel','Клён у озера',NULL)`,[x.id,y.id,second.id]);
    const search=q=>clients(a,desk,token,q);
    const matches=await search('КЛЕН   у ОЗ');
    assert.deepEqual(matches.map(r=>r.subject).sort(),['u'+x.id,'u'+y.id].sort());
    assert.deepEqual(matches.find(r=>r.subject==='u'+x.id).kennelNames,['Клён у озера']);
    const colleague=matches.find(r=>r.subject==='u'+y.id);
    assert.deepEqual(colleague.kennelNames,['Клён у озера','Звезда 5%_А']);
    assert.equal(colleague.teamOrder,true);
    assert.equal(colleague.kennel,null);
    assert.doesNotMatch(JSON.stringify(matches),/private@example|two-3|site_titles/);
    assert.deepEqual((await search('5%_')).map(r=>r.subject),[colleague.subject]);
    assert.deepEqual(await search('Звезда 5%а'),[]);
    assert.deepEqual((await search(y.phone)).map(r=>r.subject),[colleague.subject]);
    await db.query("UPDATE kennel_sites SET title='Тихий берег' WHERE slug='two-3'");
    assert.deepEqual((await search('Клён у озера')).map(r=>r.subject),['u'+x.id]);
    assert.deepEqual((await search('ихий бер')).map(r=>r.subject),[colleague.subject]);
    const prefix='Питомник '+ 'А'.repeat(95);
    await db.query("UPDATE kennel_sites SET title=$1 WHERE slug='two-3'",[prefix+' Север']);
    await db.query("UPDATE kennel_sites SET title=$1 WHERE slug='two-1'",[prefix+' Юг']);
    assert.deepEqual((await search(prefix+' Север')).map(r=>r.subject),[colleague.subject]);
    denied(await customer(desk+'/clients',{token,q:'Тихий берег'}));
  });

  const lookupPhone = phone => a(desk + '/clients?info=phone', { token, phone });
  await t.test('Новый покупатель · поиск по полному номеру возвращает только доступные совпадения', async () => {
    const path = desk + '/clients?info=phone';
    denied(await a(path, { token: tokenB, phone: buyer.phone }));
    denied(await customer(path, { token, phone: buyer.phone }));
    for (const phone of ['', '000013', '+790000000130', 'тест']) {
      assert.equal((await lookupPhone(phone)).status, 400);
    }
    assert.deepEqual(json(await lookupPhone('+79000000016')), { conflict: false, items: [] });
    for (const phone of [buyer.phone, '8 (900) 000-00-13', '‎+7 900 000‑00‑13‎', '9000000013']) {
      const result = json(await lookupPhone(phone));
      assert.equal(result.conflict, true);
      assert.deepEqual(result.items.map(c => [c.subject,c.name,c.phone]), [[subject,buyer.name,buyer.phone]]);
    }
    const contact = json(await lookupPhone(archived.phone));
    assert.equal(contact.conflict, true);
    assert.deepEqual(contact.items.map(c => c.subject), ['c' + archived.id]);
    const hidden = json(await lookupPhone(second.phone));
    assert.deepEqual(hidden, { conflict: true, items: [] });
    assert.deepEqual(json(await admin(adminDesk + '/clients?info=phone', { token:adminToken,phone:buyer.phone }))
      .items.map(c => c.subject), [subject]);
  });

  await t.test('Дополнительный номер ищем целиком, без назначения, утечки закрытых карточек и подмены основного', async () => {
    const phone = '+79000000951';
    const verified = uid => db.query('INSERT INTO verified_phones(phone,uid) VALUES($1,$2)', [phone, uid]);
    const clear = () => db.query('DELETE FROM verified_phones WHERE phone=$1', [phone]);
    const hidden = {conflict:true,items:[]};
    await verified(buyer.id);
    const result = json(await lookupPhone('8 (900) 000–09–51'));
    assert.equal(result.conflict,true);
    assert.deepEqual(result.items.map(c => [c.subject,c.alternatePhone,c.phone]), [[subject,true,buyer.phone]]);
    assert.deepEqual((await clients(a,desk,token,phone)).map(c=>c.subject),[subject]);
    assert.deepEqual(await clients(a,desk,token,'0951'),[]);
    assert.equal((await one('SELECT manager FROM analytics_actions WHERE subject=$1 ORDER BY id DESC',[subject])).manager,first.id);
    const add = disposition => db.query('INSERT INTO archive_contacts(phone,disposition) VALUES($1,$2)',[phone,disposition]);
    await add('customer');
    assert.deepEqual(json(await lookupPhone(phone)),hidden);
    await db.query("UPDATE archive_contacts SET disposition='service' WHERE phone=$1",[phone]);
    assert.deepEqual(json(await lookupPhone(phone)),hidden);
    await db.query('DELETE FROM archive_contacts WHERE phone=$1',[phone]);
    await clear();
    await verified(second.id);
    assert.deepEqual(json(await lookupPhone(phone)),hidden);
    await clear();
  });

  await t.test('Проверки на сервере до записи заказа', async () => {
    denied(await create({ token: tokenB }));
    denied(await create({ revision: 'устаревшая форма' }));
    denied(await create({ subject: 'u' + second.id, name: other.name, phone: other.phone }));
    const duplicate = await create({ subject: 'new', phone: '8 (900) 000-00-14', name: 'Борис', consent: 'yes' });
    assert.equal(duplicate.status, 409);
    assert.equal(JSON.parse(duplicate.text).phoneConflict, true);
    assert.match(JSON.parse(duplicate.text).error, /Номер уже есть/);
    denied(await create({ subject: 'new', phone: '+79000000016', name: '' }));
    denied(await create({ street: '' }));
    denied(await create({ date:require('../src/delivery/runs').moscowDay(-1) }));
    denied(await create({ date:'2099-02-29' }));
    for (const lines of [[], [{ ...line, price: 1 }], [{ ...line, qty: 1000 }], [line, line],
      [{ ...line, qty: 0 }], [{ ...line, qty: 1.5 }]]) {
      const res = await create({ lines: JSON.stringify(lines) });
      denied(res);
      assert.ok(JSON.parse(res.text).error);
    }
    assert.equal((await one('SELECT count(*)::int n FROM orders')).n, 0);
  });

  await t.test('Повторная отправка, сумма с копейками, доступ к карточке и начисление один раз', async () => {
    const body = form({date:require('../src/delivery/runs').moscowDay(180)});
    const results = await Promise.all([a(desk + '/new', body), a(desk + '/new', body)]);
    const { url } = json(results[0]);
    assert.equal(json(results[1]).url, url);
    const { id } = await one('SELECT id FROM orders');
    assert.equal(url, desk + '/' + id);
    assert.equal((await one('SELECT count(*)::int n FROM orders')).n, 1);
    const o = await order(id);
    assert.equal(o.user_id, buyer.id);
    assert.equal(o.created_by, first.id);
    assert.equal(o.total, 1024.58);
    assert.equal(o.status, 'new');
    assert.equal(o.points_used, 0);
    assert.equal(o.items[0].qty, 2);
    assert.equal(o.items[0].product_id, product.id);
    assert.equal(o.details.payment, 'qr_cash');
    assert.equal(o.details.date,body.date);
    assert.equal((await customer('/app/orders/' + id)).status, 200);
    assert.equal((await admin(adminDesk + '/' + id)).status, 200);
    const detail = await a(url);
    for (const page of [await admin(adminDesk),await a(desk),await b(desk+'?team=1')]) {
      assert.ok(page.text.includes(buyer.phone));
    }
    assert.equal(detail.status, 200);
    assert.doesNotMatch(detail.text, /<script>desk\(\)<\/script>/);
    assert.ok((await a(desk)).text.includes(url));
    assert.ok(!(await b(desk)).text.includes(url));
    assert.equal((await b(url)).status,200);
    denied(await b(url + '/status', { token: tokenB, from: 'new', status: 'cancelled' }));
    denied(await status(id, 'new', 'confirmed', { token: '' }));
    denied(await status(id, 'new', 'confirmed', { total: 1 }));
    denied(await status(id, 'new', 'delivered'));
    assert.equal((await b(url+'/status',{token:tokenB,from:'new',status:'confirmed',note:'Согласовано с клиентом'})).status,303);
    assert.match((await a(url)).text, /Согласовано с клиентом/);
    assert.doesNotMatch((await customer('/app/orders/' + id)).text, /Согласовано с клиентом/);
    denied(await status(id, 'new', 'cancelled'));
    assert.equal((await order(id)).details.delivery_price, 0);
    denied(await status(id, 'confirmed', 'shipped', { fee: '100' }));
    assert.equal((await status(id, 'confirmed', 'shipped')).status, 303);
    denied(await status(id, 'shipped', 'cancelled'));
    const shipped = await order(id);
    assert.equal(shipped.status, 'shipped');
    const events = () => db.query('SELECT id FROM order_events WHERE order_id=$1 ORDER BY id', [id]);
    const before = (await events()).rows;
    for (const [request, path, csrf] of [[a, url, token], [admin, adminDesk + '/' + id, adminToken]]) {
      const card = await request(path);
      assert.equal(card.status, 200);
      assert.doesNotMatch(card.text, /name="status" value="delivered"|Подтвердить получение/);
      const res = await request(path + '/status', { token: csrf, from: 'shipped', status: 'delivered' });
      assert.equal(res.status, 409);
    }
    assert.deepEqual(await order(id), shipped);
    assert.deepEqual((await events()).rows, before);
    assert.equal((await db.query("SELECT FROM points WHERE ref_type='order' AND ref_id=$1", [id])).rowCount, 0);
    await db.query('BEGIN');
    try {
      const completed = await one("UPDATE orders SET status='delivered' WHERE id=$1 RETURNING *", [id]);
      await onOrderDelivered(db, completed);
      await onOrderDelivered(db, completed);
      await db.query('COMMIT');
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    }
    assert.deepEqual((await db.query("SELECT amount FROM points WHERE user_id=$1 AND reason='order'", [buyer.id])).rows,
      [{ amount: 51 }]);
  });

  await t.test('Новый клиент без регистрации, СМС и подтверждения номера', async () => {
    const phone = '+79000000016';
    const { url } = json(await create({ subject: 'new', name: 'Наталья', phone }));
    assert.doesNotMatch((await a(url)).text,/Менеджер отметил согласие/);
    const o = await order(Number(url.split('/').pop()));
    assert.equal(o.details.phone.replace(/\D/g, ''), phone.slice(1));
    assert.deepEqual(await one('SELECT phone,desk_guest FROM users WHERE id=$1', [o.user_id]),
      { phone: phone.slice(1), desk_guest: true });
    for (const path of [adminDesk+'?view=all&q='+o.id,'/admin/orders','/admin/users/'+o.user_id,'/admin/users?role=guest']) {
      assert.ok((await admin(path)).text.includes(phone),path);
    }
    assert.equal((await session()('/login', { phone, password })).location, '/login');
    assert.ok((await clients(a, desk, token, phone)).some(c => c.subject === 'u' + o.user_id));
    assert.equal((await clients(b,desk,tokenB,phone))[0].subject,'u'+o.user_id);
    const match = json(await lookupPhone(phone));
    assert.equal(match.conflict, true);
    assert.deepEqual(match.items.map(c => [c.subject,c.phone]), [['u'+o.user_id,phone]]);
    assert.equal((await a(url)).status, 200);
    assert.equal((await b(url)).status,200);
    assert.equal((await db.query('SELECT 1 FROM users WHERE phone=$1', [phone])).rowCount, 0);
    for (const table of ['verified_phones', 'phone_challenges']) {
      assert.equal((await db.query('SELECT 1 FROM ' + table)).rowCount, 0, table);
    }
    denied(await status(o.id, 'new', 'cancelled', { note: ' ' }));
    assert.equal((await status(o.id, 'new', 'cancelled')).status, 303);
    assert.equal((await order(o.id)).status, 'cancelled');
  });

  await t.test('Передача клиента меняет личную очередь. Только администратор разрешает возврат баллов', async () => {
    await db.query("INSERT INTO points(user_id,reason,amount) VALUES ($1,'manual',500)", [buyer.id]);
    await customer('/app/cart', { product_id: product.id, qty: 1 });
    const checkout = await customer('/app/order', { ...delivery, checkout_key: (await customer('/app/checkout')).text.match(/name="checkout_key" value="([^"]+)"/)[1], use_points: 1, points: 100 });
    const id = Number(checkout.location.match(/orders\/(\d+)/)[1]);
    assert.equal((await order(id)).points_used, 100);
    const url = desk + '/' + id;
    assert.equal((await a(url)).status, 200);
    const stale = form();
    await assign(subject, second);
    assert.equal((await a(url)).status,200);
    denied(await a(desk + '/new', {...stale,token:tokenB}));
    denied(await status(id, 'new', 'cancelled'));
    assert.equal((await clients(a,desk,token,buyer.phone))[0].subject,subject);
    assert.equal((await b(url)).status, 200);
    assert.deepEqual(await queue(b, { q: buyer.phone, source: 'site' }), [id]);
    const previous = await one('SELECT id FROM orders WHERE user_id=$1 AND created_by=$2', [buyer.id, first.id]);
    assert.deepEqual(await queue(b, { q: buyer.phone, source: 'manager' }), [previous.id]);
    assert.deepEqual(await queue(a, { q: buyer.phone }), [previous.id]);
    assert.deepEqual(await queue(a, { q: buyer.phone, source: 'site' }), []);
    assert.deepEqual(await queue(a, { q: buyer.phone, source: 'manager' }), [previous.id]);
    const update = (from, status) => b(url + '/status', { token: tokenB, from, status, note: 'Позвонили' });
    assert.equal((await update('new', 'confirmed')).status, 303);
    denied(await update('confirmed', 'cancelled'));
    assert.equal((await update('confirmed', 'request_cancel')).status,303);
    const current = await order(id);
    assert.equal(current.status,'confirmed');
    assert.ok(current.cancel_request_id);
    assert.equal((await db.query("SELECT FROM points WHERE user_id=$1 AND reason='refund'", [buyer.id])).rowCount,0);
    const action = { token:adminToken, from:'confirmed', request_id:current.cancel_request_id, status:'cancelled',
      reviewed:'yes', note:'Возврат баллов согласован' };
    denied(await b(url+'/status',{...action,token:tokenB}));
    assert.equal((await admin(adminDesk+'/'+id+'/status',action)).status,303);
    denied(await admin(adminDesk+'/'+id+'/status',action));
    assert.equal((await order(id)).status, 'cancelled');
    assert.deepEqual((await db.query("SELECT amount FROM points WHERE user_id=$1 AND reason='refund'", [buyer.id])).rows,
      [{ amount: 100 }]);
  });

  await t.test('Очередь по времени, бесплатная доставка, конфликт правок и ошибки обмена', async () => {
    const client = await user('+79000000028','Покупатель Дарья');
    const key='u'+client.id;
    await assign(key,first);
    const add = async () => Number(json(await create({subject:key})).url.split('/').pop());
    const id = await add(), latest = await add();
    const rows = view => queue(a,{view,subject:key});
    assert.deepEqual(await rows('new'),[latest,id]);
    assert.deepEqual(await rows('delivery'),[]);
    await legacyFee(id,latest);
    assert.deepEqual(await rows('delivery'),[latest,id]);
    assert.deepEqual(await queue(a,{view:'delivery',subject:key,sort:'oldest'}),[id,latest]);
    const {id:event} = await one('SELECT id FROM order_events WHERE order_id=$1 ORDER BY id DESC LIMIT 1',[id]);
    assert.equal((await status(id,'new','new',{fee:'0',last_event:event})).status,303);
    assert.equal((await status(id,'new','confirmed',{last_event:event})).status,409);
    assert.equal((await order(id)).details.delivery_price,0);
    assert.deepEqual(await rows('delivery'),[latest]);
    await db.query("INSERT INTO ut_orders(order_id,state,job) VALUES ($1,'error','{}')",[latest]);
    assert.deepEqual(await rows('error'),[latest,id],'У менеджера ссылка на ошибки открывает очередь в работе');
    assert.deepEqual(await queue(b,{view:'error',q:client.phone}),[]);
    assert.deepEqual(await rows('delivery'),[]);
  });

  await t.test('Уведомления о расхождении сумм, ошибке и ручной сверке остаются только у администратора',async()=>{
    const lead=await user('+79000000031','Руководитель отдела','lead_manager');
    const head=await login(lead.phone,desk);
    const client=await user('+79000000032','Клиент для сверки');
    const key='u'+client.id;
    await assign(key,lead);
    const add=async()=>Number(json(await create({subject:key})).url.split('/').pop());
    const failed=await add(), manual=await add();
    const job={number:'00УТ-112699',shipment:{warning:{kind:'mismatch',order:100,invoice:90,collect:80}}};
    await db.query("INSERT INTO ut_orders(order_id,state,job,error) VALUES ($1,'error',$2,'Отказ синхронизации')",[failed,job]);
    await db.query("UPDATE orders SET onec_review='Уточнить реквизиты' WHERE id=$1",[manual]);
    const poll='/locks?alerts=1&stages=1&number=1&ids='+failed;
    const query='?q='+encodeURIComponent(client.phone);
    const warnings=/Сверить суммы|Суммы не совпадают|Ошибки 1С|Проверить обмен с 1С|Проверить в 1С|Ручная проверка|Требуется проверка|Отказ синхронизации|Уточнить реквизиты/;
    for (const request of [a,head]) {
      for (const team of ['','&team=1']) {
        const url=query+team+'&view=error&issue=amounts&issue=manual';
        const list=await request(desk+url);
        assert.equal(list.status,200);
        assert.doesNotMatch(list.text,warnings);
        assert.doesNotMatch(list.text,/name="issue" value="(?:amounts|error|manual)"|view=(?:error|amounts|manual)\b/);
        for (const id of [failed,manual]) assert.ok(list.text.includes('id="order-'+id+'"'));
        const preview=json(await request(desk+'/filter-counts'+url));
        assert.equal(preview.total,2);
        for (const issue of ['error','amounts','manual']) assert.equal(preview.facets.issue[issue],undefined);
      }
      for (const id of [failed,manual]) {
        const page=await request(desk+'/'+id);
        assert.equal(page.status,200);
        assert.doesNotMatch(page.text,warnings);
      }
      const {items:[row]}=json(await request(desk+poll));
      assert.equal(row.remote_number,job.number);
      assert.equal(row.amount_version,null);
      assert.equal(row.exchange,null);
    }
    const list=await admin(adminDesk+query);
    for (const text of ['Сверить суммы','Ошибки 1С','Проверить в 1С','Проверить обмен с 1С','Суммы не совпадают']) {
      assert.ok(list.text.includes(text),text);
    }
    assert.match((await admin(adminDesk+'/'+manual)).text,/Уточнить реквизиты/);
    assert.match((await admin(adminDesk+'/'+failed)).text,/Суммы не совпадают/);
    const {items:[row]}=json(await admin(adminDesk+poll));
    assert.equal(row.exchange,'error');
    assert.ok(row.amount_version);
  });

  await t.test('Отмена по ссылке или счёту требует проверки, решение связано с конкретным запросом',async()=>{
    const client = await user('+79000000029','Покупатель Ольга');
    const key='u'+client.id;
    await assign(key,first);
    for (const payment of ['online','invoice']) {
      const {url}=json(await create({subject:key,payment:'online'}));
      const id=Number(url.split('/').pop());
      // Счёт можно встретить только у ранее оформленных заказов.
      if(payment==='invoice') await db.query("UPDATE orders SET details=details || $2::jsonb WHERE id=$1",[id,{payment}]);
      const ask=()=>status(id,'new','request_cancel');
      const decision=(request_id,status,reviewed='')=>admin(adminDesk+'/'+id+'/status',
        {token:adminToken,from:'new',status,request_id,reviewed,note:'Решение проверено'});
      denied(await status(id,'new','cancelled',{reviewed:'yes'}));
      denied(await status(id,'new','request_cancel',{note:''}));
      assert.equal((await ask()).status,303);
      const firstRequest=(await order(id)).cancel_request_id;
      assert.ok(firstRequest);
      assert.deepEqual(await queue(a,{subject:key,view:'review'}),[id]);
      denied(await ask());
      denied(await status(id,'new','reject_cancel',{request_id:firstRequest}));
      denied(await admin('/admin/orders/'+id,{token:adminToken,from:'new',status:'confirmed'}));
      denied(await decision(firstRequest,'cancelled'));
      assert.equal((await decision(firstRequest,'reject_cancel')).status,303);
      assert.equal((await order(id)).cancel_request_id,null);
      assert.equal((await ask()).status,303);
      denied(await decision(firstRequest,'cancelled','yes'));
      const current=await order(id);
      assert.equal(current.status,'new');
      assert.equal((await decision(current.cancel_request_id,'cancelled','yes')).status,303);
      assert.equal((await order(id)).status,'cancelled');
      assert.deepEqual(await queue(a,{subject:key,view:'review'}),[]);
    }
  });

  await t.test('Номер документа и сверка платежа видны в заказе, способ оплаты и проведение счёта не доказывают списание',async()=>{
    const {url}=json(await create({payment:'online'}));
    const id=Number(url.split('/').pop());
    const bankId=randomUUID(),number='LL-'+randomUUID();
    const card=async()=> (await a(desk+'/'+id)).text;
    const job={number:'00УТ-019398',invoice:{number:'00УТ-023999',posted:true},posted:true,
      map:{retail:true},remote:'КОбеспечению',warehouse:'clear',ref:randomUUID(),version:'abc',action:'poll'};
    await db.query(`UPDATE orders SET onec_auto=true,details=details||'{"method":"pickup","phone":"+73332289051"}'::jsonb WHERE id=$1`,[id]);
    await db.query("INSERT INTO ut_orders(order_id,state,job) VALUES ($1,'synced',$2)",[id,job]);
    for (const team of ['', '1']) {
      const list=await a(desk+'?'+new URLSearchParams({q:job.number,team}));
      assert.equal(list.status,200);
      assert.ok(list.text.includes('id="order-'+id+'"'));
      assert.match(list.text,/1С № 00УТ-019398/);
      assert.doesNotMatch(list.text,/1С № 00УТ-023999/);
      for (const q of ['019398','19398','398','№ 9398',String(id)]) {
        assert.deepEqual(await queue(a,{q,team}),[id],`Запрос «${q}», отдел ${team || '0'}`);
      }
    }
    assert.deepEqual(await queue(a,{q:'1939'}),[],'Середина номера не подходит');
    assert.deepEqual(await queue(a,{q:'23999'}),[],'Номер счёта не участвует в поиске');
    assert.deepEqual(await queue(a,{q:'9398',source:'site'}),[],'Поиск учитывает источник заказа');
    const before=await card();
    assert.match(before,/ds-order-numbers[^]*?1С № 00УТ-019398/);
    assert.doesNotMatch(before,/Нестандартный формат телефона|Сначала согласуйте изменение оплаты|>Оплачен</);
    assert.equal(before.match(/>Оплата не проверена</g)?.length,2);
    const flow=require('../src/orderFlow');
    const oldEnv={...process.env};
    try {
      Object.assign(process.env,{ONEC_ORDER_EXCHANGE:'1',ONEC_ORDER_AUTO:'1',ONEC_ORDER_MODE:'retail'});
      const record=await require('../src/deskData').order(db,{id:first.id,role:'manager'},String(id));
      const reason=flow.editBlock(record);
      assert.ok(reason);
      const panel=require('../src/deskView').detail(desk,record,[],token,null,new Map(),[],{rows:[]},0);
      assert.ok(String(panel).includes(reason),'Вместо скрытой кнопки показываем причину');
      assert.doesNotMatch(String(panel),/>Изменить заказ<|Нестандартный формат телефона/);
    } finally {
      for (const k of ['ONEC_ORDER_EXCHANGE','ONEC_ORDER_AUTO','ONEC_ORDER_MODE']) {
        if (oldEnv[k]===undefined) delete process.env[k];
        else process.env[k]=oldEnv[k];
      }
    }
    await db.query(`INSERT INTO order_payment_checks(order_id,bank_id,bank_number,edit_revision,amount_kopecks,state)
      SELECT id,$2,$3,edit_revision,total*100,'paid' FROM orders WHERE id=$1`,[id,bankId,number]);
    const after=await card();
    assert.equal(after.match(/>Оплачен</g)?.length,2);
    assert.match(after,/Сверка со Сбером/);
    assert.ok(!after.includes(bankId)&&!after.includes(number));
    for(const [state,label] of [['partial','Частичный возврат'],['refunded','Оплата возвращена'],
      ['reversed','Платёж отменён'],['pending','Ожидает оплаты'],['expired','Не оплачен']]){
      await db.query('UPDATE order_payment_checks SET state=$2 WHERE order_id=$1',[id,state]);
      assert.ok((await card()).includes('>'+label+'<'));
    }
    await db.query("UPDATE order_payment_checks SET state='paid',amount_kopecks=1 WHERE order_id=$1",[id]);
    assert.match(await card(),/>Проверить оплату</);
    await db.query("UPDATE order_payment_checks SET amount_kopecks=$2,edit_revision=edit_revision+1 WHERE order_id=$1",
      [id,Math.round((await order(id)).total*100)]);
    assert.doesNotMatch(await card(),/>Оплачен</);
  });

  await t.test('Опрос карточки возвращает номер заказа 1С только по запросу и в пределах доступа',async()=>{
    const id=Number(json(await create()).url.split('/').pop());
    // Покупка сотрудника видна только администратору.
    const {id:hidden}=await one("INSERT INTO orders(user_id,items,total,address,status) VALUES($1,'[]',100,'','new') RETURNING id",[second.id]);
    const invoice={number:'00УТ-023998'};
    await db.query("INSERT INTO ut_orders(order_id,state,job) VALUES ($1,'queued',$2),($3,'synced',$4)",
      [id,{invoice},hidden,{number:'00УТ-019400'}]);
    const poll='/locks?alerts=1&stages=1&number=1&ids='+id;
    const pending=json(await a(desk+poll)).items;
    assert.equal(pending.length,1);
    assert.equal(pending[0].exchange,'queued');
    assert.equal(pending[0].remote_number,null,'Номер счёта не заменяет ещё не присвоенный номер заказа');
    const waiting=(await a(desk+'/'+id)).text;
    assert.match(waiting,/data-await-number/);
    assert.doesNotMatch(waiting,/data-copy-number="00УТ-023998"/);
    await db.query("UPDATE ut_orders SET state='synced',job=$2 WHERE order_id=$1",
      [id,{number:'  00УТ-019399  ',invoice}]);
    const lock={id,lock_id:null,lock_name:null};
    const previous={...lock,amount_version:null,series_at:null,series_message:null,
      order_status:'new',delivery_status:null,stage_uncertain:null};
    const current={...previous,remote_number:'00УТ-019399',exchange:'synced'};
    for (const [request,root] of [[a,desk],[admin,adminDesk]]) {
      const card=(await request(root+'/'+id)).text;
      assert.match(card,/1С № 00УТ-019399/);
      assert.match(card,/<button\b[^>]*data-copy-number="00УТ-019399"[^>]*>Скопировать<\/button>/);
      assert.doesNotMatch(card,/data-await-number/);
      assert.deepEqual(json(await request(root+'/locks?ids='+id)),{items:[lock]});
      const old=json(await request(root+'/locks?alerts=1&stages=1&ids='+id));
      assert.deepEqual(old.items,[previous]);
      assert.deepEqual(json(await request(root+poll)),{...old,items:[current]});
    }
    assert.deepEqual(json(await a(desk+poll+','+hidden)).items,[current]);
    assert.equal(json(await admin(adminDesk+poll+','+hidden)).items.find(o=>o.id===hidden).remote_number,'00УТ-019400');
    assert.equal((await a(adminDesk+poll)).status,403);
    assert.equal((await customer(desk+poll)).status,403);
  });

  await t.test('Нельзя назначить менеджеру заказ другого сотрудника',async()=>{
    const client=await user('+79000000030','Участник команды');
    const {id}=await one("INSERT INTO orders(user_id,items,total,address,status) VALUES($1,'[]',0,'','new') RETURNING id",[client.id]);
    const free=()=>admin(adminDesk+'?view=free&q='+id);
    const link=new RegExp('id="order-'+id+'"');
    assert.match((await free()).text,link);
    await db.query("UPDATE users SET role='manager' WHERE id=$1",[client.id]);
    assert.doesNotMatch((await free()).text,link);
    const page=await admin(adminDesk+'/'+id);
    assert.match(page.text,/Только администратор/);
    assert.doesNotMatch(page.text,/staff\/assign|Повторить и изменить/);
    denied(await admin('/admin/staff/assign',{token:adminToken,subject:'u'+client.id,manager:first.id,
      result:'assigned',last:0,due:'',note:''}));
  });

  await t.test('Архивный контакт, повторный заказ, история, фильтры очереди и отзыв доступа', async () => {
    const key = 'c' + archived.id;
    const newPage = desk + '/new?subject=' + key;
    const historyPage = desk + '?view=all&subject=' + key;
    assert.match((await a(newPage)).text, /Покупатель Вера/);
    assert.equal((await b(newPage)).status,200);
    denied(await b(desk + '/new', form({ token, subject: key })));
    const body = form({ subject: key });
    const firstUrl = json(await a(desk + '/new', body)).url;
    assert.equal(json(await a(desk + '/new', body)).url, firstUrl);
    const nextUrl = json(await create({ subject: key })).url;
    const id = Number(firstUrl.split('/').pop()), next = Number(nextUrl.split('/').pop());
    assert.notEqual(id, next);
    const guest = (await order(id)).user_id;
    assert.equal((await order(next)).user_id, guest);
    assert.deepEqual((await db.query('SELECT id,desk_guest FROM users WHERE desk_contact_id=$1', [archived.id])).rows,
      [{ id: guest, desk_guest: true }]);
    assert.deepEqual((await clients(a, desk, token, archived.phone)).map(c => c.subject), [key]);
    denied(await create({ subject: 'u' + guest }));
    denied(await create({ subject: 'new', name: 'Вера', phone: archived.phone, consent: 'yes' }));

    await legacyFee(id);
    denied(await status(id, 'new', 'new', { fee: '-1' }));
    assert.equal((await status(id, 'new', 'new', { note: 'Перезвонить <вечером>', fee: '250,50' })).status, 303);
    assert.equal((await order(id)).details.delivery_price, 250.5);
    denied(await status(id, 'new', 'new', { fee: '300' }));
    assert.equal((await status(id, 'new', 'confirmed')).status, 303);
    const detail = await a(firstUrl);
    assert.match(detail.text, /Новый → Подтверждён/);
    assert.match(detail.text, /Перезвонить &lt;вечером&gt;/);
    assert.match(detail.text, /Заказ создан/);
    assert.match(detail.text, /Менеджер А/);
    assert.doesNotMatch((await a(nextUrl)).text, /Перезвонить/);
    const both = [next, id];
    assert.deepEqual(await queue(a, { subject: key }), both);
    assert.deepEqual(await queue(a, { q: '№ ' + next }), [next]);
    assert.deepEqual(await queue(a, { source: 'manager', q: '8 (900) 000-00-15' }), both);
    assert.deepEqual(await queue(a, { source: 'site', q: 'Вера' }), []);
    assert.deepEqual(await queue(a, { q: 'Вера', view: 'confirmed' }), [id]);
    assert.deepEqual(await queue(a, { q: 'Вера', view: 'new' }), [next]);
    assert.deepEqual(await queue(b, { q: archived.phone }), []);
    assert.equal((await b(historyPage)).status,200);

    const contact = '/admin/breeders/contact/' + archived.id;
    const archiveToken = (await admin(contact)).text.match(/name="token" value="([^"]+)"/)[1];
    const exclude = await admin(contact, { token: archiveToken, revision: '0', status: 'service', name: 'Покупатель Вера' });
    assert.equal(exclude.location, contact);
    assert.deepEqual(await clients(a, desk, token, archived.phone), []);
    assert.deepEqual(await queue(a, { q: archived.phone }), []);
    for (const path of [historyPage, newPage, firstUrl, nextUrl]) denied(await a(path));
    denied(await a(desk + '/new', body));
    denied(await create({ subject: key }));
    denied(await status(id, 'confirmed', 'shipped'));
    assert.equal((await order(id)).status, 'confirmed');
    assert.equal((await admin(adminDesk + '/' + id)).status, 200);
    assert.equal((await one('SELECT count(*)::int n FROM orders WHERE user_id=$1', [guest])).n, 2);
  });

  await t.test('Контакт без имени в архиве получает имя для заказа, архив остаётся без изменений', async () => {
    const c = await one("INSERT INTO archive_contacts(phone) VALUES ('+79000000018') RETURNING id");
    const key = 'c' + c.id;
    await assign(key, first);
    denied(await create({ subject: key }));
    const { url } = json(await create({ subject: key, name: 'Клиент без подписи' }));
    assert.match((await a(url)).text, /Клиент без подписи/);
    assert.equal((await one('SELECT display_name FROM archive_contacts WHERE id=$1', [c.id])).display_name, '');
    assert.equal((await clients(a, desk, token, '+79000000018'))[0].name, 'Клиент без подписи');
  });

  await t.test('Администратор оформляет заказ, при незавершённом обмене 1С нельзя отменить или отгрузить его локально', async () => {
    // Справочный ноль не ограничивает ни поиск, ни оформление, ни подтверждение.
    await db.query("UPDATE products SET stock=0,store_stock='{}',in_stock=false WHERE id=$1",[product.id]);
    const [item] = json(await admin(adminDesk + '/products?q=' + product.sku)).items;
    assert.equal(item.stock, 0);
    const body = form({ token: adminToken, subject: 'u' + other.id });
    const { url } = json(await admin(adminDesk + '/new', body));
    const id = Number(url.split('/').pop());
    const update = (from, status) => admin(url + '/status', { token: adminToken, from, status, note: 'Договорились' });
    assert.equal(url, adminDesk + '/' + id);
    const stockInfo = (await admin(url)).text;
    assert.doesNotMatch(stockInfo,/#ds-stock/);
    const goods = stockInfo.split('id="ds-goods"')[1].split('id="ds-history"')[0];
    for (const city of ['Москва','Краснодар','Санкт-Петербург']) assert.ok(goods.includes(city+' <b>0 шт.</b>'));
    assert.doesNotMatch(stockInfo,/Остатки справочные|Внутренняя заметка|Сохранить заметку/);
    assert.match(stockInfo,/Подтвердить заказ/);
    assert.match(stockInfo,/Причина отмены/);
    assert.equal((await update('new', 'confirmed')).status, 303);
    await db.query("INSERT INTO ut_orders(order_id,state,job) VALUES ($1,'working','{}')", [id]);
    denied(await update('confirmed', 'shipped'));
    denied(await update('confirmed', 'cancelled'));
    assert.equal((await order(id)).status, 'confirmed');
    assert.equal((await one('SELECT state FROM ut_orders WHERE order_id=$1', [id])).state, 'working');
  });

  await t.test('Повтор заказа сайта привязан к покупателю, цена берётся из действующего каталога', async () => {
    const u = await user('+79000000021', 'Клиент сайта');
    const substitute = await user('+79000000022', 'Другой клиент сайта');
    const key = 'u' + u.id;
    await assign(key, first);
    await assign('u' + substitute.id, first);
    const p = await one(`INSERT INTO products(brand,name,sku,pack,price,stock)
      VALUES ('KLATZ!', 'Корм для повторного заказа', '88882222', '1 кг', 331, 8)
      RETURNING id,sku,price`);
    const web = await login(u.phone, '/app');
    await web('/app/cart', { product_id: p.id, qty: 2 });
    const checkout = await web('/app/order', { ...delivery, checkout_key: (await web('/app/checkout')).text.match(/name="checkout_key" value="([^"]+)"/)[1] });
    const id = Number(checkout.location.match(/orders\/(\d+)/)[1]);
    const original = await order(id);
    await db.query('UPDATE products SET price=357.55 WHERE id=$1', [p.id]);
    const path = desk + '/new?repeat=' + id;
    const page = await a(path);
    assert.equal(page.status, 200);
    assert.match(page.text, /Клиент сайта/);
    assert.match(page.text, /357[.,]55/);
    assert.equal((await b(path)).status,200);
    const lines = (price, sku = p.sku) => JSON.stringify([{ id: p.id, qty: 2, price, sku }]);
    const repeat = { key: randomUUID(), subject: key, repeat_id: String(id), lines: lines(357.55) };
    const teamCopy=json(await b(desk+'/new',form({...repeat,token:tokenB,key:randomUUID()})));
    assert.equal((await order(Number(teamCopy.url.split('/').pop()))).created_by,second.id);
    denied(await create({ ...repeat, subject: 'u' + substitute.id }));
    const priceChange = await create({ ...repeat, lines: lines(p.price) });
    assert.equal(priceChange.status, 409);
    assert.deepEqual(JSON.parse(priceChange.text).productChange, { id: p.id, price: 357.55 });
    const replaced = await create({ ...repeat, lines: lines(357.55, 'старый артикул') });
    assert.equal(replaced.status, 409);
    assert.deepEqual(JSON.parse(replaced.text).productChange, { id: p.id, price: null });
    assert.equal((await db.query('SELECT id FROM orders WHERE checkout_key=$1', [repeat.key])).rowCount, 0);
    const { url } = json(await create(repeat));
    assert.equal(json(await create(repeat)).url, url);
    const copy = await order(Number(url.split('/').pop()));
    assert.notEqual(copy.id, id);
    assert.equal(copy.user_id, u.id);
    assert.equal(copy.created_by, first.id);
    assert.equal(copy.total, 715.10);
    assert.equal(copy.status, 'new');
    assert.deepEqual(await order(id), original);
  });

  await t.test('Повтор из 1С доступен отделу при однозначной связи с покупателем', async () => {
    const contact = (phone, name) => one(`INSERT INTO archive_contacts(phone,display_name,disposition)
      VALUES ($1,$2,'customer') RETURNING id,phone`, [phone, name]);
    const c = await contact('+79000000023', 'Владелец заказа');
    const otherContact = await contact('+79000000024', 'Второй номер');
    const key = 'c' + c.id, otherKey = 'c' + otherContact.id;
    await assign(key, first);
    await assign(otherKey, first);
    const phones = [c.phone, otherContact.phone];
    const group = await one('INSERT INTO archive_groups(phones) VALUES ($1) RETURNING id', [phones]);
    const itemRef=randomUUID();
    await db.query('UPDATE products SET onec_ref=$1,onec_pack=$2,onec_units=1 WHERE id=$3',[itemRef,randomUUID(),product.id]);
    const archive = (num, extra = {}, grouped = false) => one(`INSERT INTO archive_orders
      (ref,num,ordered,posted,status,total,currency,phones,group_id,data)
      VALUES ($1,$2,'2025-11-30',true,'Закрыт',800,'RUB',$3,$4,$5) RETURNING *`,
      [randomUUID(), num, grouped ? phones : [c.phone], grouped ? group.id : null,
        { lines: [{ ref:itemRef, qty: 2, pack: 2, price: 400, name: 'Корм с индейкой', sku: product.sku }], ...extra }]);
    const original = await archive('УТ-112233', { note: 'Служебное из архива', address: 'Старый адрес получателя',
      delivery:'Позвонить заранее',extra:'<script>проверка</script>',warehouse:'Варшавка' });
    const hidden = await archive('УТ-112234', { redacted: true });
    const ambiguous = await archive('УТ-112235', {}, true);
    const historyUrl = desk+'/archive';
    const open = o => historyUrl+'/'+o.id;
    const contents = await a(open(original));
    assert.equal(contents.status,200);
    assert.match(contents.text,/Служебное из архива/);
    assert.match(contents.text,/Старый адрес получателя/);
    assert.match(contents.text,/Позвонить заранее/);
    assert.match(contents.text,/&lt;script&gt;проверка&lt;\/script&gt;/);
    assert.match(contents.text,/Склад · Москва/);
    assert.ok(contents.text.includes(c.phone));
    assert.match(contents.text,/400 ₽/);
    assert.doesNotMatch(contents.text,/name="status"|\/edit"|<script>проверка/);
    const list=await a(historyUrl+'?q=89000000023');
    assert.equal(list.status,200);
    assert.match(list.text,/УТ-112233/);
    assert.doesNotMatch(list.text,/УТ-112234|УТ-112235/);
    assert.equal((await b(open(original)+'?team=1&subject='+key)).status,200);
    denied(await a(open(original)+'?subject='+otherKey));
    for (const o of [hidden, ambiguous]) denied(await a(open(o)));
    assert.match((await b(historyUrl+'?team=1&owner='+first.id)).text,/УТ-112233/);
    const path = (o, subject = key) => desk + '/new?repeat=a' + o.id + '&subject=' + subject;
    const repeat = (o, subject = key) => ({ subject, repeat_id: 'a' + o.id });
    assert.equal((await b(path(original))).status,200);
    denied(await b(desk + '/new', form({ ...repeat(original), token })));
    denied(await a(path(original, otherKey)));
    denied(await create(repeat(original, otherKey)));
    for (const o of [hidden, ambiguous]) {
      denied(await a(path(o)));
      denied(await create(repeat(o)));
    }
    await db.query('UPDATE archive_groups SET roles=$1 WHERE id=$2',
      [{ [c.phone]: 'primary', [otherContact.phone]: 'additional' }, group.id]);
    const multiple=await a(open(ambiguous));
    assert.equal(multiple.status,200);
    assert.ok(multiple.text.includes(c.phone) && multiple.text.includes(otherContact.phone));
    denied(await a(open(ambiguous)+'?subject='+otherKey));
    assert.equal((await a(path(ambiguous))).status, 200);
    for (const view of [desk+'?view=all&subject='+key,'/manager/'+key]) {
      const orders=await a(view);
      assert.ok(orders.text.includes(open(original)+'?subject='+key),view);
      assert.ok(orders.text.includes('href="/app/product/'+product.id+'" target="_blank"'),view);
    }
    denied(await a(path(ambiguous, otherKey)));
    const page = await a(path(original));
    assert.equal(page.status, 200);
    assert.match(page.text, /Владелец заказа/);
    assert.match(page.text, /512[.,]29/);
    assert.doesNotMatch(page.text, /Служебное из архива|Старый адрес получателя/);
    denied(await create({ ...repeat(original), lines: JSON.stringify([{ ...line, price: 400 }]) }));
    const { url } = json(await create(repeat(original)));
    const copy = await order(Number(url.split('/').pop()));
    const guest = await one('SELECT desk_contact_id FROM users WHERE id=$1', [copy.user_id]);
    assert.equal(guest.desk_contact_id, c.id);
    assert.equal(copy.created_by, first.id);
    assert.equal(copy.total, 1024.58);
    assert.equal(copy.status, 'new');
    assert.deepEqual(await one('SELECT * FROM archive_orders WHERE id=$1', [original.id]), original);
    // Старый архив без GUID упаковки. Две фасовки одной номенклатуры требуют ручного выбора.
    await db.query("INSERT INTO products(brand,name,sku,price,onec_ref,onec_pack,onec_units) VALUES('Другой','Другая фасовка',$1,500,$2,$3,1)",[product.sku,itemRef,randomUUID()]);
    const history=await a('/manager/'+key);
    assert.ok(history.text.includes('href="/app/shop?q='+product.sku+'"'));
    assert.ok((await a(url)).text.includes('href="/app/product/'+product.id+'"'));
    await db.query("UPDATE products SET sku='другой' WHERE id=$1",[product.id]);
    const replaced=await a(url);
    assert.ok(!replaced.text.includes('href="/app/product/'+product.id+'"'));
    assert.ok(replaced.text.includes('href="/app/shop?q='+product.sku+'"'));
    await assign(key,second);
    assert.equal((await a(open(original))).status,200);
    assert.equal((await a(open(ambiguous))).status,200);
    assert.match((await a(historyUrl)).text,/УТ-112233|УТ-112235/);
    assert.equal((await b(open(ambiguous))).status,200);
  });

  await t.test('Цена сотрудника и подарок действуют только в этом заказе', async () => {
    const gift = await one("INSERT INTO products(brand,name,sku,price) VALUES('Тест','Пробник','sample',100) RETURNING id,price,sku,1 AS qty");
    const manual = { ...line, customPrice:'2082,50' };
    const free = { ...gift, customPrice:'0' };
    const add = (...items) => create({lines:JSON.stringify(items)});
    for (const customPrice of ['',null,false,{},'-1','1.234','0.','1e3','1000000000000']) {
      denied(await add(manual,{...gift,customPrice}));
    }
    denied(await add(free));
    denied(await add({...manual,price:0},free));
    denied(await add({...manual,customPrice:'999999999999.99'}));
    denied(await customer(desk+'/new',form({lines:JSON.stringify([manual,free])})));
    const {url}=json(await add(manual,free));
    const o=await order(Number(url.split('/').pop()));
    assert.equal(o.total,4165);
    assert.deepEqual(o.items.map(i=>[i.base_price,i.price]),[[product.price,2082.5],[100,0]]);
    assert.equal((await one('SELECT price FROM products WHERE id=$1',[gift.id])).price,100);
    const event=await one('SELECT actor,changes FROM order_events WHERE order_id=$1',[o.id]);
    assert.equal(event.actor,first.id);
    assert.equal(event.changes.length,2);
    assert.equal(event.changes[1].to,'0 ₽');
    const page=await a(url);
    assert.match(page.text,/Подарок/);
    assert.match(page.text,/Своя цена/);
  });

  await t.test('Для нового заказа доступны QR или наличные по умолчанию и оплата по ссылке',async()=>{
    for(const page of [await a(desk+'/new'),await admin(adminDesk+'/new')]){
      const select=page.text.match(/<select name="payment"[^>]*>([^]*?)<\/select>/)[1];
      assert.deepEqual([...select.matchAll(/<option value="([^"]*)"/g)].map(m=>m[1]),['qr_cash','online']);
      assert.match(select,/value="qr_cash" data-receipt="1"[^>]* selected>QR или наличные при получении/);
      assert.match(select,/value="online" data-receipt="0" data-payment-note="По ссылке"[^>]*>Оплата по ссылке/);
    }
    for(const payment of ['qr','cash','card','invoice',''])denied(await create({payment}));
    const {url}=json(await create({payment:'qr_cash'}));
    const o=await order(Number(url.split('/').pop()));
    assert.equal(o.details.payment,'qr_cash');
    assert.match((await a(url)).text,/QR или наличные при получении/);
    assert.equal(require('../src/payments/orderBill').eligible({...o,status:'confirmed',exchange:'synced',
      details:{...o.details,delivery_price:0}}),false);
    assert.equal(require('../src/orderFlow').reviewPayment(o),false);
  });

  const credit=(id,amount)=>db.query("INSERT INTO points(user_id,reason,amount) VALUES ($1,'manual',$2)",[id,amount]);
  const points=(subject,extra={})=>a(desk+'/clients?info=points',{token,subject,...extra});
  const debits=async id=>(await db.query(`SELECT user_id,amount,created_by FROM points
    WHERE ref_type='order' AND ref_id=$1 AND reason='redeem'`,[id])).rows;
  const created=async res=>order(Number(json(res).url.split('/').pop()));

  await t.test('Менеджер оформляет заказ с выбранным способом из настроек. При повторе берутся текущее имя и форма 1С',async t=>{
    const {value}=await one("SELECT value FROM settings WHERE key='checkout'");
    const replace=cfg=>db.query("UPDATE settings SET value=$1 WHERE key='checkout'",[cfg]);
    t.after(()=>replace(value));
    const payment='custom_r_0123456789abcdef', prepaid='custom_p_0123456789abcdef';
    const configure=(label,form)=>replace(JSON.stringify({
      ...require('../src/checkout').configFromForm({courier:'1',payments:'qr_cash'}),
      customPayments:[{key:payment,label,hint:''},{key:prepaid,label:'Перевод до выдачи',hint:''}],
      payments:['qr_cash',payment,prepaid],onecPaymentForms:{[payment]:form}
    }));
    const revisionOf=page=>page.text.match(/name="revision" value="([^"]+)"/)[1];
    const select=page=>page.text.match(/<select name="payment"[^>]*>([^]*?)<\/select>/)[1];
    await configure('Терминал курьера','ПлатежнаяКарта');
    const page=await a(desk+'/new');
    assert.match(select(page),/data-receipt="1" data-payment-note="Терминал курьера"[^>]*>Терминал курьера/);
    assert.match(select(page),/data-receipt="0" data-payment-note="Перевод до выдачи"[^>]*>Перевод до выдачи/);
    const body={payment,revision:revisionOf(page),paymentLabel:'Подмена',onecPaymentForm:'Наличная'};
    const o=await created(await create(body));
    assert.equal(o.details.payment,payment);
    assert.equal(o.details.paymentLabel,'Терминал курьера');
    assert.equal(o.details.onecPaymentForm,'ПлатежнаяКарта');
    await configure('Терминал по QR','СистемаБыстрыхПлатежей');
    denied(await create(body));
    assert.match((await a(desk+'/'+o.id)).text,/<b>Оплата<\/b><small>Терминал курьера<\/small>/);
    const repeat=await a(desk+'/new?repeat='+o.id);
    assert.match(select(repeat),/data-payment-note="Терминал по QR" selected>Терминал по QR/);
    const copy=await created(await create({repeat_id:o.id,payment,revision:revisionOf(repeat)}));
    assert.equal(copy.details.paymentLabel,'Терминал по QR');
    assert.equal(copy.details.onecPaymentForm,'СистемаБыстрыхПлатежей');
  });

  await t.test('Менеджер и администратор создают и меняют только тексты для 1С, покупатель их не видит',async()=>{
    const visible={comment:'Выдать одним заказом',addr_note:'Вход со двора'};
    const initial={onec_comment:'Склад <А> & Б\nОдин короб',onec_delivery:'Логисту </textarea>\nПозвонить заранее'};
    const changed={onec_comment:'Для сборки <В>',onec_delivery:'Для рейса <Г>'};
    for (const [request,root,csrf] of [[a,desk,token],[admin,adminDesk,adminToken]]) {
      const add=notes=>request(root+'/new',form({token:csrf,...visible,...notes}));
      const o=await created(await add(initial));
      const path=root+'/'+o.id;
      async function verify(saved,notes) {
        assert.deepEqual(saved.details.onecNotes,{order:notes.onec_comment,delivery:notes.onec_delivery});
        assert.equal(saved.comment,visible.comment);
        assert.equal(saved.details.addr_note,visible.addr_note);
        assert.equal(saved.details.addr.note,visible.addr_note);
        assert.deepEqual(saved.items,o.items);
        assert.equal(saved.total,o.total);
        const page=await customer('/app/orders/'+o.id);
        assert.equal(page.status,200);
        assert.ok(page.text.includes(visible.comment)&&page.text.includes(visible.addr_note));
        assert.doesNotMatch(page.text,/Склад (?:<|&lt;)А|Логисту|Для сборки|Для рейса/);
      }
      await verify(o,initial);
      const edit=async()=>{
        const page=await request(path+'/edit');
        assert.equal(page.status,200);
        const version=page.text.match(/name="version" value="([^"]+)"/)[1];
        const {lease}=json(await request(path+'/lock',{token:csrf,op:'acquire',version}));
        const lines=JSON.stringify([{...line,sku:o.items[0].sku}]);
        const save=notes=>request(path+'/edit',{token:csrf,subject,version,lease,revision,lines,...delivery,...visible,...notes});
        return {text:page.text,save};
      };
      const firstEdit=await edit();
      for (const text of [(await request(path)).text,firstEdit.text]) {
        assert.match(text,/Склад &lt;А&gt; &amp; Б/);
        assert.match(text,/Логисту &lt;\/textarea&gt;/);
        assert.doesNotMatch(text,/Склад <А>|Логисту <\/textarea>/);
      }
      for (const field of Object.keys(initial)) {
        const tooLong={...initial,[field]:'Я'.repeat(2001)};
        denied(await add(tooLong));
        denied(await firstEdit.save(tooLong));
      }
      assert.deepEqual(await order(o.id),o);
      json(await firstEdit.save(changed));
      const saved=await order(o.id);
      await verify(saved,changed);
      assert.equal(saved.edit_revision,o.edit_revision+1);
      const nextEdit=await edit();
      assert.match(nextEdit.text,/Для сборки &lt;В&gt;/);
      assert.match(nextEdit.text,/Для рейса &lt;Г&gt;/);
      const blank={onec_comment:'',onec_delivery:''};
      json(await nextEdit.save(blank));
      await verify(await order(o.id),blank);
    }
  });

  await t.test('Тексты 1С принимают по 2000 символов, пустые поля отличаются от прежней формы',async()=>{
    const numbered=await created(await create({onec_comment:'Телефон у диспетчера\r\nЗаказ сайта № {номер}',onec_delivery:'Для курьера'}));
    assert.deepEqual(numbered.details.onecNotes,{order:'Телефон у диспетчера\nЗаказ сайта № KM-'+String(numbered.id).padStart(6,'0'),delivery:'Для курьера'});
    const notes={order:'Я'.repeat(2000),delivery:'Д'.repeat(2000)};
    const full=await created(await create({onec_comment:notes.order,onec_delivery:notes.delivery}));
    assert.deepEqual(full.details.onecNotes,notes);
    const blank=await created(await create({onec_comment:'',onec_delivery:''}));
    assert.deepEqual(blank.details.onecNotes,{order:'',delivery:''});
    const legacy=await created(await create());
    assert.equal(legacy.details.onecNotes,undefined);
  });

  await t.test('При самовывозе в заказе остаётся только комментарий 1С',async t=>{
    const {value}=await one("SELECT value FROM settings WHERE key='checkout'");
    const replace=cfg=>db.query("UPDATE settings SET value=$1 WHERE key='checkout'",[cfg]);
    t.after(()=>replace(value));
    await replace(JSON.stringify({...JSON.parse(value),pickup:true,pickup_points:['Москва']}));
    const page=await a(desk+'/new');
    const revision=page.text.match(/name="revision" value="([^"]+)"/)[1];
    const o=await created(await create({method:'pickup',point:'0',revision,
      onec_comment:'Выдать на складе',onec_delivery:'Не сохранять при самовывозе'}));
    assert.equal(o.details.method,'pickup');
    assert.deepEqual(o.details.onecNotes,{order:'Выдать на складе'});
    assert.doesNotMatch((await a(desk+'/'+o.id)).text,/Не сохранять при самовывозе/);
  });

  await t.test('Питомники архивного клиента сохраняются в профиле гостя и находятся по второму названию',async()=>{
    const contact=await one(`INSERT INTO archive_contacts(phone,display_name,disposition,city,address,breeds,email)
      VALUES ('+79000000095','Тестовый заводчик','customer','Клин','Дом 9','Корги','test95@example.org')
      RETURNING id,city,address,breeds,email`);
    const subject='c'+contact.id;
    await assign(subject,first);
    const profile=()=>one('SELECT id,kennel FROM users WHERE desk_guest AND desk_contact_id=$1',[contact.id]);
    denied(await create({subject,kennel_names:'Я'.repeat(151)}));
    assert.equal(await profile(),undefined);
    const o=await created(await create({subject,kennel_names:'Белая Ёлка; Горная Заря; белая елка'}));
    assert.deepEqual(await one('SELECT desk_contact_id AS id,city,address,breeds,email FROM users WHERE id=$1',[o.user_id]),contact);
    assert.doesNotMatch(JSON.stringify(o.details),/Дом 9|test95@example|Корги/);
    const kennel='Белая Ёлка; Горная Заря';
    assert.deepEqual(await profile(),{id:o.user_id,kennel});
    const found=await clients(a,desk,token,'Горная Заря');
    assert.deepEqual(found.map(c=>c.subject),[subject]);
    assert.equal(found[0].kennel,kennel);
    assert.deepEqual(found[0].kennelNames,['Белая Ёлка','Горная Заря']);
    assert.equal((await create({subject,kennel_names:'Другое название'})).status,409);
    assert.deepEqual(await profile(),{id:o.user_id,kennel});
    assert.equal((await db.query('SELECT id FROM orders WHERE user_id=$1',[o.user_id])).rowCount,1);
  });

  await t.test('Просмотр баллов проверяет роль, токен и доступ к первому заказу без назначения клиента',async()=>{
    const u=await user('+79000000051','Первый заказ');
    const key='u'+u.id;
    await credit(u.id,47);
    const claim={first_phone:u.phone};
    denied(await customer(desk+'/clients?info=points',{token,subject:key,...claim}));
    denied(await a(adminDesk+'/clients?info=points',{token,subject:key}));
    denied(await points(key,{...claim,token:tokenB}));
    denied(await points('u'+second.id));
    denied(await points(key));
    denied(await points(key,{first_phone:buyer.phone}));
    assert.deepEqual(json(await points(key,claim)),{balance:47,maxPct:50,earnPct:5,tier:'Старт',first:true});
    const assigned=()=>one('SELECT manager FROM analytics_actions WHERE subject=$1',[key]);
    assert.equal(await assigned(),undefined);
    assert.equal((await create({subject:key,...claim,points:'48'})).status,409);
    assert.equal(await assigned(),undefined);
    const o=await created(await create({subject:key,...claim,points:'47'}));
    assert.equal((await assigned()).manager,first.id);
    assert.deepEqual(await debits(o.id),[{user_id:u.id,amount:-47,created_by:first.id}]);
    assert.equal(json(await points(key)).balance,0);
    const phone='+79000000052';
    const fresh={subject:'new',name:'Новый покупатель',phone,consent:'yes'};
    assert.equal(json(await points('new')).balance,0);
    assert.equal((await create({...fresh,points:'1'})).status,409);
    assert.equal(await one('SELECT id FROM users WHERE phone=$1',[phone.slice(1)]),undefined);
  });

  await t.test('Списание проверяет сумму после изменения цены, уровень, копейки и повтор одной заявки',async()=>{
    const payer=await user('+79000000053','Плательщик');
    const key='u'+payer.id;
    await assign(key,second);
    await credit(payer.id,700);
    const body=fields=>form({subject:key,...fields});
    const send=fields=>a(desk+'/new',body(fields));
    for(const points of ['-1','0.5','1e2','100abc','999999999999999999999']){
      assert.equal((await send({points})).status,400,points);
    }
    // 50% от 1 024,58 ₽ дают максимум 512 целых баллов.
    assert.equal((await send({points:'513'})).status,409);
    assert.equal((await send({lines:JSON.stringify([{...line,customPrice:'80'}]),points:'81'})).status,409);
    // После списания 100 ₽ сумма трёх одинаковых упаковок не делится до копейки.
    const uneven=await send({lines:JSON.stringify([{...line,qty:3}]),points:'100'});
    assert.equal(uneven.status,409);
    assert.match(JSON.parse(uneven.text).error,/99 балл/);
    assert.equal(await one('SELECT id FROM orders WHERE user_id=$1',[payer.id]),undefined);
    assert.equal(json(await points(key)).balance,700);
    const full=await created(await send({}));
    assert.equal(full.points_used,0);
    assert.deepEqual(await debits(full.id),[]);
    const request=body({points:'512',who:'other',r_name:other.name,r_phone:other.phone});
    const [left,right]=await Promise.all([a(desk+'/new',request),a(desk+'/new',request)]);
    assert.equal(json(left).url,json(right).url);
    const o=await created(left);
    assert.deepEqual([o.user_id,o.created_by,o.total,o.points_used],[payer.id,first.id,1024.58,512]);
    assert.equal(o.details.phone,other.phone);
    assert.deepEqual(await debits(o.id),[{user_id:payer.id,amount:-512,created_by:first.id}]);
    assert.equal(json(await points(key)).balance,188);
    const events=(await db.query('SELECT actor,note,changes FROM order_events WHERE order_id=$1',[o.id])).rows;
    assert.equal(events.length,1);
    assert.equal(events[0].actor,first.id);
    assert.deepEqual(events[0].changes,[{label:'Списано баллов',from:'0',to:'512'}]);
    const repeatForm=await a(desk+'/new?repeat='+o.id+'&subject='+key);
    assert.equal(repeatForm.status,200);
    assert.doesNotMatch(repeatForm.text,/Остатки справочные|df-points-earn|Заказ появится в списке новых|Подтвердите его отдельно/);
    assert.match(repeatForm.text,/>Создать заказ<\/button>/);
    assert.match(repeatForm.text,/id="df-points-used"/);
    const copy=await created(await send({repeat_id:String(o.id)}));
    assert.equal(copy.points_used,0);
    assert.deepEqual(await debits(copy.id),[]);
    denied(await status(o.id,'new','cancelled',{reviewed:'yes'}));
    assert.equal(json(await points(key)).balance,188);
  });

  await t.test('Архивная карточка использует только связанный гостевой счёт, даже после регистрации на тот же номер',async()=>{
    const c=await one(`INSERT INTO archive_contacts(phone,display_name,disposition)
      VALUES ('+79000000054','Покупатель из архива','customer') RETURNING id,phone`);
    const key='c'+c.id;
    denied(await points(key));
    await assign(key,first);
    assert.equal(json(await points(key)).balance,0);
    assert.equal(await one('SELECT id FROM users WHERE desk_contact_id=$1',[c.id]),undefined);
    const guest=(await created(await create({subject:key}))).user_id;
    const account=await user(c.phone,'Отдельный кабинет');
    const self='u'+account.id;
    await assign(self,first);
    await credit(guest,93);
    await credit(account.id,470);
    denied(await points('u'+guest));
    assert.equal(json(await points(key)).balance,93);
    assert.equal(json(await points(self)).balance,470);
    assert.equal((await create({subject:key,points:'94'})).status,409);
    const adminId=(await one('SELECT id FROM users WHERE is_admin LIMIT 1')).id;
    const info=json(await admin(adminDesk+'/clients?info=points',{token:adminToken,subject:key}));
    assert.equal(info.balance,93);
    const o=await created(await admin(adminDesk+'/new',form({token:adminToken,subject:key,points:'90'})));
    assert.equal(o.user_id,guest);
    assert.deepEqual(await debits(o.id),[{user_id:guest,amount:-90,created_by:adminId}]);
    assert.equal(json(await points(key)).balance,3);
    assert.equal(json(await points(self)).balance,470);
    const standalone=await user('+79000000057','Другой кабинет');
    await assign('u'+standalone.id,first);
    await credit(standalone.id,314);
    const unlinked=await one(`INSERT INTO archive_contacts(phone,display_name,disposition)
      VALUES ($1,'Только архив','customer') RETURNING id`,[standalone.phone]);
    await assign('c'+unlinked.id,first);
    assert.equal(json(await points('u'+standalone.id)).balance,314);
    assert.equal(json(await points('c'+unlinked.id)).balance,0);
  });

  await t.test('Изменение доли списания после выбора клиента учитывается при сохранении',async()=>{
    const u=await user('+79000000086','Проверка лимита');
    const subject='u'+u.id;
    await assign(subject,first);
    await credit(u.id,1000);
    const tier=await one("INSERT INTO loyalty_tiers(name,min_orders,max_redeem_pct) VALUES ('Особый',999,40) RETURNING id");
    await db.query('UPDATE users SET tier_id=$2 WHERE id=$1',[u.id,tier.id]);
    assert.equal(json(await points(subject)).maxPct,40);
    const body=form({subject,points:'400',maxPct:'100',balance:'999999'});
    await db.query('UPDATE loyalty_tiers SET max_redeem_pct=15 WHERE id=$1',[tier.id]);
    assert.equal((await a(desk+'/new',body)).status,409);
    assert.equal(json(await points(subject)).balance,1000);
    // 15% от 1 024,58 ₽ = 153,687 балла. Только целые, с округлением вниз.
    assert.equal((await a(desk+'/new',{...body,points:'154'})).status,409);
    const saved=await created(await a(desk+'/new',{...body,points:'153'}));
    assert.equal(saved.points_used,153);
    assert.equal(json(await points(subject)).balance,847);
  });

  await t.test('Два менеджера не могут потратить один остаток по разным заказам',async()=>{
    const u=await user('+79000000055','Участник программы');
    const key='u'+u.id;
    await assign(key,first);
    await db.query("UPDATE users SET tier_id=(SELECT id FROM loyalty_tiers WHERE name='Серебро') WHERE id=$1",[u.id]);
    await db.query("INSERT INTO orders(user_id,items,address,total,status) VALUES ($1,'[]','',100,'delivered')",[u.id]);
    await credit(u.id,650);
    assert.deepEqual(json(await points(key)),{balance:650,maxPct:70,earnPct:4,tier:'Серебро',first:false});
    const results=await Promise.all([
      create({subject:key,points:'600'}),
      b(desk+'/new',form({subject:key,token:tokenB,points:'600'}))
    ]);
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    const o=await created(results.find(r=>r.status===200));
    assert.equal(o.created_by,results[0].status===200?first.id:second.id);
    assert.deepEqual(await debits(o.id),[{user_id:u.id,amount:-600,created_by:o.created_by}]);
    assert.equal((await db.query('SELECT id FROM orders WHERE user_id=$1 AND points_used>0',[u.id])).rowCount,1);
    assert.equal(json(await points(key)).balance,50);
    const lead=await user('+79000000056','Руководитель','lead_manager');
    const head=await login(lead.phone,desk);
    const headToken=await tokenOf(head,desk);
    assert.equal(json(await head(desk+'/clients?info=points',{subject:key,token:headToken})).balance,50);
    const last=await created(await head(desk+'/new',form({subject:key,token:headToken,points:'50'})));
    assert.deepEqual(await debits(last.id),[{user_id:u.id,amount:-50,created_by:lead.id}]);
  });

  await t.test('После отказа в дубле тот же заказ можно сохранить для найденной карточки ровно один раз',async()=>{
    const existing=await user('+79000000967','');
    const key='u'+existing.id;
    await assign(key,second);
    const draft=form({subject:'new',name:'Тестовый покупатель',phone:existing.phone,consent:'yes',
      lines:JSON.stringify([{...line,customPrice:'3360'}]),street:'Тестовая 71',
      onec_comment:'Уточнить время',onec_delivery:'Второй подъезд'});
    const send=()=>a(desk+'/new',draft);
    assert.equal((await send()).status,409);
    const match=json(await lookupPhone(draft.phone));
    assert.deepEqual(match.items.map(c=>c.subject),[key]);
    draft.subject=match.items[0].subject;
    delete draft.consent;
    delete draft.phone;
    const saved=await created(await send());
    assert.equal((await created(await send())).id,saved.id);
    assert.equal(saved.total,6720);
    assert.equal(saved.user_id,existing.id);
    assert.equal(saved.details.name,draft.name);
    assert.equal(saved.details.addr.street,draft.street);
    assert.deepEqual(saved.details.onecNotes,{order:draft.onec_comment,delivery:draft.onec_delivery});
    assert.deepEqual((await db.query('SELECT name FROM users WHERE phone IN ($1,$2)',[existing.phone,existing.phone.slice(1)])).rows,[{name:''}]);
    assert.deepEqual((await db.query('SELECT manager FROM analytics_actions WHERE subject=$1',[key])).rows,[{manager:second.id}]);
    await db.query("INSERT INTO analytics_actions(subject,manager,result,note) VALUES($1,$2,'stop','')",[key,second.id]);
    assert.deepEqual(json(await lookupPhone(existing.phone)),{conflict:true,items:[]});
    const stopped=json(await a(desk+'/clients?info=phone',{phone:existing.phone,search:'1',token})).items[0];
    assert.equal(stopped.stopped,true);
    assert.equal(stopped.phone,undefined);
  });
});
