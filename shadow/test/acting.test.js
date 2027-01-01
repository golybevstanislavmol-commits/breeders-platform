'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {web}=require('../http');
const {build}=require('../catalog');
const {openStore}=require('../store');
const roles=require('../roles');

async function setup(t){
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  const rows=[7,8].map(id=>({id:String(id),events:[],order:{id,user_id:id,status:'delivered',
    total:'101.50',details:{kind:'breeder'},items:[{product_id:11,sku:'S',name:'Пакет '+id,qty:1,price:101.5}]},
    related:{buyer:{id,name:'Имя <'+id+'>',phone:'+7900000000'+id,kennel:'Питомник '+id}}}));
  function publish(){
    store.page(rows);
    store.publish({count:2,source:'test',readOnly:true},new Date().toISOString());
  }
  publish();
  const snapshot=build({expected:1,source:'test',readOnly:true,rows:[{id:11,sku:'S',name:'Корм',brand:'Тест',
    cents:10900,pack:'10 кг',linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1}]},'test',Date.now());
  const warehouses=[{id:'Варшавка',name:'Москва'},{id:'СПБ',name:'Санкт-Петербург'}];
  const desk={warehouses,options:async()=>({warehouses,
    managers:[{id:1,name:'Менеджер',value:'1:0'}],pickup:[]}),stocks:async()=>new Map(),
    validate:async({items,orderWarehouse})=>({items,orderWarehouse,manager:{id:1,name:'Менеджер',revision:0}})};
  const auth={id:'25',epoch:'2'},creds={phone:'admin',password:'test'};
  const access={current:async user=>user.id===auth.id&&user.epoch===auth.epoch,
    login:async(phone,password)=>phone===creds.phone&&password===creds.password?{...auth}:null};
  const server=web({store,desk,access,catalog:()=>snapshot,
    status:()=>({...store.status(),training:false,owner:true,matched:true,readOnly:true})});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();server.closeAllConnections();store.close()});
  const origin='http://127.0.0.1:'+server.address().port;
  let cookie='';
  async function request(path,code=200,b,jar=cookie){
    const res=await fetch(origin+path,{headers:{cookie:jar,origin},redirect:'manual',
      ...(b&&{method:'POST',body:new URLSearchParams(b)})});
    const html=await res.text();
    assert.equal(res.status,code,path+' '+res.status);
    return {html,cookie:res.headers.get('set-cookie')?.split(';')[0],
      token:html.match(/name="token" value="([^"]+)"/)?.[1],to:res.headers.get('location')};
  }
  const login=await request('/login',303,{...creds,resume:'/preview',role:'admin'});
  assert.equal(login.to,'/preview');
  cookie=login.cookie;
  const {token}=await request('/account');
  return {store,creds,cookie,token,request,auth,access,rows,publish};
}

test('Только авторизованный администратор может выбрать и сменить активную роль',async t=>{
  const {store,request,token}=await setup(t);
  assert.match((await request('/preview',200,null,'')).html,/Вход администратора/);
  await request('/preview',403,{token,action:'start',role:'owner'},'');
  await request('/preview',403,{token:'bad',action:'start',role:'manager'});
  for(const role of ['admin','both','constructor',''])await request('/preview',400,{token,action:'start',role});
  const {html}=await request('/roles',200,{token,action:'issue',role:'manager',version:'none'});
  const password=html.match(/<label>Пароль<input value="([\w-]{43})"/)[1];
  const before=store.profiles.get('manager');
  const manager=await request('/login',303,{phone:'shadow.manager',password},'');
  const user=await request('/account',200,null,manager.cookie);
  assert.doesNotMatch(user.html,/ll-preview-roles|action="\/preview"/);
  await request('/preview',403,null,manager.cookie);
  await request('/preview',403,{token:user.token,action:'start',role:'lead'},manager.cookie);
  await request('/preview',403,{token:user.token,action:'exit'},manager.cookie);
  let current=token;
  for(const role of roles.names.filter(roles.loginName)){
    const start=await request('/preview',303,{token:current,action:'start',role});
    assert.equal(start.to,'/account');
    const view=await request(start.to);
    assert.ok(view.token&&view.token!==current);
    assert.match(view.html,/ll-preview-bar/);
    assert.ok(view.html.includes(roles.title(role)));
    await request('/preview',403,{token:current,action:'exit'});
    current=view.token;
    for(const path of ['/roles','/state','/cjm'])await request(path,403);
    for(const path of ['/applications','/profile','/cart/add','/application','/checkout','/orders/7/draft',
      '/manager/v2-orders/new','/roles']){
      if(!roles.allowed(role,path,true))await request(path,403,{token:current});
    }
    assert.doesNotMatch(view.html,/Только просмотр/);
    const form=await request('/manager/v2-orders',roles.manager(role)?200:403);
    if(roles.manager(role)){
      assert.match(form.html,/ll-preview-bar/);
      assert.match(form.html,/data-remember/);
      assert.doesNotMatch(form.html,/<select disabled[^>]*name="orderWarehouse"/);
      await request('/profile',303,{token:current,action:'save',orderWarehouse:'Варшавка',order_manager:'1:0'});
      assert.match((await request('/profile')).html,/value="Варшавка" selected/);
      const key=form.html.match(/name="key" value="([^"]+)"/)[1];
      const draft=await request('/manager/v2-orders/new',200,{token:current,key,subject:'new',kind:'breeder',
        phone:'+79000000009',name:'Новый покупатель',order_manager:'1:0',orderWarehouse:'Варшавка',
        method:'courier',city:'Москва',street:'Мира, 12',payment:'qr_cash',
        lines:JSON.stringify([{id:11,qty:1,sku:'S',price:109}])});
      assert.match(JSON.parse(draft.html).url,/^\/manager\/v2-orders\//);
      assert.ok(JSON.parse((await request('/manager/v2-orders/products?browse=1')).html).items.length);
    }
  }
  assert.equal((await request('/preview',303,{token:current,action:'exit'})).to,'/account');
  const back=await request('/account');
  assert.doesNotMatch(back.html,/ll-preview-bar/);
  assert.match(back.html,/ll-preview-roles/);
  assert.notEqual(back.token,token);
  await request('/roles');
  await request('/account',200,null,manager.cookie);
  assert.deepEqual(store.profiles.get('manager'),before);
  assert.deepEqual(store.trials().map(x=>x.reviewRole).sort(),['lead','manager']);
  assert.ok(store.trials().every(x=>!x.draft&&x.total===109&&!x.buyerSubject));
});

test('Обычные действия покупателя из зеркала, смена контакта закрывает доступ',async t=>{
  const {store,request,token,rows,publish}=await setup(t);
  const personal={name:'Посторонний профиль',favorites:[11],entries:[]};
  store.profiles.set('personal/breeder',{version:'fake',data:personal});
  const result=await request('/preview',200,{action:'search',q:'№ 7',token});
  assert.match(result.html,/value="u7"/);
  assert.match(result.html,/Имя &lt;7&gt;/);
  assert.doesNotMatch(result.html,/79000000007|value="u8"|<7>/);
  assert.match((await request('/orders/7')).html,/Посмотреть кабинет клиента/);
  await request('/preview',400,{action:'start',subject:'u7',role:'manager',token});
  assert.match((await request('/preview',200,{action:'start',subject:'u7',role:'owner',token})).html,/недоступен/);
  await request('/preview',303,{action:'start',subject:'u7',role:'breeder',token});
  const page=await request('/account');
  assert.match(page.html,/Питомник 7/);
  await request('/shop-city',303,{token:page.token,orderWarehouse:'СПБ',returnTo:'/catalog'});
  assert.match((await request('/catalog')).html,/<option value="СПБ" selected>Санкт-Петербург/);
  assert.match(page.html,/Заказ № 7/);
  assert.doesNotMatch(page.html,/Создан в Shadow|Посторонний|value="repeatPurchase"/);
  assert.match(page.html,/href="\/purchases\?order=7#repeat"/);
  const orders=await request('/purchases');
  assert.match(orders.html,/href="\/purchases\?order=7"/);
  const detail=await request('/purchases?order=7');
  assert.match(detail.html,/Пакет 7/);
  assert.doesNotMatch(orders.html+detail.html,/Пакет 8|Заказ № 8|Посторонний/);
  await request('/purchases?order=8',404);
  assert.match((await request('/profile')).html,/<button name="action" value="save"/);
  await request('/profile',303,{token:page.token,action:'save',name:'Новый питомник'});
  await request('/profile',303,{token:page.token,action:'favorite',id:11});
  assert.match((await request('/profile')).html,/Новый питомник/);
  assert.match((await request('/catalog')).html,/value="favorite" aria-pressed="true"/);
  assert.match((await request('/catalog')).html,/action="\/cart\/add"/);
  await request('/catalog?kind=owner',403);
  await request('/orders/7',403);
  await request('/cart/add',303,{token:page.token,kind:'breeder',id:'11'});
  assert.match((await request('/cart')).html,/Корм/);
  await request('/cart/add',403,{token:page.token,kind:'owner',id:'11'});
  rows[0].related.buyer.phone='+79000000009';
  publish();
  assert.doesNotMatch((await request('/purchases',409)).html,/Пакет 7/);
  await request('/preview',303,{action:'exit',token:page.token});
  assert.deepEqual(store.profiles.get('personal/breeder').data,personal);
});

test('Поздний запрос старой вкладки не завершает новый просмотр. Отзыв доступа владельца завершает',async t=>{
  const {request,token,auth,access}=await setup(t);
  let release,started;
  const slow=new Promise(resolve=>{started=resolve});
  const current=access.current;
  access.current=async user=>{
    access.current=current;
    started();
    await new Promise(resolve=>{release=resolve});
    return current(user);
  };
  const first=request('/roles',403);
  await slow;
  await request('/preview',303,{action:'start',role:'lead',token});
  release();
  assert.equal((await first).cookie,undefined);
  const view=await request('/account');
  assert.match(view.html,/ll-preview-bar/);
  auth.epoch='3';
  assert.equal((await request('/preview',303,{token:view.token,action:'exit'})).to,'/');
  await request('/account',403);
});

test('Заявка, решение, корзина и избранное работают при смене ролей без выдачи паролей',async t=>{
  const {request,token,store}=await setup(t);
  let current=token;
  async function enter(role){
    const start=await request('/preview',303,{token:current,action:'start',role});
    const next=await request(start.to);
    current=next.token;
    assert.ok(current);
  }
  await enter('applicant');
  await request('/application',303,{token:current,action:'submit',kind:'owner',pet:'dog',city:'Казань',breeds:'Колли'});
  await enter('manager');
  const list=await request('/applications');
  const id=list.html.match(/name="id" value="([^"]+)"/)[1];
  await request('/applications',303,{token:current,action:'approve',id});
  await enter('applicant');
  assert.match((await request('/application')).html,/Одобрена/);
  await enter('owner');
  await request('/cart/add',303,{token:current,kind:'owner',id:11});
  await request('/shop-city',303,{token:current,orderWarehouse:'СПБ',returnTo:'/cart'});
  await request('/profile',303,{token:current,action:'favorite',id:11});
  const ownerToken=current;
  await enter('breeder');
  await request('/cart/add',403,{token:ownerToken,kind:'breeder',id:11});
  assert.match((await request('/cart')).html,/<option value="Варшавка" selected>Москва/);
  assert.doesNotMatch((await request('/cart')).html,/Корм/);
  await enter('owner');
  const body=(await request('/catalog')).html;
  assert.match(body,/<option value="СПБ" selected>Санкт-Петербург/);
  assert.match(body,/class="ll-cart-total">109 ₽/);
  assert.match(body,/value="favorite" aria-pressed="true"/);
  assert.match((await request('/cart')).html,/Корм/);
  assert.equal(store.profiles.get('owner'),null);
  assert.equal(store.profiles.get('applicant'),null);
});
