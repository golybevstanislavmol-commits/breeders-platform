'use strict';
const {issuedPassword}=require('../probeFields.cts');
const test=require('node:test'),assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {openStore}=require('../store.cts');
const {web}=require('../http.cts');
const {build}=require('../catalog.cts');
const {stamp}=require('../history.cts');

async function fixture(t,kennelReview){
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  t.after(()=>store.close());
  const u={id:15,phone:'+79000000001',role:'breeder',name:'Тест',verified:[],epoch:4};
  const other={...u,id:17,role:'owner',phone:'+79000000002'};
  const item={ref:randomUUID(),packRef:randomUUID(),name:'Сухой корм',sku:'25',qty:1,price:500,pack:1};
  const orders=[1,2].map(id=>({id,num:'УТ-'+id,ref:randomUUID(),primary:u.phone,name:u.name,phones:[u.phone],
    currency:'руб.',posted:true,total:500,status:'Закрыт',date:'2024-03-02T12:00:00+03:00',lines:[item]}));
  const data={orders,customers:[u,other],contacts:[],managers:[],direct:{state:'ok',count:0,partial:false}};
  const row={id:'100',events:[],related:{buyer:u},order:{id:100,user_id:u.id,items:[],comment:'Привезти <завтра>',
    details:{kind:'breeder',addr_note:'Вход у ворот',onecNotes:{order:'Служебное 1С'}},total:1,
    status:'delivered',created_at:'2025-06-02T08:00:00Z',manager_note:'privileged'}};
  store.page([row]);store.publish({count:1,readOnly:true,source:'test'},new Date().toISOString());
  const snapshot=build({readOnly:true,source:'test',expected:1,rows:[{id:25,sku:'25',name:item.name,brand:'Корм',
    pack:'2 кг',image:'https://trade.kotmatros.ru/wa-data/public/shop/products/10/11/12/images/13/13.970.jpg',
    cents:65000,linked:true,onec_ref:item.ref,onec_pack:item.packRef,onec_units:1}]},'test',Date.now());
  const desk={stocks:async()=>new Map(),options:async()=>({warehouses:[],managers:[]}),buyers:{client:async subject=>subject==='u15'?{subject,...u}:null}};
  const history=require('../historySync.cts').create(store,{},{
    load:async()=>data,direct:{refresh:async s=>s}});
  await history.refresh();
  const owner={id:'7',epoch:1};
  const server=web({history,store,desk,kennelReview,status:()=>({...store.status(),matched:true,owner:true,readOnly:true,training:false}),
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
    return enter('customer.'+person.id,issuedPassword(page.body));
  }
  return {origin,store,snapshot,desk,history,u,other,admin,visit,issue,enter};
}
test('Проверка названий питомников закрыта по умолчанию и требует администратора и CSRF',async t=>{
  const path='/history/review/kennels';
  const disabled=await fixture(t);
  await disabled.visit(path,403,disabled.admin);
  await disabled.visit(path,403,disabled.admin,{action:'apply'});
  const {admin,origin,visit,enter,issue,u}=await fixture(t,true);
  const sessions=[await issue(u)];
  for(const role of ['manager','lead']){
    const account=await visit('/roles',200,admin,{role,version:'none',action:'issue'});
    sessions.push(await enter('shadow.'+role,issuedPassword(account.body)));
  }
  for(const session of sessions){
    await visit(path,403,session);
    await visit(path,403,session,{action:'apply'});
  }
  const response=await fetch(origin+path,{method:'POST',redirect:'manual',headers:{origin,cookie:admin.cookie},
    body:new URLSearchParams({action:'apply'})});
  assert.equal(response.status,403);
  await response.text();
});

test('Общая лента и личные кабинеты. Админ подтверждает, переносит и отзывает. Старые формы и чужие сессии закрыты',async t=>{
  const {origin,store,history,u,other,visit,admin,issue,enter}=await fixture(t);
  const summary=(await visit('/team',200,admin)).body;
  assert.match(summary,/Всего<strong>3<\/strong>/);
  assert.match(summary,/В работе<strong>0<\/strong>/);
  assert.match(summary,/href="\/history\/a1"/);
  assert.match((await visit('/account',200,admin)).body,/Всего заказов · 3/);
  const customer=await issue(u),second=await issue(other);
  const testAccount=await visit('/roles',200,admin,{role:'manager',version:'none',action:'issue'});
  const manager=await enter('shadow.manager',issuedPassword(testAccount.body));
  const personalOrders=(await visit('/',200,manager)).body;
  assert.match(personalOrders,/value="mine" selected="">Мои заказы/);
  assert.match(personalOrders,/Выберите менеджера 1С/);
  assert.doesNotMatch(personalOrders,/href="\/orders\/100"/);
  const orders=(await visit('/?scope=all',200,manager)).body;
  assert.match(orders,/value="all" selected="">Заказы отдела/);
  assert.ok(orders.indexOf('/orders/100')<orders.indexOf('/history/a1'));
  assert.match((await visit('/history/a1',200,manager)).body,/Повторить заказ/);
  await visit('/history/report',403,manager);
  await visit('/history/review',403,manager);
  await visit('/history/a1/compare',403,manager);
  const queue=(await visit('/history/review',200,admin)).body;
  assert.match(queue,/Групп и отдельных документов · 0/);
  assert.doesNotMatch(queue,/УТ-[12]/);
  assert.match((await visit('/history/review?filter=linked&page=1',200,admin)).body,/Связан по телефону/);
  await visit('/history/a1/compare',200,admin,{q:u.phone});
  const before=(await visit('/history/u15',200,manager)).body;
  assert.match(before,/Заказы · 3[\s\S]*№ 100[\s\S]*№ 2<\/a>[\s\S]*№ 1<\/a>/);
  assert.doesNotMatch(before,/УТ-[12]/);
  assert.doesNotMatch((await visit('/history/u15',200,admin)).body,/Проверить совпадения/);
  const lookup=(await visit('/clients',200,manager,{q:'№ УТ-1'})).body;
  assert.match(lookup,/href="\/history\/u15"[\s\S]*Заказов · 3/);
  for(const session of [customer,second])await visit('/history/a1',403,session);
  const personal=(await visit('/purchases',200,customer)).body;
  const cssURL=personal.match(/<link rel="stylesheet" href="(\/purchases\.css\?v=\d+)"\/?>/)?.[1];
  assert.ok(cssURL&&!personal.includes('<style>'));
  const style=await fetch(origin+cssURL);
  assert.equal(style.status,200);
  assert.match(style.headers.get('cache-control'),/max-age=31536000, immutable/);
  assert.equal(style.headers.get('set-cookie'),null);
  const css=await style.text();
  assert.equal(css,require('../styles.cts').purchases);
  assert.ok(css.includes('.shop-repeat button')&&css.includes('font-display:optional'));
  const cached=await fetch(origin+cssURL,{headers:{'if-none-match':style.headers.get('etag')}});
  assert.equal(cached.status,304);
  assert.match(personal,/Заказ № 100[\s\S]*Заказ № 2[\s\S]*Заказ № 1</);
  assert.doesNotMatch(personal,/privileged|УТ-|Источник заказа|Статистика покупок|ll-h-summary|Средний чек/);
  const account=(await visit('/account',200,customer)).body;
  assert.doesNotMatch(account,/Статистика покупок|ll-h-summary|Средний чек/);
  assert.match(account,/href="\/catalog\?kind=breeder&amp;id=25"/);
  assert.match(before,/Средний чек/);
  assert.match(before,/href="\/catalog\?kind=breeder&amp;id=25"/);
  for(const ref of ['100','a1','a2']){
    const url='/purchases?order='+ref;
    assert.ok(personal.includes('href="'+url+'"'));
    const detail=(await visit(url,200,customer)).body;
    assert.match(detail,/class="order-card"/);
    assert.doesNotMatch(detail,/privileged|Связать или разделить|Менеджер 1С|Изменить заказ/);
    if(ref==='100'){
      for(const page of [detail,(await visit('/orders/100',200,manager)).body]){
        assert.equal(page.split('Привезти &lt;завтра&gt;').length,2);
        assert.equal(page.split('Вход у ворот').length,2);
        assert.doesNotMatch(page,/Служебное 1С/);
      }
    }
    await visit(url,404,second);
    await visit(url,403,manager);
  }
  assert.doesNotMatch((await visit('/purchases',200,second)).body,/Заказ № 1|privileged/);
  assert.deepEqual(JSON.parse((await visit('/manager/v2-orders/history',200,manager,{subject:'u15'})).body).items
    .map(i=>i.label),['№ 2','№ 1']);
  assert.equal(store.profiles.get(require('../history.cts').key),null);
  const decide=(scope,who)=>{
    const v=history.current();
    return {scope,ref:'a1',...(who&&{uid:who.id}),action:who?'link':'separate',proof:v.proof(v.byId.get('a1'),scope,who)};
  };
  const b=decide('group',u);
  await visit('/history/confirm',403,manager,b);
  await visit('/history/confirm',403,admin,{...b,token:'wrong'});
  await visit('/history/confirm',303,admin,b);
  await visit('/history/confirm',409,admin,b);
  const profile=(await visit('/history/u15',200,manager)).body;
  assert.match(profile,/№ 100[\s\S]*№ 1<\/a>/);
  assert.doesNotMatch(profile,/Архив 1С|Сайт ·/);
  for(const alias of ['archive','site','all']){
    const page=(await visit('/purchases?source='+alias,200,customer)).body;
    assert.match(page,/Заказ № 100[\s\S]*Заказ № 1</);
    assert.doesNotMatch(page,/Источник заказа|Архив 1С|Сайт ·|\/purchases\?source=|privileged/);
    assert.doesNotMatch((await visit('/purchases?source='+alias,200,second)).body,/Заказ № 100|Заказ № 1</);
  }
  await visit('/cart',403,second,{action:'repeatPurchase',ref:'a1',kind:other.role});
  await visit('/cart',303,customer,{action:'repeatPurchase',ref:'a1',kind:u.role});
  await visit('/history/confirm',303,admin,decide('order',other));
  await visit('/purchases?order=a1',404,customer);
  await visit('/purchases?order=a1',200,second);
  assert.doesNotMatch((await visit('/purchases',200,customer)).body,/Заказ № 1</);
  assert.match((await visit('/purchases',200,second)).body,/Заказ № 1</);
  await visit('/history/confirm',303,admin,decide('order'));
  await visit('/purchases?order=a1',404,second);
  assert.doesNotMatch((await visit('/purchases',200,customer)).body,/Заказ № 1</);
  assert.doesNotMatch((await visit('/history/review',200,admin)).body,/УТ-1/);
  await visit('/cart',403,second,{action:'repeatPurchase',ref:'a1',kind:other.role});
  const version=store.profiles.get('history/access/15').version;
  await visit('/history/access',303,admin,{uid:15,version,action:'revoke',stamp:stamp(u)});
  await visit('/purchases',303,customer);
  other.epoch++;
  await history.refresh();
  await visit('/purchases',303,second);
});
test('Проверка оставляет спорные заказы админу и пересчитывает историю в открытых сессиях',async t=>{
  const {history,visit,issue,u,other,admin}=await fixture(t);
  const buyer=await issue(u),owner=await issue(other);
  const data=history.probe(),a=data.orders[0];
  data.orders.push({...a,id:3,num:'УТ-3',ref:randomUUID(),phones:[u.phone,other.phone],shared:true},
    {...a,id:4,num:'УТ-4',ref:randomUUID(),primary:other.phone,phones:[other.phone]},
    {...a,id:5,num:'УТ-5',ref:randomUUID(),primary:null,phones:[]});
  await history.refresh();
  const review=async()=>(await visit('/history/review',200,admin)).body;
  const orders=async session=>(await visit('/purchases',200,session)).body;
  const queue=await review();
  assert.match(queue,/УТ-3/);
  assert.match(queue,/УТ-5/);
  assert.doesNotMatch(queue,/УТ-[124]/);
  assert.match(await orders(buyer),/Заказ № 1</);
  assert.match(await orders(owner),/Заказ № 4/);
  assert.doesNotMatch(await orders(buyer),/Заказ № [345]/);
  assert.doesNotMatch(await orders(owner),/Заказ № [1235]</);
  other.verified=[u.phone];
  await history.refresh();
  assert.match(await review(),/УТ-[12]/);
  for(const session of [buyer,owner])assert.doesNotMatch(await orders(session),/Заказ № [1235]</);
  const idx=history.current(),row=idx.byId.get('a3');
  await visit('/history/confirm',303,admin,{ref:row.ref,scope:'order',uid:u.id,action:'link',proof:idx.proof(row,'order',u)});
  assert.doesNotMatch(await review(),/УТ-3/);
  assert.match(await orders(buyer),/Заказ № 3/);
  assert.doesNotMatch(await orders(owner),/Заказ № 3/);
});
test('Статистика продаж открывается только главному менеджеру и админу, включая прямую ссылку и просмотр роли',async t=>{
  const {visit,admin}=await fixture(t);
  const path='/history/report';
  const login=await visit(path,200);
  assert.match(login.body,/только главному менеджеру и администратору/);
  assert.doesNotMatch(login.body,/Оборот за всё время/);
  const link='href="'+path+'"';
  async function check(session,allowed,staff,isAdmin=false){
    const page=await visit(path,allowed?200:403,session);
    assert.equal(page.body.includes('Оборот за всё время'),allowed);
    await visit(path+'?from=2024-03-01&to=2024-03-02&unassigned=1',allowed?200:403,session);
    assert.equal((await visit('/account',200,session)).body.includes(link),allowed);
    if(!isAdmin){
      for(const url of ['/state','/cjm','/history/review','/history/a1/compare'])await visit(url,403,session);
    }
    if(staff){
      const detail=(await visit('/orders/100',200,session)).body;
      assert.equal(detail.includes('Сверка с 1С'),isAdmin);
      const archive=(await visit('/history/a1',200,session)).body;
      assert.equal(archive.includes('Связан по телефону'),isAdmin);
      assert.equal(archive.includes('Связанные документы'),isAdmin);
      for(const source of ['archive','site','all']){
        const orders=(await visit('/history?source='+source,200,session)).body;
        assert.equal(orders.includes(link),allowed);
        assert.match(orders,/\/orders\/100[\s\S]*\/history\/a1/);
        assert.doesNotMatch(orders,/Источник заказов|Архив 1С|Сайт ·|name="source"|\/history\?source/);
      }
      const profile=(await visit('/history/u15',200,session)).body;
      assert.match(profile,/href="\/clients">← К клиентам/);
      assert.match(profile,/href="\/manager\/v2-orders\/new\?subject=u15"/);
      assert.doesNotMatch(profile,/Архив 1С|Сайт ·/);
    }
    await visit(path,403,session,{action:'test'});
  }
  await check(admin,true,true,true);
  const adminLogin=await visit('/login',303,null,{phone:'root',password:'test',resume:path});
  assert.equal(adminLogin.to,path);
  for(const role of ['manager','lead','breeder','owner','applicant']){
    const created=await visit('/roles',200,admin,{role,version:'none',action:'issue'});
    const password=issuedPassword(created.body);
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
  await check(await visit(restored.to,200,restored),true,true,true);
});
test('Приватная проверка проходит без выдачи паролей, записей на диск и раскрытия данных',async t=>{
  const ctx=await fixture(t);
  const result=await require('../historyProbe.cts').check(ctx);
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.ok(result.clients.matched100&&result.clients.unique&&result.clients.manager&&result.clients.lead);
  assert.deepEqual(result.clients.prior,{automatic:2,review:0,reviewGroups:0,siteProfiles:1,matched:1,orders:2,
    earlierProfiles:1,earlier:2,registeredEarlier:1,guestEarlier:0,private:true,consistent:true,
    byNumber:true,staff:true,shopper:true});
  assert.deepEqual(result.reportAccess,{admin:200,lead:200,manager:403,owner:403,breeder:403,applicant:403});
  assert.doesNotMatch(JSON.stringify(result),/УТ-1|790000|Тест|privileged|Корм/);
  assert.equal(ctx.store.profiles.get(require('../history.cts').key),null);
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
  assert.match((await visit('/history/a1/compare',200,admin)).body,/уточнить привязку к кабинету/);
  assert.match((await visit('/history/a1/compare',200,admin,{q:u.phone})).body,/Клиент с кабинетом/);
  const guestCard=async()=>(await visit('/history/u61',200,admin)).body;
  const orderLink='/manager/v2-orders/new?subject=u61';
  assert.doesNotMatch(await guestCard(),/Выдать пароль|\?subject=u61/);
  const contact={subject:'c407',profileSubject:'u61',phone:guest.phone,guest:true};
  ctx.desk.buyers.client=async key=>key==='u61'?contact:null;
  assert.ok((await guestCard()).includes(orderLink));
  contact.pending=true;
  assert.ok(!(await guestCard()).includes(orderLink));
  contact.pending=false;
  contact.stopped=true;
  assert.ok(!(await guestCard()).includes(orderLink));
  ctx.desk.buyers.client=async subject=>subject==='u15'?{subject,...u}:null;
  await visit('/history/access',409,admin,{uid:61,role:'breeder',stamp:stamp(guest),action:'issue',version:'none'});
  const result=await require('../historyProbe.cts').check(ctx);
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.guestProtected,true);
  assert.equal(result.clients.prior.guestEarlier,1);
  assert.equal(result.clients.prior.private,true);
  assert.equal(result.clients.prior.shopper,true);
  assert.equal(result.manualSelection,true);
  assert.equal(result.staffOnly,1);
  assert.equal(store.profiles.get(require('../history.cts').key),null);
  const b={scope:'group',action:'link',ref:'a1',uid:61,proof:v.proof(v.byId.get('a1'),'group',guest)};
  await visit('/history/confirm',303,admin,b);
  await visit('/preview',303,admin,{action:'start',subject:'u61',role:'breeder'});
  const preview=await visit('/purchases',200,admin);
  assert.match(preview.body,/Заказ № 1</);
  assert.match(preview.body,/href="\/purchases\?order=a1#repeat"/);
  assert.match((await visit('/purchases?order=a1',200,preview)).body,/repeatPurchase/);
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

test('Старая форма поиска не ограничивает общую ленту, при переходе между страницами запрос сохраняется',async t=>{
  const {history,visit,admin}=await fixture(t);
  const {orders}=history.probe();
  for(let id=3;id<=31;id++)orders.push({...orders[0],id,num:'УТ-'+id,ref:randomUUID()});
  await history.refresh();
  const query={q:'Тест',page:1,source:'archive'};
  const first=(await visit('/search',200,admin,query)).body;
  assert.match(first,/Найдено · 32/);
  assert.match(first,/href="\/orders\/100"/);
  assert.match(first,/<button (?=[^>]*name="page")(?=[^>]*value="2")[^>]*>Далее/);
  assert.match(first,/<input (?=[^>]*name="q")(?=[^>]*value="Тест")[^>]*>/);
  assert.doesNotMatch(first,/name="source"|\/history\?source=/);
  const second=(await visit('/search',200,admin,{...query,page:2,source:'site'})).body;
  assert.match(second,/Найдено · 32/);
  assert.match(second,/href="\/history\/a1"/);
  assert.doesNotMatch(second,/href="\/orders\/100"|name="source"/);
});

test('История доступна без права создания заказа при изменении связи профиля с контактом',async t=>{
  const {desk,visit,admin,u}=await fixture(t);
  const link='/manager/v2-orders/new?subject=u15';
  const card=async()=>(await visit('/history/u15',200,admin)).body;
  assert.ok((await card()).includes(link));
  assert.match((await visit(link,200,admin)).body,/Новый заказ/);
  for(const buyer of [null,{subject:'u15',pending:true},{subject:'u15',stopped:true},{subject:'u15',phone:'+79000000009'},
      {subject:'c42',profileSubject:'u16'},{subject:'c42'}]){
    desk.buyers.client=async()=>buyer&&{phone:u.phone,...buyer};
    const body=await card();
    assert.match(body,/История клиента/);
    assert.ok(!body.includes(link));
  }
  desk.buyers.client=async()=>({subject:'c42',profileSubject:'u15',phone:u.phone});
  assert.ok((await card()).includes(link));
  desk.buyers.client=async()=>{throw Error('unavailable')};
  assert.ok(!(await card()).includes(link));
});

test('Клиенты · все профили, поиск по номеру, права и доступный переход к созданию',async t=>{
  const {visit,admin,enter,issue,u,desk}=await fixture(t);
  assert.match((await visit('/clients',200)).body,/name="resume" value="\/clients"/);
  const shopper=await issue(u);
  await visit('/clients',403,shopper);
  await visit('/clients',403,shopper,{q:'100'});
  for(const role of ['manager','lead','admin']){
    const grant=role!=='admin'&&await visit('/roles',200,admin,{role,action:'issue',version:'none'});
    const s=grant?await enter('shadow.'+role,issuedPassword(grant.body)):admin;
    const listing=(await visit('/clients',200,s)).body;
    assert.match(listing,/aria-current="page" data-section="clients"/);
    assert.match(listing,/href="\/history\/u17"/);
    assert.doesNotMatch(listing,/subject=u17/);
    assert.match(listing,/subject=u15/);
    for(const q of ['№ 100','100','+79000000001']){
      const html=(await visit('/clients',200,s,{q})).body;
      assert.match(html,/href="\/history\/u15"/);
      assert.doesNotMatch(html,/href="\/history\/u17"|manager_note|privileged/);
    }
    await visit('/clients',403,s,{token:'bad',q:'100'});
    await visit('/clients',422,s,{page:'0'});
    await visit('/clients',422,s,{q:'A'.repeat(121)});
  }
  desk.buyers.orderCards=async()=>[{subject:'u15',phone:'+79000000099'}];
  assert.doesNotMatch((await visit('/clients',200,admin)).body,/subject=u15/);
});

test('Самостоятельный контакт доступен сотрудникам и не добавляет заказы к профилю по совпадению телефона',async t=>{
  const {visit,history,admin,u,issue,desk}=await fixture(t);
  const raw=history.probe(),first=raw.orders[0],phone='+79000000030';
  const contact={phone,name:'Самостоятельный',id:31,disposition:'customer'};
  raw.contacts.push(contact,{...contact,id:32,phone:u.phone},{...contact,id:33,suspect:true,phone:'+79000000031'});
  raw.orders.push({...first,id:51,ref:randomUUID(),primary:phone,phones:[phone],num:'УТ-51'},
    {...first,id:52,ref:randomUUID(),primary:null,shared:true,phones:[phone,u.phone],num:'УТ-52'});
  await history.refresh();
  desk.buyers.client=async key=>key==='c31'?{subject:key,phone,guest:true}:null;
  const customer=await issue(u);
  const listing=(await visit('/clients',200,admin,{q:'№ УТ-51'})).body;
  assert.match(listing,/href="\/history\/c31"/);
  assert.doesNotMatch(listing,/history\/u15/);
  const page=(await visit('/history/c31',200,admin)).body;
  assert.match(page,/№ 51<\/a>/);
  assert.match(page,/new\?subject=c31">Создать заказ для клиента/);
  assert.doesNotMatch(page,/№ 52<\/a>|УТ-52|name="uid"|Посмотреть кабинет|Выдать пароль/);
  await visit('/history/c32',404,admin);
  await visit('/history/c33',404,admin);
  await visit('/history/c31',403,customer);
  assert.doesNotMatch((await visit('/purchases',200,customer)).body,/Заказ № 51|Заказ № 52/);
});

test('Повтор без проведённых покупок сохраняет состав без цен и перепроверяет связь',async t=>{
  const {history,store,desk,visit,admin,enter,u}=await fixture(t);
  const raw=history.probe(),phone='+79000000030',subject='c31',name='Покупатель без кабинета';
  const card={subject,phone,name,guest:true,pending:true};
  const original={...raw.orders[0],id:51,ref:randomUUID(),date:'2026-02-01T10:00:00Z',name,
    num:'00УТ-017007',posted:false,primary:phone,phones:[phone]};
  original.lines=[...original.lines,{...original.lines[0],pack:2,qty:2}];
  raw.contacts.push({phone,name,id:31,disposition:'customer'});
  raw.orders.push(original,{...original,id:52,ref:randomUUID(),shared:true,phones:[phone,u.phone],num:'УТ-52'});
  await history.refresh();
  const service=desk.buyers;
  service.client=async key=>key===subject?card:key==='u15'?{subject:key,...u}:null;
  service.resolveBuyer=async key=>key===subject?{subject,pending:card.pending,buyer:{name,phone:card.phone}}:null;
  const access=await visit('/roles',200,admin,{role:'manager',version:'none',action:'issue'});
  const manager=await enter('shadow.manager',issuedPassword(access.body));
  const path='/manager/v2-orders/new',link=path+'?repeat=a51&subject='+subject;
  for(const s of [manager,admin]){
    const page=(await visit('/history/a51',200,s)).body;
    assert.match(page,/href="\/history\/c31">История клиента/);
    assert.match(page,/new\?repeat=a51&amp;subject=c31">Повторить заказ/);
    assert.doesNotMatch(page,/Найти клиента|Выберите покупателя только/);
  }
  assert.match((await visit('/account',200,admin)).body,/new\?repeat=a51&amp;subject=c31/);
  const ambiguous=(await visit('/history/a52',200,manager)).body;
  assert.match(ambiguous,/Найти клиента/);
  assert.doesNotMatch(ambiguous,/new\?repeat=a52&amp;subject=c31/);
  await visit(link.replace('a51','a52'),404,manager);
  await visit(link.replace('c31','u15'),404,manager);
  await visit(link.replace('a51','a1'),404,manager);
  card.stopped=true;
  await visit(link,404,manager);
  delete card.stopped;
  const opened=(await visit(link,200,manager)).body;
  assert.match(opened,/Повтор заказа .*№ 17007/);
  assert.match(opened,/data-client="[^"]*&quot;subject&quot;:&quot;c31&quot;/);
  assert.match(opened,/data-lines="[^"]*&quot;qty&quot;:3/);
  const fields=page=>({key:page.match(/name="key" value="([\w-]+)"/)[1],subject,
    lines:JSON.stringify([{id:25,sku:'25',qty:3}]),phone:'',name,kennel_names:''});
  const b=fields(opened);
  for(const altered of [{subject:'new'},{subject:'u15'},{repeat_id:'a52'}])
    await visit(path,409,manager,{...b,...altered});
  card.phone='+79000000032';
  await visit(path,409,manager,b);
  await visit(link,404,manager);
  card.phone=phone;
  card.pending=false;
  await visit(path,409,manager,b);
  card.pending=true;
  const saved=JSON.parse((await visit(path,200,manager,b)).body);
  assert.equal(saved.url,'/manager/v2-orders/'+b.key);
  const record=store.trial(b.key);
  assert.equal(record.draft,true);
  assert.equal(record.buyerSubject,subject);
  assert.equal(record.phone,phone);
  assert.equal(record.buyer,name);
  assert.equal(record.items[0].qty,3);
  assert.equal(record.items[0].price,undefined);
  assert.equal(history.current().byId.get('a51').uid,null);
  const obsolete=fields((await visit(link,200,manager)).body);
  const index=history.current(),e=index.byId.get('a51');
  await visit('/history/confirm',303,admin,{scope:'order',action:'separate',ref:e.ref,proof:index.proof(e,'order')});
  await visit(path,409,manager,obsolete);
  await visit(link,404,manager);
  assert.ok(!store.trial(obsolete.key));
  assert.match((await visit('/history/a51',200,manager)).body,/Найти клиента/);
});

test('Контроль платной доставки требует совпадения документа и итога с доставкой',async t=>{
  const {store,snapshot,history}=await fixture(t),index=history.current();
  const row=index.byId.get('100').row,ref=randomUUID();
  Object.assign(row.order.details,{method:'courier',delivery_price:350});
  row.related.ut={ref};
  row.ut={ref,posted:true,totalCents:35100};
  const check=async()=> (await require('../historyProbe.cts').orderCards(index,{store,catalog:()=>snapshot})).delivery;
  assert.deepEqual(await check(),{checked:1,paid:1,provisional:0,postedWithSameTotal:1});
  row.ut.totalCents--;
  assert.equal((await check()).postedWithSameTotal,0);
  row.ut.totalCents++;
  row.ut.ref=randomUUID();
  assert.equal((await check()).postedWithSameTotal,0);
});
test('Одна карточка и одна сумма для покупателя и отдела, без служебных действий у покупателя',async t=>{
  const {store,snapshot,history,visit,admin,issue,u}=await fixture(t);
  const buyer=await issue(u),index=history.current();
  const check=await require('../historyProbe.cts').orderCards(index,{store,catalog:()=>snapshot});
  assert.deepEqual(check,{cards:3,unique:3,documentReview:0,repeat:2,editable:0,paymentChanges:0,customers:1,
    delivery:{checked:0,paid:0,provisional:0,postedWithSameTotal:0},
    buyerCards:3,breeder:3,owner:0,lines:2,photos:2,buyerPhotos:2,noImage:0,unmatched:0,links:2,buyerLinks:2,buyerStats:0,withNotes:1,withDeliveryNotes:1,named:0,adminOnly:true,diagnostics:0,mismatch:0,errors:0});
  const users=new Map(index.users);
  users.set(u.id,{...u,role:null});
  const both=await require('../historyProbe.cts').orderCards({...index,users},{store,catalog:()=>snapshot});
  assert.equal(both.owner,3);
  assert.equal(both.breeder,3);
  assert.equal(both.buyerCards,3);
  assert.equal(both.mismatch+both.diagnostics+both.errors,0);
  assert.equal(index.users.get(u.id).role,'breeder');
  for(const e of index.visible){
    const info=require('../staffOrder.mts').project(e,index);
    const staff=(await visit(info.path,200,admin)).body;
    const own=(await visit('/purchases?order='+e.ref,200,buyer)).body;
    for(const content of [staff,own]){
      assert.equal(content.match(/class="order-card"/g)?.length,1);
      assert.ok(content.includes('<h1>Заказ № '+info.number+'</h1>'));
      assert.ok(content.includes('Итого · '+require('../view.cts').helpers.rub(info.total)));
      assert.ok(content.includes('<dd>'+info.pay+'</dd>'));
      assert.doesNotMatch(content,/Архив 1С|Источник заказа|Изменить оплату|Изменить заказ/);
    }
    assert.doesNotMatch(own,/privileged|Менеджер 1С|Связать или разделить|data-tbank-copy/);
    if(e.origin==='archive')for(const [source,session] of [[staff,admin],[own,buyer]]){
      const links=Array.from(source.matchAll(/<a class="oc-product" href="([^"]+)">([\s\S]*?)<\/a>/g));
      assert.equal(links.length,1);
      assert.match(links[0][2],/<img [\s\S]*<strong>Сухой корм<\/strong>/);
      const page=await visit(links[0][1].replaceAll('&amp;','&'),200,session);
      assert.match(page.body,/dc-detail" data-product="25"/);
    }
  }
});
test('Фото привязано к фасовке. Чужая упаковка с тем же артикулом и товар без снимка сохраняют исходную цену',async t=>{
  const {store,history}=await fixture(t),index=history.current();
  const item=index.byId.get('a1').lines[0];
  for(const otherPack of [false,true]){
    const snapshot=build({readOnly:true,source:'test',expected:1,rows:[{
      id:25,sku:item.sku,name:item.name,pack:otherPack?'1 кг':'2 кг',linked:true,cents:81000,
      onec_ref:item.ref,onec_pack:otherPack?randomUUID():item.packRef,onec_units:1,
      image:otherPack?'https://trade.kotmatros.ru/wa-data/public/shop/products/10/11/12/images/13/13.970.jpg':null
    }]},'test',Date.now());
    const result=await require('../historyProbe.cts').orderCards(index,{store,catalog:()=>snapshot});
    assert.equal(result.photos+result.buyerPhotos+result.errors+result.mismatch,0);
    assert.equal(result.noImage,otherPack?0:2);
    assert.equal(result.unmatched,otherPack?2:0);
    assert.equal(result.links,otherPack?0:2);
    assert.equal(result.buyerLinks,otherPack?0:2);
    assert.equal(item.price,500);
  }
});

test('№ 30. Общий телефон двух профилей. Связь одного заказа, разделение и журнал решений',async t=>{
  const {store,history,u,other,visit,admin,issue}=await fixture(t);
  const breeder=await issue(u),owner=await issue(other);
  const shared='+79000000003';
  u.verified=[shared];
  other.verified=[shared];
  const data=history.probe();
  function add(id,phone,shared=false){
    data.orders.push({...data.orders[0],id,num:'УТ-'+id,ref:randomUUID(),primary:phone,phones:phone?[phone]:[],shared});
  }
  add(3,null);
  add(4,u.phone,true);
  add(5,shared);
  add(6,shared);
  data.orders.push({...data.orders[4],id:7}); // same document GUID
  await history.refresh();
  const list=async(filter,session=admin,status=200)=>(await visit('/history/review'+
    (filter?'?filter='+filter+'&page=1':''),status,session)).body;
  const queue=await list();
  assert.match(queue,/На проверке · 3/);
  assert.match(queue,/Несколько кандидатов · 1.*Один кандидат · 1.*Нет профиля · 1/);
  assert.deepEqual(queue.match(/УТ-\d/g),['УТ-6','УТ-4','УТ-3']);
  for(const [key,num] of [['many',6],['one',4],['none',3]]){
    assert.deepEqual((await list(key)).match(/УТ-\d/g),['УТ-'+num]);
    await list(key,owner,403);
  }
  const both=async status=>{
    for(const actor of [breeder,owner])await visit('/purchases?order=a6',status,actor);
  };
  await both(404);
  const compare=(await visit('/history/a6/compare',200,admin)).body;
  assert.match(compare,/Найдено несколько профилей/);
  for(const actor of [u,other])assert.match(compare,new RegExp('name="uid" value="'+actor.id+'"'));
  const decide=actor=>{
    const index=history.current(),entry=index.byId.get('a6');
    return {ref:entry.ref,scope:'order',action:actor?'link':'separate',uid:actor?.id||'',proof:index.proof(entry,'order',actor)};
  };
  const link=decide(u);
  await visit('/history/confirm',303,admin,link);
  await visit('/history/confirm',409,admin,link);
  await visit('/purchases?order=a6',200,breeder);
  await visit('/purchases?order=a6',404,owner);
  for(const actor of [breeder,owner])await visit('/purchases?order=a5',404,actor);
  assert.deepEqual((await list('many')).match(/УТ-\d/g),['УТ-5']);
  await visit('/history/confirm',303,admin,decide());
  await both(404);
  await visit('/history/confirm',409,admin,link);
  const {audit}=store.profiles.get(require('../history.cts').key);
  assert.deepEqual(audit.map(a=>[a.scope,a.before,a.uid]),[['order',null,u.id],['order',u.id,null]]);
  assert.ok(audit.every(a=>a.actor&&a.at&&a.target===history.current().byId.get('a6').id));
});

test('В отчёте ссылка «Без менеджера» сохраняет даты и ведёт к тем же заказам без дублей',async t=>{
  const {admin,history,visit}=await fixture(t);
  const data=history.probe();
  data.orders[0].manager='Менеджер';
  data.orders[0].managerRef=randomUUID();
  data.orders.push({...data.orders[1],id:3});
  await history.refresh();
  const url='/history/report?from=2024-03-02&to=2024-03-02';
  const page=(await visit(url,200,admin)).body;
  assert.match(page,/Всего · 2/);
  assert.match(page,/Оборот за период<\/h2><strong>1.000 ₽/);
  const link=page.match(/<a class="ll-h-missing" href="([^"]+)"[^>]*>1<\/a>/)[1].replaceAll('&amp;','&');
  assert.equal(link,url+'&unassigned=1#without');
  const orders=(await visit(link,200,admin)).body;
  assert.match(orders,/href="\/history\/a2"/);
  assert.doesNotMatch(orders,/href="\/(history\/a[13]|orders\/100)"/);
  for(const date of ['from=bad','from=2024-02-31&to=2024-03-01','from=2025-01-01&to=2024-01-01','unassigned=0','unassigned=1&unassigned=2'])
    await visit('/history/report?'+date,400,admin);
});

test('Сводка главного использует объединённую видимость V2 и одну строку при совпадении документа',async t=>{
  const {history,u}=await fixture(t);
  const base=history.current();
  const id=randomUUID();
  const row={id:101,user_id:u.id,kind:u.role,status:'confirmed',number:'KM-000101',checkout_key:id,
    total_cents:12345,fee_cents:0,created_at:'2024-03-02T08:00:00Z',doc_ref:base.byId.get('a1').order.ref,doc_number:'00УТ-000001',
    details:{version:2,kind:u.role,buyer_phone:u.phone,payment:'online',feeCents:0},
    lines:[{name:'Товар',unit:12345,qty:1}]};
  const staffIndex=require('../staffHistory.cts').merge(base,[row,row],r=>({...r,label:'Подтверждён',path:'/v2/orders/'+r.checkout_key}));
  const session={role:'lead',identity:{role:'lead'},token:'test'};
  const page=require('../historyView.cts').handle({history,staffIndex,session,post:false,
    path:'/history/report?from=2024-03-02&to=2024-03-02&unassigned=1',
    send:(status,body)=>{assert.equal(status,200);return body}});
  assert.match(page,/Оборот за период<\/h2><strong>623,45 ₽/);
  assert.match(page,/Без менеджера 1С · 2/);
  assert.equal(page.split('/v2/orders/'+id).length,2);
  assert.match(page,/href="\/history\/a2"/);
  assert.doesNotMatch(page,/href="\/(history\/a1|orders\/100)"|Сверка с 1С/);
});

test('Администратор сверяет похожие документы отдельно от подтверждения покупателя и может отменить решение',async t=>{
  const {store,history,visit,admin,u,issue}=await fixture(t);
  const {order,related}=store.get('100');
  store.page([{id:'100',events:[],related,order:{...order,total:500,created_at:'2024-03-02T11:00:00+03:00',
    items:[{sku:'25',name:'Сухой корм',qty:1,price:500}]}}]);
  store.publish({count:1,source:'test',readOnly:true},new Date().toISOString());
  const route='/history/review?filter=documents&page=1';
  const buyer=await issue(u);
  await visit(route,403,buyer);
  const inbox=async()=> (await visit(route,200,admin)).body;
  const fields=(body,action)=>{
    const form=body.match(/<form [^>]*action="\/history\/confirm"[^>]*>([\s\S]*?)<\/form>/)[1];
    return {...Object.fromEntries([...form.matchAll(/name="(\w+)" value="([^"]+)"/g)]
      .filter(m=>m[1]!=='action').map(m=>[m[1],m[2]])),action};
  };
  const queue=await inbox();
  assert.match(queue,/Совпало пар · 2/);
  assert.match(queue,/Это один заказ/);
  assert.match(queue,/Разные заказы/);
  assert.equal(history.current().forUser(u.id).length,3);
  const b=fields(queue,'merge');
  delete b.token;
  await visit('/history/confirm',403,buyer,b);
  assert.equal((await visit('/history/confirm',303,admin,b)).to,route);
  await visit('/history/confirm',409,admin,b);
  assert.equal(history.current().forUser(u.id).length,2);
  const reviewed=await inbox();
  assert.match(reviewed,/Отменить решение/);
  await visit('/history/confirm',303,admin,fields(reviewed,'undo'));
  assert.equal(history.current().forUser(u.id).length,3);
  assert.match(await inbox(),/Ожидают решения · 2/);
});
