'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { startLocal } = require('../scripts/local-test');
const { val } = require('./v2PurchaseFixture');
const { rub } = require('../src/html');

test('Витрина V2 · карточки, фотографии, роли и добавление в корзину', async t => {
  const { base, db, close, password } = await startLocal({
    iam:true, onBlocked() { assert.fail('Витрина должна работать без внешних запросов'); },
  });
  t.after(close);
  const one = async (sql,...args) => (await db.query(sql,args)).rows[0];
  const hash = await bcrypt.hash(password,4);
  const shop = '/app/shop', cart = '/app/cart';
  const sample = require('../data/test-catalog.json').find(p => p.images.length >= 2);
  const [cover, zoom] = [0,1].map(i => shop+'/media/'+sample.sku+'-'+i+'.jpg');
  await one('UPDATE products SET active=false');
  async function pack(sku, size, breeder, owner, active=true) {
    const images = [sample.images[0], sample.images[1], sample.images[1], 'https://unlisted.example.org/image.jpg'];
    const {id} = await one(`INSERT INTO products (brand,name,sku,pack,category,price,variant_group,image,images,active)
      VALUES ('Клуб','Сухой корм для собак',$1,$2,'dry',$3,8107,$4,$5,$6) RETURNING id`,
      sku,size,breeder,sample.image,JSON.stringify(images),active);
    await one('INSERT INTO iam_owner_prices(product_id,price) VALUES ($1,$2)',id,owner);
    return id;
  }
  const small = await pack('VIEW-S','2 кг',467.51,783.29);
  const large = await pack('VIEW-L','5 кг',932.17,995.43);
  const inactive = await pack('VIEW-OFF','8 кг',942.91,958.39,false);
  const product = '/app/product/'+large;
  const tile = id => shop+'?variant='+id+'&tile='+id;
  let serial = 0;
  async function login(kind,status='approved') {
    const phone = '+7900003090'+(++serial);
    const {id} = await one(`INSERT INTO users(phone,name,city,password_hash,referral_code)
      VALUES ($1,'Покупатель','Москва',$2,$3) RETURNING id`, phone,hash,'store-test-'+serial);
    await one('INSERT INTO verified_phones(uid,phone,main) VALUES ($1,$2,true)',id,phone);
    await one("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES($1,$2,$3,'application')",id,kind,status);
    await one('INSERT INTO iam_active(user_id,kind) VALUES($1,$2)',id,kind);
    const auth = await fetch(base+'/login', {method:'POST', redirect:'manual',
      headers:{origin:base}, body:new URLSearchParams({phone,password})});
    assert.equal(auth.status,302);
    const cookie = auth.headers.get('set-cookie').split(';')[0];
    await auth.text();
    // iamShop.js submits browser form values and requests a JSON response.
    return async (path,fields,expected=200) => {
      const r = await fetch(base+path,{redirect:'manual',headers:{cookie,origin:base,
        ...(fields && {Accept:'application/json'})},...(fields && {method:'POST',body:new URLSearchParams(fields)})});
      assert.equal(r.status,expected,path);
      return r;
    };
  }

  await t.test('Фото и карточки закрыты до входа, разрешены участнику и не кэшируются',async()=>{
    for (const path of [shop,product,tile(large),cover,zoom]) {
      const r = await fetch(base+path,{redirect:'manual'});
      assert.equal(r.status,302,path);
      assert.ok(['/','/login'].includes(r.headers.get('location')),path);
      await r.text();
    }
    const get = await login('owner','pending');
    for (const path of [cover,zoom]) {
      const r = await get(path);
      assert.match(r.headers.get('cache-control'),/no-store/);
      assert.equal(r.headers.get('content-type'),'image/jpeg');
      assert.equal(r.headers.get('x-content-type-options'),'nosniff');
      const bytes = Buffer.from(await r.arrayBuffer());
      assert.equal(bytes.subarray(0,3).toString('hex'),'ffd8ff');
    }
    await (await get(shop+'/media/999999999-0.jpg',null,404)).text();
    const card = await (await get(tile(large))).json();
    assert.equal(card.status,'pending');
    const page = await (await get(product)).text();
    for (const html of [page,card.html]) {
      assert.ok(html.includes(cover) && html.includes(zoom));
      assert.doesNotMatch(html,/₽|932[,.]17|995[,.]43|783[,.]29|467[,.]51|class="tile-cost"/);
    }
  });

  for (const [kind,price,other] of [['breeder',932.17,995.43],['owner',995.43,932.17]]) {
    await t.test(kind+' · выбор фасовки, галерея, цена и корзина по JSON',async()=>{
      const get = await login(kind);
      const catalogue = await (await get(shop)).text();
      assert.equal(catalogue.match(/<article class="iam-tile"/g)?.length,1);
      for (const id of [small,large]) assert.ok(catalogue.includes('data-variant="'+id+'"'));
      assert.ok(!catalogue.includes('data-variant="'+inactive+'"'));
      await (await get(tile(inactive),null,409)).text();
      const selected = await (await get(tile(large))).json();
      assert.equal(selected.kind,kind);
      assert.equal(selected.status,'approved');
      assert.ok(selected.html.includes('id="item-'+large+'"'));
      assert.ok(selected.html.includes('href="'+product+'"'));
      assert.ok(selected.html.includes('src="'+cover+'"'));
      assert.ok(selected.html.includes('data-photo-src="'+zoom+'"'));
      assert.ok(selected.html.includes('class="tile-dots"'));
      const page = await (await get(product)).text();
      assert.equal(page.match(/aria-label="Фото \d+"/g)?.length,2);
      assert.ok(page.includes('class="g-big" src="'+cover+'"'));
      assert.ok(page.includes('data-src="'+zoom+'"'));
      for (const html of [selected.html,page]) {
        assert.ok(html.includes(rub(price)));
        assert.ok(!html.includes(rub(other)));
        assert.doesNotMatch(html,/unlisted\.example\.org|cdn\.kotmatros\.ru|VIEW-OFF/);
      }
      const form = selected.html.match(/<form class="iam-add"[^>]*>[\s\S]*?<\/form>/)[0];
      const fields = val(form);
      assert.equal(fields.product_id,String(large));
      assert.equal(fields.qty,'1');
      for (const key of ['context','kind','epoch','revision']) assert.equal(fields[key],String(selected[key]));
      assert.equal(fields.version,selected.cartVersion);
      const added = await get(cart,fields);
      assert.match(added.headers.get('content-type'),/^application\/json/);
      const result = await added.json();
      assert.equal(result.qty,1);
      assert.equal(result.count,1);
      assert.equal(Number(result.version),Number(fields.version)+1);
      // Repeating a request from a stale card must not add the item twice.
      await (await get(cart,fields,409)).text();
      const refreshed = await (await get(product)).text();
      const current = val(refreshed.match(/<form class="iam-add"[^>]*>[\s\S]*?<\/form>/)[0]);
      assert.equal(current.set,'1');
      assert.equal(current.version,String(result.version));
      const inc = await (await get(cart,{...current,qty:1,step:'inc'})).json();
      assert.equal(inc.qty,2);
      assert.equal(inc.count,2);
      const basket = await (await get(cart)).text();
      assert.ok(basket.includes('id="pay">'+rub(2*price)+'</b>'));
    });
  }
});
