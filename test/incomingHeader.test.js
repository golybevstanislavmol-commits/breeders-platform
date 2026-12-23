const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const {incomingHeader}=require('../src/onec/incomingHeader');
const {Stop}=require('../src/onec/exchange');
const {zero}=require('../src/onec/identity');
const {eligible}=require('../src/onec/deliveryPoints');

const noQuery={query:assert.fail};
function fixture(){
 const prior={Менеджер_Key:id(),ДатаОтгрузки:'2030-01-30T00:00:00',
  АдресДоставки:'Москва, Ленина, 10, кв. 8',ТочкаДоставки_Key:id(),ЗонаДоставки_Key:id()};
 const address=prior.АдресДоставки+', подъезд 2';
 const details={method:'courier',date:'2030-01-30',slot:'10–12',address,
  addr:{city:'Москва',street:'Ленина, 10',flat:'8',entrance:'2',note:'Вход со двора',lat:55},
  addr_label:'Офис',addr_note:'Вход со двора',coords:[55,37],
  delivery:{matched:true,zoneId:'route-1',warehouse:'Москва',route:'Центр',price:0},
  division:{id:id(),name:'Москва'},delivery_price:0,payment:'qr',contact:'call',
  for_other:true,name:'Получатель',phone:'111',buyer:{name:'Покупатель',phone:'222'}};
 const o={address,details,created_by:17,onec_manager_id:4,onec_manager_ref:prior.Менеджер_Key};
 return {o,prior,x:{...prior}};
}

test('Входящая доставка · смена дня сохраняет уточнения адреса, контакты и цену',async()=>{
 const {o,prior,x}=fixture();
 x.ДатаОтгрузки='2030-02-01T22:30:00';
 const before=structuredClone(o);
 const res=await incomingHeader(noQuery,o,prior,x);
 assert.deepEqual(o,before);
 assert.deepEqual(res.details,{...o.details,date:'2030-02-01',slot:''});
 assert.equal(res.address,o.address);
 assert.deepEqual(res.changes,[]);
 assert.equal(res.onec_manager_id,o.onec_manager_id);
});

test('Входящая доставка · при смене дома новый адрес редактируется без старых указаний курьеру',async()=>{
 const {o,prior,x}=fixture();
 x.АдресДоставки='Московская область, ТСН Ромашкино-2, Ромашковая улица, 11';
 x.ТочкаДоставки_Key=id();
 const before=structuredClone(o);
 const {details:d,address}=await incomingHeader(noQuery,o,prior,x);
 assert.deepEqual(o,before);
 assert.equal(address,x.АдресДоставки);
 assert.equal(address,d.address);
 assert.deepEqual(d.addr,{city:'Московская область, ТСН Ромашкино-2',street:'Ромашковая улица, 11',
  flat:'',entrance:'',floor:'',intercom:'',label:'',note:''});
 assert.equal(eligible(d,o.created_by),true);
 assert.equal(d.orderWarehouse,'Варшавка');
 assert.equal(d.delivery.matched,false);
 assert.equal(d.delivery.route,'');
 assert.equal(d.coords,undefined);
 assert.equal(d.addr_note,'');
 assert.equal(d.addr_label,'');
 for(const field of ['date','division','buyer','name','phone','contact','payment','delivery_price']){
  assert.deepEqual(d[field],before.details[field]);
 }
});

test('Входящая доставка · неразобранный адрес виден целиком без прежней квартиры',async()=>{
 const {o,prior,x}=fixture();
 x.АдресДоставки='Территория промышленного парка';
 const {details,address}=await incomingHeader(noQuery,o,prior,x);
 assert.equal(address,x.АдресДоставки);
 assert.equal(details.addr,null);
 assert.equal(details.address,address);
});

test('Самовывоз · дата и адрес склада 1С не меняют реквизиты пункта выдачи',async()=>{
 const {o,prior,x}=fixture();
 o.details={method:'pickup',point:'Москва',address:'Самовывоз'};
 o.address=o.details.address;
 x.АдресДоставки='Склад';
 x.ДатаОтгрузки='2030-02-02T00:00:00';
 const res=await incomingHeader(noQuery,o,prior,x);
 assert.deepEqual(res.details,o.details);
 assert.equal(res.address,o.address);
});

test('Входящий менеджер по GUID · меняется только менеджер документа, в журнале имена',async()=>{
 const {o,prior,x}=fixture();
 const before=structuredClone(o);
 const target=id();
 x.Менеджер_Key=target.toUpperCase();
 const db={query:async(sql,params)=>{
  assert.match(sql,/FROM ut_managers m JOIN users/);
  assert.match(sql,/u.role IN \('manager','lead_manager'\) AND NOT u.is_admin AND NOT u.desk_guest/);
  assert.match(sql,/FOR SHARE OF u,m/);
  assert.deepEqual(params,[target,o.onec_manager_id,prior.Менеджер_Key]);
  return {rows:[{id:2,manager_ref:target,previous:'Первый',name:'Второй'}]};
 }};
 const res=await incomingHeader(db,o,prior,x);
 assert.deepEqual(o,before);
 assert.deepEqual(res,{details:o.details,address:o.address,onec_manager_id:2,onec_manager_ref:target,
  changes:[{label:'Менеджер 1С',from:'Первый',to:'Второй'}]});
});

test('Входящая шапка · пустая дата, неверная точка и неразрешимая смена менеджера отклоняются',async()=>{
 const {o,prior,x}=fixture();
 for(const patch of [{ДатаОтгрузки:'2030-02-30T00:00:00'},{ДатаОтгрузки:'0001-01-01T00:00:00'},
  {АдресДоставки:''},{АдресДоставки:'Новый адрес',ТочкаДоставки_Key:zero},{Менеджер_Key:zero}]){
  await assert.rejects(incomingHeader(noQuery,o,prior,{...x,...patch}),Stop);
 }
 x.Менеджер_Key=id();
 const agent={id:2,manager_ref:x.Менеджер_Key,name:'Сотрудник'};
 for(const rows of [[],[agent,agent],[{...agent,manager_ref:id()}]]){
  await assert.rejects(incomingHeader({query:async()=>({rows})},o,prior,x),Stop);
 }
});
