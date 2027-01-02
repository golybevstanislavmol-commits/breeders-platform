'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {editRecord}=require('../deskRepeat.cts');
const {page,submit,editDraft}=require('../desk.cts');
const {checkout}=require('../v2Checkout.cts');
const {terms}=require('../deskTerms.mts');

const {fixture,reopened,subject,manager,key}=require('./changeFixture');

test('Редактор фиксирует привязку, склад, получение и оплату. Доставка, получатель, цена и серии из заказа',async t=>{
  const form=await fixture();
  const {html,change,b,repeat}=form;
  assert.match(html,/href="\/v2\/orders\/[0-9a-f-]+">К заказу/);
  assert.doesNotMatch(html,/Черновик заказа|Новый заказ|id="df-change"|name="order_manager"/);
  assert.match(html,/Назначенный менеджер/);
  assert.match(html,/name="orderWarehouse" disabled/);
  assert.match(html,/name="payment" disabled/);
  assert.match(html,/<input\b(?=[^>]*name="method")(?=[^>]*value="pickup")[^>]*\sdisabled\b/);
  for(const value of ['Сохранить примечание','Позвонить заранее','Примерная, 1','0021','2099-12-31','Получатель','+79000000002'])
    assert.ok(html.includes(value),value);
  assert.equal(repeat.lines[0].customPrice,'310');
  assert.deepEqual(repeat.lines[0].seriesChoice,[{key,packs:1}]);
  const worker=checkout();
  t.after(()=>worker.close());
  let saved=0;
  const ctx={...form,checkout:worker,orders:{submit:()=>assert.fail('Новый заказ')},orderAccess:{},revise:async r=>{
    saved++;
    assert.deepEqual(r.change,change);
    const {record}=r;
    assert.equal(record.id,change.id);
    assert.equal(record.buyerSubject,subject);
    assert.equal(record.details.onec_manager_id,manager.id);
    assert.equal(record.details.intercom,'0021');
    assert.equal(record.details.payment,'qr_cash');
    assert.equal(record.details.onecNotes.order,'Сохранить примечание');
    assert.equal(record.details.recipientPhone,'+79000000002');
    assert.equal(record.total,1130);
    const [l]=record.items;
    assert.equal(l.unit,31000);
    assert.equal(l.base_price,365);
    assert.ok(l.manual&&l.manualPrice);
    assert.equal(l.shortage,2);
    assert.equal(l.seriesChoice[0].key,key);
    return {url:repeat.href};
  }};
  for(const fields of [{payment:'online'},{subject:'u99'},{repeat_id:'1'},{method:'pickup'},
    {order_manager:'8:1'},{orderWarehouse:'Краснодар'},{expected_delivery:'0'},{date:'2099-12-30'},{date:''},{slot:'9:00–14:00'}])
    assert.ok((await submit({...ctx,b:{...b,...fields}})).error);
  assert.equal(saved,0);
  const results=await Promise.all([submit(ctx),submit(ctx)]);
  assert.deepEqual(results,[{url:repeat.href},{url:repeat.href}]);
  assert.equal(saved,1);
  assert.ok((await submit({...ctx,b:{...b,flat:'10'}})).error);
});

test('Только для старого заказа сохраняется ранее включённый способ оплаты',async()=>{
  const {html,b,options,session}=await fixture('site');
  assert.match(html,/href="\/orders\/42">К заказу/);
  assert.match(html,/value="cash"[^>]+selected/);
  assert.doesNotMatch(html,/value="qr_cash"|value="online"/);
  const entry=session.forms.get(b.key);
  const verify=(entry,payment='cash')=>terms(options,{...b,payment},930,entry);
  assert.equal(verify(entry).payment,'cash');
  assert.ok(verify(entry,'online').error);
  assert.ok(verify({...entry,change:null}).error);
  assert.ok(verify({...entry,change:{source:'ledger'}}).error);
});

test('Привязки сверяются заново. Нет редактора для клиента, неизвестной версии и закрытого профиля',async()=>{
  const ctx=await fixture();
  assert.equal(await editRecord({...ctx,session:{role:'breeder'}}),null);
  assert.equal(await editRecord({...ctx,change:{...ctx.change,version:0}}),null);
  ctx.desk.buyers.client=async()=>({subject,stopped:true});
  assert.equal(await editRecord(ctx),null);
});

test('Редактор не подставляет частную подпись адреса из перенесённого заказа',async()=>{
  const ctx=await fixture('site');
  const d=ctx.record.details;
  d.addr={city:d.city,street:d.street,label:'Частная подпись'};
  d.addr_label=d.addr.label;
  const {repeat}=await editRecord(ctx);
  assert.equal(repeat.details.addr.street,d.street);
  assert.doesNotMatch(JSON.stringify(repeat.details.addr),/Частная подпись/);
  assert.equal(d.addr.label,'Частная подпись');
});

function autosave(ctx){
  const {session,b,change,html}=ctx;
  const fields={city:b.city,street:b.street,flat:'055',addr_label:'Загородный дом',r_name:'Имя при правке',who:'other',
    onec_comment:'Правка до обновления',payment:'online',method:'pickup',orderWarehouse:'Краснодар'};
  return {op:'draft',seq:'1',key:b.key,token:session.token,version:String(change.version),
    revision:html.match(/data-revision="([\w-]{43})"/)[1],
    draft:JSON.stringify({fields,lines:JSON.parse(b.lines),address:'Москва, ул. Лесная'})};
}

test('Черновик привязан к форме и сеансу. Новейшая правка переживает обновление, удаление необратимо для старых вкладок',async()=>{
  const ctx=await fixture(),{session}=ctx,b=autosave(ctx);
  assert.match(ctx.html,/src="\/deskDraft.js/);
  for(const change of [{token:'x'},{key:randomUUID()},{revision:'x'.repeat(43)},{version:'3'},
    {seq:'0'},{draft:'{}'},{draft:b.draft.replace('Загородный дом','я'.repeat(41))},
    {draft:JSON.stringify({fields:{subject:'u99'},lines:[]})}]){
    assert.ok(editDraft(session,{...b,...change}).error);
  }
  assert.equal(session.forms.get(b.key).draft,undefined);
  assert.ok(editDraft(session,{...b,seq:'2'}).savedAt);
  assert.ok(editDraft(session,{...b,draft:b.draft.replace('055','063')}).savedAt);
  const second=await reopened(ctx);
  assert.match(second,/Правка до обновления/);
  assert.match(second,/Москва, ул. Лесная/);
  assert.equal(editDraft(session,{...b,seq:'3'}).lockLost,true);
  const [key,entry]=[...session.forms].at(-1);
  const {fields,lines}=entry.draft;
  assert.equal(fields.flat,'055');
  assert.equal(fields.addr_label,'Загородный дом');
  assert.equal(fields.payment,undefined);
  assert.equal(fields.orderWarehouse,undefined);
  assert.equal(fields.method,undefined);
  assert.equal(lines[0].qty,3);
  assert.equal(lines[0].customPrice,'310');
  assert.ok(lines[0].seriesChoice[0].key);
  assert.deepEqual(editDraft(session,{...b,key,op:'discard'}),{ok:true});
  assert.equal(editDraft(session,{...b,key,seq:'4'}).lockLost,true);
  assert.doesNotMatch(await reopened(ctx),/Правка до обновления/);
  assert.doesNotMatch(page(ctx.options,session),/data-trial-edit|deskDraft.js|id="df-draft"/);
  const create=[...session.forms.keys()].at(-1);
  assert.ok(editDraft(session,{...b,key:create}).error);
});

test('Нет переноса правок в другую версию заказа, учётную запись или сеанс',async()=>{
  for(const identity of ['version','origin','user','session']){
    const ctx=await fixture('site'),b=autosave(ctx);
    assert.ok(editDraft(ctx.session,b).savedAt);
    if(identity==='version')ctx.change.version++;
    if(identity==='origin')ctx.change.origin='another-import';
    if(identity==='user')ctx.session.identity.id=15;
    if(identity==='session')ctx.session={...ctx.session,token:randomUUID(),forms:new Map()};
    assert.doesNotMatch(await reopened(ctx),/Правка до обновления/);
    assert.ok(editDraft(ctx.session,b).error);
  }
});

test('Быстрое обновление принимает последнюю правку при пересечении GET и завершающего POST',async()=>{
  const ctx=await fixture(),b=autosave(ctx);
  assert.ok(editDraft(ctx.session,b).savedAt);
  const next=reopened(ctx);
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(editDraft(ctx.session,{...b,seq:'2',final:'1',
    draft:b.draft.replace('Правка до обновления','Послали при закрытии страницы')}).savedAt);
  assert.match(await next,/Послали при закрытии страницы/);
  assert.ok(editDraft(ctx.session,{...b,seq:'3'}).error);
});

async function persisted(t){
  const secret=()=>require('node:crypto').randomBytes(32).toString('base64url');
  const store=require('../store.cts').openStore(':memory:',secret());
  t.after(()=>store.close());
  const ctx=await fixture(),sid=secret(),origin='https://shadow.invalid';
  let now=Date.now();
  const start=()=>require('../sessions.mts').create({storage:store.sessions,clock:()=>now});
  Object.assign(ctx.session,{origin,expires:now+3*86400000});
  const sessions=start();
  sessions.set(sid,ctx.session);
  const b=autosave(ctx);
  assert.ok(editDraft(ctx.session,{...b,password:'not-a-field'}).savedAt);
  const restart=(elapsed=0)=>{
    now+=elapsed;
    ctx.session=start().resume(sid,origin,now);
    return ctx.session;
  };
  return {ctx,b,restart,sessions,sid};
}

test('Перезапуск сохраняет черновик на сутки, но старая форма ничего не отправляет. Отказ сохраняется',async t=>{
  const {ctx,b,restart}=await persisted(t);
  const session=restart();
  const [saved]=session.forms.values();
  assert.deepEqual(Object.keys(saved).sort(),['change','draft','draftRevision','flushed','repeat']);
  assert.doesNotMatch(JSON.stringify(saved),/not-a-field/);
  assert.equal(editDraft(session,b).lockLost,true);
  assert.match((await submit(ctx)).error,/устарела/);
  assert.match(await reopened(ctx),/Правка до обновления/);
  const key=[...session.forms.keys()].at(-1);
  assert.deepEqual(editDraft(session,{...b,key,op:'discard'}),{ok:true});
  restart();
  assert.doesNotMatch(await reopened(ctx),/Правка до обновления/);
});
test('После перезапуска просроченная или изменённая ревизия не восстанавливается',async t=>{
  const {ctx,restart}=await persisted(t);
  restart();
  ctx.change.version++;
  assert.doesNotMatch(await reopened(ctx),/Правка до обновления/);
  ctx.change.version--;
  restart(86401000);
  assert.doesNotMatch(await reopened(ctx),/Правка до обновления/);
});
test('После смены роли или выхода запоздалое сохранение не возвращает старый доступ',async t=>{
  const {ctx,sessions,sid,restart}=await persisted(t);
  const stale=ctx.session;
  sessions.set(sid,{...stale,role:'owner',identity:{id:12},token:randomUUID(),forms:undefined});
  stale.saveDrafts();
  const session=restart();
  assert.equal(session.role,'owner');
  assert.equal(session.forms,undefined);
  sessions.delete(sid);
  stale.saveDrafts();
  assert.equal(restart(),null);
});
test('Завершённая правка снимает черновик и после перезапуска',async t=>{
  const {ctx,restart}=await persisted(t);
  const worker=checkout();
  t.after(()=>worker.close());
  const result=await submit({...ctx,checkout:worker,revise:async()=>({url:'/done'})});
  assert.equal(result.url,'/done');
  restart();
  assert.doesNotMatch(await reopened(ctx),/Правка до обновления/);
});
