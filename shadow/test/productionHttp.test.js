'use strict';
// Route production-shaped requests only over a disposable loopback listener.
const test=require('node:test');
const assert=require('node:assert/strict');
const {request}=require('node:http');
const {fixture}=require('./liveAccessFixture');
const {issuedPassword}=require('../probeFields.cts');
const {stamp}=require('../history.cts');
const {web}=require('../http.cts');
const {productionHost,rootHost}=require('../publicHost.mts');

async function setup(t,orders){
  const ctx=await fixture(t);
  const {store,history,access,liveAccess,snapshot}=ctx;
  const server=web({store,history,orders,access,liveAccess,publicHost:productionHost,desk:{},catalog:()=>snapshot,
    status:()=>({...store.status(),owner:true,matched:true,readOnly:true})});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();server.closeAllConnections()});
  async function call(path,status,{host=productionHost,headers={},fields,session,method=fields?'POST':'GET'}={}){
    const response=await new Promise((resolve,reject)=>{
      const req=request({hostname:'127.0.0.1',port:server.address().port,method,path,headers:{
        host,'x-forwarded-proto':'https',origin:'https://'+host,cookie:session?.cookie||'',
        'content-type':'application/x-www-form-urlencoded',...headers
      }},resolve);
      req.on('error',reject);
      req.end(fields?new URLSearchParams({token:session?.token||'',...fields}).toString():undefined);
    });
    let body='';
    for await(const chunk of response.setEncoding('utf8'))body+=chunk;
    assert.equal(response.statusCode,status,method+' '+host+path);
    const set=response.headers['set-cookie']?.[0];
    return {body,to:response.headers.location,set,cookie:set?.split(';')[0]||session?.cookie,
      token:body.match(/name="token" value="([^"]+)"/)?.[1]};
  }
  async function login(phone){
    const session=await call('/login',303,{fields:{phone,password:'test',start:'account'}});
    assert.match(session.set,/^__Host-ll_v2=[\w-]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$/);
    return call('/account',200,{session});
  }
  return {ctx,call,login};
}

test('Основной домен принимает только HTTPS и не переадресует POST или служебные запросы',async t=>{
  const {call}=await setup(t);
  assert.equal(productionHost,'www.ligalap.ru');
  assert.equal(rootHost,'ligalap.ru');
  const path='/catalog?kind=breeder&q=%D0%90';
  for(const method of ['GET','HEAD']){
    const alias=await call(path,301,{host:rootHost,method});
    assert.equal(alias.to,'https://www.ligalap.ru'+path);
    assert.equal(alias.set,undefined);
  }
  await call('/login',403,{host:rootHost,fields:{}});
  await call('/login',403,{headers:{'x-forwarded-proto':'http'}});
  await call('/login',403,{headers:{'x-forwarded-host':'example.invalid'}});
  await call('/login',403,{headers:{origin:'https://'+rootHost},fields:{}});
  await call('//example.invalid',400,{host:rootHost});
  for(const host of ['ll-shadow-production.up.railway.app','www.ligalap.ru.example.invalid','localhost','127.0.0.1'])
    await call('/login',403,{host});
  for(const path of ['/ready','/cjm-summary','/cjm-evidence','/catalog-summary']){
    await call(path,403);
    await call(path,403,{host:rootHost});
    await call(path,403,{host:'ll-shadow.railway.internal:8080'});
  }
  await call('/login',200,{headers:{'x-forwarded-host':productionHost}});
  await call('/roles/manager',200);
});

test('Рабочие входы и просмотр администратором изолированы от выданных в Shadow паролей и сессий',async t=>{
  const {ctx,call,login}=await setup(t);
  const admin=await ctx.login('administrator');
  const role=await ctx.visit('/roles',200,admin,{action:'issue',role:'breeder',version:'none'});
  const individual=await ctx.visit('/history/access',200,admin,{
    uid:ctx.buyer.id,role:'breeder',action:'issue',version:'none',stamp:stamp(ctx.buyer)
  });
  for(const [phone,response] of [['shadow.breeder',role],['customer.15',individual]]){
    const password=issuedPassword(response.body);
    const trial=await ctx.login(phone,password);
    await call('/login',401,{fields:{phone,password}});
    await call('/account',403,{session:{cookie:trial.cookie.replace('ll_shadow=','__Host-ll_v2=')}});
  }
  const staff=await login('sales.rep');
  assert.match(staff.body,/data-home="manager"/);
  await call('/preview',403,{session:staff});
  const buyer=await login(ctx.buyer.phone);
  assert.match((await call('/purchases',200,{session:buyer})).body,/Заказ № 15/);
  const owner=await login('administrator');
  assert.doesNotMatch(owner.body,/Тестовые кабинеты|href="\/roles"/);
  for(const key of ['__Host-club','__Host-ll_shadow','ll_shadow'])
    await call('/account',403,{session:{cookie:owner.cookie.replace('__Host-ll_v2',key)}});
  await call('/roles',403,{session:owner});
  await call('/history/access',403,{session:owner,fields:{action:'issue'}});
  const client=await call('/history/u15',200,{session:owner});
  assert.doesNotMatch(client.body,/action="\/history\/access"/);
  const search=await call('/preview',200,{session:owner,fields:{action:'start',role:'breeder'}});
  assert.match(search.body,/Найдите клиента/);
  const matches=await call('/preview',200,{session:owner,fields:{action:'search',role:'breeder',q:ctx.buyer.phone}});
  assert.match(matches.body,/name="subject" value="u15"/);
  assert.doesNotMatch((await call('/preview',200,{session:owner,fields:{action:'search',role:'owner',q:ctx.buyer.phone}})).body,/value="u15"/);
  await call('/preview',303,{session:owner,fields:{action:'start',role:'breeder',subject:'u15'}});
  const view=await call('/account',200,{session:owner});
  assert.match(view.body,/ll-preview-bar/);
  await call('/preview',303,{session:view,fields:{action:'exit'}});
  assert.match((await call('/account',200,{session:view})).body,/data-home="admin"/);
});


test('Войти как · номер сайта, номер 1С и пара номеров ищут реальный кабинет в истории и V2',async t=>{
  const {merge}=require('../staffHistory.cts');
  const {randomUUID}=require('node:crypto');
  const seen=[];
  const {ctx,call,login}=await setup(t,{
    async staffHistory(scope,index){
      seen.push(scope);
      return merge(index,[{id:randomUUID(),number:'КМ-000121',doc_number:'УТ-0019839',doc_ref:randomUUID(),
        details:{buyer_phone:ctx.other.phone,kind:'breeder',street:'Скрытая улица'},user_id:ctx.other.id,
        kind:'breeder',lines:[],created_at:new Date(),status:'new'}],
        row=>({total_cents:100,path:'/v2/orders/'+row.id,label:'Создан'}));
    }
  });
  const session=await login('administrator');
  const old=ctx.store.get(15),guest=ctx.store.get(18);
  ctx.store.page([{id:'120',events:[],order:{...old.order,id:120},
    related:{...old.related,ut:{number:'00УТ-0019838'}}},
    {id:'18',events:[],order:guest.order,related:{...guest.related,ut:{number:'УТ-19837'}}}]);
  ctx.store.publish({count:2,readOnly:true,source:'test'},new Date().toISOString());
  const search=async(q,role='breeder',as=session)=>(await call('/preview',200,
    {session:as,fields:{action:'search',role,q}})).body;
  for(const [q,id] of [['120',15],['19838',15],['УТ-19838',15],['120 — 19838',15],
    ['121',16],['19839',16],['№ 121 — УТ-19839',16]]){
    const html=await search(q);
    assert.deepEqual([...html.matchAll(/name="subject" value="u(\d+)"/g)].map(m=>Number(m[1])),[id]);
    assert.doesNotMatch(html,/Скрытая улица|\+7900000001[56]/);
  }
  assert.doesNotMatch(await search('120 — 19839'),/name="subject"/);
  assert.doesNotMatch(await search('19837'),/name="subject"/);
  assert.match(await search('19837'),/Проверьте привязку покупателя/);
  assert.match(await search('19838','owner'),/по всем ролям/);
  assert.doesNotMatch(await search('19838','owner'),/name="subject"/);
  assert.doesNotMatch(await search('121','owner'),/name="subject"/);
  await call('/preview',303,{session,fields:{action:'start',role:'breeder',subject:'u15'}});
  const switched=await call('/account',200,{session});
  assert.match(await search('121','breeder',switched),/name="subject" value="u16"/);
  assert.ok(seen.every(s=>s.role==='admin'&&s.identity.id==='1'));
  assert.equal(ctx.history.current().visible.length,2);
});

test('Проверка платежа требует сеанса сотрудника и CSRF, возвращает к оплате в тот же заказ',async t=>{
  const calls=[];
  const {call,login,ctx}=await setup(t,{
    staffPayment:async({scope,key,body,valid,legacy})=>{
      assert.equal(valid(),true);
      calls.push([scope.role,key,body.action,legacy?.row?.id]);
      return 'Проверено';
    }
  });
  const manager=await login('sales.rep'),buyer=await login(ctx.buyer.phone);
  const path='/orders/15/payment',fields={action:'sync'};
  await call(path,403,{fields});
  await call(path,403,{session:buyer,fields});
  await call(path,403,{session:manager,fields:{...fields,token:'bad'}});
  await call('/orders/9999/payment',404,{session:manager,fields});
  assert.deepEqual(calls,[]);
  const first=await call(path,303,{session:manager,fields});
  assert.equal(first.to,'/orders/15#order-payment');
  await call(path,429,{session:manager,fields});
  const key=require('node:crypto').randomUUID();
  const lead=await login('team.lead');
  const second=await call('/v2/orders/'+key+'/payment',303,{session:lead,fields});
  assert.equal(second.to,'/v2/orders/'+key+'#order-payment');
  assert.deepEqual(calls,[['manager','15','sync','15'],['lead',key,'sync',undefined]]);
});

test('Войти как · запросы по оплате в ролях менеджера и главного сохраняют личность администратора',async t=>{
  const calls=[];
  const {call,login}=await setup(t,{
    staffPayment:async({scope,key,body,valid})=>{
      assert.equal(valid(),true);
      assert.equal(scope.admin.id,'1');
      assert.equal(scope.identity.owner.id,scope.admin.id);
      assert.equal(scope.identity.owner.epoch,scope.admin.epoch);
      assert.equal(scope.employee.id,scope.role==='manager'?'19':'20');
      calls.push([scope.role,key,body.action]);
      return 'Принято';
    }
  });
  const key=require('node:crypto').randomUUID();
  const admin=await login('administrator');
  let session=admin;
  for(const [role,path,fields] of [
    ['manager','/orders/15/payment',{action:'sync'}],
    ['lead','/v2/orders/'+key+'/payment',{action:'sms',recipient:'buyer',proof:'a'.repeat(64)}]
  ]){
    const employee=role==='manager'?'19':'20';
    const list=await call('/preview',200,{session,fields:{action:'start',role}});
    assert.match(list.body,/Выберите сотрудника/);
    await call('/preview',303,{session,fields:{action:'start',role,employee}});
    session=await call('/account',200,{session});
    await call(path,403,{session:admin,fields});
    const response=await call(path,303,{session,fields});
    assert.equal(response.to,path.slice(0,-8)+'#order-payment');
  }
  await call('/preview',303,{session,fields:{action:'start',role:'breeder',subject:'u15'}});
  const buyer=await call('/account',200,{session});
  await call('/orders/15/payment',403,{session:buyer,fields:{action:'sync'}});
  assert.deepEqual(calls,[['manager','15','sync'],['lead',key,'sms']]);
});

test('Войти как · обычная адресная книга, уведомления, питомник и избранное одного покупателя',async t=>{
  const {ctx,call,login}=await setup(t,{});
  const logs=[];
  t.mock.method(console,'info',line=>logs.push(line));
  const admin=await login('administrator');
  const select=(session,subject)=>call('/preview',303,{session,fields:{action:'start',role:'breeder',subject}});
  await select(admin,'u15');
  const session=await call('/account',200,{session:admin});
  const addresses='/profile/addresses',notifications='/profile/notifications';
  const {body}=await call(addresses,200,{session});
  assert.doesNotMatch(body,/Клиент их не увидит/);
  const addressVersion=body.match(/name="addressVersion" value="([^"]+)"/)[1];
  await call(addresses,303,{session,fields:{action:'address-create',addressVersion,label:'Студия',city:'Москва',street:'Мира, 12'}});
  const mail=await call(notifications,200,{session});
  const revision=mail.body.match(/name="revision" value="([^"]+)"/)[1];
  await call(notifications,303,{session,fields:{action:'notification-email',revision,email:'mail@example.invalid'}});
  await call('/profile',303,{session,fields:{action:'save',name:'Северный ветер'}});
  await call('/profile',303,{session,fields:{action:'favorite',id:'11',favoriteState:'1'}});
  const direct=await login(ctx.buyer.phone);
  assert.match((await call(addresses,200,{session:direct})).body,/Студия/);
  assert.match((await call(notifications,200,{session:direct})).body,/mail@example.invalid/);
  const saved=ctx.store.profiles.get('personal/live/15/breeder').data;
  assert.equal(saved.name,'Северный ветер');
  assert.deepEqual(saved.favorites,[11]);
  assert.ok(logs.some(line=>line.includes('"admin":"1"')&&line.includes('"customer":"u15"')&&line.includes('address-create')));
  assert.doesNotMatch(logs.join(' '),/Студия|Мира|mail@|Северный|7900000/);
  await select(session,'u16');
  await call('/profile',403,{session,fields:{action:'save',name:'Старая форма'}});
  const other=await call('/account',200,{session});
  assert.doesNotMatch((await call(addresses,200,{session:other})).body,/Студия/);
  assert.doesNotMatch((await call(notifications,200,{session:other})).body,/mail@example.invalid/);
  ctx.identities.delete(ctx.other.phone);
  await call('/profile',409,{session:other,fields:{action:'save',name:'Отозван доступ'}});
  await call('/preview',303,{session:other,fields:{action:'exit'}});
  assert.match((await call('/account',200,{session:other})).body,/data-home="admin"/);
});
