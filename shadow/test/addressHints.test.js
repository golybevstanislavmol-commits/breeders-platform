'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHints}=require('../addressHints');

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

test('Do not send uncertain text, unmarked names, a partial place or extra form fields',async()=>{
  const {calls,suggest}=fixture();
  for(const body of [
    {city:'Иванов Иван',street:address.street},{city:'Иванов'},{street:'Иван'},
    {street:'Анна'},{street:'Иван Петров, Москва, Тверская, 13'},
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
