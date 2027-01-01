'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {catalog}=require('../view.cts');
const base='https://cdn.kotmatros.ru/wa-data/public/shop/products/17/67/106717/images/';
const a=base+'123/123.970.jpg',b=base+'456/456.970.jpg',c=base+'789/789.970.jpg';
const sample={id:11,brand:'Лига',name:'Корм с индейкой',pack:'10 кг',sku:'A-201',barcode:'123450001',
  pet:'dog',category:'dry',in_stock:true,description:'Только для собак',features:[['Возраст','Щенки']],
  variant_group:7,cover:a,photos:[a,b],breeder:123456,owner:245678};
const rows=[sample,
  {...sample,id:12,pack:'15 кг',sku:'A-202',barcode:'123450002',cover:c,photos:[c],owner:null,breeder:200000},
  {...sample,id:13,variant_group:null,pack:'1 кг',sku:'B-300',barcode:'123450003',brand:'Сад',
    pet:'cat',category:'wet',name:'Лосось',features:[],description:'',in_stock:false,
    cover:null,photos:[],breeder:7500,owner:9500}];
const snapshot={at:'2026-12-28T00:00:00Z',products:rows,priceState:'ready',ownerLabel:'Розничная',pricesAt:'2026-12-28T02:00:00Z'};
const view=(search='',data=snapshot,availability)=>catalog({snapshot:data,availability,token:'csrf-test',query:new URLSearchParams(search)}).replaceAll('\u00a0',' ');
const shown=html=>Array.from(html.matchAll(/data-product="(\d+)"/g),m=>Number(m[1]));

const pane=(html,id)=>html.split('data-item="'+id+'"')[1].split('data-item=')[0].split('class="dc-packs"')[0];
test('Вид цены сохраняется при поиске, смене фасовки и снимка',()=>{
  const breeder=view();
  assert.deepEqual(shown(breeder),[11,13]);
  assert.match(breeder,/data-pack="12" aria-pressed="false"/);
  assert.match(breeder,/1 234,56 ₽/);
  assert.doesNotMatch(breeder,/2 456,78 ₽|Розничная/);
  const owner=view('kind=owner&q=A-201&id=11&pic=2');
  assert.match(owner,/2 456,78 ₽/);
  assert.doesNotMatch(owner,/1 234,56 ₽|2 000 ₽/);
  assert.doesNotMatch(owner,/Розничная|Время московское|Каталог на|Цены на/);
  assert.ok(owner.includes('href="/catalog?kind=breeder&amp;q=A-201&amp;id=11&amp;pic=2"'));
  assert.ok(owner.includes('href="/catalog?kind=owner&amp;q=A-201&amp;id=12"'));
  const main=pane(owner,11).match(/<img [^>]+>/)[0];
  const prefix=main.match(/src="(\/catalog-photo\/[0-9a-f]{32}\/)970\.webp"/)[1];
  const srcset=[360,500,800,970].map(w=>prefix+w+'.webp '+w+'w').join(', ');
  assert.ok(main.includes('srcSet="'+srcset+'"'));
  assert.ok(main.includes('data-original="'+b+'" alt="Лига · Корм с индейкой · 10 кг"'));
  assert.match(main,/loading="eager" fetchPriority="high"/);
  assert.match(pane(owner,12),/loading="lazy"/);
  assert.equal(owner.match(/loading="eager"/g).length,1);
  assert.equal(owner.match(/loading="lazy"/g).length,1);
  assert.doesNotMatch(owner,/src="\/catalog-photo\/[0-9a-f]{32}\/160\.webp"/);
  const dot=pane(owner,11).match(/<a [^>]*aria-label="Фото 2">/)[0];
  assert.ok(dot.includes('data-image="'+prefix+'970.webp"'));
  assert.ok(dot.includes('data-srcset="'+srcset+'"'));
  assert.ok(dot.includes('data-original="'+b+'" aria-pressed="true"'));
  assert.doesNotMatch(owner,/<img [^>]*src="https?:/);
  assert.equal(owner.match(/<img [^>]*src="\/catalog-photo\//g).length,2);
  assert.equal(owner.match(/<img [^>]*referrerPolicy="no-referrer"/gi).length,2);
  const changed=view('kind=owner&id=12&pic=2');
  assert.match(changed,/Уточнить цену/);
  assert.match(changed,/data-item="11" hidden/);
  assert.doesNotMatch(pane(changed,12),/₽|123\.970|456\.970/);
  assert.match(changed,/data-pack="12" aria-pressed="true"/);
  const switched=pane(changed,12).match(/<img [^>]+>/)[0];
  assert.ok(switched.includes('data-original="'+c+'"'));
  assert.match(switched,/src="\/catalog-photo\/[0-9a-f]{32}\/970\.webp"/);
  assert.match(switched,/loading="eager"/);
  assert.ok(!switched.includes(prefix));
  assert.match(view('id=234'),/больше недоступна/);
});

test('Поиск по артикулу, штрихкоду, признакам, составные фильтры и сортировка без цены',()=>{
  assert.deepEqual(shown(view('q=a-201')),[11]);
  assert.deepEqual(shown(view('q=123450002')),[12]);
  assert.deepEqual(shown(view('q=щенки+15кг+индейкой')),[12]);
  assert.deepEqual(shown(view('kind=owner&price=no&photo=yes&category=dry&pet=dog&stock=yes&brand=Лига')),[12]);
  assert.deepEqual(shown(view('kind=breeder&price=no')),[]);
  assert.deepEqual(shown(view('kind=owner&sort=asc',{...snapshot,products:rows.map(p=>({...p,in_stock:true}))})),[13,11]);
  assert.deepEqual(shown(view('kind=owner&sort=desc',{...snapshot,products:rows.map(p=>({...p,in_stock:true}))})),[11,13]);
  assert.deepEqual(shown(view('photo=no&stock=no')),[13]);
  assert.match(view('q=zzz&kind=owner'),/href="\/catalog\?kind=owner">Сбросить/);
  assert.deepEqual(shown(view('price=no&kind=owner')),[12]);
  assert.equal(rows[0],sample);
});

test('Все позиции доступны по страницам, фильтры и роль остаются в ссылках',()=>{
  const data={...snapshot,products:Array.from({length:73},(_,i)=>({...sample,id:i+1,variant_group:null}))};
  const first=view('kind=owner&q=A&pet=dog',data);
  assert.equal(shown(first).length,36);
  assert.match(first,/rel="next" href="\/catalog\?kind=owner&amp;q=A&amp;pet=dog&amp;page=2"/);
  const last=view('kind=owner&page=333',data);
  assert.deepEqual(shown(last),[73]);
  assert.match(last,/rel="prev"/);
  assert.doesNotMatch(last,/rel="next"/);
  assert.deepEqual(shown(view('page=-1',data)),shown(first));
});

test('Задержка источника, пустой снимок и незаданный вид цены отражаются явно',()=>{
  assert.match(view('',null),/Загружаем каталог/);
  assert.match(view('',{...snapshot,products:[]}),/Активных товаров пока нет/);
  const state={...snapshot,ownerLabel:null,pricesAt:null,products:[{...sample,owner:null}]};
  const none=view('kind=owner',{...snapshot,priceState:'unassigned'});
  assert.match(none,/не выбран вид цены/);
  assert.match(none,/Уточнить цену/);
  assert.doesNotMatch(none,/\d\s*₽|Розничная/);
  assert.match(view('kind=owner',{...state,priceState:'waiting'}),/Загружаем цены/);
  const old=view('kind=owner',{...state,stale:true,priceState:'error'});
  assert.match(old,/последняя доступная копия/);
  assert.match(old,/Цены для владельца не обновились/);
});

test('Текст и ссылки безопасны, заметки о чужой цене и сторонние фото не отображаются',()=>{
  const payload='"><script>alert(1)</script>';
  const data={...snapshot,ownerLabel:payload,products:[{...sample,name:payload+' · Цена 5555',brand:payload,category:payload,
    description:payload+'\nЦена оптом 5555',features:[['Прайс','5555'],['Состав',payload]],
    cover:'javascript:alert(1)',photos:['https://not-a-cdn.invalid/photo.png']}]};
  for(const out of [view({q:payload,kind:'owner'},data),view('id=11&kind=owner',data)]){
    assert.match(out,/&lt;script&gt;/);
    assert.doesNotMatch(out,/<script|<style|javascript:|not-a-cdn|5555|1 234,56 ₽/i);
    assert.doesNotMatch(out,/href="[^"]*csrf-test/);
    assert.match(out,/Нет фото/);
  }
});

test('Исключённая позиция поясняется только по полному артикулу и не влияет на выдачу',()=>{
  const item={sku:'X-019',brand:'Сад',pack:'2 кг',name:'Корм <тест>',active:false,priced:false,linked:false,illustrated:true};
  const data={...snapshot,excluded:[item,{...item,sku:'A-201',active:true,priced:true}]};
  for(const q of ['','q=x-01','q=Корм','q=X-019+2','q=X-19','id=11&q=X-019']){
    assert.doesNotMatch(view(q,data),/dc-excluded|&lt;тест&gt;/);
  }
  assert.doesNotMatch(view('q=X-019'),/полный артикул|dc-excluded/);
  const html=view('q=+x-019+&kind=owner',data);
  assert.deepEqual(shown(html),[]);
  assert.doesNotMatch(html,/<strong>0 товаров</);
  assert.match(html,/Арт. X-019 · Сад · Корм &lt;тест&gt; · 2 кг/);
  assert.match(html,/Товар снят с продажи. Цена не указана. Нет связи с 1С/);
  assert.doesNotMatch(html,/ничего не найдено|\d\s*₽/);
  const both=view('q=A-201',data);
  assert.deepEqual(shown(both),[11]);
  assert.doesNotMatch(both,/<strong>1 товар</);
  assert.match(both,/Нет связи с 1С/);
  assert.doesNotMatch(both,/снят с продажи|Цена не указана/);
});

const availability={at:'2026-12-29T03:17:00Z',stocks:new Map([
  [11,{Варшавка:0,СПБ:null,internal:'private-value'}],
  [12,{Варшавка:0,Краснодар:0,СПБ:0}],
  [13,{Варшавка:42,СПБ:0}],
  [999,{Варшавка:12345678}]
])};

test('Шоубокс · только полные группы по выбранному складу, без округления и выдуманного остатка',()=>{
  const {stockQuantity}=require('../catalogView.mts');
  assert.deepEqual(stockQuantity(1153,24),{quantity:'1\u00a0153 шт.',available:true,box:{quantity:'48 шоубоксов',available:true}});
  assert.deepEqual(stockQuantity(23,24).box,{quantity:'0 шоубоксов',available:false});
  assert.deepEqual(stockQuantity(null,24),{quantity:null,available:false});
  assert.equal(stockQuantity(0,24).box.quantity,'0 шоубоксов');
  assert.equal(stockQuantity(24,24).box.quantity,'1 шоубокс');
  assert.equal(stockQuantity(48,24).box.quantity,'2 шоубокса');
  assert.equal(stockQuantity(264,24).box.quantity,'11 шоубоксов');
  assert.equal(stockQuantity(1153).box,undefined);
  const data={...snapshot,products:[{...rows[2],boxSize:24}]};
  for(const role of ['admin','lead','manager']){
    const html=catalog({snapshot:data,availability,role,profile:{role},token:'test',query:new URLSearchParams('id=13')});
    assert.match(html,/<dt>Москва<\/dt>\s*<dd class="dc-in">42 шт\.<\/dd>/);
    assert.match(html,/<dt>СПб<\/dt>\s*<dd[^>]*>0 шт\.<\/dd>/);
    assert.doesNotMatch(html,/data-unit=|шоубокс/iu);
  }
});

test('Остаток города берётся из собственной строки склада, без замены общим наличием',()=>{
  const {balanceFor}=require('../catalogView.mts');
  const {stocks}=availability;
  assert.deepEqual(balanceFor(stocks,rows[2],'Варшавка'),{state:'yes',count:42});
  assert.deepEqual(balanceFor(stocks,rows[2],'СПБ'),{state:'no',count:0});
  const unknown={state:'unknown',count:null};
  assert.deepEqual(balanceFor(stocks,rows[2],'Краснодар'),unknown);
  assert.deepEqual(balanceFor(stocks,rows[0],'internal'),unknown);
  assert.deepEqual(balanceFor(null,rows[0],'Варшавка'),unknown);
  assert.deepEqual(balanceFor(null,rows[2],'Варшавка'),unknown);
  for(const row of [Object.create({СПБ:7}),{СПБ:'7'},{СПБ:-1},{СПБ:0.1},{СПБ:null}]){
    assert.deepEqual(balanceFor(new Map([[11,row]]),sample,'СПБ'),unknown);
  }
});

test('Остатки города берутся из отдельного снимка без вывода служебной строки, цена зависит от роли',()=>{
  for(const kind of ['breeder','owner']){
    const page=stock=>view({kind,stock},snapshot,availability);
    const all=page('');
    assert.deepEqual(shown(all),[11,13]);
    assert.doesNotMatch(all,/Остатки на|Прочерк означает|Время московское|Каталог на/);
    assert.doesNotMatch(all,/private-value|12 345 678|12345678/);
    assert.equal(all.match(/class="dc-stock"/g).length,3);
    assert.match(all,kind==='breeder'?/1 234,56 ₽/:/2 456,78 ₽/);
    assert.doesNotMatch(all,kind==='breeder'?/2 456,78 ₽/:/1 234,56 ₽/);
    assert.deepEqual(shown(page('yes')),[13]);
    assert.deepEqual(shown(page('no')),[12]);
    assert.deepEqual(shown(page('unknown')),[11]);
    assert.deepEqual(shown(page('Варшавка')),[13]);
    assert.deepEqual(shown(page('СПБ')),[]);
    assert.deepEqual(shown(page('Краснодар')),[]);
    const detail=view({kind,id:13},snapshot,availability);
    assert.match(detail,/<dt>Москва<\/dt>\s*<dd class="dc-in">42 шт\.<\/dd>/);
    assert.match(detail,/<dt>Краснодар<\/dt>\s*<dd[^>]*><span aria-label="Нет данных">—<\/span>/);
    assert.match(detail,/<dt>СПб<\/dt>\s*<dd[^>]*>0 шт\.<\/dd>/);
  }
});

test('У каждой фасовки свой остаток, при смене сохраняются роль и складской фильтр',()=>{
  const refreshed={...availability,stocks:new Map([[11,{Краснодар:7700}],[12,{СПБ:1}]])};
  const first=view('kind=owner&id=11&stock=Краснодар',snapshot,refreshed);
  assert.match(first,/7 700 шт\./);
  assert.match(first,/data-item="12" hidden/);
  assert.doesNotMatch(pane(first,11),/>1 шт\./);
  assert.ok(first.includes('href="/catalog?kind=owner&amp;stock='+encodeURIComponent('Краснодар')+'&amp;id=12"'));
  const second=view('kind=owner&id=12',snapshot,refreshed);
  assert.match(second,/>1 шт\./);
  assert.match(second,/data-item="11" hidden/);
  assert.doesNotMatch(pane(second,12),/7 700 шт\./);
  assert.deepEqual(shown(view('stock=Краснодар',snapshot,refreshed)),[11]);
  assert.deepEqual(shown(view('stock=СПБ',snapshot,refreshed)),[12]);
  assert.deepEqual(shown(view('stock=unknown',snapshot,refreshed)),[13]);
});

test('Пропуски и недостоверные значения не становятся нулём или признаком наличия',()=>{
  const partial={...availability,stocks:new Map([
    [11,null],[12,Object.create({СПБ:5})],[13,{Краснодар:-1,Варшавка:1.2,СПБ:'3'}]
  ])};
  const unknown=view('stock=unknown',snapshot,partial);
  assert.deepEqual(shown(unknown),[11,13]);
  assert.doesNotMatch(unknown,/\d шт\./);
  assert.deepEqual(shown(view('stock=no',snapshot,partial)),[]);
  assert.deepEqual(shown(view('stock=yes',snapshot,partial)),[]);
  assert.deepEqual(shown(view('stock=yes')),[11]);
  assert.deepEqual(shown(view('stock=no')),[13]);
  assert.deepEqual(shown(view('stock=unknown')),[11,13]);
  assert.doesNotMatch(view(),/Остатки на|catalog-balances|В наличии · Москва|value="unknown"/);
});

test('Под обеспечение видно на нулевом остатке в фильтре, карточке и выдаче, отдельно от неизвестного наличия',()=>{
  const page=view('stock=no',snapshot,availability);
  assert.match(page,/value="no" selected="">Под обеспечение/);
  assert.deepEqual(shown(page),[12]);
  assert.match(page,/class="dc-supply">Под обеспечение/);
  assert.match(view('id=12',snapshot,availability),/class="dc-supply">Под обеспечение/);
  const incomplete=view('id=11',snapshot,availability);
  assert.match(incomplete,/Наличие уточняется/);
  assert.doesNotMatch(pane(incomplete,11),/Под обеспечение/);
});

test('Количество зависит от профиля покупателя, повтор доступен из истории без кнопки в каталоге',()=>{
  for(const role of ['breeder','owner']){
    const alt=role==='owner'?'breeder':'owner';
    const product={...sample,linked:true};
    const preview={...snapshot,products:[product]};
    const item={...product,qty:2,unit:product[role]};
    const profile={role,shop:{kind:role,lines:new Map([[item.id,item]]),
      history:[{number:5,total:item.unit*2,repeatKey:'for-this-shopper',items:[item]}]}};
    const body=catalog({snapshot:preview,role,profile,token:"fixed",query:new URLSearchParams({kind:alt})});
    assert.doesNotMatch(body,/Купить снова|for-this-shopper|dc-repeat/);
    assert.match(body,/href="\/purchases"/);
    assert.match(body,/class="ll-cart-count">2</);
    assert.match(body,/value="less"/);
    assert.doesNotMatch(body,/catalog-roles/);
    assert.ok(!body.includes('kind='+alt));
    const other=catalog({snapshot:preview,role:alt,profile,query:new URLSearchParams({kind:role})});
    assert.doesNotMatch(other,/Купить снова|for-this-shopper|ll-cart-count">2|catalog-roles/);
  }
});

test('Избранное доступно в карточке привязанной фасовки только покупателю',()=>{
  const item={...sample,linked:true};
  const page=(role,favorites,p=item)=>catalog({role,profile:{role,favorites},snapshot:{...snapshot,products:[p]},token:'session-token',query:new URLSearchParams('id=11')});
  for(const [role,saved,title] of [['breeder',false,'В избранное'],['owner',true,'Удалить из избранного']]){
    const html=page(role,saved?[11]:[]);
    const buttons=html.match(/<button [^>]*value="favorite"[^>]*>/g)||[];
    assert.equal(buttons.length,1);
    const button=buttons[0];
    assert.match(button,/ name="action"/);
    assert.ok(button.includes(' aria-pressed="'+saved+'"'));
    assert.ok(button.includes(' title="'+title+'"'));
    assert.ok(button.includes(' aria-label="'+title+' · '+item.sku+'"'));
  }
  assert.doesNotMatch(page('manager',[]),/value="favorite"/);
  assert.doesNotMatch(page('owner',[],sample),/value="favorite"/);
  assert.doesNotMatch(page('breeder',[],{...item,breeder:null}),/value="favorite"/);
});
