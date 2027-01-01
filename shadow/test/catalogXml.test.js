'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {parse,create}=require('../catalogXml.cts');
const {build,forCheckout}=require('../catalog.cts');

const url='https://trade.kotmatros.ru/yandex_market/fixture.xml';
const fixture=(tag='Корм',date='2026-02-01',count=4)=>Buffer.from(`<yml_catalog date="${date}">
  <shop><name>LigaLap</name><categories>
    <category id="1">Ветаптека</category><category id="2" parentId="1">Для суставов</category>
    <category id="3">Наполнители</category><category id="4">Туалеты и принадлежности</category>
    <category id="5">Корма</category>
  </categories><offers>${Array.from({length:count},(_,i)=>`
    <offer id="${i+1}" available="false">
      <categoryId>${i+2}</categoryId><name>Название - ${i===1?'8.7 кг (10 л)':'45 × 60 см'}</name>
      <vendorCode>00-А${i}</vendorCode>${i===0?'<vendor>A&amp;B</vendor>':''}<barcode>00000${i}</barcode>
      <price>333333</price><count>999999</count><picture>private</picture>
      <param name="Вкус">${tag}</param><param name="Вкус">Индейка</param><param name="Вкус">Индейка</param>
      <param name="Состав">Соль &lt;1%, вода&#13; и  индейка</param>
      <param name="Разрешительные документы">&lt;a href=&quot;https://private&quot;&gt;Номер ДС 1&lt;/a&gt;</param>
      <param name="Новый атрибут">Яйцо, индейка; тыква</param>
      <param name="Отпуск по рецепту">Нет</param>
    </offer>`).join('')}</offers></shop></yml_catalog>`);

test('Пути XML, производители и все param без изменения ассортимента, цены, доступности и данных заказа',()=>{
  const seed=parse(fixture());
  assert.doesNotMatch(JSON.stringify(seed),/private|333333|999999/);
  const rows=[0,1,2].map(i=>({id:i+1,sku:'00-а'+i,cents:500,linked:true,in_stock:true,
    name:'Товар',pack:'1 шт.',onec_ref:'ref',onec_pack:'unit',onec_units:1,features:[['Бренд','Тест']]}));
  const report={rows,source:'db',expected:3,readOnly:true};
  const enriched=create({seed}).enrich(report);
  assert.equal(enriched.rows.length,3);
  assert.equal(rows[0].xmlCatalog,undefined);
  const [vet,litter,pads]=enriched.rows.map(r=>r.xmlCatalog);
  assert.deepEqual(vet,{path:['Ветаптека','Для суставов'],vendor:'A&B',
    features:[['Вкус','Корм'],['Вкус','Индейка'],['Вкус','Индейка'],
      ['Состав','Соль <1%, вода\r и  индейка'],['Разрешительные документы','Номер ДС 1'],
      ['Новый атрибут','Яйцо, индейка; тыква'],['Отпуск по рецепту','Нет']]});
  assert.deepEqual(litter,{path:['Наполнители'],features:vet.features});
  assert.deepEqual(pads,{path:['Туалеты и принадлежности'],features:vet.features});
  const snapshot=build(enriched,'db',Date.now());
  assert.ok(snapshot.products.every(p=>p.breeder===500&&p.owner===500&&p.in_stock));
  assert.deepEqual(forCheckout(snapshot),forCheckout(build(report,'db',Date.now())));
  assert.doesNotMatch(JSON.stringify([snapshot,forCheckout(snapshot)]),/xmlCatalog|Индейка|Для суставов/);
});

test('Одна привязка для позиции с ценой и для ручного назначения, с проверкой повторяющихся артикулов',()=>{
  const index=create();
  const match=p=>index.enrich({rows:[p]}).rows[0].xmlCatalog;
  assert.equal(match({sku:'631058'}),null);
  assert.equal(match({sku:'631058',external_id:'3960'}).path[1],'Анальгезирующие и седативные препараты');
  assert.equal(match({sku:'631058',barcode:'1950076001243'}).path[1],'Гомеопатия');
  assert.equal(match({sku:'4673738989068',barcode:'4673738989068'}),null);
  assert.equal(match({sku:'34100028',external_id:'99999999'}),null);
  assert.equal(match({sku:'34100028',external_id:'3960'}),null);
  assert.equal(match({sku:'34100028',barcode:'0000000'}),null);
  const duplicate=index.enrich({rows:[{sku:'34100028'}],excluded:[{sku:'34100028',external_id:'1501'}]});
  assert.equal(duplicate.rows[0].xmlCatalog,null);
  const bowl=duplicate.excluded[0].xmlCatalog;
  assert.deepEqual(bowl.path,['Корма','Сухие','Для кошек']);
  assert.equal(bowl.vendor,'BOWL WOW');
  assert.ok(bowl.features.some(([k,v])=>k==='Состав'&&v.length>2000));
  assert.deepEqual(bowl.features.filter(([k])=>k==='Вкус').map(([,v])=>v),['С курицей','С индейкой','С тыквой']);
  for(const sku of ['680011','680066','765041','892213','892206']){
    const entry=match({sku});
    assert.deepEqual(entry.path,['Нераспределенное']);
    assert.deepEqual(Object.keys(entry).sort(),['features','path','vendor']);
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

test('После перезапуска восстанавливаются проверенные параметры своего источника, независимо от даты чтения прайса',async()=>{
  const cache=new Map(),seed=parse(fixture());
  const request=async()=>new Response(fixture('Новый','2026-03-01'));
  const first=create({url,cache,seed,request});
  await first.refresh();
  assert.equal(cache.size,1);
  assert.ok(!JSON.stringify([...cache.values()]).includes(url));
  const report={rows:[{id:1,sku:'00-А0',cents:1456}],expected:1,readOnly:true,source:'v2'};
  const next=create({url,seed,cache}).enrich(report);
  assert.equal(next.xmlSource,'cache');
  assert.equal(next.rows[0].xmlCatalog.features[0][1],'Новый');
  const snapshot=build(next,'v2',Date.now());
  assert.equal(snapshot.xmlAt,'2026-03-01');
  assert.equal(snapshot.pricesAt,null);
  assert.equal(snapshot.products[0].owner,1456);
  const other=create({url:url.replace('fixture','changed'),seed,cache}).enrich(report);
  assert.equal(other.xmlSource,'seed');
  assert.equal(other.rows[0].xmlCatalog.features[0][1],'Корм');
});

test('Текст документа, в том числе URL, остаётся текстом. Адрес XML-выгрузки исключён',()=>{
  const sample=fixture().toString().replace('Номер ДС 1','https://example.org/sample.pdf');
  const seed=parse(Buffer.from(sample));
  const first=create({seed}).enrich({rows:[{sku:'00-А0'}]}).rows[0].xmlCatalog;
  assert.ok(first.features.some(([k,v])=>k==='Разрешительные документы'&&v==='https://example.org/sample.pdf'));
  assert.doesNotMatch(JSON.stringify(seed),/private|href|<a /);
  assert.throws(()=>parse(Buffer.from(sample.replace('https://example.org/sample.pdf',url))));
});

test('Срез сохраняет каждую исходную пару и полные пути, без вывода полей из названия или веса',()=>{
  const data=require('../catalogXmlData.cts');
  const items=data.rows.map(([external_id,sku])=>({external_id,sku}));
  const {rows}=create().enrich({rows:items});
  assert.equal(rows.length,2421);
  const all=rows.map(p=>p.xmlCatalog);
  const pairs=all.flatMap(p=>p.features);
  assert.equal(pairs.length,24200);
  assert.equal(new Set(pairs.map(([name])=>name)).size,15);
  assert.equal(new Set(all.map(c=>c.vendor)).size,200);
  assert.equal(new Set(all.map(c=>JSON.stringify(c.path))).size,36);
  assert.ok(all.every(c=>c.vendor&&c.path.length&&Object.keys(c).length===3));
  assert.doesNotMatch(JSON.stringify(data),/yandex_market|<a href|<picture>|<price>/);
});
