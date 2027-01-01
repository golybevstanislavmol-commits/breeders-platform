'use strict';
const {issuedPassword}=require('../probeFields.cts');

const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {web}=require('../http.cts');
const {base}=require('../v2Checkout.cts');
const {openStore}=require('../store.cts');
const {build}=require('../catalog.cts');

const moscow={order_manager:'7:1',orderWarehouse:'Варшавка'};
const spb={order_manager:'8:3',orderWarehouse:'СПБ'};
const empty={order_manager:'',orderWarehouse:''};
const manager=(id,revision)=>({id,revision,name:'Менеджер '+id,value:id+':'+revision});
const product={id:1,sku:'34200059',price:6354,qty:1};

function selections(html){
  const pick=name=>{
    const items=html.match(new RegExp('<select[^>]*name="'+name+'"[^>]*>([\\s\\S]*?)</select>'))?.[1];
    assert.ok(items,'В форме отсутствует поле '+name);
    const options=items.match(/<option\b[^>]*>/g);
    const selected=options.filter(tag=>/\sselected\b/.test(tag));
    assert.ok(selected.length<=1,'Выбрано несколько значений '+name);
    const current=selected[0]||options[0];
    return current.match(/\bvalue="([^"]*)"/)[1];
  };
  return {order_manager:pick('order_manager'),orderWarehouse:pick('orderWarehouse')};
}
async function fixture(t){
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  store.page([{id:'42',events:[],order:{id:42,user_id:27,status:'delivered',total:'6354',
    details:{method:'pickup',orderWarehouse:'СПБ'},items:[{...product,product_id:product.id}]},
    related:{buyer:{id:27,name:'Тестовый покупатель',phone:'+79000000001',city:'Москва'}}}]);
  store.publish({count:1,readOnly:true,source:'test'},new Date().toISOString());
  const snapshot=build({expected:1,source:'test',readOnly:true,rows:[{
    id:product.id,sku:product.sku,name:'Корм',pack:'17 кг',brand:'Тест',cents:product.price*100,
    linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1
  }]},'test',Date.now());
  const options={pickup:[{point:'Варшавка',city:'Москва',address:'Пример, 1',hours:'10–19'}],
    warehouses:[{id:'Варшавка',name:'Москва'},{id:'СПБ',name:'Санкт-Петербург'}],
    managers:[manager(7,1),manager(8,3)]};
  const desk={options:async()=>options,stocks:async()=>new Map(),
    async validate({orderWarehouse,order_manager,items}){
      const actor=options.managers.find(m=>m.value===order_manager);
      if(!actor||!options.warehouses.some(w=>w.id===orderWarehouse))return {error:'Проверьте выбор'};
      return {orderWarehouse,manager:actor,items};
    }};
  const owner={id:'5',epoch:'1'};
  const server=web({desk,store,catalog:()=>snapshot,status:store.status,access:{
    login:async(_,password)=>password==='fixture'?owner:null,
    current:async id=>id.id===owner.id&&id.epoch===owner.epoch}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();server.closeAllConnections();store.close()});
  const origin='http://127.0.0.1:'+server.address().port;
  async function login(credentials){
    const auth=await fetch(origin+'/login',{method:'POST',redirect:'manual',headers:{origin},
      body:new URLSearchParams(credentials)});
    assert.equal(auth.status,303);
    const cookie=auth.headers.get('set-cookie').split(';')[0];
    const visit=async(path,body,expected=200)=>{
      const res=await fetch(origin+path,{headers:{origin,cookie},redirect:'manual',
        ...(body&&{method:'POST',body:new URLSearchParams(body)})});
      const text=await res.text();
      assert.equal(res.status,expected,path);
      return {text,to:res.headers.get('location')};
    };
    const account=(await visit('/account')).text;
    const token=account.match(/name="token" value="([^"]+)"/)?.[1];
    assert.ok(token);
    return {visit,account,token,
      read:async(path=base)=>selections((await visit(path)).text),
      remember:async data=>JSON.parse((await visit('/profile',{token,action:'remember',...data})).text).saved,
      save:async data=>assert.equal((await visit('/profile',{token,action:'save',...data},303)).to,'/account')};
  }
  const admin=await login({phone:'+70000000000',password:'fixture'});
  async function issue(role){
    const version=store.profiles.get(role)?.version||'none';
    const {text}=await admin.visit('/roles',{token:admin.token,action:'issue',role,version});
    const password=issuedPassword(text);
    assert.ok(password);
    return {phone:'shadow.'+role,password};
  }
  return {store,options,admin,login,issue,origin,snapshot,desk};
}

async function newOrder(user,values,extra={},status=200){
  const {text}=await user.visit(base);
  const key=text.match(/name="key" value="([^"]+)"/)?.[1];
  assert.ok(key);
  const submitted=await user.visit(base+'/new',{key,token:user.token,revision:'shadow',subject:'u27',
    ...values,method:'pickup',point:'0',payment:'qr_cash',who:'me',expected_delivery:'0',
    lines:JSON.stringify([product]),...extra},status);
  if(status===200)assert.equal(JSON.parse(submitted.text).url,base+'/'+key);
  return key;
}

test('Первый выбор сохраняется между входами, профиль меняет будущие заказы только своего логина',async t=>{
  const {admin,login,issue,store}=await fixture(t);
  const credentials=await issue('manager');
  const user=await login(credentials),lead=await login(await issue('lead'));
  await admin.visit('/profile',null,403);
  for(const actor of [user,lead]){
    assert.match(actor.account,/href="\/profile"/);
    assert.deepEqual(await actor.read(),empty);
    assert.deepEqual(await actor.read('/profile'),empty);
  }
  assert.equal(await user.remember(moscow),true);
  assert.equal(await user.remember(spb),false);
  assert.deepEqual(await user.read('/profile'),moscow);
  assert.deepEqual(await lead.read(),empty);
  assert.equal(await lead.remember(spb),true);
  await user.visit('/logout',{token:user.token},303);
  const again=await login(credentials);
  for(const path of [base,base+'/new',base+'/create/27?from=42',base+'/new?repeat=42','/profile']){
    assert.deepEqual(await again.read(path),moscow,path);
  }
  await lead.save(moscow);
  await again.save(spb);
  assert.deepEqual(await again.read(),spb);
  assert.deepEqual(await lead.read(),moscow);
  assert.equal(await again.remember(moscow),false);
  assert.deepEqual(await again.read('/profile'),spb);
  const reset={token:again.token,action:'reset'};
  await again.visit('/profile',{...reset,...moscow},409);
  await again.visit('/profile',{...reset,...spb},303);
  assert.deepEqual(await again.read('/profile'),empty);
  assert.deepEqual(await lead.read('/profile'),moscow);
  await again.save(spb);
  const replacement=await login(await issue('manager'));
  assert.deepEqual(await replacement.read(),empty);
  assert.deepEqual(await replacement.read('/profile'),empty);
  assert.deepEqual(await lead.read('/profile'),moscow);
  assert.equal(store.trials().length,0);
});

test('Профиль сверяет привязку 1С и склад при чтении и записи, отклоняет чужой токен и подмену роли',async t=>{
  const {options,admin,login,issue}=await fixture(t);
  const user=await login(await issue('manager'));
  const lead=await login(await issue('lead'));
  const applicant=await login(await issue('applicant'));
  const client=await login(await issue('owner'));
  assert.doesNotMatch((await client.visit('/profile')).text,/name="(?:order_manager|orderWarehouse)"/);
  for(const action of ['save','remember']){
    const body={action,token:user.token,...moscow};
    for(const other of [applicant,admin])await other.visit('/profile',{...body,token:other.token},403);
    await user.visit('/profile',{...body,token:lead.token},403);
    await user.visit('/profile',{...body,role:'lead'},422);
    for(const bad of [{orderWarehouse:'Чужой'},{order_manager:'7:2'},{order_manager:''},{orderWarehouse:''}]){
      await user.visit('/profile',{...body,...bad},422);
    }
  }
  assert.deepEqual(await user.read(),empty);
  assert.deepEqual(await lead.read(),empty);
  await user.save(moscow);
  options.managers[0]=manager(7,2);
  for(const path of [base,'/profile'])assert.equal((await user.read(path)).order_manager,'');
  await user.visit('/profile',{token:user.token,action:'save',...moscow},422);
  const renewed={...moscow,order_manager:'7:2'};
  await user.save(renewed);
  assert.deepEqual(await user.read(),renewed);
  options.warehouses.shift();
  for(const path of [base,'/profile'])assert.equal((await user.read(path)).orderWarehouse,'');
  await user.visit('/profile',{token:user.token,action:'save',...renewed},422);
  await user.save(spb);
  assert.deepEqual(await user.read(),spb);
});

test('Разовая смена ответственного и склада относится к заказу и его правке, повтор берёт профиль',async t=>{
  const {store,login,issue}=await fixture(t);
  const user=await login(await issue('manager'));
  await user.save(moscow);
  const key=await newOrder(user,spb);
  const saved=store.trial(key);
  assert.equal(saved.details.orderWarehouse,spb.orderWarehouse);
  assert.equal(saved.details.onec_manager_id,8);
  assert.deepEqual(await user.read(base+'/new?edit='+key),spb);
  assert.deepEqual(await user.read(base+'/new?repeat='+key),moscow);
  assert.deepEqual(await user.read(),moscow);
  assert.deepEqual(await user.read('/profile'),moscow);
  assert.equal(store.trials().length,1);
});

test('Если автосохранение опоздало, настройки задаёт первый оформленный заказ, включая заказ нового клиента',async t=>{
  const {store,login,issue}=await fixture(t);
  const credentials=await issue('lead');
  const user=await login(credentials);
  const buyer={subject:'new',kind:'breeder',name:'Новый покупатель',phone:'+79000000009'};
  const invalid=await newOrder(user,spb,{...buyer,payment:'unknown'},409);
  assert.equal(store.trial(invalid),null);
  assert.deepEqual(await user.read(),empty);
  const key=await newOrder(user,moscow,buyer);
  assert.equal(store.trial(key).total,product.price);
  assert.equal(store.trial(key).details.orderWarehouse,moscow.orderWarehouse);
  assert.deepEqual(await user.read('/profile'),moscow);
  assert.equal(await user.remember(spb),false);
  const again=await login(credentials);
  assert.deepEqual(await again.read(),moscow);
  assert.equal(store.trials().length,1);
});

test('Прямая ссылка на настройки возвращает менеджера в профиль после входа',async t=>{
  const {origin,issue}=await fixture(t);
  const credentials=await issue('lead');
  const page=await fetch(origin+'/profile');
  const html=await page.text();
  assert.equal(page.status,200);
  assert.match(html,/name="resume" value="\/profile"/);
  assert.doesNotMatch(html,/name="orderWarehouse"|name="order_manager"/);
  for(const [resume,to] of [['/profile','/profile'],['https://example.invalid','/']]){
    const auth=await fetch(origin+'/login',{method:'POST',redirect:'manual',headers:{origin},
      body:new URLSearchParams({...credentials,resume})});
    assert.equal(auth.status,303);
    assert.equal(auth.headers.get('location'),to);
  }
});

test('Рабочий менеджер без собственной привязки 1С не может подставить чужую из настроек или формы заказа',async t=>{
  const defaults=require('../deskDefaults.mts'),editor=require('../desk.cts');
  const {store,options,snapshot,desk}=await fixture(t);
  const session={role:'manager',token:randomUUID(),profile:{},identity:{id:'9',role:'manager',version:'v1/9',live:true}};
  defaults.write(store,session,moscow.orderWarehouse,moscow.order_manager);
  const call=b=>defaults.handle({session,options,store,b,post:!!b,send:(code,body)=>({code,body}),redirect:to=>({to})});
  assert.equal(defaults.resolve(store,session,options).manager,null);
  for(const action of ['save','remember']){
    assert.equal(call({action,...spb}).code,422);
    assert.equal(call({action,orderWarehouse:spb.orderWarehouse}).code,422);
  }
  const form=editor.page({...options,defaults:defaults.resolve(store,session,options)},session);
  for(const body of [form,call().body]){
    assert.match(body,/Попросите администратора/);
    assert.doesNotMatch(body,/Менеджер 7|Менеджер 8|name="order_manager"/);
  }
  const result=await editor.submit({session,store,snapshot,desk,valid:()=>true,
    b:{key:[...session.forms.keys()][0],token:session.token,revision:'shadow',subject:'u27',...moscow,
      method:'pickup',point:'0',payment:'qr_cash',who:'me',expected_delivery:'0',lines:JSON.stringify([product])}});
  assert.match(result.error,/Попросите администратора/);
  options.managers.push(manager(9,2));
  assert.equal(defaults.resolve(store,session,options).manager.value,'9:2');
  assert.match(call().body,/Менеджер 9/);
  assert.equal(call({action:'save',...spb}).code,422);
  assert.equal(call({action:'save',orderWarehouse:spb.orderWarehouse}).to,'/account');
  assert.equal(defaults.read(store,session).manager,'9:2');
  session.role=session.identity.role='lead';
  assert.equal(call({action:'save',...spb}).to,'/account');
  assert.equal(defaults.read(store,session).manager,spb.order_manager);
});
