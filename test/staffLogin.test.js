const test = require('node:test');
const assert = require('node:assert/strict');
const { startLocal } = require('../scripts/local-test');

test('Рабочий логин без номера телефона', async t => {
  const { db, base, password, close, adminPhone } = await startLocal();
  t.after(close);
  const session = () => {
    let cookie = '';
    return async (url, data) => {
      const response = await fetch(base + url, {
        method: data ? 'POST' : 'GET', redirect: 'manual',
        headers: { cookie, origin: base }, body: data && new URLSearchParams(data),
      });
      if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
      return { status: response.status, to: response.headers.get('location'), text: await response.text() };
    };
  };
  const create = (login, role, pending = false) => db.query(
    `INSERT INTO users (name,staff_login,role,password_hash,referral_code)
      SELECT 'Сотрудник',$1,$2,CASE WHEN $3 THEN '!' ELSE password_hash END,$1
      FROM users WHERE is_admin LIMIT 1`, [login, role, pending]);
  const login = async (client, phone, pass = password) => (await client('/login', { phone, password: pass })).to;
  await create('shift.one','manager');
  await create('team.lead','lead_manager');
  await create('shift.two','manager',true);
  await create('shift.old','staff_disabled');

  await t.test('Телефон, рабочий логин и незавершённое назначение разделены', async () => {
    const form = (await session()('/login')).text;
    assert.match(form,/Телефон или логин/);
    assert.match(form,/autocomplete="username"/);
    assert.equal(await login(session(), adminPhone), '/admin');
    for (const id of ['shift.two','shift.old','shift.unknown','user'+adminPhone]) {
      assert.equal(await login(session(), id), '/login');
    }
    assert.equal(await login(session(),'shift.two','!'), '/login');
    assert.equal((await db.query('SELECT FROM verified_phones')).rowCount,0);
    assert.equal((await db.query('SELECT FROM phone_challenges')).rowCount,0);
  });

  await t.test('У сотрудника есть рабочий профиль, нет кабинета покупателя и прав администратора', async () => {
    for (const id of ['shift.one','team.lead']) {
      const c = session();
      assert.equal(await login(c,'  '+id.toUpperCase()+'  '), '/manager/orders');
      assert.equal((await c('/app')).to, '/manager/orders');
      const queue = await c('/manager/orders'), profile = await c('/app/profile');
      assert.equal(queue.status,200);
      assert.equal(profile.status,200);
      for (const html of [queue.text,profile.text]) {
        assert.ok(html.includes(id));
        assert.match(html,/href="\/app\/shop"[^>]*>Каталог/);
        assert.doesNotMatch(html,/href="\/app\/(site|phones|cart|orders|invite|telegram)/);
      }
      assert.match(profile.text,/Смена пароля/);
      for (const path of ['/app/shop/admin','/app/product/1/edit','/app/cart','/app/checkout','/APP/ORDERS','/app/phones','/app/telegram/link','/admin/users']) {
        assert.equal((await c(path)).status,403,path);
      }
      assert.equal((await c('/app/profile',{name:'Другое имя'})).status,403);
      assert.equal((await c('/app/cart',{product_id:1,qty:1})).status,403);
      assert.equal((await c('/app/shop',{q:'запись'})).status,403);
      for (const path of ['/app/delivery/suggest','/app/delivery/quote']) {
        assert.equal((await c(path,{})).status,415); // Дошли до проверки формата JSON без запроса к геосервису.
      }
    }
  });

  await t.test('Обе рабочие роли видят каталог, фасовки, подсказки и остатки без корзины и личных баллов',async()=>{
    const {rows:[p,variant]}=await db.query(`INSERT INTO products(brand,name,pack,sku,price,variant_group,store_stock,description)
      VALUES ('Проверка','Сухой корм','1 кг','9901001',500,905,'{"Варшавка":8}','Описание товара'),
        ('Проверка','Сухой корм','2 кг','9901002',800,905,'{"СПБ":4}','Большая упаковка') RETURNING id`);
    const c=session();
    assert.equal((await c('/app/shop')).to,'/login');
    for (const loginId of ['shift.one','team.lead']) {
      await login(c,loginId);
      const shop=await c('/app/shop?q=9901001&qs=9901001');
      const part=await c('/app/shop?part=1&gallery=3&q=9901001');
      const detail=await c('/app/product/'+p.id);
      for (const res of [shop,part,detail]) assert.equal(res.status,200);
      for (const html of [shop.text,JSON.parse(part.text).html,detail.text]) {
        assert.match(html,/9901001/);
        assert.match(html,/Доступно по складам/);
        assert.match(html,/Москва.*8 шт\./s);
        assert.doesNotMatch(html,/\/app\/(cart|points|checkout)|В корзину|Добавить в корзину/);
      }
      for (const html of [shop.text,JSON.parse(part.text).html]) {
        const panes=html.split('class="var-pane"').slice(1);
        assert.equal(panes.length,2);
        assert.match(panes[0],/9901001.*Москва.*8 шт\..*Краснодар.*Нет.*Санкт-Петербург.*Нет/s);
        assert.match(panes[1],/9901002.*Москва.*Нет.*Краснодар.*Нет.*Санкт-Петербург.*4 шт\./s);
      }
      assert.ok(detail.text.includes('/app/product/'+variant.id));
      assert.match(detail.text,/Описание товара/);
      assert.equal(JSON.parse((await c('/app/shop/count?q=9901001')).text).n,1);
      assert.equal(JSON.parse((await c('/app/shop/suggest?q=9901001')).text).products[0].href,'/app/product/'+p.id);
      assert.equal((await c('/app/product/'+p.id,{qty:1})).status,403);
    }
    assert.equal((await db.query('SELECT FROM cart_items')).rowCount,0);
  });

  await t.test('Смена пароля сохраняет работу, снятие роли закрывает старый и новый вход', async () => {
    const c = session(), other = session();
    assert.equal(await login(c,'shift.one'),'/manager/orders');
    assert.equal(await login(other,'shift.one'),'/manager/orders');
    const next = password+'2';
    const changed = await c('/app/password',{current:password,password:next,password2:next});
    assert.equal(changed.to,'/app/profile');
    assert.equal((await c('/manager/orders')).status,200);
    assert.equal((await other('/app/profile')).to,'/login');
    assert.equal(await login(session(),'shift.one'),'/login');
    assert.equal(await login(session(),'shift.one',next),'/manager/orders');
    await db.query("UPDATE users SET role='staff_disabled' WHERE staff_login='shift.one'");
    assert.equal((await c('/manager/orders')).status,403);
    assert.equal(await login(session(),'shift.one',next),'/login');
  });

  await t.test('Регистр логина не сбрасывает лимит попыток', async () => {
    const c = session();
    for (let i=0;i<10;i++) await login(c, i%2 ? ' Team.Lead ' : 'team.lead', 'ошибка');
    assert.equal(await login(c,'TEAM.LEAD'),'/login');
    assert.match((await c('/login')).text,/Слишком много попыток/);
  });
});

test('1С · привязки сотрудников, неоднозначность и снятие связи администратором',async t=>{
 const {db,base,password,adminPhone,close}=await startLocal();
 t.after(close);
 const links=require('../src/onec/managerLinks');
 const {randomUUID}=require('node:crypto');
 const make=async (name,login)=>(await db.query(`INSERT INTO users(name,staff_login,role,password_hash,referral_code)
   SELECT $1,$2,'manager',password_hash,$2 FROM users WHERE is_admin RETURNING id`,[name,login])).rows[0].id;
 const uid=await make('Первая Мария Петровна','vera.m');
 const second=await make('Иван Второй','roman.m');
 const unknown=await make('Иван Третий','other.m');
 const person=Description=>({Description,Ref_Key:randomUUID(),Недействителен:false,DeletionMark:false});
 const a=person('Мария Первая'),b=person('Иван Второй');
 const read=async(k,f,where,top,order,skip)=>skip?[]:[a,b,person('Второй Иван'),person('Иван Третий'),{...person(a.Description),Недействителен:true}];
 assert.equal((await links.setup(db,read)).linked,1);
 assert.equal((await links.setup(db,read)).linked,1);
 const get=async id=>(await db.query('SELECT * FROM ut_managers WHERE uid=$1',[id])).rows[0];
 assert.equal((await get(uid)).manager_ref,a.Ref_Key);
 assert.equal(await get(second),undefined);
 assert.equal(await get(unknown),undefined);
 assert.deepEqual(await links.resolve(db,{created_by:uid,manager:second},async()=>[a]),{Менеджер_Key:a.Ref_Key});
 assert.deepEqual(await links.resolve(db,{manager:uid},async()=>[a]),{Менеджер_Key:a.Ref_Key});
 assert.deepEqual(await links.resolve(db,{}),{});
 assert.equal(await links.resolve(db,{created_by:second,manager:uid},async()=>[a]),null);
 assert.equal(await links.resolve(db,{created_by:uid},async()=>[b]),null);
 const path='/admin/users/'+uid;
 const session=async phone=>{
  const login=await fetch(base+'/login',{method:'POST',redirect:'manual',headers:{origin:base},body:new URLSearchParams({phone,password})});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  return data=>fetch(base+path+(data?'/onec-manager':''),{headers:{cookie,origin:base},redirect:'manual',
   method:data?'POST':'GET',body:data&&new URLSearchParams(data)});
 };
 const admin=await session(adminPhone);
 const content=await (await admin()).text();
 assert.match(content,/Менеджер в 1С/);
 assert.ok(content.includes(a.Ref_Key));
 const token=content.match(/name="token" value="([^"]+)"/)[1];
 const change={token,epoch:'0',revision:'1',ref:''};
 assert.equal((await (await session('vera.m'))(change)).status,403);
 assert.equal((await admin({...change,token:''})).status,403);
 assert.equal((await admin({...change,ref:'wrong'})).status,400);
 assert.equal((await admin(change)).status,303);
 assert.equal((await admin(change)).status,409);
 assert.equal((await links.setup(db,read)).linked,0);
 assert.equal((await get(uid)).manager_ref,null);
 // У автора есть действующая привязка. Она не должна подменять явный выбор при проблемах с коллегой.
 await db.query("UPDATE users SET role='lead_manager' WHERE id=$1",[second]);
 await db.query('INSERT INTO ut_managers(uid,manager_ref,label) VALUES ($1,$2,$3)',[second,b.Ref_Key,b.Description]);
 const delegated={created_by:second,manager:second,onec_manager_id:uid,onec_manager_ref:a.Ref_Key};
 const replacement=person('Мария Другая');
 const directory=async(k,f,where)=>[a,b,replacement].filter(p=>where.includes(p.Ref_Key));
 assert.deepEqual(await links.resolve(db,{...delegated,onec_manager_id:second,onec_manager_ref:b.Ref_Key},directory),
  {Менеджер_Key:b.Ref_Key});
 assert.equal(await links.resolve(db,delegated,directory),null);
 const rebind=p=>db.query('UPDATE ut_managers SET manager_ref=$2,label=$3,revision=revision+1 WHERE uid=$1',
  [uid,p.Ref_Key,p.Description]);
 await rebind(replacement);
 assert.equal(await links.resolve(db,delegated,directory),null);
 await rebind(a);
 assert.deepEqual(await links.resolve(db,delegated,directory),{Менеджер_Key:a.Ref_Key});
 assert.equal(await links.resolve(db,delegated,async()=>[{...a,Недействителен:true}]),null);
 await db.query("UPDATE users SET role='staff_disabled' WHERE id=$1",[uid]);
 assert.equal(await links.resolve(db,delegated,directory),null);
});
