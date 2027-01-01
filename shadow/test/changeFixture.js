'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {build}=require('../catalog.cts');
const {editRecord}=require('../deskRepeat.cts');
const {page}=require('../desk.cts');
const {config,terms}=require('../deskTerms.mts');

const buyer={id:27,name:'Тестовый клиент',kind:'breeder',phone:'+79000000001',city:'Москва'};
const subject='u'+buyer.id,warehouse='Варшавка';
const manager={id:7,name:'Назначенный менеджер',revision:2,value:'7:2'};
const location={point:warehouse,city:'Москва',address:'Пример, 42',hours:'10–19',note:''};
const key='3'.repeat(32);

async function fixture(source='ledger'){
  const settings=config({courier_price:200});
  const options={pickup:[location],settings,managers:[manager,{id:8,value:'8:1',name:'Второй менеджер',revision:1}],
    warehouses:[{id:warehouse,name:'Москва'},{id:'Краснодар',name:'Краснодар'}]};
  const session={role:'manager',identity:{id:8},token:randomUUID()};
  const record={id:source==='site'?'42':randomUUID(),version:4,buyerSubject:subject,total:820,
    items:[{id:1,qty:2,unit:31000,sku:'ABC',pack:'400 г',seriesChoice:[{key,packs:1}]}],
    details:{method:'delivery',orderWarehouse:warehouse,onec_manager_id:7,managerName:manager.name,feeCents:20000,
      payment:source==='site'?'cash':'qr_cash',city:'Москва',street:'Примерная, 1',flat:'17',entrance:'2',floor:'6',intercom:'0021',
      date:'2099-12-31',recipientOther:true,recipientName:'Получатель',recipientPhone:'+79000000002',
      onecNotes:{order:'Сохранить примечание',delivery:'Позвонить заранее'}}};
  const change={source,id:record.id,version:record.version,linked:true};
  const snapshot=build({source:'test',readOnly:true,expected:1,excluded:[],rows:[
    {id:1,sku:'ABC',name:'Корм',brand:'Марка',pack:'400 г',active:true,linked:true,priced:true,
      onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1,cents:36500}]},'test',Date.now());
  const desk={
    buyers:{client:async()=>({...buyer,subject}),resolveBuyer:async()=>({buyer,subject})},
    stocks:async()=>new Map(),
    terms:{validate:(b,total,entry)=>terms({settings},b,total,entry)},
    validate:async({orderWarehouse,order_manager,items})=>{
      assert.equal(orderWarehouse,warehouse);
      assert.equal(order_manager,manager.value);
      return {orderWarehouse,manager,items:items.map(item=>({...item,shortage:item.qty-1}))};
    }
  };
  const context={snapshot,record,change,session,desk};
  const {repeat,client}=await editRecord(context);
  const html=page(options,session,client,repeat);
  const b={key:[...session.forms.keys()][0],repeat_id:record.id,subject,method:'courier',
    city:'Москва',street:'Примерная, 1',flat:'17',entrance:'2',floor:'6',intercom:'0021',date:'2099-12-31',
    who:'other',r_phone:record.details.recipientPhone,r_name:record.details.recipientName,
    onec_comment:record.details.onecNotes.order,onec_delivery:record.details.onecNotes.delivery,
    lines:JSON.stringify([{id:1,sku:'ABC',price:365,qty:3,customPrice:repeat.lines[0].customPrice,seriesChoice:[{key,packs:1}]}]),
    remainder_1:'2',expected_delivery:'200'};
  return {...context,b,html,repeat,options,valid:()=>true,sid:randomUUID()};
}

const reopened=async ctx=>{
  const {client,repeat}=await editRecord(ctx);
  return page(ctx.options,ctx.session,client,repeat);
};

module.exports={fixture,reopened,subject,manager,key};
