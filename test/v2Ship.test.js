const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const bcrypt=require('bcryptjs');
const {startLocal}=require('../scripts/local-test');
const {moscowDay}=require('../src/delivery/runs');
const service=()=>require('../src/services/v2/ship');
const view=()=>require('../src/v2ShipViews');

for(const [ac,name,data,key,value] of [
  ['SHIP-01 AC-07-03','contacts',{other:true,addressChanged:true},'rewritePast',false],
  ['SHIP-02 AC-07-08','quote',{route:null,validAddress:true},'shipping',null],
  ['SHIP-03 AC-07-07','runs',{available:4,requested:10},'dateConfirmed',false],
  ['SHIP-04 AC-07-19','pickup',{pointOpen:true,complete:false},'ready',false],
  ['SHIP-05 AC-07-21','payChoice',{group:'owner',type:'online',forOther:true},'collect',false],
]) test(ac+' · '+name,async()=>assert.equal((await service()[name]({},data))[key],value));

async function setup(t){
  const {base,password,adminPhone,db,close}=await startLocal({iam:true,onBlocked(){assert.fail('Внешний запрос')}});
  t.after(close);
  const one=async(sql,values)=>(await db.query(sql,values)).rows[0];
  const hash=await bcrypt.hash(password,4);
  async function session(phone){
    let cookie='';
    const visit=async(path,data)=>{
      const r=await fetch(base+path,{redirect:'manual',headers:{cookie,origin:base},
        ...(data&&{method:'POST',body:new URLSearchParams(data)})});
      cookie=r.headers.get('set-cookie')?.split(';')[0]||cookie;
      return {status:r.status,body:await r.text()};
    };
    assert.equal((await visit('/login',{phone,password})).status,302);
    return visit;
  }
  const user=await one(`INSERT INTO users(phone,password_hash,name,referral_code,city)
    VALUES('+79004440211',$1,'Покупатель','B2','Тула') RETURNING *`,[hash]);
  const stranger=await one(`INSERT INTO users(phone,password_hash,name,referral_code,city)
    VALUES('+79004440212',$1,'Чужой','B3','Тула') RETURNING *`,[hash]);
  for(const u of [user,stranger]){
    await db.query("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES ($1,'breeder','approved','application')",[u.id]);
    await db.query("INSERT INTO iam_active(user_id,kind) VALUES($1,'breeder')",[u.id]);
  }
  const admin=await session(adminPhone),buyer=await session(user.phone),other=await session(stranger.phone);
  const iam={kind:'breeder',status:'approved',user_id:user.id};
  const wh1=randomUUID(),wh2=randomUUID();
  await db.query('UPDATE sku_config SET cities=$1',[{'москва':wh1,'тула':wh2}]);
  const zone={id:'tula',name:'Тульский рейс',warehouse:'Москва',active:true,days:[1,2,3,4,5,6,7],cutoff:'00:00',
    min:5000,price:500,freeFrom:12000,include:['Тула']};
  await db.query("INSERT INTO settings(key,value) VALUES ('delivery_zones',$1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    [JSON.stringify({enabled:true,zones:[zone]})]);
  const req={user,iam};
  const complete=[{qty:10,stockLabel:'Много',shortage:false}];
  const quote=async (body={},goodsCents=1140000,rows=complete,who=req)=>{
    const delivery=await service().prepare(db,who,body);
    const quote=service().quote(delivery,{goodsCents,rows});
    return {delivery,quote,html:String(view().fields(delivery,quote)),summary:String(view().summary(delivery,quote))};
  };
  const save=async({delivery,quote})=>service().remember(db,req,delivery,quote);
  return {db,one,user,iam,admin,buyer,other,quote,save,wh1,wh2,stranger};
}

test('SHIP-01..05 · оформление и настройки',async t=>{
  const {db,one,user,iam,admin,buyer,other,quote,save,wh1,wh2,stranger}=await setup(t);
  const book='/app/checkout/addresses';
  const cfg='/admin/shipping';
  let home,kennel,receiver;
  await t.test('SHIP-01 AC-07-01 AC-07-02 AC-07-03 AC-07-04 AC-07-05 AC-31-03 AC-31-04 · основной, питомник, получатель',async()=>{
    assert.equal((await buyer(book)).status,200);
    assert.equal((await buyer(cfg)).status,403);
    assert.equal((await buyer(book,{action:'address',city:'Тула',street:'Ленина, 1',note:'Дом',main:'1'})).status,303);
    home=await one('SELECT * FROM user_addresses WHERE user_id=$1',[user.id]);
    kennel=await one(`INSERT INTO kennel_sites(user_id,title,slug) VALUES ($1,'Лес','forest') RETURNING id`,[user.id]);
    assert.equal((await buyer(book,{action:'address',city:'Тула',street:'Лесная, 2',note:'Ворота',kennelId:kennel.id})).status,303);
    assert.equal((await other(book,{action:'address',city:'Тула',street:'Парк, 3',kennelId:kennel.id})).status,422);
    const base=await quote();
    assert.equal(base.quote.snapshot.method,'delivery');
    assert.equal(base.quote.snapshot.comment,'Дом');
    assert.match(base.html,/Лесная/);
    const k=await quote({kennelId:String(kennel.id)});
    assert.equal(k.quote.snapshot.comment,'Ворота');
    assert.match(k.quote.snapshot.address,/Лесная/);
    assert.equal((await quote({addressId:String(home.id)},700000,[],{user:stranger,iam:{...iam,user_id:stranger.id}})).quote.canSubmit,false);
    const changed=await quote({street:'Парковая, 7',comment:'Разовый',recipient:'other',recipientName:'Друг',
      recipientPhone:'89001112233',saveRecipient:'1'});
    assert.equal(changed.quote.canSubmit,true);
    assert.equal(changed.quote.snapshot.recipientOther,true);
    assert.equal(changed.quote.snapshot.recipientPhone,'+79001112233');
    await save(changed);
    assert.equal((await one('SELECT count(*)::int AS n FROM user_addresses WHERE user_id=$1',[user.id])).n,3);
    assert.equal((await quote()).quote.snapshot.comment,'Дом');
    assert.equal((await one('SELECT phone FROM users WHERE id=$1',[user.id])).phone,user.phone);
    receiver=await one('SELECT id FROM ship_recipients WHERE user_id=$1',[user.id]);
    assert.match((await buyer(book)).body,/Друг/);
    assert.doesNotMatch((await other(book)).body,/Друг|Лесная/);
    const foreign=await quote({recipient:String(receiver.id),method:'pickup'},700000,[],{user:stranger,iam:{...iam,user_id:stranger.id}});
    assert.equal(foreign.quote.canSubmit,false);
  });
  await t.test('SHIP-02 AC-06-03 AC-07-08 AC-07-09 AC-07-10 AC-07-11 AC-41-04 · минимум, тариф и неизвестная цена',async()=>{
    const low=await quote({},370800);
    assert.equal(low.quote.canSubmit,false);assert.equal(low.quote.remainingMin,129200);
    assert.match(low.summary,/До минимума ещё/);
    const paid=await quote({feeCents:'0',goodsCents:'2000000'});
    assert.equal(paid.quote.feeCents,50000);
    assert.equal(paid.quote.remainingFree,60000);
    assert.equal(paid.delivery.location.routeWarehouse,wh1);
    assert.equal((await quote({redeem:'500'},1230000)).quote.feeCents,0);
    const unknown=await quote({city:'Омск',street:'Горная, 4'});
    assert.equal(unknown.quote.feeCents,null);
    assert.equal(unknown.quote.snapshot.date,null);
    assert.equal(unknown.quote.canSubmit,true);
    assert.match(unknown.summary,/Дату и стоимость согласует менеджер/);
    assert.match(unknown.summary,/Без доставки/);
    assert.equal((await quote({street:''})).quote.canSubmit,false);
  });
  await t.test('CART-01 AC-05-07 SHIP-03 AC-07-06 AC-07-07 AC-07-12 AC-07-13 AC-07-14 AC-07-15 · расписание без замены даты',async()=>{
    const first=moscowDay(2),second=moscowDay(3);
    assert.equal((await admin(cfg)).status,200);
    assert.equal((await admin(cfg,{action:'run',zone:'tula',date:first,interval:'10:00–14:00'})).status,303);
    const a=await quote({wish:'После 15:00'});
    assert.equal(a.quote.snapshot.date,first);
    assert.equal(a.quote.snapshot.interval,'10:00–14:00');
    assert.equal(a.quote.snapshot.wish,'После 15:00');
    assert.match(a.html,/Другие даты/);
    assert.equal((await quote({date:second})).quote.snapshot.interval,null);
    assert.equal((await admin(cfg,{action:'run',zone:'tula',date:first,full:'1'})).status,303);
    assert.equal((await quote({date:first})).quote.canSubmit,false);
    assert.equal((await quote()).quote.snapshot.date,second);
    for(const no of [await quote({date:'manager'}),await quote({date:first},800000,[{qty:10,shortage:true}])]){
      assert.equal(no.quote.snapshot.date,null);
      assert.equal(no.quote.needsApproval,true);
      assert.equal(no.quote.feeCents,50000);
      assert.equal(no.quote.canSubmit,true);
    }
  });
  await t.test('SHIP-04 AC-07-16 AC-07-17 AC-07-18 AC-07-19 · пункт, срок и желаемый день',async()=>{
    const day=moscowDay(2);
    const pickup=await quote({method:'pickup',point:'TEST-MSK',city:'Тула',street:'Дубовая, 2',desiredDate:day,
      payment:'online'},15000,[{qty:6,shortage:true}]);
    assert.equal(pickup.quote.canSubmit,true);
    assert.equal(pickup.quote.feeCents,0);
    assert.equal(pickup.delivery.location.pickupWarehouse,wh1);
    assert.notEqual(pickup.delivery.location.pickupWarehouse,wh2);
    const separate=randomUUID();
    await db.query("UPDATE ship_points SET warehouse=$1 WHERE point='TEST-MSK'",[separate]);
    const custom=await quote({method:'pickup',point:'TEST-MSK',city:'Тула',payment:'online'});
    assert.equal(custom.delivery.location.pickupWarehouse,separate);
    await db.query("UPDATE ship_points SET warehouse=NULL WHERE point='TEST-MSK'");
    assert.equal(pickup.quote.snapshot.desiredDate,day);
    assert.equal(pickup.quote.snapshot.date,null);
    assert.match(pickup.html,/Срок согласует менеджер/);
    assert.match(pickup.html,/Построить маршрут/);
    assert.match(pickup.html,/Дубовая/);
    assert.equal((await quote({method:'pickup',point:'other'})).quote.canSubmit,false);
    assert.equal((await quote({method:'pickup',desiredDate:'2000-01-01'})).quote.canSubmit,false);
    await save(pickup);
    assert.equal((await quote()).quote.snapshot.method,'pickup');
    assert.equal((await quote()).quote.snapshot.payment,'online');
  });
  await t.test('SHIP-05 AC-07-20 AC-07-21 AC-07-22 AC-48-04 AC-48-05 · разрешённые способы и контакт',async()=>{
    const forOther={recipient:String(receiver.id),payment:'qr_cash',contact:'chat'};
    const cash=await quote(forOther);
    assert.equal(cash.quote.snapshot.paymentForm,'');
    assert.equal(cash.quote.snapshot.contact,'chat');
    assert.match(cash.html,/Получателю потребуется оплатить заказ/);
    assert.doesNotMatch((await quote({...forOther,payment:'online'})).html,/Получателю потребуется оплатить заказ/);
    assert.doesNotMatch((await quote({...forOther,recipient:'me'})).html,/Получателю потребуется оплатить заказ/);
    assert.equal((await buyer(book,{action:'contact',contact:'email'})).status,303);
    await save(cash);
    assert.equal((await quote()).quote.snapshot.contact,'email');
    const method={action:'payment',key:'online',label:'Оплата по ссылке',hint:'Тест',form:'',owner:'1'};
    assert.equal((await buyer(cfg,method)).status,403);
    assert.equal((await admin(cfg,{...method,form:'Неизвестная'})).status,422);
    assert.equal((await admin(cfg,method)).status,303);
    assert.equal((await quote({payment:'online'})).quote.canSubmit,false);
    assert.doesNotMatch((await quote()).html,/Оплата по ссылке/);
    assert.equal((await admin(cfg,{action:'payment',label:'Мой способ',hint:'Для заводчиков',form:'ПлатежнаяКарта',breeder:'1',receipt:'1'})).status,303);
    assert.match((await quote()).html,/Для заводчиков/);
    assert.doesNotMatch((await quote({},900000,[],{user,iam:{...iam,kind:'owner'}})).html,/Для заводчиков/);
  });
});
