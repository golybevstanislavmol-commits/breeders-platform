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
  const snapshot=build({expected:1,source:'test',readOnly:true,rows:[{id:11,sku:'S',name:'Корм',
    cents:10900,pack:'10 кг',linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1}]},'test',Date.now());
  const desk={options:async()=>({warehouses:[{id:'Варшавка',name:'Москва'}],
    managers:[{id:1,name:'Менеджер',value:'1:0'}],pickup:[]}),stocks:async()=>new Map()};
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

test('Только авторизованный администратор может выбрать и сменить режим просмотра',async t=>{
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
    assert.equal(start.to,roles.home(role));
    const view=await request(start.to);
    assert.ok(view.token&&view.token!==current);
    assert.match(view.html,/ll-preview-bar/);
    assert.ok(view.html.includes(roles.title(role)));
    await request('/preview',403,{token:current,action:'exit'});
    current=view.token;
    for(const path of ['/roles','/state','/cjm'])await request(path,403);
    for(const path of ['/applications','/profile','/cart/add','/application','/checkout','/orders/7/draft',
      '/manager/v2-orders/new','/roles'])await request(path,403,{token:current});
    const form=await request('/manager/v2-orders',roles.manager(role)?200:403);
    if(roles.manager(role)){
      assert.match(form.html,/ll-preview-bar/);
      assert.doesNotMatch(form.html,/data-remember/);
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
  assert.deepEqual(store.trials(),[]);
});

test('Поиск и просмотр одного покупателя из зеркала, смена контакта закрывает просмотр',async t=>{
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
  assert.match(page.html,/Заказ № 7/);
  assert.doesNotMatch(page.html,/Создан в Shadow|Посторонний|Повторить заказ/);
  const orders=await request('/purchases');
  assert.match(orders.html,/Пакет 7/);
  assert.doesNotMatch(orders.html,/Пакет 8|Заказ № 8|Посторонний/);
  assert.match((await request('/profile')).html,/<button disabled name="action" value="save"/);
  assert.doesNotMatch((await request('/catalog')).html,/Купить снова/);
  await request('/catalog?kind=owner',403);
  await request('/orders/7',403);
  await request('/cart/add',403,{token:page.token,kind:'breeder',id:'11'});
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
