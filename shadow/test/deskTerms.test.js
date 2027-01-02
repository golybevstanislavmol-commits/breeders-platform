'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {config,create,terms}=require('../deskTerms.mts');
const {moscowDay}=require('../../src/delivery/runs');

const courier={method:'courier',city:'Казань',street:'Мира, 1',payment:'qr_cash',expected_delivery:'0'};
const point={method:'pickup',point:'0',payment:'qr_cash',expected_delivery:'0'};
const pickup=[{point:'Пункт 1'}];
const route={active:true,id:'kzn',name:'Рейс в Казань',warehouse:'Москва',include:['Казань'],
  min:1000,price:249.75,freeFrom:3000,days:[1,4]};

// No inherited connection settings. Only the three source SELECTs are allowed.
function fixture(checkout={},zone){
  const state={checkout,zone};
  const db={async query(sql){
    assert.match(sql,/^SELECT /);
    if(sql.includes("to_regclass('public.settings')"))return {rows:[{present:true}]};
    assert.match(sql,/FROM public\.settings WHERE key=/);
    if(sql.endsWith("key='checkout'"))return {rows:[{value:JSON.stringify(state.checkout)}]};
    assert.ok(sql.endsWith("key='delivery_zones'"));
    return {rows:state.zone?[{version:'1',value:JSON.stringify({enabled:true,zones:[state.zone]})}]:[]};
  }};
  return {state,service:create(read=>read(db),{})};
}

test('Фиксированная стоимость, порог бесплатной доставки и интервалы как в рабочем месте V1',async()=>{
  const {service}=fixture({courier_price:' 250 ',free_from:'3000',slots:[' 10–15 ','',null]});
  const settings=await service.settings();
  assert.deepEqual(settings.slots,['10–15']);
  assert.deepEqual(settings.payments,['qr_cash','online']);
  const verify=(goods,changes)=>service.validate({...courier,...changes},goods,{settings,pickup});
  const paid=await verify(2999.99,{slot:'10–15',expected_delivery:'250'});
  assert.equal(paid.fee,250);
  assert.equal(paid.slot,'10–15');
  assert.equal(paid.date,'');
  assert.equal((await verify(3000)).fee,0);
  assert.match((await verify(2999.99)).error,/Стоимость/);
  assert.match((await verify(3000,{slot:'11–12'})).error,/время/);
  assert.equal((await service.quote({...courier,goods:'2999.99'})).quote.price,250);
});

test('Для правки товаров проведённого заказа сохраняются исходные дата, интервал и цена доставки',async()=>{
  const {service}=fixture({courier_price:350,free_from:1000,slots:['12–15']});
  const delivery={date:moscowDay(-2),slot:'10–12',feeCents:12345};
  const entry={settings:await service.settings(),change:{source:'ledger',linked:true},fixed:{method:'courier',delivery}};
  const body={...courier,date:delivery.date,slot:delivery.slot,expected_delivery:'123.45'};
  const saved=await service.validate(body,1200,entry);
  assert.deepEqual([saved.date,saved.slot,saved.fee],[delivery.date,delivery.slot,123.45]);
  for(const edit of [{date:''},{date:moscowDay()},{slot:''},{slot:'12–15'},{expected_delivery:'0'}])
    assert.ok((await service.validate({...body,...edit},1200,entry)).error);
  for(const edit of [{customer:true},{change:{source:'ledger',linked:false}},{change:{source:'site',linked:true}},{change:null}])
    assert.ok((await service.validate({...body,expected_delivery:'0',slot:''},1200,{...entry,...edit})).error);
});

test('Выбор даты менеджером вне рейсов, минимум и повторная проверка суммы по данным заказа',async()=>{
  const {service}=fixture({slots:['10–15']},route);
  const entry={settings:await service.settings(),pickup};
  const {quote}=await service.quote({...courier,goods:'1000'});
  assert.equal(quote.route,route.name);
  assert.equal(quote.price,249.75);
  assert.equal(quote.dates.length,3);
  const today=moscowDay();
  assert.ok(!quote.dates.includes(today));
  const verify=(date,changes={},goods=1000)=>service.validate({...courier,expected_delivery:'249.75',date,...changes},goods,entry);
  for(const date of [today,quote.dates[0],moscowDay(40)]){
    const t=await verify(date);
    assert.deepEqual([t.route,t.date,t.fee],[route.name,date,249.75]);
  }
  for(const date of ['',moscowDay(-1),'2031-02-29','01.01.2030']){
    assert.match((await verify(date)).error,/дату/);
  }
  assert.match((await verify(today,{slot:'10–15'})).error,/время/);
  assert.match((await verify(today,{goods:'1000'},999.99)).error,/минимальной/);
  assert.match((await verify(today,{},3000)).error,/Стоимость/);
  assert.equal((await verify(today,{expected_delivery:'0'},3000)).fee,0);
  const p=await service.validate({...point,date:moscowDay(-1),slot:'11–12'},120,entry);
  assert.deepEqual([p.fee,p.slot,p.date,p.route],[0,'','',undefined]);
});

test('Без маршрута стоимость согласуется. Нулевая цена и пропущенная проверка не принимаются',async()=>{
  const {service}=fixture({},route);
  const entry={settings:await service.settings(),pickup};
  const body={...courier,city:'Хабаровск',expected_delivery:''};
  const {quote}=await service.quote({...body,goods:'1200'});
  assert.equal(quote.matched,false);
  assert.equal(quote.price,null);
  const t=await service.validate(body,1200,entry);
  assert.equal(t.fee,null);
  assert.equal(t.date,'');
  for(const expected_delivery of ['0',undefined]){
    assert.match((await service.validate({...body,expected_delivery},1200,entry)).error,/Стоимость/);
  }
  assert.match((await service.validate({...body,city:'Казань',date:moscowDay()},1200,entry)).error,/Стоимость/);
  for(const changes of [{city:' '},{street:''},{street:'а'.repeat(201)},{goods:'0'},{goods:'1000.001'}]){
    assert.ok((await service.quote({...body,goods:'1200',...changes})).error);
  }
});

test('Недоступные способы получения и пустой адрес отклоняются. Без пунктов доступен курьер',()=>{
  const settings=config({courier:false});
  const verify=(b,points=pickup)=>terms({settings},b,1500,{settings,pickup:points});
  assert.match(verify(courier).error,/курьером недоступна/);
  assert.equal(verify(courier,[]).fee,0);
  assert.equal(verify(point).fee,0);
  assert.ok(verify(point,[]).error);
  assert.ok(verify({...courier,method:'other'}).error);
  assert.ok(verify({...courier,city:''},[]).error);
  assert.ok(verify({...courier,street:' '},[]).error);
});

test('Методы и формы оплаты 1С берутся из настроек. Разрешены только включённые способы',async()=>{
  const receipt='custom_r_0123456789abcdef',prepaid='custom_p_0123456789abcdef';
  const {service}=fixture({paymentOptionsVersion:3,payments:[receipt,prepaid,'cash'],
    customPayments:[{key:receipt,label:'Карта при выдаче'},{key:prepaid,label:'По счёту'}],
    onecPaymentForms:{[receipt]:'ПлатежнаяКарта',[prepaid]:'Безналичная'}});
  const entry={settings:await service.settings(),pickup};
  assert.deepEqual(entry.settings.payments,[receipt,prepaid]);
  const verify=payment=>service.validate({...courier,payment,onecPaymentForm:'Наличная'},1500,entry);
  for(const [key,label,worker,form] of [[receipt,'Карта при выдаче','qr_cash','ПлатежнаяКарта'],
    [prepaid,'По счёту','online','Безналичная']]){
    const t=await verify(key);
    assert.deepEqual([t.payment,t.paymentLabel,t.workerPayment,t.onecPaymentForm],[key,label,worker,form]);
  }
  for(const key of ['qr_cash','online','cash','custom_r_0123456789abcd00']){
    assert.match((await verify(key)).error,/оплаты/);
  }
});

test('Смена тарифа, маршрута или формы оплаты после открытия требует заново проверить условия',async()=>{
  const {state,service}=fixture({},route);
  const entry={settings:await service.settings(),pickup};
  const changed=async()=>assert.match((await service.validate(point,1500,entry)).error,/Условия/);
  state.zone={...route,price:250};
  await changed();
  state.zone={...route,name:'Другой маршрут'};
  await changed();
  state.zone=route;
  state.checkout={onecPaymentForms:{qr_cash:'Наличная'}};
  await changed();
  const fresh={settings:await service.settings(),pickup};
  assert.equal((await service.validate(point,1500,fresh)).onecPaymentForm,'Наличная');
});

test('Минимум и цена доставки уточняются только для заказа клиента с неполной ценой',async()=>{
  const {service}=fixture({},route);
  const entry={settings:await service.settings(),customer:true,pending:true,pickup};
  const body={...courier,date:moscowDay(1),expected_delivery:''};
  const {quote}=await service.quote({...courier,goods:'0'},{pending:true});
  assert.equal(quote.belowMinimum,true);
  assert.equal(quote.dates.length,3);
  for(const subtotal of [0,499.95]){
    const checked=await service.validate(body,subtotal,entry);
    assert.equal(checked.fee,null);
    assert.equal(checked.route,route.name);
    assert.equal((await service.validate(point,subtotal,entry)).fee,0);
    assert.ok((await service.validate(body,subtotal,{...entry,customer:false})).error);
    assert.ok((await service.validate(body,subtotal,{...entry,pending:false})).error);
    for(const changes of [{street:''},{payment:'wrong'},{orderWarehouse:'СПБ'},{date:''}]){
      assert.ok((await service.validate({...body,...changes},subtotal,entry)).error);
    }
  }
});
