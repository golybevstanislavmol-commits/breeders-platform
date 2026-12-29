'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {purchase}=require('./v2PurchaseFixture');

test('Ссылки тестовых ролей только подставляют логин и не открывают кабинет',async t=>{
 const {base}=await purchase(t);
 const get=path=>fetch(base+path,{redirect:'manual'});
 for(const [role,name] of [['admin','+79001234565'],['owner','+79001234562'],['lead','ll.lead.123456']]){
   const r=await get('/login?review='+role+'-123456');
   const h=await r.text();
   assert.equal(r.status,200);
   assert.ok(h.includes('data-review-login')&&h.includes('value="'+name+'"'));
   assert.match(r.headers.get('cache-control'),/no-store/);
   const cookie=r.headers.get('set-cookie')?.split(';')[0]||'';
   const denied=await fetch(base+'/admin/users',{headers:{cookie},redirect:'manual'});
   assert.equal(denied.status,403);
   const post=await fetch(base+'/login',{method:'POST',headers:{cookie,origin:base},
     body:new URLSearchParams({phone:name,review:role+'-123456'}),redirect:'manual'});
   assert.equal(post.headers.get('location'),'/login');
 }
 for(const value of ['admin-11111','staff-123456','constructor-123456','admin-123456%22','owner-123456&review=admin-123456'])
   assert.doesNotMatch(await (await get('/login?review='+value)).text(),/data-review-login/);
});
