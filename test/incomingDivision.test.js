const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {Stop}=require('../src/onec/exchange');
const {zero}=require('../src/onec/identity');
const {resolve}=require('../src/onec/incomingDivision');

const old=randomUUID(),next=randomUUID();
const doc=id=>({Подразделение_Key:id});
const unit={Ref_Key:next.toUpperCase(),Description:' Продажи ',DeletionMark:false,IsFolder:false};
const rejected=e=>e instanceof Stop&&/подразделени/i.test(e.message);

test('Одинаковые подразделения и пустые ссылки не требуют чтения справочника',async()=>{
 let calls=0;
 const query=()=>{calls++};
 assert.equal(await resolve(doc(old),doc(old.toUpperCase()),query),null);
 for(const before of [undefined,null,'',zero]){
  for(const after of [undefined,null,'',zero]){
   assert.equal(await resolve(doc(before),doc(after),query),null);
  }
 }
 assert.equal(await resolve({}, {},query),null);
 assert.equal(calls,0);
});

test('При смене или заполнении подразделения берём только подтверждённую ссылку и название',async()=>{
 // В неиерархическом справочнике УТ нет поля IsFolder.
 assert.deepEqual(await resolve(doc(old),doc(next),async()=>[
  {Ref_Key:next,Description:'Продажи',DeletionMark:false}]),{id:next,name:'Продажи'});
 for(const prior of [{},doc(zero),doc(old)]){
  let calls=0;
  const x=doc(next.toUpperCase());
  const query=async(entity,fields,filter,top)=>{
   calls++;
   assert.equal(entity,'Catalog_СтруктураПредприятия');
   assert.ok(Array.isArray(fields));
   assert.match(filter,/DeletionMark eq false/);
   assert.ok(filter.includes("Ref_Key eq guid'"+next+"'"));
   assert.equal(top,2);
   return [{...unit,Лишнее:'не сохранять'}];
  };
  assert.deepEqual(await resolve(prior,x,query),{id:next,name:'Продажи'});
  assert.deepEqual(x,doc(next.toUpperCase()));
  assert.equal(calls,1);
 }
});

test('При неверной или пропавшей ссылке останавливаем обмен до обращения к справочнику',async()=>{
 let calls=0;
 const query=()=>{calls++};
 for(const bad of [null,{},doc(null),doc(''),doc(zero),doc('не GUID'),doc({}),doc(10)]){
  await assert.rejects(resolve(doc(old),bad,query),rejected);
 }
 await assert.rejects(resolve(doc('не GUID'),doc(next),query),rejected);
 assert.equal(calls,0);
});

test('Недоступные, неоднозначные, удалённые подразделения и группы не принимаем',async()=>{
 for(const rows of [null,{},[],[unit,unit],[null],[{...unit,Ref_Key:old}],[{...unit,Description:'  '}],
  [{...unit,Description:42}],[{...unit,DeletionMark:true}],[{...unit,DeletionMark:undefined}],[{...unit,IsFolder:true}]]){
  await assert.rejects(resolve(doc(old),doc(next),async()=>rows),rejected);
 }
 await assert.rejects(resolve(doc(old),doc(next),async()=>{throw Error('HTTP500')}),
  e=>rejected(e)&&!e.message.includes('HTTP500'));
 await assert.rejects(resolve(doc(old),doc(next)),rejected);
});
