'use strict';
// Synthetic identities, a private in-memory mirror and loopback HTTP only.
// Intercept order submission before checkout so the tests cannot make writes.
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {openStore}=require('../store');
const {build}=require('../catalog');
const {web}=require('../http');
const {stamp}=require('../history');
const {orderScope}=require('../liveAccess');

async function fixture(t){
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  const buyer={id:15,role:'breeder',name:'Тестовая запись',phone:'+79000000015',verified:[],epoch:4};
  const other={...buyer,id:16,phone:'+79000000016'};
  const guest={...buyer,id:18,phone:'+79000000018',guest:true,staffOnly:true,blocked:true};
  const customers=[buyer,other,guest];
  const rows=customers.map(u=>({id:String(u.id),events:[],related:{buyer:{...u,desk_guest:!!u.guest}},
    order:{id:u.id,user_id:u.id,items:[],details:{kind:u.role},total:1,status:'delivered',created_at:'2024-11-01'}}));
  store.page(rows);store.publish({count:rows.length,readOnly:true,source:'test'},new Date().toISOString());
  const history=require('../historySync').create(store,{},{
    load:async()=>({customers,orders:[],contacts:[],managers:[]}),direct:{refresh:async x=>x}});
  await history.refresh();
  const snapshot=build({readOnly:true,source:'test',expected:1,rows:[{id:11,sku:'SKU',name:'Товар',pack:'1 кг',brand:'Тест',
    linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1,cents:10500}]},'test',Date.now());
  const admin={id:'1',epoch:'3'};
  const access={
    login:async (name,password)=>name==='administrator'&&password==='test'?admin:null,
    current:async user=>user?.id===admin.id&&user.epoch===admin.epoch
  };
  const identities=new Map();
  for(const [name,id,role] of [[buyer.phone,15,'breeder'],[other.phone,16,'breeder'],
    ['sales.rep',19,'manager'],['team.lead',20,'lead'],['new.user',21,'applicant']]){
    identities.set(name,{live:true,id:String(id),epoch:'4',staffEpoch:'2',version:'rev-'+id,role,
      ...(role==='breeder'&&{customerId:id})});
  }
  const logins=[],scopes=[];
  const liveAccess={
    isOwner:name=>name==='administrator',
    login:async (name,password)=>{logins.push(name);return password==='test'&&identities.get(name)||null},
    current:async user=>[...identities.values()].some(u=>user.id===u.id&&user.version===u.version)
  };
  const shop=require('../shop'),handle=shop.handle;
  t.mock.method(shop,'handle',ctx=>{scopes.push(ctx.orderAccess);return handle(ctx)});
  t.mock.method(require('../desk'),'submit',async ctx=>{scopes.push(ctx.orderAccess);return {error:'Проверка остановлена'}});
  const server=web({history,store,access,liveAccess,desk:{},catalog:()=>snapshot,
    status:()=>({...store.status(),owner:true,readOnly:true,matched:true,training:false})});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{server.close();server.closeAllConnections();store.close()});
  const origin='http://127.0.0.1:'+server.address().port;
  async function visit(path,expected,session,fields){
    const response=await fetch(origin+path,{redirect:'manual',headers:{origin,cookie:session?.cookie||''},
      ...(fields&&{method:'POST',body:new URLSearchParams({token:session?.token||'',...fields})})});
    const body=await response.text();
    assert.equal(response.status,expected,path);
    return {body,cookie:response.headers.get('set-cookie')?.split(';')[0]||session?.cookie,
      token:body.match(/name="token" value="([^"]+)"/)?.[1]||session?.token,to:response.headers.get('location')};
  }
  async function login(phone,password='test'){
    const session=await visit('/login',303,null,{phone,password,start:'account'});
    return visit(session.to,200,session);
  }
  async function issue(session,role,version='none'){
    const page=await visit('/roles',200,session,{action:'issue',role,version});
    return login('shadow.'+role,page.body.match(/<label>Пароль<input value="([\w-]{43})"/)[1]);
  }
  const change=async(session,role,subject)=>{
    await visit('/preview',303,session,{role,action:'start',...(subject&&{subject})});
    return visit('/account',200,session);
  };
  const scope=async (session,staff=false)=>{
    if(staff)await visit('/manager/v2-orders/new',409,session,{});
    else await visit('/cart',200,session);
    return scopes.at(-1);
  };
  return {store,history,admin,access,buyer,other,identities,logins,visit,login,issue,change,scope};
}

test('Рабочие, личные и тестовые входы не делят профиль, историю, срок действия и полномочия',async t=>{
  const {store,buyer,other,visit,login,issue,scope,identities,logins}=await fixture(t);
  const admin=await login('administrator');
  await visit('/login',401,null,{phone:'shadow.admin',password:'test'});
  await visit('/login',401,null,{phone:'SHADOW.manager',password:'test'});
  await visit('/login',401,null,{phone:'customer.15',password:'test'});
  assert.deepEqual(logins,[]);
  const demo=await issue(admin,'breeder');
  const grant=await visit('/history/access',200,admin,{uid:buyer.id,role:buyer.role,action:'issue',version:'none',stamp:stamp(buyer)});
  const personal=await login('customer.15',grant.body.match(/value="([\w-]{43})" autocomplete="off" spellcheck/)[1]);
  const direct=await login(buyer.phone),second=await login(other.phone);
  for(const [session,name] of [[demo,'Демо'],[personal,'По приглашению'],[direct,'Рабочий'],[second,'Соседний']]){
    await visit('/profile',303,session,{action:'save',name});
  }
  assert.equal(store.profiles.get('personal/breeder').data.name,'Демо');
  assert.equal(store.profiles.get('personal/member/15').data.name,'По приглашению');
  assert.equal(store.profiles.get('personal/live/15/breeder').data.name,'Рабочий');
  assert.equal(store.profiles.get('personal/live/16/breeder').data.name,'Соседний');
  assert.match((await visit('/purchases',200,direct)).body,/Заказ № 15/);
  assert.doesNotMatch((await visit('/purchases',200,direct)).body,/Заказ № 16/);
  assert.equal(await scope(demo),null);
  assert.equal(await scope(personal),null);
  assert.deepEqual(await scope(direct),{role:'breeder',identity:identities.get(buyer.phone)});
  await visit('/login',401,null,{phone:buyer.phone,password:'test',role:'manager'});
  for(const path of ['/roles','/preview','/orders/15','/history/report'])await visit(path,403,direct);
  await issue(admin,'breeder',store.profiles.get('breeder').version);
  await visit('/account',403,demo);
  await visit('/account',200,personal);
  await visit('/account',200,direct);
  identities.delete(buyer.phone);
  await visit('/account',303,direct);
  await visit('/account',200,personal);
  await visit('/account',200,second);
});

test('Действующий администратор может переключиться на сотрудника или конкретного покупателя',async t=>{
  const {admin,buyer,access,scope,visit,login,issue,change}=await fixture(t);
  const root=await login('administrator'),principal={role:'admin',...admin};
  assert.deepEqual(await scope(root,true),{role:'admin',identity:principal});
  const demo=await issue(root,'manager');
  assert.equal(await scope(demo,true),null);
  await visit('/preview',403,demo);
  const worker=await login('sales.rep');
  const direct=await scope(worker,true);
  assert.equal(direct.identity.id,'19');assert.ok(direct.identity.live);
  await visit('/preview',403,worker);
  await visit('/history/report',403,worker);
  const lead=await login('team.lead');
  await visit('/history/report',200,lead);
  const switched=await change(root,'manager');
  const manager=await scope(switched,true);
  assert.deepEqual(manager.admin,principal);
  assert.deepEqual(manager.identity.owner,{id:admin.id,epoch:admin.epoch});
  assert.equal(manager.role,'manager');
  const general=await change(switched,'breeder');
  assert.equal(await scope(general),null);
  const selected=await change(general,'breeder','u15');
  const order=await scope(selected);
  assert.deepEqual(order.admin,principal);
  assert.deepEqual(order.customer,{subject:'u15',phone:buyer.phone,role:'breeder',stamp:stamp(buyer)});
  assert.equal(orderScope({...order,admin:{...principal,id:'shadow.admin'}},buyer),null);
  assert.equal(orderScope({...order,admin:{...principal,epoch:'99'}},buyer),null);
  assert.equal(orderScope({...order,role:'owner'},buyer),null);
  assert.equal(orderScope({...order,customer:{...order.customer,subject:'u16'}},buyer),null);
  access.current=async()=>false;
  await visit('/account',303,selected);
});

test('Анкета и обновление истории не расширяют права',async t=>{
  const {buyer,history,visit,login}=await fixture(t);
  const applicant=await login('new.user');
  await visit('/catalog',403,applicant);
  await visit('/profile',403,applicant);
  await visit('/application',303,applicant,{action:'submit',kind:'owner',pet:'dog',city:'Казань',breeds:'Колли'});
  assert.match((await visit('/application',200,applicant)).body,/На рассмотрении/);
  const buyerSession=await login(buyer.phone);
  buyer.epoch++;
  await history.refresh();
  await visit('/purchases',409,buyerSession);
  buyer.epoch--;buyer.role='owner';
  await history.refresh();
  await visit('/cart',409,buyerSession);
});

test('Вход сотрудника по рабочему логину и телефону доступен в общей и ролевой формах',async t=>{
  const {visit,identities}=await fixture(t);
  const phone='+79000000022';
  identities.set(phone,{...identities.get('sales.rep'),id:'22',version:'rev-22'});
  for(const path of ['/login','/roles/manager','/roles/lead','/manager/v2-orders']){
    const {body}=await visit(path,200);
    assert.match(body,/Телефон или логин/);
    assert.match(body,/<input type="text" name="phone" data-phone="login"/);
    assert.match(body,/src="\/deskPhone.js"/);
    assert.doesNotMatch(body,/name="phone"[^>]*readonly/);
    if(path==='/roles/manager')assert.match(body,/тестового входа[\s\S]*shadow.manager/);
  }
  for(const name of [phone,'sales.rep']){
    const session=await visit('/login',303,null,{role:'manager',phone:name,password:'test',start:'account'});
    assert.equal(session.to,'/account');
    assert.match((await visit('/account',200,session)).body,/data-home="manager"/);
  }
  await visit('/login',401,null,{role:'lead',phone:'sales.rep',password:'test'});
});

test('Ошибка входа сохраняет только введённый логин и выбранный раздел до следующей попытки',async t=>{
  const {visit,access}=await fixture(t);
  const wrong='bad-password-not-in-html';
  for(const fields of [
    {phone:'Sales.Rep',role:'manager'},
    {phone:'shadow.owner',catalog:'owner'},
    {phone:'+7 (900) 000-00-15',role:'admin',resume:'/preview'},
    {phone:'customer.15',resume:'/profile'}
  ]){
    const {body,cookie}=await visit('/login',401,null,{...fields,password:wrong});
    assert.equal(cookie,undefined);
    const input=body.match(/<input [^>]*name="phone"[^>]*>/)?.[0];
    assert.ok(input?.includes('value="'+fields.phone+'"')&&!input.includes('readonly'));
    assert.ok(!body.includes(wrong));
    assert.doesNotMatch(body,/name="password"[^>]*value=/);
    for(const key of ['resume','catalog','role'])if(fields[key])
      assert.ok(body.includes('name="'+key+'" value="'+fields[key]+'"'));
    const fresh=await visit('/login',200);
    assert.doesNotMatch(fresh.body,/name="phone"[^>]*value=/);
  }
  const quoted=await visit('/login',401,null,{phone:'Пётр "А" & <Б>',password:wrong});
  assert.match(quoted.body,/value="Пётр &quot;А&quot; &amp; &lt;Б&gt;"/);
  access.login=async()=>{throw Error('database unavailable')};
  const unavailable=await visit('/login',503,null,{phone:'administrator',password:wrong});
  assert.match(unavailable.body,/name="phone"[^>]*value="administrator"/);
  assert.ok(!unavailable.body.includes(wrong));
});
