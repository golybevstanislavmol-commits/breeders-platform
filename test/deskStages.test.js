const test=require('node:test');
const assert=require('node:assert/strict');
const {detail,queue}=require('../src/deskView');

const manager='/manager/orders';
const sample={
  id:9, user_id:5, created_by:2, subject:'u5', name:'Покупатель', phone:'+79000000011',
  created_at:new Date('2026-12-24T11:00:00Z'), edit_revision:1, assignable:true, owner_id:2,
  status:'new', total:150, points_used:0, items:[{name:'Корм',qty:1,price:150}],
  details:{method:'courier',date:'2026-12-25',delivery_price:0,payment:'cash'},
  exchange:'synced', warehouse_state:'locked', onec_auto:true, dispatch:true,
};
const data={rows:[],filters:{open:'В работе'},counts:{open:1},view:'open',page:1,pages:1};
const card=(order,base=manager)=>String(detail(base,order,[],'token','',null,[],data,0));
const list=(order,team)=>String(queue(manager,{...data,rows:[order],team,managers:[]},null,[],1));

test('Один отгруженный ордер не выдаём за отгрузку всего заказа',()=>{
  const o={...sample,warehouse_status:'partial',remote_shipment:{
    stage:'partial',orders:[{posted:true,number:'УТ-77',status:'Отгружен'}]}};
  assert.doesNotMatch(list(o,true),/Ордер · Отгружен/);
  assert.match(card(o),/отгружена только часть товаров/);
});

test('Очередь и карточка используют этап склада и отдельные статусы доставки и оплаты',t=>{
  t.mock.method(require('../src/onec/exchangeAdmin'),'enabled',()=>true);
  for(const [stage,text] of Object.entries({warehouse:'Передан на склад',to_ship:'К отгрузке',
    prepared:'Подготовлен',partial:'Частично отгружен',shipped:'Отгружен'})) {
    const o={...sample,warehouse_status:stage,remote_shipment:{stage,orders:[]}};
    for (const html of [list(o,true),list(o,false),card(o),card(o,'/admin/desk')]) {
      assert.ok(html.includes('class="ds-state ds-'+stage+'">'+text+'</span>'));
      assert.ok(html.includes('data-order-status="'+stage+'"'));
      assert.doesNotMatch(html,/Проверить состав|Отметить отгрузку|Подтвердить заказ|Изменить заказ|Отменить заказ/);
    }
    const page=card(o);
    assert.match(page,/name="from" value="new"/);
    assert.ok(page.includes('name="stage" value="'+stage+'"'));
    assert.match(page,/class="ds-delivery-stage">Запланирована/);
    assert.match(page,/Оплата не проверена/);
    assert.doesNotMatch(page,/value="delivered"|value="delivery_courier"|value="delivery_failed"/);
    assert.doesNotMatch(list(o,false),/Проверить получение/);
  }
});

test('При передаче курьеру, неясном этапе или завершении заказа не выдаём лишних действий',t=>{
  t.mock.method(require('../src/onec/exchangeAdmin'),'enabled',()=>true);
  const o={...sample,warehouse_status:'shipped',delivery_status:'courier',
    remote_shipment:{stage:'shipped',orders:[{posted:true,number:'УТ-77',status:'Отгружен'}]}};
  assert.match(card(o),/class="ds-delivery-stage">Передан курьеру/);
  assert.match(card(o),/name="delivery_stage" value="courier"/);
  assert.doesNotMatch(card(o),/value="delivery_failed"/);
  assert.doesNotMatch(list(o,true),/Ордер · Отгружен/);
  assert.doesNotMatch(card({...o,readOnly:true}),/value="delivery_failed"/);
  const rollback={...o,warehouse_status:null,warehouse_state:'clear',remote_shipment:{stage:null,orders:[]}};
  assert.match(card(rollback),/Уточните у курьера/);
  assert.doesNotMatch(card(rollback),/value="delivery_failed"/);
  assert.doesNotMatch(card(rollback),/value="delivered"|value="cancelled"|Изменить заказ/);
  const blocked={...o,remote_shipment:{...o.remote_shipment,uncertain:true}};
  for (const html of [list(blocked,true),card(blocked)]) {
    assert.match(html,/Этап склада требует сверки/);
    assert.doesNotMatch(html,/name="status" value="(?:delivery_failed|delivered)"/);
  }
  for (const status of ['cancelled','delivered']) {
    const html=card({...o,status});
    assert.ok(html.includes('class="ds-state ds-'+status+'"'));
    assert.doesNotMatch(html,/ds-shipped|value="delivery_failed"|value="delivery_courier"/);
  }
});
