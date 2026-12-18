const test = require('node:test');
const assert = require('node:assert/strict');
const { startLocal } = require('../scripts/local-test');
const { filterProducts, parseFilters, groupVariants } = require('../src/catalog');

test('Подсчёт без боковой панели сохраняет выборку, ранги и порядок фасовок', () => {
  const list = Array.from({length: 90}, (_,i) => ({
    id:i+1, brand:i%3 ? 'Кот' : 'Марка', name:'Сухой корм для собак', pack:i%2 ? '3 кг' : '1 кг',
    variant_group:Math.floor(i/2)+1, in_stock:i%3!==0, price:100+i, sold:i%7,
  }));
  for (const q of [{},{wmin:2000},{brand:'Марка',wmax:1000},{q:'корм',sort:'cheap'},
    {pmin:120,pmax:175,category:'dry'}, {pet:'cat'}, {sort:'name'}]) {
    const f = parseFilters(q);
    const full = filterProducts(list,f);
    const quick = filterProducts(list,f,{withFacets:false});
    assert.deepEqual(groupVariants(quick.list,list),groupVariants(full.list,list));
    assert.deepEqual(quick.facets,{});
    assert.ok(full.facets.brand.size);
  }
});

test('Сжатие каталога, персональные корзины и совместимость открытых вкладок', async t => {
  const { base, db, password, close } = await startLocal();
  t.after(close);
  const {rows:[{id}]} = await db.query('SELECT id FROM products ORDER BY id LIMIT 1');
  await db.query(`UPDATE products SET variant_group=$1, sort=-100, in_stock=true, price=350,
    image='img.jpg', images='["one.jpg","two.jpg"]', pack='1 кг'
    WHERE id IN (SELECT id FROM products ORDER BY id LIMIT 2)`,[id]);
  const root = '/app/shop';
  const client = () => {
    let cookie = '';
    return async (url, data, encoding='gzip') => {
      const r = await fetch(base+url,{method:data?'POST':'GET',redirect:'manual',
        headers:{cookie,'accept-encoding':encoding},body:data && new URLSearchParams(data)});
      if (r.headers.has('set-cookie')) cookie=r.headers.get('set-cookie').split(';')[0];
      return { status:r.status, headers:r.headers, text:await r.text() };
    };
  };
  const buyer=client(), other=client();
  assert.equal((await buyer(root)).status,302);
  for (const [i,request] of [buyer,other].entries()) {
    const result = await request('/register',{phone:'7000000000'+(i+1),name:'Тест',password,consent:'1'});
    assert.equal(result.headers.get('location'),'/app');
    // Как в браузере, сначала показываем одноразовое приветствие в кабинете.
    assert.equal((await request('/app')).status,200);
  }
  const first = await buyer(root);
  assert.equal(first.status,200);
  assert.equal(first.headers.get('content-encoding'),'gzip');
  assert.match(first.headers.get('vary'),/Accept-Encoding/i);
  assert.match(first.headers.get('cache-control'),/no-store/);
  const identity=await buyer(root,null,'identity');
  assert.equal(identity.headers.get('content-encoding'),null);
  assert.equal(identity.text,first.text);
  assert.match(first.text,/<template class="pack-photos"><\/template>/);
  const old = JSON.parse((await buyer(root+'?part=1')).text);
  const next = JSON.parse((await buyer(root+'?part=1&gallery=2')).text);
  assert.doesNotMatch(old.html,/<template class="pack-photos"><\/template>/);
  assert.match(next.html,/<template class="pack-photos"><\/template>/);
  assert.equal(old.url,next.url);
  await buyer('/app/cart',{product_id:id,qty:7});
  const qty=/<div class="stepper">[^]*?<span>7<\/span>/;
  assert.match((await buyer(root)).text,qty);
  assert.doesNotMatch((await other(root)).text,/class="stepper"/);
  assert.match(JSON.parse((await buyer(root+'?part=1&gallery=2')).text).html,qty);
  assert.doesNotMatch(JSON.parse((await other(root+'?part=1&gallery=2')).text).html,/class="stepper"/);
  assert.equal((await buyer('/app/cart')).headers.get('content-encoding'),null);
  await db.query("UPDATE products SET price=987.65,description='Полное описание товара' WHERE id=$1",[id]);
  const detail = await buyer('/app/product/'+id);
  assert.match(detail.text,/987,65 ₽/);
  assert.match(detail.text,/Полное описание товара/);
});
