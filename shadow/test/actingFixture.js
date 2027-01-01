'use strict';
// Local HTTP server with disposable role sessions. No upstream services.
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {web}=require('../http.cts');
const {build}=require('../catalog.cts');
const {openStore}=require('../store.cts');

async function setup(t){
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  const rows=[7,8].map(id=>({id:String(id),events:[],order:{id,user_id:id,status:'delivered',
    total:'101.50',details:{kind:'breeder'},items:[{product_id:11,sku:'S',name:'Пакет '+id,qty:1,price:101.5}]},
    related:{buyer:{id,name:'Имя <'+id+'>',phone:'+7900000000'+id,kennel:'Питомник '+id}}}));
  function publish(){
    store.page(rows);
    store.publish({count:2,source:'test',readOnly:true},new Date().toISOString());
  }
  publish();
  const snapshot=build({expected:1,source:'test',readOnly:true,rows:[{id:11,sku:'S',name:'Корм',brand:'Тест',
    cents:10900,pack:'10 кг',linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1}]},'test',Date.now());
  const warehouses=[{id:'Варшавка',name:'Москва'},{id:'СПБ',name:'Санкт-Петербург'}];
  const desk={warehouses,options:async()=>({warehouses,
    managers:[{id:1,name:'Менеджер',value:'1:0'}],pickup:[]}),stocks:async()=>new Map(),
    validate:async({items,orderWarehouse})=>({items,orderWarehouse,manager:{id:1,name:'Менеджер',revision:0}})};
  const auth={id:'25',epoch:'2'},creds={phone:'admin',password:'test'};
  const access={current:async user=>user.id===auth.id&&user.epoch===auth.epoch,
    login:async(phone,password)=>phone===creds.phone&&password===creds.password?{...auth}:null};
  const server=web({store,desk,access,catalog:()=>snapshot,
    status:()=>({...store.status(),training:false,owner:true,matched:true,readOnly:true})});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();server.closeAllConnections();store.close()});
  const origin='http://127.0.0.1:'+server.address().port;
  let cookie='';
  async function request(path,code=200,b,jar=cookie){
    const res=await fetch(origin+path,{headers:{cookie:jar,origin},redirect:'manual',
      ...(b&&{method:'POST',body:new URLSearchParams(b)})});
    const html=await res.text();
    assert.equal(res.status,code,path+' '+res.status);
    return {html,cookie:res.headers.get('set-cookie')?.split(';')[0],
      token:html.match(/name="token" value="([^"]+)"/)?.[1],to:res.headers.get('location')};
  }
  const login=await request('/login',303,{...creds,resume:'/preview',role:'admin'});
  assert.equal(login.to,'/preview');
  cookie=login.cookie;
  const {token}=await request('/account');
  return {origin,store,creds,cookie,token,request,auth,access,rows,publish};
}

module.exports={setup};
