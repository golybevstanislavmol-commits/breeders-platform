'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {openStore}=require('../store');
const {web}=require('../http');
const {build}=require('../catalog');
const {stamp}=require('../history');

async function fixture(t){
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  t.after(()=>store.close());
  const u={id:15,phone:'+79000000001',role:'breeder',name:'Тест',verified:[],epoch:4};
  const other={...u,id:17,role:'owner',phone:'+79000000002'};
  const item={ref:randomUUID(),packRef:randomUUID(),name:'Сухой корм',sku:'25',qty:1,price:500,pack:1};
  const orders=[1,2].map(id=>({id,num:'УТ-'+id,ref:randomUUID(),primary:u.phone,name:u.name,phones:[u.phone],
    currency:'руб.',posted:true,total:500,status:'Закрыт',date:'2024-03-02T12:00:00+03:00',lines:[item]}));
  const data={orders,customers:[u,other],contacts:[],managers:[],direct:{state:'ok',count:0,partial:false}};
  const row={id:'100',events:[],related:{buyer:u},order:{id:100,user_id:u.id,items:[],details:{kind:'breeder'},total:1,
    status:'delivered',created_at:'2025-06-02T08:00:00Z',manager_note:'privileged'}};
  store.page([row]);store.publish({count:1,readOnly:true,source:'test'},new Date().toISOString());
  const snapshot=build({readOnly:true,source:'test',expected:1,rows:[{id:25,sku:'25',name:item.name,brand:'Корм',
    pack:'2 кг',cents:65000,linked:true,onec_ref:item.ref,onec_pack:item.packRef,onec_units:1}]},'test',Date.now());
  const desk={stocks:async()=>new Map(),buyers:{client:async subject=>subject==='u15'?{subject,...u}:null}};
  const history=require('../historySync').create(store,{},{
    load:async()=>data,direct:{refresh:async s=>s}});
  await history.refresh();
  const owner={id:'7',epoch:1};
  const server=web({history,store,desk,status:()=>({...store.status(),matched:true,owner:true,readOnly:true,training:false}),
    catalog:()=>snapshot,access:{login:async (n,p)=>n==='root'&&p==='test'?owner:null,current:async v=>v?.id===owner.id&&v.epoch===owner.epoch}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();server.closeAllConnections()});
  const origin='http://127.0.0.1:'+server.address().port;
  async function visit(path,expected,session,fields){
    const r=await fetch(origin+path,{redirect:'manual',headers:{origin,cookie:session?.cookie||''},
      ...(fields&&{method:'POST',body:new URLSearchParams({token:session?.token||'',...fields})})});
    assert.equal(r.status,expected,path);
    const body=await r.text();
    return {body,cookie:r.headers.get('set-cookie')?.split(';')[0]||session?.cookie,
      token:body.match(/name="token" value="([^"]+)"/)?.[1]||session?.token,to:r.headers.get('location')};
  }
  async function enter(phone,password){
    const s=await visit('/login',303,null,{phone,password});
    return visit(s.to,200,s);
  }
  const admin=await enter('root','test');
  async function issue(person){
    const page=await visit('/history/access',200,admin,{uid:person.id,role:person.role,stamp:stamp(person),action:'issue',version:'none'});
    return enter('customer.'+person.id,page.body.match(/value="([\w-]{43})" autocomplete="off" spellcheck/)[1]);
  }
  return {store,snapshot,desk,history,u,other,admin,visit,issue,enter};
}
test('Общая лента и личные кабинеты. Админ подтверждает, переносит и отзывает. Старые формы и чужие сессии закрыты',async t=>{
  const {store,history,u,other,visit,admin,issue,enter}=await fixture(t);
  const customer=await issue(u),second=await issue(other);
  const testAccount=await visit('/roles',200,admin,{role:'manager',version:'none',action:'issue'});
  const manager=await enter('shadow.manager',testAccount.body.match(/value="([\w-]{43})" readonly autocomplete="off" spellcheck/)[1]);
  const orders=(await visit('/',200,manager)).body;
  assert.ok(orders.indexOf('/orders/100')<orders.indexOf('/history/a1'));
  assert.match((await visit('/history/a1',200,manager)).body,/Повторить заказ/);
  await visit('/history/report',200,manager);
  await visit('/history/review',403,manager);
  await visit('/history/a1/compare',403,manager);
  await visit('/history/review',200,admin);
  await visit('/history/a1/compare',200,admin,{q:u.phone});
  await visit('/history/u15',200,admin);
  for(const session of [customer,second]){
    await visit('/history/a1',403,session);
    assert.doesNotMatch((await visit('/purchases',200,session)).body,/УТ-1|privileged/);
  }
  const decide=(scope,who)=>{
    const v=history.current();
    return {scope,ref:'a1',...(who&&{uid:who.id}),action:who?'link':'separate',proof:v.proof(v.byId.get('a1'),scope,who)};
  };
  const b=decide('group',u);
  await visit('/history/confirm',403,manager,b);
  await visit('/history/confirm',403,admin,{...b,token:'wrong'});
  await visit('/history/confirm',303,admin,b);
  await visit('/history/confirm',409,admin,b);
  assert.match((await visit('/purchases?source=archive',200,customer)).body,/УТ-1/);
  assert.doesNotMatch((await visit('/purchases?source=site',200,customer)).body,/УТ-1/);
  await visit('/cart',403,second,{action:'repeatPurchase',ref:'a1',kind:other.role});
  await visit('/cart',303,customer,{action:'repeatPurchase',ref:'a1',kind:u.role});
  await visit('/history/confirm',303,admin,decide('order',other));
  assert.doesNotMatch((await visit('/purchases',200,customer)).body,/УТ-1/);
  assert.match((await visit('/purchases',200,second)).body,/УТ-1/);
  await visit('/history/confirm',303,admin,decide('order'));
  await visit('/cart',403,second,{action:'repeatPurchase',ref:'a1',kind:other.role});
  const version=store.profiles.get('history/access/15').version;
  await visit('/history/access',303,admin,{uid:15,version,action:'revoke',stamp:stamp(u)});
  await visit('/purchases',303,customer);
  other.epoch++;
  await history.refresh();
  await visit('/purchases',303,second);
});
test('Приватная проверка проходит без выдачи паролей, записей на диск и раскрытия данных',async t=>{
  const ctx=await fixture(t);
  const result=await require('../historyProbe').check(ctx);
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.doesNotMatch(JSON.stringify(result),/УТ-1|790000|Тест|privileged|Корм/);
  assert.equal(ctx.store.profiles.get(require('../history').key),null);
  await ctx.visit('/catalog-summary',403);
});
