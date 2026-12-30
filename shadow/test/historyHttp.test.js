'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {openStore}=require('../store');
const {web}=require('../http');
const {build}=require('../catalog');
const {stamp}=require('../history');

async function fixture(t){
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  t.after(()=>store.close());
  const u={id:15,phone:'+79000000001',role:'breeder',name:'Тест',verified:[],epoch:4};
  const other={...u,id:17,role:'owner',phone:'+79000000002'};
  const item={ref:randomUUID(),packRef:randomUUID(),name:'Сухой корм',sku:'25',qty:1,price:500,pack:1};
  const orders=[1,2].map(id=>({id,num:'УТ-'+id,ref:randomUUID(),primary:u.phone,name:u.name,phones:[u.phone],
    currency:'руб.',posted:true,total:500,status:'Закрыт',date:'2024-03-02T12:00:00+03:00',lines:[item]}));
  const data={orders,customers:[u,other],contacts:[],managers:[],direct:{state:'ok',count:0,partial:false}};
  const row={id:'100',events:[],related:{buyer:u},order:{id:100,user_id:u.id,items:[],details:{kind:'breeder'},total:1,
    status:'delivered',created_at:'2025-06-02T08:00:00Z',manager_note:'privileged'}};
  store.page([row]);store.publish({count:1,readOnly:true,source:'test'},new Date().toISOString());
  const snapshot=build({readOnly:true,source:'test',expected:1,rows:[{id:25,sku:'25',name:item.name,brand:'Корм',
    pack:'2 кг',cents:65000,linked:true,onec_ref:item.ref,onec_pack:item.packRef,onec_units:1}]},'test',Date.now());
  const desk={stocks:async()=>new Map(),buyers:{client:async subject=>subject==='u15'?{subject,...u}:null}};
  const history=require('../historySync').create(store,{},{
    load:async()=>data,direct:{refresh:async s=>s}});
  await history.refresh();
  const owner={id:'7',epoch:1};
  const server=web({history,store,desk,status:()=>({...store.status(),matched:true,owner:true,readOnly:true,training:false}),
    catalog:()=>snapshot,access:{login:async (n,p)=>n==='root'&&p==='test'?owner:null,current:async v=>v?.id===owner.id&&v.epoch===owner.epoch}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();server.closeAllConnections()});
  const origin='http://127.0.0.1:'+server.address().port;
  async function visit(path,expected,session,fields){
    const r=await fetch(origin+path,{redirect:'manual',headers:{origin,cookie:session?.cookie||''},
      ...(fields&&{method:'POST',body:new URLSearchParams({token:session?.token||'',...fields})})});
    assert.equal(r.status,expected,path);
    const body=await r.text();
    return {body,cookie:r.headers.get('set-cookie')?.split(';')[0]||session?.cookie,
      token:body.match(/name="token" value="([^"]+)"/)?.[1]||session?.token,to:r.headers.get('location')};
  }
  async function enter(phone,password){
    const s=await visit('/login',303,null,{phone,password});
    return visit(s.to,200,s);
  }
  const admin=await enter('root','test');
  async function issue(person){
    const page=await visit('/history/access',200,admin,{uid:person.id,role:person.role,stamp:stamp(person),action:'issue',version:'none'});
    return enter('customer.'+person.id,page.body.match(/value="([\w-]{43})" autocomplete="off" spellcheck/)[1]);
  }
  return {store,snapshot,desk,history,u,other,admin,visit,issue,enter};
}
test('Общая лента и личные кабинеты. Админ подтверждает, переносит и отзывает. Старые формы и чужие сессии закрыты',async t=>{
  const {store,history,u,other,visit,admin,issue,enter}=await fixture(t);
  const customer=await issue(u),second=await issue(other);
  const testAccount=await visit('/roles',200,admin,{role:'manager',version:'none',action:'issue'});
  const manager=await enter('shadow.manager',testAccount.body.match(/value="([\w-]{43})" readonly autocomplete="off" spellcheck/)[1]);
  const orders=(await visit('/',200,manager)).body;
  assert.ok(orders.indexOf('/orders/100')<orders.indexOf('/history/a1'));
  assert.match((await visit('/history/a1',200,manager)).body,/Повторить заказ/);
  await visit('/history/report',403,manager);
  await visit('/history/review',403,manager);
  await visit('/history/a1/compare',403,manager);
  await visit('/history/review',200,admin);
  await visit('/history/a1/compare',200,admin,{q:u.phone});
  await visit('/history/u15',200,admin);
  for(const session of [customer,second]){
    await visit('/history/a1',403,session);
    assert.doesNotMatch((await visit('/purchases',200,session)).body,/УТ-1|privileged/);
  }
  const decide=(scope,who)=>{
    const v=history.current();
    return {scope,ref:'a1',...(who&&{uid:who.id}),action:who?'link':'separate',proof:v.proof(v.byId.get('a1'),scope,who)};
  };
  const b=decide('group',u);
  await visit('/history/confirm',403,manager,b);
  await visit('/history/confirm',403,admin,{...b,token:'wrong'});
  await visit('/history/confirm',303,admin,b);
  await visit('/history/confirm',409,admin,b);
  assert.match((await visit('/purchases?source=archive',200,customer)).body,/УТ-1/);
  assert.doesNotMatch((await visit('/purchases?source=site',200,customer)).body,/УТ-1/);
  await visit('/cart',403,second,{action:'repeatPurchase',ref:'a1',kind:other.role});
  await visit('/cart',303,customer,{action:'repeatPurchase',ref:'a1',kind:u.role});
  await visit('/history/confirm',303,admin,decide('order',other));
  assert.doesNotMatch((await visit('/purchases',200,customer)).body,/УТ-1/);
  assert.match((await visit('/purchases',200,second)).body,/УТ-1/);
  await visit('/history/confirm',303,admin,decide('order'));
  await visit('/cart',403,second,{action:'repeatPurchase',ref:'a1',kind:other.role});
  const version=store.profiles.get('history/access/15').version;
  await visit('/history/access',303,admin,{uid:15,version,action:'revoke',stamp:stamp(u)});
  await visit('/purchases',303,customer);
  other.epoch++;
  await history.refresh();
  await visit('/purchases',303,second);
});
test('Статистика продаж открывается только главному менеджеру и админу, включая прямую ссылку и просмотр роли',async t=>{
  const {visit,admin}=await fixture(t);
  const path='/history/report';
  const login=await visit(path,200);
  assert.match(login.body,/только главному менеджеру и администратору/);
  assert.doesNotMatch(login.body,/Оборот за всё время/);
  const link='href="'+path+'"';
  async function check(session,allowed,staff){
    const page=await visit(path,allowed?200:403,session);
    assert.equal(page.body.includes('Оборот за всё время'),allowed);
    assert.equal((await visit('/account',200,session)).body.includes(link),allowed);
    if(staff){
      const archive=await visit('/history?source=archive',200,session);
      assert.equal(archive.body.includes(link),allowed);
      assert.match(archive.body,/\/history\/a1/);
      await visit('/history/u15',200,session);
    }
    await visit(path,403,session,{action:'test'});
  }
  await check(admin,true,true);
  const adminLogin=await visit('/login',303,null,{phone:'root',password:'test',resume:path});
  assert.equal(adminLogin.to,path);
  for(const role of ['manager','lead','breeder','owner','applicant']){
    const created=await visit('/roles',200,admin,{role,version:'none',action:'issue'});
    const password=created.body.match(/value="([\w-]{43})" readonly autocomplete="off" spellcheck/)[1];
    const fields={phone:'shadow.'+role,password,resume:path};
    const s=await visit('/login',303,null,fields);
    assert.equal(s.to===path,role==='lead');
    await check(await visit(s.to,200,s),role==='lead',role==='manager'||role==='lead');
    if(role==='manager'){
      assert.equal((await visit('/login',303,null,{...fields,catalog:'manager'})).to,'/');
      await visit(path+'?role=admin',403,s);
    }
  }
  let session=admin;
  for(const role of ['manager','lead']){
    const switched=await visit('/preview',303,session,{action:'start',role});
    session=await visit(switched.to,200,switched);
    await check(session,role==='lead',true);
  }
  const restored=await visit('/preview',303,session,{action:'exit'});
  await check(await visit(restored.to,200,restored),true,true);
});
test('Приватная проверка проходит без выдачи паролей, записей на диск и раскрытия данных',async t=>{
  const ctx=await fixture(t);
  const result=await require('../historyProbe').check(ctx);
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.deepEqual(result.reportAccess,{admin:200,lead:200,manager:403,owner:403,breeder:403,applicant:403});
  assert.doesNotMatch(JSON.stringify(result),/УТ-1|790000|Тест|privileged|Корм/);
  assert.equal(ctx.store.profiles.get(require('../history').key),null);
  await ctx.visit('/catalog-summary',403);
});

test('Карточки гостей доступны для сверки и повтора сотрудником, но не для выдачи пароля',async t=>{
  const ctx=await fixture(t),{store,u,history,visit,admin}=ctx;
  const guest={...u,id:61,staffOnly:true,guest:true,blocked:true,contactId:407,role:null};
  u.phone='+79000000019';
  const existing=store.get('100');
  store.page([{order:{...existing.order,user_id:guest.id},id:'100',events:[],related:{buyer:{...guest,desk_guest:true}}}]);
  store.publish({count:1,readOnly:true,source:'test'},new Date().toISOString());
  history.probe().customers.push(guest);
  await history.refresh();
  const v=history.current();
  assert.equal(v.users.has(guest.id),false);
  assert.equal(v.cards.has(guest.id),true);
  assert.deepEqual(v.candidates(v.byId.get('a1')),[guest]);
  assert.match((await visit('/history/a1/compare',200,admin)).body,/Гостевая карточка/);
  assert.match((await visit('/history/a1/compare',200,admin,{q:u.phone})).body,/Зарегистрированный клиент/);
  assert.doesNotMatch((await visit('/history/u61',200,admin)).body,/Выдать пароль/);
  await visit('/history/access',409,admin,{uid:61,role:'breeder',stamp:stamp(guest),action:'issue',version:'none'});
  const result=await require('../historyProbe').check(ctx);
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.guestProtected,true);
  assert.equal(result.manualSelection,true);
  assert.equal(result.staffOnly,1);
  assert.equal(store.profiles.get(require('../history').key),null);
  const b={scope:'group',action:'link',ref:'a1',uid:61,proof:v.proof(v.byId.get('a1'),'group',guest)};
  await visit('/history/confirm',303,admin,b);
  await visit('/preview',303,admin,{action:'start',subject:'u61',role:'breeder'});
  const preview=await visit('/purchases',200,admin);
  assert.match(preview.body,/УТ-1/);
  assert.match(preview.body,/repeatPurchase/);
  await visit('/cart',303,preview,{action:'repeatPurchase',ref:'a1',kind:'breeder'});
  assert.match((await visit('/cart',200,preview)).body,/Сухой корм/);
  await visit('/history/access',403,preview,{action:'issue',uid:61});
});

test('Пока индекс архива загружается, приглашённый клиент остаётся авторизованным',async t=>{
  const {history,u,visit,issue}=await fixture(t);
  const member=await issue(u);
  const current=history.current;
  history.current=()=>null;
  const waiting=await visit('/purchases',503,member);
  assert.equal(waiting.cookie,member.cookie);
  assert.doesNotMatch(waiting.body,/Заказ № 100/);
  history.current=current;
  assert.match((await visit('/purchases',200,member)).body,/Заказ № 100/);
});
