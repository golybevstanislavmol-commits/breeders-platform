'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {login,list,detail} = require('../view.cts');

const probe = '"><script>alert(1)</script>';
const status = {source:'ready',onec:'waiting',syncedAt:'2026-01-01T22:11:00Z',count:65,changes:2,different:0};
const sample = {id:'71',revision:4,order:{status:'confirmed',total:'1250.10',points_used:50,
  details:{method:'courier',payment:'online',for_other:true,name:'Получатель заказа',phone:'9000000001'},
  items:[{name:'Корм для щенков',qty:2,price:'625.05'}]},
  related:{buyer:{name:'Тестовый покупатель',phone:'9000000000'}},
  events:[{created:'2026-01-01T22:11:00Z',source:'onec',changes:[{label:'Количество',from:'1 упаковка',to:'2 упаковки'}]}],
  ut:{number:'UT-71',totalCents:120010,posted:true,shippingDate:'2026-01-04'}};

test('Login is local, uses POST, and never prints the submitted secret',()=>{
  const out=login({error:probe});
  assert.match(out,/<form(?=[^>]*method="post")[^>]*action="\/login"/);
  assert.match(out,/<input(?=[^>]*type="password")[^>]*name="password"/);
  assert.match(out,/role="alert"/);
  assert.doesNotMatch(out,/script|https?:| style=|<style/);
  assert.match(out,/href="\/style.css"/);
});
test('Анкета до загрузки JS сохраняет по одному доступному полю города и пород и экранирует ввод',()=>{
  const {applicationPicker}=require('../view.cts').helpers;
  for(const [name,limit] of [['city',80],['breeds',require('../applicationChoices.cts').limit]]){
    const {content}=applicationPicker(name,probe);
    assert.equal(content.match(/<input\b/g)?.length,1);
    assert.match(content,new RegExp('id="application-'+name+'"'));
    assert.match(content,new RegExp('name="'+name+'"'));
    assert.match(content,new RegExp('maxlength="'+limit+'"','i'));
    assert.match(content,/\brequired\b/i);
    assert.match(content,/&lt;script&gt;/);
    assert.doesNotMatch(content,/<script|role="combobox"|aria-controls/i);
  }
});
test('Real, waiting and training lists remain distinguishable',()=>{
  const args={page:1,token:'tk',total:0,rows:[],status:{...status,source:'waiting',count:0}};
  const empty=list(args);
  assert.match(empty,/после подключения базы/);
  assert.doesNotMatch(empty,/Учебн|\/orders\/|Покупатель/);
  const out=list({...args,status:{...status,training:true},rows:[sample],page:2,total:65,q:'Тестовый покупатель'});
  assert.match(out,/Данные для ознакомления/);
  assert.match(out,/href="\/orders\/71"/);
  assert.match(out,/02\.01\.(?:20)?26, 01:11/);
  assert.match(out,/action="\/search"/);
  assert.match(out,/value="3" name="page"/);
  assert.match(out,/name="q" value="Тестовый покупатель"/);
  assert.doesNotMatch(out.replace('href="/favicon.ico?v=2"',''),/(?:action|href)="[^"]*(?:Тестовый|9000000000|\?)/);
  assert.doesNotMatch(out,/action="\/logout"/);
  const forms=out.match(/<form\b[^]*?<\/form>/g);
  assert.equal(forms.length,3);
  for(const form of forms)assert.match(form,/name="token" value="tk"/);
});
test('Order shows source identity, item, price after points, history and local draft separately',()=>{
  const row={...sample,training:true,draft:{status:'shipped',total:'425',note:'Локальная заметка'}};
  const out=detail({row,token:'session',history:[{...sample,revision:3}]}).replace(/\u00a0/g,' ');
  for(const text of ['Данные для ознакомления','Подтверждён','Тестовый покупатель','9000000000','Получатель заказа','9000000001',
    'Корм для щенков','1 250,1 ₽','1 200,1 ₽','0 ₽','1 упаковка → 2 упаковки','Версия 3','Черновик изменений','Локальная заметка','425 ₽',
    'name="token" value="session"','name="revision" value="4"','value="shipped" selected','value="save" name="action"',
    'value="clear" formNoValidate="" name="action"','action="/orders/71/draft"','черновик сбросится']) assert.ok(out.includes(text),text);
  assert.doesNotMatch(out,/https?:|<script|<style/);
});
test('Stale and removed orders do not advertise a successful match or invite a write',()=>{
  const stale=detail({row:{...sample,failed:true},token:'k'});
  assert.match(stale,/Данные 1С устарели/);
  assert.doesNotMatch(stale,/Сумма совпадает/);
  const gone=detail({row:{...sample,removed:true},token:'k'});
  assert.match(gone,/последняя сохранённая копия/);
  assert.doesNotMatch(gone,/\/draft|name="status"/);
});
test('Order data, saved notes, query strings and session fields cannot produce HTML',()=>{
  const row={...sample,events:[{note:probe,changes:[{label:probe,from:probe,to:probe}]}],
    draft:{total:0,note:'</textarea>'+probe},ut:{number:probe},
    order:{...sample.order,comment:probe,items:[{name:probe}]},related:{buyer:{name:probe}}};
  for (const out of [list({status,rows:[row],page:1,total:1,q:probe,token:probe}),
    detail({row,history:[row],token:probe,error:probe})]){
    assert.match(out,/&lt;script&gt;/);
    assert.doesNotMatch(out,/<script>|<\/textarea>"/);
  }
  assert.doesNotMatch(detail({row:{...row,id:'../api'},token:'k'}),/\/orders\/\.\.|\/draft/);
});
test('V2 already deducted points and included delivery, buyer and recipient are separate',()=>{
  const row={...sample,ut:{totalCents:125010},order:{...sample.order,
    details:{version:'2',feeCents:45000,buyer_phone:'5550000001',recipientOther:true,recipientName:'Тестовый получатель',recipientPhone:'5550000002'}}};
  const out=detail({row,token:'k'}).replace(/\u00a0/g,' ');
  for (const x of ['5550000001','5550000002','Тестовый покупатель','Тестовый получатель',
    '450 ₽','1 250,1 ₽','Разница (1С − сайт)</dt><dd>0 ₽']) assert.ok(out.includes(x),x);
  assert.doesNotMatch(out,/1 200,1 ₽|9000000000/);
  assert.match(list({status,rows:[row],total:1,token:'k'}),/1\s250,1 ₽/);
});
test('Login keeps the same controls and labels the data source without returning credentials',()=>{
  for(const training of [true,false]) {
    const out=login({training,error:true,phone:probe,password:probe});
    assert.match(out,/<input(?=[^>]*name="phone")[^>]*required/);
    assert.match(out,/<input(?=[^>]*type="password")(?=[^>]*name="password")[^>]*required/);
    assert.match(out,/role="alert"/);
    assert.doesNotMatch(out,/script|alert\(1\)|input[^>]*value=/);
    if(training) {
      assert.match(out,/data-mode="training">Данные для ознакомления/);
      assert.doesNotMatch(out,/основного сайта|Рабочие заказы/);
    } else {
      assert.match(out,/<h1>Вход в ЛигаЛап<\/h1>/);
      assert.match(out,/номер телефона и действующий пароль/);
      assert.doesNotMatch(out,/Теневой режим|только чтение|тестовый стенд/);
      assert.doesNotMatch(out,/Учебн/);
    }
  }
});
test('List and order avoid duplicated mode labels, but show stale data notices',()=>{
  const dashboard=list({status:{...status,training:false,source:'error',failed:1},rows:[sample],total:1,token:'tk'});
  const card=detail({row:{...sample,training:false,failed:true},token:'tk'});
  for(const html of [dashboard,card]){
    assert.doesNotMatch(html,/Теневой режим|только чтение|тестовый стенд/);
    assert.doesNotMatch(html,/Учебн/);
  }
  assert.match(dashboard,/Показаны данные последней успешной синхронизации/);
  assert.match(card,/последней сохранённой копии/);
  assert.doesNotMatch(card,/Разница \(1С − сайт\)|Сумма совпадает/);
  const absent=detail({row:{...sample,training:false,failed:true,ut:null},token:'tk'});
  assert.match(absent,/Не удалось прочитать документ 1С/);
  assert.doesNotMatch(absent,/Обновить документ|нет связи с документом/);
});

test('Только администратор видит причины нулевой суммы документа и техническую сверку',()=>{
  const ut={totalCents:0,posted:false,items:[{amountCents:125010,cancelled:true}]};
  const page=doc=>detail({role:'admin',row:{...sample,ut:doc},token:'k'});
  for(const role of ['manager','lead']){
    const body=detail({role,row:{...sample,ut,different:true},token:'k',
      edit:{source:'site',id:'71',reason:'Сверьте документ в 1С.',block:'invoice'}});
    assert.doesNotMatch(body,/Сверк|[сС]верить|Сверьте|Документ не проведён|Расхождение|Нет сверки|Сумма совпадает|id="reconcile"/);
    assert.match(body,/Состав заказа/);
  }
  assert.match(page(ut),/Все товарные строки отменены. Документ не проведён/);
  assert.match(page({...ut,items:[]}),/нет товарных строк/);
  assert.match(page({...ut,posted:true,items:[{amountCents:0}]}),/Действующие строки имеют нулевую сумму/);
  assert.match(page({...ut,deleted:true}),/помечен на удаление/);
  assert.doesNotMatch(detail({role:'admin',row:{...sample,ut,failed:true},token:'k'}),/Все товарные строки отменены/);
});

test('Общая история идёт один раз после суммы, доставки и сверки, даже пока каталог недоступен',()=>{
  const out=detail({role:'admin',row:{...sample,training:false},token:'session',snapshot:{readOnly:true},
    history:[{...sample,revision:3}],edit:{history:[{actor:'Менеджер',label:'Изменено количество'}]}});
  assert.equal(out.match(/История изменений/g)?.length,1);
  const start=out.indexOf('История изменений');
  for(const label of ['Сумма заказа','Покупатель и доставка','Состав заказа','Сверка с 1С'])
    assert.ok(out.includes(label)&&out.indexOf(label)<start,label);
  assert.ok(out.indexOf('Изменено количество')>start);
  assert.ok(out.indexOf('Предыдущие версии копии')>start);
  assert.doesNotMatch(out,/src="\/catalog-photo\//);
});
