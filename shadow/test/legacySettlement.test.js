'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHmac,randomBytes,randomUUID}=require('node:crypto');
const {existsSync,readFileSync}=require('node:fs');
const {chromium}=require('playwright');
const {productionHost,railwayHost,releaseBranch}=require('../publicHost.mts');
const legacy=require('../legacySettlement.cts');
const staff=require('../staffPayments.cts');
const {project}=require('../staffOrder.mts');
const card=require('../orderCard.cts');

const phone=id=>'+7900000'+String(id).padStart(4,'0');
const dbUrl='postgresql://test:dummy@postgres-gegq.railway.internal:5432/ligalap_v2';
const env={
  V2_PUBLIC_HOST:productionHost,RAILWAY_PUBLIC_DOMAIN:railwayHost,SHADOW_PUBLIC_HOST:railwayHost,
  RAILWAY_SERVICE_NAME:'ll-shadow',RAILWAY_PROJECT_NAME:'breeders-platform',RAILWAY_ENVIRONMENT_NAME:'production',
  RAILWAY_GIT_BRANCH:releaseBranch,SHADOW_MODE:'mirror',V2_SETTINGS:'local',SHADOW_IMPORT:'off',
  SHADOW_SOURCE_URL:dbUrl,SHADOW_LIVE_URL:dbUrl,SHADOW_PHONE:phone(1),
  LL_PAYMENT_BRIDGE:randomBytes(32).toString('hex'),SHADOW_KEY:randomBytes(32).toString('base64url'),
  V2_SMSC_LOGIN:'fixture',V2_SMSC_PASSWORD:'fixture'
};

// Local fixtures reproduce a failed historic exchange, an open bank attempt,
// and either a closed order or an active link. Neither has a bank capture.
function sample(id=112){
  const total=id===112?628320:624750,paid=0,closed=id===70;
  const ref=randomUUID(),expires=Date.now()+3600000;
  const attempt={edit_revision:2,bank_id:randomUUID(),bank_number:'KM-'+id,amount_kopecks:total};
  const link={...attempt,order_id:id,bank_state:'pending',ut_ref:ref,total_kopecks:total,credit_kopecks:0,
    refunded_kopecks:0,managed:true,refused:false,method_changed:false,expires_at:new Date(expires).toISOString()};
  const order={id,user_id:4,created_by:2,total:total/100,items:[],status:'confirmed',edit_revision:2,
    details:{payment:'online',method:'courier',delivery_price:0,kind:'breeder',for_other:true,
      buyer:{phone:phone(4)},phone:phone(9)}};
  const row={id:String(id),order,failed:true,related:{buyer:{id:4,phone:phone(4)},ut:{ref},
    payment:{...attempt,state:'pending'},payments:[link],page:{ut_ref:ref,ut_ambiguous:false}}};
  if(closed)row.related.ut_payment={ref,paid:total,total,due:0,state:'paid',stale:false};
  const entry={origin:'site',ref:row.id,row,total};
  const data={id,total,paid,due:total-paid,bank:'pending',revision:2,timestamp:Date.now(),closed,expires,
    digest:legacy.digest(row),state:'unpaid',...(!closed&&{url:'https://'+productionHost+'/p/'+id})};
  return {row,total,entry,data,details:legacy.buyer(row),canSend:!closed};
}

const sign=value=>createHmac('sha256',env.LL_PAYMENT_BRIDGE).update(value).digest('hex');
function bridge(data,valid=true){
  return async(url,options)=>{
    const path=new URL(url).pathname;
    assert.equal(new URL(url).origin,'http://web.railway.internal:8080');
    assert.match(path,new RegExp('^/internal/settlement/'+data.id+'/(read|check)/[0-9]{13}$'));
    assert.equal(options.method,'GET');
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.Authorization,'Bearer '+sign(path));
    const body=JSON.stringify(data);
    return new Response(body,{headers:{'x-ll-proof':sign(path+'\n'+body+(valid?'':' '))}});
  };
}

const panel=x=>staff.imported(x.row,x.total,'csrf',true,undefined,x,'nonce',env);
test('Действия в карточке № 112 видны только после серверной проверки доступа',t=>{
  const x=sample(),row=legacy.project(x.row,x.data);
  const previous=process.env.SHADOW_KEY;
  process.env.SHADOW_KEY=env.SHADOW_KEY;
  t.after(()=>{if(previous==null)delete process.env.SHADOW_KEY;else process.env.SHADOW_KEY=previous});
  const card=canCheckPayment=>require('../view.cts').detail({
    row,original:x.row,staffEntry:project({...x.entry,row}),token:'csrf',role:'manager',
    canCheckPayment,bankEnabled:true,paymentNonce:'nonce',
    paymentContext:canCheckPayment?x:undefined
  });
  const body=card(true);
  assert.match(body,/Ссылка для покупателя[\s\S]*Копировать[\s\S]*Отправить СМС/);
  assert.ok(body.includes(x.data.url));
  const denied=card(false);
  assert.ok(!denied.includes(x.data.url));
  assert.doesNotMatch(denied,/data-tbank-|Проверить оплату|Отправить СМС/);
});
test('История использует проверенную сумму только для той же привязки без ссылки и телефона',async()=>{
  const {recent}=require('../legacyBank.mts');
  for(const id of [70,112]){
    const {row,entry,total,data}=sample(id);
    await legacy.read(row,total,env,false,bridge(data));
    const summary=project(entry);
    if(data.closed){
      assert.match(summary.pay,/Банк не подтвердил/);
      assert.equal(summary.paymentSummary,undefined);
    }else{
      assert.equal(summary.paymentSummary.paid,data.paid);
      assert.equal(summary.paymentSummary.due,data.due);
    }
    const shared=recent(row,total);
    assert.equal('url' in shared,false);
    assert.equal('phone' in shared,false);
    assert.equal(recent(row,total+1),undefined);
    assert.equal(recent({...row,order:{...row.order,user_id:5}},total),undefined);
    row.related.payments[0].method_changed=true;
    assert.equal(recent(row,total),undefined);
  }
});
test('Сводка считает неоднозначные операции без ссылок и номеров клиентов',async t=>{
  const {entry,row}=sample();
  row.related.payments.push({...row.related.payments[0]});
  const logs=[];
  t.mock.method(console,'log',text=>logs.push(text));
  const stop=legacy.watch({current:()=>({visible:[entry]})},{LL_VERIFY_UNTIL:Date.now()+5000},
    fn=>fn({query:async()=>({rows:[{id:100,status:'confirmed',total_cents:52500,fee_cents:0,reason:'bank_review'}]})}));
  await stop();
  assert.deepEqual(logs,['Payment status totals '+JSON.stringify({
    'site/На проверке/multiple':1,'v2/На проверке/no_bank_snapshot':1
  })]);
});
test('Закрытый заказ без актуальной сверки не предлагает оплатить ещё раз',()=>{
  const {entry,row}=sample(70);
  row.related.ut.closed=true;
  assert.match(project(entry).pay,/Банк не подтвердил/);
  assert.equal(project(entry).paymentSummary,undefined);
});
test('Сверка № 112 принимает только подписанный актуальный ответ для той же попытки',async()=>{
  const {row,total,data}=sample();
  const get=(changes,valid=true,force=false)=>legacy.read(row,total,env,force,bridge({...data,...changes},valid));
  assert.deepEqual(await get({}),data);
  assert.deepEqual(await get({},true,true),data);
  assert.equal(await get({},false),undefined);
  for(const change of [{revision:3},{digest:'changed'},{timestamp:Date.now()-336000},{timestamp:Date.now()+60000},
    {total:total-1,due:total-1},{due:1},{state:'paid'},{bank:'unknown'}])assert.equal(await get(change),undefined);
  assert.equal(await get({timestamp:Date.now()-61000},true,true),undefined);
  assert.equal(legacy.verify(row,total,{...data,id:70}),undefined);
  const copy=structuredClone(row);
  const projected=legacy.project(row,data);
  assert.equal(projected.related.ut_payment.verified,true);
  assert.deepEqual(row,copy);
  row.related.payments.push({...row.related.payments[0]});
  assert.equal(legacy.verify(row,total,data),undefined);
});

test('Нет действий с оплатой при конфликте, возврате, переплате или подмене ссылки',()=>{
  const x=sample(),{data,total}=x;
  for(const change of [{url:data.url+'?x'},{url:'https://example.test/p/112'},{url:data.url.replace('/112','/70')},
    {expires:Date.now()+50000},{expires:data.expires-1},{closed:true},{state:'paid',paid:total,due:0},
    {state:'partial',paid:1,due:total-1},{state:'extra',paid:total+1,due:-1},{revision:1},
    ...['paid','partial','refunded','review','reversed','expired'].map(bank=>({bank}))]){
    const next={...x,data:{...data,...change}};
    assert.doesNotMatch(panel(next).content,/data-tbank|Отправить СМС|name="proof"/);
  }
  const paid=sample(70);
  assert.doesNotMatch(panel({...paid,canSend:true,data:{...paid.data,url:'https://'+productionHost+'/p/70'}}).content,
    /Открыть оплату|Копировать|Отправить СМС/);
  assert.doesNotMatch(panel({...x,canSend:false}).content,/Отправить СМС/);
  assert.match(panel({...x,canSend:false,smsStatus:'unverified'}).content,/подтвердить основной номер покупателя/);
  assert.equal(legacy.buyer({...x.row,related:{buyer:{phone:phone(9)}}}).buyer_phone,null);
});

async function fixture(t,guest=false){
  const db=await require('../v2Memory.cts').openMemory();
  t.after(()=>db.close());
  await db.exec('CREATE SCHEMA v2');
  for(const name of ['v2Ledger','clientIntake','smsAccess','staffPaymentSms'])await require('../'+name+'.cts').install(db);
  const api=require('../liveAccess.cts'),login=api.create(env,{read:fn=>fn(db)});
  const password=randomUUID(),hash=require('bcryptjs').hashSync(password,4),scopes={};
  for(const [id,role] of [[1,'breeder'],[2,'manager'],[3,'manager'],[4,'breeder'],[6,'lead_manager']]){
    await db.query(`INSERT INTO users(id,name,password_hash,phone,referral_code,is_admin,role)
      VALUES($1,'Тест',$2,$3,$4,$5,$6)`,[id,hash,phone(id),'test'+id,id===1,role]);
    if(id===4)continue;
    const identity=id===1?{role:'admin',epoch:'0',id:'1'}:await login.login(phone(id),password);
    scopes[id]=api.orderScope({identity,role:identity.role});
  }
  const admin=scopes[1].identity;
  for(const role of ['manager','lead']){
    const identity={role,id:'shadow.'+role,owner:{id:admin.id,epoch:admin.epoch}};
    scopes[role]=api.orderScope({identity,admin,role});
  }
  const x=sample(),{row,entry,data}=x;
  if(guest){
    delete row.order.details.kind;
    Object.assign(row.related.buyer,{phone:phone(4).slice(1),desk_guest:true});
    await db.query("UPDATE users SET phone=$1,desk_guest=true,source='manager',password_hash='!' WHERE id=4",
      [row.related.buyer.phone]);
  }else await db.query("INSERT INTO verified_phones(phone,uid,main) VALUES($1,4,true)",[phone(4)]);
  await db.query(`INSERT INTO orders(id,user_id,items,address,total,status,created_by,edit_revision,details)
    VALUES(112,4,'[]','',$1,'confirmed',2,2,$2)`,[row.order.total,JSON.stringify(row.order.details)]);
  // No real services. Only the test bridge can answer a read, and the SMS
  // transport is a local function which records the request without sending.
  let revoke=false,reads=0;
  t.mock.method(globalThis,'fetch',async(...args)=>{
    reads++;
    if(revoke)await db.query("UPDATE orders SET status='cancelled' WHERE id=112");
    return bridge(data)(...args);
  });
  const get=scope=>legacy.context(db,env,scope,row,entry);
  const requests=[];
  const send=async(url,options)=>{requests.push(options);return {ok:true,json:async()=>({cnt:1,id:42})}};
  const act=(scope,body)=>staff.act(db,env,{ready:true},{scope,key:row.id,legacy:x,valid:()=>true,body},send);
  return {db,x,scopes,get,act,requests,reads:()=>reads,revoke:()=>{revoke=true}};
}

test('Платёж по импортированному заказу проверяется до и после запроса, по умолчанию СМС покупателю',async t=>{
  const {db,x,scopes,get,act,requests,reads,revoke}=await fixture(t);
  const {row,data}=x;
  for(const s of [{...scopes[2],admin:{}},{...scopes[2],customer:{}},{role:'owner'}])
    assert.equal(await get(s),undefined);
  assert.equal(reads(),0);
  const context=await get(scopes[2]);
  assert.equal(context.actor,2);
  assert.equal(context.canSend,true);
  assert.equal(context.smsStatus,'ok');
  delete row.order.details.kind;
  assert.equal((await get(scopes[2])).canSend,true);
  row.order.details.kind='owner';
  assert.equal((await get(scopes[2])).smsStatus,'account');
  row.order.details.kind='breeder';
  await db.query('DELETE FROM public.verified_phones WHERE uid=4');
  assert.equal((await get(scopes[2])).smsStatus,'unverified');
  await db.query("INSERT INTO verified_phones(phone,uid,main) VALUES($1,4,true)",[phone(4)]);
  assert.equal((await get(scopes[1])).actor,1);
  const proof=/name="proof" value="([a-f0-9]{64})"/.exec(panel({...x,...context}).content)[1];
  const sms={action:'sms',recipient:'buyer',proof};
  assert.equal(await act({...scopes[3],admin:scopes[1].identity},sms),undefined);
  assert.equal(await act(scopes[2],{...sms,recipient:'other'}),undefined);
  assert.match(await act(scopes[2],{...sms,proof:'0'.repeat(64)}),/изменились/);
  assert.equal(requests.length,0);
  assert.match(await act(scopes[2],sms),/СМСЦ принял/);
  assert.equal(requests.length,1);
  assert.equal(requests[0].body.get('phones'),phone(4).slice(1));
  assert.equal(requests[0].body.get('mes'),'№112 '+data.url);
  revoke();
  assert.equal(await get(scopes[2]),undefined);
  assert.equal(requests.length,1);
});

test('Чужой заказ доступен менеджерам и администратору через «Войти как» с записью реального отправителя',async t=>{
  const {db,x,scopes,get,act,requests,reads}=await fixture(t);
  for(const [scope,actor] of [[scopes[3],3],[scopes[6],6],[scopes.manager,1],[scopes.lead,1]]){
    const ctx=await get(scope);
    assert.equal(ctx.actor,actor);
    assert.equal(ctx.data.url,x.data.url);
    const html=panel({...x,...ctx}).content;
    assert.match(html,/Копировать[\s\S]*Отправить СМС/);
    assert.match(await act(scope,{action:'sync'}),/Ссылка доступна/);
  }
  const scope=scopes.manager;
  const html=panel({...x,...await get(scope)}).content;
  const proof=/name="proof" value="([a-f0-9]{64})"/.exec(html)[1];
  const sms={action:'sms',recipient:'buyer',proof};
  const blocked=async candidate=>{
    const before=reads();
    assert.equal(await get(candidate),undefined);
    assert.equal(await act(candidate,sms),undefined);
    assert.equal(reads(),before);
    assert.equal(requests.length,0);
  };
  for(const fake of [{...scope,admin:null},{...scope,admin:scopes[2].identity},
      {...scope,identity:{...scope.identity,owner:{id:'8',epoch:'0'}}},{...scope,customer:{}},
      {...scope,identity:{...scope.identity,role:'lead'}},{...scope,role:'breeder'}])await blocked(fake);
  await db.exec('UPDATE orders SET created_by=3 WHERE id=112');
  await blocked(scope);
  await db.exec("UPDATE orders SET created_by=2 WHERE id=112; UPDATE users SET staff_epoch=staff_epoch+1 WHERE id=3");
  await blocked(scopes[3]);
  assert.match(await act(scope,sms),/СМСЦ принял/);
  assert.equal(requests.length,1);
  assert.deepEqual((await db.query('SELECT actor,recipient FROM v2.staff_payment_sms')).rows,
    [{actor:1,recipient:'buyer'}]);
  await db.exec('UPDATE users SET access_epoch=access_epoch+1 WHERE id=1');
  assert.equal(await get(scope),undefined);
  assert.equal(await act(scope,sms),undefined);
  assert.equal(requests.length,1);
});

test('СМС получателю доставки доступна только с актуальным номером из заказа',async t=>{
  const {db,x,scopes,get,act,requests}=await fixture(t);
  const actor=scopes[3],opened=await get(actor);
  assert.equal(opened.canSendRecipient,true);
  const html=panel({...x,...opened}).content;
  assert.match(html,/Получатель · …0009/);
  const proof=/name="proof" value="([a-f0-9]{64})"/.exec(html)[1];
  const body={action:'sms',recipient:'recipient',proof};
  const change=n=>db.query("UPDATE orders SET details=jsonb_set(details,'{phone}',to_jsonb($1::text)) WHERE id=112",[phone(n)]);
  await change(8);
  assert.equal((await get(actor)).canSendRecipient,false);
  assert.match(await act(actor,body),/изменились/);
  assert.equal(requests.length,0);
  await change(9);
  assert.match(await act(actor,body),/СМСЦ принял/);
  assert.equal(requests.length,1);
  assert.equal(requests[0].body.get('phones'),phone(9).slice(1));
});

test('Гость № 112. Проверка единственной карточки клиента перед отправкой',async t=>{
  const {db,x,scopes,get,act,requests}=await fixture(t,true);
  const manager=scopes[3];
  const opened=await get(manager);
  assert.equal(opened.canSend,true,opened.smsStatus);
  const html=panel({...x,...opened}).content;
  assert.match(html,/Отправить СМС/);
  assert.match(html,/Покупатель · …0004/);
  assert.match(html,/Получатель · …0009/);
  assert.doesNotMatch(html,/79000000009/);
  const proof=/name="proof" value="([a-f0-9]{64})"/.exec(html)[1];
  const sms={action:'sms',recipient:'buyer',proof};
  assert.match(await act(scopes[6],{action:'sync'}),/Ссылка доступна/);
  for(const patch of [{recipient:'other'},{phone:phone(9)},{recipient:phone(9)},{proof:'0'.repeat(64)}])
    assert.doesNotMatch(String(await act(manager,{...sms,...patch})),/СМСЦ принял/);
  // Keep the original order, proof and open form. The current database
  // must take precedence over the buyer snapshot on every submit.
  const blocked=async()=>{
    assert.ok(!(await get(manager))?.canSend);
    assert.doesNotMatch(String(await act(manager,sms)),/СМСЦ принял/);
    assert.doesNotMatch(String(await act(manager,{...sms,recipient:'recipient'})),/СМСЦ принял/);
    assert.equal(requests.length,0);
  };
  await db.query("UPDATE users SET phone=$1 WHERE id=4",[phone(8).slice(1)]);
  await blocked();
  await db.query("UPDATE users SET phone=$1 WHERE id=4",[phone(4).slice(1)]);
  await db.query(`INSERT INTO users(id,name,password_hash,phone,referral_code,role)
    VALUES(5,'Другой профиль','!',$1,'test5','breeder')`,[phone(4)]);
  await blocked();
  await db.query('DELETE FROM users WHERE id=5');
  await db.query("INSERT INTO analytics_actions(subject,result,note) VALUES ('u4','stop','test')");
  await blocked();
  await db.query("DELETE FROM analytics_actions WHERE subject='u4'");
  assert.equal((await get(manager)).canSend,true);
  assert.match(await act(manager,sms),/СМСЦ принял/);
  assert.equal(requests.length,1);
  assert.equal(requests[0].body.get('phones'),phone(4).slice(1));
  assert.equal(requests[0].body.get('mes'),'№112 '+x.data.url);
  assert.equal((await db.query('SELECT 1 FROM verified_phones WHERE uid=4')).rows.length,0);
});

test('Сотрудник. SSR карточек № 112 и № 70 на телефоне и ПК без перехода к провайдеру',async t=>{
  const css=['style','theme','shell'].map(k=>readFileSync(require.resolve('../'+k+'.css'),'utf8')).join('\n');
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||
    (existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined)});
  t.after(()=>browser.close());
  for(const width of [390,1440])await t.test(width+' px',async t=>{
    const mobile=width===390;
    const page=await browser.newPage({viewport:{width,height:844},isMobile:mobile,hasTouch:mobile});
    t.after(()=>page.close());
    const posts=[];
    await page.route('**/*',route=>{
      if(route.request().method()!=='GET')posts.push(route.request().method());
      return route.abort();
    });
    for(const id of [112,70]){
      const x=sample(id);
      const p=project({...x.entry,row:legacy.project(x.row,x.data)});
      const body=card.render(p,{staff:true,payment:panel(x),goods:x.total,fee:0});
      await page.setContent('<!doctype html><html lang="ru"><meta charset="utf-8">'+
        '<meta name="viewport" content="width=device-width"><style>'+css+'</style>'+
        '<body class="ll-page"><main class="wrap">'+body.content+'</main></body></html>');
      const closed=id===70;
      const status=await page.locator('.oc-pay-state').innerText();
      assert.equal(status,closed?'Ссылка закрыта':'Ожидает оплаты');
      assert.equal(await page.locator('details.oc-pay-history').count(),1);
      // Bank status is read-only and must remain checkable after delivery.
      assert.equal(await page.getByRole('button',{name:'Проверить оплату'}).isVisible(),true);
      assert.equal(await page.locator('[data-tbank-open]').count(),closed?0:1);
      assert.equal(await page.locator('button[value="sms"]').count(),closed?0:1);
      if(closed){
        assert.doesNotMatch(await page.innerText('body'),/Уже оплачено|Остаток|К оплате|Зачтено в 1С/);
      }else{
        assert.doesNotMatch(await page.innerText('body'),/Уже оплачено|Зачтено в 1С/);
        assert.match(await page.locator('.oc-total').innerText(),/6\s283,2 ₽/);
        assert.equal(await page.locator('[data-tbank-open]').getAttribute('href'),x.data.url);
        const toggle=page.getByText('Отправить СМС',{exact:true});
        if(mobile)await toggle.tap();else await toggle.click();
        assert.ok(await page.getByText('Покупатель · …0004').isVisible());
        assert.ok(await page.getByRole('button',{name:'Подтвердить отправку'}).isVisible());
      }
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    assert.deepEqual(posts,[]);
  });
});

test('№ 112 · действующая ссылка доступна только владельцу в самой карточке, даже при изменении доступа во время проверки',async t=>{
  const localFetch=globalThis.fetch;
  const {db,x,scopes,requests,reads,revoke}=await fixture(t);
  const {data,row,total}=x;
  const l=row.related.payments[0];
  await db.query(`INSERT INTO order_payment_links(code,order_id,bank_id,bank_number,edit_revision,amount_kopecks,
    total_kopecks,ut_ref,expires_at,managed,bank_state) VALUES('fixture',112,$1,$2,2,$3,$3,$4,$5,true,'pending')`,
    [l.bank_id,l.bank_number,total,l.ut_ref,l.expires_at]);
  await db.query("INSERT INTO order_payment_pages(order_id,code,ut_ref) VALUES(112,'fixture',$1)",[l.ut_ref]);
  await db.query(`INSERT INTO order_payment_checks(order_id,bank_id,bank_number,edit_revision,amount_kopecks,state)
    VALUES(112,$1,$2,2,$3,'pending')`,[l.bank_id,l.bank_number,total]);
  const access=require('../liveAccess.cts'),identity=(await access.lookup(db,{id:4})).identity;
  const buyer={id:4,role:'breeder',name:'Тест',phone:phone(4),verified:[],epoch:0};
  const scope=access.orderScope({identity,role:'breeder'},buyer);
  const get=(s,e)=>legacy.customer(fn=>fn(db),env,s,e);
  const entry={...x.entry,uid:4};
  const admin=scopes[1].identity,role=buyer.role,owner={id:admin.id,epoch:admin.epoch};
  const selected=access.orderScope({admin,role,identity:{role,id:'shadow.'+role,owner},
    customer:{subject:'u4',phone:buyer.phone,role,stamp:require('../history.cts').stamp(buyer)}},buyer);
  for(const s of [scopes[1],scopes[2],{...scope,admin:scopes[1].identity},{...scope,customer:{}},
    {...selected,customer:undefined},{...selected,customer:{...selected.customer,subject:'u5'}},
    {...selected,customer:{...selected.customer,stamp:'stale'}},
    {...scope,identity:{...identity,customerId:5}},{...scope,identity:{...identity,version:'old'}}])
    assert.equal(await get(s,entry),undefined);
  for(const e of [{...entry,uid:5},{...entry,total:total+1},{...entry,row:{...row,localChange:true}},
    {...entry,row:{...row,related:{...row.related,payments:[l,l]}}}])
    assert.equal(await get(scope,e),undefined);
  await db.query("INSERT INTO analytics_actions(subject,result,note) VALUES ('u4','stop','test')");
  assert.equal(await get(scope,entry),undefined);
  await db.query("DELETE FROM analytics_actions WHERE subject='u4'");
  await db.query("UPDATE order_payment_links SET bank_state='paid' WHERE order_id=112");
  assert.equal(await get(scope,entry),undefined);
  await db.query("UPDATE order_payment_links SET bank_state='pending' WHERE order_id=112");
  await db.query("UPDATE orders SET total=total+1 WHERE id=112");
  assert.equal(await get(scope,entry),undefined);
  await db.query("UPDATE orders SET total=total-1 WHERE id=112");
  assert.equal(reads(),0);

  const store=require('../store.cts').openStore(':memory:',randomBytes(32).toString('base64url'));
  row.related.buyer.name=buyer.name;
  row.order.created_at='2026-12-01T00:00:00Z';
  store.page([{...row,events:[]}]);
  store.publish({count:1,readOnly:true,source:'test'},new Date().toISOString());
  const other={...buyer,id:5,phone:phone(5)};
  const password=randomUUID(),hash=require('bcryptjs').hashSync(password,4);
  buyer.epoch=(await db.query('UPDATE users SET password_hash=$1 WHERE id=4 RETURNING access_epoch',[hash])).rows[0].access_epoch;
  await db.query("INSERT INTO users(id,name,password_hash,phone,referral_code,role) VALUES(5,'Другой',$1,$2,'test5','breeder')",
    [hash,other.phone]);
  const index=require('../history.cts').compile({customers:[buyer,other],contacts:[],orders:[],managers:[]},store);
  let current=index,refresh=false;
  const history={current:()=>current};
  const orders={legacyBuyerPayment:async(s,e)=>{
    const offer=await get(s,e);
    if(refresh)current={...index};
    return offer;
  }};
  const liveAccess=access.create(env,{read:fn=>fn(db)});
  const adminAccess={login:async(name,pass)=>name===phone(1)&&pass===password?owner:null,
    current:async user=>user.id===owner.id&&user.epoch===owner.epoch};
  const server=require('../http.cts').web({store,history,liveAccess,orders,access:adminAccess,status:store.status});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{server.close();server.closeAllConnections();store.close()});
  const origin='http://127.0.0.1:'+server.address().port;
  const login=async person=>{
    const res=await localFetch(origin+'/login',{redirect:'manual',headers:{origin},method:'POST',
      body:new URLSearchParams({phone:person.phone,password})});
    assert.equal(res.status,303);
    return res.headers.get('set-cookie').split(';')[0];
  };
  const ownCookie=await login(buyer),otherCookie=await login(other);
  const visit=async(path,status=200,cookie=ownCookie)=>{
    const res=await localFetch(origin+path,{redirect:'manual',headers:{origin,cookie}});
    assert.equal(res.status,status,path);
    return res.text();
  };
  const path='/purchases?order=112';
  assert.ok(!(await visit(path,404,otherCookie)).includes(data.url));
  await visit('/purchases?order=113',404);
  const changed=t.mock.method(store.changes,'get',id=>id==='112'?{version:2}:null);
  assert.ok(!(await visit(path)).includes(data.url));
  changed.mock.restore();
  await visit('/purchases');
  await visit('/account');
  assert.equal(reads(),0);
  const html=await visit(path);
  assert.equal(reads(),1);
  assert.equal(html.split(data.url).length,2);
  assert.match(html,/Перейти к оплате/);
  assert.doesNotMatch(html,/Копировать|Отправить СМС|data-tbank-copy|data-tbank-url|Проверить оплату/);
  assert.ok(!(await visit(path,404,otherCookie)).includes(data.url));
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||
    (existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined)});
  t.after(()=>browser.close());
  for(const width of [390,1440]){
    const page=await browser.newPage({viewport:{width,height:844},isMobile:width===390,hasTouch:width===390});
    await page.route('**/*',route=>route.abort());
    await page.setContent(html);
    await page.addStyleTag({content:require('../styles.cts').css.toString()});
    const button=page.getByRole('link',{name:'Перейти к оплате'});
    assert.equal(await button.getAttribute('href'),data.url);
    assert.ok(await button.isVisible());
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.close();
  }
  for(const text of [await visit('/account'),await visit('/purchases'),JSON.stringify(index.forUser(4))])
    assert.ok(!text.includes(data.url));
  assert.equal(reads(),1);
  refresh=true;
  await visit(path,409);
  refresh=false;
  const cookie=await login({phone:phone(1)});
  const token=/name="token" value="([^"]+)"/.exec(await visit('/preview',200,cookie))[1];
  const switchRole=await localFetch(origin+'/preview',{redirect:'manual',headers:{origin,cookie},method:'POST',
    body:new URLSearchParams({token,action:'start',subject:'u4',role})});
  assert.equal(switchRole.status,303);
  const asBuyer=await visit(path,200,cookie);
  assert.ok(asBuyer.includes(data.url));
  assert.match(asBuyer,/Перейти к оплате/);
  assert.doesNotMatch(asBuyer,/Отправить СМС|data-tbank-copy|data-tbank-url|Проверить оплату/);
  revoke();
  assert.ok(!(await visit(path,200,cookie)).includes(data.url));
  assert.equal(reads(),4);
  assert.deepEqual(requests,[]);
});
