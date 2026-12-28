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

const led=require('../src/services/v2/led');
test('CALC-05 AC-54-01 AC-54-02 · основание подарков по всем товарам выигравшей акции',()=>{
 const rows=[{...a,id:1,qty:4},{...b,id:2,qty:2},{id:3,sku:'c',qty:2,unit:10000},
   {id:4,sku:'other',qty:1,unit:9000},{...a,id:5,selected:false}];
 const promo={...rule,skus:['a','b','c'],min:125000,free:2};
 const q=C.points(C.quote(rows,[promo,{...rule,id:2,mode:'percent',bps:100}]),10,15);
 const prices=[{id:1,unit:20000},{id:2,unit:15000},{id:3,unit:10000}];
 const expected={ids:[1,2,3],required:4,minimum:125000,prices};
 assert.equal(q.lines[0].offer,undefined);
 assert.deepEqual(q.lines.map(l=>l.gift),[0,2,2,0]);
 const stored=led.lineSnapshot({turnover:q.total-1000,redeem:10},q.lines);
 for(const lines of [q.lines,stored]){
   for(const i of [0,3])assert.ok(!('giftBasis' in lines[i]));
   for(const i of [1,2])assert.deepEqual(lines[i].giftBasis,expected);
 }
 assert.deepEqual(stored.map(l=>[l.unit,l.discount]),[[20000,0],[15000,30000],[10000,20000],[9000,0]]);
 q.lines[1].giftBasis.prices[0].unit=1;
 assert.deepEqual(stored[1].giftBasis,expected);
 const repriced=C.quote(q.lines,[{...rule,mode:'percent',bps:500}]);
 assert.ok(repriced.lines.every(l=>!('giftBasis' in l)));
});

test('CALC-05 AC-54-02 · раздельные наборы при общем пороге стоимости',()=>{
 const rows=[{...a,id:1,qty:6},{...b,id:2,qty:3}];
 const prices=rows.map(({id,unit})=>({id,unit}));
 const q=C.quote(rows,[{...rule,mix:false,min:150000}]);
 assert.deepEqual(q.lines.map(l=>l.giftBasis),[
   {ids:[1],required:4,minimum:150000,prices},
   {ids:[2],required:2,minimum:150000,prices}
 ]);
 const capped=C.quote(rows,[{...rule,repeat:1}]);
 assert.deepEqual(capped.lines[1].giftBasis,{ids:[1,2],required:2,minimum:0,prices});
});

test('CALC-05 · повтор старой редакции без условий подарка не меняет снимок',async()=>{
 const q=C.points(C.quote([{...a,id:1}],[rule]),0,0);
 const quote={userId:7,kind:'owner',turnover:q.total,redeem:0,tier:{name:'Старт'}};
 const legacy=[{id:1,qty:3,gift:1,cash:40000,redeemed:0}];
 assert.deepEqual(led.lineSnapshot(quote,legacy),legacy);
 const snapshot={...quote,lines:legacy};
 const db={query:async sql=>{
   assert.match(sql,/^SELECT /);
   return {rows:[{user_id:7,kind:'owner',revision:2,snapshot}]};
 }};
 const input={userId:7,kind:'owner',orderId:10,quote,lines:q.lines,revision:2};
 assert.equal(await led.amend(db,input),snapshot);
 snapshot.lines=led.lineSnapshot(quote,q.lines);
 await assert.rejects(led.amend(db,{...input,lines:[{...q.lines[0],unit:19000}]}),{levelStatus:409});
});
