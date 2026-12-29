const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { readFileSync } = require('node:fs');
const { startLocal } = require('../scripts/local-test');

test('CAT-01 AC-49-02 · старая рекомендация предлагает видимые фасовки только своей семье', async t => {
  const {purchase}=require('./v2PurchaseFixture');
  const {one,browser}=await purchase(t);
  const owner=await browser('owner'),other=await browser('owner'),breeder=await browser('breeder');
  const add=async (sku,name,pack,active,price)=>{
    const {id}=await one(`INSERT INTO products(brand,name,sku,pack,price,variant_group,active)
      VALUES ('Лапа',$1,$2,$3,CASE WHEN $4 THEN 321.25 ELSE 793.26 END,47902,$4) RETURNING id`,name,sku,pack,active);
    if(price)await one('INSERT INTO iam_owner_prices(product_id,price) VALUES ($1,$2)',id,price);
    return id;
  };
  const pid=await add('REC-OLD','Прежняя позиция','12 кг',false,835.37);
  const extra=await add('REC-NEW','Знакомый корм','4 кг',true,400);
  await add('REC-HIDDEN','Скрытая позиция','3 кг',false,531.19);
  await add('REC-NOPRICE','Другой вес','7 кг',true,null);
  const {id:invite}=await one(`INSERT INTO iam_invitations(token_hash,breeder_id,species,product_id,accepted_at,accepted_by)
    VALUES ('recommend-old',$1,'cat',$2,now(),$3) RETURNING id`,breeder.uid,pid,owner.uid);
  await one('INSERT INTO iam_pets(owner_id,invitation_id,breeder_id) VALUES($1,$2,$3)',owner.uid,invite,breeder.uid);
  const link='/app/shop?recommended=';
  async function panel(user,id){
    const {html}=await user.visit(link+id);
    assert.doesNotMatch(html,/Прежняя позиция|Скрытая позиция|REC-OLD|REC-HIDDEN|835[,.]37|793[,.]26|531[,.]19/);
    return html.match(/<aside class="iam-recommend">([\s\S]*?)<\/aside>/)?.[1];
  }
  const options=await panel(owner,pid);
  assert.match(options,/Другие фасовки/);
  assert.match(options,new RegExp('href="/app/product/'+extra+'"'));
  assert.match(options,/4 кг/);
  assert.doesNotMatch(options,/7 кг|Рекомендация из приглашения/);
  const generic=await panel(other,2147483647);
  assert.match(generic,/href="\/help"/);
  assert.doesNotMatch(generic,/Другие фасовки|4 кг/);
  assert.equal(await panel(other,pid),generic);
  assert.equal(await panel(other,extra),generic);
  assert.equal(await panel(breeder,pid),undefined);
  await one('UPDATE iam_pets SET breeder_id=NULL WHERE invitation_id=$1',invite);
  assert.equal(await panel(owner,pid),generic);
  assert.equal((await one('SELECT product_id FROM iam_invitations WHERE id=$1',invite)).product_id,pid);
});

test('IAM-03 / IAM-06 · витрина и независимые корзины', async t => {
  let blocked = 0;
  const { base, db, password, close } = await startLocal({ iam: true, onBlocked() { blocked++; } });
  t.after(close);
  function session() {
    let cookie = '';
    return async (path, body) => {
      const res = await fetch(base + path, {
        method: body ? 'POST' : 'GET', redirect: 'manual',
        headers: { cookie, origin: base }, body: body && new URLSearchParams(body),
      });
      if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
      return { status: res.status, cache: res.headers.get('cache-control'), body: await res.text() };
    };
  }
  const one = async (sql, values) => (await db.query(sql, values)).rows[0];
  const { id } = await one(`INSERT INTO users(phone,name,password_hash,referral_code)
    VALUES ('+70000000011','Тест',$1,'demo-11') RETURNING id`, [await bcrypt.hash(password, 4)]);
  await db.query(`INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES
    ($1,'breeder','pending','application'), ($1,'owner','approved','application')`, [id]);
  await db.query("INSERT INTO iam_active(user_id,kind) VALUES ($1,'breeder')", [id]);
  await db.query("INSERT INTO points(user_id,amount,reason) VALUES ($1,6479,'order')", [id]);
  await db.query(`UPDATE products SET active=false`);
  const { id: pid } = await one(`INSERT INTO products(brand,name,sku,pack,price,stock,store_stock,description,features,variant_group)
    VALUES ('Лапа','Корм для кошек','XX99','2 кг',572.19,546819,'{"x":546819}',E'Корм для питомца\\nАкция 572,19 ₽\\nОстаток 546819\nОпт 572,19 RUB\nДоступно 546819 ед.',
    '[["Состав","Рис <тест>"],["Цена","секрет"],["Остаток","546819"]]',999) RETURNING id`);
  const { id: extra } = await one(`INSERT INTO products(brand,name,sku,pack,price,variant_group)
    VALUES ('Лапа','Корм для кошек','XX97','5 кг',911.07,999) RETURNING id`);
  await db.query('INSERT INTO iam_owner_prices(product_id,price) VALUES ($1,874.33)', [pid]);
  const get = session();
  const login = await get('/login', { phone: '70000000011', password });
  assert.equal(login.status, 302);
  const product = '/app/product/' + pid;
  const cart = '/app/cart', shop = '/app/shop';
  const statusOf = async visit => JSON.parse((await visit(shop+'/status')).body);
  const post = { context:(await statusOf(get)).context, product_id: pid, qty: 2, kind: 'breeder', revision: 1, epoch: 1 };
  const forbidden = /₽|572[,.]19|874[,.]33|546819|секрет|скидк|[0-9]\s*балл|pmin|pmax|cheap|expensive|"price"|data-price/i;

  await t.test('IAM-06 AC-05-01 AC-33-01 · заявка, прямые ссылки, поиск, фасовки и корзина без цен', async () => {
    for (const path of [shop, product, shop + '/suggest?q=XX99', cart]) {
      assert.notEqual((await session()(path)).status, 200);
    }
    assert.equal((await get(cart, post)).status, 303);
    for (const path of [shop, shop + '?part=1', shop + '?q=XX99&sort=expensive&pmin=900', product,
      shop + '/suggest?q=XX99', cart]) {
      const r = await get(path);
      assert.equal(r.status, 200, path);
      assert.match(r.cache, /no-store/);
      assert.doesNotMatch(r.body.replaceAll(post.context, ''), forbidden, path);
      assert.match(r.body, /Корм для кошек/, path);
    }
    assert.doesNotMatch((await get(product)).body, /Корм для питомца|Доступно|Опт/);
    assert.match((await get(product)).body, new RegExp('name="context" value="' + post.context + '"'));
    assert.match((await get(shop)).body, new RegExp('data-context="' + post.context + '"'));
    assert.equal((await get(cart, { ...post, context: '' })).status, 409);
    assert.match((await get(product)).body, /Рис &lt;тест&gt;/);
    assert.match((await get(product)).body, /5 кг/);
    for (const query of ['pmax=1','pmin=1000','q=XX99','pet=cat','pack=2+кг']) {
      assert.equal(JSON.parse((await get(shop + '/count?' + query)).body).n, 1);
    }
    assert.equal(JSON.parse((await get(shop + '/count?pet=dog')).body).n, 0);
    assert.equal((await get('/app/checkout')).status, 403);
    assert.equal((await get('/app/order', post)).status, 403);
    assert.equal((await get(cart, { ...post, kind: 'owner' })).status, 403);
    assert.equal((await get(cart, { ...post, qty: '3.5' })).status, 422);
  });

  await t.test('IAM-03 AC-43-05 CART-05 AC-06-04 · две семьи с одной ролью не видят корзины друг друга', async () => {
    const other = session();
    const { id: uid } = await one(`INSERT INTO users(phone,name,password_hash,referral_code)
      VALUES ('+70000000012','Тест 2',$1,'demo-12') RETURNING id`, [await bcrypt.hash(password, 4)]);
    await db.query("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES ($1,'breeder','clarify','application')", [uid]);
    await db.query("INSERT INTO iam_active(user_id,kind) VALUES ($1,'breeder')", [uid]);
    await other('/login', { phone: '70000000012', password });
    assert.doesNotMatch((await other(cart)).body, /Корм для кошек/);
    assert.equal((await other(cart, post)).status,409);
    const context=(await statusOf(other)).context;
    assert.ok(context && context!==post.context);
    assert.equal((await other(cart, { ...post, context, user_id: id, qty: 7 })).status, 303);
    assert.equal((await one('SELECT qty FROM iam_cart_items WHERE user_id=$1', [uid])).qty, 7);
    assert.equal((await one('SELECT qty FROM iam_cart_items WHERE user_id=$1', [id])).qty, 2);
    assert.doesNotMatch((await other(cart)).body, forbidden);
    assert.equal((await other('/app/checkout')).status, 403);
    await db.query('BEGIN');
    try{
      await require('../src/services/v2/msg').processQueue(db);
      assert.equal((await one("SELECT count(*)::int n FROM msg_outbox WHERE channel='sms' AND user_id IN ($1,$2)",[uid,id])).n,0);
    } finally {await db.query('ROLLBACK');}
  });

  await t.test('IAM-06 AC-05-05 AC-02-07 · смена допуска, сохранение фасовки и количества', async () => {
    assert.match((await get(shop)).body, /iamShop.js/);
    await db.query(`UPDATE iam_memberships SET status='approved',revision=2 WHERE user_id=$1 AND kind='breeder'`, [id]);
    const status = JSON.parse((await get(shop + '/status')).body);
    assert.equal(status.status, 'approved');
    assert.equal(status.revision, 2);
    assert.equal((await get(cart, post)).status, 409);
    const list = await get(shop + '?q=XX99&pet=cat');
    assert.match(list.body, /Проверить корзину/);
    assert.match(list.body, /572,19 ₽/);
    assert.match(list.body, /6\s479/);
    assert.doesNotMatch(list.body, /874,33|546819/);
    assert.equal(JSON.parse((await get(shop + '/count?pmin=1000')).body).n, 0);
    const summary = await get('/app/checkout');
    assert.equal(summary.status, 200);
    assert.match(summary.body, /1\s144,38 ₽/);
    assert.match(summary.body, /Для питомника/);
    assert.doesNotMatch(summary.body, /action="\/app\/order"/);
    assert.equal((await get('/app/order', post)).status, 403);
  });

  await t.test('IAM-03 IAM-06 AC-43-05 · устаревшая вкладка, чужая цена, баллы и две корзины', async () => {
    const previous = { ...post, revision: 2 };
    await db.query("UPDATE iam_active SET kind='owner',epoch=2 WHERE user_id=$1", [id]);
    const owner = { ...post, kind: 'owner', epoch: 2, qty: 1 };
    assert.equal((await get(cart, previous)).status, 403);
    assert.doesNotMatch((await get(cart)).body, /Корм для кошек/);
    const link = shop + '?recommended=' + pid;
    assert.doesNotMatch((await get(link)).body, /Рекомендация из приглашения/);
    const {id: breeder} = await one("SELECT id FROM users WHERE referral_code='demo-12'");
    await db.query("UPDATE iam_memberships SET status='approved' WHERE user_id=$1", [breeder]);
    const {id: invite} = await one(`INSERT INTO iam_invitations
      (token_hash,breeder_id,species,product_id,accepted_at,accepted_by)
      VALUES ('example',$1,'cat',$2,now(),$3) RETURNING id`, [breeder,pid,id]);
    assert.doesNotMatch((await get(link)).body, /Рекомендация из приглашения/);
    await db.query('INSERT INTO iam_pets(owner_id,invitation_id,breeder_id) VALUES($1,$2,$3)', [id,invite,breeder]);
    // CAT-02 keeps the cheapest available pack first unless an actual invitation selects another.
    await db.query("INSERT INTO iam_owner_prices(product_id,price) VALUES ($1,832.01)",[extra]);
    await db.query("UPDATE products SET sort=-1 WHERE id=$1", [extra]);
    assert.match((await get(shop)).body, new RegExp('class="iam-tiles"><article class="iam-tile" id="item-' + extra + '"'));
    const recommended = await get(link);
    assert.match(recommended.body, new RegExp('class="iam-tiles"><article class="iam-tile" id="item-' + pid + '"'));
    assert.match((await get(link + '&pack=5+кг')).body, new RegExp('class="iam-tiles"><article class="iam-tile" id="item-' + extra + '"'));
    await db.query("UPDATE iam_pets SET breeder_id=NULL WHERE invitation_id=$1", [invite]);
    assert.doesNotMatch((await get(link)).body, /Рекомендация из приглашения/);
    assert.match(recommended.body, /Рекомендация/);
    await db.query("DELETE FROM iam_owner_prices WHERE product_id=$1",[extra]);
    await db.query('UPDATE products SET sort=0 WHERE id=$1', [extra]);
    for (const path of [shop, product, shop + '/suggest?q=XX99']) {
      const r = await get(path);
      assert.match(r.body, /874[,.]33/);
      assert.doesNotMatch(r.body.replaceAll(post.context, ""), /572[,.]19|911[,.]07|6\s?479|546819/);
    }
    assert.match((await get('/app/product/' + extra)).body, /Уточнить цену/);
    assert.equal((await get(cart, { ...owner, product_id: extra })).status, 422);
    const adds = await Promise.all([get(cart, owner), get(cart, owner)]);
    assert.deepEqual(adds.map(r => r.status), [303,303]);
    assert.match((await get(cart)).body, /1\s748,66 ₽/);
    assert.equal((await get(cart + '/select', { ...owner, on: 0 })).status, 303);
    assert.doesNotMatch((await get('/app/checkout')).body, /1\s748,66 ₽|Корм для кошек/);
    assert.equal((await get(cart, { ...owner, set: 1, qty: 0 })).status, 303);
    await db.query("UPDATE iam_active SET kind='breeder',epoch=3 WHERE user_id=$1", [id]);
    assert.equal((await get(cart, previous)).status, 409);
    assert.match((await get(cart)).body, /1\s144,38 ₽/);
    assert.equal((await one('SELECT count(*)::int n FROM orders')).n, 0);
  });

  await t.test('IAM-06 AC-02-08 · отзыв допуска закрывает прямые ссылки и старые формы', async () => {
    await db.query("UPDATE iam_memberships SET status='denied',revision=3 WHERE user_id=$1 AND kind='breeder'", [id]);
    for (const path of [shop, product, shop + '/suggest?q=XX99', cart, '/app/checkout']) {
      const r = await get(path);
      assert.notEqual(r.status, 200);
      assert.doesNotMatch(r.body, /₽|546819/);
    }
    assert.equal((await get(cart, { ...post, revision: 2, epoch: 3 })).status, 403);
    assert.equal((await one("SELECT qty FROM iam_cart_items WHERE user_id=$1 AND kind='breeder'", [id])).qty, 2);
  });

  await t.test('IAM-03 AC-43-05 · старую корзину переносят только один раз', async () => {
    const ddl = readFileSync(require.resolve('../src/db/v2-shop.sql'), 'utf8');
    await db.query('INSERT INTO cart_items(user_id,product_id,qty) VALUES ($1,$2,5)', [id, extra]);
    await db.query(ddl);
    const before = await one('SELECT kind,qty FROM iam_cart_items WHERE user_id=$1 AND product_id=$2', [id, extra]);
    assert.deepEqual(before, { kind: 'breeder', qty: 5 });
    await db.query('DELETE FROM iam_cart_items WHERE user_id=$1 AND product_id=$2', [id, extra]);
    await db.query(ddl);
    assert.equal(await one('SELECT qty FROM iam_cart_items WHERE user_id=$1 AND product_id=$2', [id, extra]), undefined);
  });
  assert.equal(blocked, 0);
});
