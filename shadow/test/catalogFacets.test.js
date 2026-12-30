'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {build}=require('../catalog');
const {settings,configure,featureKey,search}=require('../catalogSearch');
const {products}=require('../deskLookup');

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
