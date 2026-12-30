'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {parse,create}=require('../catalogXml');
const {build,forCheckout}=require('../catalog');

const url='https://trade.kotmatros.ru/yandex_market/fixture.xml';
const fixture=(tag='Корм',date='2026-02-01',count=4)=>Buffer.from(`<yml_catalog date="${date}">
  <shop><name>LigaLap</name><categories>
    <category id="1">Ветаптека</category><category id="2" parentId="1">Для суставов</category>
    <category id="3">Наполнители</category><category id="4">Туалеты и принадлежности</category>
    <category id="5">Корма</category>
  </categories><offers>${Array.from({length:count},(_,i)=>`
    <offer id="${i+1}" available="false">
      <categoryId>${i+2}</categoryId><name>Название - ${i===1?'8.7 кг (10 л)':'45 × 60 см'}</name>
      <vendorCode>00-А${i}</vendorCode><barcode>00000${i}</barcode>
      <price>333333</price><count>999999</count><picture>private</picture>
      <param name="Вкус">${tag}</param><param name="Вкус">Индейка</param><param name="Вкус">Индейка</param>
      <param name="Состав">private</param><param name="Отпуск по рецепту">Нет</param>
      <param name="Назначение">https://private</param>
    </offer>`).join('')}</offers></shop></yml_catalog>`);

test('Категории и короткие параметры без изменения ассортимента, цены, доступности и данных заказа',()=>{
  const seed=parse(fixture());
  assert.doesNotMatch(JSON.stringify(seed),/private|333333|999999/);
  const rows=[0,1,2].map(i=>({id:i+1,sku:'00-а'+i,cents:500,linked:true,in_stock:true,
    name:'Товар',pack:'1 шт.',onec_ref:'ref',onec_pack:'unit',onec_units:1,features:[['Бренд','Тест']]}));
  const report={rows,source:'db',expected:3,readOnly:true};
  const enriched=create({seed}).enrich(report);
  assert.equal(enriched.rows.length,3);
  assert.equal(rows[0].xmlCatalog,undefined);
  const [vet,litter,pads]=enriched.rows.map(r=>r.xmlCatalog);
  assert.deepEqual(vet,{department:'Ветаптека',section:'Для суставов',
    features:[['Вкус','Корм'],['Вкус','Индейка'],['Отпуск по рецепту','Нет']]});
  assert.equal(litter.mass,'8,7 кг');
  assert.equal(litter.volume,'10 л');
  assert.equal(pads.dims,'45 × 60 см');
  const snapshot=build(enriched,'db',Date.now());
  assert.ok(snapshot.products.every(p=>p.breeder===500&&p.owner===500&&p.in_stock));
  assert.deepEqual(forCheckout(snapshot),forCheckout(build(report,'db',Date.now())));
  assert.doesNotMatch(JSON.stringify([snapshot,forCheckout(snapshot)]),/xmlCatalog|Индейка|Для суставов/);
});

test('Одна привязка для позиции с ценой и для ручного назначения, с проверкой повторяющихся артикулов',()=>{
  const index=create();
  const match=p=>index.enrich({rows:[p]}).rows[0].xmlCatalog;
  assert.equal(match({sku:'631058'}),null);
  assert.equal(match({sku:'631058',external_id:'3960'}).section,'Анальгезирующие и седативные препараты');
  assert.equal(match({sku:'631058',barcode:'1950076001243'}).section,'Гомеопатия');
  assert.equal(match({sku:'4673738989068',barcode:'4673738989068'}),null);
  assert.equal(match({sku:'34100028',external_id:'99999999'}),null);
  assert.equal(match({sku:'34100028',external_id:'3960'}),null);
  assert.equal(match({sku:'34100028',barcode:'0000000'}),null);
  const duplicate=index.enrich({rows:[{sku:'34100028'}],excluded:[{sku:'34100028',external_id:'1501'}]});
  assert.equal(duplicate.rows[0].xmlCatalog,null);
  const bowl=duplicate.excluded[0].xmlCatalog;
  assert.equal(bowl.department,'Корма');
  assert.deepEqual(bowl.features.filter(([k])=>k==='Вкус').map(([,v])=>v),['С курицей','С индейкой','С тыквой']);
  for(const sku of ['680011','680066','765041','892213','892206']){
    const entry=match({sku});
    assert.equal(entry.department,'Нераспределенное');
    assert.match(entry.mass,/ кг$/);
  }
});

test('Ошибки структуры XML и неоднозначный идентификатор отвергают весь набор',()=>{
  const xml=fixture().toString();
  for(const bad of ['<!DOCTYPE yml_catalog>'+xml,xml.replace('LigaLap','Другой'),
    xml.replace('parentId="1"','parentId="2"'),xml.replace('offer id="2"','offer id="1"'),
    xml.slice(0,-12),xml.replace('categoryId>2','categoryId>8')])
    assert.throws(()=>parse(Buffer.from(bad)));
});

test('Запрос выполняется только по HTTPS на известный адрес, без реквизитов и переходов',async()=>{
  const seed=parse(fixture());
  let calls=0;
  const request=async()=>{calls++;return new Response(null,{status:304})};
  for(const bad of [undefined,url+'?domain=example.net',url.replace('https:','http:'),url.replace('trade','login@trade'),
    url.replace('trade','trade.invalid'),url.replace('fixture','../fixture')])
    await create({url:bad,seed,request}).refresh();
  assert.equal(calls,0);
});

test('Фоновая загрузка и кеш, при сбое или потере покрытия остаётся последняя полная версия',async t=>{
  const logs=[];
  t.mock.method(console,'warn',(...args)=>logs.push(args));
  let now=0,calls=0,body=fixture('Новый','2026-03-01');
  const request=async (path,options)=>{
    calls++;
    assert.equal(path,url);
    assert.equal(options.method,'GET');
    assert.equal(options.redirect,'error');
    assert.equal(options.credentials,'omit');
    assert.equal(options.headers['If-Modified-Since'],new Date(calls===1?'2026-02-01':'2026-03-01').toUTCString());
    if(!body)throw Error(url);
    return body instanceof Response?body:new Response(body);
  };
  const index=create({url,seed:parse(fixture()),clock:()=>now,request});
  const current=()=>index.enrich({rows:[{sku:'00-А0'}]}).rows[0].xmlCatalog.features[0][1];
  const pending=index.refresh();
  assert.equal(index.refresh(),pending);
  assert.equal(current(),'Корм');
  await pending;
  assert.equal(current(),'Новый');
  assert.equal(index.refresh(),undefined);
  assert.equal(calls,1);
  for(body of [new Response(null,{status:304}),fixture('Старый'),fixture('Неполный','2026-04-01',1),
    fixture('Новый','2026-04-01').toString().replaceAll(/<param .*?<\/param>/g,''),
    new Response('...', {headers:{'Content-Length':String(25*1024*1024)}}),new Response(null,{status:302}),'bad',null]){
    now+=3*3600000;
    await index.refresh();
    assert.equal(current(),'Новый');
  }
  assert.equal(calls,9);
  assert.equal(logs.length,7);
  assert.doesNotMatch(JSON.stringify(logs),/fixture|kotmatros/);
});

test('Размер коврика между запятыми не смешивается с количеством штук или единицами из другого поля',()=>{
  function dims(name){
    const xml=fixture().toString().replaceAll('Название - 45 × 60 см',name);
    const seed=parse(Buffer.from(xml));
    return create({seed}).enrich({rows:[{sku:'00-А2'}]}).rows[0].xmlCatalog.dims;
  }
  assert.equal(dims('Коврики впитывающие для животных, 60х90, 30 шт'),'60 × 90');
  assert.equal(dims('Пелёнки, 45x60 см - 10 шт'),'45 × 60 см');
  assert.equal(dims('Коврики, 2 x 10 шт'),undefined);
  assert.equal(dims('Подгузники, 30х40, 12 шт'),undefined);
  assert.equal(dims('Коврики, 40х60 мм, 10 шт'),undefined);
});
