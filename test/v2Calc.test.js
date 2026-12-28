const test=require('node:test');
const assert=require('node:assert/strict');
const C=require('../src/services/v2/calc');
const rule={id:1,title:'Три банки',mode:'bundle',buy:2,free:1,mix:true,repeat:20,method:'lowest',skus:['a','b']};
const line=(sku,qty,unit)=>({id:sku,sku,qty,unit});
const a=line('a',3,20000),b=line('b',3,15000);
test('CALC-01 AC-34-01 AC-34-02 AC-18-02 · только выбранный артикул и группа',async()=>{
 assert.equal((await C.pack({}, {selected:10,discountPack:15})).discount,0);
 assert.equal(C.eligible({...rule,kind:'owner',tier:'Старт'},{kind:'breeder',tier:'Старт'}),false);
 assert.equal(C.matches(b,{...rule,skus:['a']}),false);
 assert.equal(C.quote([a],[{...rule,mode:'percent',bps:2000}]).total,48000);
});
test('CALC-02 AC-34-03 AC-34-04 AC-34-05 AC-40-01 · наборы, ограничения, разные вкусы',async()=>{
 assert.equal((await C.gift({}, {unit:15000,qty:6,buy:2,free:1})).total,60000);
 assert.equal(C.quote([a,b],[rule]).total,75000);
 assert.equal(C.quote([a,b],[{...rule,method:'groups'}]).total,70000);
 assert.equal(C.quote([a,b],[{...rule,mix:false}]).total,70000);
 assert.equal(C.quote([a,b],[{...rule,repeat:1}]).total,90000);
 assert.equal(C.quote([line('a',2,15000),line('b',1,14600)],[rule]).total,30000);
});
test('CALC-03 AC-34-06 AC-34-07 AC-49-04 AC-49-05 AC-40-02 · стоимость нажатия и потеря подарка',async()=>{
 assert.equal((await C.delta({}, {cart:[14600,14600],extra:15000})).extraCost,400);
 const selected=[line('a',2,14600)],added=line('b',1,15000);
 assert.deepEqual(C.preview(selected,added,[rule]),{extraCost:400,total:29600,gifts:1,discount:14600});
 assert.equal(C.preview(selected,added,[]).extraCost,15000);
 assert.equal(C.quote(selected,[rule]).gifts,0);
});
test('CALC-04 AC-40-03 AC-40-04 AC-61-02 · совместимость по двум правилам и явный выбор',async()=>{
 assert.deepEqual((await C.stack({}, {selected:['A','B'],compatible:true,overlap:false})).applied,['A','B']);
 const x={...rule,id:1,skus:['a'],combine:true}, y={...x,id:2,skus:['b']};
 assert.equal(C.quote([a,b],[x,y]).applied.length,2);
 assert.deepEqual(C.quote([a,b],[{...x,combine:false},y]).applied,[1]);
 assert.deepEqual(C.quote([a,b],[{...x,combine:false},y],2).applied,[2]);
 assert.deepEqual(C.quote([a,b],[x,{...x,id:2}]).applied,[1]);
});
test('CALC-05 AC-54-01 AC-54-02 · остатки копеек, подарок и доля баллов',async()=>{
 assert.deepEqual((await C.allocation({}, {weights:[1,1,1],discount:2})).shares,[1,1,0]);
 assert.deepEqual(C.apportion([1,1,1],2,['z','b','a']),[0,1,1]);
 const q=C.quote([a,b],[rule]);
 C.points(q,20,13);
 assert.equal(q.lines.reduce((n,l)=>n+l.cash,0),73000);
 assert.equal(q.lines.reduce((n,l)=>n+l.earned,0),13);
 assert.equal(q.lines[1].gift,2);
 assert.equal(C.quote([{...a,selected:false}],[rule]).total,0);
});
