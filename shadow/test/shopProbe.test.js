'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {randomUUID}=require('node:crypto');
const {build}=require('../catalog.cts');
const {check}=require('../shopProbe.cts');

function fixture(){
  const rows=[1,2].map(id=>({id,sku:id===1?'230339':'230340',pack:id===1?'10 кг':'2 кг',brand:'Лига',
    variant_group:37,name:'Тестовый корм',cents:259055,linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1}));
  const snapshot=build({source:'sample',readOnly:true,expected:rows.length,rows},'sample',Date.now());
  const state={owner:true,readOnly:true,matched:true};
  const stocks=new Map([[1,{Варшавка:10001}],[2,{Варшавка:15}]]);
  const calls=[];
  const unexpected=()=>{calls.push(true);throw Error('private')};
  const desk={warehouses:[{id:'Варшавка',name:'Москва'}],availability:()=>({stocks,at:snapshot.at}),
    inventory:unexpected,options:async()=>({pickup:[{point:'Варшавка',city:'Москва',address:'Тестовая, 1'}]})};
  const access={login:unexpected,owner:unexpected,current:unexpected};
  return {desk,access,status:()=>state,catalog:()=>snapshot,state,stocks,calls};
}

test('Только внутренняя проверка входит по HTTP и завершает пробную покупку под обеими ролями',async t=>{
  const ctx=fixture();
  let fresh=false;
  ctx.desk.health=()=>({fresh});
  const publicHost='shadow.example.test',host='ll-shadow.railway.internal:8080';
  const store={profiles:new Map([['owner',{id:'untouched'}]])},before=structuredClone(store);
  const server=require('../http.cts').web({...ctx,publicHost,store});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();server.closeAllConnections()});
  const probe=extra=>new Promise((resolve,reject)=>{
    const headers={host,'x-catalog-check':'shop-journey',...extra};
    http.get({hostname:'127.0.0.1',port:server.address().port,path:'/catalog-summary',headers},res=>{
      let body='';
      res.on('data',chunk=>body+=chunk);
      res.on('end',()=>resolve([res.statusCode,body]));
    }).once('error',reject);
  });
  assert.deepEqual(await probe({host:publicHost,'x-forwarded-proto':'https'}),[403,'']);
  assert.deepEqual(await probe({'x-forwarded-host':publicHost}),[403,'']);
  assert.deepEqual(await probe(),[503,'']);
  fresh=true;
  const [code,body]=await probe();
  assert.equal(code,200);
  const pass={sku:'230339',city:'Москва',quantity:3,authenticated:true,resumed:true,renewed:true,search:true,stock:true,
    added:true,updated:true,fractional:2,discount:true,totals:true,checkout:true,addressBook:true,notificationEmail:true,
    receipt:true,empty:true,repeat:true,noticeCleared:true,logout:true};
  const journeys={mobile:{...pass,method:'delivery'},desktop:{...pass,method:'pickup'},preview:true,temporary:true};
  assert.deepEqual(JSON.parse(body),{ok:true,owner:journeys,breeder:journeys});
  assert.deepEqual(store,before);
  assert.deepEqual(ctx.calls,[]);
});

test('Проверка не авторизуется при неполных данных и не раскрывает внутренние ошибки',async()=>{
  const ctx=fixture();
  ctx.state.matched=false;
  assert.deepEqual(await check(ctx),{ok:false,failed:'ready'});
  ctx.state.matched=true;
  ctx.stocks.clear();
  assert.deepEqual(await check(ctx),{ok:false,failed:'inventory'});
  ctx.desk.availability=()=>{throw Error('private')};
  assert.deepEqual(await check(ctx),{ok:false,failed:'inventory'});
  ctx.catalog().stale=true;
  assert.deepEqual(await check(ctx),{ok:false,failed:'ready'});
  assert.deepEqual(ctx.calls,[]);
});

test('Теневая проверка обеих ролей использует текущий размер групповой упаковки и обычный checkout',async()=>{
  const ctx=fixture();
  const prior=ctx.desk.availability;
  ctx.desk.availability=()=>({...prior(),expiryDates:()=>new Map([[2,['2032-10-18','2032-10-20']]])});
  const p=ctx.catalog().products[1];
  Object.assign(p,{boxSize:28,sku:'231251',pack:'75 г'});
  const result=await check(ctx);
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.deepEqual(result.expiry,{products:1,dates:2,checked:4,
    example:{id:2,sku:'231251',city:'Москва',days:['2032-10-18','2032-10-20']}});
  for(const role of ['breeder','owner'])for(const width of ['mobile','desktop']){
    assert.equal(result[role][width].group,28);
    assert.equal(result[role][width].pieces,57);
  }
  assert.deepEqual(ctx.calls,[]);
});
