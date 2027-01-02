'use strict';
const {issuedPassword}=require('../probeFields.cts');
// Synthetic identities, a private in-memory mirror and loopback HTTP only.
// Intercept order submission before checkout so the tests cannot make writes.
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {openStore}=require('../store.cts');
const {build}=require('../catalog.cts');
const {web}=require('../http.cts');

async function fixture(t,desk={}){
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  const buyer={id:15,role:'breeder',name:'Тестовая запись',phone:'+79000000015',verified:[],epoch:4};
  const other={...buyer,id:16,phone:'+79000000016'};
  const guest={...buyer,id:18,phone:'+79000000018',guest:true,staffOnly:true,blocked:true};
  const customers=[buyer,other,guest];
  const rows=customers.map(u=>({id:String(u.id),events:[],related:{buyer:{...u,desk_guest:!!u.guest}},
    order:{id:u.id,user_id:u.id,items:[],details:{kind:u.role},total:1,status:'delivered',created_at:'2024-11-01'}}));
  store.page(rows);store.publish({count:rows.length,readOnly:true,source:'test'},new Date().toISOString());
  const history=require('../historySync.cts').create(store,{},{
    load:async()=>({customers,orders:[],contacts:[],managers:[]}),direct:{refresh:async x=>x}});
  await history.refresh();
  const snapshot=build({readOnly:true,source:'test',expected:1,rows:[{id:11,sku:'SKU',name:'Товар',pack:'1 кг',brand:'Тест',
    linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1,cents:10500}]},'test',Date.now());
  const admin={id:'1',epoch:'3'};
  const access={
    login:async (name,password)=>name==='administrator'&&password==='test'?admin:null,
    current:async user=>user?.id===admin.id&&user.epoch===admin.epoch
  };
  const identities=new Map();
  for(const [name,id,role] of [[buyer.phone,15,'breeder'],[other.phone,16,'breeder'],
    ['sales.rep',19,'manager'],['team.lead',20,'lead'],['new.user',21,'applicant']]){
    identities.set(name,{live:true,id:String(id),epoch:'4',staffEpoch:'2',version:'rev-'+id,role,
      ...(role==='breeder'&&{customerId:id})});
  }
  const logins=[],scopes=[];
  const liveAccess={
    customerIdentity:async buyer=>identities.get(buyer.phone),
    employees:async role=>[...identities.values()].filter(i=>i.role===role)
      .map(i=>({role,id:Number(i.id),name:'Сотрудник '+i.id})),
    employeeIdentity:async(id,role)=>{
      const identity=[...identities.values()].find(i=>i.id===id&&i.role===role);
      return identity&&{...identity,name:'Сотрудник '+id};
    },
    isOwner:name=>name==='administrator',
    login:async (name,password)=>{logins.push(name);return password==='test'&&identities.get(name)||null},
    current:async user=>[...identities.values()].some(u=>user.id===u.id&&user.version===u.version)
  };
  const shop=require('../shop.cts'),handle=shop.handle;
  t.mock.method(shop,'handle',ctx=>{scopes.push(ctx.orderAccess);return handle(ctx)});
  t.mock.method(require('../desk.cts'),'submit',async ctx=>{scopes.push(ctx.orderAccess);return {error:'Проверка остановлена'}});
  const server=web({history,store,access,liveAccess,desk,catalog:()=>snapshot,
    status:()=>({...store.status(),owner:true,readOnly:true,matched:true,training:false})});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{server.close();server.closeAllConnections();store.close()});
  const origin='http://127.0.0.1:'+server.address().port;
  async function visit(path,expected,session,fields){
    const response=await fetch(origin+path,{redirect:'manual',headers:{origin,cookie:session?.cookie||''},
      ...(fields&&{method:'POST',body:new URLSearchParams({token:session?.token||'',...fields})})});
    const body=await response.text();
    assert.equal(response.status,expected,path);
    return {body,cookie:response.headers.get('set-cookie')?.split(';')[0]||session?.cookie,
      token:body.match(/name="token" value="([^"]+)"/)?.[1]||session?.token,to:response.headers.get('location')};
  }
  async function login(phone,password='test'){
    const session=await visit('/login',303,null,{phone,password,start:'account'});
    return visit(session.to,200,session);
  }
  async function issue(session,role,version='none'){
    const page=await visit('/roles',200,session,{action:'issue',role,version});
    return login('shadow.'+role,issuedPassword(page.body));
  }
  const change=async(session,role,subject)=>{
    await visit('/preview',303,session,{role,action:'start',...(subject&&{subject})});
    return visit('/account',200,session);
  };
  const scope=async (session,staff=false)=>{
    if(staff)await visit('/manager/v2-orders/new',409,session,{});
    else await visit('/cart',200,session);
    return scopes.at(-1);
  };
  return {origin,store,history,admin,access,liveAccess,snapshot,buyer,other,identities,logins,visit,login,issue,change,scope};
}

module.exports={fixture};
