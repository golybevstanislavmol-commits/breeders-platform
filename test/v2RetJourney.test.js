'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {purchase,val,confirmBank}=require('./v2PurchaseFixture');
const ret=require('../src/services/v2/ret');
const text=s=>s.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ');
const dayAgo=n=>new Date(Date.now()-n*86400000+3*3600000).toISOString().slice(0,16);

async function fixture(t){
  const {one,admin,lead,manager,browser,run}=await purchase(t);
  const buyer=await browser('owner'),other=await browser('manager');
  const {id:product}=await one("INSERT INTO products(brand,name,sku,pack,price,in_stock,stock) VALUES ('Марка','Корм','RET-HTTP','12 кг',5550,true,50) RETURNING id");
  await one('INSERT INTO iam_owner_prices(product_id,price) VALUES($1,4550)',product);
  const make=async(qty=3,payment='qr_cash')=>{
    const url='/manager/v2-orders/create/'+buyer.uid;
    const data={...(await manager.visit(url)).hidden,payment,point:'TEST-MSK',method:'pickup',redeem:0,['qty_'+product]:qty};
    const preview=await manager.visit(url,{...data,action:'recalc'},200);
    const created=await manager.visit(url,{...data,...preview.hidden,action:'confirm'});
    const id=+created.to.split('/').at(-1);
    const exchange=action=>admin.visit('/admin/exchange',{id,revision:1,action});
    await exchange('accept');
    if(payment==='online'){
      await exchange('ready');
      await confirmBank(admin,id,1);
    }
    await exchange('shipped');
    await exchange('settle');
    const {ref}=await one('SELECT ref FROM led_credits WHERE order_id=$1',id);
    const path='/manager/v2-returns/'+id,history='/app/profile/orders/'+id+'/returns';
    assert.ok((await manager.visit('/manager/v2-orders/'+id)).html.includes('href="'+path+'"'));
    const card=async(actor=manager)=>(await actor.visit(path)).html;
    const form=async(operation,actor=manager)=>{
      const forms=(await card(actor)).match(/<form\b[^>]*>[^]*?<\/form>/g)||[];
      const fields=forms.map(val).find(x=>x.operation===operation);
      assert.ok(fields,'нет формы '+operation);
      return fields;
    };
    const request=async(n=qty)=>({...await form('request'),kind:'physical',method:'courier',when:dayAgo(2),
      place:'Город, дом 1',reason:'Помята упаковка',['qty'+product]:n});
    const receipt=async(n=1)=>({...await form('receipt'),product,qty:n,checked:1,receiver:'Сотрудник',place:'Склад',when:dayAgo(1)});
    const approve=async(n=qty)=>{
      await manager.visit(path,await request(n));
      const fields=await form('approve',lead);
      await lead.visit(path,fields);
      return +fields.claim;
    };
    const warehouse=(claimId,num,event)=>run(db=>ret.warehouse(db,{orderId:id,orderRef:ref,claimId,product,
      confirmed:true,qty:num,event,at:new Date(),place:'Склад'}));
    const received=async()=> (await one('SELECT count(*)::int AS n FROM ret_units WHERE order_id=$1 AND accepted_at IS NOT NULL',id)).n;
    return {id,path,history,card,form,request,approve,receipt,warehouse,received,exchange,ref};
  };
  return {one,admin,manager,lead,other,buyer,run,product,make};
}

test('RET-03 RET-05 AC-13-14 AC-13-17 AC-13-20 · двойное нажатие не принимает вторую упаковку',async t=>{
  const {one,manager,other,make}=await fixture(t);
  const o=await make();
  const claim=await o.approve();
  const first=await o.receipt();
  await other.visit(o.path,first,403);
  await manager.visit(o.path,{...first,checked:0},422);
  await manager.visit(o.path,{...first,when:dayAgo(-2)},422);
  const statuses=await Promise.all([1,2].map(async()=> (await manager.visit(o.path,first,[303,409])).status));
  assert.deepEqual(statuses.sort(),[303,409]);
  assert.equal(await o.received(),1);
  const due=()=>one('SELECT due_at,manual,external FROM ret_units WHERE claim_id=$1 ORDER BY id LIMIT 1',claim);
  const initial=await due();
  assert.equal(initial.manual.actor,manager.uid);
  const stale={...await o.receipt(),receiver:'Другой сотрудник'};
  await o.warehouse(claim,1,'TEST-RET-WH1');
  const current=await due();
  assert.ok(current.manual&&current.external);
  assert.deepEqual(initial.due_at,current.due_at);
  await manager.visit(o.path,stale,409);
  await manager.visit(o.path,await o.receipt(),409);
  const fresh={...await o.receipt(),when:dayAgo(0)};
  await manager.visit(o.path,fresh);
  assert.equal(await o.received(),2);
  const staleWarehouse={...await o.receipt(),receiver:'Новый сотрудник'};
  await o.warehouse(claim,3,'TEST-RET-WH2');
  await manager.visit(o.path,staleWarehouse,409);
  assert.equal(await o.received(),3);
  assert.equal((await one("SELECT count(*)::int n FROM ret_events WHERE claim_id=$1 AND action='receipt'",claim)).n,2);
  assert.match(text(await o.card()),/Принято в 1С/);
});

test('RET-03 AC-13-12 · обновление остатка и защита от повторной отправки заявки',async t=>{
  const {one,manager,product,make}=await fixture(t);
  const o=await make();
  const first=await o.request(1);
  await manager.visit(o.path,first);
  await manager.visit(o.path,first,409);
  assert.equal((await one('SELECT count(*)::int n FROM ret_claims WHERE order_id=$1',o.id)).n,1);
  assert.ok((await o.card()).includes('name="qty'+product+'" min="0" max="2"'));
  await manager.visit(o.path,await o.request(2));
  assert.ok(!(await o.card()).includes('name="qty'+product+'"'));
});

test('RET-03 RET-07 RET-08 AC-13-02 AC-13-10 AC-53-02 · тестовый возврат двумя выплатами и сверка двух источников',async t=>{
  const {one,manager,admin,other,lead,buyer,make}=await fixture(t);
  const o=await make(2,'online');
  const c=await o.approve();
  const form=op=>o.form(op,admin);
  const post=(body,status=303)=>admin.visit(o.path,body,status);
  const count=async table=>(await one('SELECT count(*)::int n FROM '+table)).n;
  for(const actor of [manager,other,lead,buyer]){
    if([manager,lead].includes(actor))assert.doesNotMatch(await o.card(actor),/demoReceive/);
    await actor.visit(o.path,{operation:'demoReceive',claim:c},403);
  }
  assert.match(text(await o.card(admin)),/Тестовый обмен.*Деньги не переводятся/);
  const input=await form('demoReceive');
  await post({...input,orderRevision:999},409);
  await post({...input,claim:999},409);
  await post({...input,returnVersion:''},409);
  await one("UPDATE v2_controls SET enabled=false WHERE name='ut_dispatch'");
  await post(input,409);
  await one("UPDATE v2_controls SET enabled=true WHERE name='ut_dispatch'");
  assert.equal(await o.received(),0);
  await post(input);
  await post(input,409);
  assert.equal(await o.received(),1);
  const first=await form('demoPartial');
  await post({...first,amount:5000000},422);
  await post({...first,unit:999999},409);
  const control=()=>one('SELECT paid::int,due::int,due_at,corrected_at FROM ret_control WHERE id=$1',first.unit);
  const started=await control();
  await post(first);
  assert.deepEqual(await control(),{...started,paid:227500,due:227500});
  await post(first,409);
  assert.equal(await count('led_refunds'),0);
  await post(await form('demoMirror'));
  assert.equal(await count('ret_payouts'),1);
  assert.equal(await count('ret_sources'),3);
  const history=async()=>text((await buyer.visit(o.history)).html);
  assert.match(await history(),/Оплачено изначально 9 100 ₽.*Возвращено 2 275 ₽.*Осталось оплачено 6 825 ₽/);
  await post(await form('demoSettle'));
  assert.equal(await count('ret_payouts'),2);
  assert.equal((await one("SELECT count(*)::int n FROM v2_events WHERE kind='refund'")).n,2);
  assert.equal(await count('led_refunds'),1);
  assert.ok((await control()).corrected_at);
  assert.match(await history(),/Возвращено 4 550 ₽.*Осталось оплачено 4 550 ₽/);
  assert.doesNotMatch(await history(),/Помята упаковка|DEMO-|TEST-/);
  const keep=await o.form('keep');
  await manager.visit(o.path,{...keep,reason:'Покупатель оставил второй мешок'});
  assert.equal((await one('SELECT status FROM ret_claims WHERE id=$1',c)).status,'closed');
  assert.equal((await one('SELECT returned::int FROM level_purchases WHERE ref=$1',o.ref)).returned,455000);
  assert.equal(await count('pay_attempts'),1);
  assert.ok(!(await buyer.visit('/p/'+o.id)).hidden.ticket);
});

test('RET-08 AC-53-04 AC-53-05 · прошлое решение не закрывает новый спор по той же выплате',async t=>{
  const {one,manager,admin,lead,make}=await fixture(t);
  const o=await make(1,'online');
  const claim=await o.approve();
  await admin.visit(o.path,await o.form('demoReceive',admin));
  await admin.visit(o.path,await o.form('demoSettle',admin));
  const dispute=async()=>({...await o.form('dispute'),reason:'Покупатель не видит возврата'});
  const resolve=async()=>({...await o.form('resolve',lead),reason:'Источник подтвердил выплату'});
  const first=await dispute();
  await manager.visit(o.path,first);
  const prior=await resolve();
  await lead.visit(o.path,prior);
  await manager.visit(o.path,await dispute());
  await lead.visit(o.path,prior,409);
  const legacy={...prior};
  delete legacy.returnVersion;
  await lead.visit(o.path,legacy,409);
  const status=async()=>one('SELECT status,issue FROM ret_claims c JOIN ret_units u ON u.claim_id=c.id WHERE c.id=$1',claim);
  assert.deepEqual(await status(),{status:'approved',issue:'dispute'});
  await lead.visit(o.path,await resolve());
  await manager.visit(o.path,first,409);
  assert.deepEqual(await status(),{status:'closed',issue:null});
  assert.equal((await one('SELECT count(*)::int AS n FROM ret_payouts')).n,1);
  assert.equal((await one('SELECT count(*)::int AS n FROM led_refunds')).n,1);
});

test('RET-07 RET-08 AC-53-03 AC-53-04 AC-53-05 · превышение блокирует спорную часть до решения главного',async t=>{
  const {one,admin,manager,lead,buyer,make}=await fixture(t);
  const o=await make(2);
  const c=await o.approve();
  await o.warehouse(c,2,'TEST-WH-PARTS');
  const excess=await o.form('demoExcess',admin);
  await admin.visit(o.path,excess);
  assert.doesNotMatch(await o.card(admin),/demoMirror/);
  assert.equal((await one('SELECT source FROM ret_sources WHERE unit_id=$1',excess.unit)).source,'onec');
  assert.match(text((await buyer.visit(o.history)).html),/Возвращено 4 551 ₽.*Осталось оплачено 4 549 ₽/);
  assert.match(text(await o.card()),/Превышение суммы.*1 ₽/);
  const second=await o.form('demoSettle',admin);
  assert.notEqual(second.unit,excess.unit);
  await admin.visit(o.path,{...second,unit:excess.unit},409);
  await admin.visit(o.path,second);
  assert.deepEqual(await one('SELECT cash::int FROM led_refunds'),{cash:455000});
  const resolve={...await o.form('resolveExcess',lead),reason:'Источник подтвердил, лишний рубль остаётся у покупателя',checked:1};
  await manager.visit(o.path,resolve,403);
  await lead.visit(o.path,{...resolve,checked:0},422);
  await lead.visit(o.path,{...resolve,returnVersion:'0'},409);
  await lead.visit(o.path,resolve);
  await lead.visit(o.path,resolve,409);
  assert.deepEqual(await one('SELECT max(cash)::int total,count(*)::int n FROM led_refunds'),{total:910000,n:2});
  assert.equal((await one('SELECT status FROM ret_claims WHERE id=$1',c)).status,'closed');
  assert.match(text((await buyer.visit(o.history)).html),/Возвращено 9 101 ₽.*Осталось оплачено 0 ₽/);
});

test('RET-03 AC-13-09 · на склад сдаём по проверенному адресу и часам, закрытие и смена графика требуют согласования',async t=>{
  const {one,manager,admin,lead,make,run}=await fixture(t);
  const o=await make(2);
  const desk='/manager/v2-returns';
  const settings=async actor=>{
    const page=await actor.visit(desk);
    const form=(page.html.match(/<form\b[^>]*>[^]*?<\/form>/g)||[]).map(val)
      .find(x=>x.operation==='returnPoint'&&x.point==='TEST-MSK');
    assert.ok(form,'нет настройки приёма возвратов');
    return {...form,enabled:1,returnHours:'Пн–Пт 09:00–14:00'};
  };
  const pick=async()=> {
    const html=await o.card();
    return html.match(/<option value="([^"]+)">Москва · Тестовый пункт · не для поездок · Пн–Пт/)?.[1];
  };
  const old={...await o.request(1),method:'warehouse',accepting:1,hours:'09–18',place:'Случайный адрес'};
  await manager.visit(o.path,old,422);
  const cfg=await settings(admin);
  await manager.visit(desk,cfg,403);
  await lead.visit(desk,cfg);
  await admin.visit(desk,cfg,409);
  const valid={...old,returnPoint:await pick()};
  assert.ok(valid.returnPoint);
  await manager.visit(o.path,{...valid,accepting:0},422);
  await admin.visit(desk,{...await settings(admin),returnHours:'Пн–Пт 12:00–16:00'});
  await manager.visit(o.path,valid,409);
  await manager.visit(o.path,{...valid,returnPoint:await pick()});
  const decision=await o.form('approve',lead);
  const claim=await one('SELECT place,hours FROM ret_claims WHERE id=$1',decision.claim);
  assert.deepEqual(claim,{place:'Москва, Тестовый пункт · не для поездок',hours:'Пн–Пт 12:00–16:00'});
  await one("UPDATE ship_points SET enabled=false WHERE point='TEST-MSK'");
  await lead.visit(o.path,decision,409);
  assert.match(text(await o.card()),/Повторно согласуйте/);
  assert.equal(await pick(),undefined);
  await one("UPDATE ship_points SET enabled=true WHERE point='TEST-MSK'");
  assert.equal(await pick(),undefined);
  await lead.visit(desk,await settings(lead));
  assert.ok(await pick());
  await lead.visit(o.path,decision,409);
  const revise=await o.form('changePoint');
  await manager.visit(o.path,{...revise,returnPoint:await pick(),accepting:1,reason:'Проверено в разговоре'});
  await lead.visit(o.path,decision,409);
  await lead.visit(o.path,await o.form('approve',lead));
  assert.equal(await o.received(),0);
  const before=await o.form('receipt');
  const snapshot=()=>one(`SELECT c.*, (SELECT count(*)::int FROM ret_points) AS changes
    FROM ret_claims c WHERE c.id=$1`,decision.claim);
  const state=await snapshot();
  const sql=require('node:fs').readFileSync(require.resolve('../src/db/v2-ret.sql'),'utf8');
  await run(async db=>{await db.query(sql);await db.query(sql);});
  assert.deepEqual(await snapshot(),state);
  assert.deepEqual(await o.form('receipt'),before);
});

test('RET-05 AC-13-21 AC-13-23 · корректировка складской приёмки затрагивает дополнительную заявку ровно один раз',async t=>{
  const {one,lead,manager,make}=await fixture(t);
  const o=await make();
  const c=await o.approve(2);
  const {child}=await o.warehouse(c,3,'EXTRA-1');
  assert.ok(child);
  const approval=await o.form('approve',lead);
  assert.equal(+approval.claim,child);
  await o.warehouse(c,2,'EXTRA-2');
  const read=()=>one('SELECT id,issue,due_at,accepted_at FROM ret_control WHERE claim_id=$1',child);
  assert.equal((await read()).issue,'shortfall');
  await lead.visit(o.path,approval,409);
  await lead.visit(o.path,{operation:'approve',claim:child},409);
  assert.equal(await o.received(),2);
  await o.warehouse(c,3,'EXTRA-3');
  assert.equal((await read()).issue,null);
  await lead.visit(o.path,await o.form('approve',lead));
  const original=await read();
  assert.ok(original.due_at);
  await o.warehouse(c,2,'EXTRA-4');
  assert.equal((await read()).issue,'shortfall');
  assert.match(text(await o.card(manager)),/Расхождение приёмки/);
  await o.warehouse(c,3,'EXTRA-5');
  assert.deepEqual(await read(),original);
  assert.equal((await one('SELECT count(*)::int n FROM ret_claims WHERE parent=$1',c)).n,1);
});

test('RET-05 AC-13-23 · пересмотр отказа учитывает исправление приёмки и не создаёт новую допзаявку',async t=>{
  const {one,lead,manager,make}=await fixture(t);
  const o=await make(),claim=await o.approve(2);
  const {child}=await o.warehouse(claim,3,'DENIED-1');
  const reject=async()=>lead.visit(o.path,{...await o.form('reject',lead),reason:'Уточнить количество'});
  const resubmit=async()=>manager.visit(o.path,{...await o.form('resubmit'),reason:'Повторно сверить'});
  const read=()=>one('SELECT voided,issue,external,accepted_at,due_at,due FROM ret_control WHERE claim_id=$1',child);
  await reject();
  await o.warehouse(claim,2,'DENIED-2');
  assert.equal((await read()).voided,true);
  await resubmit();
  await lead.visit(o.path,{operation:'approve',claim:child},409);
  assert.deepEqual(await read(),{voided:false,issue:'shortfall',external:null,accepted_at:null,due_at:null,due:'0'});
  assert.equal(await o.received(),2);
  assert.match(text(await o.card(lead)),/Проверьте приёмку/);
  await reject();
  assert.equal((await o.warehouse(claim,3,'DENIED-3')).child,null);
  assert.equal((await read()).voided,true);
  assert.equal((await read()).external.event,'DENIED-3');
  assert.equal(await o.received(),2);
  await resubmit();
  await lead.visit(o.path,await o.form('approve',lead));
  assert.equal(await o.received(),3);
  assert.equal((await one('SELECT count(*)::int n FROM ret_claims WHERE parent=$1',claim)).n,1);
});
