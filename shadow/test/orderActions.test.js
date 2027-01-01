'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const actions=require('../orderActions.mts');
const changes=require('../orderChanges.cts');
const repeats=require('../deskRepeat.cts');

const ready={status:'new',warehouse:'clear',bank:false,lines:[{qty:1}],total:1200,paid:0,due:1200};
const flags=({canRepeat,canEdit,canPay})=>[canRepeat,canEdit,canPay];
test('Условия заказа и сверка определяют доступность действий независимо от места создания',()=>{
  for(const [patch,expected] of [
    [{},[true,true,true]],
    [{status:'confirmed'},[true,true,true]],
    [{paid:500,due:700},[true,false,true]],
    [{paid:1200,due:0},[true,false,false]],
    [{paid:1300,due:-100},[true,false,false]],
    [{paid:500,due:1200},[true,false,false]],
    [{paid:null},[true,false,false]],
    [{paid:500,due:700,historical:true},[true,false,false]],
    [{provisional:true},[true,true,false]],
    [{historical:true},[true,true,false]],
    [{options:[]},[true,true,false]],
    [{bank:true},[true,false,false]],
    [{bank:null},[true,false,false]],
    [{warehouse:'unknown'},[true,false,false]],
    [{warehouse:'locked'},[true,false,false]],
    [{lines:[]},[false,false,false]],
    [{lines:[{qty:1,offerGift:true},{qty:3,cancelled:true}]},[false,false,false]],
    [{lines:Array(101).fill({qty:1})},[true,false,true]]
  ]){
    const state=actions.decide({...ready,...patch});
    assert.deepEqual(flags(state),expected,JSON.stringify(patch));
    if(!state.canPay&&!state.canEdit)assert.ok(state.reason);
  }
  for(const status of ['cancelled','closed','delivered','partial','warehouse','to_ship','prepared','shipped','unknown']){
    assert.deepEqual(flags(actions.decide({...ready,status})),[true,false,false],status);
  }
});
test('Повтор берёт только платные позиции, сохраняет фасовку и не превращает закрытый заказ в редактируемый',()=>{
  const lines=[{qty:8,pack:2},{qty:1,cancelled:true}];
  const e={origin:'archive',ref:'a7',lines,uid:7,order:{status:'Закрыт',posted:true}};
  assert.deepEqual(flags(actions.archive(e)),[true,false,false]);
  assert.equal(repeats.repeatRef(e),'a7');
  assert.equal(actions.repeatQty(lines[0],true),2);
  assert.equal(actions.repeatQty({qty:8,offerGiftQty:2}),6);
  assert.equal(actions.repeatQty({qty:1,offerGift:true}),0);
  assert.equal(actions.repeatQty({qty:4,autoGift:1}),3);
  assert.equal(actions.repeatQty(lines[1]),0);
  assert.deepEqual(flags(actions.archive({...e,order:{status:'КОбеспечению',posted:true}})),[true,false,false]);
  assert.deepEqual(flags(actions.archive({...e,uid:null})),[true,false,false]);
  for(const corrupt of [{...e,duplicate:'1'},{...e,lines:[lines[1]]},null]){
    assert.deepEqual(flags(actions.archive(corrupt)),[false,false,false]);
    assert.equal(repeats.repeatRef(corrupt),null);
  }
  assert.equal(actions.eligible({p:{},qty:999}),true);
  for(const row of [{p:{manualPrice:true},qty:1},{p:{},qty:1000},{p:{},qty:2,cancelled:true},{p:{},qty:0},null])
    assert.equal(actions.eligible(row),false);
});
test('Видимость черновика, сборка и банк проверяются до сохранения',async()=>{
  const id=randomUUID(),record={id,reviewRole:'manager',buyerSubject:'u8',details:{feeCents:0,payment:'qr_cash'},
    items:[{qty:1}],total:12};
  const ctx={session:{role:'manager'},store:{trial:()=>record,reviseTrial:()=>assert.fail('Заблокированное изменение')},desk:{},valid:()=>true};
  const state=await changes.load(ctx,id);
  assert.deepEqual(flags(state),[true,true,true]);
  assert.equal(repeats.repeatRef({origin:'draft',path:'/manager/v2-orders/'+id,lines:record.items}),id);
  const command={order:id,proof:changes.proof(state),payment:'online'};
  for(const [k,v] of [['warehouse_status','prepared'],['payment_choice','bank'],['status','cancelled']]){
    record[k]=v;
    assert.deepEqual(flags(await changes.load(ctx,id)),[true,false,false]);
    assert.equal(await changes.payment(ctx,command,code=>code,()=>assert.fail('Смена оплаты')),409);
    delete record[k];
  }
  record.reviewRole='lead';
  assert.equal(await changes.load(ctx,id),null);
  record.draft=true;
  assert.equal(await changes.load({...ctx,session:{role:'admin'}},id),null);
});
test('Одинаковые данные для списка, карточки и истории, включая локальную редакцию и смену менеджера',async()=>{
  const buyer={id:8,name:'Тест',phone:'+79000000008'};
  const row={id:'5',order:{id:5,user_id:8,status:'new',total:12,items:[{qty:1,price:12}],
    details:{method:'pickup',payment:'qr_cash'}},related:{buyer}};
  const e={origin:'site',ref:'5',row,uid:8,lines:row.order.items,manager:'Старое имя',total:1200};
  const index={byId:new Map([['5',e]]),cards:new Map([[8,buyer]]),visible:[e],forUser:()=>[e]};
  const record={id:'5',buyerSubject:'u8',total:15,items:[{qty:3,price:5}],
    details:{version:2,feeCents:0,payment:'qr_cash',method:'pickup',managerName:'Новое имя',onec_manager_id:7}};
  const revision={origin:require('../siteEligibility.cts').eligibility(row).version,record,modifiedContent:true,version:2};
  const store={changes:{get:()=>revision,ids:()=>['5']}};
  const ctx={store,session:{role:'manager'},orderAccess:{role:'manager'},orders:{
    health:()=>({enabled:false,confirmed:false}),staffHistory:async(scope,index)=>index}};
  const scoped=await changes.staffHistory(index,ctx);
  const projected=changes.projectEntry(e,changes.site(store,row));
  assert.deepEqual(scoped.visible[0],projected);
  assert.deepEqual(scoped.byId.get('5'),projected);
  assert.deepEqual(scoped.forUser(8),[projected]);
  assert.equal(projected.manager,'Новое имя');
  assert.equal(projected.total,1500);
  assert.equal(projected.lines[0].qty,3);
  assert.equal(index.visible[0].manager,'Старое имя');
  assert.equal(index.visible[0].total,1200);
  for(const override of [{orderAccess:null},{session:{role:'owner'}},{orders:null}]){
    assert.equal(await changes.staffHistory(index,{...ctx,...override}),index);
  }
  row.order.status='warehouse';
  assert.equal(await changes.staffHistory(index,ctx),index);
});
