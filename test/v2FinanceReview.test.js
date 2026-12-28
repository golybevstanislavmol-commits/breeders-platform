'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {purchase,val,confirmBank}=require('./v2PurchaseFixture');
const text=html=>html.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ');
const forms=html=>(html.match(/<form\b[^>]*>[^]*?<\/form>/g)||[]);
const exchange='/admin/exchange';
async function fixture(t){
  const {one,admin,manager,lead,browser}=await purchase(t);
  const buyer=await browser('breeder');
  const {id:product}=await one(`INSERT INTO products(brand,name,sku,pack,price,in_stock,stock)
    VALUES ('Тест','Корм','FLOW','1 кг',1000,true,100) RETURNING id`);
  const create=async (qty=1)=>{
    const checkout='/manager/v2-orders/create/'+buyer.uid;
    const form={...(await manager.visit(checkout)).hidden,method:'pickup',point:'TEST-MSK',payment:'online',redeem:0,['qty_'+product]:qty};
    const preview=await manager.visit(checkout,{...form,action:'recalc'},200);
    const done=await manager.visit(checkout,{...form,...preview.hidden,action:'confirm'});
    return +done.to.split('/').at(-1);
  };
  const step=(id,action)=>admin.visit(exchange,{id,revision:1,action});
  const bank=async(id,action)=>{
    const form=forms((await admin.visit(exchange)).html).find(f=>val(f).id===String(id)&&f.includes('name="action" value="'+action+'"'));
    assert.ok(form,action);
    await admin.visit(exchange,{...val(form),action});
  };
  const pay=async(id,extend=false)=>{
    await step(id,'accept');
    await step(id,'ready');
    if(extend){
      await bank(id,'bankExpire');
      await buyer.visit('/p/'+id+'/extend',{});
    }
    await confirmBank(admin,id,1);
    await step(id,'settle');
    await step(id,'shipped');
  };
  const request=async(id,kind,qty=1)=>{
    const path='/manager/v2-returns/'+id;
    const find=async(op,actor=admin)=>forms((await actor.visit(path)).html).map(val).find(f=>f.operation===op);
    await manager.visit(path,{...await find('request',manager),kind,verified:1,reason:'Контроль',['qty'+product]:qty,
      ...(kind==='physical'&&{method:'courier',when:new Date(Date.now()+86400000).toISOString().slice(0,16),place:'Тест'})});
    await lead.visit(path,await find('approve',lead));
    return {path,find};
  };
  const cards=async id=>Promise.all([[buyer,'/app/orders/'],[manager,'/manager/v2-orders/']].map(async([actor,url])=>text((await actor.visit(url+id)).html)));
  return {one,buyer,admin,manager,lead,create,pay,step,bank,request,cards};
}

test('PAY-06 RET-07 AC-51-04 AC-13-02 · поздняя оплата после возврата, независимая сверка переплаты',async t=>{
  const {one,admin,buyer,create,pay,bank,step,request,cards}=await fixture(t);
  const id=await create(2);
  await pay(id,true);
  const {path,find}=await request(id,'shortage');
  await admin.visit(path,await find('demoSettle'));
  await bank(id,'bankLate');
  const check=async()=>{
    for(const card of await cards(id))assert.match(card,/Переплата · 2 000 ₽.*Возврат подтверждён · 1 000 ₽/);
    assert.match(text((await admin.visit(exchange)).html),/Переплата · 2 000 ₽/);
    assert.equal((await one('SELECT count(*)::int n FROM pay_case_tasks')).n,1);
    assert.equal((await one("SELECT count(*)::int n FROM v2_events WHERE kind='overpaid'")).n,1);
    assert.match((await one('SELECT title FROM crm_tasks JOIN pay_case_tasks p ON p.task_id=crm_tasks.id')).title,/Переплата 2\s000 ₽/);
    const page=await buyer.visit('/p/'+id);
    assert.ok(!page.hidden.ticket);
    assert.match(text(page.html),/Переплата 2 000 ₽/);
    for(const url of ['/p/'+id,'/app/profile/orders/'+id+'/returns']){
      assert.match(text((await buyer.visit(url)).html),/Оплачено изначально 4 000 ₽.*Возвращено 1 000 ₽.*Осталось оплачено 3 000 ₽/);
    }
  };
  await check();
  await step(id,'settle');
  await step(id,'settle');
  await check();
  assert.equal((await one("SELECT amount FROM level_lots WHERE source='sale:'||$1::text",id)).amount,100);
});

test('RET-03 RET-06 AC-13-14 AC-13-22 · нельзя списать принятую складом упаковку как оставленную',async t=>{
  const {one,admin,manager,lead,create,pay,request}=await fixture(t);
  const id=await create();
  await pay(id);
  const {path,find}=await request(id,'physical');
  const old=await find('keep',manager);
  assert.ok(old);
  await admin.visit(path,await find('demoReceive'));
  assert.ok(!await find('keep',manager));
  for(const actor of [manager,lead]){
    await actor.visit(path,{...old,reason:'Покупатель передумал'},409);
    await actor.visit(path,{operation:'keep',claim:old.claim,unit:old.unit,reason:'Версия не указана'},409);
  }
  assert.deepEqual(await one(`SELECT u.external IS NOT NULL AS received,u.due::int,u.paid::int,u.kept,c.status
    FROM ret_control u JOIN ret_claims c ON c.id=u.claim_id`),
    {received:true,due:100000,paid:0,kept:null,status:'approved'});
  assert.ok(!await find('request',manager));
  await admin.visit(path,await find('demoSettle'));
  assert.equal((await one('SELECT status FROM ret_claims')).status,'closed');
});

test('RET-07 AC-13-02 AC-13-10 · частичный и полный возврат без предложения доплатить',async t=>{
  const {admin,buyer,create,pay,request,cards}=await fixture(t);
  const id=await create(2);
  await pay(id);
  const {path,find}=await request(id,'shortage',2);
  for(const [label,remaining,returned] of [['Частичный возврат','1 000','1 000'],['Оплата возвращена','0','2 000']]){
    await admin.visit(path,await find('demoSettle'));
    const page=await buyer.visit('/p/'+id);
    assert.ok(!page.hidden.ticket);
    const summary=text(page.html);
    assert.ok(summary.includes(label));
    assert.ok(summary.includes('Оплачено изначально 2 000 ₽'));
    assert.ok(summary.includes('Возвращено '+returned+' ₽'));
    assert.ok(summary.includes('Осталось оплачено '+remaining+' ₽'));
    assert.ok(summary.includes('К доплате 0 ₽'));
    for(const card of await cards(id))assert.ok(card.includes('Возврат подтверждён · '+returned+' ₽'));
  }
});

test('LEVEL-05 LED-01 AC-21-05 AC-09-03 · смена прогноза и фактическая ставка второго заказа',async t=>{
  const {create,pay,cards,step}=await fixture(t);
  const a=await create(),b=await create();
  await pay(a);
  for(const card of await cards(a))assert.match(card,/Начислено за покупку 50/);
  for(const card of await cards(b))assert.match(card,/Ожидаемое начисление 30.*первую покупку/);
  await pay(b);
  await step(b,'shipped');
  for(const card of await cards(b))assert.match(card,/Начислено за покупку 30.*первую покупку/);
});
