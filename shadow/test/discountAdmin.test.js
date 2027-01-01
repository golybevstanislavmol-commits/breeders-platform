'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {openStore}=require('../store.cts');
const {build}=require('../catalog.cts');
const admin=require('../discountAdmin.cts');
const prices=require('../discountPrice.mts');

const now=Date.parse('2030-05-01T09:00:00Z');
function catalog(){
  const rows=Array.from({length:30},(_,n)=>({
    id:n+1,sku:'SKU'+(n+100),name:'Сухой корм '+n,brand:n<2?'Fint':'Лапка',
    pack:n===1?'10 кг':'1 кг',linked:true,cents:n===1?11299:11201+n,active:true,
    onec_ref:'private-item',onec_pack:'private-pack',onec_units:1
  }));
  return build({rows,source:'test',readOnly:true,expected:rows.length,
    excluded:[{...rows[0],id:31,cents:0,sku:'manual',unpriced:true}]},'test',now);
}
function fixture(t){
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  t.after(()=>store.close());
  const session={role:'admin',token:'token',identity:{id:1,role:'admin'}};
  const ctx={session,store,now,snapshot:catalog(),nonce:'nonce',send:(status,body)=>({status,body}),
    redirect:url=>({status:303,url})};
  const post=(b,overrides)=>admin.handle({...ctx,post:true,b,...overrides});
  const list=fields=>JSON.parse(admin.products({...ctx,params:new URLSearchParams({browse:'1',...fields})}).body);
  const p=list({q:'SKU101'}).items[0];
  const save={action:'save',revision:'0',id:'',name:'Майская <скидка>',percent:'12',start:'2030-05-01T12:00',
    end:'2030-05-03T12:20',owner:'1',desk:'1',items:JSON.stringify([[p.id,p.stamp]])};
  return {ctx,post,list,save,read:()=>admin.read(store)};
}
test('Подбор скидки использует фасовки и фильтры заказа, без товаров с ручной ценой',t=>{
  const {ctx,list,post}=fixture(t);
  const editor=post({action:'new',revision:'0'});
  const version=require('node:crypto').createHash('sha256').update(admin.client).digest().readUIntBE(0,6);
  assert.ok(editor.body.includes('/discountAdminClient.js?v='+version+'"'));
  const manager={...ctx,session:{role:'manager'}};
  assert.equal(admin.handle(manager).status,403);
  assert.equal(admin.products(manager).status,403);
  const form=post({action:'new',revision:'0'});
  assert.equal(form.status,200);
  assert.match(form.body,/id="df-picker"/);
  assert.match(form.body,/id="df-filters"/);
  assert.match(form.body,/Покупатель увидит это название на странице товара/);
  assert.match(form.body,/name="start" value="2030-05-01T12:00"/);
  const first=list({});
  assert.equal(first.total,30);
  assert.equal(first.items.length,25);
  assert.equal(list({offset:first.next}).items.length,5);
  assert.equal(list({all:'1'}).items.length,30);
  const filtered=list({brand:'Fint',all:'1'});
  assert.equal(filtered.total,2);
  assert.equal(filtered.items.find(p=>p.id===2).pack,'10 кг');
  assert.deepEqual(Object.fromEntries(filtered.items.map(p=>[p.sku,p.price])),{SKU100:112.01,SKU101:112.99});
  assert.doesNotMatch(JSON.stringify(first),/private|onec_ref|onec_pack/);
  assert.equal(list({q:'manual'}).items.length,0);
  assert.ok(list({facets:'1'}).groups.some(g=>g.key==='brand'&&g.values.some(v=>v.label==='Fint'&&v.count===2)));
});
test('Версии, история с автором, область действия и управление датами в Москве',t=>{
  const {ctx,post,save,read}=fixture(t);
  assert.deepEqual(post(save),{status:303,url:admin.path});
  const initial=read(),c=initial.campaigns[0];
  assert.equal(initial.revision,1);
  assert.equal(c.start,now);
  assert.equal(c.stoppedAt,now);
  assert.deepEqual(c.items,[{id:2,sku:'SKU101',pack:'10 кг'}]);
  assert.deepEqual(c.roles,['owner']);
  assert.deepEqual(c.channels,['desk']);
  assert.equal(c.history.length,1);
  assert.deepEqual(prices.active(ctx.store,now),[]);
  const ref={id:c.id,revision:'1'};
  const lead={session:{role:'lead',identity:{id:4,role:'lead'}},authorName:'Главный сотрудник'};
  assert.equal(post({...ref,action:'enable'},lead).status,303);
  assert.equal(post({...ref,action:'stop'}).status,409);
  assert.equal(read().campaigns[0].stoppedAt,null);
  const active=prices.active(ctx.store,now),product={...c.items[0],cents:11299};
  assert.equal(prices.quote(active,product,'owner','desk').cents,9943);
  assert.equal(prices.quote(active,product,'breeder','desk').percent,0);
  assert.equal(prices.quote(active,product,'owner','shop').percent,0);
  assert.equal(prices.quote(active,{...product,pack:'1 кг'},'owner','desk').percent,0);
  const current=admin.handle(ctx);
  assert.match(current.body,/Действующие · 1/);
  assert.match(current.body,/Майская &lt;скидка&gt;/);
  assert.match(current.body,/Главный сотрудник/);
  assert.equal(post({...ref,revision:'2',action:'stop'},{snapshot:null}).status,303);
  const edit={...save,id:c.id,revision:'3',start:'2030-05-02T14:45',percent:'25',enabled:'1',shop:'1',breeder:'1'};
  assert.equal(post(edit).status,303);
  assert.equal(post({...edit,revision:'4'}).status,303);
  const {revision,campaigns:[updated]}=read();
  assert.equal(revision,4);
  assert.equal(updated.history.length,4);
  assert.match(updated.history[0].changes.join(' '),/12% → 25%/);
  assert.deepEqual(updated.roles,['owner','breeder']);
  assert.deepEqual(updated.channels,['shop','desk']);
  assert.match(admin.handle(ctx).body,/Запланированные · 1/);
  assert.match(admin.handle({...ctx,now:updated.end}).body,/Завершённые · 1/);
  assert.equal(post({...ref,revision:'4',action:'stop'},{now:updated.end}).status,409);
});
test('Проверка входных данных и точной фасовки при сохранении и повторном включении',t=>{
  const {ctx,post,save,read}=fixture(t);
  for(const fields of [{percent:'0'},{percent:'-10'},{percent:'100'},{percent:'50.5'},{owner:undefined},
    {desk:'0'},{name:'  '},{items:'[]'},{start:'2030-02-30T12:00'},{end:save.start},{end:'2029-04-30T17:00'}])
    assert.equal(post({...save,...fields}).status,422);
  const [item]=JSON.parse(save.items);
  for(const items of [null,[item,item],[[999,item[1]]],[[item[0],'invalid']]])
    assert.equal(post({...save,items:JSON.stringify(items)}).status,409);
  assert.equal(read().revision,0);
  assert.equal(post(save).status,303);
  const {id}=read().campaigns[0];
  require('../deskLookup.cts').catalog(ctx.snapshot).find(p=>p.id===2).pack='15 кг';
  assert.equal(post({...save,id,revision:'1'}).status,409);
  assert.equal(post({action:'enable',id,revision:'1'}).status,409);
  assert.equal(read().revision,1);
  assert.equal(post({action:'edit',id,revision:'1'}).status,200);
});

test('Редактор сохраняет поля и фасовки после ошибки, экранирует данные и разделяет формы',t=>{
  const {ctx,post,save,read}=fixture(t);
  const hostile='"><img src=x onerror=alert(1)>';
  require('../deskLookup.cts').catalog(ctx.snapshot).find(p=>p.id===2).name=hostile;
  const draft={...save,name:hostile,enabled:'1'};
  const {status,body}=post({...draft,end:draft.start});
  assert.equal(status,422);
  assert.equal(read().revision,0);
  assert.match(body,/Проверьте даты и время/);
  assert.doesNotMatch(body,/<img src=x|private-item|private-pack/);
  const form=body.match(/<form id="da-editor".*?<\/form>/s)[0];
  assert.match(form,/name="token" value="token"/);
  assert.match(form,/name="revision" value="0"/);
  assert.match(form,/name="name" value="&quot;&gt;&lt;img/);
  assert.match(form,/data-choices="[^"]*SKU101[^"]*&lt;img/);
  assert.match(form,/name="percent" value="12"/);
  for(const key of ['owner','desk','enabled','breeder','shop']){
    const field=form.match(new RegExp('<input[^>]*name="'+key+'"[^>]*>'))[0];
    assert.equal(field.includes('checked'),['owner','desk','enabled'].includes(key));
  }
  assert.doesNotMatch(form,/id="df-filters"/);
  assert.equal(body.match(/id="df-filters"/g).length,1);
  assert.equal(body.match(/id="df-picker"/g).length,1);
  assert.equal(post(draft,{authorName:hostile}).status,303);
  const list=admin.handle(ctx).body;
  assert.doesNotMatch(list,/<img src=x/);
  assert.match(list,/value="stop"/);
  const ended=admin.handle({...ctx,now:read().campaigns[0].end}).body;
  assert.match(ended,/Завершённые · 1/);
  assert.doesNotMatch(ended,/value="(?:stop|enable)"/);
});

test('Ярлык относится только к выбранной скидке и обновляется без смены цен',t=>{
  const {post,save,read,ctx}=fixture(t);
  for(const flag of ['#fff','__proto__','blue',null,['red','yellow']])
    assert.equal(post({...save,flag}).status,422);
  const fields={...save,enabled:'1',shop:'1',breeder:'1'};
  assert.equal(post(fields).status,303);
  const [original]=read().campaigns;
  assert.equal(original.flag,'none');
  const {id}=original;
  const project=role=>prices.project(ctx.snapshot,read().campaigns,role).products.find(p=>p.sku==='SKU101');
  const roles=['owner','breeder','manager','lead','admin'];
  const initial=roles.map(project);
  for(const p of initial){
    assert.equal(p.discount.percent,12);
    assert.equal(p.discount.flag,undefined);
  }
  for(const flag of ['red','yellow','none']){
    const revision=String(read().revision);
    assert.equal(post({...fields,id,revision,flag}).status,303);
    assert.equal(read().campaigns[0].history[0].changes.length,1);
    for(const [i,role] of roles.entries()){
      const p=project(role);
      assert.equal(p.discount.flag,flag==='none'?undefined:flag);
      assert.equal(p.discount.cents,initial[i].discount.cents);
      assert.equal(p.discount.before,initial[i].discount.before);
    }
  }
});
