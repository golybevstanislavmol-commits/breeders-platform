'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {synchronizer}=require('../sync.cts');
const {web}=require('../http.cts');
const {build,summary,mediaSample}=require('../catalog.cts');
const src='https://trade.kotmatros.ru/wa-data/public/shop/products/10/11/12/images/13/13.970.jpg';
const product={id:11,name:'Курица',brand:'Тест',pack:'85 г × 24',sku:'C-24',variant_group:1,in_stock:true,
  image:src.replace('970','400'),images:[src],cents:'123499',onec_ref:'internal',secret:'not for output'};
const make=(p=product)=>({readOnly:true,source:'db',rows:[p,{...p,id:12,sku:'C-01',pack:'85 г',cents:'9900'}],expected:2,illustrated:2});
const now=Date.now();

test('Полный срез V1 · обе роли получают одну цену каждой фасовки',()=>{
  const snap=build(make(),'db',now);
  assert.equal(snap.breederLabel,'Оптовый прайс');
  assert.equal(snap.ownerLabel,snap.breederLabel);
  for(const p of snap.products)assert.equal(p.breeder,p.owner);
  assert.equal(snap.products[0].owner,123499);
  assert.equal(snap.products[1].owner,9900);
  assert.deepEqual(mediaSample(snap),[product.image,src]);
  assert.doesNotMatch(JSON.stringify(snap),/internal|secret|not for output/);
  assert.deepEqual(summary(snap),{readOnly:true,syncedAt:new Date(now).toISOString(),stale:false,
    expected:2,products:2,illustrated:2,covers:2,galleryImages:2,galleries:0,
    groups:1,showboxProducts:0,grouped:2,packLabels:2,breeder:2,owner:2,equal:2});
  for(const bad of [{readOnly:false},{source:'other'},{expected:3},{rows:[product,product]},
    {rows:[{...product,cents:'0'}],expected:1}])assert.throws(()=>build({...make(),...bad},'db',now));
});

test('Независимое обновление · ошибка каталога не останавливает заказы, новый снимок меняет обе роли',async()=>{
  let current=make(),stamp;
  const store={bind(){},clear(){},publish(_,at){stamp=at},status(){return {count:0,syncedAt:stamp}}};
  const postgres={sourceId:()=> 'db',scan:async()=>({count:0,source:'db',readOnly:true}),
    readCatalog:async()=>current};
  const sync=synchronizer(store,{SHADOW_MODE:'mirror',SHADOW_SOURCE_URL:'internal'},{postgres});
  assert.equal(sync.catalog(),null);
  await sync.site();
  assert.equal(sync.catalog().products.length,2);
  current={...make(),expected:4};
  await sync.site();
  assert.equal(sync.status().matched,true);
  assert.equal(sync.status().readOnly,true);
  assert.equal(sync.catalog().stale,true);
  assert.equal(sync.catalog().products[0].breeder,123499);
  current=make({...product,cents:'900'});
  await sync.site();
  assert.equal(sync.catalog().stale,false);
  assert.equal(sync.catalog().products[0].owner,900);
  assert.equal(sync.catalog().products[0].breeder,900);
});

test('Только проверенный администратор открывает каталог, роль не заменяет авторизацию',async t=>{
  let valid=true,reads=0;
  const srv=web({access:{login:async(_phone,password)=>password==='fixture'?{id:1}:null,current:async()=>valid},
    catalog:()=>{
      reads++;
      return build({...make(),excluded:[{sku:'C-24',name:'Скрытая',pack:'1 кг',active:false,
        priced:false,linked:true,illustrated:false}]},'db',now);
    },status:()=>({}),store:{}});
  await new Promise(resolve=>srv.listen(0,'127.0.0.1',resolve));
  t.after(()=>{srv.close();srv.closeAllConnections()});
  const base='http://127.0.0.1:'+srv.address().port;
  const send=(path,body,cookie='')=>fetch(base+path,{redirect:'manual',headers:{origin:base,cookie},
    ...(body&&{method:'POST',body:new URLSearchParams(body)})});
  for(const kind of ['owner','breeder']){
    const dest='/catalog?kind='+kind;
    const first=await send(dest);
    assert.equal(first.status,200);
    const prompt=await first.text();
    assert.ok(prompt.includes('name="catalog" value="'+kind+'"'));
    assert.doesNotMatch(prompt,/C-24|Курица|Оптовый|котматрос|kotmatros|catalog-photo|₽/);
    const into=await send('/login',{catalog:kind,password:'fixture'});
    assert.equal(into.status,303);assert.equal(into.headers.get('location'),dest);
    const cookie=into.headers.get('set-cookie').split(';')[0];
    const before=reads;
    const page=await send(dest+'&q=C-24',null,cookie);
    assert.equal(page.status,200);
    assert.match(page.headers.get('content-security-policy'),/img-src 'self' https:\/\/trade\.kotmatros\.ru/);
    assert.match(page.headers.get('cache-control'),/no-store/);
    const body=(await page.text()).replaceAll('\u00a0',' ');
    assert.equal(reads,before+1,'Сервер строит каталог за одно чтение');
    const nonce=body.match(/<script src="\/catalogClient.js\?v=\d+" nonce="([^"]+)" defer(?:="")?>/)?.[1];
    assert.equal(body.split('src="/uiRuntime.js').length,2);
    assert.doesNotMatch(body,/catalogPage\.js|shopCityClient\.js/);
    assert.ok(nonce&&page.headers.get('content-security-policy').includes("script-src 'nonce-"+nonce+"'"));
    assert.match(page.headers.get('content-security-policy'),/connect-src 'self'/);
    assert.doesNotMatch(body,/catalog-loading|desktopCatalogClient|<noscript>|catalog-grid/);
    assert.equal(body.split('class="dc-grid"').length,2);
    assert.equal(body.split('class="dc-search"').length,2);
    assert.equal((body.match(/data-product=/g)||[]).length,1);
    assert.match(body,/1 234,99 ₽/);
    assert.doesNotMatch(body,/Оптовый прайс|Вид цены|Время московское|Каталог на/);
    assert.ok(body.includes('name="kind" value="'+kind+'"'));
    assert.match(body,/data-product="11"/);
    assert.match(body,/data-item="12" hidden/);
    const tile=body.match(/<img [^>]*loading="eager"[^>]*>/)[0];
    const prefix=tile.match(/src="(\/catalog-photo\/[0-9a-f]{32}\/)500\.webp"/)[1];
    assert.ok(tile.includes('data-original="'+src+'"'));
    assert.ok(tile.includes(prefix+'360.webp 360w'));
    assert.doesNotMatch(body,/internal|not for output/);
    const card=await (await send(dest+'&id=11',null,cookie)).text();
    assert.match(card,/dc-packs/);
    const detail=card.match(/<img [^>]*loading="eager"[^>]*>/)[0];
    assert.ok(detail.includes('src="'+prefix+'970.webp"'));
    assert.ok(detail.includes(prefix+'800.webp 800w'));
    assert.ok(detail.includes('data-original="'+src+'"'));
    assert.equal((await send('/catalog-summary',null,cookie)).status,404);
    assert.equal((await send('/catalog',{kind},cookie)).status,403);
    valid=false;
    assert.equal((await send(dest,null,cookie)).status,303);
    assert.doesNotMatch(await (await send(dest,null,cookie)).text(),/Курица/);
    valid=true;
  }
  assert.equal((await send('/catalog?kind=manager')).status,400);
  const check=(host,extra={})=>new Promise((resolve,reject)=>require('node:http').get(base+'/catalog-summary',
    {headers:{host,...extra}},res=>{let body='';res.on('data',b=>body+=b);res.once('end',()=>resolve([res.statusCode,body]))}).on('error',reject));
  const host='ll-shadow.railway.internal:8080';
  assert.equal((await check(host,{'x-forwarded-host':'other'}))[0],403);
  assert.equal((await check('localhost'))[0],403);
  const [status,body]=await check(host);
  assert.equal(status,200);
  assert.equal(JSON.parse(body).equal,2);
  assert.doesNotMatch(body,/Курица|123499|C-24|kotmatros|token|phone|password/);
  const codes={'x-catalog-skus':'c-24,Z'};
  assert.equal((await check('localhost',codes))[0],403);
  assert.equal((await check(host,{...codes,'x-forwarded-host':'other'}))[0],403);
  for(const bad of ['A%','A,,B','A,'.repeat(10)+'B','*','C-24?'])
    assert.equal((await check(host,{'x-catalog-skus':bad}))[0],400);
  assert.deepEqual(JSON.parse((await check(host,codes))[1]),[
    {visible:1,hidden:1,active:1,priced:1,linked:1,illustrated:1},
    {visible:0,hidden:0,active:0,priced:0,linked:0,illustrated:0}]);
  assert.deepEqual((await check(host,{accept:'text/uri-list'}))[1].split('\r\n'),[product.image,src]);
});
