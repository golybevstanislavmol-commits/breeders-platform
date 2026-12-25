const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startLocal } = require('../scripts/local-test');

test('Заказы главного менеджера и границы отдела', async t => {
  const { base, db, password, close } = await startLocal();
  t.after(close);
  const desk = '/manager/orders';
  const one = async (sql, args) => (await db.query(sql, args)).rows[0];
  const createUser = (name, number, role = 'breeder') => one(`INSERT INTO users(name,phone,password_hash,role,referral_code)
    SELECT $1,$2,password_hash,$3,$4 FROM users WHERE is_admin LIMIT 1 RETURNING id,phone,'u'||id AS subject`,
    [name, '+790000000' + number, role, randomUUID()]);
  const assign = (client, staff) => db.query(`INSERT INTO analytics_actions(subject,manager,result,note)
    VALUES ($1,$2,'assigned','Перезвонить')`, [client.subject, staff.id]);
  const lead = await createUser('Главный менеджер', 41, 'lead_manager');
  const manager = await createUser('Менеджер отдела', 42, 'manager');
  const admin = await one('SELECT id FROM users WHERE is_admin LIMIT 1');
  const own = await createUser('Личный клиент', 43);
  const other = await createUser('Клиент коллеги', 44);
  const free = await createUser('Свободный клиент', 45);
  const privateBuyer = await createUser('Клиент администратора', 46);
  const noOrders = await createUser('Без заказов', 47);
  const secondLead = await createUser('Заместитель', 48, 'lead_manager');
  const shared = await createUser('Клиент заместителя', 49);
  await assign(own, lead);
  await assign(other, manager);
  await assign(shared, secondLead);
  await assign(privateBuyer, admin);
  const product = await one(`INSERT INTO products(brand,name,sku,price,stock)
    VALUES ('Тест', 'Сухой корм', 'КО-100', 350, 0) RETURNING id,sku,price`);
  const order = async (user, payment = 'cash', points = 0) => (await one(`INSERT INTO orders
    (user_id,items,total,address,details,points_used) VALUES ($1,$2,$3,'Тест',$4,$5) RETURNING id`,
    [user.id, JSON.stringify([{ name:'Корм', product_id:product.id, sku:product.sku, price:product.price, qty:1 }]),
      product.price, { method:'courier', payment }, points])).id;
  const ownId = await order(own);
  const otherId = await order(other);
  const freeId = await order(free);
  const privateId = await order(privateBuyer);
  const staffId = await order(manager);
  const sharedId = await order(shared);
  async function login(user) {
    let cookie = '';
    const request = async (path, body) => {
      const res = await fetch(base + path, { method:body ? 'POST' : 'GET', redirect:'manual',
        headers:{ cookie, origin:base }, body:body && new URLSearchParams(body) });
      cookie = res.headers.get('set-cookie')?.split(';')[0] || cookie;
      return { status:res.status, location:res.headers.get('location'), html:await res.text() };
    };
    assert.equal((await request('/login', { phone:user.phone, password })).location, desk);
    const page = await request(desk + '/new');
    assert.equal(page.status, 200);
    const value = name => page.html.match(new RegExp('name="' + name + '" value="([^"]+)"'))[1];
    const token = value('token'), revision = value('revision');
    return {
      request,token,
      queue:async (query = '') => {
        const page = await request(desk + query);
        assert.equal(page.status, 200);
        return [...page.html.matchAll(/id="order-(\d+)"/g)].map(m => +m[1]).sort((a,b) => a-b);
      },
      search:async q => {
        const res = await request(desk + '/clients?team=1', { token, q });
        assert.equal(res.status, 200);
        return JSON.parse(res.html).items.map(x=>x.subject);
      },
      create:(subject, extra = {}) => request(desk + '/new?team=1', {
        token, revision, key:randomUUID(), subject, lines:JSON.stringify([{ ...product, qty:2 }]),
        method:'courier', city:'Москва', street:'Тестовая 1', payment:'qr_cash', expected_delivery:'0', ...extra,
      }),
      change:(id, status, extra = {}) => request(desk + '/' + id + '/status?team=1',
        { token, from:'new', status, note:'Подтверждение клиента', ...extra }),
    };
  }
  const head = await login(lead), rep = await login(manager);
  const denied = res => assert.ok([403,404,409].includes(res.status), 'Ожидался отказ, HTTP ' + res.status);
  const clientOrders = (client, filters = '') => desk + '?view=all&subject=' + client.subject + filters;

  await t.test('Архив магазина открывает полные данные только на чтение и перепроверяет назначение',async()=>{
    const url=desk+'/archive', order=url+'/s'+privateId;
    await db.query(`UPDATE orders SET comment='Доставка до двери',details=$2 WHERE id=$1`,
      [privateId,{method:'courier',for_other:true,buyer:{name:'Заказчик',phone:'+79000000660'},name:'Получатель',phone:'+79000000661'}]);
    const page=await head.request(url+'?source=shop');
    assert.equal(page.status,200);
    assert.ok(page.html.includes(privateBuyer.phone) && page.html.includes(free.phone));
    assert.ok(!page.html.includes(manager.phone));
    const full=await head.request(order);
    assert.equal(full.status,200);
    assert.match(full.html,/Только просмотр/);
    assert.ok(full.html.includes(privateBuyer.phone) && full.html.includes('+79000000660') && full.html.includes('+79000000661'));
    assert.match(full.html,/Доставка до двери/);
    assert.doesNotMatch(full.html,/Повторить как новый|Изменить заказ|Подтвердить заказ|Сохранить заметку|Назначить ответственного|Передать клиента/);
    denied(await head.request(order+'/edit'));
    denied(await head.change(staffId,'confirmed'));
    assert.equal((await rep.request(order+'?team=1')).status,200);
    assert.equal((await rep.request(url+'/s'+freeId)).status,200);
    const mine=await rep.request(url+'?source=shop&team=1');
    assert.ok(mine.html.includes(other.phone) && mine.html.includes(privateBuyer.phone));
    assert.equal((await rep.request(url+'/s'+otherId)).status,200);
    assert.ok((await rep.request(desk)).html.includes(other.phone));
  });

  await t.test('Поиск и прямая ссылка в архиве 1С. Свободный документ, клиент администратора и связь с сайтом', async()=>{
    const url=desk+'/archive';
    const add=async(num,phones,data={})=>one(`INSERT INTO archive_orders(ref,num,ordered,posted,status,total,currency,phones,data)
      VALUES ($1,$2,now(),false,'Отменён',150,'RUB',$3,$4) RETURNING id,ref`,
      [randomUUID(),num,phones,{lines:[{qty:1,name:'Архивная строка',sku:product.sku,cancelled:true}],...data}]);
    const contact=await one(`INSERT INTO archive_contacts(phone,display_name,disposition)
      VALUES ('+79000000065','Покупатель из архива','customer') RETURNING phone,'c'||id AS subject`);
    const saved=await add('Номер-165',[contact.phone],{address:'Самара, Дачная 15',note:'Второй вход'});
    const noPhone=await add('Номер-166',[]);
    const erased=await add('Номер-167',[contact.phone],{redacted:true});
    const linked=await add('Номер-168',[contact.phone]);
    await db.query(`INSERT INTO ut_orders(order_id,state,job) VALUES ($1,'synced',$2)`,[privateId,{ref:linked.ref,number:'Номер-168'}]);
    const open=doc=>url+'/'+doc.id;
    assert.ok((await head.request(url+'/s'+privateId)).html.includes(open(linked)));
    for (const doc of [saved,noPhone,linked]) {
      assert.equal((await head.request(open(doc))).status,200);
      if (doc===linked) assert.equal((await rep.request(open(doc))).status,200);
      else denied(await rep.request(open(doc)));
    }
    denied(await head.request(open(erased)));
    await assign(contact,admin);
    assert.match((await head.request(url+'?q='+encodeURIComponent('Дачная'))).html,/Номер-165/);
    assert.match((await head.request(open(saved))).html,/Второй вход/);
    assert.deepEqual(await rep.search(contact.phone),[contact.subject]);
    await assign(contact,manager);
    assert.equal((await rep.request(open(saved))).status,200);
    const history=await rep.request(clientOrders(contact));
    assert.match(history.html,/Номер-165/);
    assert.doesNotMatch(history.html,/Номер-167|Номер-168|Повторить и изменить/);
    assert.equal((await rep.request(open(linked))).status,200);
    const stopped=await add('Номер-169',[contact.phone],{note:'Контакт для доставки'});
    await db.query("INSERT INTO analytics_actions(subject,manager,result,note) VALUES ($1,$2,'stop','')",[contact.subject,manager.id]);
    const stoppedPage=await rep.request(open(stopped));
    assert.ok(stoppedPage.html.includes(contact.phone));
    assert.match(stoppedPage.html,/Не связываться/);
    assert.doesNotMatch(stoppedPage.html,/href="tel:/);
    denied(await rep.request(desk+'/new?repeat=a'+saved.id+'&subject='+contact.subject));
    await assign(contact,lead);
    assert.equal((await rep.request(open(saved))).status,200);
    assert.match((await rep.request(url)).html,/Номер-165/);
    assert.match((await rep.request(url)).html,/Номер-168/);
  });

  await t.test('Личные заказы, отдел и ответственный. Подмена параметров не расширяет права', async () => {
    assert.deepEqual(await head.queue(), [ownId]);
    assert.deepEqual(await head.queue('?team=1'), [ownId,otherId,freeId,privateId,sharedId]);
    assert.deepEqual(await head.queue('?team=1&owner=' + manager.id), [otherId]);
    assert.deepEqual(await head.queue('?team=1&owner=free'), [freeId]);
    assert.deepEqual(await rep.queue('?team=1&owner=' + lead.id), [ownId]);
    denied(await rep.create('u'+admin.id,{role:'lead_manager',manager:lead.id,owner:lead.id}));
    assert.deepEqual(await head.search(other.phone), [other.subject]);
    assert.deepEqual(await head.search(free.phone), [free.subject]);
    assert.deepEqual(await head.search(noOrders.phone),[noOrders.subject]);
    assert.deepEqual(await head.search(privateBuyer.phone),[privateBuyer.subject]);
    for (const hidden of [manager, lead, secondLead]) {
      assert.deepEqual(await head.search(hidden.phone), []);
      denied(await head.create(hidden.subject));
    }
    denied(await head.request(desk + '/' + staffId + '?team=1'));
    denied(await head.change(staffId, 'confirmed'));
    for (const id of [ownId,freeId]) {
      assert.equal((await rep.request(desk+'/'+id+'?team=1')).status,200);
      assert.equal((await rep.request(desk+'/'+id+'/edit')).status,200);
    }
    for (const path of ['/admin/desk','/admin/users/new','/admin/payments']) {
      assert.equal((await head.request(path)).status,403);
    }
  });

  await t.test('Прямая ссылка на заказы коллеги или свободного клиента открывает весь отдел', async () => {
    for (const [client,id] of [[other,otherId],[free,freeId]]) {
      const page = await head.request(clientOrders(client));
      assert.equal(page.status,200);
      assert.match(page.html,/aria-current="page">Весь отдел</);
      assert.deepEqual([...page.html.matchAll(/id="order-(\d+)"/g)].map(m=>+m[1]),[id]);
    }
    assert.equal((await head.request(clientOrders(privateBuyer))).status,200);
    assert.equal((await rep.request(clientOrders(free))).status,200);
  });

  await t.test('Главный обрабатывает и повторяет заказ, постоянный ответственный сохраняется', async () => {
    assert.equal((await head.request(desk + '/' + otherId + '?team=1')).status,200);
    assert.equal((await head.change(otherId, 'confirmed')).status,303);
    assert.equal((await head.request(desk + '/new?repeat=' + otherId + '&subject=' + other.subject)).status,200);
    const created=[];
    for (const extra of [{}, { repeat_id:otherId }]) {
      const res = await head.create(other.subject, extra);
      assert.equal(res.status,200,res.html.slice(0,200));
      const url = JSON.parse(res.html).url;
      const id = Number(url.split('?')[0].split('/').pop());
      created.push(id);
      assert.deepEqual(await one('SELECT user_id,created_by,total FROM orders WHERE id=$1', [id]),
        { user_id:other.id, created_by:lead.id, total:700 });
      assert.equal((await rep.request(url)).status,200);
    }
    assert.deepEqual((await db.query('SELECT manager,note FROM analytics_actions WHERE subject=$1', [other.subject])).rows,
      [{ manager:manager.id, note:'Перезвонить' }]);
    assert.deepEqual(await head.queue(), [ownId,...created]);
    assert.deepEqual(await head.queue('?source=manager'),created);
    assert.deepEqual(await head.queue('?team=1&owner='+manager.id),[otherId,...created]);
    assert.deepEqual(await rep.queue(),[otherId,...created]);
    const page=await head.request(desk+'/'+created[0]);
    assert.doesNotMatch(page.html,/Подтвердить заказ|name="status" value="confirmed"/);
    assert.doesNotMatch(page.html,/Внутренняя заметка|Сохранить заметку|Остатки справочные/);
    assert.match(page.html,/href="\/manager\/orders#order-\d+">← Очередь заказов/);
    assert.match((await head.request(desk+'/'+created[0]+'?team=1')).html,/href="\/manager\/orders\?team=1#order-\d+">← Очередь заказов/);
  });

  await t.test('У главного нет права подтверждать возвраты даже по собственному запросу', async () => {
    for (const id of [await order(other,'online'), await order(other,'cash',50)]) {
      denied(await head.change(id,'cancelled',{ reviewed:'yes' }));
      assert.equal((await head.change(id,'request_cancel')).status,303);
      const check = () => one('SELECT status,cancel_request_id FROM orders WHERE id=$1',[id]);
      const before = await check();
      assert.equal(before.status,'new');
      assert.ok(before.cancel_request_id);
      for (const status of ['cancelled','reject_cancel']) {
        denied(await head.change(id,status,{ request_id:before.cancel_request_id, reviewed:'yes' }));
      }
      assert.deepEqual(await check(),before);
    }
    assert.equal((await db.query("SELECT FROM points WHERE reason='refund'")).rowCount,0);
  });

  await t.test('История 1С и повтор доступны лишь для контакта отдела до его исключения', async () => {
    const archive = async (number, suspect = false) => one(`INSERT INTO archive_contacts(phone,display_name,suspect)
      VALUES ($1,'Контакт 1С',$2) RETURNING id,phone,'c'||id AS subject`, ['+790000000' + number,suspect]);
    const contact = await archive(51), unknown = await archive(52), suspect = await archive(53,true);
    await assign(contact,manager);
    await assign(suspect,manager);
    const {id} = await one(`INSERT INTO archive_orders(ref,num,ordered,posted,status,total,currency,phones,data)
      VALUES ($1,'УТ-112',now(),true,'Закрыт',150,'RUB',$2,$3) RETURNING id`,
      [randomUUID(),[contact.phone],{lines:[{qty:1,name:'Архивная строка',sku:product.sku}]}]);
    const history = client => head.request(clientOrders(client,'&team=1'));
    const repeat = desk + '/new?repeat=a' + id + '&subject=' + contact.subject;
    for (const hidden of [unknown,suspect]) {
      denied(await history(hidden));
      denied(await head.request(clientOrders(hidden)));
      denied(await head.request(desk+'/new?subject='+hidden.subject));
    }
    assert.deepEqual(await head.search(unknown.phone),[unknown.subject]);
    assert.deepEqual(await head.search(suspect.phone),[]);
    // У свободного клиента подтверждённый номер не открывает свободный архив отдела.
    await db.query("UPDATE archive_contacts SET disposition='customer' WHERE id=$1",[unknown.id]);
    await db.query('INSERT INTO verified_phones(phone,uid,main) VALUES ($1,$2,true)',[unknown.phone,free.id]);
    assert.deepEqual(await head.search(unknown.phone),[]);
    denied(await head.create(unknown.subject,{first_phone:unknown.phone}));
    await db.query(`INSERT INTO archive_orders(ref,num,ordered,posted,status,total,currency,phones,data)
      VALUES ($1,'УТ-113',now(),true,'Закрыт',150,'RUB',$2,$3)`,
      [randomUUID(),[unknown.phone],{lines:[{qty:1,name:'Архив',sku:product.sku}]}]);
    const hiddenArchive=await history(free);
    assert.equal(hiddenArchive.status,200);
    assert.ok(!hiddenArchive.html.includes('УТ-113'));
    const orders = await history(contact);
    assert.equal(orders.status,200);
    assert.ok(orders.html.includes('УТ-112'));
    for (const filters of ['', '&q='+encodeURIComponent('УТ-112')]) {
      const page = await head.request(clientOrders(contact,filters));
      assert.equal(page.status,200);
      assert.match(page.html,/Прошлые заказы из 1С · 1</);
      assert.match(page.html,/Все · 0</);
      assert.match(page.html,/УТ-112/);
      assert.match(page.html,/Архивная строка/);
    }
    const site = await head.request(clientOrders(contact,'&source=site'));
    assert.equal(site.status,200);
    assert.match(site.html,/Все · 0</);
    assert.doesNotMatch(site.html,/УТ-112|Архивная строка/);
    assert.equal((await head.request(repeat)).status,200);
    const created = await head.create(contact.subject,{repeat_id:'a'+id});
    assert.equal(created.status,200,created.html.slice(0,150));
    const {url} = JSON.parse(created.html);
    assert.equal((await rep.request(url)).status,200);
    // У клиента сайта есть подтверждённый дополнительный номер из архива.
    // Переход через профиль сайта не должен обходить запрет на контакт в 1С.
    await db.query("UPDATE archive_contacts SET disposition='customer' WHERE id=$1",[contact.id]);
    await db.query('INSERT INTO verified_phones(phone,uid,main) VALUES ($1,$2,true)',[contact.phone,own.id]);
    assert.ok((await history(own)).html.includes('УТ-112'));
    await assign(contact,admin);
    const linked = await history(own);
    assert.equal(linked.status,200);
    assert.ok(linked.html.includes('УТ-112'));
    assert.equal((await head.request(repeat)).status,200);
    await assign(contact,manager);
    await db.query("UPDATE archive_contacts SET disposition='service' WHERE id=$1",[contact.id]);
    for (const path of [url,repeat]) denied(await head.request(path));
    denied(await history(contact));
    denied(await head.create(contact.subject,{repeat_id:'a'+id}));
  });

  await t.test('Назначение администратору сохраняет доступ, повторная отправка формы не дублирует заказ', async () => {
    const saved = { key:randomUUID() };
    const created = await head.create(other.subject,saved);
    assert.equal(created.status,200);
    const {url} = JSON.parse(created.html);
    const n = async () => (await one('SELECT count(*)::int AS n FROM orders WHERE user_id=$1',[other.id])).n;
    const before = await n();
    await assign(other,admin);
    assert.equal((await head.request(url)).status,200);
    assert.equal((await head.create(other.subject,saved)).status,200);
    assert.equal(await n(),before);
    assert.equal((await rep.create(other.subject,{repeat_id:otherId})).status,200);
    assert.deepEqual(await head.search(other.phone),[other.subject]);
    assert.equal(await n(),before+1);
    assert.equal((await head.change(otherId,'shipped',{from:'confirmed',fee:0})).status,303);
    assert.equal((await one('SELECT manager FROM analytics_actions WHERE subject=$1 ORDER BY id DESC LIMIT 1',[other.subject])).manager,admin.id);
    await assign(other,manager);
  });

  await t.test('Первый заказ · поиск у обоих менеджеров, назначение только после успешной записи', async () => {
    const first=await createUser('Тестович Станислав',81);
    const verified=buyer=>db.query('INSERT INTO verified_phones(phone,uid,main) VALUES($1,$2,true)',[buyer.phone,buyer.id]);
    await verified(first);
    const params={first_phone:first.phone};
    for (const viewer of [head,rep]) {
      const response=await viewer.request(desk+'/clients',{token:viewer.token,q:'тестов'});
      const [hit]=JSON.parse(response.html).items;
      assert.equal(hit.subject,first.subject);
      assert.equal(hit.phone,first.phone);
      assert.equal(hit.firstOrder,true);
      assert.equal(hit.hasAddresses,false);
      assert.deepEqual(await viewer.search('0081'),[first.subject]);
      denied(await viewer.request(desk+'/addresses',{token:viewer.token,subject:first.subject}));
      denied(await viewer.request(clientOrders(first)));
      denied(await viewer.create(first.subject));
      denied(await viewer.create(first.subject,{first_phone:other.phone}));
      denied(await viewer.create(privateBuyer.subject,{first_phone:privateBuyer.phone}));
    }
    const bad=await rep.create(first.subject,{...params,lines:'[]'});
    assert.equal(bad.status,400);
    const owners=()=>db.query('SELECT manager,actor,owner_change FROM analytics_actions WHERE subject=$1',[first.subject]);
    assert.equal((await owners()).rowCount,0);
    const otherManager=await createUser('Другой менеджер',84,'manager');
    const rival=await login(otherManager);
    const pair=await Promise.all([rep.create(first.subject,params),rival.create(first.subject,params)]);
    assert.deepEqual(pair.map(r=>r.status).sort(),[200,409]);
    denied(await head.create(first.subject,params));
    const [winner,loser,ownerId]=pair[0].status===200?[rep,rival,manager.id]:[rival,rep,otherManager.id];
    assert.deepEqual((await owners()).rows,[{manager:ownerId,actor:ownerId,owner_change:true}]);
    assert.equal((await one('SELECT count(*)::int n FROM orders WHERE user_id=$1',[first.id])).n,1);
    assert.equal((await winner.request(clientOrders(first))).status,200);
    assert.deepEqual(await loser.search(first.phone),[first.subject]);
    assert.equal((await loser.request(clientOrders(first))).status,200);
    const unverified=await createUser('Первый без СМС',82);
    assert.deepEqual(await rep.search(unverified.phone),[unverified.subject]);
    assert.equal((await rep.create(unverified.subject,{first_phone:unverified.phone})).status,200);
    const conflict=await createUser('Конфликт телефонов',86);
    await db.query('INSERT INTO verified_phones(phone,uid,main) VALUES($1,$2,false)',[conflict.phone,other.id]);
    assert.deepEqual(await head.search(conflict.phone),[]);
    denied(await rep.create(conflict.subject,{first_phone:conflict.phone}));
    const linked=await createUser('Служебный контакт',83);
    await verified(linked);
    await db.query("INSERT INTO archive_contacts(phone,disposition) VALUES ($1,'service')",[linked.phone]);
    assert.deepEqual(await rep.search(linked.phone),[]);
    denied(await head.create(linked.subject,{first_phone:linked.phone}));
  });

  await t.test('Покупатель администратора без заказов и СМС доступен обоим менеджерам без переназначения',async()=>{
    const buyer=await createUser('Станислав Тестович',85);
    await assign(buyer,admin);
    for (const viewer of [head,rep]) {
      const response=await viewer.request(desk+'/clients',{token:viewer.token,q:'тестович'});
      const hit=JSON.parse(response.html).items.find(c=>c.subject===buyer.subject);
      assert.equal(hit.phone,buyer.phone);
      assert.equal(hit.firstOrder,false);
      assert.deepEqual(await viewer.search(buyer.phone),[buyer.subject]);
      denied(await viewer.create(buyer.subject,{first_phone:buyer.phone}));
    }
    const created=await head.create(buyer.subject);
    assert.equal(created.status,200);
    const {url}=JSON.parse(created.html);
    assert.equal((await rep.request(url)).status,200);
    assert.equal((await rep.request(url.split('?')[0]+'/edit')).status,200);
    const id=Number(url.split('?')[0].split('/').pop());
    assert.deepEqual(await head.queue('?q='+buyer.phone),[id]);
    assert.deepEqual(await rep.queue('?q='+buyer.phone),[]);
    assert.deepEqual(await rep.queue('?team=1&q='+buyer.phone),[id]);
    const mine=await head.request(desk+'?q='+buyer.phone);
    assert.match(mine.html,/name="stage" value="new"[^>]*>\s*<span>Новый<\/span><small>1</);
    assert.match(mine.html,/Все · 1</);
    assert.deepEqual((await db.query('SELECT created_by FROM orders WHERE user_id=$1',[buyer.id])).rows,[{created_by:lead.id}]);
    assert.deepEqual((await db.query('SELECT manager FROM analytics_actions WHERE subject=$1',[buyer.subject])).rows,[{manager:admin.id}]);
    assert.equal((await db.query('SELECT FROM verified_phones WHERE uid=$1',[buyer.id])).rowCount,0);
  });

  await t.test('Главный выбирает менеджера 1С без смены автора и ответственного за клиента', async () => {
    const buyer = await createUser('Покупатель с выбором менеджера',90);
    const disabled = await createUser('Отключённый сотрудник',91,'staff_disabled');
    await assign(buyer,secondLead);
    const ref = randomUUID();
    await db.query(`INSERT INTO ut_managers(uid,manager_ref,label,revision) VALUES
      ($1,$2,'Главный менеджер',1),($3,$4,'Менеджер отдела',2),($5,$6,'Отключённый сотрудник',1),($7,NULL,NULL,1)`,
      [lead.id,randomUUID(),manager.id,ref,disabled.id,randomUUID(),secondLead.id]);
    const owner = await login(secondLead);
    const select = /<select\b[^>]*name="order_manager"[^>]*>([\s\S]*?)<\/select>/;
    const options = (await head.request(desk+'/new')).html.match(select)?.[1];
    assert.ok(options);
    assert.ok(!options.includes(ref));
    const self = lead.id+':1', colleague = manager.id+':2';
    const choices = [...options.matchAll(/<option\b[^>]*>/g)].map(m=>m[0]);
    assert.ok(choices.some(tag=>tag.includes('value="'+self+'"') && tag.includes('selected')));
    assert.ok(choices.some(tag=>tag.includes('value="'+colleague+'"') && !tag.includes('selected')));
    assert.ok(!options.includes('value="'+disabled.id+':') && !options.includes('value="'+secondLead.id+':'));
    assert.match((await owner.request(desk+'/new')).html,select);
    assert.doesNotMatch((await rep.request(desk+'/new')).html,select);
    assert.equal((await rep.create(buyer.subject,{order_manager:self})).status,403);
    for (const order_manager of [ref,manager.id+':1',disabled.id+':1',secondLead.id+':1']) {
      const rejected = await head.create(buyer.subject,{order_manager});
      assert.ok([400,409].includes(rejected.status),'Ожидался отказ, HTTP '+rejected.status);
    }
    assert.equal((await db.query('SELECT FROM orders WHERE user_id=$1',[buyer.id])).rowCount,0);

    const form = {key:randomUUID(),order_manager:colleague};
    const created = await head.create(buyer.subject,form);
    assert.equal(created.status,200,created.html.slice(0,200));
    const {url} = JSON.parse(created.html);
    const path = url.split('?')[0], id = Number(path.split('/').pop());
    const replay = await head.create(buyer.subject,form);
    assert.equal(replay.status,200);
    assert.equal(JSON.parse(replay.html).url,url);
    assert.deepEqual((await db.query('SELECT id,created_by,onec_manager_id,onec_manager_ref FROM orders WHERE user_id=$1',[buyer.id])).rows,
      [{id,created_by:lead.id,onec_manager_id:manager.id,onec_manager_ref:ref}]);
    assert.deepEqual((await db.query('SELECT manager FROM analytics_actions WHERE subject=$1',[buyer.subject])).rows,
      [{manager:secondLead.id}]);
    const events = (await db.query('SELECT actor,changes FROM order_events WHERE order_id=$1',[id])).rows;
    assert.equal(events.length,1);
    assert.equal(events[0].actor,lead.id);
    assert.ok(events[0].changes.some(c=>c.label==='Менеджер 1С' && c.to==='Менеджер отдела'));
    const query = '?q='+buyer.phone+'&source=manager';
    for (const viewer of [head,rep,owner]) assert.deepEqual(await viewer.queue(query),[id]);
    assert.deepEqual(await rep.queue(query+'&team=1&owner='+manager.id),[]);
    assert.deepEqual(await rep.queue(query+'&team=1&owner='+secondLead.id),[id]);
    const page = await rep.request(path);
    assert.equal(page.status,200);
    const summary = page.html.split('<section class="ds-box ds-summary">')[1].split('<section class="ds-box">')[0];
    assert.match(summary,/Менеджер 1С/);
    assert.match(summary,/Менеджер отдела/);
    assert.match(summary,/Ответственный · Заместитель/);
    assert.match(page.html,/href="\/manager\/orders#order-\d+">← Очередь заказов/);

    const repeat = await head.request(desk+'/new?repeat='+id+'&subject='+buyer.subject);
    assert.ok(repeat.html.match(select)?.[1].includes('value="'+self+'" selected'));
    const ownOrder = await head.create(buyer.subject,{order_manager:self});
    assert.equal(ownOrder.status,200);
    assert.equal((await one('SELECT onec_manager_id FROM orders WHERE user_id=$1 AND id<>$2',[buyer.id,id])).onec_manager_id,lead.id);
    assert.deepEqual(await rep.queue(query),[id]);
  });

  await t.test('Нового клиента закрепляем за выбранным менеджером 1С, а автором остаётся главный',async()=>{
    const chosen=await createUser('Выбранный менеджер',92,'manager');
    await db.query('INSERT INTO ut_managers(uid,manager_ref,label,revision) VALUES ($1,$2,$3,1)',
      [chosen.id,randomUUID(),'Выбранный менеджер']);
    const account=await createUser('Клиент без заказов',93);
    for (const [subject,details] of [
      ['new',{name:'Новый клиент',phone:'+79000000094',consent:'yes'}],
      [account.subject,{first_phone:account.phone}]
    ]) {
      const form={...details,key:randomUUID(),order_manager:chosen.id+':1'};
      const created=await head.create(subject,form);
      assert.equal(created.status,200,created.html.slice(0,200));
      assert.equal(JSON.parse((await head.create(subject,form)).html).url,JSON.parse(created.html).url);
      const {user_id,created_by,onec_manager_id}=await one(
        'SELECT user_id,created_by,onec_manager_id FROM orders WHERE checkout_key=$1',[form.key]);
      assert.equal(created_by,lead.id);
      assert.equal(onec_manager_id,chosen.id);
      if (subject!=='new') assert.equal(user_id,account.id);
      assert.deepEqual((await db.query('SELECT manager,actor,owner_change FROM analytics_actions WHERE subject=$1',
        ['u'+user_id])).rows,[{manager:chosen.id,actor:lead.id,owner_change:true}]);
    }
  });

  await t.test('Свободный архивный контакт можно выбрать по имени, питомнику и части номера без доступа к истории',async()=>{
    const contact=await one(`INSERT INTO archive_contacts(phone,display_name,kennel,disposition,city,address,email)
      VALUES ('+79000009731','Покупательница Тихонова','Белый Иней','customer','Закрытый город','Скрытый адрес','hidden@example.test')
      RETURNING id,phone,'c'||id AS subject`);
    const {subject,phone}=contact;
    const owners=async()=> (await db.query('SELECT manager,actor,owner_change FROM analytics_actions WHERE subject=$1',[subject])).rows;
    const guests=async()=> (await db.query('SELECT id FROM users WHERE desk_contact_id=$1',[contact.id])).rows;
    const lookup=desk+'/clients?info=phone', points=desk+'/clients?info=points';
    const claim={subject,first_phone:phone};
    denied(await rep.request(lookup,{token:head.token,phone}));
    denied(await head.request(points,{token:rep.token,...claim}));
    for (const viewer of [head,rep]) {
      const {token}=viewer;
      for (const q of ['тихон','иней','9731']) assert.deepEqual(await viewer.search(q),[subject]);
      for (const res of [await viewer.request(desk+'/clients',{token,q:'тихон'}),
        await viewer.request(lookup,{token,phone})]) {
        assert.equal(res.status,200);
        assert.doesNotMatch(res.html,/Закрытый город|Скрытый адрес|hidden@example/);
        const {items}=JSON.parse(res.html);
        assert.deepEqual(items.map(c=>[c.subject,c.phone,c.firstOrder,c.hasAddresses]),[[subject,phone,true,false]]);
      }
      denied(await viewer.request('/manager/'+subject));
      denied(await viewer.request(clientOrders(contact)));
      denied(await viewer.request(desk+'/addresses',{token,...claim}));
      denied(await viewer.request(points,{token,subject}));
      denied(await viewer.request(points,{token,subject,first_phone:other.phone}));
      const terms=await viewer.request(points,{token,...claim});
      assert.equal(terms.status,200);
      assert.equal(JSON.parse(terms.html).balance,0);
      denied(await viewer.create(subject));
      denied(await viewer.create(subject,{first_phone:other.phone}));
    }
    const chosen=await createUser('Ответственный за архивного клиента',95,'manager');
    await db.query('INSERT INTO ut_managers(uid,manager_ref,label,revision) VALUES ($1,$2,$3,1)',
      [chosen.id,randomUUID(),'Ответственный за архивного клиента']);
    const form={key:randomUUID(),first_phone:phone,order_manager:chosen.id+':1'};
    assert.equal((await head.create(subject,{...form,lines:'[]'})).status,400);
    assert.equal((await head.create(subject,{...form,points:'1'})).status,409);
    assert.deepEqual(await owners(),[]);
    assert.deepEqual(await guests(),[]);
    const created=await head.create(subject,form);
    assert.equal(created.status,200,created.html.slice(0,200));
    assert.equal(JSON.parse((await head.create(subject,form)).html).url,JSON.parse(created.html).url);
    denied(await rep.create(subject,{first_phone:phone}));
    assert.deepEqual(await owners(),[{manager:chosen.id,actor:lead.id,owner_change:true}]);
    const orders=(await db.query('SELECT user_id,created_by,onec_manager_id FROM orders WHERE checkout_key=$1',[form.key])).rows;
    assert.equal(orders.length,1);
    assert.equal(orders[0].created_by,lead.id);
    assert.equal(orders[0].onec_manager_id,chosen.id);
    assert.deepEqual(await guests(),[{id:orders[0].user_id}]);
    assert.equal((await rep.request(clientOrders(contact))).status,200);
    assert.equal((await rep.request(desk+'/addresses',{token:rep.token,subject})).status,200);
  });

  await t.test('Поиск не открывает свободные архивные карточки с ограничениями и конфликтующими номерами',async()=>{
    const add=async(phone,disposition='pending',suspect=false)=>one(`INSERT INTO archive_contacts(phone,display_name,disposition,suspect)
      VALUES ($1,'Группа закрытых контактов',$2,$3) RETURNING id,phone,'c'||id AS subject`,[phone,disposition,suspect]);
    const stopped=await add('+79000009732','customer');
    await db.query("INSERT INTO analytics_actions(subject,manager,result,note) VALUES ($1,NULL,'stop','')",[stopped.subject]);
    const linked=await add('+79000009733','customer');
    await db.query(`INSERT INTO users(name,phone,password_hash,referral_code,desk_guest,desk_contact_id)
      VALUES ('Гостевой профиль',$1,'!',$2,true,$3)`,[linked.phone.slice(1),randomUUID(),linked.id]);
    const restricted=[stopped,linked,await add(own.phone,'customer'),await add('+79000009734','service'),
      await add('+79000009735','pending',true)];
    for (const viewer of [head,rep]) {
      assert.deepEqual(await viewer.search('группа закрытых'),[]);
      for (const c of restricted) {
        assert.ok(!(await viewer.search(c.phone)).includes(c.subject));
        denied(await viewer.create(c.subject,{first_phone:c.phone}));
      }
    }
  });

  await t.test('Сверка с 1С закрыта для обычного менеджера и требует токен и версию',async()=>{
    const url = desk+'/'+otherId+'/reconcile';
    assert.equal((await rep.request(url)).status,403);
    assert.equal((await rep.request(url,{token:rep.token,version:'test'})).status,403);
    assert.equal((await head.request(url,{version:'test'})).status,403);
    assert.equal((await head.request(url,{token:head.token})).status,400);
    assert.equal((await head.request(url,{token:head.token,version:'test',price:'1'})).status,400);
    assert.doesNotMatch((await head.request(desk+'/'+otherId)).html,/Сверить изменения 1С/);
  });

  await t.test('После понижения роли старый сеанс и сохранённая форма теряют доступ', async () => {
    await db.query("UPDATE users SET role='manager' WHERE id=$1",[lead.id]);
    const rejected = await head.change(freeId,'confirmed');
    assert.ok([302,403].includes(rejected.status));
    assert.equal((await one('SELECT status FROM orders WHERE id=$1',[freeId])).status,'new');
    const former = await login(lead);
    assert.ok((await former.queue('?team=1')).includes(ownId));
    assert.equal((await former.request(desk+'/'+otherId)).status,200);
    denied(await former.request(desk+'/archive/s'+staffId));
  });
});
