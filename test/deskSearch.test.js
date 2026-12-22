const test = require('node:test');
const assert = require('node:assert/strict');
const { startLocal } = require('../scripts/local-test');
const { pool } = require('../src/db');
const { reindex } = require('../src/search');

test('Подбор товара в заказе и поиск покупателя', async t => {
  const { base, db, adminPhone, password, close } = await startLocal();
  t.after(close);
  const desk = '/manager/orders/products', adminDesk = '/admin/desk/products';
  const suggest = '/app/shop/suggest';
  await db.query(`INSERT INTO users (phone, name, role, password_hash, referral_code)
    SELECT x.phone, x.role, x.role, u.password_hash, x.role
    FROM users u CROSS JOIN (VALUES ('+79000000011','manager'), ('+79000000012','breeder')) AS x(phone,role)
    WHERE u.is_admin`);
  // В изолированной базе есть демокаталог. Оставляем в выдаче только проверяемые позиции.
  await db.query('UPDATE products SET active=false');
  const { rows } = await db.query(`INSERT INTO products
    (brand,name,sku,barcode,pack,price,variant_group,active,in_stock,stock,store_stock,pet,category,features)
    SELECT 'KLATZ!', name, sku, '4600000'||sku, pack, price, grp, active, n>0, n,
      jsonb_build_object('СПБ',n), 'cat', 'dry', jsonb_build_array(jsonb_build_array('Возраст',age))
    FROM (VALUES
      ('Рацион','970001','1,5 кг',512.29,1,true,3,'Для котят'),
      ('Рацион','970002','10 кг',2350,1,true,0,'Для котят'),
      ('Баланс','970003','1,5 кг',900,NULL,true,2,'Для взрослых'),
      ('Скрытый','970004','1,5 кг',500,NULL,false,1,'Для котят'),
      ('Без цены','970005','1,5 кг',0,NULL,true,1,'Для котят')
    ) AS p(name,sku,pack,price,grp,active,n,age)
    RETURNING id,sku`);
  const byId = new Map(rows.map(p => [p.id, p.sku]));
  const many = await db.query(`INSERT INTO products(brand,name,sku,pack,price,features)
    SELECT 'Forest', 'Паштет '||i, 'AB-'||i||'-456','85 г',100,
      '[["Вкус","Индейкой"]]'::jsonb FROM generate_series(1,28) i RETURNING id,sku`);
  for (const p of many.rows) byId.set(p.id,p.sku);
  await db.query("INSERT INTO settings(key,value) VALUES ('search_synonyms','ореол, баланс')");
  // Наполняем индекс тем же способом, что и при загрузке каталога.
  t.mock.method(pool, 'query', (...args) => db.query(...args));
  await reindex([...byId.keys()]);

  async function login(phone) {
    const res = await fetch(base + '/login', {
      method:'POST', redirect:'manual', body:new URLSearchParams({ phone, password }),
    });
    const cookie = res.headers.get('set-cookie').split(';')[0];
    return (path, q) => fetch(base + path + (q == null ? '' : '?' + new URLSearchParams(typeof q === 'string' ? { q } : q)), {
      redirect:'manual', headers:{ cookie },
    });
  }
  const manager = await login('+79000000011'), buyer = await login('+79000000012'), admin = await login(adminPhone);
  async function get(request,path,q) {
    const res = await request(path,q);
    assert.equal(res.status,200,path + ' ' + q);
    return res.json();
  }
  const items = async q => (await get(manager,desk,q)).items;
  const skus = list => list.map(p => p.sku);
  async function shop(q) {
    const { products } = await get(buyer,suggest,q);
    return products.map(p => byId.get(Number(p.href.split('/').pop())));
  }

  await t.test('В заказе менеджера и администратора подбор открывается поверх формы и не отправляет её', async () => {
    for (const [request,path] of [[manager,'/manager/orders/new'],[admin,'/admin/desk/new']]) {
      const page = await request(path);
      assert.equal(page.status, 200);
      const markup = await page.text();
      assert.match(markup, /<button type="button"[^>]*aria-controls="df-picker"[^>]*aria-haspopup="dialog"/);
      const picker = markup.match(/<dialog id="df-picker"[^>]*>([\s\S]*?)<\/dialog>/)?.[1];
      assert.ok(picker);
      for (const id of ['product','filters-open','sort','available','products','picker-close','picker-done']) {
        assert.ok(picker.includes('id="df-' + id + '"'), id);
      }
      assert.doesNotMatch(picker, /<(?:input|select)[^>]*\sname=|<button(?![^>]*type="button")|<form\b/);
      assert.match(markup, /<\/dialog>\s*<div id="df-cart">[\s\S]*?<\/form>\s*<dialog id="df-filters"/);
    }
  });

  await t.test('Права на подбор проверяются отдельно от доступа к витрине', async () => {
    for (const [request,path] of [[buyer,desk],[buyer,adminDesk],[manager,adminDesk]]) {
      assert.equal((await request(path,'970001')).status,403);
      assert.equal((await request(path,{browse:1,facets:1})).status,403);
    }
    for (const q of ['', 'к', '970004', '970005']) assert.deepEqual(await items(q),[]);
  });

  await t.test('Общий кэш витрины не смешивает остатки менеджера с выдачей покупателя', async () => {
    const query = {q:'970003', qs:'970003'};
    const id = rows.find(p => p.sku === query.q).id;
    for (const request of [buyer, manager, buyer]) {
      const page = await request('/app/shop', query);
      assert.equal(page.status,200);
      const part = await get(request,'/app/shop',{...query,part:1,gallery:3});
      for (const html of [await page.text(), part.html]) {
        assert.match(html,/970003/);
        if (request === manager) assert.match(html,/store-stock.*Санкт-Петербург.*2 шт\./s);
        else assert.doesNotMatch(html,/store-stock|Доступно по складам|Остатки · нет данных/);
      }
      const detail = await (await request('/app/product/'+id)).text();
      assert.match(detail,/Санкт-Петербург.*2 шт\./s);
      assert.equal(detail.split('class="store-stock"').length-1,request === manager ? 3 : 1);
    }
    const unknown = await get(manager,'/app/shop',{q:'AB-20-456',part:1});
    assert.match(unknown.html,/Остатки · нет данных/);
    assert.doesNotMatch(unknown.html,/store-stock/);
  });

  await t.test('Бренд, возраст, раскладка, опечатка, цена и вес дают тот же вариант, что и на витрине', async () => {
    for (const [q,sku] of [
      ['сухой корм для котят клатц 1,5 кг','970001'], ['klatz rjnzn 1500 г','970001'],
      ['клатс для котят 1.5кг','970001'], ['клатц до 700 ₽','970001'],
      ['клатц котят 10 кг','970002'], ['клатц для взрослых','970003'],
      ['ореол','970003'], ['970003','970003'], ['4600000970002','970002'],
      ['ab-20-456','AB-20-456'],
    ]) {
      const expected = await shop(q);
      assert.deepEqual(expected,[sku],q);
      assert.deepEqual(skus(await items(q)),expected,q);
      assert.deepEqual(skus((await get(admin,adminDesk,q)).items),expected,q);
    }
  });

  await t.test('На витрине одна карточка, для заказа доступны обе подходящие фасовки, включая нулевой остаток', async () => {
    const q = 'клатц для котят';
    assert.deepEqual(await shop(q),['970001']);
    const result = await items(q);
    assert.deepEqual(skus(result),['970001','970002']);
    assert.deepEqual(result.map(p => [p.pack,p.price,p.stock,p.store_stock]),[
      ['1,5 кг',512.29,3,{СПБ:3}], ['10 кг',2350,0,{СПБ:0}],
    ]);
    assert.deepEqual(skus(await items('клатц для котят 4 кг')),[]);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM search_log')).rows[0].n,0);
  });

  await t.test('Ссылка из подсказки и поиск по Enter открывают карточку на нужной фасовке', async () => {
    const q = 'клатц для котят 10 кг';
    const { allHref } = await get(buyer,suggest,q);
    const redirect = await buyer('/app/shop', q);
    assert.equal(redirect.status,302);
    assert.equal(redirect.headers.get('location'),allHref);
    const page = await buyer(allHref);
    assert.equal(page.status,200);
    const [selected] = await items(q);
    assert.match(await page.text(),new RegExp('class="var on"[^>]+data-vid="'+selected.id+'"'));
    for (const impossible of ['рацион 17 кг','рацион до 400 ₽','клатц для котят 4 кг']) {
      assert.deepEqual(await items(impossible),[],impossible);
      assert.deepEqual(await shop(impossible),[],impossible);
    }
  });

  await t.test('Подсказки, выбранный фильтр и догрузка сохраняют порядок без повторов', async () => {
    const q = 'инд';
    const live = await get(manager,desk,q);
    const site = await get(buyer,suggest,q);
    const labels = hints => hints.map(h => [h.type,h.label]);
    assert.deepEqual(labels(live.suggestions),labels(site.items));
    const taste = live.suggestions.find(s=>s.type==='taste');
    assert.equal(taste.filter.value,'С индейкой');
    const choice = {q:taste.label,filter:taste.filter.key,value:taste.filter.value};
    const first = await get(manager,desk,choice);
    assert.equal(first.total,28);
    assert.equal(first.next,25);
    assert.equal(first.items.length,25);
    assert.deepEqual(skus(first.items.slice(0,6)), await shop('инд'));
    const next = await get(manager,desk,{...choice,offset:first.next});
    assert.equal(next.next,null);
    assert.deepEqual(next.suggestions,[]);
    assert.deepEqual(skus([...first.items,...next.items]),skus(many.rows));
    assert.deepEqual(await items('AB-20-456'),[first.items[19]]);
    assert.equal(first.items[0].barcode,undefined);
  });

  await t.test('Подбор без текста учитывает несколько значений одного фильтра и пересечение разных фильтров', async () => {
    const browse = {browse:1,brand:'KLATZ!',pet:'cat',category:'dry',sort:'expensive'};
    // При любой сортировке отсутствующие позиции идут после доступных.
    assert.deepEqual(skus(await items(browse)),['970003','970001','970002']);
    assert.deepEqual(skus((await get(admin,adminDesk,{...browse,sort:'cheap'})).items),['970001','970003','970002']);
    const selected = new URLSearchParams({...browse,pack:'1,5 кг',age:'Для котят'});
    assert.deepEqual(skus(await items(selected)),['970001']);
    selected.append('age','Для взрослых');
    assert.deepEqual(skus(await items(selected)),['970003','970001']);
    assert.deepEqual(skus(await items({...browse,wmin:1500,wmax:1500,pmin:600,pmax:900})),['970003']);
    assert.deepEqual(await items({...browse,pet:'dog'}),[]);
  });

  await t.test('Текст и точный артикул ограничены текущим подбором, наличие проверяется по выбранному складу', async () => {
    const selected = {browse:1,brand:'KLATZ!',available:'СПБ'};
    assert.deepEqual(skus(await items({...selected,q:'клатц для котят'})),['970001']);
    assert.deepEqual(skus(await items({...selected,q:'970003'})),['970003']);
    assert.deepEqual(await items({...selected,q:'970002'}),[]);
    assert.deepEqual(await items({...selected,q:'970001',brand:'Forest'}),[]);
    assert.deepEqual(await items({...selected,available:'Краснодар'}),[]);
    assert.deepEqual(skus(await items({browse:1,q:'970002'})),['970002']);
  });

  await t.test('Счётчики вариантов учитывают соседние фильтры, фасовки и наличие, без выдачи товаров', async () => {
    const filter = {browse:1,facets:1,brand:'KLATZ!',age:'Для котят'};
    const counts = (data,key) => Object.fromEntries(data.groups.find(g=>g.key===key).values.map(v=>[v.value,v.count]));
    const data = await get(manager,desk,filter);
    assert.equal(data.items,undefined);
    assert.equal(data.total,2);
    assert.equal(counts(data,'age')['Для котят'],2);
    assert.equal(counts(data,'age')['Для взрослых'],1);
    assert.ok(data.stops.includes(1500) && data.stops.includes(10000));
    const stock = await get(manager,desk,{...filter,available:'СПБ'});
    assert.equal(stock.total,1);
    assert.equal(counts(stock,'age')['Для котят'],1);
    assert.equal(counts(stock,'age')['Для взрослых'],1);
    const smart = await get(manager,desk,{browse:1,facets:1,q:'клатц для котят'});
    assert.equal(smart.total,2);
    assert.equal(counts(smart,'brand')['KLATZ!'],2);
  });

  await t.test('Просмотр всего каталога и догрузка с фильтрами не включают скрытые позиции и не пишут в журнал покупателей', async () => {
    assert.equal((await get(manager,desk,{browse:1})).total,31);
    const filter = {browse:1,brand:'Forest',taste:'С индейкой',sort:'name'};
    const first = await get(manager,desk,filter);
    assert.equal(first.total,28);
    assert.equal(first.next,25);
    const last = await get(manager,desk,{...filter,offset:first.next});
    assert.equal(last.next,null);
    const all = [...first.items,...last.items];
    assert.deepEqual(skus(all).sort(),skus(many.rows).sort());
    const names = all.map(p=>p.name);
    assert.deepEqual(names,[...names].sort((a,b)=>a.localeCompare(b,'ru')));
    // Ранее покупатель уже переходил по ссылке из подсказки.
    const logged=await db.query(`SELECT q FROM search_log WHERE user_id IS DISTINCT FROM
      (SELECT id FROM users WHERE phone='+79000000012')`);
    assert.equal(logged.rowCount,0);
  });

  await t.test('При подборе цена и остатки перечитываются из базы', async () => {
    await db.query(`UPDATE products SET price=540.82,store_stock='{"СПБ":8}' WHERE sku='970001'`);
    const limited = await get(manager,desk,'клатц до 530 ₽');
    assert.deepEqual(limited.items,[]);
    assert.equal(limited.total,0);
    assert.deepEqual(await shop('клатц до 530 ₽'),[]);
    const [latest] = await items('970001');
    assert.equal(latest.price,540.82);
    assert.deepEqual(latest.store_stock,{СПБ:8});
  });

  await t.test('Подбор учитывает видимость фильтров и порядок брендов из настроек магазина', async () => {
    const config = [{key:'brand',order:'manual',manual:['KLATZ!','Forest']},{key:'age',enabled:false}];
    await db.query("INSERT INTO settings(key,value) VALUES ('shop_filters',$1) ON CONFLICT (key) DO UPDATE SET value=excluded.value",
      [JSON.stringify(config)]);
    const {groups} = await get(admin,adminDesk,{browse:1,facets:1});
    assert.equal(groups.some(g=>g.key==='age'),false);
    assert.equal(groups[0].key,'brand');
    assert.deepEqual(groups[0].values.map(v=>v.value),['KLATZ!','Forest']);
  });
});
