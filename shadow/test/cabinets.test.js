'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {team,application,reviewApplication}=require('../cabinets.cts');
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
  assert.equal(html.split('href="/catalog"').length,2);
  assert.match(html,/href="\/\?scope=all"/);
  assert.doesNotMatch(show('admin').html,/href="\/\?scope=all"/);
  assert.match(html,/Всего<strong>5<\/strong>/);
  assert.match(html,/В работе<strong>3<\/strong>/);
  assert.match(html,/Доставлены<strong>1<\/strong>/);
  assert.match(html,/975 ₽/);
  assert.match(html,/Последние записи · 3/);
  assert.match(html,/Менеджер<\/th><td>1<\/td><td>1<\/td>/);
  assert.match(html,/Главный менеджер<\/th><td>1<\/td><td>0<\/td>/);
  assert.doesNotMatch(html,/Администратор|Роль не указана|private|\/orders\/42|<script>|\/cjm/);
  assert.match(show('admin').html,/Последние записи · 6/);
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
  assert.match(html,/Черновиков пока нет/);
});

const inbox=s=>({get:()=>s?.application,set:v=>{if(v)s.application=v;else delete s.application}});
const form=(s,b)=>application({session:s,applicationBox:inbox(s),b,post:!!b,send,redirect});
const data={action:'submit',kind:'breeder',pet:'dog',city:'Казань',kennel:'Северный луч',breeds:'Бигль, корги'};
test('Пробная заявка изолирована в текущем сеансе и не даёт одобрения',()=>{
  const a=session('applicant'),b=session('applicant');
  const first=form(a,null);
  assert.equal(first.code,200);
  assert.match(first.html,/action="\/application"/);
  assert.match(first.html,/name="token" value="csrf-sample"/);
  assert.match(first.html,/<input(?=[^>]*name="email")[^>]*type="email"/);
  assert.doesNotMatch(first.html,/name="phone"|href="\/(?:orders|cart|catalog|team|cjm)/);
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

const review=(role,contexts,b)=>reviewApplication({session:session(role),applicationBox:inbox(contexts.get('applicant')),post:!!b,b,send,redirect});
test('Пробное решение видно заявителю и проверяющим под отдельными логинами без изменения прав',()=>{
  for(const [role,action,expected,label,reviewer] of [
    ['manager','approve','approved','Одобрена','Менеджер'],
    ['lead','reject','rejected','Отклонена','Главный менеджер'],
    ['admin','approve','approved','Одобрена','Администратор']
  ]){
    const applicant=session('applicant'),contexts=new Map([['applicant',applicant]]);
    assert.match(review(role,contexts).html,/Новых заявок пока нет/);
    form(applicant,data);
    const pending=review(role,contexts).html;
    for(const s of ['На рассмотрении','Северный луч','Бигль, корги','Казань','Заводчик','Собаки',
      'action="/applications"','name="token" value="csrf-sample"','value="approve"','value="reject"'])
      assert.ok(pending.includes(s),s);
    const id=pending.match(/name="id" value="([^"]+)"/)[1];
    assert.deepEqual(review(role,contexts,{action,id}),redirect('/applications'));
    assert.equal(applicant.application.status,expected);
    assert.equal(applicant.role,'applicant');
    assert.equal(contexts.size,1);
    for(const page of [form(applicant).html,review('manager',contexts).html,review('lead',contexts).html]){
      assert.ok(page.includes(label)&&page.includes(reviewer));
      assert.doesNotMatch(page,/На рассмотрении|value="approve"|value="reject"/);
    }
    assert.doesNotMatch(form(applicant).html,/href="\/(?:orders|catalog|cart|team)"/);
    assert.equal(review('lead',contexts,{id,action:action==='approve'?'reject':'approve'}).code,409);
    assert.equal(applicant.application.status,expected);
    assert.doesNotMatch(review(role,new Map()).html,/Северный луч|Одобрена|Отклонена/);
    form(applicant,{action:'reset'});
    assert.doesNotMatch(review(role,contexts).html,/Северный луч|Одобрена|Отклонена/);
  }
});

test('Чужие и устаревшие решения, подмена полей и просмотр из других ролей запрещены',()=>{
  const applicant=session('applicant'),contexts=new Map([['applicant',applicant]]);
  form(applicant,data);
  const decision={action:'approve',id:applicant.application.id};
  for(const role of ['applicant','owner','breeder','both',undefined]){
    assert.equal(review(role,contexts).code,403);
    assert.equal(review(role,contexts,decision).code,403);
  }
  for(const bad of [{action:'reset'},{action:['approve']},{status:'approved'},{role:'admin'},{id:null},{kind:'owner'}])
    assert.equal(review('manager',contexts,{...decision,...bad}).code,422);
  assert.equal(review('manager',new Map(),decision).code,409);
  assert.equal(applicant.application.status,'pending');
  form(applicant,{action:'reset'});
  form(applicant,data);
  assert.equal(review('manager',contexts,decision).code,409);
  assert.equal(applicant.application.status,'pending');
});

test('CJM 25. Уточнение породы сохраняет анкету и исключает повторное решение из старой вкладки',()=>{
  const applicant=session('applicant'),contexts=new Map([['applicant',applicant]]);
  form(applicant,{...data,email:'vet@example.org'});
  const id=applicant.application.id;
  const decision={action:'reject',id,reason:'breeds'};
  assert.equal(review('lead',contexts,{...decision,reason:'unsafe'}).code,422);
  assert.equal(review('lead',contexts,decision).code,303);
  const editable=form(applicant).html;
  for(const expected of ['Уточните породы','Отправить повторно','Северный луч','Казань','vet@example.org',id])assert.ok(editable.includes(expected),expected);
  const corrected={...data,correction:id,breeds:'Корги'};
  assert.equal(form(applicant,{...corrected,breeds:''}).code,422);
  assert.equal(form(applicant,corrected).code,303);
  assert.equal(form(applicant,corrected).code,409);
  assert.equal(review('lead',contexts,decision).code,409);
  assert.notEqual(applicant.application.id,id);
  const pending=review('manager',contexts).html;
  assert.equal((pending.match(/value="approve"/g)||[]).length,1);
  assert.match(pending,/Корги/);
  assert.doesNotMatch(pending,/vet@example|Бигль|Уточните породы питомцев\.<\/p>/);
  const owner=session('applicant');
  assert.equal(form(owner,{...data,kind:'owner'}).code,303);
  assert.equal(owner.application.kennel,'');
});

test('Анкета принимает свой населённый пункт и длинный список пород без повторений',()=>{
  const s=session('applicant');
  const city='пос. Сосновый Бор';
  const names=['Бигль','Мейн-кун','Сибирская','Своя порода','Вельш-корги-пемброк','Британская короткошёрстная','Шелти'];
  const expected=names.join(', ');
  assert.ok(expected.length>80);
  const input={...data,pet:'both',city,breeds:expected+'; бигль, Мейн кун, британская короткошерстная'};
  const retry=form(s,{...input,email:'bad'});
  assert.equal(retry.code,422);
  assert.ok(retry.html.includes('value="'+expected+'"'));
  assert.equal(form(s,input).code,303);
  assert.equal(s.application.city,city);
  assert.equal(s.application.breeds,expected);
  for(const breeds of [' , ; ', 'Бигль, <script>', 'Бигль, '+ 'а'.repeat(81), 'Бигль, '.repeat(150)]){
    assert.equal(form(session('applicant'),{...data,breeds}).code,422);
  }
});

test('В анкете заводчика сохраняются все названия, у владельца список остаётся пустым',()=>{
  const a=session('applicant'),o=session('applicant');
  const input={...data,kennelExtra1:'Звезда',kennelExtra2:'СеверныйЛуч'};
  assert.equal(form(a,input).code,303);
  assert.equal(a.application.kennel,'Северный луч; Звезда');
  assert.equal(form(o,{...input,kind:'owner'}).code,303);
  assert.equal(o.application.kennel,'');
  for(const extra of [{kennelExtra1:'xxx@abc.ru'},{kennelExtra1:'x'.repeat(81)},{kennelExtra0:'Гора'}])
    assert.equal(form(session('applicant'),{...input,...extra}).code,422);
});
