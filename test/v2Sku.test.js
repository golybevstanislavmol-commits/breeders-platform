const test=require('node:test');
const assert=require('node:assert/strict');
const {startLocal}=require('../scripts/local-test');
const {zero}=require('../src/onec/identity');
const {randomUUID}=require('node:crypto');
const bcrypt=require('bcryptjs');
const shop=require('../src/services/v2/iamShop');

const ctx={};
const service=()=>require('../src/services/v2/sku');
test('SKU-01 AC-37-01 AC-37-02 AC-48-01 · цены групп не взаимозаменяемы',async()=>{
  const {price}=service();
  for(const ownerPrice of [null,0,-1,0.1,'100']){
    assert.equal((await price(ctx,{ownerPrice,breederPrice:25000,group:'owner'})).purchasable,false);
  }
  assert.deepEqual(await price(ctx,{breederPrice:25000,group:'breeder'}),{purchasable:true,cents:25000});
  assert.equal((await price(ctx,{breederPrice:25000,group:'staff'})).purchasable,false);
});
test('SKU-02 AC-06-02 AC-48-02 · регистры публикуются вместе',async()=>{
  assert.equal((await service().supply(ctx,{registers:2,required:3})).publish,false);
  assert.equal((await service().supply(ctx,{registers:3,required:3})).publish,true);
});
test('SKU-03 AC-05-02 AC-33-06 · границы по упаковкам и закрытые числа',async()=>{
  const {bands}=service();
  for(const [units,label] of [[null,'Уточняем'],[0,'Под заказ'],[1,'Мало'],[3,'Мало'],[4,'В наличии'],[10,'В наличии'],[11,'Много']]){
    for(const role of ['owner','breeder','pending']) assert.deepEqual(await bands(ctx,{units,role}),{label});
  }
  assert.equal((await bands(ctx,{units:11,role:'manager'})).units,11);
  assert.equal((await bands(ctx,{units:11,role:'owner',low:5,high:20})).label,'В наличии');
});
test('SKU-04 AC-37-04 AC-37-05 AC-37-06 AC-48-03 · возврат только после решения',async()=>{
  const {importState}=service();
  assert.equal((await importState(ctx,{xmlComplete:true,reappeared:true,reviewed:false})).active,false);
  assert.equal((await importState(ctx,{xmlComplete:true,reappeared:true,reviewed:true,hidden:true})).active,false);
  assert.equal((await importState(ctx,{xmlComplete:false,missing:true})).publish,false);
});
test('SKU-05 AC-37-03 AC-37-07 · защита отдельных полей',async()=>{
  assert.deepEqual((await service().override(ctx,{manual:['photo'],changed:['photo','weight']})).updated,['weight']);
});

async function setup(t){
  const {base,password,adminPhone,db,close}=await startLocal({iam:true,onBlocked(){assert.fail('No network')}});
  t.after(close);
  const row=async(sql,values)=>(await db.query(sql,values)).rows[0];
  async function session(phone){
    let cookie='';
    const visit=async(path,data)=>{
      const r=await fetch(base+path,{redirect:'manual',headers:{cookie,origin:base},
        ...(data && {method:'POST',body:new URLSearchParams(data)})});
      cookie=r.headers.get('set-cookie')?.split(';')[0]||cookie;
      return {status:r.status,body:await r.text()};
    };
    assert.equal((await visit('/login',{phone,password})).status,302);
    return visit;
  }
  const {id}=await row(`INSERT INTO users(phone,password_hash,name,referral_code,city) VALUES('+79004000121',$1,'Имя','B1','Тула') RETURNING id`,[await bcrypt.hash(password,4)]);
  await db.query("INSERT INTO users(phone,password_hash,name,role,referral_code) VALUES('+79004000122',$1,'Менеджер','lead_manager','B2')",[await bcrypt.hash(password,4)]);
  await db.query("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES ($1,'owner','approved','invite'),($1,'breeder','approved','application')",[id]);
  await db.query("INSERT INTO iam_active(user_id,kind) VALUES($1,'owner')",[id]);
  await db.query('UPDATE products SET active=false');
  const [item,small,big,owner,breeder,w1,w2,lot]=Array.from({length:8},()=>randomUUID());
  const {rows:products}=await db.query(`INSERT INTO products(brand,name,sku,external_id,price,onec_ref,onec_pack,onec_units)
    VALUES ('Тест','Банка','A101','A',777.77,$1,$2,1),('Тест','Коробка','B101','B',777.77,$1,$3,6) RETURNING id`,[item,small,big]);
  const [a,b]=products.map(p=>p.id);
  const admin=await session(adminPhone),client=await session('+79004000121'),lead=await session('+79004000122');
  const settings={breeder,owner,low:'3',high:'11',cities:JSON.stringify({'Тула':w1,'Москва':w2})};
  const upload=data=>admin('/admin/sku/import',{snapshot:JSON.stringify(data)});
  const identity={Номенклатура_Key:item,Характеристика_Key:zero,Назначение_Key:zero};
  const prices=(version=1)=>({type:'prices',version,complete:true,rows:[
    {Номенклатура_Key:item,ВидЦены_Key:owner,Цена:211.43,Period:'2025-01-01T00:00:00',ХарактеристикаЦО_Key:zero,УпаковкаЦО_Key:small,Упаковка_Key:small},
    {Номенклатура_Key:item,ВидЦены_Key:breeder,Цена:115.21,Period:'2025-01-01T00:00:00',ХарактеристикаЦО_Key:zero,УпаковкаЦО_Key:zero,Упаковка_Key:zero}
  ]});
  const stock=(version=1)=>({type:'stock',version,complete:true,warehouses:[w1,w2],
    series:[{id:lot,expiry:'2099-12-31'}],
    registers:[ [w1,w2].map((w,i)=>({...identity,Склад_Key:w,Серия_Key:lot,ВНаличииBalance:i?3:17,КОтгрузкеBalance:0})),
      [w1,w2].map(w=>({...identity,Склад_Key:w,Серия_Key:lot,КОтгрузкеBalance:0,ВРезервеBalance:0})),
      [w1,w2].map((w,i)=>({...identity,Склад:w,ВНаличииBalance:i?3:17,РезервироватьНаСкладеBalance:0,ЗаблокированоВНаличииBalance:0,ПоступитBalance:0}))]});
  const xml=(version,ids=['A','B'])=>({type:'xml',version,complete:true,count:ids.length,
    xml:`<yml_catalog><shop><offers>${ids.map(k=>`<offer id="${k}"><vendor>Тест</vendor><name>Товар ${k}</name><vendorCode>${k}101</vendorCode><picture>https://example.invalid/${version}.png</picture><weight>${version}</weight><description>Данные ${version}</description><param name="Вкус">Индейка</param></offer>`).join('')}</offers></shop></yml_catalog>`});
  return {row,admin,client,lead,db,id,a,b,settings,upload,stock,prices,xml,w1,w2,session};
}

test('SKU-01..05 · контур XML, 1С и доступ по HTTP',async t=>{
  const {row,admin,client,lead,db,id,a,b,settings,upload,stock,prices,xml,w1,w2}=await setup(t);
  const owner={status:'approved',kind:'owner',user_id:id};
  const cart=async(location)=>shop.basket(db,id,owner,location);
  const catalog=async(location)=>shop.catalog(db,owner,location);
  const find=async(pid)=> (await catalog()).find(p=>p.id===pid);
  await t.test('SKU-01 AC-37-01 AC-37-02 AC-48-01 · GUID, разные цены, незаполненная цена и вопрос',async()=>{
    assert.equal((await admin('/admin/sku')).status,200);
    assert.equal((await lead('/admin/sku/settings',settings)).status,403);
    assert.equal((await admin('/admin/sku/settings',{...settings,owner:settings.breeder})).status,422);
    assert.equal((await admin('/admin/sku/settings',settings)).status,303);
    assert.equal((await admin('/admin/sku/settings',{...settings,revision:'1'})).status,409);
    assert.equal((await upload(prices())).status,303);
    const pa=await find(a),pb=await find(b);
    assert.equal(pa.price,211.43);
    assert.equal(pb.price,null);
    assert.equal((await shop.catalog(db,{...owner,kind:'breeder'})).find(p=>p.id===b).price,691.26);
    assert.equal((await shop.catalog(db,{...owner,status:'pending'}))[0].price,undefined);
    const html=(await client('/app/product/'+b)).body;
    assert.match(html,/Уточнить цену/); assert.doesNotMatch(html,/777[,.]77|691[,.]26/);
    const state=JSON.parse((await client('/app/shop/status')).body);
    assert.equal((await client('/app/cart',{...state,product_id:b,qty:1})).status,422);
    assert.equal((await client('/app/shop/price/'+a,{})).status,409);
    assert.equal((await client('/app/shop/price/'+b)).status,200);
    assert.equal((await client('/app/shop/price/'+b,{})).status,303);
    assert.match((await row('SELECT question FROM iam_questions WHERE user_id=$1',[id])).question,/Коробка.*B101/);
    assert.equal((await upload({...prices(2),complete:false})).status,422);
    assert.equal((await find(a)).price,211.43);
    assert.equal((await upload(prices())).status,409);
    assert.equal((await upload({...prices(2),type:['prices']})).status,422);
    assert.equal((await upload({...prices(2),nextLink:'another'})).status,422);
    assert.equal((await upload({...prices(2),rows:[]})).status,422);
  });
  await t.test('SKU-02 AC-06-02 AC-48-02 · общая партия, пустой и неполный регистр, самовывоз, маршрут',async()=>{
    assert.equal((await upload(stock())).status,303);
    assert.equal((await row('SELECT count(*)::int AS n FROM sku_stock')).n,2);
    assert.equal((await find(a)).stockLabel,'Много');
    assert.equal((await find(b)).stockLabel,'Мало');
    assert.equal((await catalog({pickupWarehouse:w2,routeWarehouse:w1}))[1].stockLabel,'Под заказ');
    assert.equal((await catalog({routeWarehouse:w2}))[0].stockLabel,'Мало');
    assert.equal((await catalog({city:'Омск'}))[0].stockLabel,'Уточняем');
    for (const alter of [x=>x.registers.pop(),x=>x.registers[1]=[],x=>x.registers[1].pop(),x=>x.series=[],x=>x.registers[2][0].ВНаличииBalance=3]){
      const bad=stock(2);alter(bad);
      assert.equal((await upload(bad)).status,422);
      assert.equal((await find(a)).stockLabel,'Много');
    }
    await db.query("INSERT INTO iam_cart_items(user_id,kind,product_id,qty) VALUES($1,'owner',$2,20)",[id,a]);
    await db.query("INSERT INTO iam_cart_items(user_id,kind,product_id,qty) VALUES($1,'owner',$2,3)",[id,b]);
    await db.query('UPDATE iam_cart_items SET qty=1 WHERE product_id=$1',[a]);
    assert.equal((await cart()).rows.find(p=>p.id===a).shortage,false,'unpriced packs excluded');
    await db.query('DELETE FROM iam_cart_items WHERE product_id=$1',[b]);
    await db.query('UPDATE iam_cart_items SET qty=20 WHERE product_id=$1',[a]);
    const result=await cart();
    assert.equal(result.rows[0].shortage,true);
    assert.equal(result.rows[0].qty,20);
    assert.equal(result.total,4228.6);
  });
  await t.test('SKU-03 AC-05-02 AC-33-06 · без точного количества у клиента, цифры для сотрудников',async()=>{
    assert.equal((await admin('/admin/sku/settings',{...settings,low:'4',high:'21'})).status,303);
    assert.equal((await find(a)).stockLabel,'В наличии');
    assert.equal((await client('/manager/sku')).status,403);
    assert.match((await lead('/manager/sku')).body,/17 шт\./);
    for(const p of await catalog()) for(const key of ['store_stock','stock','units','stockLimit','lots','available']) assert.ok(!(key in p));
    const before=JSON.parse((await client('/app/shop/suggest?q=A101')).body);
    assert.doesNotMatch(JSON.stringify(before),/stockLimit|store_stock|available|units|lots/);
    const expired=stock(2);expired.series[0].expiry='2000-01-01';
    assert.equal((await upload(expired)).status,303);
    assert.equal((await find(a)).stockLabel,'Под заказ');
  });
  await t.test('SKU-04 AC-37-04 AC-37-05 AC-37-06 AC-48-03 · неполный файл не снимает товар, проверка после возврата',async()=>{
    assert.equal((await upload(xml(1))).status,303);
    for(const bad of [{...xml(2),count:3},{...xml(2),complete:false},{...xml(2),xml:xml(2).xml.slice(0,-5)},xml(2,['B','B'])]){
      assert.equal((await upload(bad)).status,422);
      assert.equal((await catalog()).length,2);
    }
    const now=prices(2);now.rows[0].УпаковкаЦО_Key=zero;now.rows[0].Упаковка_Key=zero;
    assert.equal((await upload(now)).status,303);
    await db.query("INSERT INTO iam_cart_items(user_id,kind,product_id,qty) VALUES($1,'owner',$2,1)",[id,b]);
    assert.equal((await upload(xml(2,['B']))).status,303);
    assert.equal((await find(a)),undefined);
    const c=await cart();
    assert.equal(c.rows.length,2);assert.equal(c.selected.length,1);
    assert.equal(c.total,1268.58);
    assert.equal((await admin('/admin/sku/'+a,{action:'approve'})).status,409);
    assert.equal((await upload(xml(3))).status,303);
    assert.equal((await find(a)),undefined);
    assert.equal((await lead('/admin/sku/'+a,{action:'approve'})).status,403);
    assert.equal((await admin('/admin/sku/'+a,{action:'approve'})).status,303);
    assert.equal((await find(a)).active,true);
  });
  await t.test('SKU-05 AC-37-03 AC-37-07 · блокировка полей, связи, ручное скрытие',async()=>{
    const path='/admin/sku/'+a;
    const manual={action:'edit',field:'photo',value:'https://example.invalid/manual.png'};
    assert.equal((await lead(path,manual)).status,403);
    assert.equal((await admin(path,{...manual,field:'price'})).status,422);
    assert.equal((await admin(path)).status,200);
    assert.equal((await admin(path,manual)).status,303);
    assert.equal((await admin(path,{action:'links',line:'Рацион',similar:String(b)})).status,303);
    assert.equal((await upload(xml(4))).status,303);
    const product=await find(a);
    assert.equal(product.image,manual.value);assert.equal(product.weight,4);
    assert.equal(product.line_id,'Рацион');assert.deepEqual(product.similar,[b]);
    assert.equal((await admin(path,{action:'reset',field:'photo'})).status,303);
    assert.equal((await find(a)).image,'https://example.invalid/4.png');
    assert.equal((await admin(path,{action:'hide'})).status,303);
    assert.equal((await upload(xml(5))).status,303);
    assert.equal(await find(a),undefined);
    assert.equal((await admin(path,{action:'show'})).status,303);
    assert.equal((await find(a)).active,true);
  });

  await t.test('SKU-05 AC-37-03 · ручная правка одной характеристики не замораживает соседнюю',async()=>{
    const path='/admin/sku/'+a;
    const change={action:'edit',field:'feature:Вкус',value:'Говядина'};
    assert.equal((await admin(path,change)).status,303);
    const packet=xml(6);
    packet.xml=packet.xml.replaceAll('Индейка</param>','Курица</param><param name="Возраст">Взрослые</param>');
    assert.equal((await upload(packet)).status,303);
    const features=async()=>Object.fromEntries((await find(a)).features);
    assert.equal((await features()).Вкус,'Говядина');
    assert.equal((await features()).Возраст,'Взрослые');
    assert.equal((await admin(path,{...change,action:'reset'})).status,303);
    assert.equal((await features()).Вкус,'Курица');
    assert.equal((await features()).Возраст,'Взрослые');
    assert.equal((await admin(path,{...change,field:'feature:Цена'})).status,422);
  });
  await t.test('SKU-04 AC-37-06 · скрытие вручную и проверка XML действуют независимо',async()=>{
    const path='/admin/sku/'+a;
    assert.equal((await admin(path,{action:'hide'})).status,303);
    assert.equal((await upload(xml(7,['B']))).status,303);
    assert.equal((await upload(xml(8))).status,303);
    assert.equal((await admin(path,{action:'show'})).status,409);
    assert.equal((await admin(path,{action:'approve'})).status,303);
    assert.equal(await find(a),undefined);
    assert.equal((await admin(path,{action:'show'})).status,303);
    assert.equal((await find(a)).active,true);
  });
});

test('SKU CAT CART · новая выгрузка и возвращение в корзину',async t=>{
  const {row,admin,client,db,id,a,b,settings,upload,stock,prices,xml,session}=await setup(t);
  assert.equal((await admin('/admin/sku/settings',settings)).status,303);
  for(const packet of [prices(),stock(),xml(1)])assert.equal((await upload(packet)).status,303);
  const cart='/app/cart',page='/app/product/'+a;
  const state=async()=>JSON.parse((await client('/app/shop/status')).body);
  const lines=html=>html.match(/<article class="iam-line"[\s\S]*?<\/article>/g);
  const owner={status:'approved',kind:'owner',user_id:id};
  const stored=async()=>row("SELECT seen FROM v2_baskets WHERE user_id=$1 AND kind='owner'",[id]);
  await t.test('SKU-05 AC-37-03 · регистр и пробелы в названии защищённого поля XML',async()=>{
    const path='/admin/sku/'+a;
    const field='feature:Вкус';
    assert.equal((await admin(path,{action:'edit',field,value:'Говядина'})).status,303);
    const source=xml(2);
    source.xml=source.xml.replace('name="Вкус">Индейка','name=" ВКУС  ">Рыба');
    assert.equal((await upload(source)).status,303);
    const visible=await client(page);
    assert.match(visible.body,/Говядина/);
    assert.ok(!visible.body.includes('Рыба'),'защищённое поле не должно дублироваться');
    assert.equal((await admin(path,{action:'reset',field})).status,303);
    const restored=await client(page);
    assert.ok(restored.body.includes('Рыба')&&!restored.body.includes('Говядина'));
  });
  await t.test('SKU-03 CAT-04 AC-33-06 AC-36-03 · складские комментарии из XML скрыты во всех клиентских представлениях',async()=>{
    const source=xml(3);
    source.xml=source.xml.replace('Товар A','Товар А (на складе 8472 шт.)')
      .replace('Данные 3','На складе 9483 кг')
      .replace('Индейка</param>','Осталось 9584 упаковки</param><param name="Питательная ценность">Белок 26%</param>');
    assert.equal((await upload(source)).status,303);
    assert.equal((await client(cart,{...await state(),product_id:a,qty:3})).status,303);
    const original=await row('SELECT name FROM products WHERE id=$1',[a]);
    assert.match(original.name,/8472/);
    for(const url of [page,cart,'/app/shop','/app/shop?part=1','/app/shop/suggest?q=A101','/app/shop/saved']){
      const v=await client(url);
      assert.equal(v.status,200);
      assert.ok(v.body.includes('A101'),url);
      assert.ok(!/8472|9483|9584/.test(v.body),'обнаружен служебный комментарий в '+url);
    }
    const card=(await client(page)).body;
    assert.ok(card.includes('Белок 26%')&&card.includes('Питательная ценность'));
    assert.ok(!JSON.stringify(await shop.catalog(db,owner)).includes('8472'));
    assert.equal((await upload(xml(4))).status,303);
  });
  await t.test('CART-05 AC-41-01 SKU-01 · при возврате в корзину видна строка с новой ценой, корзина с другого устройства та же',async()=>{
    const input={...await state(),product_id:a,qty:3,set:1};
    assert.equal((await client(cart,input)).status,303);
    await client(cart);
    const updated=prices(2);
    updated.rows[0].Цена=216.12;
    assert.equal((await upload(updated)).status,303);
    const phone=await session('+79004000121');
    const first=lines((await phone(cart)).body)[0];
    assert.ok(/Цена за упаковку изменилась.*211,43.+216,12/.test(first));
    assert.match(first,/648,36/);
    assert.equal((await row('SELECT qty FROM iam_cart_items WHERE product_id=$1',[a])).qty,3);
    const reduced=prices(3);
    reduced.rows[0].Цена=199.88;
    assert.equal((await upload(reduced)).status,303);
    const second=lines((await client(cart)).body)[0];
    assert.ok(/Цена за упаковку изменилась.*199,88/.test(second));
    assert.match(second,/599,64/);
    assert.equal((await client(cart,input)).status,303);
    assert.doesNotMatch((await client(cart)).body,/Цена за упаковку изменилась/);
  });
  await t.test('SKU-02 AC-48-02 · сохранённый самовывоз меняет склад в подсказках, карточке и корзине',async()=>{
    await db.query("INSERT INTO ship_preferences(user_id,kind,method,point) VALUES ($1,'owner','pickup','TEST-MSK')",[id]);
    const pick=(await client(cart)).body;
    assert.ok(pick.includes('Мало'));
    const item=(await client(page)).body;
    assert.ok(item.includes('Мало')&&item.includes('Москва')&&!item.includes('Много'));
    const hints=JSON.parse((await client('/app/shop/suggest?q=A101')).body);
    assert.equal(hints.products[0].stockLabel,'Мало');
    await db.query('DELETE FROM ship_preferences WHERE user_id=$1',[id]);
    assert.ok((await client(page)).body.includes('Много'));
  });
  await t.test('CART-05 AC-41-01 SKU-03 · изменение наличия без точного остатка или старой цены скрытой позиции',async()=>{
    assert.equal((await upload(xml(5,['B']))).status,303);
    const gone=lines((await client(cart)).body)[0];
    assert.match(gone,/Временно недоступен/);
    assert.ok(!/199,88|211,43|216,12|599,64/.test(gone));
    assert.equal((await upload(xml(6))).status,303);
    assert.equal((await admin('/admin/sku/'+a,{action:'approve'})).status,303);
    const expire=stock(2);
    expire.series[0].expiry='2020-12-31';
    assert.equal((await upload(expire)).status,303);
    const view=lines((await client(cart)).body)[0];
    assert.match(view,/Наличие изменилось/);
    assert.match(view,/Под заказ/);
    assert.doesNotMatch(view,/17 шт/);
    assert.ok(!(await row('SELECT FROM iam_cart_items WHERE product_id=$1',[b])));
  });
  await t.test('CART-05 AC-41-02 · закончившийся подарок, проверка повтора и сохранение остальных товаров',async()=>{
    const promo={title:'Подарок',mode:'bundle',skus:'A101',kind:'owner',starts:'2020-01-01',ends:'2099-01-01',
      buy:2,free:1,method:'lowest',mix:'1',combine:'1',repeat:9,priority:1};
    assert.equal((await admin('/manager/terms',promo)).status,303);
    const base={...await state(),product_id:a,qty:3,set:1};
    assert.equal((await client(cart,base)).status,303);
    assert.match((await client(cart)).body,/в подарок 1/);
    const enable=value=>db.query('UPDATE v2_campaigns SET enabled=$1',[value]);
    await enable(false);
    const view=(await client(cart)).body;
    assert.match(view,/Убрать третью/);
    assert.match(view,/399,76.+599,64/);
    const current={...base,version:view.match(/data-cart-version="(\d+)"/)[1],action:'dropGift',
      fingerprint:view.match(/name="fingerprint" value="([^"]+)"/)[1]};
    await enable(true);
    assert.equal((await client(cart+'/action',current)).status,409);
    await enable(false);
    assert.equal((await client(cart+'/action',current)).status,303);
    assert.equal((await client(cart+'/action',current)).status,409);
    assert.equal((await row('SELECT qty FROM iam_cart_items WHERE product_id=$1',[a])).qty,2);
    assert.match((await client(cart)).body,/399,76/);
  });
  await t.test('IAM-06 AC-33-01 CART-01 · снятие допуска удаляет старое сравнение и закрывает цены',async()=>{
    assert.ok((await stored()).seen);
    await db.query("UPDATE iam_memberships SET status='clarify',revision=revision+1 WHERE user_id=$1 AND kind='owner'",[id]);
    assert.equal((await stored()).seen,null);
    for(const url of [cart,page,'/app/shop/suggest?q=A101','/app/shop?part=1']){
      const v=await client(url);
      assert.equal(v.status,200);
      assert.ok(!/₽|199[.,]88|211[.,]43|216[.,]12|599[.,]64|изменил/.test(v.body),url);
    }
    assert.equal((await client(cart,{...await state(),product_id:a,qty:4,set:1})).status,303);
    assert.equal((await stored()).seen,null);
    await db.query("UPDATE iam_memberships SET status='approved',revision=revision+1 WHERE user_id=$1 AND kind='owner'",[id]);
    const view=(await client(cart)).body;
    assert.doesNotMatch(view,/изменилась|Наличие изменилось/);
    assert.match(view,/799,52/);
    assert.ok((await stored()).seen);
    await db.query("UPDATE iam_memberships SET status='denied' WHERE user_id=$1 AND kind='owner'",[id]);
    assert.equal((await stored()).seen,null);
    assert.equal((await client(cart)).status,403);
  });
  await t.test('CART-05 IAM-03 · прежний снимок не остаётся после закрытия аккаунта',async()=>{
    await db.query("UPDATE iam_memberships SET status='approved' WHERE user_id=$1 AND kind='owner'",[id]);
    await client(cart);
    assert.ok((await stored()).seen);
    await db.query("UPDATE users SET access_epoch=access_epoch+1,home_closed_at=now() WHERE id=$1",[id]);
    assert.equal((await stored()).seen,null);
    assert.notEqual((await client(cart)).status,200);
  });
});
