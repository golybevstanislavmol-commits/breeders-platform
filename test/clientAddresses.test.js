const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startLocal } = require('../scripts/local-test');
const { isCancelledStatus } = require('../src/services/archiveStatus');

const cancelledStatuses = ['Отменен','отменён','ОТМЕНЁН','Отказ','отказ','ОТКАЗ',
  'Аннулирован','аннулирован','АННУЛИРОВАН','Заказ оТмЕнЁн клиентом'];

test('ISO-04 · Проверка статуса архивного заказа до выдачи адреса', () => {
  for (const status of cancelledStatuses) assert.equal(isCancelledStatus(status),true,status);
  for (const status of ['Закрыт','К отгрузке']) assert.equal(isCancelledStatus(status),false,status);
});

test('Адреса доставки в карточке клиента и рабочем месте', async t => {
  const { base, db, adminPhone, password, close } = await startLocal();
  t.after(close);
  const one = async (sql, args) => (await db.query(sql, args)).rows[0];
  const user = (number, role) => one(`INSERT INTO users(name,phone,role,password_hash,referral_code,addr_seeded)
    SELECT 'Тест',$1,$2,password_hash,$3,true FROM users WHERE is_admin LIMIT 1 RETURNING id,phone,'u'||id AS subject`,
    ['+790000000' + number, role, randomUUID()]);
  const manager = await user(61,'manager'), colleague = await user(62,'manager');
  const buyer = await user(63,'breeder');
  // Даже одинаковый телефон не связывает адресные книги сайта и архива.
  const contact = await one(`INSERT INTO archive_contacts(phone,display_name)
    VALUES ($1,'Архивный клиент') RETURNING id,phone,'c'||id AS subject`, [buyer.phone]);
  const assign = (client, staff, result='assigned') => db.query(`INSERT INTO analytics_actions(subject,manager,result,note)
    VALUES ($1,$2,$3,'')`, [client.subject,staff.id,result]);
  await assign(contact,manager);
  await assign(buyer,manager);
  const source = { address:'Клин, Архивная 18', note:'Личная заметка', lines:[{ qty:1, name:'Корм' }] };
  const order = await one(`INSERT INTO archive_orders(ref,num,ordered,posted,status,total,currency,phones,data)
    VALUES ($1,'УТ-112','2026-03-16 12:00',true,'Закрыт',150,'RUB',$2,$3) RETURNING id`,
    [randomUUID(),[contact.phone],source]);
  await db.query(`INSERT INTO archive_contact_addresses(contact_id,source_order_id,city,street,flat,entrance,floor,source_hash)
    SELECT $1,id,'Клин','Архивная 18','5','2','3',
      md5(jsonb_build_array(data->>'address',data->>'note',data->>'delivery',data->>'extra')::text)
    FROM archive_orders WHERE id=$2`, [contact.id,order.id]);

  async function session(phone) {
    let cookie = '';
    const request = async (uri, body) => {
      const res = await fetch(base + uri, { method:body ? 'POST' : 'GET', redirect:'manual',
        headers:{ cookie,origin:base }, body:body && new URLSearchParams(body) });
      cookie = res.headers.get('set-cookie')?.split(';')[0] || cookie;
      return { status:res.status, text:await res.text() };
    };
    assert.equal((await request('/login', { phone,password })).status,302);
    return request;
  }
  async function login(phone, path='/manager/orders') {
    const request = await session(phone);
    const token = (await request(path + '/new')).text.match(/name="token" value="([^"]+)"/)[1];
    return {
      request, token,
      addresses:(client, csrf=token) => request(path + '/addresses', { subject:client.subject,token:csrf }),
      form:client => request(path + '/new?subject=' + client.subject),
      search:q => request(path + '/clients', { q,token }),
    };
  }
  const own = await login(manager.phone), other = await login(colleague.phone);
  const admin = await login(adminPhone,'/admin/desk');
  const items = response => {
    assert.equal(response.status,200);
    return JSON.parse(response.text).items;
  };
  const profile = '/manager/' + contact.subject;

  await t.test('Поиск даёт лишь признак наличия адресов, выбранный клиент — адрес без заметок', async () => {
    const result = await own.search(contact.phone);
    const row = items(result).find(r=>r.subject===contact.subject);
    assert.equal(row.hasAddresses,true);
    assert.equal(row.addresses,undefined);
    assert.doesNotMatch(result.text,/Архивная 18|Личная заметка/);
    for (const staff of [own,admin]) {
      const response = await staff.addresses(contact);
      assert.doesNotMatch(response.text,/Личная заметка|source_hash|source_order_id/);
      assert.deepEqual(items(response).map(a=>[a.city,a.street,a.flat,a.entrance,a.floor,a.day]),
        [['Клин','Архивная 18','5','2','3','16.03.2026']]);
      assert.match((await staff.form(contact)).text,/Архивная 18/);
    }
    for (const res of [await own.request(profile),await admin.request('/admin/breeders/contact/' + contact.id)]) {
      assert.equal(res.status,200);
      assert.match(res.text,/Адреса доставки · 1/);
      assert.match(res.text,/Клин, Архивная 18, кв. 5/);
    }
  });

  await t.test('Проверяются токен и доступ отдела при каждом обращении', async () => {
    assert.equal((await own.addresses(contact,other.token)).status,403);
    assert.deepEqual(items(await other.search(contact.phone)).map(c=>c.subject).sort(),[contact.subject,buyer.subject].sort());
    for (const res of [await other.addresses(contact),await other.form(contact),await other.request(profile)]) {
      assert.equal(res.status,200);
      assert.match(res.text,/Архивная 18/);
    }
    await assign(contact,colleague);
    assert.equal((await own.addresses(contact)).status,200);
    assert.equal(items(await other.addresses(contact)).length,1);
    await assign(contact,manager);
  });

  await t.test('Из книги сайта доступны только адреса собственных доставок, без кода и записок', async () => {
    const seed = async (street, details={}, status='new', creator=null) => {
      const addr = { city:'Клин',street,intercom:'Секрет',note:'Инструкция' };
      await db.query(`INSERT INTO user_addresses(user_id,city,street,intercom,note)
        VALUES ($1,$2,$3,$4,$5)`, [buyer.id,addr.city,street,addr.intercom,addr.note]);
      await db.query(`INSERT INTO orders(user_id,items,total,address,details,status,created_by)
        VALUES ($1,'[]',200,$2,$3,$4,$5)`, [buyer.id,addr.city + ', ' + street,
        { method:'courier',addr,phone:buyer.phone,...details },status,creator]);
    };
    await seed('Садовая 10');
    await seed('Чужая 1',{ for_other:true });
    await seed('Чужая 2',{ phone:colleague.phone });
    await seed('Чужая 3',{ method:'pickup' });
    await seed('Чужая 4',{},'cancelled');
    await seed('Чужая 5',{},'new',manager.id);
    const res = await own.addresses(buyer);
    assert.deepEqual(items(res).map(a=>a.street),['Садовая 10']);
    assert.doesNotMatch(res.text,/Секрет|Инструкция|Архивная 18|Чужая/);
    for (const page of [await own.request('/manager/' + buyer.subject),await admin.request('/admin/users/' + buyer.id)]) {
      assert.equal(page.status,200);
      assert.match(page.text,/Садовая 10/);
      assert.doesNotMatch(page.text,/Секрет|Инструкция|Архивная 18|Чужая/);
    }
    assert.doesNotMatch((await own.addresses(contact)).text,/Садовая 10/);
    await db.query('DELETE FROM user_addresses WHERE user_id=$1',[buyer.id]);
    assert.deepEqual(items(await own.addresses(buyer)),[]);
  });

  await t.test('ISO-04 · Отмена, отказ и аннулирование скрывают адрес в любом регистре', async () => {
    const repeatable = () => require('../src/deskData').archive(db, {is_admin:true}, contact, order.id);
    const countsForFrequency = async () => (await require('../src/onec/frequency').source(db))
      .some(row => row.id === order.id && row.ok);
    assert.equal((await repeatable()).length,1);
    assert.equal(await countsForFrequency(),true);
    const setStatus = status => db.query('UPDATE archive_orders SET status=$1 WHERE id=$2',[status,order.id]);
    try {
      for (const status of ['','   ']) {
        await setStatus(status);
        assert.deepEqual(items(await own.addresses(contact)),[], 'Статус неизвестен');
      }
      for (const status of cancelledStatuses) {
        await setStatus(status);
        assert.equal((await repeatable()).length,0,status);
        assert.equal(await countsForFrequency(),false,status);
        assert.deepEqual(items(await own.addresses(contact)),[],status);
        assert.equal(items(await own.search(contact.phone)).find(c=>c.subject===contact.subject).hasAddresses,false,status);
        assert.doesNotMatch((await own.form(contact)).text,/Архивная 18/,status);
      }
    } finally {
      await setStatus('Закрыт');
    }
  });

  await t.test('ISO-04 · Совпадение телефона не открывает адрес действующего заказа без прав', async () => {
    assert.deepEqual(items(await own.addresses(contact)).map(a=>a.street),['Архивная 18']);
    assert.deepEqual(items(await own.addresses(buyer)),[]);
    const request = await session(buyer.phone);
    const response = await request('/manager/orders/addresses',{subject:contact.subject,token:own.token});
    assert.equal(response.status,403);
    assert.doesNotMatch(response.text,/Архивная 18/);
    assert.equal((await request(profile)).status,403);
  });

  await t.test('Адрес скрывается при снятии проведения или изменении источника', async () => {
    for (const update of ["posted=false","data=data-'note'","phones=ARRAY['+79000000069']"]) {
      await db.query('UPDATE archive_orders SET ' + update + ' WHERE id=$1',[order.id]);
      assert.deepEqual(items(await own.addresses(contact)),[]);
      assert.doesNotMatch((await own.form(contact)).text,/Архивная 18/);
      await db.query("UPDATE archive_orders SET status='Закрыт',posted=true,data=$2,phones=$3 WHERE id=$1",
        [order.id,source,[contact.phone]]);
    }
    assert.equal(items(await own.addresses(contact)).length,1);
  });

  await t.test('Запрет связи скрывает адрес, удаление контакта удаляет и его книгу', async () => {
    await assign(contact,manager,'stop');
    assert.deepEqual(items(await own.addresses(contact)),[]);
    assert.deepEqual(items(await admin.addresses(contact)),[]);
    assert.doesNotMatch((await own.form(contact)).text,/Архивная 18/);
    assert.doesNotMatch((await own.request(profile)).text,/Архивная 18/);
    await db.query('DELETE FROM archive_contacts WHERE id=$1',[contact.id]);
    assert.equal((await db.query('SELECT FROM archive_contact_addresses WHERE contact_id=$1',[contact.id])).rowCount,0);
  });
});
