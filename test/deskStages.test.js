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

test('Очередь показывает полную оплату Сбера до отражения в 1С только при совпадении сумм и версии',()=>{
  const paid={...sample,details:{...sample.details,payment:'online',sberLink:true},sber_paid:'15000',
    payment_check:{state:'paid',amount:15000,revision:1},
    ut_payment:{total:15000,paid:0,due:15000,state:'unpaid',stale:false,checked_at:'2026-12-25T09:00:00Z'}};
  for (const order of [paid,{...paid,ut_payment:{...paid.ut_payment,state:'partial',paid:5000,due:10000}}]) {
    for (const page of [list(order,false),list(order,true),String(queue('/admin/desk',{...data,rows:[order]},null,[],1))]) {
      assert.match(page,/Сбер · Оплачено/);
      assert.match(page,/Ждём отражения в 1С/);
      assert.doesNotMatch(page,/1С · Не оплачен/);
    }
  }
  for (const change of [{sber_paid:null},{sber_paid:'14999'},{edit_revision:2},
    {payment_check:{...paid.payment_check,state:'refunded'}},{ut_payment:{...paid.ut_payment,stale:true}},
    {ut_payment:{...paid.ut_payment,state:'paid',paid:15000,due:0}}])
    assert.doesNotMatch(list({...paid,...change},true),/Сбер · Оплачено|Ждём отражения в 1С/);
});

test('Полный номер в списке и карточке. При запрете связи видна пометка и нет ссылки для звонка',()=>{
  const admin='/admin/desk';
  const adminList=order=>String(queue(admin,{...data,rows:[order],managers:[]},null,[],1));
  const order={...sample,owner:'Сотрудник'};
  for (const page of [adminList(order),list(order,false),list(order,true),card(order),card(order,admin)]) {
    assert.ok(page.includes('href="tel:'+order.phone+'"'));
    assert.doesNotMatch(page,/···/);
  }
  const stopped={...order,stopped:true,details:{...order.details,buyer:{name:'Клиент',phone:'+79000000012'},
    for_other:true,name:'Получатель',phone:'+79000000013'}};
  for (const page of [adminList(stopped),list(stopped,false),list(stopped,true),card(stopped),card(stopped,admin)]) {
    assert.match(page,/Не связываться/);
    assert.ok(page.includes(order.phone));
    assert.doesNotMatch(page,/href="tel:|···/);
  }
  assert.match(adminList(stopped),/Ответственный · Сотрудник/);
  assert.ok(card(stopped,admin).includes(stopped.details.buyer.phone));
  assert.ok(card(stopped,admin).includes(stopped.details.phone));
  const active=card({...stopped,stopped:false},admin);
  for (const phone of [stopped.details.buyer.phone,stopped.details.phone]) assert.ok(active.includes('href="tel:'+phone+'"'));
});

test('У телефона и карточки разные ссылки, номер для набора очищен от пробелов и дефисов',()=>{
  const page=list({...sample,phone:'8 (900) 000‑00‑11'},false);
  assert.match(page,/<a class="ds-order-link" href="\/manager\/orders\/9"[^>]*>[^]*?<\/a>\s*<div class="ds-person">/);
  assert.match(page,/<a class="ds-phone" href="tel:\+79000000011"[^>]*>8 \(900\) 000‑00‑11<\/a>/);
  assert.doesNotMatch(list({...sample,phone:'не указан'},true),/href="tel:/);
});

test('Под способом получения указан менеджер заказа, отдельный ответственный только при отличии',()=>{
  const o={...sample,exchange:null,warehouse_state:null,owner:'Петрова',onec_manager_id:2,onec_manager_name:'Петрова'};
  for (const method of ['courier','pickup']) {
    const order={...o,details:{...o.details,method}};
    for (const page of [list(order,true),list(order,false),String(queue('/admin/desk',{...data,rows:[order]},null,[],1))]) {
      assert.match(page,/<div class="ds-person"><b>Покупатель<\/b>\s*<small><a [^>]*href="tel:\+79000000011"[^>]*>\+79000000011<\/a><\/small><\/div>/);
      assert.match(page,/<div class="ds-delivery">(?:Курьер|Самовывоз)[\s\S]*?<small class="ds-manager">Менеджер · Петрова<\/small>/);
      assert.equal(page.split('Петрова').length,2);
      assert.doesNotMatch(page,/Проверить состав/);
    }
  }
  const other=list({...o,owner_id:3,owner:'Сидоров'},true);
  assert.match(other,/Менеджер · Петрова[\s\S]*Ответственный · Сидоров/);
  assert.doesNotMatch(list({...o,exchange:'error'},true),/Проверить обмен с 1С/);
});

test('Ошибки обмена и ручная проверка не видны менеджерам в списке, карточке или боковой панели',()=>{
  const error={...sample,exchange:'error',exchange_error:'Техническая ошибка обмена',remote_number:'00УТ-900401'};
  const manual={...sample,id:10,exchange:null,warehouse_state:null,onec_review:'Не удалось сопоставить склад'};
  const hidden=/Проверить обмен с 1С|Проверить в 1С|Ручная проверка|Техническая ошибка обмена|Не удалось сопоставить склад|Проверьте обмен с администратором|Требуется проверка|Ошибки 1С|Сверить суммы/;
  const admin='/admin/desk';
  const detailWithSide=(base,o,context)=>String(detail(base,o,[],'token','',null,[],context,0));
  const rows=[error,manual];
  for (const lead of [false,true]) {
    const context={...data,rows,lead,team:true,managers:[],counts:{open:2}};
    const page=String(queue(manager,context,null,[],1));
    assert.match(page,/id="order-9"/);
    assert.match(page,/id="order-10"/);
    assert.doesNotMatch(page,hidden);
    assert.doesNotMatch(page,/name="issue" value="(?:amounts|error|manual)"/);
    for (const o of rows) {
      const card=detailWithSide(manager,o,context);
      assert.match(card,/class="ds-compact"/);
      assert.match(card,/Корм/);
      assert.doesNotMatch(card,hidden);
      if(o===error)assert.doesNotMatch(card,/Изменить заказ|Отменить заказ|value="cancelled"/);
    }
  }
  const context={...data,rows,managers:[],counts:{open:2}};
  for(const page of [String(queue(admin,context,null,[],1)),detailWithSide(admin,error,context)]){
    assert.match(page,/Проверить обмен с 1С/);
    assert.match(page,/Проверить в 1С/);
  }
  assert.match(card(manual,admin),/Ручная проверка\. Не удалось сопоставить склад/);
  assert.match(card(error,admin),/Требуется проверка/);
});

test('История показывает менеджеру изменение ордера без сверки сумм, сохраняя версию последнего события',()=>{
  const event={id:81,created:new Date(),source:'onec',actor:null,from_status:'new',status:'new',
    changes:[{label:'Сверка сумм',from:'',to:'Сумма из счёта'}],note:'Проверьте счёт и сумму к получению'};
  const mixed={...event,id:80,changes:[...event.changes,{label:'Расходный ордер',to:'Ордер 210'}]};
  const editable={...sample,exchange:null,warehouse_state:null};
  const page=base=>String(detail(base,editable,[event,mixed],'token','',null,[],data,0));
  const managerCard=page(manager);
  assert.match(managerCard,/name="last_event" value="81"/);
  assert.match(managerCard,/Ордер 210/);
  assert.doesNotMatch(managerCard,/Сумма из счёта|Сверка сумм|Проверьте счёт/);
  assert.match(page('/admin/desk'),/Проверьте счёт[^]*Сверка сумм[^]*Сумма из счёта/);
});

test('В карточке видны изменения состава из 1С, в истории — все товары с количеством и ценой',()=>{
  const {diff}=require('../src/orderAudit');
  const line=(product_id,sku,qty,name='Корм')=>({product_id,sku,qty,name,price:150});
  const before={...sample,items:[line(1,'BS-005436',2,'Наполнитель'),line(2,'230353',6)]};
  const after={...sample,items:[line(2,'230353',5),line(3,'<230360>',3),line(4,'',1,'Масло')]};
  const event={id:25,created:sample.created_at,source:'onec',actor:null,from_status:'new',status:'new',
    changes:JSON.parse(JSON.stringify(diff(before,after)))};
  assert.deepEqual(event.changes.map(c=>c.item),[
    {sku:'BS-005436',fromQty:2,toQty:0},{sku:'230353',fromQty:6,toQty:5},
    {sku:'<230360>',fromQty:0,toQty:3},{sku:'',fromQty:0,toQty:1}
  ]);
  const status={...event,id:26,changes:[{label:'Расходный ордер',from:'',to:'Ордер 210'}]};
  for (const base of [manager,'/admin/desk']) {
    const page=String(detail(base,after,[status,event],'token','',null,[],data,0));
    const [summary,history]=page.split('id="ds-history"');
    assert.match(summary,/Удалено в 1С<\/b> · арт. BS-005436 · 2 шт\./);
    assert.match(summary,/Количество изменено в 1С<\/b> · арт. 230353 · 6 → 5 шт\./);
    assert.match(summary,/Добавлено в 1С<\/b> · арт. &lt;230360&gt; · 3 шт\./);
    assert.match(summary,/Ещё 1 в истории/);
    assert.doesNotMatch(page,/<230360>/);
    assert.match(history,/class="ds-changes" open/);
    assert.match(history,/Удалено в 1С · Наполнитель · BS-005436[^]*?2 шт. × 150 ₽[^]*?Стало<\/small>—/);
    assert.match(history,/Количество изменено в 1С · Корм · 230353[^]*?6 шт. × 150 ₽[^]*?5 шт. × 150 ₽/);
    assert.match(history,/Добавлено в 1С · Масло[^]*?Было<\/small>—[^]*?1 шт. × 150 ₽/);
  }
});

test('Автор правки цены на сайте виден и после подтверждения в 1С, включая старые записи',()=>{
  const {diff}=require('../src/orderAudit');
  const item={product_id:1,sku:'230346',name:'Корм',qty:6,price:1980};
  const before={...sample,items:[item],total:11880};
  const after={...sample,items:[{...item,price:1683}],total:10098};
  const event={created:sample.created_at,source:'onec',actor:12,name:'Ирина <Тест>',
    from_status:'new',status:'new',changes:diff(before,after),note:'Изменения заказа подтверждены в 1С'};
  for(const base of [manager,'/admin/desk']){
    const history=change=>String(detail(base,after,[{...event,...change}],'token','',null,[],data,0))
      .split('id="ds-history"')[1].replace(/\s+/g,' ');
    const edit=history({});
    assert.match(edit,/Заказ изменён на сайте<\/b> <small>[^<]+ · Ирина &lt;Тест&gt;<\/small> <p>Изменения заказа подтверждены в 1С<\/p>/);
    assert.doesNotMatch(edit,/инициатор|<Тест>/);
    assert.match(edit,/6 шт\. × 1 980 ₽[^]*6 шт\. × 1 683 ₽[^]*11 880 ₽[^]*10 098 ₽/);
    assert.match(history({name:null}),/Заказ изменён на сайте[^]* · Сотрудник<\/small>/);
    const incoming=history({actor:null,name:null,note:'Заказ изменён в 1С'});
    assert.match(incoming,/ · 1С<\/small>/);
    assert.doesNotMatch(incoming,/Заказ изменён на сайте/);
    const reconcile=history({note:'Приняты данные из заказа 1С № 00УТ-000123'});
    assert.match(reconcile,/ · 1С · инициатор Ирина &lt;Тест&gt;/);
    assert.doesNotMatch(reconcile,/Заказ изменён на сайте/);
  }
});

test('Правка на сайте, пересортировка и изменение цены не выдают себя за изменение количества в 1С',()=>{
  const {diff}=require('../src/orderAudit');
  const item={product_id:1,sku:'100',name:'Корм',qty:2,price:150};
  const second={...item,product_id:2,sku:'200'};
  const current={...sample,items:[item,second]};
  const first={...sample,items:[item]};
  const event={id:12,created:sample.created_at,source:'onec',actor:null,from_status:'new',status:'new',
    changes:diff(first,current)};
  const edit={...event,id:13,actor:12,changes:diff(current,first)};
  const price={...event,changes:diff(current,{...current,items:[{...second,price:100},item]})};
  assert.equal(price.changes.length,1);
  const show=events=>String(detail(manager,first,events,'token','',null,[],data,0));
  assert.doesNotMatch(show([edit,price]),/Добавлено в 1С|Удалено в 1С|Количество изменено в 1С/);
  const [summary,history]=show([edit,event]).split('id="ds-history"');
  assert.doesNotMatch(summary,/Добавлено в 1С|Удалено в 1С/);
  assert.match(history,/Добавлено в 1С · Корм · 200/);
  assert.doesNotMatch(history,/Удалено в 1С/);
});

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
    assert.doesNotMatch(page,/class="ds-progress"|Внутренняя заметка/);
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
  assert.match(card(o),/data-delivery-status="courier"/);
  assert.doesNotMatch(card(o),/class="ds-progress"|Внутренняя заметка/);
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
