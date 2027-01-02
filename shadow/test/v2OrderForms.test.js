'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const bcrypt=require('bcryptjs');
const {openMemory}=require('../v2Memory.cts');
const {checkout}=require('../v2Checkout.cts');
const {build,forCheckout}=require('../catalog.cts');
const access=require('../liveAccess.cts');
const ledger=require('../v2Orders.cts');
const receipts=require('../v2Receipts.cts');
const shop=require('../shop.cts');
const editor=require('../desk.cts');

// The test ledger is in memory. The quote requires no database or network.
// The connection string only exercises the login policy:
// every authentication, buyer lookup and tariff read uses the injected DB.
test('Формы магазина и отдела → штатный расчёт V2 → собственная очередь → карточка заказа',async t=>{
  const db=await openMemory();
  const engine=checkout();
  t.after(async()=>{await engine.close();await db.close()});
  const phone=id=>'+7900000'+String(id).padStart(4,'0');
  const url='postgresql://test:dummy@postgres-gegq.railway.internal:5432/ligalap_v2';
  const env={SHADOW_SOURCE_URL:url,SHADOW_LIVE_URL:url,SHADOW_MODE:'mirror',SHADOW_PHONE:phone(1),
    SHADOW_PICKUP_WAREHOUSES:JSON.stringify({Варшавка:randomUUID(),СПБ:randomUUID()})};
  const pass=randomUUID(),hash=bcrypt.hashSync(pass,4),read=fn=>fn(db);
  const auth=access.create(env,{read});
  const identity=async id=>{
    const user=await auth.login(phone(id),pass);
    const card={id,epoch:0,phone:phone(id),name:'Участник '+id,role:user.role};
    const session={token:randomUUID(),role:user.role,identity:user};
    return {session,card,orderAccess:access.orderScope(session,card)};
  };
  const one=async(sql,params)=>(await db.query(sql,params)).rows[0];
  const dispatch=id=>one("SELECT state,reason FROM v2.queue WHERE order_id=$1 AND target='onec'",[id]);
  const count=async()=>Number((await one('SELECT count(*) n FROM v2.orders')).n);
  const point={point:'Варшавка',city:'Москва',address:'Пример, 1',hours:'9–18',note:''};
  const manager={id:2,name:'Участник 2',revision:1,value:'2:1'};
  await db.exec('CREATE SCHEMA v2');
  await ledger.install(db);
  await require('../v2Onec.cts').install(db);
  for(const [id,role] of [[1,'breeder'],[2,'manager'],[4,'breeder'],[5,'breeder']])
    await db.query(`INSERT INTO users(id,phone,name,role,password_hash,referral_code,is_admin)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,[id,phone(id),'Участник '+id,role,hash,'ref'+id,id===1]);
  await db.query("INSERT INTO ut_managers(uid,manager_ref,label) VALUES(2,$1,'Сотрудник')",[randomUUID()]);
  await db.query("INSERT INTO settings(key,value) VALUES('checkout',$1)",[JSON.stringify({
    courier:true,courier_price:250,pickup:true,pickup_locations:[{...point,enabled:true}]})]);
  await db.exec(`INSERT INTO orders(id,user_id,items,address,total,details) VALUES
    (99,4,'[]','',300,'{"kind":"breeder"}'),(100,5,'[]','',100,'{"kind":"owner"}')`);
  const rows=[];
  for(const [id,sku,cents] of [[31,'34100028',0],[32,'22111111',30015]]){
    const p={id,sku,cents,name:'Корм',brand:'BOWL WOW',pack:'17 кг',active:!!cents,linked:true,
      onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1,unpriced:!cents};
    await db.query(`INSERT INTO products(id,sku,name,brand,pack,active,price,onec_ref,onec_pack,onec_units)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,1)`,[id,sku,p.name,p.brand,p.pack,p.active,cents/100,p.onec_ref,p.onec_pack]);
    rows.push(p);
  }
  const snapshot=build({source:'local',readOnly:true,expected:1,rows:[rows[1]],excluded:[rows[0]]},'local',Date.now());
  const desk={
    stocks:async()=>new Map(),
    buyers:require('../deskBuyers.cts').create(read,null,true),
    terms:require('../deskTerms.mts').create(read,env),
    options:async()=>({warehouses:[{id:'Варшавка',name:'Москва'},{id:'СПБ',name:'Санкт-Петербург'}],managers:[manager],pickup:[point]}),
    // Only the live 1C stock register is represented by synthetic values.
    async validate({orderWarehouse,order_manager,items}){
      assert.equal(orderWarehouse,'Варшавка');assert.equal(order_manager,manager.value);
      return {orderWarehouse,manager,items:items.map(({id,qty,sku,seriesChoice})=>({id,qty,sku,
        ...(seriesChoice&&{seriesChoice,shortage:qty-seriesChoice.reduce((n,s)=>n+s.packs,0)})}))};
    }
  };
  const orders={
    async submit(ctx){
      const saved=await ledger.submit(db,{...ctx,packages:forCheckout(ctx.snapshot)},env);
      return {...saved,path:'/v2/orders/'+ctx.key};
    },
    buyerHistory:(scope,index)=>receipts.buyerHistory(db,scope,index,env)
  };
  const shopper=async id=>{
    const {session,orderAccess,card}=await identity(id);
    const index=require('../history.cts').compile({customers:[card],orders:[],contacts:[],managers:[]},
      {currentOrders:()=>[],profiles:new Map()});
    const role=session.role,sid=randomUUID();
    session.personal={orderWarehouse:role==='owner'?'СПБ':'Варшавка'};
    require('../shopCity.mts').prepare(session,(await desk.options()).warehouses);
    const go=async(path,form)=>{
      if(path==='/purchases'||form?.action==='repeatPurchase'){
        const merged=await orders.buyerHistory(orderAccess,index);
        session.purchases=require('../history.cts').purchases(merged,id,snapshot);
      }
      return shop.handle({session,role,kind:role,orderAccess,orders,snapshot,desk,
        checkout:engine,sid,current:()=>true,path,post:!!form,b:form&&{...form,kind:role,token:session.token},
        send:(status,body)=>({status,body}),redirect:location=>({status:303,location})});
    };
    assert.equal((await go('/cart/add',{id:'32'})).location,'/cart');
    const page=await go('/checkout');
    assert.equal(page.status,200);
    const key=page.body.match(/name="key" value="([^"]+)"/)?.[1];
    assert.ok(key);
    return {session,orderAccess,go,key,index};
  };
  const checkReceipt=async({session,orderAccess,index},key,number)=>{
    const result=await receipts.receipt(db,orderAccess,key,env,session.token,null,null,false,{index,session,snapshot});
    assert.equal(result?.order.number,number);
    assert.ok(result.rendered.includes('Заказ № '+Number(number.slice(3))+'</h1>'));
    assert.equal((result.rendered.match(/class="order-card"/g)||[]).length,1);
    assert.doesNotMatch(result.rendered,/Проверка|shadow-pickup|\+7000000000[23]/);
    return result.rendered;
  };
  const staff=await identity(2);
  async function priceJourney(t,live){
    const pricing=require('../priceOrders.cts'),changes=require('../orderChanges.cts');
    const store=require('../store.cts').openStore(':memory:',require('node:crypto').randomBytes(32).toString('base64url'));
    t.after(()=>store.close());
    const view=require('../catalog.cts').orderable(snapshot);
    assert.equal(require('../catalogSearch.cts').search(view,'breeder',{q:'34100028'}).total,1);
    const runtime=()=>require('../v2Runtime.cts').create(live?{...env,V2_ORDER_MODE:'live',V2_PREVIOUS_EXCHANGE:'stopped',
      V2_FINAL_KM:'KM-000100',RAILWAY_PUBLIC_DOMAIN:'ll-shadow-production.up.railway.app'}:
      {...env,V2_ORDER_MODE:'prepared'},{store,connect:read,...(live&&{
        onecApi:{install:async()=>{},create:()=>({ready:true})},
        bankApi:{install:require('../v2Bank.cts').install,create:()=>({ready:true})}})});
    const pendingOrders=await runtime();
    assert.equal(changes.prepared(pendingOrders),!live);
    assert.equal(pendingOrders.health().enabled,live);
    for(const [id,delegated] of [[4,false],[5,false],...(live?[[4,true]]:[])]){
      const before=await count();
      const jobs=async()=>Number((await one('SELECT count(*) n FROM v2.queue')).n);
      const previousJobs=await jobs();
      const {session,card}=await identity(id),role=session.role,sid=randomUUID();
      if(delegated){
        const owner={id:'1',epoch:'0'};
        session.identity={id:'acting.'+role,owner,role};
        session.admin={...owner,role:'admin'};
        session.customer={role,subject:'u'+id,phone:card.phone,stamp:require('../history.cts').stamp(card)};
      }
      const orderAccess=access.orderScope(session,card);
      assert.ok(orderAccess);
      session.personal={orderWarehouse:'Варшавка'};
      require('../shopCity.mts').prepare(session,(await desk.options()).warehouses);
      const go=(path,b,purchaseRef)=>shop.handle({session,role,kind:role,orderAccess,orders:pendingOrders,
        snapshot:view,desk,checkout:engine,sid,current:()=>true,path,post:!!b,purchaseRef,
        b:b&&{...b,kind:role,token:session.token},send:(status,body)=>({status,body}),redirect:location=>({status:303,location})});
      assert.equal((await go('/cart/add',{id:'31'})).status,303);
      if(id===4)assert.equal((await go('/cart/add',{id:'32'})).status,303);
      const form=await go('/checkout');
      assert.equal(form.status,200);
      assert.match(form.body,/Цену назначит менеджер/);
      const key=form.body.match(/name="key" value="([^"]+)"/)[1];
      const post={key,method:'pickup',point:'0',payment:'online',who:'me',expected_delivery:'0',comment:'Уточните цену'};
      assert.equal((await go('/checkout',{...post,manual_31:'1'})).status,400);
      const accepted=await go('/checkout',post);
      assert.equal(accepted.location,'/purchases?order=q'+key,accepted.body?.match(/role="alert">([^<]+)/)?.[1]);
      assert.notEqual((await go('/checkout',post)).status,303);
      assert.equal(store.staffTrials('manager').filter(pricing.pending).length,1);
      const request=store.trial(key);
      assert.equal(request.buyerSubject,'u'+id);
      assert.equal(request.shopPricing.actor,delegated?1:id);
      assert.equal(!!request.shopPricing.acting,delegated);
      assert.equal(pricing.purchases(store,{...card,phone:phone(9)},role,view).length,0);
      const load=()=>session.purchases=pricing.purchases(store,card,role,view);
      assert.equal(load()[0].pendingPrice,true);
      assert.equal(await count(),before);
      assert.equal(await jobs(),previousJobs);
      assert.equal(load()[0].items[0].unit,null);
      assert.match((await go('/purchases',null,'q'+key)).body,/Менеджер назначит цену/);
      const priceDesk={...desk,async validate(data){
        // Live pricing enforces the same manager and stock checks as any desk order.
        assert.equal(data.priceEdit,!live);
        const v=await desk.validate(data);
        if(!live&&id===5)v.items[0].stockUnknown=true;
        return v;
      }};
      const ctx={...staff,desk:priceDesk,snapshot,orders:await runtime(),store,sid:randomUUID(),checkout:engine,valid:()=>true};
      const state=await changes.load(ctx,key);
      assert.equal(state.canPay,false);assert.equal(state.canEdit,true);
      const data=await require('../deskRepeat.cts').editRecord({...ctx,record:state.record,change:changes.descriptor(state)});
      assert.ok(data);assert.equal(data.repeat.lines[0].p.manualPrice,true);
      const markup=editor.page(await editor.optionsFor(desk),staff.session,data.client,data.repeat);
      assert.match(markup,/data-price-edit/);
      assert.doesNotMatch(markup,/data-draft-only|Черновик заказа|Заказ сохранится как черновик/);
      const editKey=markup.match(/name="key" value="([^"]+)"/)[1];
      const lines=data.repeat.lines.map(({p,qty})=>({id:p.id,price:p.price,sku:p.sku,qty,...(p.manualPrice&&{customPrice:'8017,35'})}));
      const b={key:editKey,token:staff.session.token,revision:'shadow',subject:'u'+id,method:'pickup',point:'0',
        ...(live&&{order_manager:manager.value}),payment:'online',orderWarehouse:'Варшавка',who:'me',expected_delivery:'0',repeat_id:key,lines:JSON.stringify(lines)};
      const result=await editor.submit({...ctx,b,revise:input=>changes.revise(ctx,input)});
      if(live){
        assert.equal(result.url,'/v2/orders/'+key,result.error);
        assert.equal((await editor.submit({...ctx,b,revise:input=>changes.revise(ctx,input)})).url,result.url);
        const placed=await one('SELECT * FROM v2.orders WHERE checkout_key=$1',[key]);
        assert.equal(placed.details.orderNote,post.comment);
        assert.equal(Number(placed.total_cents),801735+(id===4?30015:0));
        assert.equal(placed.items.find(x=>x.id===31).manual,true);
        assert.equal(placed.user_id,id);
        assert.equal(placed.actor_id,manager.id);
        assert.equal(placed.details.priceRequestedBy,delegated?1:id);
        // The manager just reviewed and priced this request at the desk.
        assert.deepEqual(await dispatch(placed.id),{state:'queued',reason:null});
        assert.equal(await count(),before+1);
        assert.equal(await jobs(),previousJobs+2);
        assert.equal(load().length,0);
        assert.equal(store.staffTrials('manager').filter(pricing.pending).length,0);
        // A process can exit after the queue transaction but before the
        // local projection knows that pricing has completed.
        const raw=store.trial(key);
        assert.ok(store.reviseTrial({...raw,shopPricing:{...raw.shopPricing,issued:false}},raw.version));
        assert.equal(load().length,1);
        const resumed=await runtime();
        assert.equal(load().length,0);
        assert.equal(await count(),before+1);
        assert.equal(await jobs(),previousJobs+2);
        assert.equal(await changes.load({...ctx,orders:resumed},key),null);
        const index=require('../history.cts').compile({customers:[card],orders:[],contacts:[],managers:[]},
          {currentOrders:()=>[],profiles:new Map()});
        assert.equal((await resumed.buyerHistory(orderAccess,index)).forUser(id).filter(o=>o.id===placed.id||o.ref==='v'+placed.id).length,1);
        continue;
      }
      assert.equal(result.url,'/manager/v2-orders/'+key,result.error);
      assert.equal(store.staffTrials('manager').filter(pricing.pending).length,0);
      const [updated]=load();
      assert.equal(updated.pendingPrice,false);
      assert.equal(!!store.trial(key).items[0].stockUnknown,id===5);
      if(id===5)assert.equal(store.trial(key).items[0].shortage,undefined);
      assert.equal(updated.total,801735+(id===4?30015:0));
      assert.equal(updated.orderNote,post.comment);
      assert.equal(updated.statusLabel,'Цена согласована');
      assert.equal(await count(),0);
      assert.equal((await one('SELECT count(*)::int n FROM v2.queue')).n,0);
    }
  }
  await t.test('Shadow. Заказ без цены → ручная цена без движения денег и остатков',t=>priceJourney(t,false));
  const client=await shopper(4);
  const shipping={key:client.key,method:'pickup',point:'0',payment:'online',who:'me',expected_delivery:'0'};
  await t.test('До переключения клиенту возвращается корзина без записи в журнал',async()=>{
    const failed=await client.go('/checkout',shipping);
    assert.equal(failed.status,409);
    assert.match(failed.body,/Оформление временно недоступно\. Заказ не отправлен\./);
    assert.equal(shop.size(client.session),1);
    assert.equal(client.session.shop.history.length,0);
    assert.equal(await count(),0);
  });
  await ledger.heartbeat(db,'onec',true);
  await ledger.heartbeat(db,'bank',true);
  await ledger.activate(db,{confirmedStopped:true,finalNumber:'KM-000100'});
  await t.test('Заводчик. Самовывоз, онлайн, реальные данные профиля, защищённая ссылка на заказ',async()=>{
    const result=await client.go('/checkout',shipping);
    assert.equal(result.location,'/v2/orders/'+client.key,result.body?.match(/role="alert">([^<]+)/)?.[1]);
    assert.equal(shop.size(client.session),0);
    const card=await checkReceipt(client,client.key,'KM-000101');
    assert.ok(card.includes(phone(4)));
    assert.match(card,/name="ref" value="v101"/);
    assert.match(card,/300,15 ₽/);
    const list=(await client.go('/purchases')).body;
    assert.ok(list.includes(result.location));
    assert.match(list,/Заказ № 101/);
    assert.doesNotMatch(list,/shadow-pickup|Тестовая|private-|KM-000101/);
    assert.ok(!list.includes(phone(4))&&!list.includes(rows[1].onec_pack));
    assert.ok(list.includes(result.location+"#repeat"));
    assert.equal((await client.go('/cart',{action:'repeatPurchase',ref:'v102'})).status,403);
    const {details}=await one('SELECT details FROM v2.orders WHERE id=101');
    assert.equal(details.orderWarehouse,'Варшавка');
    assert.equal(details.warehouseRef,JSON.parse(env.SHADOW_PICKUP_WAREHOUSES).Варшавка);
    assert.equal(details.managerRef,undefined);
    await client.go('/checkout',shipping);
    assert.equal(await count(),1);
    assert.equal((await one("SELECT state FROM v2.queue WHERE order_id=101 AND target='bank'")).state,'held');
    assert.deepEqual(await dispatch(101),{state:'held',reason:'manager_confirmation'});
  });
  await t.test('Владелец. Курьер с подтверждённым тарифом и временем, чек только для своего профиля',async()=>{
    const owner=await shopper(5);
    const form={key:owner.key,method:'delivery',payment:'qr_cash',city:'Москва',street:'Тестовая, 2',flat:'7'};
    assert.equal((await owner.go('/checkout',form)).status,422);
    assert.equal(await count(),1);
    const date=require('../../src/delivery/runs').moscowDay(1);
    const result=await owner.go('/checkout',{...form,date,slot:'9:00–14:00',who:'me',expected_delivery:'250'});
    assert.equal(result.location,'/v2/orders/'+owner.key,result.body?.match(/role="alert">([^<]+)/)?.[1]);
    const html=await checkReceipt(owner,owner.key,'KM-000102');
    assert.match(html,/Тестовая, 2, кв. 7/);assert.match(html,/550,15 ₽/);
    assert.match(html,/250 ₽/);assert.match(html,/9:00–14:00/);assert.doesNotMatch(html,/без доставки/);
    const {details}=await one('SELECT details FROM v2.orders WHERE id=102');
    assert.equal(details.date,date);
    assert.equal(details.feeCents,25000);
    assert.equal(details.city,'Москва');
    assert.equal(details.orderWarehouse,'СПБ');
    assert.equal(details.warehouseRef,JSON.parse(env.SHADOW_PICKUP_WAREHOUSES).СПБ);
    assert.equal(details.managerRef,undefined);
    assert.equal(await receipts.receipt(db,client.orderAccess,owner.key,env),null);
    const personal=(await owner.go('/purchases')).body;
    assert.ok(personal.includes(result.location));
    assert.doesNotMatch(personal,/Заказ № 101|кв. 7/);
    assert.equal((await owner.go('/cart',{action:'repeatPurchase',ref:'v101'})).status,403);
    assert.deepEqual(await dispatch(102),{state:'held',reason:'manager_confirmation'});
  });
  const store={profiles:new Map(),currentOrders:()=>[],saveTrial:()=>assert.fail('Запись в пробный журнал запрещена')};
  const deskOrder=async changes=>{
    const markup=editor.page(await editor.optionsFor(desk),staff.session);
    const key=markup.match(/name="key" value="([^"]+)"/)?.[1];
    assert.ok(key);
    const body={key,token:staff.session.token,revision:'shadow',subject:'u4',method:'pickup',point:'0',
      payment:'qr_cash',orderWarehouse:'Варшавка',who:'me',expected_delivery:'0',...changes};
    const ctx={...staff,store,desk,snapshot,sid:randomUUID(),b:body,orders,checkout:engine,valid:()=>true};
    const [first,retry]=await Promise.all([editor.submit(ctx),editor.submit(ctx)]);
    assert.equal(first.url,'/v2/orders/'+key,first.error);
    assert.deepEqual(first,retry);
    return key;
  };
  await t.test('Менеджер. 34100028 по ручной цене, две упаковки из серии, три под обеспечение',async()=>{
    const key=await deskOrder({lines:JSON.stringify([{id:31,sku:'34100028',qty:5,price:0,customPrice:'8017',
      seriesChoice:[{key:'e'.repeat(32),packs:2}]}]),remainder_31:'3'});
    const page=await checkReceipt(staff,key,'KM-000103');
    assert.match(page,/40\s085 ₽/);assert.match(page,/Под обеспечение · 3 шт/);
    assert.match(page,/Выбрано по сериям · 2 шт/);
    const received=await checkReceipt(client,key,'KM-000103');
    assert.match(received,/40\s085 ₽/);assert.doesNotMatch(received,/Цена назначена менеджером/);
    assert.equal(await count(),3);
  });
  await t.test('Отдел. Ручное изменение существующей цены, другой получатель и оплачиваемая доставка',async()=>{
    const key=await deskOrder({lines:JSON.stringify([{id:32,sku:'22111111',qty:2,price:300.15,customPrice:'310,25'}]),
      method:'courier',city:'Москва',street:'Пример, 10',date:require('../../src/delivery/runs').moscowDay(1),
      onec_comment:'Только отделу',onec_delivery:'Только курьеру',
      who:'other',r_name:'Доверенное лицо',r_phone:phone(10),expected_delivery:'250'});
    const page=await checkReceipt(staff,key,'KM-000104');
    assert.match(page,/Доверенное лицо/);assert.match(page,/870,5 ₽/);
    assert.match(page,/Только отделу/);assert.match(page,/Только курьеру/);
    const received=await checkReceipt(client,key,'KM-000104');
    assert.match(received,/Доверенное лицо/);assert.match(received,/870,5 ₽/);
    assert.doesNotMatch(received,/Только отделу|Только курьеру|Комментарий к заказу|Менеджер 1С/);
    assert.equal((await one('SELECT count(*)::int n FROM public.orders')).n,2);
    assert.equal((await one('SELECT price FROM public.products WHERE id=32')).price,300.15);
    assert.deepEqual(await dispatch(104),{state:'held',reason:'delivery_review'});
    assert.equal(await count(),4);
    const list=(await client.go('/purchases')).body;
    assert.match(list,/Заказ № 104[\s\S]*Заказ № 103[\s\S]*Заказ № 101/);
    assert.doesNotMatch(list,/Заказ № 102|Только отделу|Только курьеру|Доверенное лицо/);
    assert.match(list,/href="\/v2\/orders\/[a-f0-9-]+#repeat"/);
    // A previous manual rate is specific to the original order.
    assert.equal((await client.go('/cart',{action:'repeatPurchase',ref:'v103'})).location,'/cart');
    const unpriced=client.session.shop.lines.get(31);
    assert.equal(unpriced.qty,5);
    assert.equal(unpriced.unit,null);
    assert.equal(unpriced.manualPrice,true);
    assert.equal((await client.go('/checkout')).status,409);
    assert.equal((await client.go('/cart',{action:'repeatPurchase',ref:'v104'})).location,'/cart');
    assert.equal(client.session.shop.lines.get(32).qty,2);
    assert.equal(client.session.shop.lines.get(32).unit,30015);
    assert.equal(await count(),4);
  });
  await t.test('Новый клиент в первом заказе, та же карточка при следующем выборе',async()=>{
    const lines=JSON.stringify([{id:32,sku:'22111111',qty:2,price:300.15}]);
    const key=await deskOrder({subject:'new',kind:'breeder',name:'Новый клиент',phone:phone(20),kennel_names:'Полярная звезда',lines});
    const customer=await one('SELECT * FROM v2.desk_clients WHERE phone=$1',[phone(20)]);
    assert.equal(customer.manager,2);
    assert.equal(customer.actor,2);
    assert.equal(customer.kennel,'Полярная звезда');
    const saved=await one('SELECT * FROM v2.orders WHERE checkout_key=$1',[key]);
    assert.equal(saved.user_id,customer.id);
    assert.equal(saved.details.buyerSubject,'u'+customer.id);
    assert.equal(saved.details.buyer_phone,phone(20));
    assert.equal(Number(saved.total_cents),60030);
    const {items,conflict}=await desk.buyers.clients({q:phone(20),full:phone(20),ids:[]});
    assert.equal(conflict,true);
    assert.equal(items.length,1);
    assert.equal(items[0].subject,saved.details.buyerSubject);
    assert.ok(!items[0].guest);
    assert.ok(!items[0].pending);
    assert.equal((await access.validateBuyer(db,customer.id,'breeder')).phone,phone(20));
    assert.equal(await auth.login(phone(20),pass),null);
    await deskOrder({subject:items[0].subject,lines});
    assert.equal((await one('SELECT count(*)::int n FROM v2.desk_clients')).n,1);
    assert.equal(await count(),6);
  });
  const deskClientInput=number=>{
    const buyer={id:null,fresh:true,name:'Покупатель',kind:'breeder',phone:phone(number)};
    return {session:staff.orderAccess,key:randomUUID(),buyer,
      record:{buyerSubject:'new',buyer:buyer.name,details:{buyer_phone:buyer.phone,kind:buyer.kind,
        onec_manager_id:manager.id,managerRevision:manager.revision}}};
  };
  await t.test('Ответственный и защита от дублей при сохранении нового клиента до переключения',async()=>{
    const published=[];
    const archiveService={applicationApproved:r=>published.push(r),clientAdded:()=>assert.fail('Ожидался кабинет клиента')};
    const intake=require('../clientIntake.cts').create({connect:read,env,archiveService});
    const input=deskClientInput(50),{buyer}=input;
    const before=await count();
    const saved=await intake.createGuest(input);
    assert.deepEqual(await intake.createGuest(input),saved);
    assert.equal(published[0].subject,saved.subject);
    assert.equal(published[0].manager,manager.id);
    assert.equal(published[0].verified_at,null);
    assert.ok(published.every(r=>r.id===published[0].id));
    assert.equal((await one('SELECT count(*)::int AS n FROM v2.client_applications WHERE phone=$1',[buyer.phone])).n,1);
    await assert.rejects(intake.createGuest({...input,key:randomUUID()}),{phoneConflict:true});
    await assert.rejects(intake.createGuest({...input,session:client.orderAccess}),{public:true});
    assert.equal((await desk.buyers.client(saved.subject)).name,buyer.name);
    assert.equal(await count(),before);
  });
  await t.test('Заявка на номер старой карточки сохраняет её. Проверка, уточнение и решение однократны',async()=>{
    await db.query(`INSERT INTO v2.desk_clients(id,phone,name,city,kennel,kind,manager,actor,creation_key)
      VALUES (51,$1,'Покупатель','','','breeder',2,2,gen_random_uuid())`,[phone(51)]);
    await db.query(`INSERT INTO users(id,phone,name,role,password_hash,referral_code)
      VALUES(99,$1,'Главный','lead_manager',$2,'lead_case')`,[phone(99),hash]);
    const lead=(await identity(99)).session;
    const history=require('../historySync.cts').create({orderRevision:1,profiles:new Map(),currentOrders:()=>[]},env,{
      read:async work=>{
        await db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL search_path=pg_catalog');
        try{return await work(db)}finally{await db.exec('ROLLBACK')}
      },direct:{refresh:async r=>r}});
    await history.refresh();
    assert.equal(history.state(),'ready');
    let now=Date.now(),code;
    const sms=require('../registrationSms.cts').create({connect:read,clock:()=>now,
      env:{...env,SHADOW_KEY:require('node:crypto').randomBytes(32).toString('base64url'),
        V2_SMSC_LOGIN:'mock',V2_SMSC_PASSWORD:'mock'},request:async(url,{body})=>{
        code=body.get('mes').match(/\d{6}/)[0];
        return Response.json({id:1,cnt:1});
      }});
    const intake=require('../clientIntake.cts').create({connect:read,env,archiveService:history,sms});
    const {versions}=require('../privacy.cts');
    const context={binding:randomUUID(),ip:'127.0.0.1'};
    const data={name:'Покупатель',phone:phone(51),kind:'breeder',city:'Москва',pet:'dog',
      breeds:'Бигль',kennel:'Тест',email:'',password:randomUUID(),consent:'yes',consentVersion:versions.club};
    const consent=id=>one('SELECT * FROM v2.application_consents WHERE application_id=$1',[id]);
    const countConsents=async()=> (await one('SELECT count(*)::int n FROM v2.application_consents')).n;
    const before=await one('SELECT id FROM v2.desk_clients WHERE phone=$1',[data.phone]);
    assert.equal(await countConsents(),0);
    await assert.rejects(intake.submit({...data,consent:undefined},null,context),{status:422});
    await assert.rejects(intake.submit({...data,consentVersion:'old'},null,context),{status:409});
    assert.equal(code,undefined);
    const from=Date.now();
    const {challenge}=await intake.submit(data,null,context);
    const to=Date.now();
    now+=61000;
    const resent=await sms.resend({...context,id:challenge.id});
    const proof={id:resent.id,binding:context.binding,code};
    assert.equal(await intake.count(lead),0);
    assert.equal(await auth.login(data.phone,data.password),null);
    await assert.rejects(intake.verifySms({...proof,code:'000000'},null),{status:400});
    assert.equal(await countConsents(),0);
    const {identity:app}=await intake.verifySms(proof,null);
    await assert.rejects(intake.verifySms(proof,null),{status:409});
    assert.equal(app.id,String(before.id));
    assert.deepEqual(await intake.submit({...data,password:randomUUID()},null),{});
    assert.deepEqual(await intake.submit({...data,phone:phone(4)},null),{});
    const applicant={role:'applicant',identity:app};
    const [pending]=(await intake.list(lead)).rows;
    assert.equal(pending.match.subject,'u'+before.id);
    assert.equal(pending.match.managerId,manager.id);
    assert.ok(pending.verified_at);
    assert.equal(pending.phone_code,undefined);
    const accepted=await consent(pending.id);
    assert.ok(accepted.accepted_at.getTime()>=from&&accepted.accepted_at.getTime()<=to);
    assert.deepEqual(accepted,{application_id:pending.id,previous_id:null,user_id:before.id,identity_version:app.version,
      event:'submit',consent_version:versions.club,accepted_at:accepted.accepted_at,verified_at:pending.verified_at});
    assert.equal(await intake.count(lead),1);
    const verified=(await intake.profile(applicant)).application.verified_at;
    assert.ok(verified);
    await assert.rejects(intake.list(staff.session),{public:true});
    await intake.decide(lead,{id:pending.id,action:'clarify',comment:'Уточните породу.'});
    assert.equal((await intake.profile(applicant)).application.status,'clarify');
    await assert.rejects(intake.submit({...data,correction:pending.id,consent:'no'},applicant),{status:422});
    await assert.rejects(intake.submit({...data,correction:pending.id,consentVersion:'old'},applicant),{status:409});
    assert.equal(await countConsents(),1);
    const kennelBreeds=[{name:data.kennel,breeds:'Бигль, корги'},{name:'Север',breeds:'Мопс'}];
    await intake.submit({...data,correction:pending.id,kennel:data.kennel+'; Север',kennelBreeds,breeds:'Бигль, корги, Мопс'},applicant);
    const {id,verified_at,kennelBreeds:saved}=(await intake.profile(applicant)).application;
    assert.deepEqual(saved,kennelBreeds);
    assert.deepEqual(verified_at,verified);
    assert.notEqual(id,pending.id);
    const correction=await consent(id);
    assert.ok(correction.accepted_at>=accepted.accepted_at);
    assert.deepEqual(correction,{...accepted,application_id:id,previous_id:pending.id,event:'correction',
      accepted_at:correction.accepted_at});
    assert.deepEqual(await consent(pending.id),accepted);
    const decision={id,action:'approve',manager:manager.id,confirmMatch:true};
    for(const edit of [{id:pending.id},{confirmMatch:false},{manager:99}])
      await assert.rejects(intake.decide(lead,{...decision,...edit}),{public:true});
    assert.equal((await auth.login(data.phone,data.password)).role,'applicant');
    const {subject}=await intake.decide(lead,decision);
    await assert.rejects(intake.decide(lead,decision),{public:true});
    assert.equal(subject,'u'+before.id);
    assert.equal((await auth.promoted(app)).role,'breeder');
    assert.equal((await auth.login(data.phone,data.password)).customerId,before.id);
    assert.equal((await one('SELECT count(*)::int n FROM v2.first_contacts WHERE subject=$1',[subject])).n,1);
    assert.equal(await countConsents(),2);
    assert.deepEqual(history.current().users.get(before.id).kennelBreeds,kennelBreeds);
    await history.refresh();
    assert.deepEqual(history.current().users.get(before.id).kennelBreeds,kennelBreeds);
    const result=await desk.buyers.clients({q:data.phone,full:data.phone,ids:[]});
    assert.equal(result.items.length,1);
    assert.equal(result.items[0].subject,subject);
    assert.ok(!result.items[0].guest);
    await db.query(`INSERT INTO v2.client_applications
      (id,phone,name,city,kennel,kind,breeds,pet,email,verified_at,created_at)
      SELECT gen_random_uuid(),'+79999999'||lpad(i::text,3,'0'),'Клиент '||i,'Москва','','owner',
        'Корги','dog','',now(),now()+i*interval '1 second' FROM generate_series(1,101) i`);
    const first=await intake.list(lead),last=await intake.list(lead,2);
    assert.equal(first.total,101);
    assert.equal(first.rows.length,100);
    assert.equal(last.total,101);
    assert.equal(last.pages,2);
    assert.deepEqual(last.rows.map(r=>r.name),['Клиент 101']);
  });
  await t.test('Добавление покупателя с открытой заявкой сохраняет её данные, роль и идентификатор',async()=>{
    const published=[];
    const archiveService={clientAdded:r=>published.push(r),applicationApproved:()=>assert.fail('Заявка требует решения')};
    const intake=require('../clientIntake.cts').create({connect:read,env,archiveService});
    const input=deskClientInput(52),number=input.buyer.phone;
    const {identity}=await intake.submit({phone:number,name:'Имя из заявки',kind:'owner',city:'Москва',pet:'dog',
      breeds:'Бигль',email:'',consent:'yes',consentVersion:require('../privacy.cts').versions.club},null,{verifiedPhone:number});
    const {subject}=await intake.createGuest(input);
    assert.equal(subject,'u'+identity.id);
    assert.equal(published.length,1);
    assert.equal(String(published[0].id),identity.id);
    const {application}=await intake.profile({role:'applicant',identity});
    assert.equal(application.status,'pending');
    assert.equal(application.kind,'owner');
    assert.equal(application.name,'Имя из заявки');
    assert.equal(await access.validateBuyer(db,Number(identity.id),'breeder'),null);
  });
  await t.test('Имитатор после переключения. Один номер и одна очередь после ручной цены, для обеих ролей',t=>priceJourney(t,true));
});
