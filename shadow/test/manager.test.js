'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {web}=require('../http');
const {openStore}=require('../store');
const {build}=require('../catalog');
const {base}=require('../v2Checkout');

test('V2 in shadow uses the manager checkout and stores a single encrypted trial outside the mirror',async t=>{
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  const row={id:'42',order:{id:42,user_id:27,details:{},status:'delivered',total:'3000'},events:[],
    related:{buyer:{id:27,name:'Покупатель <пример>',phone:'+79000000001',city:'Москва'}}};
  store.page([row]);
  store.publish({count:1,readOnly:true,source:'test'},new Date().toISOString());
  const before=store.get('42'),state=store.status();
  const pack=(id,sku,cents)=>({id,sku,cents,pack:'17 кг',name:'Корм',brand:'BOWL WOW',
    active:!!cents,linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1,priced:!!cents,unpriced:!cents});
  const report={source:'test',readOnly:true,expected:1,rows:[pack(1,'34200059',635400)],
    excluded:[pack(2,'34100028',0),pack(3,'DEL-401',0),{...pack(4,'REJECTED',0),linked:false}]};
  let snapshot=build(report,'test',Date.now());
  const server=web({store,training:false,catalog:()=>snapshot,status:()=>({...state,training:false}),
    access:{login:async(_p,pwd)=>pwd==='fixture'?{id:12}:null,current:async()=>true}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();server.closeAllConnections();store.close()});
  const origin='http://127.0.0.1:'+server.address().port;
  let cookie='';
  const visit=(path,body)=>fetch(origin+path,{redirect:'manual',headers:{origin,cookie},
    ...(body&&{method:'POST',body:new URLSearchParams(body)})});
  const path=base+'/create/27?from=42';
  assert.equal((await visit(path)).status,403);
  assert.match(await (await visit(base)).text(),/Вход администратора/);
  const login=await visit('/login',{password:'fixture',catalog:'manager'});
  assert.equal(login.headers.get('location'),base);
  cookie=login.headers.get('set-cookie').split(';')[0];
  assert.ok((await (await visit(base)).text()).includes(path));
  assert.equal((await visit(base+'/create/28?from=42')).status,403);
  assert.equal((await visit(path,{action:'submit'})).status,403);
  const first=await visit(path);
  assert.equal(first.status,200);
  assert.equal(first.headers.get('referrer-policy'),'same-origin');
  const form=await first.text();
  assert.match(form,/data-checkout/);
  assert.match(form,/Покупатель &lt;пример&gt;/);
  assert.match(form,/34100028.*Без цены/);
  assert.doesNotMatch(form,/DEL-401|REJECTED|v2Address|onec_ref/);
  const hidden=s=>Object.fromEntries([...s.matchAll(/<input type="hidden" name="(attempt|token)" value="([^"]+)"/g)].map(m=>m.slice(1)));
  const fields={method:'pickup',point:'TEST-MSK',payment:'qr_cash',redeem:'0'};
  const body={...hidden(form),...fields,action:'recalc',addProduct:'2',addPrice:'8017'};
  assert.equal((await visit(path,{...body,addPrice:'0'})).status,422);
  assert.equal((await visit(path,{...body,addProduct:'1'})).status,422);
  const quote=await visit(path,body);
  assert.equal(quote.status,200);
  const summary=await quote.text();
  assert.match(summary,/Ручная цена/);
  assert.match(summary,/8\s017 ₽/);
  const input={...fields,...hidden(summary),action:'submit',qty_2:'1',manual_2:'8017,00'};
  const url=path+'&attempt='+input.attempt;
  const saved=await visit(url,input);
  assert.equal(saved.status,303);
  const receipt=saved.headers.get('location');
  assert.equal((await visit(url,input)).headers.get('location'),receipt);
  const page=await (await visit(receipt)).text();
  assert.match(page,/сохранён в теневой версии/);
  assert.match(page,/34100028/);
  assert.match(page,/Итого · 8\s017 ₽/);
  assert.equal(store.trials().length,1);
  const [order]=store.trials();
  assert.equal(order.items[0].base_price,0);
  assert.equal(order.items[0].manual,true);
  assert.equal(order.total,8017);
  assert.deepEqual(store.get('42'),before);
  assert.deepEqual(store.status(),state);
  assert.equal(report.excluded[0].cents,0);
  snapshot={...snapshot,stale:true};
  assert.equal((await visit(path)).status,503);
});
