const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID:id} = require('node:crypto');
const {Pool} = require('pg');
const {startLocal} = require('../scripts/local-test');
const {sync} = require('../src/onec/paymentSync');

const start = Date.parse('2026-12-24T10:00:00+03:00'); // Четверг, рабочее время.
const at = seconds => new Date(start + seconds * 1000);
const amount = 12567;
function payment(state,closed=false,object=id()){
  const paid={unpaid:0,partial:4501,paid:amount,extra:amount+11,review:null}[state];
  return {state,closed,object,analytics:[id()],total:amount,paid,due:paid===null?null:amount-paid,
    reason:state==='review'?'adjustments':null};
}

async function setup(t){
  const {db,close}=await startLocal();
  const url=new URL(process.env.TEST_DATABASE_URL);
  url.pathname='/'+db.database;
  const pool=new Pool({connectionString:url.href,types:require('../src/money').types});
  t.after(async()=>{await pool.end();await close()});
  const one=async(sql,args)=>(await db.query(sql,args)).rows[0];
  const snapshot=ref=>one(`SELECT ref,state,total::int,paid::int,due::int,object,reason,closed,closed_since,
      checked_at,stale,next_check,next_check='infinity'::timestamptz AS archived
    FROM ut_payment_snapshots WHERE ref=$1`,[ref]);

  const source=new Map(), batches=[];
  let fail=false;
  const query=async()=>assert.fail('Днём не нужно отдельно искать изменения закрытых заказов');
  async function fetchBatch(refs){
    batches.push([...refs]);
    if(fail)throw Error('HTTP503');
    return new Map(refs.map(ref=>[ref,{...source.get(ref)}]));
  }
  const run=(seconds,options={})=>sync(pool,{now:at(seconds),query,fetchBatch,...options});
  async function archive(ref,days=0,posted=true,total=125.67){
    const status=source.get(ref)?.closed?'Закрыт':'КОбеспечению';
    await db.query(`INSERT INTO archive_orders(ref,num,ordered,posted,status,total,currency,phones,data,imported_at)
      VALUES($1,$2,($3::timestamptz AT TIME ZONE 'Europe/Moscow') - $4::int * interval '1 day',
        $5,$6,$7,'RUB','{}',$8,$3)`,[ref,'УТ-'+ref,at(-60),days,posted,status,total,{lines:[{name:'Корм',qty:1}]}]);
  }
  async function site(ref){
    const {id:buyer}=await one(`INSERT INTO users(phone,name,password_hash,referral_code)
      SELECT '+79000000011','Покупатель',password_hash,$1 FROM users WHERE is_admin LIMIT 1 RETURNING id`,[id()]);
    const {id:order}=await one(`INSERT INTO orders(user_id,items,address,total,status,points_used,created_at)
      VALUES($1,$2,'Тест',135.67,'new',10,$3) RETURNING id`,[buyer,JSON.stringify([{name:'Корм',qty:1,price:135.67}]),at(-120)]);
    await db.query(`INSERT INTO ut_orders(order_id,state,job,observed_version,updated_at)
      VALUES($1,'synced',$2,'same',$3)`,[order,{ref,number:'00УТ-123456',version:'same',posted:true},at(-120)]);
    await db.query(`INSERT INTO order_payment_checks(order_id,bank_id,bank_number,edit_revision,amount_kopecks,state)
      VALUES($1,$2,'BANK-1',0,$3,'pending')`,[order,id(),amount]);
    await db.query("INSERT INTO points(user_id,amount,reason,ref_type,ref_id) VALUES($1,-10,'order','order',$2)",[buyer,order]);
  }
  return {db,one,snapshot,source,batches,run,site,archive,outage:value=>{fail=value}};
}

test('Сверка оплаты 1С не зависит от версии заказа и не изменяет заказ, банковскую оплату или баллы',async t=>{
  const {db,one,snapshot,source,batches,run,site,archive,outage}=await setup(t);
  const ref=id();
  source.set(ref,payment('unpaid'));
  await site(ref);
  await archive(ref); // Та же ссылка в двух источниках.
  const business=()=>one(`SELECT (SELECT jsonb_agg(o) FROM orders o) AS orders,
    (SELECT jsonb_agg(u) FROM ut_orders u) AS exchange,
    (SELECT jsonb_agg(c) FROM order_payment_checks c) AS checks,
    (SELECT jsonb_agg(p) FROM points p) AS points,
    (SELECT jsonb_agg(a) FROM archive_orders a) AS archive`);
  const original=await business();
  for(const [seconds,lock] of [[-60,7340001],[-30,915340]]){
    await db.query('SELECT pg_advisory_lock($1)',[lock]);
    try {
      const result=await run(seconds);
      assert.equal(result.ok,false);
      assert.equal(result.busy,true);
    } finally {await db.query('SELECT pg_advisory_unlock($1)',[lock])}
  }
  assert.equal(batches.length,0);
  assert.equal(await snapshot(ref),undefined);
  const first=await run(0);
  assert.equal(first.ok,true,first.error);
  assert.equal(first.count,1);
  assert.deepEqual(batches,[[ref]]);
  const unpaid=await snapshot(ref);
  assert.deepEqual([unpaid.state,unpaid.total,unpaid.paid,unpaid.due,unpaid.stale],['unpaid',amount,0,amount,false]);
  assert.deepEqual(unpaid.next_check,at(300));
  source.set(ref,payment('paid',false,unpaid.object));
  await run(270);
  assert.equal(batches.length,1);
  assert.equal((await run(300)).count,1);
  const paid=await snapshot(ref);
  assert.deepEqual([paid.state,paid.paid,paid.due,paid.object,paid.checked_at],['paid',amount,0,unpaid.object,at(300)]);

  outage(true);
  const failed=await run(600);
  assert.equal(failed.ok,false);
  assert.ok(failed.error);
  const stale=await snapshot(ref);
  assert.equal(stale.stale,true);
  for(const key of ['state','total','paid','due','object','checked_at'])assert.deepEqual(stale[key],paid[key]);
  outage(false);
  await run(630);
  assert.equal(batches.length,3);
  assert.equal((await run(720)).count,1);
  const fresh=await snapshot(ref);
  assert.deepEqual([fresh.stale,fresh.checked_at],[false,at(720)]);
  assert.deepEqual(await business(),original);
});

test('Открытые заказы, недавнее закрытие, старый долг и погашенный долг имеют разные сроки сверки',async t=>{
  const {source,archive,snapshot,run,batches}=await setup(t);
  const open=id(),recent=id(),settled=id(),debt=id(),review=id(),extra=id();
  for(const [ref,state,closed,days] of [[open,'partial',false,0],[recent,'paid',true,1],
    [settled,'paid',true,14],[debt,'unpaid',true,14],[review,'review',false,0],[extra,'extra',false,0]]){
    source.set(ref,payment(state,closed));
    await archive(ref,days);
  }
  await archive(id(),0,false);
  await archive(id(),0,true,0);
  const result=await run(0);
  assert.equal(result.ok,true,result.error);
  assert.equal(result.count,source.size);
  assert.deepEqual(batches[0].slice().sort(),[...source.keys()].sort());
  const partial=await snapshot(open);
  assert.deepEqual([partial.paid,partial.due,partial.closed_since,partial.next_check],[4501,8066,null,at(300)]);
  assert.deepEqual((await snapshot(recent)).next_check,at(3600));
  assert.equal((await snapshot(settled)).archived,true);
  const night=(await snapshot(debt)).next_check;
  assert.ok(night>=at(15*3600) && night<at(19*3600),'Старый долг проверяется следующей ночью с 01 до 05 МСК');
  const unknown=await snapshot(review);
  assert.deepEqual([unknown.state,unknown.paid,unknown.due,unknown.reason],['review',null,null,'adjustments']);
  assert.equal((await snapshot(extra)).due,-11);

  source.set(open,payment('paid',true,partial.object));
  assert.ok((await run(300)).ok);
  const closed=await snapshot(open);
  assert.deepEqual([closed.closed,closed.closed_since,closed.next_check],[true,at(300),at(3900)]);
  assert.ok((await run(3900)).ok);
  const again=await snapshot(open);
  assert.deepEqual([again.closed_since,again.next_check],[at(300),at(7500)]);
});

test('За один запуск обрабатываются до 40 разных заказов, в первую очередь заказы сайта',async t=>{
  const {source,site,archive,batches,run}=await setup(t);
  for(let i=0;i<41;i++){
    const ref=id();
    source.set(ref,payment('unpaid'));
    await archive(ref);
  }
  const linked=id();
  source.set(linked,payment('unpaid'));
  await site(linked);
  assert.equal((await run(0)).count,40);
  assert.equal(batches.length,1);
  assert.equal(batches[0].length,40);
  assert.ok(batches[0].includes(linked));
  assert.equal((await run(30)).count,2);
  assert.equal(batches.length,2);
  assert.deepEqual(batches.flat().sort(),[...source.keys()].sort());
});

test('Ночью проверяем изменения группами, откладываем повтор после сбоя и перечитываем только затронутый заказ',async t=>{
  const {source,archive,snapshot,run,one}=await setup(t);
  const keys=Array.from({length:21},()=>id()).sort();
  const first=id(),other=id(),untagged=id();
  for(const [ref,analytics] of [[first,keys.slice(0,1)],[other,keys.slice(1)],[untagged,[]]]){
    source.set(ref,{...payment('paid',true),analytics});
    await archive(ref,14);
  }
  const initial=await run(0);
  assert.equal(initial.count,3);
  assert.equal(initial.missingAnalytics,1);
  assert.equal((await snapshot(untagged)).archived,false);
  const night=15*3600+60;
  const outage=await run(night,{query:async()=>{throw Error('HTTP503')}});
  assert.equal(outage.stage,'changes');
  assert.equal((await snapshot(first)).stale,false);
  assert.equal((await run(night+120)).count,0);
  assert.equal((await one('SELECT last_scan FROM ut_payment_sync')).last_scan,null);
  const queries=[];
  const query=async(name,fields,filter)=>{
    queries.push({name,filter});
    if(name.endsWith('/Balance')&&filter.includes(keys[0]))return [{
      АналитикаУчетаПоПартнерам_Key:keys[0],ОбъектРасчетов_Key:source.get(first).object,КОплатеBalance:125.67
    }];
    return [];
  };
  const retry=night+3600;
  assert.equal((await run(retry)).count,1); // Нет аналитики, проверяем напрямую.
  const scan=await run(retry+30,{query});
  assert.deepEqual([scan.changed,scan.more,scan.requests],[1,true,2]);
  assert.ok(queries[0].filter.includes(keys[19])&&!queries[0].filter.includes(keys[20]));
  assert.equal((await snapshot(first)).stale,true);
  assert.equal((await snapshot(other)).stale,false);
  source.set(first,payment('unpaid',true));
  assert.equal((await run(retry+60)).count,1);
  assert.equal((await snapshot(first)).state,'unpaid');
  assert.equal((await run(retry+90,{query})).more,false);
  assert.equal(queries.length,4);
  assert.ok(queries[2].filter.includes(keys[20]));
  assert.equal((await run(retry+120)).count,0);
  assert.equal((await snapshot(other)).archived,true);
  assert.deepEqual((await one('SELECT last_scan FROM ut_payment_sync')).last_scan,at(retry+90));
});

test('При медленных ответах уменьшаем порцию и увеличиваем паузу, не останавливая очередь',async t=>{
  const {source,archive,one,run}=await setup(t);
  for(let i=0;i<82;i++){
    const ref=id();
    source.set(ref,payment('unpaid'));
    await archive(ref);
  }
  for(const [step,count,size,pause] of [[0,40,20,10],[60,20,10,20],[120,10,10,30],[180,10,10,30]]){
    let elapsed=0;
    const r=await run(step,{clock:()=>{const v=elapsed;elapsed+=5500;return v}});
    assert.deepEqual([r.ok,r.count,r.wait],[true,count,pause*1000]);
    assert.equal((await one('SELECT batch_size FROM ut_payment_sync')).batch_size,size);
    assert.ok((await run(step+5)).wait>0);
  }
  assert.equal((await run(240)).count,2);
});

test('Неполный ответ по одному документу не блокирует обработку остальных',async t=>{
  const {source,site,archive,snapshot,run}=await setup(t);
  const first=id(),other=id();
  source.set(first,payment('unpaid'));
  source.set(other,payment('paid'));
  await site(first);
  await archive(other);
  const broken={fetchBatch:async()=>{throw Error('short')}};
  for(const seconds of [0,30])assert.equal((await run(seconds,broken)).error,'short');
  assert.equal((await snapshot(first)).stale,true);
  assert.equal((await run(120)).count,1);
  assert.equal((await snapshot(other)).state,'paid');
  assert.equal((await snapshot(first)).state,'review');
});
