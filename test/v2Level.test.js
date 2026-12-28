
const test = require('node:test');
const assert = require('node:assert/strict');
const { startLocal } = require('../scripts/local-test');
const api = () => require('../src/services/v2/level');

const now = new Date('2026-12-28T12:00:00Z');
const fact = (amount, age=1, index=1) => ({ref:'order-'+index, goods:amount, redeem:0, paid:amount,
  buyerVerified:true, fullyShipped:true, fullyPaid:true, at:new Date(+now - age*86400000)});
const sale = (input={},kind='owner')=>api().calculate(api().model(kind),{now,...input});

test('LEVEL-01 AC-19-01 AC-19-02 AC-56-01 · одна партия на семью, истекающие раньше',async()=>{
  const {welcome,allocate}=api();
  assert.equal((await welcome({},{applications:2,pets:3,welcome:500})).granted,500);
  assert.equal((await welcome({},{applications:1,pets:1,welcome:500,alreadyGranted:true})).granted,0);
  const tomorrow=new Date(+now+86400000);
  const lots=[{id:1,amount:50},{id:2,amount:20,expiresAt:tomorrow},{id:3,amount:99,expiresAt:now}];
  const a=allocate(lots,30,now);
  assert.equal(a.balance,70);
  assert.deepEqual(a.allocations,[{lotId:2,amount:20},{lotId:1,amount:10}]);
  assert.equal(allocate([{id:1,amount:-22}],50,now).balance,-22);
  assert.equal(allocate([{id:1,amount:-22}],50,now).allocations.length,0);
});

test('LEVEL-02 AC-20-01 AC-20-02 AC-20-03 AC-56-02 AC-56-03 AC-18-05 · частота и оборот при одинаковых расходах',async()=>{
  const {tier,model,calculate,compare}=api();
  assert.equal((await tier({},{goods:206000,redeem:206,shipping:30000})).turnover,185400);
  for(const n of [4,12]){
    const history=Array.from({length:n},(_,i)=>fact(2472000/n,i*25,i));
    const v=compare(model('owner'),{now,history});
    assert.equal(v.turnover.current.name,'Золото');
    assert.equal(v.orders.current.name,n===4?'Старт':'Золото');
    assert.equal(v.orders.stats.turnover,2472000);
  }
  const history=[fact(1100000,500),{...fact(206000,1,2),paid:801000,redeem:206,shipping:10000},
    {...fact(1000000,1,3),fullyShipped:false}, {...fact(1000000,1,4),fullyPaid:false},
    {...fact(1000000,1,5),buyerVerified:false},fact(1100000,500)];
  const policy=model('owner');
  const x=calculate(policy,{history,now});
  assert.equal(x.stats.turnover,185400);
  assert.equal(x.stats.orders,1);
  assert.equal(x.next.gap,814600);
  assert.equal(calculate({...policy,months:0},{history,now}).stats.turnover,1285400);
  assert.equal(calculate({...policy,tiers:policy.tiers.slice(0,1)},{history,now,goods:3000000}).tier.name,'Старт');
});

test('LEVEL-03 AC-20-04 AC-20-05 AC-40-06 AC-19-03 AC-19-04 · повышенная ставка сразу, лимит защищает порог',async()=>{
  const {protect}=api();
  assert.equal((await protect({},{total:115000,gap:100000,limitPct:15,requested:172})).redeem,150);
  for(const [goods,requested,redeem,earned,after] of [[206000,500,206,55,349],[164800,500,164,44,380],[1030000,300,300,400,600]]){
    const q=sale({goods,requested,balance:500});
    assert.deepEqual([q.redeem,q.earned,q.projectedBalance],[redeem,earned,after]);
  }
  const q=sale({goods:115000,history:[fact(900000)],balance:500,requested:172});
  assert.deepEqual([q.maxRedeem,q.redeem,q.turnover,q.earned,q.protectedThreshold],[150,150,100000,40,true]);
  assert.equal(sale({goods:115000,history:[fact(900000)],balance:40,requested:172}).redeem,40);
  assert.equal(sale({goods:115000,balance:-55,requested:'max'}).redeem,0);
  assert.throws(()=>sale({goods:1.3}));
  assert.throws(()=>sale({goods:100,requested:-1}));
});

test('LEVEL-04 AC-21-01 AC-21-02 AC-21-03 AC-21-04 AC-57-01 AC-57-02 · условия одного питомника, архив и альтернативы',async()=>{
  const {breeder,model,calculate}=api();
  const kennels=[['breed'],['proof']];
  assert.equal((await breeder({},{kennels,required:['breed','proof']})).qualified,false);
  const history=[fact(1000000,55),fact(1000000,20,2),fact(2000000,1,3)];
  const data={history,kennels,now,metrics:{families:4}};
  const policy=model('breeder');
  assert.equal(calculate(policy,data).tier.name,'Старт');
  data.kennels.push(['breed','proof']);
  for(const metrics of [{families:4},{colleagues:2}]) assert.equal(calculate(policy,{...data,metrics}).tier.name,'Золото');
  assert.equal(calculate(policy,{...data,metrics:{families:1}}).tier.name,'Старт');
  assert.equal(calculate(policy,{...data,history:history.slice(1)}).tier.name,'Старт');
  assert.equal(calculate(policy,{...data,history:[...history,fact(6000000,1,4)],metrics:{}}).tier.name,'Золото');
  assert.equal(sale({goods:10000},'breeder').rateBps,500);
  assert.equal(calculate({...policy,firstBps:0},{goods:10000,now}).rateBps,300);
  const past=sale({goods:10000,history:[{...fact(5000000,600),archive:true}]},'breeder');
  assert.deepEqual([past.rateBps,past.earned,past.stats.turnover],[300,3,0]);
});

test('LEVEL-05 AC-20-06 AC-20-07 AC-21-05 AC-21-06 AC-21-07 AC-56-05 AC-61-01 · тридцать дней только по давности, возврат по начальной ставке',async()=>{
  const {grace,adjusted,calculate,model}=api();
  assert.equal((await grace({},{cause:'window',days:29})).protected,true);
  assert.equal((await grace({},{cause:'window',days:30})).protected,false);
  assert.equal((await grace({},{cause:'return',days:1})).protected,false);
  const history=[fact(850000),fact(150000,365,2)];
  for(const [days,name] of [[0,'Серебро'],[29,'Серебро'],[30,'Старт']]){
    const q=sale({history,now:new Date(+now+days*86400000)});
    assert.equal(q.current.name,name);
    if(!days) assert.equal(q.grace.gap,150000);
  }
  assert.equal(sale({history,goods:150000,balance:200,requested:100}).redeem,0);
  assert.equal(sale({history:[fact(700000),{...fact(362000,2,2),returned:181000}]}).current.name,'Старт');
  const saved=sale({history:[fact(700000)],goods:412000,balance:500,requested:500});
  assert.equal(saved.earned,144);
  assert.equal(adjusted(saved,181000).earned,72);
  const b=calculate(model('breeder'),{history:[fact(4900000)],goods:115000,requested:172,balance:500,now});
  assert.deepEqual([b.earned,b.redeem,b.tier.referralBps,b.tier.name],[40,150,125,'Серебро']);
});


async function fixture(t){
  const {db,close,adminPhone,password,base}=await startLocal({iam:true,onBlocked(){assert.fail('Внешний вызов');}});
  t.after(close);
  const phone='+79000008409';
  const {rows:[user]}=await db.query(`INSERT INTO users(phone,password_hash,name,referral_code)
      VALUES($1,$2,'Майя','LEVEL-A') RETURNING id`,[phone,await require('bcryptjs').hash(password,4)]);
  const id=user.id;
  const input={kind:'owner',userId:id};
  const set=async status=>db.query(`INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES ($1,'owner',$2,'application')
    ON CONFLICT (user_id,kind) DO UPDATE SET status=excluded.status,revision=iam_memberships.revision+1`,[id,status]);
  async function login(as=phone){
    let cookie='';
    async function request(path,params){
      const r=await fetch(base+path,{headers:{cookie},redirect:'manual',...(params&&{method:'POST',body:new URLSearchParams(params)})});
      if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];
      return {status:r.status,text:await r.text(),url:r.headers.get('location')};
    }
    assert.equal((await request('/login',{phone:as,password})).status,302);
    return request;
  }
  async function transaction(fn) {
    await db.query('BEGIN');
    try{const result=await fn(db);await db.query('COMMIT');return result;}
    catch(e){await db.query('ROLLBACK');throw e;}
  }
  return {input,db,id,login,set,adminPhone,transaction};
}

test('LEVEL-01 LEVEL-03 AC-19-01 AC-19-02 AC-56-01 AC-19-03 · одобрение, повтор, списание один раз и остаток',async t=>{
  const {input,db,id,set,transaction}=await fixture(t);
  const {quote,spend}=api();
  await set('pending');
  await assert.rejects(quote(db,input),{levelStatus:403});
  await set('approved');await set('denied');await set('approved');
  const q=await quote(db,{...input,goods:206000,requested:'max'});
  assert.equal(q.balance,500);
  assert.equal(q.expiring,500);
  assert.equal(q.redeem,206);
  const time=new Date(q.expiresAt)-Date.now();
  assert.ok(time>89*86400000&&time<=90*86400000);
  await db.query("insert into points(user_id,amount,reason) values ($1,397,'order')",[id]);
  await db.query("insert into iam_memberships(user_id,kind,status,basis) values($1,'breeder','approved','legacy')",[id]);
  assert.equal((await quote(db,{...input,kind:'breeder'})).balance,397);
  const {rows:[order]}=await db.query("INSERT INTO orders(user_id,total,items,address) VALUES ($1,1854,'[]','Тест') RETURNING id",[id]);
  const payload={...input,orderId:order.id,quote:q};
  await assert.rejects(transaction(tx=>spend(tx,{...payload,quote:{...q,redeem:207}})),{levelStatus:409});
  await transaction(tx=>spend(tx,payload));
  await transaction(tx=>spend(tx,payload));
  assert.equal((await quote(db,input)).balance,294);
  assert.equal((await quote(db,{...input,now:q.expiresAt})).balance,0);
  assert.equal((await db.query('SELECT FROM level_spending')).rowCount,1);
});

test('LEVEL-04 LEVEL-05 AC-21-01 AC-21-02 AC-21-03 AC-21-04 AC-57-01 AC-57-02 AC-20-06 · подтверждённый архив и возврат без дублей',async t=>{
  const {db,id,transaction}=await fixture(t),{recordPurchase,quote}=api();
  const input={userId:id,kind:'breeder'};
  await db.query("insert into iam_memberships(user_id,kind,status,basis) values($1,'breeder','approved','archive')",[id]);
  const row={...input,...fact(5000000),at:new Date(Date.now()-3600000),archive:true,revision:1};
  for(const bad of [{fullyPaid:false},{fullyShipped:false},{buyerVerified:false},{paid:4500000}]){
    assert.equal(await transaction(tx=>recordPurchase(tx,{...row,...bad})),false);
  }
  assert.equal(await transaction(tx=>recordPurchase(tx,row)),true);
  assert.equal(await transaction(tx=>recordPurchase(tx,row)),false);
  assert.equal((await quote(db,input)).current.name,'Серебро');
  assert.equal((await quote(db,input)).balance,0);
  await transaction(tx=>recordPurchase(tx,{...row,revision:2,returned:500000}));
  await transaction(tx=>recordPurchase(tx,row));
  const after=await quote(db,input);
  assert.deepEqual([after.current.name,after.stats.turnover,after.rateBps],['Старт',4500000,300]);
  assert.equal((await db.query('select from points')).rowCount,0);
});


function sampleForm(terms,version) {
  const b={kind:terms.kind,action:'preview',version,metric:terms.metric,months:terms.months,
    welcome:terms.welcome,welcomeDays:terms.welcomeDays,first:terms.firstBps/100,
    reviewText:terms.reviewText,reviewVideo:terms.reviewVideo,count:terms.tiers.length,
    amount:'1150',requested:'172',available:'500',history:'9000',starts:''};
  terms.tiers.forEach((t,i)=>{
    b['name'+i]=t.name;
    b['rate'+i]=t.rateBps/100;
    b['limit'+i]=t.limitBps/100;
    b['referral'+i]=t.referralBps/100;
    for(const [field,n] of Object.entries(t.all)) b[field+i]=field==='turnover'?n/100:n;
  });
  return b;
}

test('LEVEL-02 LEVEL-05 AC-18-05 AC-20-01 AC-20-02 AC-21-06 AC-56-05 AC-61-01 · администратор моделирует и сохраняет новую версию, участник видит только свои условия',async t=>{
  const {input,db,set,login,adminPhone}=await fixture(t);
  const owner=await login(),admin=await login(adminPhone),path='/admin/levels',profile='/app/profile/level';
  assert.equal((await owner(path)).status,403);
  assert.equal((await owner(profile)).status,403);
  await set('approved');
  const start=await api().terms(db,'owner');
  const form=sampleForm(start.policy,start.version);
  assert.equal((await owner(path,form)).status,403);
  const visible=await owner(profile);
  assert.match(visible.text,/Перв|Приветствен/);
  assert.match(visible.text,/500/);
  assert.doesNotMatch(visible.text,/Сохранить версию/);
  assert.match((await admin(path)).text,/Калькулятор/);
  const calc=await admin(path,form);
  assert.equal(calc.status,200);
  assert.match(calc.text,/150 балл/);
  assert.match(calc.text,/40 балл/);
  assert.match(calc.text,/По числу заказов/);
  assert.match(calc.text,/За всё время/);
  assert.equal((await api().terms(db,'owner')).version,start.version);
  const change={...form,action:'publish',rate0:'3,75',welcomeDays:0,welcome:300,offers0:'Щенки'};
  for(const bad of [{starts:'2001-01-01'},{starts:'2098-02-31'},{limit1:101},{count:-1},{rate0:'3.777'},{metric:'oops'}]){
    assert.equal((await admin(path,{...change,...bad})).status,422);
  }
  const responses=await Promise.all([admin(path,change),admin(path,change)]);
  assert.deepEqual(responses.map(x=>x.status).sort(),[303,409]);
  const after=await api().quote(db,input);
  assert.equal(after.rateBps,375);
  assert.equal(after.balance,500);
  assert.ok(after.expiresAt);
  const {rows:[second]}=await db.query("INSERT INTO users(phone,name,password_hash,referral_code) VALUES ('+79000008411','Инна','!','LEVEL-B') RETURNING id");
  await db.query("insert into iam_memberships(user_id,kind,status,basis) values($1,'owner','approved','invite')",[second.id]);
  const next=await api().quote(db,{kind:'owner',userId:second.id});
  assert.equal(next.balance,300);
  assert.equal(next.expiresAt,null);
  assert.match((await owner(profile)).text,/Щенки/);
  assert.equal((await admin(path,{...change,version:after.version,starts:'2099-03-01',rate0:'4'})).status,303);
  assert.equal((await api().quote(db,input)).rateBps,375);
  assert.equal((await api().quote(db,{...input,now:new Date('2099-02-28T21:00:00Z')})).rateBps,400);
});

test('LEVEL-04 AC-21-02 AC-21-03 AC-21-04 AC-57-02 · настройка питомника и группы альтернатив, без обязательной публикации',async t=>{
  const {login,adminPhone,db,id}=await fixture(t),path='/admin/levels';
  const admin=await login(adminPhone),terms=await api().terms(db,'breeder');
  const breeder=await login();
  const form={...sampleForm(terms.policy,terms.version),first:0,colleagueWelcome:350,familyRate2:'2,75',familyFirst2:250,familyMonths2:0,familyFrom2:1,
    colleagueRate2:'1,3',colleagueFirst2:100,colleagueMonths2:5,colleagueFrom2:2,breed2:'1',proof2:'1',orders2:'0',
    choices2:'Оборот 100000 | Семьи 4\nКоллеги 2 | Отзывы 1',kits2:'На каждого малыша'};
  assert.match((await admin(path+'?kind=breeder')).text,/Обязательные/);
  assert.equal((await admin(path,{...form,choices2:'неверное условие'})).status,422);
  assert.equal((await admin(path,{...form,action:'add'})).status,200);
  assert.equal((await admin(path,{...form,action:'publish'})).status,303);
  const p=await api().terms(db,'breeder');
  assert.equal(p.policy.tiers[2].any.length,2);
  assert.deepEqual(p.policy.tiers[2].required,['breed','proof']);
  assert.equal(p.policy.firstBps,0);
  assert.equal(p.policy.colleagueWelcome,350);
  assert.deepEqual(p.policy.tiers[2].family,{first:250,from:1,months:0,rateBps:275});
  assert.deepEqual(p.policy.tiers[2].colleague,{first:100,from:2,months:5,rateBps:130});
  await db.query("insert into iam_memberships(user_id,kind,status,basis) values($1,'breeder','approved','application')",[id]);
  const {rows:[site]}=await db.query("insert into kennel_sites(user_id,slug,title,breeds) values ($1,'demo','Учебный','Мопс') returning id",[id]);
  assert.equal((await breeder(path+'/proof',{site:site.id,action:'confirm'})).status,403);
  assert.equal((await admin(path+'/proof',{site:site.id,action:'confirm'})).status,303);
  assert.equal((await db.query('SELECT FROM level_kennel_proofs')).rowCount,1);
  assert.match((await breeder('/app/profile/level')).text,/Питомник|Заводчик/);
  assert.equal((await admin(path+'/proof',{site:site.id,action:'revoke'})).status,303);
  assert.equal((await db.query('SELECT FROM level_kennel_proofs')).rowCount,0);
});
