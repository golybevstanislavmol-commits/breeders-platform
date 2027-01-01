'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {build,orderable,withPrices}=require('../catalog.cts');
const {settings,configure,featureKey,search,productNavigation}=require('../catalogSearch.cts');
const {products}=require('../deskLookup.cts');

const size=featureKey('Размер породы'),purpose=featureKey('Назначение');
const item=(id,features,props={})=>({
  id,name:'Корм для взрослых собак',category:'dry',brand:'Тест',sku:'Арт-'+id,
  pet:'dog',pack:id+' кг',features,cents:30000,linked:true,onec_ref:'ref',onec_pack:'pack',onec_units:1,...props
});
function sample(){
  const rows=[
    item(1,[['Размер породы','Мелкие, средние'],['Назначение','Пищеварение'],['Вкус','Индейка']],{variant_group:10}),
    item(2,[['РАЗМЕР  породы','Мелкие'],['Назначение','Уход за зубами']],{variant_group:10}),
    item(3,[['Размер породы','крупные; Средние'],['Назначение','Пищеварение']]),
    item(4,[['Размер породы','Мелкие'],['Размер породы','мелкие'],['Плотность','1,25 г'],['Цена','100 ₽'],
      ['Опт','Прайс'],['вКус','Курица'],['Состав','Сухое мясо '.repeat(30)]])
  ];
  const excluded=[item(5,[['Размер породы','Уникальный размер'],['Служебная группа','Проверка']],
    {unpriced:true,cents:0,active:false})];
  return build({rows,excluded,source:'test',readOnly:true,expected:rows.length,
    search:{filters:[{key:'brand',enabled:false},{key:'pet',view:'chips'}]}},'test',1);
}
const enable=s=>configure(s,[{key:purpose,enabled:true,detail:false},{key:size,enabled:true,highlight:true}]);
const group=(r,key)=>r.groups.find(g=>g.key===key);
const value=(r,key,label)=>group(r,key).values.find(v=>v.label===label).value;

test('Настройки импортируют порядок, вид и видимость V1. Для карточки и фильтра свои настройки',()=>{
  const s=sample(),other=sample();
  const before=settings(s);
  assert.equal(before[0].key,'brand');
  assert.equal(before[0].enabled,false);
  assert.equal(before[0].canDetail,false);
  assert.equal(before[0].detail,false);
  assert.equal(featureKey('  РАЗМЕР\tПороды'),size);
  assert.match(size,/^fx_[a-f0-9]{16}$/);
  for(const [label,key] of [['вкус','taste'],['Возраст','age'],['Для кого','pet'],['Тип товара','category'],
                           ['бренд','brand'],['Фасовка','pack']])assert.equal(featureKey(label),key);
  assert.equal(before.filter(g=>g.key==='taste').length,1);
  assert.equal(before.find(g=>g.key==='taste').canDetail,true);
  const extra=before.find(g=>g.key===size);
  assert.deepEqual([extra.count,extra.valuesCount,extra.canDetail,extra.canFilter,extra.detail,extra.enabled],
    [3,3,true,true,true,false]);
  assert.equal(before.find(g=>g.label==='Плотность').example,'1,25 г');
  const long=before.find(g=>g.label==='Состав');
  assert.equal(long.canFilter,true);
  assert.equal(long.enabled,false);
  assert.ok(long.canDetail&&long.example.length<=100);
  assert.doesNotMatch(JSON.stringify(before),/Цена|Прайс|Опт|Служебная группа|Уникальный размер/);
  const initial=search(s,'owner',{});
  assert.equal(initial.groups[0].view,'chips');
  assert.equal(group(initial,size),undefined);
  configure(s,[{key:size,enabled:true,highlight:true},{key:purpose,enabled:true,detail:false},
    {key:long.key,enabled:true},{key:'__proto__',enabled:true},{key:size,enabled:false}]);
  const changed=settings(s);
  assert.deepEqual(changed.slice(0,2).map(g=>[g.key,g.enabled,g.highlight,g.detail]),
    [[size,true,true,true],[purpose,true,false,false]]);
  const listing=search(s,'owner',{});
  assert.equal(listing.groups[0].highlight,true);
  const longValue=group(listing,long.key).values[0];
  assert.equal(longValue.label,'Сухое мясо '.repeat(30).trim());
  assert.equal(search(s,'owner',{[long.key]:longValue.value}).total,1);
  assert.deepEqual(settings({...s,stale:true}),changed);
  assert.deepEqual(settings(other),before);
  configure(s,[]);
  assert.deepEqual(settings(s),before);
});

test('Фильтры применяются к одной фасовке, счётчики считают карточки. Несколько ответов внутри группы означают ИЛИ',()=>{
  const s=sample();
  enable(s);
  const all=search(s,'breeder',{});
  const small=value(all,size,'Мелкие'),large=value(all,size,'крупные'),medium=value(all,size,'средние');
  const teeth=value(all,purpose,'Уход за зубами');
  assert.match(small,/^[a-f0-9]{16}$/);
  assert.deepEqual(group(all,size).values.map(v=>[v.label,v.count]),[['крупные',1],['Мелкие',2],['средние',2]]);
  assert.deepEqual(group(all,purpose).values.map(v=>v.count),[2,1]);
  const params=new URLSearchParams([[size,small],[size,large],[purpose,teeth]]);
  for(const kind of ['owner','breeder']){
    const selected=search(s,kind,params);
    assert.deepEqual(selected.f[size],[small,large]);
    assert.deepEqual(selected.list.map(p=>p.id),[2]);
    assert.deepEqual(group(selected,size).values.map(v=>v.count),[0,1,0]);
    assert.equal(search(s,kind,{[size]:medium,[purpose]:teeth}).total,0);
    assert.deepEqual(search(s,kind,{q:'для собак 3 кг',[size]:large}).list.map(p=>p.id),[3]);
    assert.equal(search(s,kind,{[size]:small,stock:'yes'},new Map([[1,{Варшавка:3}]]),'Варшавка').total,1);
  }
  configure(s,[{key:size,enabled:false}]);
  const clean=search(s,'owner',params);
  assert.equal(clean.f[size],undefined);
  assert.equal(clean.total,all.total);
  assert.equal(group(clean,size),undefined);
});

test('Подбор менеджера учитывает все фасовки и собственные значения без их раскрытия покупателю',()=>{
  const s=sample();
  enable(s);
  const desk=products(s,{facets:'1'});
  assert.deepEqual(desk.groups.slice(0,2).map(g=>[g.key,g.highlight]),[[purpose,false],[size,true]]);
  const unpriced=value(desk,size,'Уникальный размер');
  const manual=products(s,{browse:'1',[size]:unpriced});
  assert.equal(manual.total,1);
  assert.equal(manual.items[0].manualPrice,true);
  const small=value(desk,size,'Мелкие'),large=value(desk,size,'крупные');
  assert.equal(products(s,{browse:'1',[size]:small}).total,3);
  assert.equal(products(s,new URLSearchParams([['browse','1'],[size,small],[size,large]])).total,4);
  const publicList=search(s,'owner',{[size]:unpriced});
  assert.deepEqual(publicList.f[size],[]);
  assert.doesNotMatch(JSON.stringify(publicList.groups),/Уникальный размер|Служебная группа/);
  assert.deepEqual(search(s,'owner',{[size]:'Мелкие'}).f[size],[]);
});

const dept=featureKey('Категория'),animal=featureKey('Животное'),rx=featureKey('Отпуск по рецепту');
const feed=featureKey('Тип корма'),section=featureKey('Подкатегория');
const cat=['Животное','Для кошек'],dog=['Животное','Для собак'];
const formula='Белок, жиры, 1,25 кг; кальций. '.repeat(60).trim();
function xmlSample(){
  const pack=(id,path,features,props={})=>item(id,[['Свойство из старой БД','Также устарело'],['Цена','100 ₽']],{
    name:'Наполнитель, пелёнки 10 л, 40 × 50 см',category:'other',
    xmlCatalog:{path,features,vendor:'Из XML'},...props});
  const pharmacy=(id,features)=>pack(id,['Ветаптека','Противопаразитарные препараты'],
    [dog,['Назначение','От клещей'],...features]);
  const rows=[
    pack(1,['Корма','Сухие','Для кошек'],[cat,['Тип корма','Сухой'],['Возраст','Для взрослых'],['Возраст','Для котят'],
      ['Вкус','С курицей'],['Вкус','С индейкой'],['Состав',formula],['Бренд','Свой бренд']]),
    pack(2,['Корма','Влажные','Для собак'],[dog,['Тип корма','Влажный'],['Вкус','Курица, печень; рис']]),
    pharmacy(3,[cat,['Отпуск по рецепту','Нет'],['Разрешительные документы','https://example.test/passport']]),
    pharmacy(4,[]),
    pharmacy(5,[['Отпуск по рецепту','Да']]),
    pack(6,['Наполнители'],[cat]),
    pack(7,['Нераспределенное'],[cat]),
    pack(8,['Новая категория','Новый раздел'],[dog,['Любая характеристика','Значение, 3,25; 5'],
      ['Любая характеристика','значение, 3,25; 5'],['Любая характеристика','Значение, 3,25; 5']]),
    item(9,[['Материал','Из базы']],{name:'Лакомство',category:'treats',xmlCatalog:null})
  ];
  rows[3].features.push(['Отпуск по рецепту','Нет']);
  const excluded=[pack(10,['Корма','Сухие','Для собак'],[dog,['Тип корма','Сухой'],['Назначение','Только для подбора']],
    {unpriced:true,cents:0,active:false})];
  return build({rows,excluded,source:'test',readOnly:true,expected:rows.length},'test',1);
}

test('Только дерево XML, vendor и буквальные param. На каждом уровне выбор меняет доступные характеристики',()=>{
  const s=xmlSample();
  const initial=search(s,'breeder',{});
  assert.equal(initial.xml,true);
  assert.ok(initial.groups.every(g=>/^fx_[a-f0-9]{16}$/.test(g.key)));
  assert.equal(group(initial,section),undefined);
  assert.equal(group(initial,dept).level,0);
  assert.equal(group(initial,dept).kind,'dept');
  assert.ok(!JSON.stringify(s.products).includes('xmlCatalog'));
  const meals=value(initial,dept,'Корма'),meds=value(initial,dept,'Ветаптека');
  const cats=value(initial,animal,'Для кошек');
  assert.equal(group(initial,animal).values.find(v=>v.value===cats).count,4);
  assert.deepEqual(initial.groups.find(g=>g.label==='Бренд').values.map(v=>[v.label,v.count]),
    [['Из XML',7],['Свой бренд',1]]);
  for(const role of ['breeder','owner']){
    const run=q=>search(s,role,q);
    const allMeals=run({[dept]:meals});
    assert.equal(group(allMeals,section).level,1);
    assert.equal(group(allMeals,section).kind,'section');
    assert.ok(!allMeals.groups.some(g=>g.level===2));
    assert.deepEqual(allMeals.groups.find(g=>g.label==='Возраст').values.map(v=>v.label),['Для взрослых','Для котят']);
    const dry=run({[dept]:meals,[section]:value(allMeals,section,'Сухие'),[animal]:cats,[feed]:value(allMeals,feed,'Сухой')});
    assert.deepEqual(dry.list.map(v=>v.id),[1]);
    assert.deepEqual(dry.groups.find(g=>g.level===2).values.map(v=>v.label),['Для кошек']);
    assert.equal(group(dry,dept).values.find(v=>v.value===meds).count,3);
    assert.equal(group(dry,section).values.find(v=>v.label==='Влажные').count,1);
    const pharmacy=run({[dept]:meds});
    assert.ok(group(pharmacy,section));
    assert.ok(!pharmacy.groups.some(g=>g.label==='Вкус'));
    assert.deepEqual(group(pharmacy,rx).values.map(v=>[v.label,v.count]),[['Да',1],['Нет',1]]);
    assert.deepEqual(run({[dept]:meds,[rx]:value(pharmacy,rx,'Нет')}).list.map(p=>p.id),[3]);
    assert.deepEqual(run({[dept]:meds,[animal]:cats}).list.map(p=>p.id),[3]);
    assert.deepEqual(run({[dept]:'Ветаптека'}).f[dept],[]);
    assert.deepEqual(run({[animal]:'__proto__'}).f[animal],[]);
    assert.equal(run({price:'no',stock:'no',photo:'yes'}).total,9);
  }
});

test('Все значения, включая длинные, повторные и с запятыми, доступны как в XML без домыслов из названия или базы',()=>{
  const s=xmlSample(),run=q=>search(s,'owner',q),all=run({});
  const litter=run({[dept]:value(all,dept,'Наполнители')});
  assert.deepEqual(litter.groups.map(g=>g.label),['Категория','Животное','Бренд']);
  assert.deepEqual(litter.list.map(x=>x.id),[6]);
  assert.deepEqual(run({[dept]:value(all,dept,'Нераспределенное')}).list.map(p=>p.id),[7]);
  assert.doesNotMatch(JSON.stringify(all.groups),/Лакомства|Объём|Материал|Фасовка|Не указано|Прочие товары|Цена|Свойство из старой БД/);
  const composition=featureKey('Состав'),custom=featureKey('Любая характеристика');
  assert.deepEqual(run({[composition]:value(all,composition,formula)}).list.map(p=>p.id),[1]);
  const taste=all.groups.find(g=>g.label==='Вкус');
  assert.deepEqual(taste.values.map(v=>v.label),['Курица, печень; рис','С индейкой','С курицей']);
  assert.deepEqual(group(all,custom).values.map(v=>v.count),[1,1]);
  assert.ok(group(all,custom).values.some(v=>v.label==='Значение, 3,25; 5'));
  const doc=all.groups.find(g=>g.label==='Разрешительные документы');
  assert.equal(doc.values[0].label,'https://example.test/passport');
  assert.match(doc.values[0].value,/^[a-f0-9]{16}$/);
});

test('Управление категориями и всеми XML-параметрами в админке, сохранение порядка и границы с подбором',()=>{
  const s=xmlSample(),before=settings(s),{detailRows}=require('../catalogPreferences.cts');
  assert.equal(before.find(g=>g.key===dept).canDetail,false);
  assert.equal(before.find(g=>g.key===animal).canDetail,true);
  assert.ok(before.every(g=>g.enabled));
  assert.doesNotMatch(JSON.stringify(before),/Цена|Только для подбора/);
  const desk=products(s,{facets:'1'});
  const hidden=value(desk,purpose,'Только для подбора');
  assert.equal(products(s,{browse:'1',[purpose]:hidden}).items[0].manualPrice,true);
  assert.deepEqual(search(s,'owner',{[purpose]:hidden}).f[purpose],[]);
  configure(s,[{key:'category',enabled:true},{key:'taste',enabled:false,detail:false}]);
  assert.deepEqual(settings(s).slice(0,2).map(g=>[g.label,g.enabled,g.detail]),[['Категория',true,false],['Вкус',false,false]]);
  const selected=value(search(s,'owner',{}),animal,'Для кошек');
  configure(s,[{key:feed,enabled:true,highlight:true,detail:false},{key:animal,enabled:false},
    {key:dept,enabled:true}]);
  const edited=search(s,'owner',{[animal]:selected});
  assert.equal(edited.total,9);
  assert.equal(edited.groups[0].key,feed);
  assert.ok(edited.groups[0].expanded&&edited.groups[0].highlight);
  assert.equal(group(edited,animal),undefined);
  const details=detailRows(s,s.products[0]);
  assert.doesNotMatch(JSON.stringify(details),/Тип корма|Цена/);
  assert.deepEqual(details.filter(d=>d.label==='Возраст').map(d=>d.value),['Для взрослых','Для котят']);
  configure(s,[]);
  assert.deepEqual(settings(s),before);
});

test('Хлебные крошки ведут в точную ветку. Бренд, в том числе скрытый в фильтрах, открывает все разделы',()=>{
  const brand='Чай & корм + %';
  const rows=[
    ['Корма','Сухие','Для кошек'],
    ['Корма','Сухие','Для собак'],
    ['Корма','Влажные','Для кошек'],
    ['Другое','Сухие','Для кошек']
  ].map((path,i)=>item(i+1,[],{brand:'Устарело',xmlCatalog:{path,vendor:brand,features:i===1?[['Бренд','Особая марка']]:[]}}));
  rows.push(item(5,[],{brand,xmlCatalog:null}));
  const s=build({rows,source:'test',readOnly:true,expected:rows.length},'test',0);
  const nav=(i=0)=>productNavigation(s,s.products[i]);
  assert.deepEqual(nav(4),{categories:[],brand:null});
  assert.deepEqual(nav().categories.map(v=>v.label),['Корма','Сухие','Для кошек']);
  assert.equal(nav().brand.label,brand);
  assert.equal(nav(1).brand.label,'Особая марка');
  const visibleBrandKey=settings(s).find(g=>g.label==='Бренд').key;
  assert.ok(nav().brand.params.has(visibleBrandKey));
  for(const role of ['breeder','owner']){
    configure(s,[]);
    const ids=link=>search(s,role,new URLSearchParams(link.params.toString())).list.map(p=>p.id);
    const links=nav();
    assert.deepEqual(links.categories.map(ids),[[1,2,3],[1,2],[1]]);
    assert.deepEqual(links.categories.map(v=>v.params.size),[1,2,3]);
    assert.ok(links.categories.concat(links.brand).every(link=>!link.params.has('kind')));
    assert.deepEqual(ids(links.brand),[1,3,4]);
    assert.deepEqual(ids(nav(1).brand),[2]);
    assert.deepEqual(nav(3).categories.map(ids),[[4],[4],[4]]);
    configure(s,[{key:section,enabled:false},{key:visibleBrandKey,enabled:false}]);
    assert.deepEqual(nav().categories.map(ids),[[1,2,3]]);
    const disabled=nav().brand;
    assert.equal(disabled.params.get('brand'),brand);
    assert.deepEqual(ids(disabled),[1,3,4]);
    assert.deepEqual(ids(links.brand),[1,3,4]);
    assert.equal(group(search(s,role,disabled.params),visibleBrandKey),undefined);
    configure(s,[{key:dept,enabled:false}]);
    assert.deepEqual(nav().categories,[]);
    assert.deepEqual(ids(disabled),[1,3,4]);
  }
});

test('Без XML переход использует явную категорию и марку, без угадывания по названию',()=>{
  const s=sample();
  const p=s.products[0],links=productNavigation(s,p);
  assert.equal(links.brand.params.get('brand'),p.brand);
  assert.deepEqual(links.categories.map(v=>v.label),['Сухой корм']);
  assert.equal(links.categories[0].params.get('category'),'dry');
  assert.deepEqual(productNavigation(s,{...p,category:null,brand:null}),{categories:[],brand:null});
  configure(s,[{key:'category',enabled:false}]);
  assert.equal(productNavigation(s,p).categories.length,0);
});

test('XML · ручная цена учитывается в фильтрах и карточках, архив и недействительные фасовки исключены',()=>{
  const pack=(id,vendor,path,features)=>item(id,[],{brand:'БД',xmlCatalog:{vendor,path,features}});
  const rows=[pack(1,'Альфа',['Корма'],[['Тара','Пакет']])];
  const manual={...pack(2,'Бета',['Корма','Влажные','Желе'],[['Тара','Банка'],['Масса порции','35 г']]),
    cents:0,active:false,unpriced:true,sku:'34100028'};
  const invalid={...manual,sku:'HIDDEN',xmlCatalog:{vendor:'Скрыто',path:['Удалено'],features:[['Внутреннее поле','Нет доступа']]}};
  const excluded=[manual,{...invalid,id:3,name:'Архивный товар'},{...invalid,id:4,sku:'DEL-4'},
    {...invalid,id:5,onec_units:1000001},{...invalid,id:6,linked:false},{...invalid,id:7,onec_pack:null}];
  const base=build({rows,excluded,source:'test',readOnly:true,expected:rows.length},'test',1);
  const s=orderable(base),cart=withPrices(s,s.products.map(p=>({...p})));
  const fields=settings(base);
  const tare=featureKey('Тара'),mass=featureKey('Масса порции'),brand=fields.find(g=>g.label==='Бренд').key;
  assert.equal(fields.find(g=>g.key===mass).count,1);
  assert.equal(fields.find(g=>g.key===tare).valuesCount,2);
  assert.doesNotMatch(JSON.stringify(fields),/Скрыто|Нет доступа|Внутреннее поле|Удалено/);
  assert.deepEqual(s.products.map(p=>p.id),[1,2]);
  assert.equal(s.products[1].manualPrice,true);
  const staff=require('../storefront.mts').render({role:'manager',profile:{role:'manager'},snapshot:s,
    query:new URLSearchParams({q:manual.sku})}).content;
  assert.match(staff,/Цену назначит менеджер/);
  assert.doesNotMatch(staff,/dc-excluded|Товар снят с продажи/);
  assert.ok(base.excluded.some(p=>p.sku===manual.sku));
  const {detailRows}=require('../catalogPreferences.cts');
  for(const role of ['owner','breeder'])for(const snapshot of [s,cart]){
    const all=search(snapshot,role,{});
    const run=query=>search(snapshot,role,query).list.map(p=>p.id);
    for(const [key,name] of [[brand,'Бета'],[tare,'Банка'],[mass,'35 г']]){
      const choice=group(all,key).values.find(v=>v.label===name);
      assert.equal(choice.count,1);
      assert.deepEqual(run({[key]:choice.value}),[2]);
    }
    const nav=productNavigation(snapshot,snapshot.products[1]);
    assert.deepEqual(nav.categories.map(c=>c.label),manual.xmlCatalog.path);
    assert.deepEqual(run(nav.categories.at(-1).params),[2]);
    assert.deepEqual(run(nav.brand.params),[2]);
    assert.deepEqual(run({brand:'Бета'}),[2]);
    assert.deepEqual(detailRows(snapshot,snapshot.products[1]).map(r=>[r.label,r.value]),manual.xmlCatalog.features);
  }
  configure(base,[{key:mass,enabled:false,detail:false},{key:brand,enabled:false}]);
  assert.equal(group(search(cart,'owner',{}),mass),undefined);
  assert.deepEqual(detailRows(cart,cart.products[1]).map(r=>r.label),['Тара']);
  assert.deepEqual(search(cart,'breeder',productNavigation(cart,cart.products[1]).brand.params).list.map(p=>p.id),[2]);
});

test('Проверка снимка сравнивает одинаковые карточки без изменения настроек и вывода содержимого',async()=>{
  const {check}=require('../catalogCheck.cts');
  const pack=(id,label)=>item(id,[],{xmlCatalog:{path:['Корма'],vendor:'Секрет',features:[['Тара',label]]}});
  const rows=Array.from({length:75},(_,i)=>pack(i+1,'Пакет'));
  const excluded=[{...pack(76,'Банка'),unpriced:true,active:false,cents:0}];
  const source=build({rows,excluded,source:'test',readOnly:true,expected:75},'test',1);
  const before=settings(source);
  const {fullBytes,moreBytes,...report}=await check(source);
  assert.deepEqual(report,{ok:true,xml:true,cards:76,manual:1,manualWithMetadata:1,manualFilter:true,continuation:true});
  assert.ok(Number.isInteger(moreBytes)&&Number.isInteger(fullBytes)&&moreBytes>0&&moreBytes<fullBytes);
  assert.deepEqual(settings(source),before);
  assert.equal(source.products.length,75);
  const s=orderable(source);
  assert.equal(orderable(s),s);
  assert.equal((await check(s)).cards,76);
  assert.deepEqual(await check({...source,stale:true}),{ok:false,stage:'snapshot'});
});
