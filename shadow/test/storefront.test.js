'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {handle}=require('../storefront.mts');
const {catalog}=require('../view.cts');
const {build}=require('../catalog.cts');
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
  assert.match(body,/<a class="dc-photo" data-dc-link="" href="[^"]*id=2"/);
  assert.match(body,/<h2><a href="[^"]*id=2" data-dc-link="">/);
  assert.doesNotMatch(body,/Подробнее →/);
  const pane=body.split('data-item="2"')[1].split('class="dc-packs"')[0];
  const cover=pane.match(/<img [^>]+>/)[0];
  assert.match(cover,/src="\/catalog-photo\/[a-f0-9]{32}\/500\.webp"/);
  assert.match(cover,/loading="eager" fetchPriority="high"/);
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
    assert.equal(cover.includes('srcSet="'+srcset+'"'),i===0);
  }
  assert.ok(cover.includes('data-original="'+originals[0]+'"'));
  assert.doesNotMatch(cover,/invalid\.example/);
});

test('Подсказки с ценой от и интерпретацией не выдают исходные поля',()=>{
  const {go,rows}=fixture('owner');
  const {body}=go('q=клатц для кошек 10 кг','suggest');
  assert.match(body,/dc-smart/);assert.match(body,/KLATZ!/);
  assert.match(body,/400 г \/ 10 кг/);assert.match(body,/от 225 ₽/);
  assert.match(body,/Все результаты <svg /);
  assert.match(body,/dc-smart"><svg [^>]*aria-hidden="true"/);
  assert.doesNotMatch(body,/[✦✎↗]/);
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
    snapshot.products[0].features=[['Тип корма','Сухой']];
    const wet=snapshot.products[1];
    Object.assign(wet,{name:'Влажный корм',pack:'75 г',category:'wet',features:[['Тип корма','Влажный']],[role]:2300});
    Object.assign(snapshot.products[2],{name:'Наполнитель',pack:'10 л'});
    const page=catalog({snapshot,role,profile,token:'local'}).replaceAll('\u00a0',' ');
    assert.equal((page.match(/href="\/cart"/g)||[]).length,1);
    assert.equal((page.match(/href="\/favorites"/g)||[]).length,1);
    assert.match(page,/562,5 ₽\/кг/);
    assert.doesNotMatch(page,/306,67 ₽\/кг/);
    assert.doesNotMatch(page.split('data-item="3"')[1].split('</article>')[0],/₽\/кг/);
  }
});

for(const role of ['owner','breeder','manager','lead','admin']){
  test('Стоимость за кг по типу корма из XML и фактической цене фасовки · '+role,()=>{
    const {snapshot,go}=fixture(role);
    const rows=snapshot.products.map((p,i)=>({...p,category:'dry',features:[['Тип корма','Сухой']],
      name:i===0?'Рацион':'Сухой корм',xmlCatalog:{path:['Корма'],features:[
        [['Тип корма','Сухой']],[],[['Тип корма','Сухой'],['Тип корма','Влажный']]
      ][i]}}));
    require('../catalogSearch.cts').prepare(snapshot,{rows});
    const {id,sku,pack}=rows[0];
    const sale=require('../discountPrice.mts').project(snapshot,[{id:'test',name:'Скидка',percent:10,start:100,end:200,
      items:[{id,sku,pack}],roles:['owner','breeder'],channels:['shop','desk']}],role);
    for(const [catalog,unit] of [[snapshot,'562,5 ₽/кг'],[sale,'506,25 ₽/кг']]){
      for(const q of ['', 'id=1', 'id=2']){
        const {status,body}=go(q,'list',{snapshot:catalog});
        assert.equal(status,200);
        assert.equal((body.match(/dc-per-kg/g)||[]).length,1);
        assert.ok(body.split('data-item="1"')[1].split('data-item=')[0].includes(unit),role+' · '+q+' · '+unit);
      }
      assert.doesNotMatch(go('id=3','list',{snapshot:catalog}).body,/dc-per-kg/);
    }
  });
}

test('Заявитель не получает каталог с ценами и карточку товара',()=>{
  const {go}=fixture('applicant');
  for(const q of ['', 'id=1'])assert.equal(go(q).status,403);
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
  assert.equal(covers.filter(img=>img.includes('loading="eager" fetchPriority="high"')).length,2);
  assert.equal(covers.filter(img=>img.includes('loading="lazy"')).length,35);
  for(const [i,card] of body.split(/<article [^>]*data-product="\d+">/).slice(1).entries()){
    const selected=card.match(/<div class="dc-pane" data-item="\d+"\s*>[\s\S]*?(<img [^>]+>)/)[1];
    assert.match(selected,i<2?/loading="eager"/:/loading="lazy"/);
  }
  assert.match(body,/>Показать ещё</);
  const second=go('page=2').body;
  assert.equal((second.match(/data-product=/g)||[]).length,2);
  assert.equal(second.match(/loading="lazy"/g).length,2);
  assert.doesNotMatch(second,/loading="eager"|fetchPriority="high"/);
  assert.match(second,/page=1&amp;kind=breeder" rel="prev"/);
  const fallback=catalog({availability,snapshot,profile,role,token:'fake-token'});
  assert.doesNotMatch(fallback,/catalog-grid|catalogClient.js/);
  assert.equal((fallback.match(/data-product=/g)||[]).length,36);
  assert.ok(fallback.replaceAll('\u00a0',' ').includes(body.slice(body.indexOf('>')+1,-6)));
});
test('Панель возвращает только разрешённые фильтры, сохраняет выбранное значение и считает группы фасовок',()=>{
  const {snapshot,go}=fixture('owner');
  const {prepare,configure,featureKey}=require('../catalogSearch.cts');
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
  assert.ok(preview.body.includes('data-key="'+key+'" data-highlight="" open=""'));
  assert.doesNotMatch(preview.body,/dc-card|dc-grid|data-product=|fake-token|9000|onec_ref/);
  const selected=preview.body.match(/name="fx_[a-f0-9]+" value="([a-f0-9]{16})"[^>]*>\s*<span>Мелкая/)[1];
  const query=key+'='+selected;
  assert.match(go(query,'filters').body,/data-total="1"/);
  const listing=go(query).body;
  assert.ok(listing.includes('checked="" value="'+selected+'"'));
  assert.match(listing,/href="\/catalog\?kind=owner&amp;sort=popular" aria-label="Убрать фильтр Размер породы · Мелкая"/);
  assert.equal(go('kind=breeder','filters').status,403);
  assert.equal(go('','filters',{profile:null}).status,403);
  configure(snapshot,[{key,enabled:false}]);
  assert.ok(!go(query,'filters').body.includes(key));
});
test('Изменение ширины окна не запускает загрузку или замену каталога',()=>{
  const js=require('../uiAssets.mts').read('catalog');
  assert.doesNotMatch(js,/matchMedia|innerWidth|screen\.width|orientationchange|resize|X-LL-Desktop/);
});

test('В карточке покупателя сроки годности относятся к фасовке и выбранному городу, без выбора серии',()=>{
  for(const role of ['owner','breeder']){
    const {go,profile}=fixture(role),calls=[];
    const availability={expiryDates(ids,warehouse){
      calls.push([ids,warehouse]);
      return warehouse==='Краснодар'?new Map([[1,['2028-05-25','2028-06-01']],[2,['2029-02-04']]]):
        new Map([[1,['2030-01-01']]]);
    }};
    const show=(q,mode='list',extra={})=>go(q,mode,{availability,...extra}).body;
    assert.doesNotMatch(show('id=1&stock=Краснодар'),/dc-expiry/);
    Object.assign(profile,{warehouses:[{id:'Краснодар',name:'Краснодар'},{id:'СПБ',name:'Санкт-Петербург'}],
      orderWarehouse:'Краснодар'});
    for(const body of [show(''),show('q=корм','suggest'),show('id=1','filters'),show('id=999'),
      show('','list',{favoritesPage:true}),show('id=1','list',{favoritesPage:true})])
      assert.doesNotMatch(body,/dc-expiry|Сроки годности/);
    assert.deepEqual(calls,[]);
    const page=show('id=2&stock=СПБ');
    assert.deepEqual(calls,[[[1,2],'Краснодар']]);
    const blocks=page.match(/<section class="dc-expiry">.*?<\/section>/gs);
    assert.equal(blocks.length,2);
    assert.match(page,/data-item="1" hidden/);
    assert.doesNotMatch(page,/data-item="2" hidden|2030-01-01/);
    assert.match(blocks[0],/<h2>Сроки годности<\/h2>.*до 25\.05\.2028.*до 01\.06\.2028/s);
    assert.doesNotMatch(blocks[0],/2029/);
    assert.match(blocks[1],/<time dateTime="2029-02-04">до 04\.02\.2029<\/time>/);
    assert.doesNotMatch(blocks[1],/2028/);
    assert.doesNotMatch(blocks.join(''),/<(?:button|select|input|a)\b|шт\.|Краснодар|СПб|Серия/);
    profile.orderWarehouse='СПБ';
    const changed=show('id=1');
    assert.match(changed,/до 01\.01\.2030/);
    assert.doesNotMatch(changed,/<time dateTime="202[89]-/);
    assert.equal(changed.match(/dc-expiry/g).length,1);
    assert.deepEqual(calls[1],[[1,2],'СПБ']);
    assert.doesNotMatch(show('id=3'),/dc-expiry|Сроки годности/);
    assert.doesNotMatch(go('id=1').body,/dc-expiry|Сроки годности/);
  }
});

test('Сотрудник видит сроки фасовки с названиями только тех складов, где есть даты',()=>{
  const {go}=fixture('manager'),calls=[];
  const availability={expiryDates(ids,warehouse){
    calls.push([ids,warehouse]);
    return new Map([[3,warehouse==='Варшавка'?['2028-08-12']:warehouse==='СПБ'?['2029-04-14']:[]]]);
  }};
  const dates=q=>go(q,'list',{availability}).body.match(/<section class="dc-expiry">.*?<\/section>/s)?.[0];
  const block=dates('id=3');
  assert.equal(block.split('Выбрать срок годности при заказе пока нельзя.').length-1,1);
  assert.deepEqual(calls,[[[3],'Варшавка'],[[3],'Краснодар'],[[3],'СПБ']]);
  assert.match(block,/Москва.*до 12\.08\.2028.*СПб.*до 14\.04\.2029/s);
  assert.doesNotMatch(block,/Краснодар|Варшавка/);
  calls.length=0;
  const filtered=dates('id=3&stock=СПБ');
  assert.deepEqual(calls,[[[3],'СПБ']]);
  assert.match(filtered,/СПб.*до 14\.04\.2029/s);
  assert.doesNotMatch(filtered,/Москва|12\.08\.2028/);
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
      assert.match(form,/<select name="orderWarehouse" aria-label="Город заказа" required="">/);
      assert.match(form,/<option value="Краснодар" selected="">Краснодар/);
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
