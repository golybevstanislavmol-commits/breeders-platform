const test=require('node:test');
const assert=require('node:assert/strict');
const {readContents}=require('../src/payments/orderContents');
const {itemList}=require('../src/payments/orderContentsView');
const {publicRoutes}=require('../src/payments/orderLinkView');
const images=require('../src/catalogImages');

const photo='/catalog-img/'+'a'.repeat(64)+'/160.webp?v=100';
const o={id:101,buyer_phone:'+7 (900) 000-00-08',total:390.75,points_used:30,
  details:{delivery_price:140,name:'Получатель',address:'Скрытый адрес'},
  items:[
    {product_id:1,name:'Марка — Корм (10 кг)',sku:'X<1',qty:2,price:120.25,base_price:999},
    {product_id:2,name:'Консервы',qty:3,price:50.08,offerTotal:150.25,sku:'900'},
    {product_id:3,name:'Пробник',qty:1,price:0,offerGift:true,sku:'901'}
  ]};

function fixture(limits={}) {
  const calls=[];
  const db={async query(sql,params) {
    calls.push([sql,params]);
    if (sql.includes('FROM products')) return {rows:[
      {id:1,sku:'X<1',image:'a'}, {id:2,sku:'900',image:'https://outside.invalid/x.png'},
      {id:3,sku:'новый',image:'a'}]};
    return {rows:[{daily:0,recent:0,shared:0,...limits}]};
  }};
  const options={env:{SESSION_SECRET:'local'},db,tx:f=>f(db)};
  return {read:(order=o,digits='0008')=>readContents(options,order,digits,'127.0.0.1'),calls};
}

test('Состав учитывает акции, подарки, доставку и баллы. Фото берётся только с сайта для совпавшего артикула',async t=>{
  t.mock.method(images,'url',src=>src==='a'?photo:src);
  const {read}=fixture();
  const data=await read();
  assert.equal(data.status,200);
  assert.deepEqual(data.items.map(i=>i.image),[photo,null,null]);
  const html=String(itemList(data));
  assert.match(html,/10 кг[^]*Марка[^]*X&lt;1[^]*Корм/);
  assert.match(html,/2 шт\. × 120,25 ₽[^]*240,5 ₽/);
  assert.match(html,/Консервы[^]*С учётом акции[^]*3 шт\.[^]*150,25 ₽/);
  assert.match(html,/Пробник[^]*В подарок · 1 шт\.[^]*0 ₽/);
  assert.match(html,/Доставка[^]*140 ₽[^]*Списано баллами[^]*−30 ₽[^]*Итого за заказ[^]*500,75 ₽/);
  assert.doesNotMatch(html,/50,08 ₽|999 ₽|Получатель|Скрытый адрес|outside\.invalid|0008/);
  assert.deepEqual(await read({...o,total:400}),{status:409});
});

test('Товары недоступны при неверных цифрах, отсутствии телефона и исчерпании лимитов',async()=>{
  for (const limits of [{daily:20},{recent:5},{shared:30},{}]) {
    const {read,calls}=fixture(limits);
    const blocked=Object.keys(limits).length>0;
    assert.deepEqual(await read(blocked?o:{...o,buyer_phone:null}),{status:blocked?429:403});
    assert.deepEqual(await read(o,'0001'),{status:blocked?429:403});
    assert.ok(!calls.some(([sql])=>sql.includes('FROM products')));
    assert.ok(!calls.some(([,params])=>params?.some(p=>['0001','0008','127.0.0.1',o.buyer_phone].includes(p))));
  }
});

test('На поддомене питомника просмотр закрыт. Ограничение просмотра не блокирует сводку',async()=>{
  const handlers={};
  let reads=0;
  publicRoutes({post:(p,f)=>handlers[p]=f,get:(p,f)=>handlers[p]=f},
    {contents:async()=>{reads++;return {status:403};},preview:async()=>({state:'waiting',total:100})});
  const run=async(path,kennelSub=false)=>{
    const res={code:200,set(){},status(n){this.code=n;return this;},sendStatus(n){this.code=n;},send(){}};
    await handlers[path]({kennelSub,ip:'127.0.0.1',body:{digits:'0001'},params:{number:'101'}},res);
    return res.code;
  };
  const path='/p/:number/items';
  assert.equal(await run(path,true),404);
  assert.equal(reads,0);
  assert.equal(await run(path),403);
  assert.equal(await run('/p/:number'),200);
});
