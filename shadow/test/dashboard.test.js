'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {show}=require('../dashboard.cts');
const {application}=require('../cabinets.cts');
function fixture(role) {
  const profile={role,token:'csrf',personal:{entries:[],favorites:[]}};
  const snapshot={readOnly:true,products:[{id:3,sku:'sample',name:'Корм & коты',pack:'4 кг',linked:true,owner:100,breeder:100},
    {id:4,sku:'manual',name:'Без цены',linked:true,owner:0,breeder:0}]};
  const ctx={profile,snapshot,cityNonce:'test-nonce',applicationBox:{get:()=>null},send:(code,body)=>({code,body}),redirect:to=>({to})};
  return {profile,snapshot,go:(path,b)=>show({...ctx,path,post:!!b,b}),
    form:()=>application({...ctx,session:profile,post:false}).body};
}
test('Выбор в клубе только заполняет анкету и не меняет роль',()=>{
  const {profile,go,form}=fixture('applicant');
  assert.match(go('/club').body,/Я заводчик/);
  assert.equal(go('/club',{kind:'admin'}).code,422);
  assert.equal(go('/club',{kind:'breeder'}).to,'/application');
  assert.match(form(),/<input(?=[^>]*name="kind")(?=[^>]*value="breeder")(?=[^>]*type="radio")(?=[^>]*required)[^>]*checked/i);
  assert.equal(go('/club',{kind:'owner'}).to,'/application');
  assert.match(form(),/<input(?=[^>]*name="kind")(?=[^>]*value="owner")(?=[^>]*type="radio")(?=[^>]*required)[^>]*checked/i);
  assert.equal(profile.role,'applicant');
  assert.equal(go('/profile').code,403);
});
test('У владельца свой питомец, проверенные даты и избранные товары с обычной и ручной ценой',()=>{
  const {profile,go}=fixture('owner');
  const post=b=>go('/profile',b);
  assert.equal(post({action:'save',name:'<img>'}).code,422);
  assert.equal(post({action:'save',name:'Феликс',breed:'Мейн-кун',city:'Москва',street:'Мира, 1',role:'manager'}).to,'/account');
  assert.equal(profile.role,'owner');
  assert.match(go('/account').body,/Феликс/);
  assert.doesNotMatch(go('/account').body,/Приглашённые семьи|Создать заказ/);
  assert.equal(post({action:'favorite',id:'4'}).code,422);
  assert.match(go('/profile').body,/Автоматических напоминаний/);
  assert.equal(post({action:'favorite',id:'3'}).to,'/favorites');
  assert.match(go('/profile').body,/class="ll-favorites-count">1</);
  assert.doesNotMatch(go('/profile').body,/Корм &amp; коты|name="favoriteState"/);
  assert.deepEqual(profile.favorites,[3]);
  post({action:'favorite',id:'3'});
  assert.deepEqual(profile.favorites,[]);
  assert.equal(post({action:'add',title:'Вакцинация',day:'2026-02-30'}).code,422);
  post({action:'add',title:'Вакцинация',day:'2027-03-03'});
  post({action:'add',title:'Осмотр',day:'2027-02-03'});
  const id=profile.personal.entries[0].id;
  assert.match(go('/account').body,/03.02.2027 · Осмотр/);
  assert.equal(post({action:'toggle',id}).to,'/profile#records');
  assert.match(go('/account').body,/03.03.2027 · Вакцинация/);
  post({action:'remove',id});
  assert.equal(post({action:'toggle',id}).code,422);
});
test('Сохранение в избранном доступно только для связанного товара с ручной ценой',()=>{
  for(const role of ['owner','breeder']){
    const {snapshot,profile,go}=fixture(role);
    const item=snapshot.products[1],save=()=>go('/profile',{action:'favorite',id:String(item.id)});
    item.manualPrice=true;item[role]=null;item.linked=false;
    assert.equal(save().code,422);
    item.linked=true;
    assert.equal(save().to,'/favorites');
    assert.deepEqual(profile.favorites,[item.id]);
  }
});
test('Заводчик делится сохранённым приглашением, действия календаря недоступны',()=>{
  const {go,profile}=fixture('breeder');
  assert.equal(go('/profile',{action:'add',title:'Сима'}).to,'/profile#records');
  const id=profile.personal.entries[0].id;
  const page=go('/profile').body;
  assert.match(page,/Сима/);
  assert.match(go('/account').body,/Сохранено приглашений · 1/);
  assert.match(page,/Поделиться приглашением<\/button>/);
  assert.match(page,/href="\/application\?kind=owner"/);
  assert.match(page,/src="\/invitationClient.js" nonce="test-nonce" defer/);
  assert.ok(!page.match(/<details class="ll-invite">[\s\S]*?<\/details>/)[0].includes(id));
  assert.doesNotMatch(fixture('owner').go('/profile').body,/invitationClient|Поделиться приглашением/);
  assert.doesNotMatch(go('/account').body,/Календарь ухода/);
  assert.equal(go('/profile',{action:'toggle',id}).code,422);
  assert.equal(go('/profile',{action:'remove',id}).to,'/profile#records');
  assert.equal(profile.personal.entries.length,0);
});

test('У владельца и заводчика личные данные, адреса и уведомления открываются по отдельности',()=>{
  for(const role of ['owner','breeder']){
    const {go}=fixture(role);
    const page=path=>{
      const {code,body}=go(path);
      assert.equal(code,200,path);
      const main=body.match(/<main\b[^]*?<\/main>/)?.[0];
      assert.ok(main?.includes('href="/account"'),path);
      assert.equal(main.match(/<h1\b/g)?.length,1,path);
      return main;
    };
    const personal=page('/profile');
    assert.ok(personal.includes(role==='owner'?'Мой питомец':'Мой питомник'));
    assert.match(personal,/id="records"/);
    assert.doesNotMatch(personal,/id="(?:street|notifications)"|name="(?:email|addressVersion)"/);
    const addresses=page('/profile/addresses');
    assert.match(addresses,/id="street"/);
    assert.match(addresses,/action="\/profile\/addresses"/);
    assert.doesNotMatch(addresses,/id="(?:notifications|records)"|name="(?:email|breed)"|invitationClient/);
    const mail=page('/profile/notifications');
    assert.match(mail,/id="notifications"/);
    assert.match(mail,/action="\/profile\/notifications"/);
    assert.match(mail,/name="email"/);
    assert.doesNotMatch(mail,/id="(?:street|records)"|name="(?:addressVersion|breed)"|invitationClient/);
  }
});

function account(role){
  const {profile}=fixture(role);
  profile.hasArchive=true;
  const row={id:'42',order:{id:42,user_id:7,onec_manager_id:11,created_at:'2026-01-01',status:'new',total:100,items:[{qty:1}],details:{}},
    related:{buyer:{id:7,phone:'+70000000000',name:'Тестовый покупатель'},ut:{ref:'A'}},
    ut:{posted:true,ref:'A',totalCents:10000,invoices:[{posted:true,totalCents:11000}]}};
  const store={get:()=>row,currentOrders:()=>[row]};
  const history={origin:'archive',number:'УТ-123',ref:'a7',order:{name:'Тест <архив>',managerId:11},uid:7,
    lines:[{qty:1,cancelled:false}],total:24500,date:'2025-12-01',statusLabel:'Доставлен'};
  const index={visible:[{row},history],cards:new Map([[7,{}]])};
  const render=(orderViewer={key:'u11'})=>show({profile,path:'/account',post:false,store,index,phoneNonce:'nonce',orderViewer,
    applicationBox:{get:()=>({status:'pending',kind:'owner',city:'Казань'})},
    send:(code,body)=>{assert.equal(code,200);return body}});
  return {profile,render};
}

test('Для всех ролей выход доступен только в кабинете, шапка без подписи роли',()=>{
  const roles=require('../roles.mts');
  for(const role of roles.names){
    const {profile,render}=account(role);
    const body=render();
    const other=roles.staff(role)?require('../view.cts').list({status:{},rows:[],total:0,role,token:profile.token}):
      fixture(role).go(role==='applicant'?'/club':'/profile').body;
    for(const page of [body,other]){
      const header=page.match(/<header\b[^]*?<\/header>/)?.[0];
      assert.ok(header&&!header.includes(roles.title(role)),role);
      assert.doesNotMatch(header,/ll-who|ll-exit|\/logout|Выйти/,role);
    }
    assert.doesNotMatch(other,/\/logout/,role);
    assert.equal(body.match(/action="\/logout"/g)?.length,1,role);
    const main=body.match(/<main\b[^]*?<\/main>/)?.[0];
    const form=main?.match(/<form\b[^>]*action="\/logout"[^>]*>[^]*?<\/form>/)?.[0];
    assert.ok(form?.includes('method="post"')&&form.includes('name="token" value="'+profile.token+'"'),role);
    assert.match(form,/<button\b[^>]*>[^]*?Выйти\s*<\/button>/,role);
    assert.doesNotMatch(form,/<(?:form|button)\b[^>]*\b(?:hidden|disabled)\b/,role);
  }
});

test('В кабинете каждой роли один набор действий и заказов для любой ширины',()=>{
  const roles=require('../roles.mts');
  for(const role of roles.names){
    const {render}=account(role);
    const body=render();
    const count=pattern=>(body.match(pattern)||[]).length;
    assert.equal(count(/<h1>/g),1,role);
    assert.equal(count(/class="ll-home"/g),1,role);
    assert.match(body,new RegExp('data-home="'+role+'"'));
    assert.equal(count(/class="ll-links"/g),Number(role!=='applicant'),role);
    for(const path of ['/account','/team','/','/applications','/tasks','/club','/application','/purchases']){
      assert.ok(body.split('href="'+path+'"').length<=2,role+' repeats '+path);
    }
    if(roles.manager(role))assert.equal(body.split('href="/profile"').length,2);
    if(role==='applicant'){
      assert.match(body,/href="\/application"/);
      assert.match(body,/href="\/club"/);
      assert.match(body,/проверит главный менеджер/);
      assert.doesNotMatch(body,/href="\/(catalog|cart)"/);
    }
    assert.equal(count(/class="ll-find-order"/g),Number(roles.staff(role)),role);
    assert.equal(count(/class="ll-preview-roles"/g),Number(role==='admin'),role);
    assert.equal(count(/href="\/history\/report"/g),Number(['admin','lead'].includes(role)),role);
    assert.equal(count(/href="\/orders\/42#invoice"/g),Number(role==='admin'),role);
    assert.equal(count(/href="\/history\/review"/g),Number(role==='admin'),role);
    assert.doesNotMatch(body,/href="\/profile#(?:street|notifications)"/);
    for(const path of ['/profile/addresses','/profile/notifications','/profile#records'])
      assert.equal(body.split('href="'+path+'"').length-1,Number(roles.shopper(role)),role+' '+path);
    assert.equal(count(/href="\/favorites"/g),Number(roles.shopper(role)),role);
    assert.equal(roles.allowed(role,'/favorites',false,new URLSearchParams()),roles.shopper(role));
    assert.equal(roles.allowed(role,'/favorites',true),false);
    if(roles.staff(role)){
      assert.equal(count(/class="ll-order-line"/g),2);
      assert.equal(count(/data-phone="search"/g),1);
      assert.match(body,/src="\/deskPhone.js" nonce="nonce"/);
      assert.match(body,/Тест &lt;архив&gt;/);
      assert.match(body,/href="\/manager\/v2-orders\/new\?repeat=a7&amp;subject=u7"/);
      assert.match(body,/href="\/manager\/v2-orders\/new\?repeat=42"/);
    }else assert.doesNotMatch(body,/Тестовый покупатель|Тест &lt;архив&gt;|\/history\/|\/manager\//);
    if(roles.manager(role)){
      assert.match(body,/Мои заказы/);
      assert.doesNotMatch(render({key:'u12'}),/class="ll-order-line"/);
      assert.doesNotMatch(render(null),/class="ll-order-line"/);
    }
    if(role==='lead')assert.match(body,/Всего заказов · 2/);
    if(role==='applicant')assert.match(body,/На рассмотрении[\s\S]*Владелец питомца · Казань/);
  }
});
test('Настройки заказов подтверждаются ровно один раз',()=>{
  const {profile,render}=account('manager');
  profile.defaultsSaved=true;
  assert.equal(render().split('Настройки заказов сохранены.').length,2);
  assert.doesNotMatch(render(),/Настройки заказов сохранены/);
});
test('Кабинет покупателя показывает одно действие повтора и только фото подходящей фасовки',()=>{
  const {go,profile}=fixture('owner');
  const item={id:3,sku:'sample',pack:'4 кг'};
  profile.purchases=[{mirrored:true,origin:'site',ref:'11',number:11,date:'2026-01-01',statusLabel:'Доставлен',
    receiving:'Самовывоз',total:100,items:[item,{...item,pack:'1 кг'}],reorder:[{p:item,qty:1}]}];
  const page=go('/account').body;
  assert.equal(page.split('class="shop-thumb"').length,2);
  assert.equal(page.split('href="/purchases?order=11#repeat"').length,2);
  assert.doesNotMatch(page,/value="repeatPurchase"/);
  assert.match(page,/Самовывоз/);
  assert.doesNotMatch(page,/Сайт ·|Архив 1С/);
  profile.readOnly=true;
  assert.doesNotMatch(go('/account').body,/repeatPurchase|#repeat/);
});

test('Общий список пород не копируется всем питомникам и сохраняется до уточнения',()=>{
  const {profile,go}=fixture('breeder');
  const data=profile.personal;
  Object.assign(data,{name:'Лотос; Заря',breed:'Мопс, Бигль'});
  assert.match(go('/profile').body,/прежнего списка. Мопс, Бигль/);
  const post={action:'save',name:'Заря',breed:'Бигль',kennelExtra1:'Лотос',kennelBreeds1:''};
  assert.equal(go('/profile',post).to,'/account');
  assert.match(go('/profile').body,/прежнего списка. Мопс</);
  const first=structuredClone(data);
  assert.equal(go('/profile',{...post,kennelBreeds1:'<script>'}).code,422);
  assert.deepEqual(data,first);
  assert.equal(go('/profile',{...post,kennelBreeds1:'Мопс'}).to,'/account');
  assert.doesNotMatch(go('/profile').body,/прежнего списка/);
  assert.deepEqual(data.kennelBreeds,[{name:'Заря',breeds:'Бигль'},{name:'Лотос',breeds:'Мопс'}]);
  assert.match(go('/account').body,/Мои питомники/);
  assert.equal(go('/profile',{action:'save',name:'Лотос',breed:''}).to,'/account');
  assert.equal(data.breed,'');
  assert.doesNotMatch(go('/profile').body,/value="[^"]*(?:Бигль|Мопс|Заря)|прежнего списка/);
});
