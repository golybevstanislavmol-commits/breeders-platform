'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {historyEvidence,historyLabels,names,loadHistory} = require('../replay/history.cts');
const when = '2026-01-01T00:00:00.000Z';
const bank = 'abcdefab-0000-0000-0000-000000000001';
function order(revision=1,details={}) {
  return {id:'42',revision,events:[],related:{payments:[]},
    order:{id:42,status:'confirmed',details,items:[],edit_revision:revision}};
}
function evidence(...args) {
  const result = historyEvidence(...args);
  for (const item of [...Object.values(result.facts),...Object.values(result.cues)])
    assert.ok(historyLabels[item.fact || item.cue]);
  for (const key of Object.keys(result.facts)) assert.equal(result.cues[key],undefined);
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|700000|abcdefab|2026-01|@/);
  return result;
}

test('История до удаления учитывается без дублей, чужих заказов и подмены времени', () => {
  const old = order(1,{kind:'owner',version:2});
  old.order.items = [{unit:18055,price:180.55,qty:2,gross:36110}];
  const recent = order(2);
  recent.order.items = [{price:140.70}];
  const gone = {...recent,revision:4,removed:true};
  gone.related.payments = [{id:1,bank_id:bank,expires_at:when,bank_state:'expired'}];
  const bad = order(3);
  bad.events.push({source:'sber',note:'Готова доплата · PRIVATE · 10 ₽'});
  const actual = evidence(gone,[{...bad,revision:5},{...bad,id:'43'},old,{...bad,removed:true}],
    {sms:{attempts:1,uncertain:1,accepted:0,other:true}});
  assert.deepEqual(actual,{facts:{'SKU-01':{fact:'priceGroup',revision:1,conflict:false}},cues:{}});
  const newer = structuredClone(old);
  newer.revision = 2;
  old.order.items[0].gross = 36109;
  assert.deepEqual(evidence(newer,[old]).facts['SKU-01'],{fact:'priceGroup',revision:1,conflict:true});
});

test('Заметки, адрес из профиля, сокращение состава и смена суммы дают только подсказки', () => {
  const row = order();
  row.order.items.push({price:1.5,qty:1,shortage:true});
  row.related.buyer = {email:'PRIVATE@example.invalid'};
  row.events.push({id:1,note:'Готова доплата · PRIVATE · 34,01 ₽',actor:1,changes:[
    {label:'Сумма товаров',from:'115 ₽',to:'110 ₽'},
    {item:{sku:'PRIVATE',fromQty:5,toQty:2}},
    {label:'Комментарий менеджера',from:'Акт возврата денег, спор по возврату',
      to:'Отказ от рассылки. СМС не пришло. Продлить ссылку. Двойное списание.'},
    {label:'Телефон получателя',personal:true,from:'+70000000001',to:''}
  ]});
  const {facts,cues} = evidence(row);
  assert.deepEqual(facts,{});
  assert.deepEqual(Object.keys(cues).sort(),['MSG-01','MSG-02','MSG-04','PAY-04','PAY-05','PAY-06',
    'RET-03','RET-05','RET-07','RET-08','SKU-01']);
});

test('Платёжные события требуют точной формы и источника Сбера', () => {
  const row = order();
  row.events.push({id:11,source:'sber',note:'Готова доплата · PRIVATE · 1\u00a0234,50 ₽'},
    {id:12,source:'sber',note:'Платёж закрыт без списания · PRIVATE · 5 ₽'},
    {id:13,source:'sber',status:'cancelled',note:'Оплата подтверждена · PRIVATE · 42 ₽'});
  const {facts,cues} = evidence(row);
  assert.equal(facts['PAY-04'].fact,'topUp');
  assert.equal(facts['PAY-06'].fact,'latePayment');
  assert.equal(cues['PAY-05'].cue,'closedAttempt');
  row.related.payments.push({bank_id:bank,bank_number:'PRIVATE',expires_at:when});
  assert.equal(evidence(row).facts['PAY-05'].fact,'expired');
  for (const e of row.events) e.source = null;
  assert.deepEqual(evidence(row).facts,{});
  row.events = [{source:'sber',note:'Готова доплата · PRIVATE · 0 ₽'},
    {source:'sber',order_id:41,note:'Готова доплата · PRIVATE · 1 ₽'}];
  assert.deepEqual(evidence(row).facts,{});
});

test('Одна оплата в разных снимках и итоговая банковская запись не создают повторную операцию', () => {
  const before = order(), now = order(2);
  const paid = {bank_id:bank,bank_state:'paid',amount_kopecks:'100'};
  before.related.payments = [paid];
  now.related.payments = [{...paid,bank_id:bank.toUpperCase()},{...paid,bank_id:null}];
  now.related.payment = {state:'paid',bank_id:'OTHER',amount_kopecks:'100'};
  assert.deepEqual(evidence(now,[before]).facts,{});
  now.related.payments.push({...paid,bank_id:'OTHER',amount_kopecks:'300',managed:true,
    total_kopecks:'399',credit_kopecks:'100'});
  const {facts} = evidence(now,[before]);
  assert.equal(facts['PAY-06'].fact,'multiple');
  assert.equal(facts['PAY-04'].conflict,true);
  now.related.payments[2].amount_kopecks = '299';
  assert.equal(evidence(now,[before]).facts['PAY-04'].conflict,false);
  now.related.payments = [];
  now.order.status = 'cancelled';
  assert.equal(evidence(now).facts['PAY-06'].fact,'cancelledPaid');
});

test('Пересчёт допускает только актуальные балансы одного документа до и после правки', () => {
  function balance(revision,total) {
    const row = order(revision);
    row.related.ut = {ref:bank,version:'V'+revision};
    row.related.ut_payment = {ref:bank,total,paid:'300',due:total-300,stale:false,
      source_version:'s:42:confirmed:'+revision+':V'+revision,state:total===300 ? 'paid' : 'extra'};
    return row;
  }
  const first = balance(1,300), next = balance(2,280);
  assert.equal(evidence(next,[first]).facts['PAY-04'].fact,'revisedBalance');
  for (const patch of [{stale:true},{reason:'old'},{source_version:'s:42:confirmed:1:V1'},
    {ref:'OTHER'},{paid:'270'},{due:null}]) {
    const copy = structuredClone(next);
    Object.assign(copy.related.ut_payment,patch);
    assert.deepEqual(evidence(copy,[first]).facts,{});
  }
});

test('История полей контакта восстанавливает пару адресатов только при непрерывной цепочке', () => {
  const row = order(2,{phone:'+70000000001'});
  const item = (from,to) => ({label:'Телефон получателя',personal:true,from,to});
  row.events = [{id:9,changes:[item('+70000000002','+70000000003')]},
    {id:10,changes:[item('+70000000003','')]}];
  assert.equal(evidence(row).facts['MSG-04'].fact,'recipient');
  row.events[1].changes = [item('','+70000000004')];
  assert.equal(evidence(row).cues['MSG-04'].cue,'recipientEdit');
  row.events[0].changes.push({label:'Телефон покупателя',personal:true,from:'+70000000001',to:''});
  assert.equal(evidence(row).facts['MSG-04'].fact,'recipient');
  row.events = [{id:2,actor:11,note:'СМСЦ принял СМС со ссылкой на оплату · Получатель · …1234'}];
  assert.deepEqual(evidence(row).facts,{});
  const {facts} = evidence(row,[],{sms:{attempts:2,accepted:1,uncertain:1,other:true}});
  assert.equal(facts['MSG-02'].conflict,false);
  assert.equal(facts['MSG-04'].conflict,true);
});

test('Сопоставление подтверждённой почты требует квитанцию канала покупателя', () => {
  const message = {channel:'email',status:'sent',recipient:'buyer',attempts:2,verified:true,accepted:true,sent:true};
  const inspect = patch => evidence(order(),[],{messages:[{...message,...patch}]}).facts;
  assert.equal(inspect({})['MSG-01'].fact,'emailPurpose');
  assert.equal(inspect({})['MSG-02'].fact,'messageRetry');
  assert.equal(inspect({accepted:false})['MSG-02'].conflict,true);
  for (const patch of [{sent:false},{accepted:null},{verified:false},{channel:'sms'},{recipient:'other'}])
    assert.equal(inspect(patch)['MSG-01'],undefined);
});

test('Приёмка, поздний документ, выплата и закрытие спора проверяются по одной единице', () => {
  const unit = {kind:'physical',status:'closed',approved:true,accepted:true,closed:true,corrected:true,
    manual:true,warehouse:true,later:true,identified:true,cash:'300',paid:'300',disputed:true,resolved:true};
  const inspect = (...returns) => evidence(order(),[],{returns});
  const {facts} = inspect(unit);
  assert.deepEqual(Object.keys(facts).sort(),['RET-03','RET-05','RET-07','RET-08']);
  const partial = inspect({...unit,warehouse:false,paid:120},{...unit,manual:false,disputed:false,paid:180});
  assert.equal(partial.facts['RET-05'],undefined);
  assert.equal(partial.facts['RET-08'],undefined);
  assert.equal(partial.cues['RET-08'].cue,'dispute');
  assert.equal(inspect({...unit,later:false}).cues['RET-05'].cue,'receiptPair');
  assert.equal(inspect({...unit,identified:false}).facts['RET-07'],undefined);
  assert.equal(inspect({...unit,kind:'shortage'}).facts['RET-03'].fact,'shortage');
  for (const patch of [{issue:'dispute'},{closed:false},{paid:'0'},{corrected:false},{resolved:false}])
    assert.equal(inspect({...unit,...patch}).facts['RET-08'],undefined);
});

test('Банковский возврат не подтверждает приёмку товара или завершение спора', () => {
  const row = order();
  row.related.payments = [{bank_id:bank,bank_state:'partial',amount_kopecks:300,refunded_kopecks:350}];
  assert.deepEqual(evidence(row).facts,{'RET-07':{fact:'refund',conflict:true,revision:1}});
});

test('Профиль отражает нынешние каналы и запрет CRM, без вывода о согласии на рассылку', () => {
  const profile = {personal:true,unlinked:true,email_present:false};
  const lookup = (patch={},row=order()) => evidence(row,[],{contacts:[{...profile,...patch}]});
  assert.equal(lookup().facts['MSG-01'].fact,'noChannels');
  assert.deepEqual(lookup({personal:false}).facts,{});
  assert.equal(lookup({personal:false,stopped:true}).facts['MSG-01'].fact,'contactStop');
  assert.equal(lookup({email_present:true}).cues['MSG-01'].cue,'legacyEmail');
  assert.equal(lookup({telegram:true,unlinked:false}).cues['MSG-01'].cue,'telegramLinked');
  assert.equal(lookup({telegram:true,unlinked:false,digest_off:true}).facts['MSG-01'].fact,'calendarDisabled');
  assert.deepEqual(lookup({},order(1,{version:2})).facts,{});
  assert.deepEqual(lookup({stopped:true},{...order(),removed:true}).facts,{});
});

test('Снятое напоминание требует отмену заказа и запись очереди без квитанции', () => {
  const row = order();
  const msg = {recipient:'buyer',kind:'payment_reminder',status:'cancelled',accepted:false,sent:false,attempts:0};
  const lookup = patch => evidence(row,[],{messages:[{...msg,...patch}]});
  assert.deepEqual(lookup({}).facts,{});
  row.order.status='cancelled';
  row.order.user_id=2;
  row.order.points_used=20;
  row.events.push({id:1,source:'onec',note:'Отмена подтверждена в 1С',status:'cancelled',from_status:'confirmed'});
  row.related.points = [{ref_id:42,user_id:1,amount:20,reason:'refund'}];
  assert.equal(evidence(row).cues['MSG-02'].cue,'cancelledOrder');
  row.related.points[0].user_id=2;
  assert.equal(evidence(row).cues['MSG-02'].cue,'cancelPoints');
  assert.equal(lookup({}).facts['MSG-02'].fact,'reminderStopped');
  for (const patch of [{recipient:'other'},{accepted:true},{accepted:null},{sent:true},{kind:'manual'}])
    assert.deepEqual(lookup(patch).facts,{});
  const staff = evidence(order(),[],{staff:[{reclaimed:true}]});
  assert.deepEqual(staff.facts,{});
  assert.equal(staff.cues['MSG-02'].cue,'staffRetry');
});

test('Продление сотрудником отделено от повторного обращения в банк и смены версии заказа', () => {
  const original = {managed:true,ut_ref:'doc',bank_id:bank,bank_state:'expired',edit_revision:2,amount_kopecks:'300',
    total_kopecks:300,credit_kopecks:0,created_at:when,expires_at:'2026-01-02T00:00:00Z',closed_at:'2026-01-02T00:10:00Z'};
  const second = {...original,bank_id:'new',bank_state:'pending',actor:3,created_at:'2026-01-02T00:15:00Z',
    expires_at:'2026-01-03T00:00:00Z',closed_at:null};
  const lookup = (first,secondPatch) => {
    const row = order();
    row.related.payments = [{...second,...secondPatch},{...original,...first}];
    return evidence(row);
  };
  assert.equal(lookup().facts['PAY-05'].fact,'staffRenewal');
  assert.equal(lookup({bank_state:'review'}).cues['PAY-05'].cue,'reissued');
  for (const patch of [{actor:null},{managed:false},{edit_revision:3},{ut_ref:'other'},{bank_id:bank},
    {total_kopecks:null},{created_at:when},{failed_at:when}]) {
    assert.equal(lookup({},patch).facts['PAY-05'].fact,'expired');
  }
  assert.equal(lookup({invalidated_at:when}).facts['PAY-05'].fact,'expired');
});

test('Поздняя фиксация оплаты требует сохранённую дату подтверждения по той же попытке', () => {
  const row=order();
  row.related.payments=[{managed:true,bank_id:bank,bank_state:'paid',amount_kopecks:200,
    created_at:when,expires_at:'2026-01-02T00:00:00Z',paid_at:'2026-01-02T00:00:01Z'}];
  assert.equal(evidence(row).facts['PAY-05'].fact,'lateConfirmation');
  row.related.payments[0].paid_at=when;
  assert.deepEqual(evidence(row).facts,{});
  const pending = evidence(order(),[],{lateChecks:[{unresolved:true}]});
  assert.deepEqual(pending.facts,{});
  assert.equal(pending.cues['PAY-05'].cue,'expiredPending');
});

const tables = {
  ord_events:'order_id snapshot',
  orders:'id user_id',
  users:'id role is_admin staff_login desk_guest tg_chat_id tg_freq email desk_contact_id',
  analytics_actions:'id subject result',
  tg_admin_orders:'order_id attempts',
  order_payment_links:'order_id managed bank_id bank_state expires_at bank_checked_at closed_at paid_at',
  msg_contacts:'user_id email email_verified_at orders_email repeat_email marketing_email care_email',
  msg_outbox:'id order_id channel recipient kind status attempts sent_at user_id destination',
  msg_receipts:'envelope accepted_at',
  ret_claims:'id order_id kind status approved_at closed_at',
  ret_units:'id order_id claim_id manual external accepted_at issue corrected_at cash voided kept',
  ret_events:'id claim_id action info',
  ret_payouts:'unit_id origin operation amount paid_at'
};
test('Запросы к необязательным таблицам зависят от наличия всех используемых полей', async () => {
  const queries = [];
  const db = {async query(sql) {
    assert.match(sql,/^SELECT /);
    assert.doesNotMatch(sql,/\b(?:INSERT|UPDATE|DELETE|GRANT|CREATE|TRUNCATE|LOCK|MERGE|COPY|ALTER|DROP|CALL|EXECUTE|password_hash|form_url|checkout_key)\b|;/i);
    queries.push(sql);
    return {rows:[{order_id:42},{order_id:null}]};
  }};
  const all = () => new Map(Object.entries(tables).map(([k,v]) => [k,new Set(v.split(' '))]));
  assert.deepEqual(new Set(names),new Set(all().keys()));
  assert.equal((await loadHistory(db,new Map())).size,0);
  assert.equal(queries.length,0);
  const result = await loadHistory(db,all());
  assert.deepEqual([...result.keys()],['42']);
  assert.deepEqual(result.get('42'),{contacts:[{}],staff:[{}],lateChecks:[{}],snapshots:[{}],messages:[{}],returns:[{}]});
  assert.equal(queries.length,6);
  const profile = queries.find(sql=>sql.includes('public.users '));
  assert.match(profile,/coalesce\('c'\|\|u\.desk_contact_id,'u'\|\|u\.id\)/);
  assert.match(profile,/ORDER BY a\.id DESC LIMIT 1/);
  assert.match(profile,/u\.role='breeder' AND NOT u\.is_admin AND u\.staff_login IS NULL/);
  assert.doesNotMatch(profile,/tg_user_id|tg_digest_date|a\.note|u\.phone/);
  for (const [table,fields] of all()) {
    for (const field of fields) {
      const incomplete = all();
      incomplete.get(table).delete(field);
      queries.length=0;
      await loadHistory(db,incomplete);
      const sql = queries.join('\n');
      if (table==='msg_outbox' && ['destination','user_id'].includes(field)) {
        assert.ok(!sql.includes('public.msg_contacts'));
      } else if (table==='users' && ['desk_contact_id','tg_chat_id','tg_freq','email'].includes(field)) {
        assert.ok(!sql.includes('u.'+field));
        if (field==='desk_contact_id') assert.ok(!sql.includes('public.analytics_actions'));
      } else assert.ok(!sql.includes('public.'+table+' '),table+'.'+field);
    }
  }
});
