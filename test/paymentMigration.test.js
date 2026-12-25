const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {randomBytes,randomUUID}=require('node:crypto');
const {Client}=require('pg');
const {startLocal}=require('../scripts/local-test');
const {fingerprint}=require('../src/onec/exchange');
const {panel,service}=require('../src/payments/orderLinks');
const schema=readFileSync(join(__dirname,'../src/db/order-history.sql'),'utf8');
const env={PUBLIC_URL:'https://shop.example',SBER_ORDER_LINKS:'1',SESSION_SECRET:'example',
  SBER_PROD_USERNAME:'test',SBER_PROD_PASSWORD:'test'};

test('Переход на постоянную страницу и конкурентная выдача',async t=>{
  const {db,close}=await startLocal();
  t.after(close);
  const one=async(sql,args)=>(await db.query(sql,args)).rows[0];
  const order=async number=>{
    const o=await one(`INSERT INTO orders(user_id,status,total,items,details,address,onec_auto)
      SELECT id,'confirmed',23,'[{"name":"Корм","qty":1,"price":23}]',
        '{"method":"pickup","payment":"online","delivery_price":0,"sberLink":true}','',true
        FROM users WHERE is_admin LIMIT 1 RETURNING *`);
    const job={action:'poll',hash:fingerprint(o),posted:true,number,version:'1',ref:randomUUID(),
      shipment:{paymentReady:true},doc:{СуммаДокумента:23}};
    await db.query("INSERT INTO ut_orders(order_id,state,job) VALUES($1,'synced',$2)",[o.id,job]);
    return {...o,job,exchange:'synced'};
  };
  await t.test('Сохраняется действующая автоматическая ссылка. Старые ручные операции не переносятся',async()=>{
    const o=await order('00УТ-012345');
    const code=randomBytes(16).toString('base64url'), old=randomBytes(16).toString('base64url');
    const bank=randomUUID(), form='https://epay.sberbank.ru/pp/pay_ru?orderId='+bank;
    await db.query(`INSERT INTO order_payment_links
      (code,order_id,bank_number,edit_revision,amount_kopecks,managed,order_hash,ut_ref,form_url,
       created_at,expires_at,closed_at)
      VALUES($1,$2,'00УТ-012345',0,2300,true,$3,$4,NULL,now()-interval '8 days',now()-interval '1 day',now()),
            ($5,$2,'00УТ-012345-abcd',0,2300,true,$3,$4,$6,now(),now()+interval '6 days',NULL)`,
      [old,o.id,o.job.hash,o.job.ref,code,form]);
    await db.query(`INSERT INTO order_payment_checks(order_id,bank_id,bank_number,edit_revision,amount_kopecks,state)
      VALUES($1,$2,'00УТ-012345-abcd',0,2300,'pending')`,[o.id,bank]);
    const manual=await order('00УТ-012346');
    await db.query(`INSERT INTO order_payment_links(code,order_id,bank_number,edit_revision,amount_kopecks,actor,expires_at)
      VALUES($1,$2,'manual',0,2300,$3,now()+interval '2 minutes')`,[randomBytes(16).toString('base64url'),manual.id,manual.user_id]);
    await db.query(schema);
    await db.query(schema);
    const data=await panel(db,o,env);
    assert.equal(data.url,env.PUBLIC_URL+'/pay#'+code);
    assert.equal(data.canPay,true);
    assert.deepEqual(data.history.map(x=>x.state),['expired','pending']);
    assert.equal((await one('SELECT count(*) FROM order_payment_pages')).count, '1');
    const first=await one('SELECT * FROM order_payment_links WHERE code=$1',[code]);
    assert.equal(first.bank_id,bank);
    assert.equal(first.form_url,form);
    await db.query("UPDATE order_payment_links SET bank_state='paid',closed_at=now(),form_url=NULL WHERE code=$1",[code]);
    await db.query(`INSERT INTO order_payment_links(code,order_id,bank_number,edit_revision,amount_kopecks,
      credit_kopecks,total_kopecks,managed,order_hash,ut_ref,expires_at) VALUES($1,$2,'00УТ-012345/2',1,
      700,2300,3000,true,$3,$4,now()+interval '7 days')`,[randomBytes(16).toString('base64url'),o.id,o.job.hash,o.job.ref]);
    await db.query(schema);
    assert.equal((await one('SELECT code FROM order_payment_pages WHERE order_id=$1',[o.id])).code,code);
    assert.equal((await one('SELECT bank_state FROM order_payment_links WHERE code=$1',[code])).bank_state,'paid');
    assert.equal((await one('SELECT bank_state FROM order_payment_links WHERE bank_number=$1',['00УТ-012345/2'])).bank_state,null);
  });
  for (const retry of [false,true]) await t.test('Два воркера отправляют только одну регистрацию · '+(retry?'повтор':'новая'),async()=>{
    const o=await order(retry?'00УТ-012348':'00УТ-012347');
    if (retry) {
      const code=randomBytes(16).toString('base64url');
      await db.query(`INSERT INTO order_payment_links
        (code,order_id,bank_number,edit_revision,amount_kopecks,total_kopecks,managed,order_hash,ut_ref,
          created_at,expires_at,failed_at,next_check)
        VALUES($1,$2,$3,0,2300,2300,true,$4,$5,now()-interval '2 minutes',now()+interval '6 days',
          now()-interval '100 seconds',now())`,[code,o.id,o.job.number,o.job.hash,o.job.ref]);
      await db.query('INSERT INTO order_payment_pages(order_id,code,ut_ref) VALUES($1,$2,$3)',[o.id,code,o.job.ref]);
    }
    const {host,port,database,user,password}=db.connectionParameters;
    const second=new Client({host,port,database,user,password,types:require('../src/money').types});
    await second.connect();
    try {
      let calls=0,release,entered;
      const pending=new Promise(resolve=>{release=resolve;});
      const started=new Promise(resolve=>{entered=resolve;});
      const worker=client=>service({
        env:retry?{...env,SBER_ORDER_RETRY:[o.id,o.job.number,2300,Math.floor(Date.now()/1000)].join('|')}:env,db:client,tx:async fn=>{
          await client.query('BEGIN');
          try {const result=await fn(client); await client.query('COMMIT');return result;}
          catch (err) {await client.query('ROLLBACK');throw err;}
        },
        verify:async()=>true,readPayments:async([id])=>new Map([[id,{state:'unpaid',closed:false,paid:0,total:2300,due:2300,credits:[]}]]),
        bank:{async call(op){
          if (retry && op==='getOrderStatusExtended') throw Object.assign(Error(),{code:'5',reason:'order_not_found'});
          assert.equal(op,'register'); calls++;
          entered();
          if (calls===1) await pending;
          const orderId=randomUUID();
          return {orderId,formUrl:'https://epay.sberbank.ru/pp/pay_ru?orderId='+orderId};
        }},
      });
      const first=worker(db).tick();
      await Promise.race([started,first]);
      try {
        assert.equal(calls,1);
        await second.query('UPDATE orders SET sber_next_try=NULL WHERE id=$1',[o.id]);
        await worker(second).tick();
      } finally {release();await first;}
      assert.equal(calls,1);
      assert.equal((await panel(db,o,env)).canPay,true);
      assert.equal((await one('SELECT count(*) FROM order_payment_links WHERE order_id=$1',[o.id])).count,'1');
    } finally {await second.end();}
  });
});
