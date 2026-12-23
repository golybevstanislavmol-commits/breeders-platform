const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startLocal } = require('../scripts/local-test');

test('Заказы клиента в административных карточках контакта и пользователя', async t => {
  const { base, db, adminPhone, password, close } = await startLocal();
  t.after(close);
  const one = async (sql,args) => (await db.query(sql,args)).rows[0];
  const user = (phone,role,contact=null) => one(`INSERT INTO users(name,phone,role,password_hash,referral_code,desk_guest,desk_contact_id)
    SELECT 'Тест',$1,$2,password_hash,$3,$4,$5 FROM users WHERE is_admin LIMIT 1 RETURNING id,phone`,
    [phone,role,randomUUID(),!!contact,contact]);
  const manager = await user('+79000000061','manager');
  const buyer = await user('+79000000062','breeder');
  const contact = await one("INSERT INTO archive_contacts(phone,display_name) VALUES ($1,'Контакт') RETURNING id",[buyer.phone]);
  const guest = await user(buyer.phone.slice(1),'breeder',contact.id);
  const add = async (uid,price,actor=null) => (await one(`INSERT INTO orders(user_id,items,total,address,created_by)
    VALUES ($1,$2,$3,'',$4) RETURNING id`,[uid,JSON.stringify([{name:'Корм',qty:1,price}]),price,actor])).id;
  const order = await add(guest.id,14402,manager.id);
  const other = await add(buyer.id,250);
  await db.query("INSERT INTO ut_orders(order_id,state,job) VALUES ($1,'synced',$2)",
    [order,{number:'00УТ-019537',ref:randomUUID(),posted:true}]);
  await db.query(`INSERT INTO archive_orders(ref,num,ordered,posted,status,total,currency,phones,data)
    VALUES ($1,'УТ-112','2026-03-16 12:00',true,'Закрыт',150,'RUB',$2,$3)`,
    [randomUUID(),[buyer.phone],{lines:[{qty:1,name:'Корм'}]}]);

  async function login(phone) {
    const res = await fetch(base+'/login',{method:'POST',redirect:'manual',headers:{origin:base},
      body:new URLSearchParams({phone,password})});
    assert.equal(res.status,302);
    const cookie = res.headers.get('set-cookie').split(';')[0];
    return async (path,status=200) => {
      const page = await fetch(base+path,{redirect:'manual',headers:{cookie}});
      assert.equal(page.status,status,path);
      return (await page.text()).replaceAll('&amp;','&');
    };
  }
  const admin = await login(adminPhone);
  const profile = '/admin/breeders/contact/'+contact.id;
  const account = '/admin/users/'+guest.id;
  const query = '?view=all&subject=c'+contact.id;
  const history = '/admin/desk'+query;
  const detail = '/admin/desk/'+order+query;
  const ids = page => [...page.matchAll(/href="\/admin\/desk\/(\d+)\?/g)].map(m=>+m[1]);
  const text = page => page.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ');

  await t.test('Новый заказ менеджера виден без адресной книги, архив остаётся отдельно', async () => {
    const card = await admin(profile);
    assert.match(card,/УТ-112/);
    for (const page of [card,await admin(account)]) {
      assert.doesNotMatch(page,/Адреса доставки ·/);
      assert.match(page,/Заказы клиента/);
      assert.deepEqual(ids(page),[order]);
      assert.ok(page.includes('href="'+detail+'"'));
      assert.ok(page.includes('href="'+history+'"'));
      assert.ok(text(page).includes('№ '+order));
      assert.match(text(page),/1С № 00УТ-019537/);
      assert.match(text(page),/Новый/);
      assert.match(text(page),/14 402 ₽/);
    }
    const list = await admin(history);
    assert.deepEqual([...list.matchAll(/id="order-(\d+)"/g)].map(m=>+m[1]),[order]);
    assert.match(list,/УТ-112/);
    assert.match(await admin(detail),/00УТ-019537/);
  });

  await t.test('У зарегистрированного покупателя с тем же телефоном своя история', async () => {
    await db.query("UPDATE orders SET points_used=20, details=$1 WHERE id=$2",
      [{method:'courier',delivery_price:50.5},other]);
    const page = await admin('/admin/users/'+buyer.id);
    assert.deepEqual(ids(page),[other]);
    assert.match(text(page),/280,5 ₽/);
    assert.doesNotMatch(page,/00УТ-019537/);
    assert.ok(page.includes('href="/admin/desk?view=all&subject=u'+buyer.id+'"'));
  });

  await t.test('В карточке пять последних заказов, вся история доступна по ссылке', async () => {
    const newest = [];
    for (let i=0; i<5; i++) newest.unshift(await add(guest.id,300+i));
    assert.deepEqual(ids(await admin(profile)),newest);
    assert.ok((await admin(history)).includes('id="order-'+order+'"'));
  });

  await t.test('Административные ссылки закрыты для менеджера и покупателя', async () => {
    for (const u of [manager,buyer]) {
      const read = await login(u.phone);
      for (const path of [profile,account,history,detail]) await read(path,403);
    }
  });

  await t.test('В служебном контакте нет ссылок на недоступную историю', async () => {
    await db.query("UPDATE archive_contacts SET disposition='service' WHERE id=$1",[contact.id]);
    for (const path of [profile,account]) {
      const page=await admin(path);
      assert.equal(page.includes(history),false);
      assert.deepEqual(ids(page),[]);
    }
  });
});
