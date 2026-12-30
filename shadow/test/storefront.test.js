'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {handle}=require('../storefront');
const {catalog}=require('../view');
const {build}=require('../catalog');
const {randomUUID}=require('node:crypto');

function fixture(role='manager',count=3){
  const rows=Array.from({length:count},(_,i)=>({
    id:i+1,sku:'T-'+(i+100),brand:'KLATZ!',name:'Сухой корм для взрослых кошек с курицей',
    variant_group:i<2?7:null,pack:i===0?'400 г':'10 кг',pet:'cat',category:'dry',
    features:[['Вкус','курица'],['Цена','9000 ₽']],barcode:String(400100+i),
    image:'https://cdn.kotmatros.ru/wa-data/public/shop/products/1/2/images/3/3.970.jpg',
    images:['https://cdn.kotmatros.ru/wa-data/public/shop/products/1/2/images/4/4.970.jpg','https://invalid.example/a.png'],
    cents:i===0?22500:198000,linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1
  }));
  const snapshot=build({source:'test',readOnly:true,expected:rows.length,rows},'test',Date.now());
  for(const p of snapshot.products.slice(1))p.owner=295000;
  const availability={stocks:new Map([[1,{Варшавка:654,Краснодар:123,СПБ:null}],[2,{Варшавка:0,Краснодар:0,СПБ:0}]])};
  const profile={role,favorites:[2],shop:{kind:role,lines:new Map(),history:[]}};
  const go=(query='',mode='list',extra={})=>handle({token:'fake-token',role,profile,snapshot,availability,mode,
    query:new URLSearchParams(query),send:(status,body)=>({status,availability,body:body?.replaceAll('\u00a0',' ')}),...extra});
  return {snapshot,rows,go,profile,role};
}

test('Адаптивный каталог показывает одну карточку на группу, все фасовки и реальные остатки, без клиентских действий сотрудника',()=>{
  const {go,rows}=fixture();
  const {status,body}=go('q=сухой корм для кошек 10 кг');
  assert.equal(status,200);
  assert.match(body,/Подобрали фильтры по запросу/);
  assert.match(body,/Искать только по словам/);
  assert.doesNotMatch(body.replace(/<dialog[^>]*id="catalog-filters"[\s\S]*?<\/dialog>/,''),/2 товара|<h1>Каталог|Подробнее →/);
  assert.equal((body.match(/class="dc-view-toggle"/g)||[]).length,2);
  assert.match(body,/data-view="grid" aria-pressed="true"/);
  assert.match(body,/data-view="list" aria-pressed="false"/);
  assert.equal((body.match(/data-product=/g)||[]).length,2);
  assert.doesNotMatch(body,/data-item="1"|654 шт\./);
  const sku=go('q=T-101').body;
  assert.match(sku,/data-pack="1" aria-pressed="false"/);assert.match(sku,/data-pack="2" aria-pressed="true"/);
  assert.match(body,/data-image="\/catalog-photo\/[0-9a-f]{32}\/500\.webp"/);
  assert.ok(body.includes('data-original="'+rows[1].image+'"'));
  assert.doesNotMatch(body,/(?:src|srcset|data-image)="https?:/);
  assert.match(body,/Под обеспечение/);assert.match(sku,/654 шт\./);
  assert.match(body,/1 980 ₽/);assert.match(body,/href="[^"]*[?;]id=2"/);
  assert.doesNotMatch(body,/2 950 ₽|invalid\.example|9000|fake-token|action="\/(?:cart|profile)/);
  assert.ok(!body.includes(rows[1].onec_ref));
  assert.match(body,/Поиск по брендам/);assert.match(body,/Вес от/);
  for(const key of ['category','brand','pet','age','taste','pack'])assert.ok(body.includes('data-key="'+key+'"'));
  assert.match(go('q=T-101').body,/data-product="2"/);
  assert.match(go('q=400101').body,/data-product="2"/);
});

test('Плитки показывают полное название и наборы WebP для каждого снимка выбранной фасовки',()=>{
  const {go,rows,snapshot}=fixture('breeder');
  const title='Корм сухой полнорационный для взрослых кошек с чувствительным пищеварением с индейкой, курицей и тыквой';
  snapshot.products[1].name=title;
  const {body}=go('q=T-101');
  assert.ok(body.includes('<b>KLATZ!</b> '+title+'</a></h2>'));
  assert.match(body,/<a class="dc-photo" data-dc-link href="[^"]*id=2"/);
  assert.match(body,/<h2><a href="[^"]*id=2" data-dc-link>/);
  assert.doesNotMatch(body,/Подробнее →/);
  const pane=body.split('data-item="2"')[1].split('class="dc-packs"')[0];
  const cover=pane.match(/<img [^>]+>/)[0];
  assert.match(cover,/src="\/catalog-photo\/[a-f0-9]{32}\/500\.webp"/);
  assert.match(cover,/loading="eager" fetchpriority="high"/);
  assert.match(cover,/sizes="[^"]*46vw, 240px"/);
  assert.match(cover,/draggable="false"/);
  const dots=pane.match(/<button [^>]*data-image="[^>]+>/g);
  assert.equal(dots.length,2);
  const originals=[rows[1].image,rows[1].images[0]];
  for(const [i,dot] of dots.entries()){
    const prefix=dot.match(/data-image="(\/catalog-photo\/[a-f0-9]{32}\/)500\.webp"/)[1];
    const srcset=[160,360,500].map(w=>prefix+w+'.webp '+w+'w').join(', ');
    assert.ok(dot.includes('data-srcset="'+srcset+'"'));
    assert.ok(dot.includes('data-original="'+originals[i]+'"'));
    assert.ok(dot.includes('aria-pressed="'+(i===0)+'"'));
    assert.equal(cover.includes('src="'+prefix+'500.webp"'),i===0);
    assert.equal(cover.includes('srcset="'+srcset+'"'),i===0);
  }
  assert.ok(cover.includes('data-original="'+originals[0]+'"'));
  assert.doesNotMatch(cover,/invalid\.example/);
});

test('Подсказки с ценой от и интерпретацией не выдают исходные поля',()=>{
  const {go,rows}=fixture('owner');
  const {body}=go('q=клатц для кошек 10 кг','suggest');
  assert.match(body,/dc-smart/);assert.match(body,/KLATZ!/);
  assert.match(body,/400 г \/ 10 кг/);assert.match(body,/от 225 ₽/);
  assert.match(body,/Все результаты →/);
  assert.match(body,/href="[^"]*[;?]id=[12]"[^>]*dc-option-product/);
  assert.match(body,/<img src="\/catalog-photo\/[a-f0-9]{32}\/160\.webp"/);
  assert.ok(body.includes('data-original="'+rows[1].image+'"'));
  assert.doesNotMatch(body,/fake-token|1 980|invalid\.example|onec_ref/);
  assert.ok(!body.includes(rows[0].onec_pack));
  assert.doesNotMatch(go('q=к','suggest').body,/role="option"/);
});

test('Цена роли, доступ к избранному и корзине, просмотр и просроченные данные',()=>{
  for(const role of ['owner','breeder']){
    const {go,snapshot,profile}=fixture(role);
    assert.equal(go('kind='+(role==='owner'?'breeder':'owner')).status,403);
    assert.equal(go('','list',{profile:{role:'manager'}}).status,403);
    assert.equal(go('','unknown').status,400);
    assert.equal(go('','list',{snapshot:null}).status,503);
    const {body}=go('id=2');
    assert.match(body,role==='owner'?/2 950 ₽/:/1 980 ₽/);
    assert.match(body,/value="favorite" aria-pressed="true"/);
    assert.match(body,/action="\/cart\/add"/);
    assert.doesNotMatch(body,/9000 ₽/);
    assert.doesNotMatch(go('','list',{readOnly:true}).body,/action="\/(?:cart|profile)/);
    const page=catalog({snapshot,role,profile,token:'fake-token',readOnly:true,query:new URLSearchParams('id=2')});
    assert.match(page,/class="dc-panel dc-card dc-detail"/);
    assert.doesNotMatch(page,/action="\/(?:cart|profile)|Купить снова|desktopCatalogClient|catalog-detail/);
    profile.shop.lines.set(2,{...snapshot.products[1],qty:2,unit:snapshot.products[1][role]});
    assert.match(go().body,/value="less"/);
    assert.match(go().body,/class="ll-cart-count">2</);
    snapshot.stale=true;
    assert.doesNotMatch(go().body,/action="\/(?:cart|profile)/);
  }
});

test('Город, поиск и переходы покупателя находятся в одной шапке страницы и обновляемого фрагмента',()=>{
  for(const role of ['owner','breeder']){
    const {go,snapshot,profile}=fixture(role);
    Object.assign(profile,{orderWarehouse:'Варшавка',warehouses:[{id:'Варшавка',name:'Москва'}]});
    profile.shop.lines.set(2,{...snapshot.products[1],qty:3,unit:snapshot.products[1][role]});
    for(const page of [catalog({snapshot,role,profile,token:'local'}),go('q=T-101').body]){
      assert.equal((page.match(/<header /g)||[]).length,1);
      const header=page.match(/<header [^>]*>.*?<\/header>/s)[0];
      for(const marker of ['class="dc-search"','class="shop-city"','class="ll-nav"','href="/favorites"','href="/cart"']){
        assert.equal(page.split(marker).length,2);
        assert.ok(header.includes(marker));
      }
      assert.match(header,/class="ll-cart-count">3</);
    }
  }
});

test('В каталоге, избранном и на странице товара нет служебных подписей о ценах и времени',()=>{
  for(const role of ['owner','breeder']){
    const {snapshot,profile}=fixture(role);
    for(const options of [{},{favoritesPage:true},{query:new URLSearchParams('id=2&from=favorites')}]){
      const page=catalog({snapshot,role,profile,token:'local',...options});
      assert.doesNotMatch(page,/dc-updated|Оптовый прайс|Вид цены|Время московское|Каталог на|ll-foot/);
      assert.equal((page.match(/href="\/favorites"/g)||[]).length,1);
      assert.match(page,/class="dc-cost"/);
    }
  }
});

test('Один переход в корзину и избранное, стоимость за килограмм только при однозначном весе',()=>{
  for(const role of ['owner','breeder']){
    const {snapshot,profile}=fixture(role);
    const wet=snapshot.products[1];
    Object.assign(wet,{name:'Влажный корм',pack:'75 г',category:'wet',[role]:2300});
    Object.assign(snapshot.products[2],{name:'Наполнитель',pack:'10 л'});
    const page=catalog({snapshot,role,profile,token:'local'}).replaceAll('\u00a0',' ');
    assert.equal((page.match(/href="\/cart"/g)||[]).length,1);
    assert.equal((page.match(/href="\/favorites"/g)||[]).length,1);
    assert.match(page,/306,67 ₽\/кг/);
    assert.doesNotMatch(page.split('data-item="3"')[1].split('</article>')[0],/₽\/кг/);
  }
});

test('Длинный список отдаётся по 36 карточек. Служебные данные и код из источника не попадают в HTML',()=>{
  const {go,snapshot,profile,role}=fixture('lead',39);
  snapshot.products[0].name='<script>alert(1)</script>';
  const {body,availability}=go();
  assert.match(body,/&lt;script&gt;/);
  assert.doesNotMatch(body,/<script|invalid\.example|onec_/);
  assert.equal((body.match(/data-product=/g)||[]).length,36);
  const covers=body.match(/<img [^>]*src="\/catalog-photo\/[^>]*>/g);
  assert.equal(covers.length,37); // 36 карточек и скрытая фасовка первой.
  assert.equal(covers.filter(img=>img.includes('loading="eager" fetchpriority="high"')).length,2);
  assert.equal(covers.filter(img=>img.includes('loading="lazy"')).length,35);
  for(const [i,card] of body.split(/<article [^>]*data-product="\d+">/).slice(1).entries()){
    const selected=card.match(/<div class="dc-pane" data-item="\d+"\s*>[\s\S]*?(<img [^>]+>)/)[1];
    assert.match(selected,i<2?/loading="eager"/:/loading="lazy"/);
  }
  assert.match(body,/>Показать ещё</);
  const second=go('page=2').body;
  assert.equal((second.match(/data-product=/g)||[]).length,2);
  assert.equal(second.match(/loading="lazy"/g).length,2);
  assert.doesNotMatch(second,/loading="eager"|fetchpriority="high"/);
  assert.match(second,/page=1&amp;kind=breeder" rel="prev"/);
  const fallback=catalog({availability,snapshot,profile,role,token:'fake-token'});
  assert.doesNotMatch(fallback,/catalog-grid|catalogClient.js/);
  assert.equal((fallback.match(/data-product=/g)||[]).length,36);
  assert.ok(fallback.replaceAll('\u00a0',' ').includes(body.slice(body.indexOf('>')+1,-6)));
});
test('Панель возвращает только разрешённые фильтры, сохраняет выбранное значение и считает группы фасовок',()=>{
  const {snapshot,go}=fixture('owner');
  const {prepare,configure,featureKey}=require('../catalogSearch');
  for(const p of snapshot.products)p.features.push(['Размер породы',p.id===3?'Крупная':'Мелкая']);
  prepare(snapshot);
  const key=featureKey('Размер породы');
  configure(snapshot,[{key,enabled:true,highlight:true}]);
  const preview=go('','filters');
  assert.equal(preview.status,200);
  assert.match(preview.body,/data-dc-fragment="filters"/);
  assert.match(preview.body,/data-total="2"/);
  assert.match(preview.body,/Показать 2 товара</);
  assert.match(go('q=неттакогоартикула','filters').body,/Показать 0 товаров</);
  assert.ok(preview.body.includes('data-key="'+key+'" data-highlight open'));
  assert.doesNotMatch(preview.body,/dc-card|dc-grid|data-product=|fake-token|9000|onec_ref/);
  const selected=preview.body.match(/name="fx_[a-f0-9]+" value="([a-f0-9]{16})"[^>]*>\s*<span>Мелкая/)[1];
  const query=key+'='+selected;
  assert.match(go(query,'filters').body,/data-total="1"/);
  const listing=go(query).body;
  assert.ok(listing.includes('value="'+selected+'" checked'));
  assert.match(listing,/href="\/catalog\?kind=owner&amp;sort=popular" aria-label="Убрать фильтр Размер породы · Мелкая"/);
  assert.equal(go('kind=breeder','filters').status,403);
  assert.equal(go('','filters',{profile:null}).status,403);
  configure(snapshot,[{key,enabled:false}]);
  assert.ok(!go(query,'filters').body.includes(key));
});
test('Изменение ширины окна не запускает загрузку или замену каталога',()=>{
  const js=require('node:fs').readFileSync(require.resolve('../catalogClient'),'utf8');
  assert.doesNotMatch(js,/matchMedia|innerWidth|screen\.width|orientationchange|resize|X-LL-Desktop/);
});

test('Заводчик и владелец видят остатки только своего города в каталоге, карточке и подсказках',()=>{
  const warehouses=[{id:'Варшавка',name:'Москва'},{id:'Краснодар',name:'Краснодар'},{id:'СПБ',name:'Санкт-Петербург'}];
  for(const role of ['owner','breeder']){
    const {go,profile}=fixture(role);
    Object.assign(profile,{token:'fake-token',warehouses,orderWarehouse:'Краснодар'});
    const query='q=корм&brand=KLATZ%21&brand=Лига&page=3&stock=Варшавка&sort=cheap';
    for(const path of [query,query+'&id=1']){
      const {body}=go(path);
      const form=body.match(/<form class="shop-city"[^>]*>(.*?)<\/form>/s)[1];
      assert.match(form,/<select name="orderWarehouse" aria-label="Город заказа" required>/);
      assert.match(form,/<option value="Краснодар" selected>Краснодар/);
      assert.equal(form.match(/<option\b/g)?.length,warehouses.length);
      assert.doesNotMatch(form,/<button|Применить/);
      const back=new URL(form.match(/name="returnTo" value="([^"]+)"/)[1].replaceAll('&amp;','&'),'https://example.test');
      assert.equal(back.pathname,'/catalog');
      assert.deepEqual(back.searchParams.getAll('brand'),['KLATZ!','Лига']);
      assert.equal(back.searchParams.get('q'),'корм');
      assert.equal(back.searchParams.get('sort'),'cheap');
      assert.equal(back.searchParams.get('kind'),role);
      assert.equal(back.searchParams.get('id'),path===query?null:'1');
      assert.ok(!back.searchParams.has('page')&&!back.searchParams.has('stock'));
      assert.match(body,/<dt>Краснодар<\/dt><dd class="dc-in">123 шт\./);
      assert.match(body,/class="dc-supply">Под обеспечение/);
      assert.doesNotMatch(body,/<dt>Москва|<dt>СПб|654 шт\.|Остатки по складам/);
      assert.doesNotMatch(body.replace(form,''),/value="Варшавка"/);
    }
    const hints=go('q=клатц','suggest').body;
    assert.match(hints,/Товары · Краснодар/);
    assert.match(hints,/400 г · 123 шт\./);
    assert.match(hints,/10 кг · Под обеспечение/);
    assert.doesNotMatch(hints,/654 шт\.|fake-token|shop-city/);
    profile.orderWarehouse='СПБ';
    const missing=go('stock=unknown&id=1').body;
    assert.match(missing,/<dt>Санкт-Петербург<\/dt><dd class=""><span aria-label="Нет данных">—/);
    assert.match(missing,/Наличие уточняется/);
    assert.doesNotMatch(missing,/123 шт\.|654 шт\./);
    assert.doesNotMatch(go('stock=yes').body,/data-product=/);
    assert.match(go('stock=no').body,/data-product="2"/);
    assert.match(go('stock=unknown','list',{availability:null}).body,/data-product="1"/);
  }
  const {go,profile}=fixture('manager');
  Object.assign(profile,{warehouses,orderWarehouse:'Краснодар'});
  const {body}=go('stock=Варшавка');
  assert.doesNotMatch(body,/shop-city/);
  assert.match(body,/654 шт\./);
  assert.match(body,/123 шт\./);
});
