'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {catalog}=require('../view');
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
const view=(search='',data=snapshot)=>catalog({snapshot:data,token:'csrf-test',query:new URLSearchParams(search)}).replaceAll('\u00a0',' ');
const shown=html=>Array.from(html.matchAll(/class="catalog-card" data-id="(\d+)"/g),m=>Number(m[1]));

test('Вид цены сохраняется при поиске, смене фасовки и снимка',()=>{
  const breeder=view();
  assert.deepEqual(shown(breeder),[11,12,13]);
  assert.match(breeder,/1 234,56 ₽/);
  assert.doesNotMatch(breeder,/2 456,78 ₽|Розничная/);
  const owner=view('kind=owner&q=A-201&id=11&pic=2');
  assert.match(owner,/2 456,78 ₽/);
  assert.doesNotMatch(owner,/1 234,56 ₽|2 000 ₽/);
  assert.match(owner,/Розничная/);
  assert.ok(owner.includes('href="/catalog?kind=breeder&amp;q=A-201&amp;id=11&amp;pic=2"'));
  assert.ok(owner.includes('href="/catalog?kind=owner&amp;q=A-201&amp;id=12"'));
  assert.ok(owner.includes('src="'+b+'" alt="Лига · Корм с индейкой · 10 кг · фото 2"'));
  assert.equal(owner.match(/<img /g).length,3);
  assert.equal(owner.match(/referrerpolicy="no-referrer"/g).length,3);
  const changed=view('kind=owner&id=12&pic=2');
  assert.match(changed,/Уточнить цену/);
  assert.doesNotMatch(changed,/₽|123\.970|456\.970/);
  assert.ok(changed.includes(c));
  assert.match(view('id=234'),/больше недоступна/);
});

test('Поиск по артикулу, штрихкоду, признакам, составные фильтры и сортировка без цены',()=>{
  assert.deepEqual(shown(view('q=a-201')),[11]);
  assert.deepEqual(shown(view('q=123450002')),[12]);
  assert.deepEqual(shown(view('q=щенки+15кг+индейкой')),[12]);
  assert.deepEqual(shown(view('kind=owner&price=no&photo=yes&category=dry&pet=dog&stock=yes&brand=Лига')),[12]);
  assert.deepEqual(shown(view('kind=breeder&price=no')),[]);
  assert.deepEqual(shown(view('kind=owner&sort=asc')),[13,11,12]);
  assert.deepEqual(shown(view('kind=owner&sort=desc')),[11,13,12]);
  assert.deepEqual(shown(view('photo=no&stock=no')),[13]);
  assert.match(view('q=zzz&kind=owner'),/href="\/catalog\?kind=owner">Сбросить всё/);
  assert.match(view('price=no&kind=owner'),/Найдено · 1 из 3/);
  assert.equal(rows[0],sample);
});

test('Все позиции доступны по страницам, фильтры и роль остаются в ссылках',()=>{
  const data={...snapshot,products:Array.from({length:49},(_,i)=>({...sample,id:i+1}))};
  const first=view('kind=owner&q=A&pet=dog',data);
  assert.equal(shown(first).length,24);
  assert.match(first,/rel="next" href="\/catalog\?kind=owner&amp;q=A&amp;pet=dog&amp;page=2"/);
  const last=view('kind=owner&page=333',data);
  assert.deepEqual(shown(last),[49]);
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
  assert.doesNotMatch(none,/₽|Розничная/);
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
    assert.doesNotMatch(view(q,data),/catalog-excluded|&lt;тест&gt;/);
  }
  assert.doesNotMatch(view('q=X-019'),/полный артикул|catalog-excluded/);
  const html=view('q=+x-019+&kind=owner',data);
  assert.deepEqual(shown(html),[]);
  assert.match(html,/Найдено · 0 из 3/);
  assert.match(html,/Арт. X-019 · Сад · Корм &lt;тест&gt; · 2 кг/);
  assert.match(html,/Товар выключен на старом сайте. На сайте нет положительной цены. Нет связи с 1С/);
  assert.doesNotMatch(html,/ничего не найдено|₽/);
  const both=view('q=A-201',data);
  assert.deepEqual(shown(both),[11]);
  assert.match(both,/Найдено · 1 из 3/);
  assert.match(both,/Нет связи с 1С/);
  assert.doesNotMatch(both,/выключен|положительной цены/);
});
