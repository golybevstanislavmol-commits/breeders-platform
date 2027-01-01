'use strict';
const {issuedPassword}=require('../probeFields.cts');
// Only loopback HTTP, synthetic customers and a private, disposable SQLite file.
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {openStore}=require('../store.cts');
const {build}=require('../catalog.cts');
const {web}=require('../http.cts');

async function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'ll-saved-cart-')),file=join(dir,'mirror.sqlite');
  const secret=randomBytes(32).toString('base64url');
  const rows=[11,12].map(id=>({id,sku:'S-'+id,name:'Корм '+id,brand:'Тест',pack:'1 кг',cents:10500,
    linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1}));
  const snapshot=build({source:'test',readOnly:true,expected:rows.length,rows},'test',Date.now());
  const admin={id:'1',epoch:'2'},access={
    login:async(name,password)=>name==='root'&&password==='test'?{...admin}:null,
    current:async user=>user.id===admin.id&&user.epoch===admin.epoch
  };
  const customers=[15,16].map(id=>({id,name:'Клиент '+id,role:'breeder',phone:'+790000000'+id,verified:[],epoch:4}));
  const identities=new Map(customers.map(u=>[u.phone,{id:String(u.id),role:u.role,live:true,customerId:u.id,
    epoch:String(u.epoch),staffEpoch:'2',version:'rev-'+u.id}]));
  const liveAccess={
    login:async(name,password)=>password==='test'&&identities.get(name)||null,
    current:async user=>[...identities.values()].some(u=>u.id===user.id&&u.version===user.version)
  };
  const desk={warehouses:[{id:'Варшавка',name:'Москва'}],options:async()=>({pickup:[]})};
  let server,store,origin;
  async function close(){
    if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()});
    store?.close();
    server=store=null;
  }
  t.after(async()=>{await close();rmSync(dir,{recursive:true,force:true})});
  async function restart(){
    const port=server?.address().port||0;
    await close();
    store=openStore(file,secret);
    const history=require('../historySync.cts').create(store,{},{
      load:async()=>({customers,orders:[],contacts:[],managers:[]}),direct:{refresh:async x=>x}});
    await history.refresh();
    assert.equal(history.state(),'ready');
    server=web({store,access,liveAccess,history,desk,catalog:()=>snapshot,status:()=>store.status()});
    await new Promise(resolve=>server.listen(port,'127.0.0.1',resolve));
    origin='http://127.0.0.1:'+server.address().port;
  }
  await restart();
  async function visit(path,expected,session,fields,headers={}){
    const response=await fetch(origin+path,{redirect:'manual',headers:{origin,connection:'close',cookie:session?.cookie||'',...headers},
      ...(fields&&{method:'POST',body:new URLSearchParams({token:session?.token||'',...fields})})});
    const body=await response.text();
    assert.equal(response.status,expected,path);
    return {body,cookie:response.headers.get('set-cookie')?.split(';')[0]||session?.cookie,
      token:body.match(/name="token" value="([^"]+)"/)?.[1],to:response.headers.get('location')};
  }
  async function login(phone,password='test'){
    const session=await visit('/login',303,null,{phone,password});
    return visit('/account',200,session);
  }
  async function issue(root,role,version='none'){
    const {body}=await visit('/roles',200,root,{role,action:'issue',version});
    const password=issuedPassword(body);
    return ()=>login('shadow.'+role,password);
  }
  const add=(session,kind,id=11)=>visit('/cart/add',303,session,{kind,id});
  async function check(session,expected){
    const {body}=await visit('/cart',200,session);
    const lines=[...body.matchAll(/id="line-(\d+)"[\s\S]*?name="qty"[^>]*value="(\d+)"/g)];
    assert.deepEqual(Object.fromEntries(lines.map(([,id,qty])=>[id,Number(qty)])),expected);
    if(!lines.length)assert.match(body,/Корзина пуста/);
  }
  return {restart,visit,login,issue,add,check,admin,customers,snapshot,desk,file,version:role=>store.profiles.get(role).version};
}

test('Обновление карточки соблюдает права, не принимает подменённые формы и возвращает ошибки без изменения корзины',async t=>{
  const {login,issue,visit,check}=await fixture(t);
  const root=await login('root'),owner=await (await issue(root,'owner'))();
  const headers={'x-ll-catalog':'action'},fields={id:11,kind:'owner'};
  await visit('/cart/add',403,owner,{...fields,token:'old'},headers);
  await visit('/cart/add',403,owner,{...fields,kind:'breeder'},headers);
  await visit('/cart/add',400,root,fields,headers);
  await visit('/profile',400,owner,{action:'favorite',id:11},headers);
  await visit('/profile',400,owner,{action:'save',name:'Тест'},headers);
  await check(owner,{});
  const added=await visit('/cart/add',200,owner,fields,headers);
  assert.equal(added.to,null);
  assert.match(added.body,/data-dc-fragment="action"/);
  assert.doesNotMatch(added.body,/<header|dc-grid|dc-gallery/);
  await visit('/cart',400,owner,{...fields,action:'remove'},headers);
  const conflict=await visit('/cart',409,owner,{...fields,action:'more',qty:2},headers);
  assert.match(conflict.body,/Количество изменилось/);
  await check(owner,{11:1});
});

test('Корзины владельца и заводчика раздельны и сохраняются после выхода и перезапуска',async t=>{
  const {restart,visit,login,issue,add,check}=await fixture(t);
  const root=await login('root'),owner=await issue(root,'owner'),breeder=await issue(root,'breeder');
  const a=await owner(),b=await breeder();
  await add(a,'owner');
  await add(b,'breeder',12);
  await visit('/cart',303,b,{action:'save',kind:'breeder',id:12,qty:3});
  await visit('/profile',303,b,{action:'favorite',favoriteState:'1',id:12});
  await visit('/logout',303,a,{});
  await check(await owner(),{11:1});
  await restart();
  await check(await owner(),{11:1});
  const restored=await breeder();
  assert.match(restored.body,/<sup [^>]*class="ll-cart-count">3<\/sup>/);
  await check(restored,{12:3});
  assert.match((await visit('/catalog',200,restored)).body,/value="favorite" aria-pressed="true"/);
});

test('«Войти как» без выдачи паролей сохраняет корзины и избранное обеих ролей отдельно в каждом браузере',async t=>{
  const {restart,visit,login,add,check,file}=await fixture(t);
  function keys(){
    const db=new DatabaseSync(file,{readOnly:true});
    try{
      return db.prepare('SELECT name FROM shadow_profiles ORDER BY name').all().map(row=>row.name);
    }finally{db.close()}
  }
  async function enter(session,role){
    await visit('/preview',303,session,{action:'start',role});
    return visit('/account',200,session);
  }
  async function fill(session,role,id,favorite){
    const active=await enter(session,role);
    await check(active,{});
    await add(active,role,id);
    await visit('/profile',303,active,{action:'favorite',favoriteState:'1',id:favorite});
    return active;
  }
  async function verify(session,cart,favorite){
    await check(session,cart);
    const {body}=await visit('/favorites',200,session);
    const ids=[...body.matchAll(/data-product="(\d+)"/g)];
    assert.deepEqual(ids.map(match=>Number(match[1])),[favorite]);
  }
  const other=await fill(await login('root'),'breeder',12,11);
  const otherKeys=keys();
  const first=await fill(await login('root'),'owner',12,11);
  const active=await fill(first,'breeder',11,12);
  await add(active,'breeder',11);
  await restart();
  await verify(active,{11:2},12);
  await verify(other,{12:1},11);
  const owner=await enter(active,'owner');
  await verify(owner,{12:1},11);
  assert.equal(otherKeys.length,2);
  assert.equal(keys().length,6);
  await visit('/logout',303,owner,{});
  assert.deepEqual(keys(),otherKeys);
  await restart();
  await visit('/cart',403,owner);
  await verify(other,{12:1},11);
  await visit('/logout',303,other,{});
  assert.deepEqual(keys(),[]);
});

test('Новый пароль тестовой роли и смена администратора не дают доступ к прежней корзине',async t=>{
  const {login,issue,add,check,admin,version,visit}=await fixture(t);
  const root=await login('root'),original=await issue(root,'owner'),first=await original();
  await add(first,'owner');
  const renewed=await issue(root,'owner',version('owner')),second=await renewed();
  await visit('/cart',403,first);
  await check(second,{});
  await add(second,'owner',12);
  admin.id='2';
  const next=await issue(await login('root'),'owner');
  await check(await next(),{});
});

test('После восстановления корзины покупатель подтверждает изменение цены один раз',async t=>{
  const {restart,visit,login,issue,add,snapshot}=await fixture(t);
  const owner=await issue(await login('root'),'owner');
  await add(await owner(),'owner');
  snapshot.products.find(p=>p.id===11).owner+=100;
  await restart();
  const current=await owner();
  const {body}=await visit('/checkout',409,current);
  assert.match(body,/Принять новые цены/);
  const review=body.match(/name="review" value="([^"]+)"/)[1];
  await visit('/cart',303,current,{kind:'owner',action:'accept',review});
  await visit('/checkout',200,await owner());
});

test('Повтор №100 сохраняет фасовку 34100028 без цены между сеансами и перезапусками',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ll-saved-repeat-')),file=join(dir,'cart.sqlite');
  const secret=randomBytes(32).toString('base64url');
  let store,attach;
  t.after(()=>{store?.close();rmSync(dir,{recursive:true,force:true})});
  function restart(){
    store?.close();
    store=openStore(file,secret);
    attach=require('../savedCart.mts').create(store.profiles);
  }
  const regular={id:11,sku:'S-11',name:'Корм',brand:'Тест',pack:'1 кг',cents:10500,
    linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1};
  const bag={id:13,sku:'34100028',name:'Корм для кошек',brand:'BOWL WOW',pack:'17 кг',
    linked:true,active:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1};
  const catalog=({rows,excluded=[]})=>build({source:'test',readOnly:true,expected:rows.length,rows,excluded},'test',Date.now());
  for(const role of ['owner','breeder']){
    restart();
    let snapshot=catalog({rows:[regular],excluded:[{...bag,unpriced:true}]});
    const key='personal/'+role;
    const account=()=>({role,identity:{version:'v1'},profile:{role,token:randomUUID()}});
    const first=account(),second=account();
    const visit=(user,fields,path='/cart')=>require('../shop.cts').handle({
      session:user.profile,role,kind:role,storage:attach(user,key),snapshot,current:()=>true,
      path,post:!!fields,b:fields&&{token:user.profile.token,kind:role,...fields},
      checkout:{place:()=>assert.fail('До назначения цены не запускаем платное оформление')},
      send:(status,body)=>({status,body}),redirect:location=>({status:303,location})});
    await visit(second);
    first.profile.purchases=[{mirrored:true,origin:'site',ref:'100',number:100,reorder:[
      {p:snapshot.products[0],name:regular.name,qty:1},
      {p:{id:bag.id,sku:bag.sku,pack:bag.pack,name:bag.name,brand:bag.brand,manualPrice:true},name:bag.name,qty:2}
    ]}];
    assert.equal((await visit(first,{action:'repeatPurchase',ref:'100'})).location,'/cart');
    const verify=async user=>{
      const {body}=await visit(user);
      assert.ok(!body.includes(bag.onec_ref));
      const {lines}=user.profile.shop;
      assert.equal(lines.get(11).unit,regular.cents);
      const row=lines.get(13);
      assert.equal(row?.sku,bag.sku);
      assert.equal(row.identity,[bag.onec_ref,bag.onec_variant,bag.onec_pack,bag.onec_units].join('/'));
      assert.equal(row.qty,2);
      assert.equal(row.unit,null);
      assert.equal(row.manualPrice,true);
    };
    await verify(second);
    assert.equal((await visit(second,{action:'save',id:'13',qty:'2',unit:'1'})).status,400);
    assert.equal((await visit(second,{action:'save',id:'11',qty:'3'})).status,303);
    await verify(first);
    restart();
    const restored=account();
    await verify(restored);
    assert.equal(restored.profile.shop.lines.get(11).qty,3);
    assert.equal((await visit(restored,null,'/checkout')).status,200);
    const accept=async()=>{
      const review=(await visit(restored)).body.match(/name="review" value="([^"]+)"/)?.[1];
      assert.ok(review);
      assert.equal(restored.profile.shop.lines.get(13).unit,null);
      assert.equal((await visit(restored,{action:'accept',review})).status,303);
    };
    // Accepting another product's new price must leave this bag unpriced.
    const updated={...regular,cents:11000};
    snapshot=catalog({rows:[updated],excluded:[{...bag,unpriced:true}]});
    await accept();
    const other=account();
    await visit(other);
    assert.equal(other.profile.shop.lines.get(11).unit,updated.cents);
    assert.equal(other.profile.shop.lines.get(13).unit,null);
    assert.equal(other.profile.shop.lines.get(13).manualPrice,true);
    snapshot=catalog({rows:[updated,{...bag,cents:801700}]});
    await accept();
    restart();
    const confirmed=account();
    await visit(confirmed);
    const row=confirmed.profile.shop.lines.get(13);
    assert.equal(row.unit,801700);
    assert.ok(!row.manualPrice);
  }
});

test('Два сеанса суммируют добавления и видят удаление, в том числе после перезапуска',async t=>{
  const {restart,visit,login,issue,add,check}=await fixture(t);
  const owner=await issue(await login('root'),'owner');
  const a=await owner(),b=await owner();
  await Promise.all([add(a,'owner'),add(b,'owner')]);
  await check(a,{11:2});
  await check(b,{11:2});
  await visit('/cart',303,b,{kind:'owner',action:'remove',id:11});
  await check(a,{});
  await restart();
  await check(await owner(),{});
});

test('Изменение состава во втором сеансе отменяет подтверждение ранее открытой формы',async t=>{
  const {visit,login,issue,add,check}=await fixture(t);
  const breeder=await issue(await login('root'),'breeder');
  const a=await breeder(),b=await breeder();
  await add(a,'breeder');
  const review=async()=>{
    const {body}=await visit('/checkout',200,a);
    const key=body.match(/name="key" value="([^"]+)"/)[1];
    return {kind:'breeder',key,method:'delivery',city:'Москва',street:'Тестовая, 3',payment:'online'};
  };
  const old=await review();
  await add(b,'breeder',12);
  await visit('/checkout',409,a,old);
  await check(a,{11:1,12:1});
  assert.equal((await visit('/checkout',303,a,await review())).to,'/purchases');
  await check(b,{});
  await check(await breeder(),{});
});

test('Во время подтверждения состав защищён от правок из другого сеанса, после ошибки его можно менять',async t=>{
  const {visit,login,issue,add,check,desk}=await fixture(t);
  const owner=await issue(await login('root'),'owner');
  const a=await owner(),b=await owner();
  await add(a,'owner');
  desk.options=async()=>({pickup:[{point:'Пункт',city:'Москва',address:'Тестовая, 3'}]});
  const {body}=await visit('/checkout',200,a);
  const key=body.match(/name="key" value="([^"]+)"/)[1];
  let concurrent;
  desk.options=async()=>{
    concurrent=await visit('/cart/add',409,b,{kind:'owner',id:12});
    return {pickup:[]};
  };
  await visit('/checkout',409,a,{kind:'owner',key,payment:'qr_cash',method:'pickup',point:0});
  assert.match(concurrent.body,/Заказ уже оформляется/);
  await check(b,{11:1});
  await add(b,'owner',12);
  await check(a,{11:1,12:1});
});

test('Рабочий вход сохраняет корзину отдельно от другого покупателя и просмотра администратором',async t=>{
  const {restart,visit,login,customers,add,check}=await fixture(t);
  const [first,second]=customers;
  const buyer=await login(first.phone);
  await add(buyer,'breeder');
  await check(await login(second.phone),{});
  await restart();
  const root=await login('root');
  const preview=async(session,customer)=>{
    await visit('/preview',303,session,{action:'start',role:'breeder',subject:'u'+customer.id});
    return visit('/account',200,session);
  };
  const view=await preview(root,first);
  await check(view,{});
  await add(view,'breeder',12);
  await check(view,{12:1});
  const next=await preview(view,second);
  await check(next,{});
  await check(await preview(next,first),{});
  await check(await login(first.phone),{11:1});
  await check(await login(second.phone),{});
});

test('Приглашение и рабочий вход одного покупателя имеют независимые корзины',async t=>{
  const {visit,login,customers,add,check}=await fixture(t);
  const [buyer]=customers;
  const grant=await visit('/history/access',200,await login('root'),{action:'issue',version:'none',
    uid:buyer.id,role:buyer.role,stamp:require('../history.cts').stamp(buyer)});
  const password=issuedPassword(grant.body);
  const personal=()=>login('customer.'+buyer.id,password);
  await add(await personal(),'breeder');
  await check(await login(buyer.phone),{});
  await check(await personal(),{11:1});
});

test('Рабочий вход и «Войти как» после перезапуска сохраняют свои права и отдельные корзины',async t=>{
  const {login,customers,add,visit,restart,check}=await fixture(t);
  const direct=await login(customers[0].phone);
  await add(direct,'breeder',11);
  const admin=await login('root');
  await visit('/preview',303,admin,{action:'start',role:'breeder',subject:'u15'});
  const selected=await visit('/account',200,admin);
  await restart();
  await check(direct,{11:1});
  await visit('/roles',403,direct);
  const after=await visit('/account',200,selected);
  assert.match(after.body,/Клиент 15/);
  assert.doesNotMatch(after.body,/Клиент 16/);
  await check(after,{});
  await add(after,'breeder',12);
  await check(direct,{11:1});
  customers[0].phone='+79000000099';
  await restart();
  const expired=await visit('/account',409,after);
  assert.doesNotMatch(expired.body,/Клиент 15/);
  await visit('/preview',303,after,{action:'exit'});
  await visit('/roles',200,after);
});

test('Отзыв тестового доступа после перезапуска закрывает и ещё не открытые сеансы',async t=>{
  const {login,issue,visit,restart,version}=await fixture(t);
  const admin=await login('root');
  const account=await (await issue(admin,'owner'))();
  await restart();
  await visit('/roles',303,admin,{role:'owner',action:'revoke',version:version('owner')});
  await restart();
  await visit('/account',403,account);
  await visit('/account',200,admin);
});

test('Вернуть можно только свою удалённую фасовку, один раз и в том же количестве',async t=>{
  const {login,issue,visit,add,check}=await fixture(t);
  const owner=await issue(await login('root'),'owner'),a=await owner(),b=await owner();
  const headers={'X-LL-Cart':'update'},kind='owner';
  await add(a,kind,11);await add(a,kind,11);await add(a,kind,12);
  const remove=async id=>{
    const {body}=await visit('/cart',200,a,{kind,action:'remove',id,expected:id===11?2:1},headers);
    const marker=body.split('id="removed-'+id+'"')[1];
    const key=marker?.match(/name="key" value="([^"]+)"/)?.[1];
    assert.ok(key);
    return {kind,action:'undo',key,id};
  };
  const first=await remove(11),second=await remove(12);
  await check(a,{});
  await visit('/cart',403,a,{...first,token:'invalid'},headers);
  await visit('/cart',403,a,{...first,kind:'breeder'},headers);
  await visit('/cart',400,a,{...first,qty:100},headers);
  await visit('/cart',400,a,{...first,unit:1},headers);
  await visit('/cart',409,a,{...first,id:12},headers);
  await visit('/cart',409,b,first,headers);
  await check(b,{});
  await visit('/cart',200,a,second,headers);
  const result=await visit('/cart',200,a,first,headers);
  assert.deepEqual([...result.body.matchAll(/id="line-(\d+)"/g)].map(m=>m[1]),['11','12']);
  assert.doesNotMatch(result.body,/value="undo"/);
  await visit('/cart',409,a,first,headers);
  await check(a,{11:2,12:1});
  const again=await remove(11);
  await visit('/cart',409,a,first,headers);
  await add(b,kind,11);
  await visit('/cart',409,a,again,headers);
  await check(a,{11:1,12:1});
});

test('Удаление из каталога не показывает строку восстановления в корзине',async t=>{
  const {login,issue,visit,add}=await fixture(t);
  const a=await (await issue(await login('root'),'breeder'))();
  await add(a,'breeder');
  await visit('/cart',200,a,{kind:'breeder',id:11,qty:1,action:'less'},{'X-LL-Catalog':'action'});
  const result=await visit('/cart',200,a);
  assert.match(result.body,/Корзина пуста/);
  assert.doesNotMatch(result.body,/value="undo"/);
});
