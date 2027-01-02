'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const bcrypt=require('bcryptjs');
const access=require('../liveAccess.cts');
const {stamp}=require('../history.cts');
const {install}=require('../v2Ledger.cts');
const {buyerHistory,staffHistory,receipt}=require('../v2Receipts.cts');
const {openMemory}=require('../v2Memory.cts');

test('V2. Просмотр заказов отдела и персональные права на действия',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  await db.exec('CREATE SCHEMA v2');
  await install(db);
  const pass=randomUUID(),hash=bcrypt.hashSync(pass,4);
  const phone=id=>'+7900000'+String(id).padStart(4,'0');
  // The URL is validated locally. Every read runs on the injected PGlite client.
  const url='postgresql://test:dummy@postgres-gegq.railway.internal:5432/ligalap_v2';
  const env={SHADOW_SOURCE_URL:url,SHADOW_LIVE_URL:url,SHADOW_MODE:'mirror',SHADOW_PHONE:phone(1)};
  for(const [id,role] of [[1,'breeder'],[2,'lead_manager'],[3,'manager'],[4,'breeder'],[5,'breeder'],[6,'manager'],[7,'lead_manager']]){
    await db.query(`INSERT INTO users(id,name,password_hash,phone,referral_code,is_admin,role)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,[id,'Имя '+id,hash,phone(id),'user'+id,id===1,role]);
  }
  await db.exec(`INSERT INTO orders(id,user_id,items,total,address,details)
    VALUES(10,5,'[]',10,'','{"kind":"owner"}')`);
  const auth=access.create(env,{read:fn=>fn(db)});
  const scope=async id=>{
    const identity=await auth.login(phone(id),pass);
    const role=identity.role;
    return access.orderScope({role,identity},{id,phone:phone(id),role,epoch:0});
  };
  const [author,manager,buyer,owner,stranger,lead]=await Promise.all([2,3,4,5,6,7].map(scope));
  const admin={role:'admin',id:'1',epoch:'0'};
  const act=(role,id)=>{
    const identity={id:'shadow.'+role,role,owner:{id:admin.id,epoch:admin.epoch}};
    const card={role,id,epoch:0,phone:phone(id)};
    const customer=id?{role,phone:card.phone,subject:'u'+id,stamp:stamp(card)}:null;
    return access.orderScope({role,identity,admin,customer},card);
  };
  const key=randomUUID(),other=randomUUID(),delegated=randomUUID();
  const seriesKey='e'.repeat(32);
  const row={id:2,base:0,sku:'34100028',name:'Корм <для кошек>',brand:'BOWL WOW',pack:'17 кг',
    qty:5,unit:801700,manual:true,seriesChoice:[{key:seriesKey,packs:2}],supply:3,packKey:randomUUID()};
  const privateNote='только для отдела <script>alert(1)</script>';
  const details={kind:"breeder",buyer_phone:phone(4),recipientName:'Покупатель',recipientPhone:phone(4),
    managerName:'Менеджер отдела',managerRef:randomUUID(),onec_manager_id:3,orderWarehouse:'Варшавка',
    method:'pickup',pickup_location:{city:'Москва',address:'Тестовая, 1',hours:'10–18'},
    payment:'online',paymentLabel:'Оплата по ссылке',onecNotes:{order:privateNote+'\nКод 3879\nhttps://private.example',
      delivery:'Позвонить заранее\nТелефон: +79000000999'},manager_note:'Закрытая заметка'};
  const insert=async(id,uuid,actor,uid,d,fee=0)=>{
    await db.query(`INSERT INTO v2.orders(id,number,checkout_key,request_hash,channel,actor_id,actor_role,
        acting,user_id,kind,items,details,goods_cents,fee_cents,total_cents)
      VALUES($1,$2,$3,repeat('a',64),'desk',$4,$5,$6,$7,$8,$9,$10,4008500,$11,4008500+coalesce($11::bigint,0))`,
      [id,'KM-'+String(id).padStart(6,'0'),uuid,actor,actor===2?'lead':'manager',actor===1,uid,
        uid===5?'owner':'breeder',JSON.stringify([row]),d,fee]);
    await db.query("INSERT INTO v2.queue(order_id,target,state,job_key) VALUES($1,'onec','queued',$2)",
      [id,'onec/'+id]);
  };
  await insert(101,key,2,4,details);
  await insert(102,other,6,5,{...details,kind:'owner',onec_manager_id:6,buyer_phone:phone(5),recipientPhone:phone(5),
    method:'delivery',city:'Казань',street:'Пример 2'},null);
  await insert(103,delegated,1,5,{...details,kind:'owner',onec_manager_id:6,buyer_phone:phone(5),recipientPhone:phone(5),payment:'qr_cash',
    pickup_location:{city:'Казань',address:'Пункт выдачи 5'}});
  const token='p'.repeat(43),link='https://ll-shadow-production.up.railway.app/v2/pay/'+token;
  let calls=[];
  const offer={url:link,amount:4007000,total:4008500,paid:1500,expiresAt:Date.now()+86400000};
  await db.query('ALTER TABLE v2.queue ADD COLUMN IF NOT EXISTS payment_snapshot jsonb, ADD COLUMN IF NOT EXISTS onec_snapshot jsonb');
  await db.query("INSERT INTO v2.queue(order_id,target,state,job_key) VALUES(101,'bank','done','bank/101')");
  const update=(reason,paid,source='bank')=>db.query(`UPDATE v2.queue SET reason=$1,payment_snapshot=$2
    WHERE order_id=101 AND target='bank'`,[reason,paid==null?null:{source,total:4008500,paid,due:4008500-paid,checkedAt:new Date()}]);
  await update('bank_pending',1500);
  const bank={offer:async(client,id)=>{assert.equal(client,db);calls.push(id);return offer}};
  const load=(who,k=key,service=bank)=>receipt(db,who,k,env,'csrf_token',service,'payment-nonce',false,{index});

  const index=require('../history.cts').compile({customers:[4,5].map(id=>({
    id,phone:phone(id),role:id===4?'breeder':'owner',name:'Имя '+id
  })),orders:[],contacts:[],managers:[]},{profiles:new Map(),currentOrders:()=>[]});
  await t.test('URL без авторизации, чужой заказ, учебные логины и подмена роли не раскрывают данные или ссылку',async()=>{
    for(const who of [null,owner,{role:'manager',identity:{id:'shadow.manager',role:'manager'}},
      {...buyer,role:'owner'},{...buyer,identity:{...buyer.identity,customerId:5}},
      {...manager,identity:{...manager.identity,live:false}},{...act('manager'),admin:null}]){
      assert.equal(await load(who),null);
    }
    assert.equal(await load(buyer,other),null);
    assert.equal(await load(buyer,key+'?'),null);
    assert.equal(await load(buyer,101),null);
    assert.equal(await buyerHistory(db,null,index,env),index);
    assert.deepEqual(calls,[]);
  });

  await t.test('Покупатель видит свой заказ от менеджера, цены и оплату без внутренних данных',async()=>{
    const {rendered,order}=await load(buyer);
    assert.equal(order.total_cents,4008500);
    assert.equal(order.path,'/v2/orders/'+key);
    assert.equal(order.count,5);
    assert.match(rendered,/<h1>Заказ № 101<\/h1>/);
    assert.doesNotMatch(rendered,/KM-000101/);
    assert.match(rendered,/Корм &lt;для кошек&gt;/);
    assert.match(rendered,/Варшавка|Тестовая, 1/);
    assert.match(rendered,/40\s085 ₽/);
    assert.match(rendered,/Под обеспечение · 3 шт/);
    assert.match(rendered,/aria-current="page" data-section="purchases"/);
    assert.ok(rendered.includes(link));
    assert.match(rendered,/Перейти к оплате/);
    assert.match(rendered,/Уже оплачено[\s\S]*15 ₽[\s\S]*К оплате[\s\S]*40\s070 ₽/);
    assert.doesNotMatch(rendered,/data-tbank-copy|paymentClient.js/);
    for(const hidden of [privateNote,details.managerName,'только для отдела',seriesKey,row.packKey,details.managerRef])
      assert.ok(!rendered.includes(hidden));
    assert.ok(!JSON.stringify(order).includes(token));
    assert.deepEqual(calls,[101]);
  });

  await t.test('Автор заказа и назначенный сотрудник видят обработку и экранированный комментарий',async()=>{
    for(const who of [author,manager]){
      const {rendered}=await load(who);
      assert.doesNotMatch(rendered,/Обмен с 1С|Причина проверки|сверк/);
      assert.match(rendered,/только для отдела &lt;script&gt;/);
      assert.match(rendered,/Выбрано по сериям · 2 шт/);
      assert.match(rendered,/aria-current="page" data-section="orders"/);
      assert.ok(!rendered.includes(privateNote));
      assert.ok(!rendered.includes(details.managerRef));
      assert.ok(!rendered.includes(seriesKey));
      assert.ok(rendered.includes(link));
      assert.match(rendered,/data-tbank-copy="">Копировать/);
      assert.match(rendered,/nonce="payment-nonce" src="\/paymentClient.js/);
    }
  });

  await t.test('Отдел и администратор в роли сотрудника видят ссылку и комментарий без права менять чужой заказ',async()=>{
    const service={...bank,staffState:async()=>({state:'pending'})};
    for(const who of [stranger,lead,{identity:admin,role:'admin'},act('manager'),act('lead')]){
      const {rendered}=await receipt(db,who,key,env,'token',service,null,true,{index});
      assert.ok(rendered.includes(link));
      assert.match(rendered,/только для отдела &lt;script&gt;/);
      assert.match(rendered,/Позвонить заранее/);
      assert.match(rendered,/Проверить оплату/);
      assert.doesNotMatch(rendered,/Изменить заказ|Изменить оплату|Повторить заказ|В режиме «Войти как»/);
      assert.doesNotMatch(rendered,/Код 3879|private\.example|79000000999|Закрытая заметка/);
    }
    for(const who of [manager,author]){
      const {rendered}=await receipt(db,who,other,env,'token',service,null,true,{index});
      assert.match(rendered,/только для отдела/);
      assert.doesNotMatch(rendered,/Изменить заказ|Изменить оплату|Повторить заказ|data-tbank|v2\/pay/);
    }
  });

  await t.test('Проверка платежа доступна сотрудникам отдела, включая административный просмотр сотрудника',async()=>{
    let checks=0;
    const service={ready:true,staffCheck:async(client,id)=>{
      assert.equal(client,db);assert.equal(id,101);checks++;return 'pending';
    }};
    const api=require('../staffPayments.cts');
    const sync=(scope,extra={})=>api.act(db,env,service,{scope,key,index,body:{action:'sync'},valid:()=>true,...extra});
    for(const who of [buyer,act('breeder',4),{...act('manager'),admin:null}])assert.equal(await sync(who),undefined);
    assert.equal(await sync(stranger,{key:delegated}),undefined);
    assert.equal(await sync(manager,{valid:()=>false}),undefined);
    assert.equal(await sync(manager,{body:{action:'sync',amount:'10'}}),undefined);
    assert.equal(await sync(manager,{body:{action:'sms',recipient:'recipient',proof:'a'.repeat(64)}}),undefined);
    assert.equal(checks,0);
    const staff=[author,manager,stranger,lead,act('manager'),act('lead'),{identity:admin,role:'admin'}];
    for(const who of staff)assert.match(await sync(who),/не подтвердил/);
    assert.equal(checks,staff.length);
  });

  await t.test('Нет карточки, связь запрещена или сменился номер. Эти случаи не раскрывают ни комментарии, ни оплату',async()=>{
    const api=require('../staffPayments.cts');
    const service={ready:true,offer:assert.fail,staffCheck:assert.fail,staffState:assert.fail};
    const denied=async view=>{
      for(const who of [manager,stranger,act('lead')]){
        const {rendered}=await receipt(db,who,key,env,'csrf',service,null,false,{index:view});
        assert.doesNotMatch(rendered,/только для отдела|Позвонить заранее|Проверить оплату|Отправить СМС|v2\/pay/);
        assert.equal(await api.act(db,env,service,{scope:who,key,index:view,body:{action:'sync'},valid:()=>true}),undefined);
      }
    };
    await denied({...index,cards:new Map()});
    await denied({...index,cards:new Map([[4,{...index.cards.get(4),blocked:true}]])});
    await denied({...index,cards:new Map([[4,{...index.cards.get(4),phone:phone(9)}]])});
  });

  await t.test('СМС по действующему предложению проходит только после проверки покупателя, статуса и суммы',async()=>{
    const api=require('../staffPayments.cts');
    const config={...env,SHADOW_KEY:require('node:crypto').randomBytes(32).toString('base64url'),
      RAILWAY_SERVICE_NAME:'ll-shadow',RAILWAY_ENVIRONMENT_NAME:'production',RAILWAY_PROJECT_NAME:'breeders-platform',
      V2_SETTINGS:'local',RAILWAY_GIT_BRANCH:'release/ligalap-v2-cutover',V2_PUBLIC_HOST:'www.ligalap.ru',
      SHADOW_PUBLIC_HOST:'ll-shadow-production.up.railway.app',RAILWAY_PUBLIC_DOMAIN:'ll-shadow-production.up.railway.app',
      SHADOW_IMPORT:'off',V2_SMSC_LOGIN:'fixture',V2_SMSC_PASSWORD:'fake'};
    const current={...offer,url:'https://www.ligalap.ru/v2/pay/'+token};
    let state='pending',sent=0;
    const service={ready:true,offer:async()=>current,staffState:async()=>({state}),
      open:async()=>({...current,number:'KM-000101',ticket:'test',state})};
    await require('../staffPaymentSms.cts').install(db);
    await require('../smsAccess.cts').install(db);
    const show=async(who=manager)=> (await receipt(db,who,key,config,'csrf',service,'nonce',false,{index})).rendered;
    assert.doesNotMatch(await show(),/Отправить СМС/);
    await db.query('INSERT INTO verified_phones(phone,uid,main) VALUES($1,4,true)',[phone(4)]);
    const html=await show(stranger);
    assert.match(html,/Отправить СМС/);
    const proof=/name="proof" value="([a-f0-9]{64})"/.exec(html)[1];
    const send=(extra={},scope=stranger)=>api.act(db,config,service,{scope,key,index,
      valid:()=>true,body:{action:'sms',proof,recipient:'buyer',...extra}},async()=>{
        sent++;return {ok:true,json:async()=>({cnt:1,id:34})};
      });
    assert.equal(await send({recipient:'recipient'}),undefined);
    assert.match(await send({proof:'f'.repeat(64)}),/изменились/);
    state='paid';
    assert.match(await send(),/подтвердил оплату/);
    assert.equal(sent,0);
    state='pending';
    assert.match(await send(),/СМСЦ принял/);
    assert.equal(sent,1);
    for(const who of [lead,act('manager'),act('lead')]){
      const page=await show(who);
      assert.doesNotMatch(page,/В режиме «Войти как»/);
      assert.match(page,/Отправить СМС/);
      await db.query("UPDATE v2.staff_payment_sms SET requested_at=now()-interval '2 minutes'");
      const currentProof=/name="proof" value="([a-f0-9]{64})"/.exec(page)[1];
      assert.match(await send({proof:currentProof},who),/СМСЦ принял/);
    }
    assert.equal(await send({},act('breeder',4)),undefined);
    assert.equal(sent,4);
    const audit=await db.query('SELECT actor FROM v2.staff_payment_sms ORDER BY id');
    assert.deepEqual(audit.rows.map(x=>x.actor),[6,7,1,1]);
  });

  await t.test('Администратор в выбранной роли получает лишь доступные ей заказы',async()=>{
    const selected=act('breeder',4);
    const {rendered}=await load(selected);
    assert.match(rendered,/Перейти к оплате/);
    assert.ok(rendered.includes(link));
    assert.doesNotMatch(rendered,/В режиме «Войти как»|data-tbank-copy|data-tbank-url|name="proof"|Отправить СМС|Проверить оплату|только для отдела/);
    const poll=who=>receipt(db,who,key,env,'csrf_token',bank,'payment-nonce',false,{index,paymentOnly:true});
    const fragment=(await poll(selected)).rendered;
    assert.equal(fragment,(await poll(buyer)).rendered);
    assert.ok(fragment.includes(link));
    assert.doesNotMatch(fragment,/data-tbank-copy|data-tbank-url|<script|<html/);
    for(const invalid of [{...selected,customer:undefined},act('owner',5),act('manager')])
      assert.equal(await poll(invalid),null);
    assert.equal((await load(act('manager'))).order.id,101);
    assert.equal((await load(act('manager'),delegated)).order.id,103);
    assert.doesNotMatch((await load(act('manager'),delegated)).rendered,/Обмен с 1С|Причина проверки/);
    assert.equal((await load(act('breeder',4))).order.id,101);
    assert.equal(await load(act('breeder',4),delegated),null);
    const expired=act('breeder',4);expired.customer.stamp='stale';
    assert.equal(await load(expired),null);
    assert.equal(await poll(expired),null);
    const forged=act('manager');forged.admin={...admin,epoch:'5'};
    assert.equal(await load(forged,delegated),null);
  });

  await t.test('Возобновление истёкшей оплаты одинаково при входе покупателя и выборе его администратором',async()=>{
    await update('bank_expired',1500);
    const service={...bank,resumePage:async(_,id)=>{assert.equal(id,101);return link}};
    for(const who of [buyer,act('breeder',4)]){
      const {rendered}=await load(who,key,service);
      assert.ok(rendered.includes(link));
      assert.match(rendered,/data-resume/);
      assert.doesNotMatch(rendered,/data-tbank-copy|data-tbank-url|Проверить оплату|Отправить СМС/);
    }
    await update('bank_pending',1500);
  });

  await t.test('Права на повтор заказа определяет выбранный сотрудник, в аудите оплаты остаётся администратор',async()=>{
    const employee=manager.identity,selected={...act('manager'),employee};
    const {rendered}=await load(selected);
    assert.match(rendered,/Повторить заказ/);
    assert.doesNotMatch((await load(selected,delegated)).rendered,/Повторить заказ/);
    const api=require('../v2Receipts.cts');
    assert.equal((await api.paymentOrder(db,selected,key,index,env)).actor,1);
    for(const invalid of [buyer.identity,lead.identity,{...employee,staffEpoch:'stale'}]){
      assert.equal(await load({...selected,employee:invalid}),null);
    }
  });

  await t.test('До согласования доставки, при оплате на месте и при неизвестной ссылке кнопки оплаты нет',async()=>{
    calls=[];
    const delivery=(await load(owner,other)).rendered;
    assert.match(delivery,/Итого без доставки/);
    assert.match(delivery,/Уточнит менеджер/);
    assert.ok(!delivery.includes(link));
    assert.ok(!(await load(owner,delegated)).rendered.includes(link));
    assert.deepEqual(calls,[]);
    for(const invalid of [link+'?extra=1',link.replace('.app/','.app.invalid/'),'javascript:alert(1)',null])
      assert.ok(!(await load(buyer,key,{offer:async()=>({...offer,url:invalid})})).rendered.includes('Перейти к оплате'));
    for(const invalid of [{paid:0},{expiresAt:Date.now()-1},{total:4008501},{amount:-1}]){
      const card=await load(manager,key,{offer:async()=>({...offer,...invalid})});
      assert.ok(!card.rendered.includes(link));
    }
  });

  await t.test('Блокировку сверки видит только администратор, продажа учитывается один раз',async()=>{
    await db.query("UPDATE v2.queue SET state='done',reason='ONEC_MOVEMENTS' WHERE order_id=101 AND target='onec'");
    const explanation=/Движения склада не подтверждают полное обеспечение/;
    assert.match((await load({identity:admin,role:'admin'},key,null)).rendered,explanation);
    for(const role of [manager,author,buyer])assert.doesNotMatch((await load(role,key,null)).rendered,explanation);
    for(const status of ['confirmed','warehouse','to_ship','prepared','shipped']){
      await db.query('UPDATE v2.orders SET status=$1 WHERE id=101',[status]);
      const team=await staffHistory(db,manager,index,env);
      const sales=team.visible.filter(e=>e.ref==='v101'&&e.sale);
      assert.equal(sales.length,1);
      const {order}=await load(buyer,key,null);
      assert.equal(order.status,status);
      assert.equal(sales[0].statusLabel,order.label);
      assert.equal(sales[0].total,4008500);
    }
    await db.query("UPDATE v2.orders SET status='new' WHERE id=101");
    await db.query("UPDATE v2.queue SET reason=NULL WHERE order_id=101 AND target='onec'");
  });
  await t.test('Оплата по ссылке берётся из банковского снимка. Бухгалтерские данные видит только администратор',async()=>{
    await db.query("UPDATE v2.queue SET state='done' WHERE order_id=101 AND target='onec'");
    await update('bank_paid',4008500);
    await db.query("UPDATE v2.queue SET onec_snapshot=$1 WHERE order_id=101 AND target='bank'",
      [{total:4008500,paid:100,due:4008400,checkedAt:new Date()}]);
    const card=await load(buyer,key,null);
    assert.match(card.rendered,/В обработке/);
    assert.doesNotMatch(card.rendered,/Передан в 1С|Обмен с 1С|сверк/);
    assert.match(card.rendered,/Оплачено/);
    assert.doesNotMatch(card.rendered,/ждём отражения|Проверить оплату/);
    const staffBank={offer:async()=>null,staffState:async()=>({state:'paid'})};
    const shown=await load(manager,key,staffBank);
    assert.match(shown.rendered,/Оплачено/);
    for(const r of [shown,card])assert.doesNotMatch(r.rendered,/ждём отражения|Проверить оплату|Зачтено в 1С|Остаток в 1С/);
    const accounting=await load({identity:admin,role:'admin'},key,staffBank);
    assert.match(accounting.rendered,/Оплачено/);
    assert.match(accounting.rendered,/Зачтено в 1С[\s\S]*1 ₽[\s\S]*Остаток в 1С[\s\S]*40\s084 ₽/);
    assert.doesNotMatch(shown.rendered,/Отправить СМС|Открыть оплату/);
    staffBank.staffState=async()=>({state:'paid',reflected:new Date()});
    assert.doesNotMatch((await load(manager,key,staffBank)).rendered,/ждём отражения|Проверить оплату/);
    assert.doesNotMatch(card.rendered,/Перейти к оплате/);
  });

  await t.test('Расчёт виден без ссылки. После изменения суммы нельзя выдать старую ссылку даже при гонке',async()=>{
    for(const reason of ['bank_paid','bank_pending','settled_in_onec','overpaid_in_onec']){
      await update(reason,reason==='bank_pending'?1500:4008500,'onec');
      for(const who of [buyer,manager]){
        const {rendered}=await load(who);
        assert.doesNotMatch(rendered,/Оплачено|Уже оплачено|Открыть оплату|Перейти к оплате|Переплата|Зачтено в 1С/);
      }
    }
    await update('bank_pending',1500);
    const active=await load(buyer);
    assert.equal(active.rendered.match(/Уже оплачено/g)?.length,1);
    assert.match(active.rendered,/Перейти к оплате/);
    await update('bank_pending',1501);
    assert.ok(!(await load(buyer)).rendered.includes(link));
    await update('bank_repricing',4008499);
    for(const who of [buyer,manager]){
      const {rendered}=await load(who);
      assert.match(rendered,/Частично оплачен[\s\S]*Уже оплачено[\s\S]*40\s084,99 ₽[\s\S]*Остаток[\s\S]*0,01 ₽/);
      assert.ok(!rendered.includes(link));
    }
    await update('bank_paid',4008501);
    const team=await staffHistory(db,manager,index,env);
    const shown=require('../staffOrder.mts').project(team.visible.find(e=>e.ref==='v101'),team);
    assert.equal(shown.pay,'Переплата');
    assert.equal(shown.paymentSummary.due,-1);
    for(const who of [buyer,manager]){
      const {rendered}=await load(who);
      assert.match(rendered,/Уже оплачено[\s\S]*40\s085,01 ₽[\s\S]*Переплата[\s\S]*0,01 ₽/);
      assert.doesNotMatch(rendered,/К оплате|Перейти к оплате|Отправить СМС|Открыть оплату/);
      assert.ok(!rendered.includes(link));
    }
    await update('bank_paid',1500);
    const {rendered}=await load(buyer);
    assert.match(rendered,/Банк не подтвердил оплату/);
    assert.doesNotMatch(rendered,/На проверке/);
    assert.doesNotMatch(rendered,/К оплате|Уже оплачено/);
    assert.ok(!rendered.includes(link));
    await update('bank_paid',null);
  });

  await t.test('Отдел находит оба канала, «Мои» учитывает ответственного, клиент видит только своё',async()=>{
    const keyShop=randomUUID();
    await insert(108,keyShop,4,4,{...details,onec_manager_id:null,managerRef:null,managerName:null});
    await db.query("UPDATE v2.orders SET channel='shop',actor_role='breeder' WHERE id=108");
    const directory={...index,owners:new Map([['u4',{id:3}]]),
      managers:new Map([2,3,6].map(id=>[id,{id,name:'Имя '+id}]))};
    const {select,read}=require('../staffList.cts');
    for(const session of [manager,stranger,author,{identity:admin,role:'admin'}]){
      const team=await staffHistory(db,session,directory,env);
      assert.equal(team.visible.length,4);
      assert.equal(team.visible.reduce((a,r)=>a+r.total,0),4*4008500);
      const find=(q,scope='all')=>select({kind:'orders',index:team,session,state:read({q,scope},'orders')}).rows;
      for(const id of [101,102,103,108])assert.equal(find('KM-000'+id).length,1);
      assert.equal(find('KM-000108','mine').length,session===manager?1:0);
      assert.equal(find('KM-000108')[0].ownerOnly,true);
    }
    assert.deepEqual((await buyerHistory(db,buyer,index,env)).visible.map(x=>x.ref).sort(),['v101','v108']);
    assert.equal(await load(owner,keyShop),null);
    await db.query('DELETE FROM v2.queue WHERE order_id=108');
    await db.query('DELETE FROM v2.orders WHERE id=108');
  });

  await t.test('Единый список в обратном порядке, без чужих заказов и внутренних комментариев',async()=>{
    const list=await buyerHistory(db,owner,index,env);
    const rows=require('../history.cts').purchases(list,5,null);
    assert.deepEqual(rows.map(x=>x.ref),['v103','v102']);
    assert.equal(rows[1].provisional,true);
    assert.match(rows[0].address,/Пункт выдачи 5/);
    assert.doesNotMatch(JSON.stringify(rows),/Тестовая|Покупатель|только для отдела|7900000/);
    const block=require('../customerHistory.cts').view({role:'owner',purchases:rows},'owner').content;
    assert.ok(block.includes('/v2/orders/'+other));
    assert.ok(!block.includes('/v2/orders/'+key));
    assert.match(block,/Без доставки/);
    assert.deepEqual((await staffHistory(db,manager,index,env)).visible.map(x=>x.ref).sort(),['v101','v102','v103']);
    assert.deepEqual((await buyerHistory(db,buyer,index,env)).visible.map(x=>x.ref),['v101']);
    await db.query('UPDATE users SET staff_epoch=staff_epoch+1 WHERE id=3');
    assert.equal(await staffHistory(db,manager,index,env),index);
    assert.equal(await load(manager),null);
  });

  await t.test('Сверка только у администратора. Сотрудник видит маршрут, покупатель — дату',async()=>{
    const administrator=access.orderScope({identity:admin,role:'admin'});
    const route='Западный <рейс>',warehouseRef=randomUUID();
    const delivery={...details,method:'delivery',route,warehouseRef,date:'2031-11-23',requestedDate:true};
    const pending=async(id,d,fee,reason='delivery_review')=>{
      const locator=randomUUID();
      await insert(id,locator,2,4,{...d,onec_manager_id:1},fee);
      await db.query("UPDATE v2.queue SET state=$2,reason=$3 WHERE order_id=$1 AND target='onec'",
        [id,reason==='delivery_review'?'held':'review',reason]);
      return locator;
    };
    const paid=await pending(104,delivery,32000);
    const staff=(await load(author,paid,null)).rendered;
    assert.match(staff,/Маршрут<\/dt><dd>Западный &lt;рейс&gt;/);
    assert.doesNotMatch(staff,/Причина проверки|сверк|Обмен с 1С/);
    assert.match((await load(administrator,paid,null)).rendered,/Причина проверки[\s\S]*Желаемая дата доставки не подтверждена\. Оплата доставки требует сверки\./);
    assert.doesNotMatch(staff,/Тариф доставки не подтверждён|Склад заказа не указан|delivery_review/);
    for(const who of [buyer,act('breeder',4)]){
      const {rendered,order}=await load(who,paid,null);
      for(const body of [staff,rendered])assert.match(body,/Желаемая дата · на согласовании<\/dt><dd>23\.11\.2031/);
      assert.doesNotMatch(rendered+JSON.stringify(order),/Причина проверки|Западный|Маршрут|требует сверки|delivery_review|warehouseRef/);
      assert.ok(!rendered.includes(warehouseRef));
    }
    const missing=await pending(105,{...delivery,requestedDate:false,date:'',warehouseRef:null,orderWarehouse:''},null);
    const check=(await load(administrator,missing,null)).rendered;
    assert.doesNotMatch((await load(author,missing,null)).rendered,/Причина проверки|Обмен с 1С/);
    assert.match(check,/Склад заказа не указан\. Дата доставки не согласована\. Тариф доставки не подтверждён\./);
    assert.doesNotMatch(check,/Оплата доставки требует сверки/);
    const unrelated=await pending(106,delivery,0,'ONEC_INTERRUPTED');
    assert.doesNotMatch((await load(administrator,unrelated,null)).rendered,/Причина проверки|ONEC_INTERRUPTED/);
    const pickup=await pending(107,details,0,'ONEC_WAREHOUSE');
    const warehouse=(await load(administrator,pickup,null)).rendered;
    assert.doesNotMatch((await load(author,pickup,null)).rendered,/Проверьте привязку|Обмен с 1С/);
    assert.match(warehouse,/Проверьте привязку склада заказа/);
    assert.doesNotMatch(warehouse,/Дата доставки не согласована|ONEC_WAREHOUSE/);
  });

  await t.test('Заказ клиента до подтверждения виден в обеих лентах и в карточке без запроса оплаты',async()=>{
    const locator=randomUUID(),api=require('../v2Receipts.cts'),manager=await scope(3);
    const administrator=access.orderScope({identity:admin,role:'admin'});
    await insert(109,locator,4,4,{...details,warehouseRef:randomUUID()});
    await db.exec(`UPDATE v2.orders SET channel='shop',actor_role='breeder' WHERE id=109;
      UPDATE v2.queue SET state='held',reason='manager_confirmation' WHERE order_id=109;
      INSERT INTO v2.queue(order_id,target,state,job_key,reason,payment_snapshot)
      VALUES(109,'bank','held','bank/109','bank_pending','{"source":"bank","paid":1500,"due":4007000,"total":4008500}')`);
    const blocked=async()=>assert.fail('Оплата до подтверждения');
    const service={offer:blocked,staffState:blocked,resumePage:blocked};
    const page=(who,ctx={})=>receipt(db,who,locator,env,'csrf_token',service,'nonce',false,{index,...ctx});
    for(const who of [buyer,act('breeder',4),manager,stranger,lead,administrator,act('lead'),act('manager')]){
      const shopper=who.role==='breeder';
      const {rendered,order}=await page(who);
      assert.equal(order.label,'Ожидает подтверждения');
      assert.match(rendered,/Ожидает подтверждения/);
      assert.match(rendered,/Ссылка после подтверждения/);
      assert.doesNotMatch(rendered,/Проверить оплату|Отправить СМС|data-tbank-|data-buyer-payment|paymentClient.js|Уже оплачено|Оплачено/);
      const list=await (shopper?buyerHistory:staffHistory)(db,who,index,env);
      if(shopper){
        const entry=require('../history.cts').purchases(list,4,null).find(e=>e.ref==='v109');
        assert.equal(entry.statusLabel,order.label);
        assert.equal(entry.paymentSummary,undefined);
        assert.doesNotMatch(rendered,/Подтвердить заказ|\/confirm|name="version"/);
        assert.equal(await page(who,{paymentOnly:true}),null);
      }else{
        const {select,read}=require('../staffList.cts');
        const state=read({tab:'alert',filters:JSON.stringify({status:[order.label]})},'orders');
        const found=select({kind:'orders',index:list,session:who,state}).rows;
        assert.deepEqual(found.map(r=>r.path),[order.path]);
        assert.equal(found[0].pay,'Ссылка после подтверждения');
        assert.match(rendered,/Подтвердить заказ/);
        assert.ok(rendered.includes('action="'+order.path+'/confirm"'));
        assert.ok(rendered.includes('name="version" value="'+'a'.repeat(64)+'"'));
        assert.equal(await api.paymentOrder(db,who,locator,index,env),undefined);
      }
    }
    assert.equal(await page(owner),null);
    await db.query(`UPDATE v2.orders SET details=details||'{"method":"delivery","requestedDate":true,"date":"2031-11-23"}'
      WHERE id=109`);
    const issue=(await page(manager)).rendered;
    assert.match(issue,/Желаемая дата доставки не подтверждена/);
    assert.doesNotMatch(issue,/Подтвердить заказ/);
    assert.doesNotMatch((await page(buyer)).rendered,/Желаемая дата доставки не подтверждена/);
    await db.exec(`UPDATE v2.orders SET details=details-'requestedDate' WHERE id=109;
      UPDATE v2.queue SET state='queued',reason=NULL WHERE order_id=109 AND target='onec'`);
    const result=await receipt(db,manager,locator,env,'csrf_token',bank,'nonce',false,
      {index,confirmationMessage:'Заказ подтверждён.'});
    assert.equal(result.order.label,'В обработке');
    assert.match(result.rendered,/Заказ подтверждён\./);
    assert.doesNotMatch(result.rendered,/Подтвердить заказ|Ожидает подтверждения/);
    assert.equal((await api.paymentOrder(db,manager,locator,index,env)).order.id,109);
  });
});
