'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHints}=require('../addressHints.mts');

const configured={SHADOW_YANDEX_SUGGEST_KEY:'unit-test-key',RAILWAY_PUBLIC_DOMAIN:'ll-shadow-test.up.railway.app',
  SHADOW_MODE:'mirror',DADATA_TOKEN:'ignored',YANDEX_GEOCODER_KEY:'ignored',YANDEX_GEOCODER_ENABLED:'1'};
const address={city:'Москва',street:'ул. Тверская, д. 13'};
const live=()=>({interactive:true,session:{}});
function row(house='13'){
  const values=[['COUNTRY','Россия'],['LOCALITY','Москва'],['STREET','Тверская улица'],
    ...(house?[['HOUSE',house]]:[]),['APARTMENT','hidden-apartment']];
  return {title:{text:'hidden-title'},address:{component:values.map(([kind,name])=>({name,kind:[kind]}))}};
}
function fixture({response,env=configured}={}){
  const calls=[];
  let now=0;
  const request=async(url,options)=>{
    calls.push({url:new URL(url),options});
    return response?response():{ok:true,status:200,json:async()=>({results:[row(),row(''),row()]})};
  };
  const suggest=createHints({env,request,clock:()=>now});
  return {suggest,calls,advance:n=>{now+=n}};
}

test('Shadow hints use only the approved endpoint, root referer and address through the building',async()=>{
  const {calls,suggest}=fixture();
  const data=await suggest({...address,token:'not-for-provider'},live());
  assert.equal(calls.length,1);
  const {url,options}=calls[0];
  assert.equal(url.origin+url.pathname,'https://suggest-maps.yandex.ru/v1/suggest');
  assert.equal(url.searchParams.get('text'),'Москва, ул. Тверская, д. 13');
  assert.equal(url.searchParams.get('apikey'),configured.SHADOW_YANDEX_SUGGEST_KEY);
  assert.deepEqual(options.headers,{Referer:'https://ll-shadow-test.up.railway.app/'});
  assert.equal(options.method,'GET');
  assert.equal(options.redirect,'error');
  assert.ok(options.signal instanceof AbortSignal);
  assert.doesNotMatch(url.href+JSON.stringify(options),/not-for-provider|ignored/);
  assert.equal(data.complete,true);
  assert.equal(data.matched,false);
  assert.deepEqual(data.choices.filter(c=>c.source==='Яндекс Геосаджест'),[
    {city:'Москва',street:'Тверская улица, 13',source:'Яндекс Геосаджест',hasHouse:true},
    {city:'Москва',street:'Тверская улица',source:'Яндекс Геосаджест',hasHouse:false}
  ]);
  assert.doesNotMatch(JSON.stringify(data),/unit-test-key|not-for-provider|hidden-/);
});

test('Single-line and split fields stop before private details, including glued suffixes',async()=>{
  const {calls,suggest}=fixture();
  const cases=[
    [{city:'Москва',street:'ул. Тверская, д. 13к2кв999, домофон 942'},'Москва, ул. Тверская, д. 13к2'],
    [{city:'',street:'Москва ул. Ленина 5, корпус 2, стр. 3, получатель Иванов'},'Москва, ул. Ленина, 5, корпус 2, стр. 3'],
    [{street:'Москва, Лесная 15Аквартира 944, тел. +79000000000'},'Москва, Лесная 15А'],
    [{street:'г. Москва, ул. Ленина, д. 12к3стр2подъезд5'},'Москва, ул. Ленина, д. 12к3стр2'],
    [{city:'',street:'г. Москва, Варшавское шоссе д. 94'},'Москва, Варшавское шоссе д. 94'],
    [{city:'Москва',street:'проспект Мира, 16с1, кв. 123'},'Москва, проспект Мира, 16с1'],
    [{street:'Москва, проспект Мира, 16к2с1, домофон 123'},'Москва, проспект Мира, 16к2с1'],
    [{city:'',street:'г. Москва, Варшавское шоссе д. 94, кв. 72, подъезд 2'},'Москва, Варшавское шоссе д. 94'],
    [{street:'Санкт-Петербург, Невский проспект, 33, позвоните заранее'},'Санкт-Петербург, Невский проспект, 33'],
    [{street:'Московская область, г. Химки, ул. 9 Мая, д. 4, этаЖ 8'},'Московская область, Химки, ул. 9 Мая, д. 4'],
    [{city:'Москва',street:'Тверск'},'Москва, Тверск']
  ];
  for(const tail of ['офис 9','под-д 9','этаж 9','домофон 9','кв9',' +79000000000',', test@example.invalid',
    ', Иван Петров',', 987',', комментарий оставить на столе','; код 987',' Пётр',' подъезд 5']){
    cases.push([{city:'Москва',street:address.street+tail},'Москва, ул. Тверская, д. 13']);
  }
  for(const [input,expected] of cases){
    const before=calls.length;
    await suggest(input,live());
    assert.equal(calls.length,before+1);
    assert.equal(calls.at(-1).url.searchParams.get('text'),expected);
  }
});

test('Геосаджест ищет дома без улицы в деревнях вне списка зон, в том числе после выбора поселения',async()=>{
  const parts=[['COUNTRY','Россия'],['PROVINCE','Московская область'],['LOCALITY','Домодедово'],
    ['LOCALITY','деревня Ляхово'],['HOUSE','22']];
  const house={tags:['house'],address:{component:parts.map(([kind,name])=>({kind:[kind],name}))}};
  const {calls,suggest}=fixture({response:()=>Response.json({results:[house]})});
  const city='Московская область, Домодедово, деревня Ляхово';
  for(const [input,query] of [
    [{street:'ляхово 22'},'Ляхово, 22'],
    [{street:'ляхово'},'Ляхово'],
    [{street:'Ляхово, домофон 222'},'Ляхово'],
    [{street:'д. Ляхово, 22, кв. 9, подъезд 3'},'д. Ляхово, 22'],
    [{city:'Ляхово',street:'22'},'Ляхово, 22'],
    [{city:'Рязань',street:'дом 17'},'Рязань, дом 17'],
    [{city,street:'22'},city+', 22'],
    [{street:city+', 22, домофон 111'},city+', 22'],
    [{street:'Московская область, городской округ Домодедово, деревня Ляхово, дом 22'},
      'Московская область, городской округ Домодедово, деревня Ляхово, дом 22'],
    [{street:'Солосцово, ул. Солнечная, 3'},'Солосцово, ул. Солнечная, 3'],
    [{street:'Тверская улица 12, кв. 65'},'Тверская улица 12']
  ]){
    const count=calls.length;
    const result=await suggest(input,live());
    assert.equal(calls.length,count+1,query);
    assert.equal(calls.at(-1).url.searchParams.get('text'),query);
    assert.deepEqual(result.choices[0],{city,street:'22',hasHouse:true,source:'Яндекс Геосаджест'});
  }
  const offline=await fixture({env:{}}).suggest({street:'ляхово 22, квартира 456'},live());
  assert.equal(offline.offline,true);
  assert.deepEqual(offline.choices,[{city:'Ляхово',street:'22',hasHouse:true,source:'Введённый адрес'}]);
  const {house:forQuote}=require('../logisticsGeo.cts');
  assert.deepEqual(forQuote({city,street:'22, домофон 123'}),{city,street:'22'});
});

test('Улица без номера дома ищется и при пустом городе. Локально город не угадывается',async()=>{
  const {calls,suggest}=fixture({response:()=>Response.json({results:[]})});
  for(const street of ['Проспект мира ', 'Тверская улица', 'ул. Тверск', 'пр-т Мира']){
    const result=await suggest({city:'',street},live());
    assert.equal(calls.at(-1)?.url.searchParams.get('text'),street.trim());
    assert.deepEqual(result.choices,[]);
  }
  const partial=await suggest({city:'Москва',street:'Проспект мира '},live());
  assert.equal(calls.at(-1).url.searchParams.get('text'),'Москва, Проспект мира');
  assert.equal(partial.choices[0].hasHouse,false);
  assert.equal(partial.complete,false);
  const repeated=await fixture().suggest({city:'Москва',street:'Тверская улица 13'},live());
  assert.equal(repeated.choices.filter(x=>x.hasHouse).length,1);
  assert.equal(repeated.choices[0].source,'Яндекс Геосаджест');
});

test('Город из анкеты вне зон доставки распознаётся в строке и отдельных полях',async()=>{
  const {calls,suggest}=fixture({response:()=>Response.json({results:[]})});
  for(const city of ['Зеленоград','Владивосток','Троицк, Москва','Севастополь']){
    const street='проспект Мира, 16с1';
    for(const input of [{city,street},{street:city+', '+street+', кв. 901'}]){
      const before=calls.length;
      const result=await suggest(input,live());
      assert.equal(calls.length,before+1,JSON.stringify(input));
      assert.equal(calls.at(-1).url.searchParams.get('text'),city+', '+street);
      assert.deepEqual(result.choices,[{city,street,hasHouse:true,source:'Введённый адрес'}]);
      assert.equal(result.matched,false);
    }
    const local=await suggest({city});
    assert.ok(local.choices.some(c=>c.city===city),city);
  }
});

test('Нестандартный город из карточки клиента не мешает искать отдельно введённую улицу',async()=>{
  const {calls,suggest}=fixture();
  for(const [city,street,query] of [
    ['Троицк','Проспект мира ','Проспект мира'],
    ['МСК','Проспект мира ','Проспект мира'],
    ['Московская обл., Москва','Тверская, 13, кв. 908','Тверская, 13'],
    ['Москва и МО','ул. Тверск','ул. Тверск'],
    ['Внесправочниковск','ул. Тверская, д. 13к2кв999, домофон 942','ул. Тверская, д. 13к2']
  ]){
    const before=calls.length;
    const result=await suggest({city,street},live());
    assert.equal(calls.length,before+1,city);
    assert.equal(calls.at(-1).url.searchParams.get('text'),query);
    assert.ok(result.choices.length);
    assert.ok(result.choices.every(c=>c.source==='Яндекс Геосаджест'));
    assert.equal(result.complete,false);
  }
  const before=calls.length;
  for(const body of [
    {street:'Внесправочниковск, ул. Тверская, д. 13'},
    {city:'МСК',street:'13'}, {city:'МСК',street:'Петрова, дом 22'},
    {city:'МСК',street:'ул. Тверская, д. 9991234567'},
    {city:'МСК',street:address.street,flat:'1'},
    {city:['МСК'],street:address.street}, {city:'М'.repeat(121),street:address.street},
    {city:'МСК\n',street:address.street}, {city:'МСК',street:'ул. Тверская\n13'}
  ])await suggest(body,live());
  assert.equal(calls.length,before);
});

test('Do not send uncertain text, unmarked names, a partial place or extra form fields',async()=>{
  const {calls,suggest}=fixture();
  for(const body of [
    {city:'Иванов Иван',street:address.street},{city:'Иванов'},{street:'Иван'},
    {street:'Анна'},{street:'Иван Петров, Москва, Тверская, 13'},
    {street:'Иванов 22'},{street:'Ляхово Иван Петров 22'},{street:'Ляхово 9991234567'},
    {street:'Анна 22'},{street:'код 222'},{street:'Петрова, дом 22'},
    {city:'Москва',street:'Иван Иванов, 7'},{city:'Москва',street:'ул. Алексей'},
    {city:'Москва',street:'Тверская д. 9991234567'},
    {city:'Москва',street:'тел. 9991234567'},{city:'Москва',street:'test@example.invalid'},
    {city:'Москва',street:'комментарий оставить у входа'},{city:'Москва',street:'ул. Тверская\nд.13'},
    {city:'Москва',street:'https://example.invalid/'},{city:'Москва',street:['foo']},
    {...address,flat:'9'}, {...address,comment:'текст'}, {city:'М'.repeat(121)}
  ])await suggest(body,live());
  const local=await suggest({city:'Моск'},live());
  assert.equal(local.choices[0].city,'Москва');
  assert.equal(calls.length,0);
});

test('Noninteractive checks, training, missing credentials and invalid hosts remain fully local',async()=>{
  const {calls,suggest}=fixture();
  for(const context of [undefined,{}, {interactive:true},{session:{}},{interactive:'yes',session:{}}]){
    const data=await suggest({...address,street:address.street+', кв. 942, домофон 985'},context);
    assert.equal(data.complete,true);
    assert.equal(data.choices[0].street,address.street);
    assert.doesNotMatch(JSON.stringify(data),/942|985/);
  }
  assert.equal(calls.length,0);
  for(const extra of [{SHADOW_MODE:'training'},{SHADOW_YANDEX_SUGGEST_KEY:''},{RAILWAY_PUBLIC_DOMAIN:'invalid.invalid/path'}]){
    const t=fixture({env:{...configured,...extra}});
    assert.equal((await t.suggest(address,live())).complete,true);
    assert.equal(t.calls.length,0);
  }
});

test('On an outage use the local answer and rely on the existing provider cooldown',async()=>{
  for(const response of [()=>{throw Error('unit-test-key')},()=>({ok:false,status:429})]){
    const {calls,suggest}=fixture({response});
    for(let n=0;n<2;n++){
      const answer=await suggest(address,live());
      assert.equal(answer.choices[0].street,address.street);
      assert.doesNotMatch(JSON.stringify(answer),/unit-test-key/);
    }
    assert.equal(calls.length,1);
  }
});

test('Rate limiting isolates users and limits simultaneous and total traffic without disabling local parsing',async()=>{
  const {calls,suggest,advance}=fixture();
  const context=live();
  for(let n=0;n<9;n++)assert.equal((await suggest(address,context)).complete,true);
  assert.equal(calls.length,5);
  await suggest(address,live());
  assert.equal(calls.length,6);
  advance(1100);
  await suggest(address,context);
  assert.equal(calls.length,7);
  for(let n=0;n<120;n++)await suggest(address,live());
  assert.equal(calls.length,120);
  advance(60001);
  await suggest(address,context);
  assert.equal(calls.length,121);
  let release;
  const gate=new Promise(r=>{release=r});
  const burst=fixture({response:()=>gate});
  const jobs=Array.from({length:10},()=>burst.suggest(address,live()));
  await new Promise(resolve=>setImmediate(resolve));
  release({ok:false,status:503});
  assert.ok((await Promise.all(jobs)).every(r=>r.complete));
  assert.equal(burst.calls.length,4);
});

test('A private diagnostic exposes only provider status and only when asked by the server',async()=>{
  const {calls,suggest}=fixture();
  const debug={...live(),diagnostics:true};
  assert.equal((await suggest(address,debug)).providerStatus,200);
  assert.equal((await suggest(address,live())).providerStatus,undefined);
  assert.equal((await suggest({...address,diagnostics:true},live())).providerStatus,undefined);
  assert.equal((await suggest(address,{diagnostics:true})).providerStatus,null);
  assert.equal(calls.length,2);
  const limited=fixture({response:()=>({ok:false,status:403})});
  assert.equal((await limited.suggest(address,debug)).providerStatus,403);
  assert.equal((await limited.suggest(address,debug)).providerStatus,-1);
  const offline=fixture({response:()=>{throw Error('offline')}});
  assert.equal((await offline.suggest(address,debug)).providerStatus,0);
});

test('Offline indicator distinguishes provider success, outage, cooldown and missing credentials',async()=>{
  const service=fixture();
  assert.equal((await service.suggest(address,live())).offline,false);
  const local=fixture({env:{...configured,SHADOW_YANDEX_SUGGEST_KEY:''}});
  assert.equal((await local.suggest(address,live())).offline,true);
  assert.equal((await local.suggest(address)).offline,undefined);
  assert.equal((await local.suggest({city:'Моск'},live())).offline,undefined);
  assert.equal(local.calls.length,0);
  for(const response of [()=>({status:429,ok:false}),()=>({status:500,ok:false}),()=>{throw Error('offline')}]){
    const f=fixture({response});
    for(let i=0;i<2;i++)assert.equal((await f.suggest(address,live())).offline,true);
    assert.equal(f.calls.length,1);
  }
});

test('Forbidden responses expose only a fixed category in private diagnostics',async()=>{
  for(const [message,reason] of [
    ['Forbidden by HTTP referrer restriction','referer'],
    ['Недопустимый домен','referer'],
    ['IP address is not allowed for this key','ip'],
    ['ApiKeyQuotaExceeded','quota'],
    ['Invalid API key','key'],
    ['Неверный ключ','key'],
    ['Forbidden','denied'],
    ['Неизвестная ошибка','unknown']
  ]){
    const response=()=>new Response(JSON.stringify({message,detail:'sensitive-placeholder unit-test-key'}),{status:403});
    const f=fixture({response});
    const liveAnswer=await f.suggest(address,live());
    assert.equal(liveAnswer.offline,true);
    assert.ok(!('providerReason' in liveAnswer)&&!('providerStatus' in liveAnswer));
    const paused=await f.suggest(address,{...live(),diagnostics:true});
    assert.equal(paused.providerStatus,-1);
    assert.equal(paused.providerReason,reason);
    assert.equal(f.calls.length,1);
    const diagnostic=await fixture({response}).suggest(address,{...live(),diagnostics:true});
    assert.equal(diagnostic.providerStatus,403);
    assert.equal(diagnostic.providerReason,reason);
    for(const answer of [liveAnswer,paused,diagnostic]){
      assert.doesNotMatch(JSON.stringify(answer),/sensitive-placeholder|unit-test-key/);
      assert.ok(!JSON.stringify(answer).includes(message));
    }
  }
});

test('Local parsing preserves a city, street and building, including a house without a preceding comma',async()=>{
  const f=fixture({env:{}});
  for(const [city,street] of [
    ['Москва','ул. Дыбенко 9'],['Рязань','ул. Чапаева 12'],
    ['Санкт-Петербург','Невский проспект 13'],['Казань','ул. Баумана, д. 4'],
    ['Омск','улица Ленина, д. 9 к. 1'],['Московская область, Химки','улица Мира 6']
  ]){
    for(const input of [{city,street},{street:city+', '+street+', кв. 901, домофон 593'}]){
      const result=await f.suggest(input,live());
      assert.deepEqual(result.choices[0],{city,street,source:'Введённый адрес',hasHouse:true});
      assert.equal(result.complete,true);
      assert.equal(result.matched,false);
      assert.doesNotMatch(JSON.stringify(result),/901|593|Яндекс/);
    }
  }
  assert.equal((await f.suggest({street:'Москва, ул. Дыб'},live())).choices[0].hasHouse,false);
  const prefix=await f.suggest({city:'Нижний Нов'},live());
  assert.ok(prefix.choices.some(c=>c.city.includes('Нижний Новгород')));
  assert.equal(f.calls.length,0);
});
