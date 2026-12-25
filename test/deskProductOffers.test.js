const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {startLocal}=require('../scripts/local-test');
const {calculate}=require('../public/productOffers');
const stamp=require('../public/deskOffers');

test('Акции в рабочем месте менеджера и администратора', async t=>{
  const {base,db,adminPhone,password,close}=await startLocal();
  t.after(close);
  const one=async(sql,...params)=>(await db.query(sql,params)).rows[0];
  const user=(phone,role)=>one(`INSERT INTO users(phone,name,role,password_hash,referral_code)
    SELECT $1,'Тестовый клиент',$2,password_hash,$3 FROM users WHERE is_admin LIMIT 1 RETURNING id,phone`,
    phone,role,randomUUID());
  const manager=await user('+79000000011','manager');
  const lead=await user('+79000000012','lead_manager');
  const buyer=await user('+79000000013','breeder');
  const subject='u'+buyer.id;
  await one("INSERT INTO analytics_actions(subject,manager,result,note) VALUES($1,$2,'assigned','')",subject,manager.id);
  const product=(name,sku,price)=>one(`INSERT INTO products(brand,name,sku,price,stock,in_stock,pack)
    VALUES ('KLATZ!',$1,$2,$3,40,true,'1 кг') RETURNING id,brand,name,sku,price`,name,sku,price);
  const main=await product('Корм','001',100);
  const bonus=await product('Лакомство','002',40);
  const rule=async r=>(await one(`INSERT INTO product_offers(title,starts_on,ends_on,rule)
    VALUES ('Выгода <20>',current_date-1,current_date+1,$1) RETURNING id`,
    {channel:'desk',brands:['KLATZ!'],...r})).id;
  const order=id=>one('SELECT * FROM orders WHERE id=$1',id);
  const parse=res=>{
    assert.equal(res.status,200,res.text.slice(0,250));
    return JSON.parse(res.text);
  };
  async function login(phone,root='/manager/orders'){
    let cookie='';
    async function request(path='',data) {
      const res=await fetch(base+(path==='/login'?path:root+path),{
        redirect:'manual',headers:{cookie},method:data?'POST':'GET',body:data&&new URLSearchParams(data)});
      if(res.headers.has('set-cookie'))cookie=res.headers.get('set-cookie').split(';')[0];
      return {status:res.status,text:await res.text()};
    }
    assert.ok([302,303].includes((await request('/login',{phone,password})).status));
    const html=(await request('/new')).text;
    assert.match(html,/productOffers\.js[^]*deskOffers\.js[^]*deskForm\.js/);
    const token=html.match(/name="token" value="([^"]+)"/)[1];
    const revision=html.match(/name="revision" value="([^"]+)"/)[1];
    const rules=async(warehouse='')=>parse(await request('/clients?info=points',{token,subject,warehouse})).offers;
    const form=(items,offer,params={})=>({token,subject,revision,lines:JSON.stringify(items),
      expected_offer:stamp(offer),method:'courier',city:'Москва',street:'Тестовая 1',
      payment:'qr_cash',expected_delivery:'0',...params});
    const create=(items,offer,params)=>request('/new',{key:randomUUID(),...form(items,offer,params)});
    return {request,rules,create,form,token};
  }
  const a=await login(manager.phone),admin=await login(adminPhone,'/admin/desk'),head=await login(lead.phone);
  const items=[{...main,qty:3}];
  const saved=async res=>order(Number(parse(res).url.split('/').pop()));
  await t.test('Условия зависят от канала и склада, управление доступно руководителю',async()=>{
    assert.doesNotMatch((await a.request()).text,/href="\/manager\/offers"/);
    for (const staff of [admin,head])assert.match((await staff.request()).text,/href="\/manager\/offers"/);
    await rule({mode:'pct',pct:50,channel:'shop'});
    await rule({mode:'pct',pct:25,warehouse:'Варшавка'});
    assert.deepEqual(await a.rules(),[]);
    assert.equal((await a.rules('Варшавка'))[0].pct,25);
    assert.equal((await a.request('/clients?info=points',{token:a.token,subject,warehouse:'ложный'})).status,400);
  });
  await t.test('Версия акции перепроверяется даже при неизменной сумме. Своя цена имеет приоритет',async()=>{
    const id=await rule({mode:'pct',pct:20});
    const quote=calculate(items,await a.rules());
    await one('UPDATE product_offers SET version=version+1 WHERE id=$1',id);
    const rejected=await a.create(items,quote);
    assert.equal(rejected.status,409);
    assert.match(rejected.text,/Условия акции изменились/);
    assert.equal((await one('SELECT count(*)::int n FROM orders')).n,0);
    const actual=calculate(items,await a.rules());
    const o=await saved(await a.create(items,actual));
    assert.equal(o.total,240);
    assert.equal(o.items[0].offerPrice,100);
    assert.equal(o.items[0].offerTotal,240);
    assert.equal(o.details.offer.id,id);
    assert.equal(o.items[0].base_price,undefined);
    const card=(await a.request('/'+o.id)).text;
    assert.match(card,/Акция · Выгода &lt;20&gt;/);
    assert.match(card,/Экономия при оформлении/);
    const custom=await saved(await admin.create([{...items[0],customPrice:'70'}],{offer:null}));
    assert.equal(custom.total,210);
    assert.equal(custom.items[0].base_price,100);
    assert.equal(custom.details.offer,undefined);
    await one('UPDATE product_offers SET enabled=false WHERE id=$1',id);
    assert.equal((await a.create(items,actual)).status,409);
    const path='/'+o.id;
    const page=(await a.request(path+'/edit')).text;
    assert.match(page,/Состав, склад и цены закреплены/);
    const version=page.match(/name="version" value="([^"]+)"/)[1];
    const {lease}=parse(await a.request(path+'/lock',{token:a.token,op:'acquire',version}));
    const save=qty=>a.request(path+'/edit',a.form([{...main,price:80,qty}],{offer:null},
      {version,lease,comment:'Уточнили доставку'}));
    assert.equal((await save(4)).status,409);
    parse(await save(3));
    const edited=await order(o.id);
    assert.equal(edited.comment,'Уточнили доставку');
    assert.deepEqual(edited.details.offer,o.details.offer);
    assert.deepEqual(edited.items,o.items);
  });
  await t.test('Подарок не дублируется при повторе. Покупка того же артикула остаётся',async()=>{
    const id=await rule({mode:'gift',gift:bonus.id,buy:3,bonus:1});
    for (const bought of [0,2]) {
      const lines=bought?[...items,{...bonus,qty:bought}]:items;
      const quote=calculate(lines,await a.rules());
      const o=await saved(await a.create(lines,quote));
      assert.equal(o.total,300+bought*40);
      assert.equal(o.items.length,2);
      assert.equal(o.items[1].offerGiftQty,1);
      assert.equal(o.items[1].qty,bought+1);
      assert.match((await a.request('/'+o.id)).text,/В подарок · 1 шт/);
      const page=(await a.request('/new?repeat='+o.id)).text;
      const repeat=JSON.parse(page.match(/data-lines="([^"]+)"/)[1].replaceAll('&quot;','"'));
      assert.equal(repeat.length,lines.length);
      assert.deepEqual(repeat.map(l=>l.qty),lines.map(l=>l.qty));
      assert.deepEqual(repeat.map(l=>l.price),lines.map(l=>l.price));
    }
    const quote=calculate(items,await a.rules());
    await one('UPDATE products SET stock=0 WHERE id=$1',bonus.id);
    assert.equal((await a.create(items,quote)).status,409);
    await one('UPDATE product_offers SET enabled=false WHERE id=$1',id);
  });
  await t.test('2 + 1 сохраняет точную сумму и количество',async()=>{
    await rule({mode:'two',group:'sku',repeat:true});
    const quote=calculate(items,await admin.rules());
    const o=await saved(await admin.create(items,quote));
    assert.equal(o.total,200);
    assert.equal(o.items[0].qty,3);
    assert.equal(o.items[0].offerTotal,200);
    assert.equal(o.details.offer.freeQty,1);
    await one("INSERT INTO points(user_id,reason,amount) VALUES ($1,'manual',100)",buyer.id);
    const paid=await saved(await admin.create(items,quote,{points:'1'}));
    assert.equal(paid.total,200);
    assert.equal(paid.points_used,1);
    assert.equal(paid.items[0].offerTotal,200);
  });
});
