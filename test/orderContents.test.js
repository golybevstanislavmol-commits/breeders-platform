const test=require('node:test');
const assert=require('node:assert/strict');
const {readContents}=require('../src/payments/orderContents');
const {itemList}=require('../src/payments/orderContentsView');
const {publicRoutes}=require('../src/payments/orderLinkView');
const {paymentPhoto}=require('../src/payments/paymentPhoto.cts');

const source='https://cdn.kotmatros.ru/wa-data/public/shop/products/20/67/106720/images/228944/228944.253.jpg';
const photo='/payment-photo/8306504722cc23ba0dffdc29da29a1db.webp';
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
      {id:1,sku:'X<1',image:source}, {id:2,sku:'900',image:'https://outside.invalid/x.png'},
      {id:3,sku:'новый',image:source}]};
    return {rows:[{daily:0,recent:0,shared:0,...limits}]};
  }};
  const options={env:{SESSION_SECRET:'local'},db,tx:f=>f(db)};
  return {read:(order=o,digits='0008')=>readContents(options,order,digits,'127.0.0.1'),calls};
}

test('Состав учитывает акции, подарки, доставку и баллы. Фото берётся только с сайта для совпавшего артикула',async()=>{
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

test('Обложка 230360 совпадает для CDN и trade, чужие адреса и недопустимые пути исключены',()=>{
  const large=source.replace('cdn.', 'trade.').replace('.253.', '.970.');
  for(const image of [source,large,source.replace('.253.jpg','.400.webp')])
    assert.equal(paymentPhoto({image}),photo);
  for(const image of [null,{},source+'?v=1',source.replace('https:', 'http:'),
    source.replace('.ru/', '.ru.example.org/'),source.replace('20/67','20/../67'),
    source.replace('228944.253','228944.128'),source.replace('.jpg','.svg')]){
    assert.equal(paymentPhoto({image}),null);
    assert.equal(paymentPhoto({image,images:[null,large]}),photo);
  }
});

test('Первую доступную обложку загружаем сразу, остальные лениво, без передачи адреса заказа',()=>{
  const row={name:'Корм',sku:'230360',qty:4,total:628320};
  const html=String(itemList({items:[row,{...row,image:photo},{...row,image:photo}],total:3*row.total}));
  const images=html.match(/<img [^>]+>/g);
  assert.equal(images.length,2);
  assert.match(images[0],/loading="eager"/);
  assert.match(images[1],/loading="lazy"/);
  for(const img of images)assert.match(img,/decoding="async" referrerpolicy="no-referrer"/);
  assert.doesNotMatch(html,/kotmatros|catalog-img/);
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
