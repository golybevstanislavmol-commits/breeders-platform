'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const https=require('node:https');
const {randomUUID}=require('node:crypto');
const {Readable}=require('node:stream');
const {EventEmitter}=require('node:events');
const {create}=require('../staffDirectory.cts');
const env={SHADOW_MODE:'mirror',SHADOW_ONEC_URL:'https://example.invalid/ut/odata/$metadata',
  SHADOW_ONEC_USER:'fixture',SHADOW_ONEC_PASSWORD:'fixture-password'};
function fake(t,respond){
  const calls=[];
  t.mock.method(https,'get',(url,options,receive)=>{
    calls.push({url,options});
    const {status=200,body}=respond(url.searchParams);
    const res=Readable.from([Buffer.from(JSON.stringify(body))]);
    res.statusCode=status;
    res.headers={'content-type':'application/json'};
    queueMicrotask(()=>receive(res));
    return new EventEmitter();
  });
  return calls;
}
function employee(Description,fields={}){
  return {Ref_Key:randomUUID(),Description,DeletionMark:false,Недействителен:false,unused:'secret',...fields};
}
test('Справочник ищет действующих в 1С по частям ФИО и GUID. Список общий на минуту, подтверждение всегда свежее',async t=>{
  let now=10;
  const rows=[employee('Семёнова Мария'),employee('Мария Семенова'),employee('Иванов Пётр'),
    employee('Уволен',{Недействителен:true}),employee('Удалён',{DeletionMark:true})];
  const calls=fake(t,params=>{
    const key=params.get('$filter').match(/guid'([a-f0-9-]+)'/)?.[1];
    return {body:{value:key?rows.filter(u=>u.Ref_Key===key):rows.slice(Number(params.get('$skip')))}};
  });
  const directory=create(env,{clock:()=>now});
  assert.deepEqual(await directory.search('   '),[]);
  assert.equal(await directory.byId('foo'),null);
  assert.equal(calls.length,0);
  const [all,match]=await Promise.all([directory.list(),directory.search('   маР  СЕМЕНОВ ')]);
  assert.equal(all.length,3);
  assert.equal(match.length,2);
  assert.deepEqual(match,all.filter(u=>u.label.includes('Мария')));
  assert.ok(all.every(u=>Object.keys(u).sort().join(',')==='label,ref'));
  assert.equal(calls.length,2);
  now+=59999;
  assert.equal((await directory.search('петр'))[0].ref,rows[2].Ref_Key);
  assert.equal(calls.length,2);
  now++;
  await directory.list();
  assert.equal(calls.length,4);
  const first=rows[0];
  assert.deepEqual(await directory.search(first.Ref_Key.toUpperCase()),[{ref:first.Ref_Key,label:first.Description}]);
  first.Недействителен=true;
  assert.equal(await directory.byId(first.Ref_Key),null);
  assert.equal(calls.length,6);
  assert.equal((await directory.list()).length,2);
  assert.equal(calls.length,8);
  for(const {url,options} of calls){
    assert.equal(options.method,'GET');
    assert.equal(options.rejectUnauthorized,true);
    assert.equal(decodeURIComponent(url.pathname),'/ut/odata/Catalog_Пользователи');
    assert.equal(url.searchParams.get('$select'),'Ref_Key,Description,Недействителен,DeletionMark');
    assert.match(url.searchParams.get('$filter'),/^DeletionMark eq false and Недействителен eq false( and Ref_Key eq guid'[a-f0-9-]+')?$/);
  }
});
test('Недоступный или неполный справочник не выдаёт частичные данные и служебные ошибки',async t=>{
  let mode=0;
  const other=employee('Другая запись');
  const calls=fake(t,()=>{
    if(mode===0)return {status:403,body:{message:'secret'}};
    if(mode===1)return {body:{value:[other],'@odata.nextLink':'https://example.invalid/secret'}};
    return {body:{value:[other]}};
  });
  const directory=create(env);
  const unavailable={message:'staff_directory_unavailable'};
  await assert.rejects(create({...env,SHADOW_MODE:'training'}).list(),unavailable);
  assert.equal(calls.length,0);
  await assert.rejects(directory.byId(randomUUID()),{...unavailable,httpStatus:403});
  mode=1;
  await assert.rejects(directory.list(),unavailable);
  mode=2;
  await assert.rejects(directory.search('Другая'),unavailable); // repeat page
  assert.equal(await directory.byId(randomUUID()),null);
});
