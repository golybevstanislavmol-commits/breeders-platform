'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {purchase}=require('./v2PurchaseFixture');
const {build,keys,priceKey}=require('./v2SkuQualificationFixture');
const {catalog,basket}=require('../src/services/v2/iamShop');
const {packagePrice}=require('../src/onec/wholesale');

test('SKU-01 SKU-02 · сверка УТ с витриной на изолированном стенде',async t=>{
 const {db,one,admin,browser,manager,lead}=await purchase(t);
 const source=build();
 const {item,productRows,packet,pricePacket,stockPacket,settings,store,other,owner,breeder}=source;
 const ownerClient=await browser('owner'),kennel=await browser('breeder'),pending=await browser('owner');
 await one("UPDATE iam_memberships SET status='pending',revision=revision+1 WHERE user_id=$1",pending.uid);
 await one('UPDATE products SET active=false');
 const ids=[];
 for(const [sku,pack,ref,qty,variant] of productRows){
   ids.push((await one(`INSERT INTO products(name,brand,sku,pack,price,onec_ref,onec_pack,onec_units,onec_variant)
     VALUES ('Консервы','Пример',$1,$2,777.11,$3,$4,$5,$6) RETURNING id`,sku,pack,item,ref,qty,variant)).id);
 }
 const [a,b,c]=ids;
 const path='/admin/sku',check=path+'/check';
 const inspect=(client,data,status=200)=>client.visit(check,{snapshot:JSON.stringify(data)},status);
 const upload=(data,status=303)=>admin.visit(path+'/import',{snapshot:JSON.stringify(data)},status);
 const iam={user_id:ownerClient.uid,kind:'owner',status:'approved'};
 const prices=async group=>(await catalog(db,{...iam,kind:group})).map(x=>x.price);
 const state=()=>one(`SELECT revision,price_version,stock_version,
   (SELECT count(*)::int FROM sku_history) audit,
   (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.product_id,p.price_type) FROM sku_prices p) prices,
   (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.item,s.variant,s.warehouse) FROM sku_stock s) stock FROM sku_config`);
 await admin.visit(path+'/settings',settings);
 await upload(pricePacket);
 await upload(stockPacket);
 await t.test('AC-37-01 AC-48-01 · отсутствие группы или действующего среза не стирает маленький прайс',async()=>{
   const was=await state();
   for(const bad of [
     {rows:pricePacket.rows.filter(r=>r.ВидЦены_Key!==owner)},
     {rows:pricePacket.rows.filter(r=>r.ВидЦены_Key!==breeder)},
     {'@odata.nextLink':'more'}, {'odata.nextLink':'more'}, {rows:pricePacket.rows.map(r=>r.ВидЦены_Key===owner?{...r,Period:'2099-01-01T00:00:00'}:r)},
     {rows:[...pricePacket.rows,{...pricePacket.rows[0],Цена:'120.10'}]},
   ]){
     await upload({...pricePacket,version:2,...bad},422);
     assert.deepEqual(await state(),was);
   }
 });
 await t.test('AC-48-02 AC-06-02 · один склад или пропуск измерения в отдельном регистре',async()=>{
   const was=await state();
   for(const change of [
     x=>{x.warehouses=[store];x.registers=x.registers.map(list=>list.filter(r=>(r.Склад_Key||r.Склад)===store));},
     x=>x.registers[1].pop(),
     x=>x.registers[2].pop(),
     x=>x.registers[1][0].Серия_Key=randomUUID(),
     x=>x.registers[2][0].РезервироватьНаСкладеBalance=-7,
   ]){
     const bad=structuredClone(stockPacket);change(bad);
     await upload({...bad,version:2},422);
     assert.deepEqual(await state(),was);
   }
 });
 await t.test('SKU-01 SKU-02 · непроводящая сверка OData, роли, наименования и коэффициенты',async()=>{
   const was=await state();
   for(const actor of [manager,lead,ownerClient])await inspect(actor,packet,403);
   const page=await inspect(admin,packet);
   assert.match(page.html,/Без сохранения/);
   assert.match(page.html,/Заводчики.+3 из 3/);
   assert.match(page.html,/Владельцы.+2 из 3/);
   assert.match(page.html,/Q-C/);
   assert.ok(page.html.includes('Питомники')&&page.html.includes(breeder));
   assert.ok(page.html.includes('Розница')&&page.html.includes(owner));
   assert.match(page.html,/Первый.+Q-A.+11 шт/);
   assert.match(page.html,/Первый.+Q-B.+1 шт/);
   const escaped=structuredClone(packet);
   escaped.pages.Catalog_ВидыЦен.value[0].Description='<img src=x onerror=alert(1)>';
   const review=await inspect(admin,escaped);
   assert.ok(!review.html.includes('<img src=x'));
   assert.match(page.html,/117,81/);assert.match(page.html,/599,46/);
   assert.match(page.html,/Складов · 2/);
   assert.match(page.html,/Серий с истёкшим сроком · 1/);
   assert.ok(!page.html.includes('StandardODATA.Catalog_'));
   assert.deepEqual(await state(),was);
   const {html}=await admin.visit(path);
   assert.ok(html.includes('formaction="'+check+'"'));
 });

 // Reference package prices (kopecks) and whole packs, not calculated by the importer.
 const reference={version:2,day:require('../src/delivery/runs').moscowDay(),owner,breeder,rows:[
   {item,variant:source.adult,pack:source.box,units:6,owner:66050,breeder:59946,stock:{[store]:1,[other]:0}},
   {item,variant:source.kitten,pack:source.can,units:1,owner:null,breeder:3133,stock:{[store]:7,[other]:0}},
   {item,variant:source.adult,pack:source.can,units:1,owner:11781,breeder:9991,stock:{[store]:11,[other]:3}},
 ]};
 await t.test('SKU-01 SKU-02 AC-48-01 AC-48-02 · независимый контроль каждого склада и обеих цен',async()=>{
   const was=await state();
   const review=(control,status=200,path=check)=>admin.visit(path,{snapshot:JSON.stringify(packet),control:JSON.stringify(control)},status);
   assert.match((await review(reference)).html,/Независимая сверка.+3 фасовки.+6 цен.+6 остатков/);
   for(const change of [
     r=>r.owner=breeder, r=>r.day='2000-01-01',r=>r.version++, r=>r.rows.pop(),
     r=>r.rows[1]=r.rows[0],r=>r.rows[0].units=1,r=>r.rows[0].pack=randomUUID(),
     r=>r.rows[0].stock[store]=2,r=>delete r.rows[0].stock[other],r=>r.rows[0].stock[randomUUID()]=0,
     r=>r.rows[1].owner=0,r=>r.rows[0].breeder=59945,
     r=>{r.rows[0].owner++;r.rows[2].owner--;},
   ]){
     const bad=structuredClone(reference);change(bad);
     await review(bad,422);
     await review(bad,422,path+'/import');
   }
   assert.deepEqual(await state(),was);
 });
 await t.test('SKU-02 · разреженный регистр к отгрузке УТ сверяется с остальными двумя',async()=>{
   const before=await state();
   const sparse=structuredClone(packet);
   const outgoing=sparse.pages[keys[1]];
   outgoing.value=outgoing.value.filter(r=>r.КОтгрузкеBalance||r.ВРезервеBalance);
   outgoing['@odata.count']=outgoing.value.length;
   const result=await inspect(admin,sparse);
   assert.match(result.html,/Второй.+Q-A.+3 шт/);
   sparse.pages[keys[2]].value[2].РезервироватьНаСкладеBalance=1;
   await inspect(admin,sparse,422);
   sparse.pages[keys[2]].value[2].РезервироватьНаСкладеBalance=0;
   outgoing.value.pop();
   outgoing['@odata.count']=outgoing.value.length;
   await inspect(admin,sparse,422);
   outgoing.value=[];
   outgoing['@odata.count']=0;
   await inspect(admin,sparse,422);
   assert.deepEqual(await state(),before);
 });
 await t.test('AC-37-01 AC-48-02 · единая версия, типизированный склад УТ, точная цена упаковки и общий запас',async()=>{
   await admin.visit(path+'/import',{snapshot:JSON.stringify(packet),control:JSON.stringify(reference)},303);
   const current=await state();
   assert.equal(current.price_version,2);assert.equal(current.stock_version,2);
   assert.deepEqual(await prices('owner'),[117.81,660.50,null]);
   assert.deepEqual(await prices('breeder'),[99.91,599.46,31.33]);
   for(const [i,[, ,onec_pack,onec_units,onec_variant]] of productRows.entries()){
     for(const type of [owner,breeder]){
       const p={onec_ref:item,onec_pack,onec_units,onec_variant,baseUnit:source.base};
       const reference=packagePrice(p,packet.pages[priceKey].value,type,Date.now());
       const actual=current.prices.find(row=>row.product_id===ids[i]&&row.price_type===type);
       assert.equal((actual?.cents||0)/100,reference);
     }
   }
   const items=await catalog(db,iam);
   assert.deepEqual(items.map(p=>p.stockLabel),['Много','Мало','В наличии']);
   assert.deepEqual((await catalog(db,iam,{routeWarehouse:other})).map(p=>p.stockLabel),['Мало','Под заказ','Под заказ']);
   const safe=JSON.stringify(items);
   for(const forbidden of [store,other,source.lot,source.expired,owner,breeder,'warehouse','available','lots'])assert.ok(!safe.includes(forbidden));
   assert.equal(current.stock.length,4);
   for(const staff of [manager,lead,admin]){
     const {html}=await staff.visit('/manager/sku');
     assert.match(html,/Q-A.*москва.*11 шт\./);
     assert.match(html,/Q-B.*москва.*1 шт\./);
     assert.match(html,/Q-C.*москва.*7 шт\./);
   }
   await ownerClient.visit('/manager/sku',null,403);
   await upload(packet,409);
 });
 await t.test('SKU-02 · неполная страница, некорректная серия или фасовка не меняют ни одну версию',async()=>{
   const was=await state();
   for(const change of [
     p=>p[priceKey]['@odata.nextLink']='skip',
     p=>p[keys[1]]['odata.nextLink']='skip',
     p=>p[keys[0]].value.pop(),
     p=>p[keys[2]].value[0].Склад="StandardODATA.Catalog_Кассы(guid'"+store+"')",
     p=>p.Catalog_УпаковкиЕдиницыИзмерения.value[0].Числитель=7,
     p=>p.Catalog_УпаковкиЕдиницыИзмерения.value[0].Owner=randomUUID(),
     p=>p.Catalog_СерииНоменклатуры.value[0].DeletionMark=true,
     p=>p.Catalog_СерииНоменклатуры.value[0].ГоденДо='0001-01-01T00:00:00',
     p=>p.Catalog_СерииНоменклатуры.value[0].ГоденДо='2099-06-10BAD',
     p=>p.Catalog_Номенклатура.value[0].ИспользованиеХарактеристик='НеИспользовать',
     p=>delete p.Catalog_Номенклатура.value[0].ИспользованиеХарактеристик,
     p=>p.Catalog_ВидыЦен.value[0].Ref_Key=randomUUID(),
     p=>p.Catalog_УпаковкиЕдиницыИзмерения.value[0].Числитель=true,
     p=>p.Catalog_Склады.value[0].DeletionMark=true,
     p=>p[keys[2]].value[0].ВНаличииBalance=12345,
     p=>p[keys[0]].value[0].КОтгрузкеBalance=true,
     p=>p[priceKey].value[1].Цена='580.504',
     p=>p[priceKey].value[1].Упаковка_Key=randomUUID(),
     p=>p[priceKey].value[1].Period='2020-02-30T00:00:00',
     p=>p[priceKey].value[1].Period='2020-02-15T24:00:00',
   ]){
     const bad=structuredClone(packet);bad.version=3;bad.pages[priceKey].value[0].Цена=999;change(bad.pages);
     await inspect(admin,bad,422);
     await upload(bad,422);
     assert.deepEqual(await state(),was);
   }
 });
 await t.test('CAT CART AC-37-02 AC-06-02 · цены групп, неценовая фасовка и нехватка от двух весов',async()=>{
   const card=id=>'/app/product/'+id;
   assert.match((await ownerClient.visit(card(c))).html,/Уточнить цену/);
   await ownerClient.visit('/app/shop/price/'+c,{});
   assert.match((await one('SELECT question FROM iam_questions WHERE user_id=$1',ownerClient.uid)).question,/Q-C/);
   assert.match((await kennel.visit(card(c))).html,/31,33/);
   const hidden=(await pending.visit(card(b))).html;
   assert.doesNotMatch(hidden,/₽|660,50|599,46|Уточнить цену/);
   const role=JSON.parse((await ownerClient.visit('/app/shop/status')).html);
   const add=(id,qty,code=303)=>ownerClient.visit('/app/cart',{...role,qty,product_id:id,set:1},code);
   await add(c,1,422);
   await add(a,5);await add(b,1);
   const read=()=>basket(db,ownerClient.uid,iam);
   assert.equal((await read()).rows.some(r=>r.shortage),false);
   await add(a,6);
   const result=await read();
   assert.deepEqual(result.rows.map(r=>r.qty),[6,1]);
   assert.ok(result.rows.every(r=>r.shortage));
   assert.equal(result.total,1367.36);
   const cart=(await ownerClient.visit('/app/cart')).html;
   assert.match(cart,/Срок всей партии согласует менеджер/);
   assert.doesNotMatch(cart,/11 шт\.|599,46|99,91/);
 });

 await t.test('AC-41-01 · новое значение в текущей корзине и запрет обнулённой цены без подмены цены другой группы',async()=>{
   const changed=structuredClone(packet);
   changed.version=3;
   changed.pages[priceKey].value[0].Цена='120.19';
   await upload(changed);
   const cart=(await ownerClient.visit('/app/cart')).html;
   assert.match(cart,/Цена за упаковку изменилась.*117,81.+120,19/);
   assert.equal((await basket(db,ownerClient.uid,iam)).total,1381.64);
   changed.version=4;
   changed.pages[priceKey].value[1].Цена=0;
   await upload(changed);
   assert.deepEqual(await prices('owner'),[120.19,null,null]);
   assert.deepEqual(await prices('breeder'),[99.91,599.46,31.33]);
   assert.match((await ownerClient.visit('/app/product/'+b)).html,/Уточнить цену/);
   assert.equal((await basket(db,ownerClient.uid,iam)).total,721.14);
 });
 await t.test('SKU-01 · при изменении настроек после сверки повтор из старой вкладки запрещён',async()=>{
   const next={...packet,version:5};
   await inspect(admin,next);
   const {revision}=await state();
   await admin.visit(path+'/settings',{...settings,revision,high:12});
   const now=await state();
   for(const route of [check,path+'/import']){
     await admin.visit(route,{revision,snapshot:JSON.stringify(next)},409);
     assert.deepEqual(await state(),now);
   }
 });

 await t.test('AC-48-02 · город с пробелами, переопределение адресом и обязательный склад пункта',async()=>{
   const cities=JSON.stringify({'Москва':store,'Новый   Город':other});
   await admin.visit(path+'/settings',{...settings,cities});
   const status=async location=>(await catalog(db,iam,location))[0].stockLabel;
   const city='  НОВЫЙ    город ';
   assert.equal(await status({city}),'Мало');
   assert.equal(await status({city,routeWarehouse:store}),'Много');
   assert.equal(await status({city,routeWarehouse:store,pickupWarehouse:other}),'Мало');
   assert.equal(await status({city,routeWarehouse:''}),'Уточняем');
   await one("UPDATE ship_points SET warehouse=$1 WHERE point='TEST-MSK'",randomUUID());
   const protectedState=await state();
   await upload({...packet,version:5},422);
   assert.deepEqual(await state(),protectedState);
 });
});


test('SKU-01 SKU-02 · большая форма УТ и сверка 51-й фасовки за пределами предпросмотра',async t=>{
 const {one,admin,manager}=await purchase(t);
 const {owner,breeder,item,adult,kitten,can,box,store,other,packet,settings}=build();
 const {pages}=packet;
 const packs=pages.Catalog_УпаковкиЕдиницыИзмерения,prices=pages[priceKey];
 const rows=[
   {item,variant:adult,pack:box,units:6,owner:66050,breeder:59946,stock:{[store]:1,[other]:0}},
   {item,variant:kitten,pack:can,units:1,owner:null,breeder:3133,stock:{[store]:7,[other]:0}},
   {item,variant:adult,pack:can,units:1,owner:11781,breeder:9991,stock:{[store]:11,[other]:3}},
 ];
 while(rows.length<51){
   const pack=randomUUID();
   packs.value.push({...packs.value[1],Ref_Key:pack});
   for(const kind of [owner,breeder])prices.value.push({...prices.value[1],ВидЦены_Key:kind,Упаковка_Key:pack,УпаковкаЦО_Key:pack});
   rows.push({...rows[0],pack,breeder:66050,stock:{...rows[0].stock}});
 }
 for(const page of [packs,prices])page['@odata.count']=page.value.length;
 for(const [i,row] of rows.entries()){
   await one(`INSERT INTO products(name,brand,sku,pack,price,onec_ref,onec_pack,onec_units,onec_variant)
     VALUES ('Консервы','Пример',$1,'Фасовка',777.11,$2,$3,$4,$5)`,'Q-'+i,item,row.pack,row.units,row.variant);
 }
 await admin.visit('/admin/sku/settings',settings);
 const state=()=>one('SELECT revision,price_version,stock_version FROM sku_config');
 const before=await state();
 const reference={version:packet.version,day:require('../src/delivery/runs').moscowDay(),owner,breeder,rows};
 const form=()=>({revision:before.revision,snapshot:JSON.stringify(packet),control:JSON.stringify(reference)});
 assert.ok(new URLSearchParams(form()).toString().length>100*1024);
 const check='/admin/sku/check',publish='/admin/sku/import';
 const page=await admin.visit(check,form(),200);
 assert.match(page.html,/Независимая сверка пройдена.+51 фасовка.+102 цены.+102 остатка/);
 rows[50].stock[other]=1;
 for(const url of [check,publish]){
   const bad=await admin.visit(url,form(),422);
   assert.match(bad.html,/Расхождение доступного количества/);
   const large={snapshot:'x'.repeat(4*1024*1024)};
   await manager.visit(url,large,403);
   await admin.visit(url,large,413);
 }
 assert.deepEqual(await state(),before);
 rows[50].stock[other]=0;
 await admin.visit(publish,form(),303);
 assert.equal((await state()).stock_version,packet.version);
});

test('SKU-01 SKU-02 · два обезличенных файла без настройки и перезаписи каталога',async t=>{
  const {admin,manager,browser,one}=await purchase(t);
  const {packet,item,adult,kitten,box,can,owner,breeder,store,other}=build();
  const path='/admin/sku/sample';
  const rows=[
    {item,variant:adult,pack:can,units:1,owner:11781,breeder:9991,stock:{[store]:11,[other]:3}},
    {item,variant:adult,pack:box,units:6,owner:66050,breeder:59946,stock:{[store]:1,[other]:0}},
    {item,variant:kitten,pack:can,units:1,owner:null,breeder:3133,stock:{[store]:7,[other]:0}}
  ];
  const control={version:packet.version,day:require('../src/delivery/runs').moscowDay(),owner,breeder,rows};
  const form=(override={},data=packet)=>({exportData:JSON.stringify(data),statement:JSON.stringify({...control,...override})});
  const state=()=>one('SELECT *, (SELECT count(*) FROM sku_history) edits FROM sku_config');
  const before=await state();
  await manager.visit(path,form(),403);
  await (await browser('breeder')).visit(path,form(),403);
  assert.match((await admin.visit('/admin/sku')).html,/Сверить два файла УТ без импорта/);
  const ok=await admin.visit(path,form(),200);
  assert.match(ok.html,/Фасовки · 3.*Цены · 6.*Остатки · 6/s);
  assert.doesNotMatch(ok.html,new RegExp(item));
  for(const change of [{owner:breeder},{day:'2001-01-01'},{version:3},{rows:[]},{rows:[null]}, {rows:[...rows,rows[1]]}]){
    await admin.visit(path,form(change),422);
  }
  rows[0].owner=0;
  await admin.visit(path,form(),422);
  rows[0].owner=11781;
  rows[1].stock[store]=2;
  await admin.visit(path,form(),422);
  rows[1].stock[store]=1;
  const broken=structuredClone(packet);
  broken.pages[keys[0]]['@odata.count']++;
  await admin.visit(path,form({},broken),422);
  await admin.visit(path,{exportData:'{}'},422);
  await admin.visit(path,form(),200);
  assert.deepEqual(await state(),before);
});
