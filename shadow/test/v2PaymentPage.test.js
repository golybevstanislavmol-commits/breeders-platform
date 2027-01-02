'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {request}=require('node:http');
const {openStore}=require('../store.cts');
const {web}=require('../http.cts');
const {paymentPage}=require('../v2PaymentPage.cts');

test('Платёжная страница на локальном HTTP. Только ссылка V2, состав по телефону, подтверждение и возврат',async t=>{
  const key=()=>randomBytes(32).toString('base64url');
  const token=key(),ticket=key(),hook=key(),path='/v2/pay/'+token,host='shadow.example.invalid';
  const store=openStore(':memory:',key());
  const target='https://epay.sberbank.ru/pp/pay_ru?orderId='+randomUUID();
  const number='KM-000102';
  let state='pending',opens=0,overpaid;
  const bank={
    open:async(_,id,signed,renew)=>{
      assert.equal(renew,!signed);
      if(id!==token)return null;
      opens++;
      return {number,total:12345,amount:10045,paid:2300,state,overpaid,expiresAt:Date.now()+3600000,
        ...(state==='pending'&&(signed===ticket?{formUrl:target}:{ticket}))};
    },
    contents:async(_,id,digits,ip)=>{
      assert.equal(ip,'127.0.0.1');
      if(id!==token)return {status:404};
      if(digits!=='1234')return {status:403};
      return {status:200,number,items:[{name:'Товар <Тест>',sku:'123',qty:1,unit:12000,manual:true}],
        total:12345,delivery:345};
    },
    callback:async(_,code)=>code===hook
  };
  const access={login:async()=>null,current:async()=>false};
  const image='https://trade.kotmatros.ru/wa-data/public/shop/products/10/11/12/images/13/13.970.jpg';
  const snapshot=require('../catalog.cts').build({readOnly:true,source:'test',expected:1,rows:[{
    id:5,sku:'123',name:'Товар',image,linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1,cents:1
  }]},'test',Date.now());
  const server=web({publicHost:host,store,access,liveAccess:access,status:store.status,catalog:()=>snapshot,
    orders:{payment:ctx=>paymentPage(ctx,fn=>fn(null),bank)}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();server.closeAllConnections();store.close()});
  const call=(path,data,origin='https://'+host)=>new Promise((resolve,reject)=>{
    const headers={host,'x-forwarded-proto':'https',origin,'content-type':'application/x-www-form-urlencoded'};
    const req=request({hostname:'127.0.0.1',port:server.address().port,method:data?'POST':'GET',path,headers},res=>{
      let body='';res.setEncoding('utf8');
      res.on('data',chunk=>body+=chunk);
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body}));
    });
    req.on('error',reject);
    req.end(data?new URLSearchParams(data).toString():undefined);
  });
  for(const bad of ['/v2/pay/102',path+'/items',path+'/confirm','/v2/pay/'+hook])
    assert.equal((await call(bad)).status,404);
  const first=await call(path+'?paid=true&status=2');
  assert.equal(first.status,200);
  assert.match(first.headers['cache-control'],/no-store/);
  assert.match(first.headers['content-security-policy'],/form-action 'self'[^;]*https:\/\/epay\.sberbank\.ru/);
  assert.match(first.body,/Сумма заказа[\s\S]*123,45 ₽[\s\S]*Уже оплачено[\s\S]*23 ₽[\s\S]*К оплате[\s\S]*100,45 ₽/);
  assert.match(first.body,/Доплатить в Сбере/);
  assert.match(first.body,/Последние 4 цифры телефона покупателя/);
  assert.doesNotMatch(first.body,/Товар|Заказ оплачен|orderId|epay.sberbank|1234/);
  assert.ok(first.body.includes('value="'+ticket+'"'));
  assert.equal((await call(path+'/confirm',{ticket},'https://example.invalid')).status,403);
  assert.equal((await call(path+'/confirm',{ticket,amount:1})).status,400);
  assert.equal((await call(path+'/confirm',{})).status,400);
  assert.equal((await call(path+'/items',{digits:'1234'},'null')).status,403);
  const denied=await call(path+'/items',{digits:'0000'});
  assert.equal(denied.status,403);
  assert.doesNotMatch(denied.body,/Товар|1234/);
  const items=await call(path+'/items',{digits:'1234'});
  assert.equal(items.status,200);
  assert.match(items.body,/Товар &lt;Тест&gt;/);
  const thumb='/payment-photo/'+require('../catalogPhotos.mts').paymentKey(image)+'.webp';
  assert.ok(items.body.includes('src="'+thumb+'" loading="eager" referrerPolicy="no-referrer"'));
  assert.ok(!items.body.includes(image));
  for(const page of [first,denied])assert.ok(!page.body.includes(thumb)&&!page.body.includes(image));
  assert.match(items.body,/Доставка · 3,45 ₽/);
  assert.doesNotMatch(items.body,/Цена назначена|orderId|1234|href="\/catalog/);
  assert.equal(opens,1);
  assert.equal((await call(path+'/confirm',{ticket:key()})).status,409);
  const go=await call(path+'/confirm',{ticket});
  assert.equal(go.status,303);
  assert.equal(go.headers.location,target);
  assert.equal(opens,3);
  const signal=await call('/v2/sber/'+hook,{paid:true},'https://example.invalid');
  assert.equal(signal.status,200);
  assert.equal(signal.body,'OK');
  for(state of ['checking','paid','expired','review']){
    const back=await call(path+'/confirm',{ticket});
    assert.equal(back.status,200);
    assert.equal(back.headers.location,undefined);
    assert.doesNotMatch(back.body,/Доплатить в Сбере|name="ticket"|orderId/);
    if(state==='paid')assert.match(back.body,/Заказ оплачен/);
  }
  state='paid';overpaid=123;
  const excess=await call(path);
  assert.match(excess.body,/Переплата 1,23 ₽/);
  assert.doesNotMatch(excess.body,/в Сбере|name="ticket"|orderId/);
});
