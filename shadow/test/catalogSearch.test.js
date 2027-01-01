'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {search,suggest}=require('../catalogSearch.cts');
const {build}=require('../catalog.cts');
const {products}=require('../deskLookup.cts');

const photo='https://cdn.kotmatros.ru/wa-data/public/shop/products/1/2/3/images/4/4.970.jpg';
const second=photo.replace('4/4.970','5/5.970');
const pack=(id,fields={})=>({id,name:'Сухой корм для взрослых кошек',brand:'KLATZ!',category:'dry',
  pet:'cat',sku:'КОТ-'+id,pack:'1,5 кг',cents:87050,barcode:'46000000000'+id,
  features:[['Вкус','Индейка'],['Возраст','Для взрослых']],images:[photo,second],
  linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1,...fields});
function fixture(){
  const rows=[pack(1,{sku:'K-1,5 кг',variant_group:3}),pack(2,{pack:'5 кг',variant_group:3,cents:198000}),
    pack(3,{name:'Влажный корм для щенков',category:'wet',brand:'BOWL WOW',pack:'200 г',
      features:[['Вкус','Говядина'],['Возраст','Для щенков']],pet:'dog',images:[],cents:10000}),
    pack(4,{name:'Лакомство для взрослых кошек',category:'treats',brand:'Лапа',pack:'70 г',cents:20000})];
  const excluded=[pack(9,{name:'Корм без цены',pack:'17 кг',brand:'BOWL WOW',sku:'34100028',
    active:false,cents:0,unpriced:true})];
  return build({rows,excluded,expected:rows.length,source:'test',readOnly:true,
    search:{filters:JSON.stringify([{key:'brand',order:'manual',manual:['Лапа','KLATZ!'],view:'chips'},
      {key:'pet',enabled:false}]),sold:new Map([[4,7],[3,5]])}},'test',0);
}
const ids=result=>result.list.map(p=>p.id);
const desk=(s,params)=>products(s,new URLSearchParams({browse:1,...params}));

test('Каталог группирует фасовки. В подборе каждая фасовка отдельно и доступны позиции без цены',()=>{
  const s=fixture();
  for(const kind of ['breeder','owner']){
    const byCode=search(s,kind,{q:'k-1,5 КГ'});
    assert.deepEqual(ids(byCode),[1]);
    assert.equal(byCode.list[0].price,870.5);
    assert.deepEqual(byCode.list[0].variants.map(p=>p.id),[1,2]);
    for(const filter of [{pack:'1,5 кг'},{pmax:900},{photo:'yes',pmin:1000}]){
      const picked=search(s,kind,filter).list.find(p=>p.variant_group===3);
      assert.equal(picked.id,filter.pmin?2:1);
      assert.equal(picked.variants,undefined);
    }
    assert.deepEqual(byCode.list[0].photos,[photo,second]);
    assert.deepEqual(ids(search(s,kind,{q:s.products[1].barcode})),[2]);
    assert.deepEqual(ids(search(s,kind,{q:'сухой корм для кошек 5 кг'})),[2]);
    assert.equal(search(s,kind,{q:'34100028'}).total,0);
    assert.equal(suggest(s,kind,'34100028').total,0);
    assert.equal(search(s,kind,{q:'сухой корм до 2000 ₽',pmax:500}).total,0);
  }
  assert.deepEqual(desk(s,{q:'клатц'}).items.map(p=>p.id),[1,2]);
  const manual=desk(s,{q:'34100028'});
  assert.equal(manual.total,1);
  assert.equal(manual.items[0].manualPrice,true);
  assert.equal(manual.items[0].price,0);
  assert.doesNotMatch(JSON.stringify(manual),/onec_|variant_group|search_doc|barcode|sold/);
  assert.deepEqual(desk(s,{q:'боул вау 17 кг'}).items.map(p=>p.id),[9]);
  assert.equal(desk(s,{q:'сухой корм до 2000 ₽',pmin:1,pmax:500}).total,0);
  assert.equal(require.cache[require.resolve('../../src/db')],undefined);
});

test('Умный поиск разбирает вес, цену, раскладку, транслит и опечатки. Готовая ссылка не восстанавливает снятый фильтр',()=>{
  const s=fixture();
  const run=(q,params={})=>search(s,'owner',new URLSearchParams({q,...params}));
  const q='клатц для кошек 1,5 кг до 900 ₽',r=run(q);
  assert.deepEqual(ids(r),[1]);
  assert.equal(r.f.qs,q);
  assert.equal(r.f.q,'');
  assert.equal(r.f.wmin,1500);
  assert.equal(r.f.wmax,1500);
  assert.equal(r.f.pmax,900);
  assert.deepEqual(r.f.brand,['KLATZ!']);
  assert.equal(run('',{qs:q,pet:'cat'}).total,2);
  assert.equal(run('сухой корм 900 г').total,0);
  assert.deepEqual(ids(run('боул вау')),[3]);
  assert.deepEqual(ids(run('говядиной')),[3]);
  assert.deepEqual(ids(run('индекйа')),[4,1]);
  assert.equal(run('индекйа').fix,true);
  assert.equal(run('rjhv').fix,true);
  assert.deepEqual(ids(run('rjhv')),[3,1]);
  assert.ok(suggest(s,'owner','rjhv').items.some(i=>i.type==='fix'&&i.label==='корм'));
  assert.ok(suggest(s,'owner','индей').items.some(i=>i.type==='taste'||i.type==='smart'));
  assert.deepEqual(suggest(s,'owner','к'),{items:[],products:[],total:0});
  assert.doesNotThrow(()=>run('корм',{sort:'__proto__'}));
});

test('Счётчики фасовок и карточек, настройки фильтров, остатки, фото и популярность',()=>{
  const s=fixture();
  const stocks=new Map([[1,{Варшавка:0,СПБ:0,Краснодар:0}],[2,{Варшавка:5}],[3,{СПБ:9}]]);
  const run=params=>search(s,'owner',new URLSearchParams(params),stocks);
  const root=run({});
  assert.deepEqual(ids(root),[4,3,1]);
  assert.equal(root.groups[0].view,'chips');
  assert.deepEqual(root.groups[0].values.map(v=>[v.value,v.count]),[['Лапа',1],['KLATZ!',1],['BOWL WOW',1]]);
  assert.equal(root.groups.some(g=>g.key==='pet'),false);
  assert.equal(desk(s,{facets:1}).groups[0].values.find(v=>v.value==='KLATZ!').count,2);
  assert.deepEqual(ids(run({stock:'yes'})),[3,2]);
  assert.deepEqual(ids(run({stock:'no'})),[1]);
  assert.deepEqual(ids(run({stock:'unknown'})),[4]);
  assert.deepEqual(ids(run({stock:'Варшавка'})),[2]);
  assert.deepEqual(ids(run({photo:'no'})),[3]);
  assert.deepEqual(ids(run({price:'no'})),[]);
  assert.deepEqual(ids(run('brand=KLATZ%21&brand=BOWL+WOW&sort=cheap')),[3,1]);
});

test('Локальный индекс читает веса и формы слов из вектора PostgreSQL. Синонимы и коды остаются в пределах снимка',()=>{
  const rows=[pack(1,{sku:'ТЕСТ-552299',external_id:'1234789',search_doc:"'мяс':2C 'private':3B"}),
    pack(2,{search_doc:"'мяс':2A 'состав':6B",description:'Обычное описание'})];
  const fresh=synonyms=>build({rows,expected:rows.length,source:'t',search:{synonyms},readOnly:true},'t',0);
  const s=fresh('обед, мясо');
  for(const q of ['мясом','обед','мяс']){
    assert.deepEqual(ids(search(s,'owner',{q})),[2,1]);
    assert.deepEqual(desk(s,{q}).items.map(p=>p.id),[2,1]);
  }
  assert.deepEqual(ids(search(s,'breeder',{q:'5229'})),[1]);
  assert.deepEqual(ids(search(s,'breeder',{q:'12347'})),[1]);
  assert.deepEqual(ids(search(fresh(''),'owner',{q:'обед'})),[]);
  assert.doesNotMatch(JSON.stringify(s),/private|1234789|обед|search_doc|synonym/);
  assert.doesNotMatch(JSON.stringify(suggest(s,'breeder','обед')),/private|1234789|search_doc|synonym/);
});

test('Наличие и выбор первой фасовки учитывают город без изменения общего поискового индекса',()=>{
  const s=fixture();
  const stocks=new Map([[1,{Варшавка:0,СПБ:4}],[2,{Варшавка:9,СПБ:0}],[3,{Варшавка:0,СПБ:3}]]);
  for(const kind of ['owner','breeder']){
    const local=(warehouse,stock)=>search(s,kind,stock?{stock}:{},stocks,warehouse);
    assert.deepEqual(ids(local('Варшавка','yes')),[2]);
    assert.deepEqual(ids(local('Варшавка','no')),[3,1]);
    assert.deepEqual(ids(local('Варшавка','unknown')),[4]);
    assert.deepEqual(ids(local('СПБ','yes')),[3,1]);
    assert.deepEqual(ids(local('СПБ','no')),[2]);
    assert.deepEqual(ids(local('Варшавка','СПБ')),ids(local('Варшавка')));
    assert.equal(suggest(s,kind,'клатц',stocks,'Варшавка').products[0].id,2);
    assert.equal(suggest(s,kind,'клатц',stocks,'СПБ').products[0].id,1);
    assert.deepEqual(ids(search(s,kind,{stock:'yes'},null,'СПБ')),[]);
    assert.equal(search(s,kind,{stock:'unknown'},null,'СПБ').total,3);
    assert.deepEqual(ids(search(s,kind,{stock:'СПБ'},stocks)),[3,1]);
  }
});
