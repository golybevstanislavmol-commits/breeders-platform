'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const run=(...args)=>require('../src/services/v2/returnGift').review(...args);

// Two paid tins of A, one free B and another paid A in the same pool.
const basis={ids:[1,2],required:2,minimum:0,prices:[{id:1,unit:20000},{id:2,unit:15000}]};
const articles=[{id:1,qty:3,gift:0},{id:2,qty:1,gift:1,giftBasis:basis},{id:3,qty:2,gift:0}];
const first={claim_id:7,product:1,id:100};
const second={claim_id:8,product:1,id:101};
const state=(id=7,status='pending')=>({id,status});

test('CALC-05 AC-54-02 · разные вкусы, запас по количеству и две заявки, влияющие друг на друга',()=>{
  const states=[state(),state(8)];
  assert.equal(run(articles,7,states,[first,second],[]),null);
  const approved=[state(),state(8,'approved')];
  const decision=run(articles,7,approved,[first,second],[]);
  assert.deepEqual(decision.gifts.map(p=>p.id),[2]);
  assert.equal(decision.event,null);
  for(const excluded of [{kept:'Оставил'},{voided:true},{product:3}]){
    assert.equal(run(articles,7,approved,[first,{...second,...excluded}],[]),null);
  }
  assert.equal(run(articles,7,[state(),state(8,'closed')],[{...first,product:3},second,second],[]),null);
});

test('CALC-05 AC-54-02 · исходный порог, старое основание, пересмотр и устаревшее согласование',()=>{
  const changed=[articles[0],{...articles[1],giftBasis:{...basis,minimum:56000}}];
  const items=[first];
  const risk=run(changed,7,[state()],items,[]);
  assert.ok(risk);
  const saved={id:5,claim_id:7,action:'gift',info:{scope:risk.scope,decision:'kept'}};
  assert.equal(run(changed,7,[state()],items,[saved]).event.id,5);
  assert.equal(run(changed,7,[state()],items,[{...saved,id:6,action:'resubmit'},saved]).event,null);
  assert.equal(run(changed,7,[state(),state(8,'approved')],[first,second],[saved]).event,null);
  assert.ok(run([articles[0],{...articles[1],giftBasis:null}],7,[state()],items,[]).legacy);
  assert.equal(run([articles[0]],7,[state()],items,[]),null);
});


test('CALC-05 AC-54-02 · после возврата изменился вкус подарка в группе при том же количестве наборов',()=>{
  const calc=require('../src/services/v2/calc');
  const led=require('../src/services/v2/led');
  const products=[{id:1,unit:20000,qty:3,sku:'A'},{id:2,unit:15000,qty:1,sku:'B'}];
  const offer={id:11,skus:['A','B'],mode:'bundle',mix:true,buy:2,free:1,repeat:3,method:'groups'};
  const cart=calc.points(calc.quote(products,[offer]),0,0);
  const frozen=led.lineSnapshot({turnover:cart.total,redeem:0},cart.lines);
  assert.deepEqual(frozen.map(p=>p.gift),[1,0]);
  assert.equal(run(frozen,7,[state()],[{...first,product:2}],[]),null);
  assert.deepEqual(run(frozen,7,[state()],[first],[])?.gifts.map(p=>p.id),[1]);
});
