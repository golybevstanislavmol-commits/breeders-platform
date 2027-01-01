'use strict';
const {issuedPassword}=require('../probeFields.cts');
const test=require('node:test');
const assert=require('node:assert/strict');
const {stamp}=require('../history.cts');
const {orderScope}=require('../liveAccess.cts');
const {fixture}=require('./liveAccessFixture');

test('Рабочие, личные и тестовые входы не делят профиль, историю, срок действия и полномочия',async t=>{
  const {store,buyer,other,visit,login,issue,scope,identities,logins}=await fixture(t);
  const admin=await login('administrator');
  await visit('/login',401,null,{phone:'shadow.admin',password:'test'});
  await visit('/login',401,null,{phone:'SHADOW.manager',password:'test'});
  await visit('/login',401,null,{phone:'customer.15',password:'test'});
  assert.deepEqual(logins,[]);
  const demo=await issue(admin,'breeder');
  const grant=await visit('/history/access',200,admin,{uid:buyer.id,role:buyer.role,action:'issue',version:'none',stamp:stamp(buyer)});
  const personal=await login('customer.15',issuedPassword(grant.body));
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
  assert.match((await visit('/application',200,applicant)).body,/Анкета не отправляется менеджеру[\s\S]*Сохранить черновик/);
  await visit('/application',303,applicant,{action:'submit',kind:'owner',pet:'dog',city:'Казань',breeds:'Колли'});
  for(const path of ['/application','/account']){
    const {body}=await visit(path,200,applicant);
    assert.match(body,/Черновик[\s\S]*Казань/);
    assert.doesNotMatch(body,/На рассмотрении|Анкета получена|Анкета у менеджера/);
  }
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
    assert.match(body,/<input(?=[^>]*type="text")(?=[^>]*name="phone")[^>]*data-phone="login"/);
    assert.match(body,/src="\/deskPhone.js\?v=\d+"/);
    assert.doesNotMatch(body,/<input(?=[^>]*name="phone")[^>]*readonly/i);
    assert.doesNotMatch(body,/тестов|shadow\.[a-z]+|тенев/i);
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
    assert.ok(input?.includes('value="'+fields.phone+'"')&&!/readonly/i.test(input));
    assert.ok(!body.includes(wrong));
    assert.doesNotMatch(body,/<input(?=[^>]*name="password")[^>]*value=/);
    for(const key of ['resume','catalog','role'])if(fields[key])
      assert.ok(body.includes('name="'+key+'" value="'+fields[key]+'"'));
    const fresh=await visit('/login',200);
    assert.doesNotMatch(fresh.body,/<input(?=[^>]*name="phone")[^>]*value=/);
  }
  const quoted=await visit('/login',401,null,{phone:'Пётр "А" & <Б>',password:wrong});
  assert.match(quoted.body,/value="Пётр &quot;А&quot; &amp; &lt;Б&gt;"/);
  access.login=async()=>{throw Error('database unavailable')};
  const unavailable=await visit('/login',503,null,{phone:'administrator',password:wrong});
  assert.match(unavailable.body,/name="phone"[^>]*value="administrator"/);
  assert.ok(!unavailable.body.includes(wrong));
});

test('Книга адресов и email привязаны к авторизованному клиенту. Возврат, правки и удаление',async t=>{
  const seed={city:'Москва',street:'Мира, 12',flat:'7',entrance:'1',floor:'3',intercom:'789К'};
  let imports=0;
  const {store,buyer,other,visit,login}=await fixture(t,{buyers:{personalAddresses:async(id,phone)=>{
    if(id!==15)return [];
    assert.equal(phone,buyer.phone);
    imports++;
    return [seed,{city:'',street:'Старый адрес, 5'}];
  }}});
  const original=store.get('15');
  const me=await login(buyer.phone),second=await login(other.phone);
  const addresses='/profile/addresses',notifications='/profile/notifications';
  const load=async s=>{
    const {body}=await visit(addresses,200,s);
    const addressVersion=body.match(/name="addressVersion" value="([^"]+)"/)[1];
    const id=body.match(/class="panel ll-address"[\s\S]*?name="id" value="([^"]+)"/)?.[1];
    return {body,addressVersion,id};
  };
  const contact=async s=>{
    const {body}=await visit(notifications,200,s);
    const revision=body.match(/name="revision" value="([^"]+)"/)[1];
    assert.doesNotMatch(body,/Мира, 12|Старый адрес|789К|name="addressVersion"/);
    return {body,revision};
  };
  await visit('/profile',200,me);
  const {revision}=await contact(me);
  assert.equal(imports,0);
  const {body,addressVersion,id}=await load(me);
  assert.match(body,/Мира, 12/);
  assert.match(body,/Уточните город/);
  assert.doesNotMatch(body,/789К/);
  const his=await load(second);
  assert.doesNotMatch(his.body,/Мира, 12|789К|Старый адрес/);
  const first={id,addressVersion,action:'address-edit'};
  await visit(addresses,422,second,{...first,addressVersion:his.addressVersion});
  await visit(addresses,422,second,{...first,addressVersion:his.addressVersion,action:'address-delete'});
  assert.match((await visit(addresses,200,me,first)).body,/789К/);
  await visit(addresses,422,me,{...seed,addressVersion,action:'address-create',street:' мира, 12 '});
  await visit(addresses,422,me,{...seed,addressVersion,action:'address-create',street:'Я'.repeat(201)});
  const created=await visit(addresses,303,me,{...seed,addressVersion,action:'address-create',flat:'11',label:'Офис',primary:'1'});
  assert.equal(created.to,addresses);
  await visit(addresses,422,me,{...first,action:'address-delete'});
  const next=await load(me);
  assert.match(next.body,/Офис<span>Основной/);
  // Forms already open before the split must still submit to the old endpoint.
  const legacy=await visit('/profile',303,me,{...seed,id:next.id,addressVersion:next.addressVersion,action:'address-save',flat:'22',intercom:''});
  assert.equal(legacy.to,addresses);
  const updated=await load(me);
  assert.match(updated.body,/кв\. \/ офис 22/);
  assert.doesNotMatch((await visit(addresses,200,me,{...first,id:updated.id,addressVersion:updated.addressVersion})).body,/789К/);
  const email={action:'notification-email',revision,email:'  Client+01@example.invalid '};
  const invalid=await visit(notifications,422,me,{...email,email:'a@b'});
  assert.match(invalid.body,/value="a@b"/);
  assert.doesNotMatch(invalid.body,/Мира, 12|Старый адрес|name="addressVersion"/);
  assert.equal((await visit(notifications,303,me,email)).to,notifications);
  const stale=await visit(notifications,409,me,{...email,email:'stale@example.invalid'});
  assert.match(stale.body,/Email изменился в другой вкладке/);
  assert.doesNotMatch((await contact(second)).body,/client\+01/);
  const again=await login(buyer.phone);
  let saved=await load(again);
  assert.doesNotMatch(saved.body,/client\+01@example.invalid/);
  const current=await contact(again);
  assert.match(current.body,/client\+01@example.invalid/);
  assert.equal(store.profiles.get('notifications/live/15').email_verified_at,null);
  assert.equal((await visit('/profile',303,again,{...email,email:'',revision:current.revision})).to,notifications);
  assert.doesNotMatch((await contact(me)).body,/client\+01/);
  for(let i=0;i<3;i++){
    const cmd={id:saved.id,addressVersion:saved.addressVersion};
    assert.match((await visit(addresses,200,again,{...cmd,action:'address-confirm'})).body,/Удалить адрес\?/);
    assert.equal((await visit(addresses,303,again,{...cmd,action:'address-delete'})).to,addresses);
    saved=await load(again);
  }
  assert.doesNotMatch((await load(me)).body,/client\+01|Мира, 12|Старый адрес|789К/);
  assert.equal(imports,1);
  assert.deepEqual(store.get('15'),original);
});

test('Разовый перенос виден покупателю и в его предпросмотре. Удаление окончательное',async t=>{
  const {store,buyer,other,history,visit,login,change}=await fixture(t,{buyers:{personalAddresses:async()=>[]}});
  const {backfill}=require('../addressImport.mts');
  const item={uid:buyer.id,source:'site',at:'2026-12-23',city:'Республика Адыгея (Адыгея), Майкоп',
    street:'Тульская улица, 66',flat:'33',entrance:'1',floor:'7',intercom:'7К'};
  store.withProfile=async(work,apply)=>{
    const result=await work({query:async()=>({rows:[item,{...item,entrance:''}]})});
    apply(result);
    return result;
  };
  const counts=await backfill(store,history);
  assert.equal(counts.unique,1);
  const preview=await change(await login('administrator'),'breeder','u15');
  const page=async s=>(await visit('/profile/addresses',200,s)).body;
  assert.match(await page(preview),/Тульская улица, 66/);
  assert.equal(store.profiles.get('personal/live/15/breeder'),null);
  assert.doesNotMatch(await page(await login(other.phone)),/Тульская|7К/);
  const direct=await login(buyer.phone);
  const body=await page(direct);
  assert.match(body,/Тульская улица, 66/);
  const {addresses,addressVersion}=store.profiles.get('personal/live/15/breeder').data;
  assert.equal(addresses.length,1);
  assert.equal(addresses[0].intercom,'7К');
  assert.equal(addresses[0].entrance,'1');
  assert.match(await page(await change(await login('administrator'),'breeder','u15')),/Тульская/);
  await visit('/profile',303,direct,{action:'address-delete',addressVersion,id:addresses[0].id});
  assert.equal(await backfill(store,history),undefined);
  assert.doesNotMatch(await page(await login(buyer.phone)),/Тульская/);
  assert.doesNotMatch(await page(await change(await login('administrator'),'breeder','u15')),/Тульская/);
});

test('При переносе сохраняются правки адреса и избранного, сделанные во время проверки профиля',async t=>{
  const {store,history,buyer,identities}=await fixture(t);
  const {backfill}=require('../addressImport.mts');
  const identity=identities.get(buyer.phone);
  const key='personal/live/15/breeder';
  const old={id:'primary',label:'Дом',note:'',city:'Москва',street:'Почтовая, 5',flat:'20',floor:'',entrance:'',intercom:''};
  store.profiles.set(key,{version:identity.version,data:{addresses:[old],favorites:[1]}});
  t.mock.method(require('../liveAccess.cts'),'lookup',async()=>{
    const latest=store.profiles.get(key);
    latest.data.favorites.push(2);
    Object.assign(latest.data.addresses[0],{label:'Квартира',note:'Вход справа',intercom:'10К'});
    store.profiles.set(key,latest);
    return {identity,user:buyer};
  });
  store.withProfile=async(work,apply)=>{
    const result=await work({query:async()=>({rows:[{...old,uid:buyer.id,source:'site',at:'2026-12-23',
      floor:'3',intercom:'8К'}]})});
    apply(result);
    return result;
  };
  assert.equal((await backfill(store,history)).saved,1);
  const {data}=store.profiles.get(key);
  assert.deepEqual(data.addresses,[{...old,label:'Квартира',note:'Вход справа',intercom:'10К',floor:'3'}]);
  assert.deepEqual(data.favorites,[1,2]);
});

test('Название из справочника только для заводчика. Сохранённое клиентом не затираем',async t=>{
  const {buyer,other,history,login,visit,change,identities}=await fixture(t);
  history.kennelsChanged([{target:'user',id:buyer.id,phone:buyer.phone,epoch:buyer.epoch,kennel:'Лунный свет'}]);
  const view=async user=>(await visit('/profile',200,user)).body;
  const me=await login(buyer.phone);
  assert.match(await view(me),/value="Лунный свет"/);
  assert.match(await view(await change(await login('administrator'),'breeder','u15')),/value="Лунный свет"/);
  await visit('/profile',303,me,{action:'save',name:'Своё название'});
  assert.match(await view(await login(buyer.phone)),/value="Своё название"/);
  Object.assign(other,{role:'owner',kennel:'Скрытое название'});
  identities.get(other.phone).role='owner';
  assert.doesNotMatch(await view(await login(other.phone)),/Скрытое название|Лунный свет/);
});
