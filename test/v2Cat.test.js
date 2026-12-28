const test=require('node:test');
const assert=require('node:assert/strict');
const C=require('../src/services/v2/cat');
test('CAT-01 AC-04-05 AC-17-01 AC-17-02 AC-33-02 AC-35-01 AC-49-02 · порядок',async()=>{
 assert.equal((await C.ranking({}, {recommended:'gone',available:['B']})).first,'B');
 const x=[{id:1},{id:2},{id:3}];
 assert.deepEqual(C.rank(x,[2],[3]).map(p=>p.id),[2,3,1]);
});
test('CAT-02 AC-18-01 AC-33-03 AC-33-04 AC-33-05 AC-33-07 · фасовки',async()=>{
 const items=[{kg:1,cost:100,in_stock:false},{kg:15,cost:800},{kg:8,cost:500}];
 assert.equal((await C.variant({}, {available:items})).kg,8);
});
test('CAT-03 AC-35-02 AC-35-03 AC-35-04 AC-35-05 AC-35-06 AC-35-07 AC-49-01 · один артикул',async()=>{
 assert.equal((await C.filter({}, {variants:[['puppy'],['15kg']],query:['puppy','15kg']})).matches,0);
 assert.equal((await C.filter({}, {variants:[['puppy','15kg']],query:['puppy','15kg']})).matches,1);
});
test('CAT-04 AC-06-01 AC-36-01 AC-36-02 AC-36-03 AC-36-06 AC-49-03 · сведения по выбранному варианту',async()=>{
 assert.deepEqual((await C.details({}, {sku:'A',photos:{B:['other']}})).gallery,[]);
 assert.deepEqual(C.similar({id:1,similar:[3],pet:'Кот'},[{id:2,pet:'Пёс'},{id:3,pet:'Кот'}]).map(x=>x.id),[3]);
});
test('CAT-05 AC-36-07 · история и избранное независимы',async()=>{
 assert.deepEqual(await C.favorites({}, {favorite:'A15',cleared:true}),{favorites:['A15'],recent:[]});
});
