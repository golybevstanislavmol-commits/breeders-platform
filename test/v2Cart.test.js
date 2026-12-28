const test=require('node:test');
const assert=require('node:assert/strict');
const C=require('../src/services/v2/cart');
test('CART-01 AC-05-03 AC-05-06 AC-38-01 AC-38-02 AC-41-01 · доступ к сумме',async()=>{
 assert.equal((await C.pending({}, {pending:true,qty:5})).amount,null);
});
test('CART-02 AC-38-03 AC-38-04 AC-38-05 AC-38-06 AC-38-07 · отложенные и выбранные',async()=>{
 assert.deepEqual(await C.selection({}, {held:5,added:1,choice:'new'}),{ordered:1,held:5});
 assert.deepEqual(await C.selection({}, {held:5,added:1,choice:'all'}),{ordered:6,held:0});
});
test('CART-03 AC-39-01 AC-39-02 AC-39-03 AC-39-04 AC-39-05 AC-39-06 · варианты замены',async()=>{
 for(const [mode,n] of [['add',5],['set',3]])assert.equal((await C.replace({}, {old:2,replace:3,mode})).result,n);
});
test('CART-04 AC-40-05 AC-40-07 AC-41-03 · ручное списание и максимум',async()=>{
 for(const [manual,n] of [[500,320],['max',500]])assert.equal((await C.redeem({}, {manual,limits:[500,320,500]})).selected,n);
});
test('CART-05 AC-41-02 AC-41-05 AC-41-06 · устаревшая версия корзины',async()=>{
 assert.equal((await C.revision({}, {expected:6,actual:8})).conflict,true);
});
