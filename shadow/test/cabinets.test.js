'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {team,application}=require('../cabinets');
const send=(code,html)=>({code,html:html?.replaceAll('\u00a0',' ')});
const redirect=location=>({code:303,location});
const session=role=>({role,token:'csrf-sample'});
const status={source:'ready',syncedAt:'2026-12-29T00:00:00Z'};
const order=(id,status)=>({id,order:{id,status,total:1000,points_used:75,details:{delivery_price:50},
  created_at:'2026-12-27T03:00:00Z',manager_note:'private',address:'private'},related:{buyer:{phone:'private'}}});

test('Главный менеджер видит сводку и разрешённые пробы без данных клиентов',()=>{
  let reads=0;
  const rows=[order(47,'new'),order(46,'confirmed'),order(45,'shipped'),order(44,'delivered'),order(43,'cancelled'),
    {...order(42,'new'),removed:true},order('"><script>','new')];
  const store={orderRevision:1,currentOrders(){reads++;return rows;},trials:()=>[
    {reviewRole:'manager',buyer:'private'},{reviewRole:'manager',draft:true,phone:'private'},
    {reviewRole:'lead'},{reviewRole:'admin'},{buyer:'private'},{reviewRole:'<script>'}]};
  const show=role=>team({store,status,session:session(role),send});
  for(const role of ['applicant','manager','owner','breeder','both',undefined])assert.equal(show(role).code,403);
  assert.equal(reads,0);
  const {code,html}=show('lead');
  assert.equal(code,200);
  for(const url of ['/','/catalog','/manager/v2-orders','/orders/47'])assert.ok(html.includes('href="'+url+'"'));
  assert.match(html,/Всего<strong>5<\/strong>/);
  assert.match(html,/В работе<strong>3<\/strong>/);
  assert.match(html,/Доставлены<strong>1<\/strong>/);
  assert.match(html,/975 ₽/);
  assert.match(html,/Последние записи в теневой версии · 3/);
  assert.match(html,/Менеджер<\/th><td>1<\/td><td>1<\/td>/);
  assert.match(html,/Главный менеджер<\/th><td>1<\/td><td>0<\/td>/);
  assert.doesNotMatch(html,/Администратор|Роль не указана|private|\/orders\/42|<script>|\/cjm/);
  assert.match(show('admin').html,/Последние записи в теневой версии · 6/);
  assert.equal(reads,1);
  store.orderRevision++;
  rows.unshift(order(48,'other'));
  assert.match(show('lead').html,/href="\/orders\/48"/);
  assert.equal(reads,2);
});

test('Отдел отдельно показывает сбой загрузки и пустой список',()=>{
  const store={currentOrders:()=>[],trials:()=>[]};
  const {html}=team({store,status:{source:'error'},session:session('lead'),send});
  assert.match(html,/Не удалось обновить заказы/);
  assert.match(html,/Пока нет заказов для показа/);
  assert.match(html,/ещё нет пробных заказов/);
});

const form=(s,b)=>application({session:s,b,post:!!b,send,redirect});
const data={action:'submit',kind:'breeder',pet:'dog',city:'Казань',kennel:'Северный луч',breeds:'Бигль, корги'};
test('Пробная заявка изолирована в текущем сеансе и не даёт одобрения',()=>{
  const a=session('applicant'),b=session('applicant');
  const first=form(a,null);
  assert.equal(first.code,200);
  assert.match(first.html,/action="\/application"/);
  assert.match(first.html,/name="token" value="csrf-sample"/);
  assert.doesNotMatch(first.html,/name="(?:phone|email)"|href="\/(?:orders|cart|catalog|team|cjm)/);
  assert.deepEqual(form(a,data),redirect('/application'));
  assert.equal(a.application.status,'pending');
  const submitted=form(a);
  assert.match(submitted.html,/На рассмотрении/);
  assert.match(submitted.html,/Северный луч/);
  assert.doesNotMatch(form(b).html,/На рассмотрении|Северный луч/);
  assert.equal(form(a,{...data,city:'Москва'}).code,303);
  assert.equal(a.application.city,'Казань');
  assert.equal(form(a,{action:'approve'}).code,422);
  assert.equal(a.application.status,'pending');
  assert.deepEqual(form(a,{action:'reset'}),redirect('/application'));
  assert.equal(a.application,undefined);
  assert.equal(form(a,{...data,kind:'owner',kennel:''}).code,303);
  assert.match(form(a).html,/Владелец/);
});

test('Заявка отклоняет другие роли, лишние поля, контакты и недопустимые значения',()=>{
  for(const role of ['manager','lead','admin','owner','breeder','both',undefined]){
    const s=session(role);
    assert.equal(form(s).code,403);
    assert.equal(form(s,data).code,403);
    assert.equal(s.application,undefined);
  }
  const s=session('applicant');
  for(const bad of [{kind:'admin'},{kind:['owner']},{pet:'toString'},{kennel:''},{breeds:' '},{city:'x'.repeat(81)},
    {city:'<script>'},{kennel:'+79000000000'},{breeds:'buyer@example.com'},{phone:'private'},{status:'approved'}]){
    const r=form(s,{...data,...bad});
    assert.equal(r.code,422);
    assert.doesNotMatch(r.html||'',/<script>|79000000000|buyer@example|private/);
    assert.equal(s.application,undefined);
  }
});
