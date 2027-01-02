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
// and either a full 1C posting or a wholly outstanding invoice.
function sample(id=112){
  const total=id===112?628320:624750,paid=id===70?total:0;
  const ref=randomUUID(),expires=Date.now()+3600000;
  const attempt={edit_revision:2,bank_id:randomUUID(),bank_number:'KM-'+id,amount_kopecks:total};
  const link={...attempt,order_id:id,bank_state:'pending',ut_ref:ref,total_kopecks:total,credit_kopecks:0,
    refunded_kopecks:0,managed:true,refused:false,method_changed:false,expires_at:new Date(expires).toISOString()};
  const order={id,user_id:4,created_by:2,total:total/100,items:[],status:'confirmed',edit_revision:2,
    details:{payment:'online',method:'courier',delivery_price:0,kind:'breeder',for_other:true,
      buyer:{phone:phone(4)},phone:phone(9)}};
  const row={id:String(id),order,failed:true,related:{buyer:{id:4,phone:phone(4)},ut:{ref},
    payment:{...attempt,state:'pending'},payments:[link],page:{ut_ref:ref,ut_ambiguous:false}}};
  const entry={origin:'site',ref:row.id,row,total};
  const data={id,total,paid,due:total-paid,bank:'pending',revision:2,timestamp:Date.now(),closed:false,expires,
    digest:legacy.digest(row),state:paid?'paid':'unpaid',...(!paid&&{url:'https://'+productionHost+'/p/'+id})};
  return {row,total,entry,data,details:legacy.buyer(row),canSend:!paid};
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
test('История использует проверенную сумму только для той же привязки без ссылки и телефона',async()=>{
  const {recent}=require('../legacyBank.mts');
  for(const id of [70,112]){
    const {row,entry,total,data}=sample(id);
    await legacy.read(row,total,env,false,bridge(data));
    const summary=project(entry);
    assert.equal(summary.paymentSummary.paid,data.paid);
    assert.equal(summary.paymentSummary.due,data.due);
    const shared=recent(row,total);
    assert.equal('url' in shared,false);
    assert.equal('phone' in shared,false);
    assert.equal(recent(row,total+1),undefined);
    assert.equal(recent({...row,order:{...row.order,user_id:5}},total),undefined);
    row.related.payments[0].method_changed=true;
    assert.equal(recent(row,total),undefined);
  }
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
    assert.doesNotMatch(panel(next).content,/data-tbank|СМС со ссылкой|name="proof"/);
  }
  const paid=sample(70);
  assert.doesNotMatch(panel({...paid,canSend:true,data:{...paid.data,url:'https://'+productionHost+'/p/70'}}).content,
    /Открыть оплату|Копировать ссылку|СМС со ссылкой/);
  assert.doesNotMatch(panel({...x,canSend:false}).content,/СМС со ссылкой/);
  assert.match(panel({...x,canSend:false,smsStatus:'unverified'}).content,/подтвердить основной номер покупателя/);
  assert.equal(legacy.buyer({...x.row,related:{buyer:{phone:phone(9)}}}).buyer_phone,null);
});

test('Платёж по импортированному заказу проверяется до и после запроса, СМС только покупателю',async t=>{
  const db=await require('../v2Memory.cts').openMemory();
  t.after(()=>db.close());
  await db.exec('CREATE SCHEMA v2');
  for(const name of ['v2Ledger','clientIntake','smsAccess','staffPaymentSms'])await require('../'+name+'.cts').install(db);
  const api=require('../liveAccess.cts'),login=api.create(env,{read:fn=>fn(db)});
  const password=randomUUID(),hash=require('bcryptjs').hashSync(password,4),scopes={};
  for(const [id,role] of [[1,'breeder'],[2,'manager'],[3,'manager'],[4,'breeder']]){
    await db.query(`INSERT INTO users(id,name,password_hash,phone,referral_code,is_admin,role)
      VALUES($1,'Тест',$2,$3,$4,$5,$6)`,[id,hash,phone(id),'test'+id,id===1,role]);
    if(id===4)continue;
    const identity=id===1?{role:'admin',epoch:'0',id:'1'}:await login.login(phone(id),password);
    scopes[id]=api.orderScope({identity,role:identity.role});
  }
  const x=sample(),{row,entry,data}=x;
  await db.query("INSERT INTO verified_phones(phone,uid,main) VALUES($1,4,true)",[phone(4)]);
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
  for(const s of [scopes[3],{...scopes[2],admin:{}},{...scopes[2],customer:{}},{role:'owner'}])
    assert.equal(await get(s),undefined);
  assert.equal(reads,0);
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
  const requests=[];
  const send=async(url,options)=>{requests.push(options);return {ok:true,json:async()=>({cnt:1,id:42})}};
  const act=(scope,body)=>staff.act(db,env,{ready:true},{scope,key:row.id,legacy:x,valid:()=>true,body},send);
  const sms={action:'sms',recipient:'buyer',proof};
  assert.equal(await act(scopes[3],sms),undefined);
  assert.equal(await act(scopes[2],{...sms,recipient:'recipient'}),undefined);
  assert.match(await act(scopes[2],{...sms,proof:'0'.repeat(64)}),/изменились/);
  assert.equal(requests.length,0);
  assert.match(await act(scopes[2],sms),/СМСЦ принял/);
  assert.equal(requests.length,1);
  assert.equal(requests[0].body.get('phones'),phone(4).slice(1));
  assert.equal(requests[0].body.get('mes'),'№112 '+data.url);
  revoke=true;
  assert.equal(await get(scopes[2]),undefined);
  assert.equal(requests.length,1);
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
      const field=async name=>{
        const pair=page.locator('dt').filter({hasText:new RegExp('^'+name+'$')});
        assert.equal(await pair.count(),1);
        return (await pair.locator('xpath=following-sibling::dd[1]').innerText()).replace(/\s+/g,' ');
      };
      const paid=id===70;
      assert.equal(await field('Статус оплаты'),paid?'Оплачено':'Не оплачен');
      assert.equal(await field('Уже оплачено'),paid?'6 247,5 ₽':'0 ₽');
      assert.equal(await field('Остаток'),paid?'0 ₽':'6 283,2 ₽');
      assert.ok(await page.getByRole('button',{name:'Проверить оплату'}).isVisible());
      assert.equal(await page.locator('[data-tbank-open]').count(),paid?0:1);
      assert.equal(await page.locator('button[value="sms"]').count(),paid?0:1);
      if(!paid){
        assert.equal(await page.locator('[data-tbank-open]').getAttribute('href'),x.data.url);
        const toggle=page.getByText('СМС со ссылкой',{exact:true});
        if(mobile)await toggle.tap();else await toggle.click();
        assert.ok(await page.getByText('Покупатель · …0004').isVisible());
        assert.ok(await page.getByRole('button',{name:'Отправить СМС'}).isVisible());
      }
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    assert.deepEqual(posts,[]);
  });
});
