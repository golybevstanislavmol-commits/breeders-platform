const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { Pool } = require('pg');
const { MemoryStore } = require('express-session');
const { startLocal } = require('../scripts/local-test');
const { pool } = require('../src/db');
const { createApp } = require('../src/app');
const warehouse = require('../src/onec/warehouse');

test('Проверка расходного ордера отдельно от карточки заказа', async t => {
  const { db, close, adminPhone, password } = await startLocal();
  const target = new URL(process.env.TEST_DATABASE_URL);
  target.pathname = '/' + db.database;
  const local = new Pool({connectionString:target.href,types:require('../src/money').types});
  t.after(async()=>{await local.end(); await close();});
  // Карточка параллельно читает историю, очередь и остатки в тестовой БД.
  t.mock.method(pool,'query',(...args)=>local.query(...args));
  t.mock.method(pool,'connect',()=>local.connect());
  const previous = process.env.ONEC_ORDER_EXCHANGE;
  process.env.ONEC_ORDER_EXCHANGE = '1';
  t.after(()=>{
    if (previous==null) delete process.env.ONEC_ORDER_EXCHANGE;
    else process.env.ONEC_ORDER_EXCHANGE=previous;
  });
  t.mock.method(require('../src/onec/exchangeAdmin'),'enabled',()=>true);
  t.mock.method(require('../src/onec/intake'),'enabled',()=>true);
  t.mock.method(require('../src/onec/intake'),'retail',()=>true);
  let state;
  const check = t.mock.method(warehouse,'forDisplay',async()=>state);
  const server = createApp({store:new MemoryStore()}).listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  async function login(phone) {
    const res = await fetch(base+'/login',{method:'POST',redirect:'manual',headers:{origin:base},
      body:new URLSearchParams({phone,password})});
    assert.equal(res.status,302);
    const cookie = res.headers.get('set-cookie').split(';')[0];
    return (path,body)=>fetch(base+path,{redirect:'manual',headers:{cookie,origin:base},
      method:body?'POST':'GET',body:body&&new URLSearchParams(body)});
  }

  const one = async (sql,args)=>(await db.query(sql,args)).rows[0];
  const user = (phone,role)=>one(`INSERT INTO users(name,phone,role,password_hash,referral_code)
    SELECT 'Тест', $1,$2,password_hash,$3 FROM users WHERE is_admin LIMIT 1 RETURNING id,phone`,
    [phone,role,randomUUID()]);
  const staff = await user('+79000000051','manager'), buyer = await user('+79000000052','breeder');
  await db.query("INSERT INTO analytics_actions(subject,manager,result,note) VALUES($1,$2,'assigned','')",
    ['u'+buyer.id,staff.id]);
  const manager = await login(staff.phone), admin = await login(adminPhone), customer = await login(buyer.phone);
  const {id} = await one(`INSERT INTO orders(user_id,items,total,address,details,onec_auto)
    VALUES ($1,$2,350,'Тестовая 1',$3,true) RETURNING id`,
    [buyer.id,JSON.stringify([{sku:'A-1',name:'Корм',qty:1,price:350}]),
      {method:'courier',delivery_price:0,payment:'cash',phone:buyer.phone}]);
  const job = {ref:randomUUID(),number:'00УТ-000123',version:'v1',warehouse:'clear',action:'poll',
    posted:true,remote:'КОбеспечению',map:{retail:true},lineStatuses:{byLine:{}}};
  await db.query("INSERT INTO ut_orders(order_id,state,job) VALUES($1,'synced',$2)",[id,job]);
  const snapshot=async(orderId,{payment='unpaid',paid=0,stale=false}={})=>{
    await db.query(`INSERT INTO ut_payment_snapshots
      (ref,state,total,paid,due,stale,checked_at,next_check,source_version)
      SELECT (u.job->>'ref')::uuid,$2,((o.total-o.points_used)*100)::bigint,$3::bigint,
        ((o.total-o.points_used)*100)::bigint-$3,$4,now(),now()+interval '5 minutes',
        concat_ws(':','s',o.id,o.status,o.edit_revision,u.job->>'version',u.observed_version)
      FROM orders o JOIN ut_orders u ON u.order_id=o.id WHERE o.id=$1`,
      [orderId,payment,paid,stale]);
  };

  await t.test('В карточке менеджера нет ручного подтверждения заказа и получения',async()=>{
    const card=async()=> (await manager('/manager/orders/'+id)).text();
    const fresh=await card();
    assert.doesNotMatch(fresh,/Подтвердить заказ|name="status" value="confirmed"|Отметить отгрузку/);
    assert.doesNotMatch(fresh,/Сохранить заметку|Внутренняя заметка|ds-progress|Остатки справочные/);
    assert.match(fresh,/Повторить как новый/);
    assert.match(await (await admin('/admin/desk/'+id)).text(),/>Подтвердить заказ<\/button>/);
    await db.query("UPDATE orders SET status='confirmed' WHERE id=$1",[id]);
    assert.match(await card(),/>Отметить отгрузку<\/button>/);
    await db.query("UPDATE orders SET status='shipped' WHERE id=$1",[id]);
    assert.doesNotMatch(await card(),/Подтвердить получение|Проверить получение|delivery_courier|delivery_failed/);
  });

  for (const [read,path,status] of [[manager,'/manager/orders/','new'],[admin,'/admin/desk/','confirmed']]) {
    await t.test(path+id+' · '+status,async()=>{
      await db.query('UPDATE orders SET status=$2 WHERE id=$1',[id,status]);
      await snapshot(id);
      const before = check.mock.callCount();
      const card = await read(path+id);
      assert.equal(card.status,200);
      const html = await card.text();
      assert.equal(check.mock.callCount(),before);
      assert.ok(html.includes(job.number));
      assert.match(html,/Корм/);
      assert.match(html,/id="ds-history"/);
      const url = html.match(/data-warehouse-check="([^"]+)"/)?.[1];
      assert.ok(url?.startsWith(path+id+'/warehouse?version=') && new URL(url,base).searchParams.get('version'));
      const actions = html.match(/<[^>]*\bdata-warehouse-action\b[^>]*>/g) || [];
      assert.ok(actions.some(tag=>tag.includes('href="'+path+id+'/edit')),'Скрыта правка');
      assert.ok(actions.some(tag=>tag.includes('value="cancelled"') && /\sdisabled\b/.test(tag)),'Отключена отмена');
      for (const tag of actions) {
        assert.match(tag,/\shidden\b/);
        assert.match(tag,/\sinert\b/);
      }

      assert.equal((await customer(url)).status,403);
      if (read===admin) assert.equal((await manager(url)).status,403);
      assert.equal((await read(url+'x')).status,409);
      assert.equal(check.mock.callCount(),before);
      for (state of ['clear','locked','unknown']) {
        const result = await read(url);
        assert.equal(result.status,200);
        assert.match(result.headers.get('cache-control'),/no-store/);
        assert.deepEqual(await result.json(),{state});
        assert.deepEqual(check.mock.calls.at(-1).arguments.slice(0,4),[status,'synced',job.ref,'clear']);
      }
      // Пока 1С отвечала, коллега успел изменить заказ. Ответ «свободно» уже устарел.
      check.mock.mockImplementationOnce(async()=>{
        await db.query('UPDATE orders SET edit_revision=edit_revision+1 WHERE id=$1',[id]);
        return 'clear';
      });
      assert.equal((await read(url)).status,409);
      // Повторный запрос со старой версией отклоняется до обращения в 1С.
      assert.equal((await read(url)).status,409);
      assert.equal(check.mock.callCount(),before+4);
      await db.query('DELETE FROM ut_payment_snapshots WHERE ref=$1',[job.ref]);
    });
  }

  await t.test('Локальный запрет и завершённый заказ не требуют запроса в 1С', async()=>{
    const before = check.mock.callCount();
    for (const [status,warehouse] of [['new','locked'],['confirmed','unknown'],['shipped','clear']]) {
      await db.query('UPDATE orders SET status=$2 WHERE id=$1',[id,status]);
      await db.query('UPDATE ut_orders SET job=$2 WHERE order_id=$1',[id,{...job,warehouse}]);
      const html = await (await manager('/manager/orders/'+id)).text();
      assert.match(html,/Корм/);
      assert.doesNotMatch(html,/data-warehouse-check|>Изменить заказ<|value="cancelled"/);
      if (warehouse==='locked') assert.match(html,/создан расходный ордер/);
    }
    assert.equal(check.mock.callCount(),before);
  });

  await t.test('Ордера видны всем сотрудникам, расхождение сумм и его версия доступны администратору',async()=>{
    const lead=await login((await user('+79000000053','lead_manager')).phone);
    const shipment={checkedAt:'2026-12-23T12:05:00Z',orders:[
      {number:'УТ-000100',status:'Отгружен',posted:true,deleted:false},
      {number:'УТ-000101',status:'КОтгрузке',posted:false,deleted:false},
    ],warning:{kind:'mismatch',order:350,invoice:390.5,collect:390.5}};
    const sync={...job,warehouse:'locked',shipment,invoice:{posted:true,number:'00УТ-000456'}};
    await db.query("UPDATE orders SET status='new' WHERE id=$1",[id]);
    await db.query("UPDATE ut_orders SET job=$2 WHERE order_id=$1",[id,sync]);
    const view=async(read,path)=>{
      const res=await read((read===admin?'/admin/desk':'/manager/orders')+path);
      assert.equal(res.status,200);
      return res.text();
    };
    const plain=html=>html.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ');
    const watch=async read=>{
      const {items:[row]}=JSON.parse(await view(read,'/locks?alerts=1&ids='+id));
      assert.deepEqual(Object.keys(row).sort(),['amount_version','id','lock_id','lock_name','series_at','series_message']);
      return row.amount_version;
    };
    const version=await watch(admin);
    assert.ok(version);
    for (const read of [manager,lead,admin]) {
      const paths=read===admin?['?view=amounts']:['?team=1&view=amounts','?team=1&issue=amounts'];
      if(read===manager)paths.push('?view=amounts');
      for (const path of [...paths,'/'+id+'?team=1']) {
        const html=await view(read,path);
        const text=plain(html);
        if (read===admin) {
          assert.match(text,/Суммы не совпадают Заказ 1С 350 ₽ Счёт 390,5 ₽ К получению курьером 390,5 ₽/);
          assert.ok(html.includes('data-amount-version="'+version+'"'));
          if(path[0]==='?')assert.match(text,/Сверить суммы · 1/);
        } else {
          assert.doesNotMatch(html,/Сверить суммы|Суммы не совпадают|К получению курьером|390,5|view=amounts|value="amounts"/);
          assert.ok(!html.includes('data-amount-version="'+version+'"'));
          if(path[0]==='?')assert.match(html,/<option value="open"\s+selected>/);
        }
        if (path[0]==='?') {
          assert.match(text,/Ордера · Отгружен, Черновик/);
        } else {
          assert.match(text,/Расходный ордер № УТ-000100 · Отгружен/);
          assert.match(text,/Расходный ордер № УТ-000101 · Черновик/);
          assert.match(text,/По данным 1С на 23\.12\.26, 15:05 МСК/);
          assert.match(text,/Счёт 1С № 00УТ-000456 · проведён/);
          assert.match(text,/создан расходный ордер/);
          assert.doesNotMatch(text,/Изменить заказ|Отменить заказ|Оплачен|Доставлен/);
          if(read!==admin)assert.doesNotMatch(text,/Подтвердить заказ/);
        }
      }
      const {facets,total}=JSON.parse(await view(read,'/filter-counts?team=1&attention=1'));
      assert.equal(total,read===admin?1:0);
      if(read!==admin){
        assert.equal(await watch(read),null);
        for(const issue of ['amounts','error','manual'])assert.ok(!Object.hasOwn(facets.issue||{},issue));
      }
    }
    shipment.checkedAt='2026-12-23T12:15:00Z';
    await db.query("UPDATE ut_orders SET job=$2 WHERE order_id=$1",[id,sync]);
    assert.equal(await watch(admin),version);
    shipment.warning.collect=360;
    await db.query("UPDATE ut_orders SET job=$2 WHERE order_id=$1",[id,sync]);
    assert.notEqual(await watch(admin),version);
    assert.equal(await watch(manager),null);
    assert.equal(await watch(lead),null);
    shipment.warning=null;
    await db.query("UPDATE ut_orders SET job=$2 WHERE order_id=$1",[id,sync]);
    assert.equal(await watch(admin),null);
    assert.match(plain(await view(admin,'?view=amounts')),/Сверить суммы · 0/);
    assert.doesNotMatch(await view(admin,'/'+id),/Суммы не совпадают/);
    assert.match(plain(await view(manager,'?view=amounts')),/Ордера · Отгружен, Черновик/);
  });

  await t.test('Неизвестный счёт не превращается в 0 ₽, при оплате по ссылке нет сбора денег у двери',async()=>{
    const shipment={orders:[{number:'<номер>',status:'КОтгрузке',posted:true,deleted:false}],
      warning:{kind:'ambiguous',order:350,invoice:null,collect:null}};
    await db.query("UPDATE orders SET details=details || $2::jsonb WHERE id=$1",[id,{payment:'online'}]);
    await db.query("UPDATE ut_orders SET job=$2 WHERE order_id=$1",[id,{...job,warehouse:'locked',shipment,invoice:{number:'00УТ-000456'}}]);
    const card=await (await manager('/manager/orders/'+id)).text();
    assert.match(card,/&lt;номер&gt; · <b>К отгрузке/);
    assert.doesNotMatch(card,/Найдено несколько счетов|Счёт <b>нет данных|К получению курьером|00УТ-000456 · проведён/);
    const html=await (await admin('/admin/desk/'+id)).text();
    assert.match(html,/&lt;номер&gt; · <b>К отгрузке/);
    assert.match(html,/Найдено несколько счетов/);
    assert.match(html,/Счёт <b>нет данных/);
    assert.match(html,/Последний связанный счёт 1С № 00УТ-000456/);
    assert.doesNotMatch(html,/<номер>|К получению курьером|00УТ-000456 · проведён/);
  });

  await t.test('До банковской операции правка по ссылке сохраняет форму 1С. Уже открытая форма не обходит блокировку',async t=>{
    state='clear';
    const item=await one(`INSERT INTO products(brand,name,sku,price,stock)
      VALUES ('Тест','Корм','A-2',350,5) RETURNING id,sku,price`);
    const addr={city:'Москва',street:'Тестовая 1'};
    const payment={payment:'online',sberLink:true,sberNumberLink:true,onecPaymentForm:'Безналичная'};
    const {id}=await one(`INSERT INTO orders(user_id,items,total,address,details,onec_auto)
      VALUES ($1,$2,350,'Москва, Тестовая 1',$3,true) RETURNING id`,
      [buyer.id,JSON.stringify([{product_id:item.id,sku:item.sku,name:'Корм',qty:1,price:item.price}]),
        {...payment,method:'courier',addr,delivery_price:0,phone:buyer.phone}]);
    const ref=randomUUID();
    await db.query("INSERT INTO ut_orders(order_id,state,job) VALUES($1,'synced',$2)",
      [id,{...job,ref,dispatch:true,doc:{СуммаДокумента:350},invoice:{ref:randomUUID(),posted:true},
        shipment:{orders:[],checkedAt:new Date().toISOString()}}]);
    const path='/manager/orders/'+id;
    const card=async()=> (await manager(path)).text();
    const edit=body=>manager(path+'/edit',body);
    assert.equal((await edit()).status,409);
    for(const opts of [{stale:true},{payment:'partial',paid:100},{payment:'paid',paid:35000}]){
      await snapshot(id,opts);
      const blocked=await card();
      assert.doesNotMatch(blocked,/>Изменить заказ</);
      assert.match(blocked,opts.stale?/после сверки оплаты/:/В 1С уже есть оплата/);
      assert.equal((await edit()).status,409);
      await db.query('DELETE FROM ut_payment_snapshots WHERE ref=$1',[ref]);
    }
    await snapshot(id);
    const page=await card();
    assert.ok(page.includes('href="'+path+'/edit'));
    const warehouseUrl=page.match(/data-warehouse-check="([^"]+)"/)[1];
    assert.deepEqual(await (await manager(warehouseUrl)).json(),{state:'clear'});
    assert.equal((await customer(path+'/edit')).status,403);
    assert.equal((await admin('/admin/desk/'+id+'/edit')).status,200);
    const prepare=async()=>{
      const res=await edit();
      assert.equal(res.status,200);
      const form=await res.text();
      const payments=form.match(/<select name="payment"[^>]*>([^]*?)<\/select>/)[1];
      assert.match(payments,/value="online"[^>]+selected/);
      assert.equal(payments.match(/<option/g).length,1);
      const field=name=>form.match(new RegExp('name="'+name+'" value="([^"]+)"'))[1];
      const token=field('token'),version=field('version');
      const lock=await manager(path+'/lock',{token,version,op:'acquire'});
      assert.equal(lock.status,200);
      return {token,version,lease:(await lock.json()).lease,revision:field('revision'),subject:'u'+buyer.id,
        lines:JSON.stringify([{...item,qty:2}]),payment:'online',method:'courier',...addr,expected_delivery:'0'};
    };
    const queue=t.mock.method(require('../src/onec/queue'),'deskRevision',async()=>{});
    const first=await prepare();
    for(const bad of [{payment:'qr_cash'},{onecPaymentForm:'Наличная'},{sberLink:'false'},{sberNumberLink:'false'}])
      assert.equal((await edit({...first,...bad})).status,400);
    assert.equal(queue.mock.callCount(),0);
    const saved=await edit(first);
    assert.equal(saved.status,200,await saved.text());
    const revision=queue.mock.calls[0].arguments[3];
    assert.equal(revision.total,700);
    for(const [key,value] of Object.entries(payment))assert.equal(revision.details[key],value);
    const second=await prepare();
    await db.query(`INSERT INTO order_payment_links
      (code,order_id,bank_number,edit_revision,amount_kopecks,actor,expires_at,closed_at)
      VALUES ($1,$2,$3,0,35000,$4,now()+interval '1 hour',now())`,[randomUUID(),id,randomUUID(),staff.id]);
    assert.equal((await edit(second)).status,409);
    assert.equal(queue.mock.callCount(),1);
    await manager(path+'/lock',{token:second.token,lease:second.lease,op:'release'});
    assert.equal((await manager(warehouseUrl)).status,409);
    assert.equal((await edit()).status,409);
    assert.doesNotMatch(await card(),/>Изменить заказ</);
  });

  const cancellable=async({paymentReview=false,viewer=manager}={})=>{
    const o=await one(`INSERT INTO orders(user_id,items,total,points_used,address,details,onec_auto,status)
      VALUES ($1,$2,350,10,'Тестовая 1',$3,true,'confirmed') RETURNING *`,
      [buyer.id,JSON.stringify([{sku:'A-1',name:'Корм',qty:1,price:350}]),
        {method:'pickup',delivery_price:0,payment:'online',payment_review:paymentReview}]);
    const hash=require('../src/onec/exchange').fingerprint(o);
    await db.query("INSERT INTO ut_orders(order_id,state,job) VALUES($1,'synced',$2)",
      [o.id,{...job,ref:randomUUID(),number:'00УТ-'+String(o.id).padStart(6,'0'),hash}]);
    const path='/manager/orders/'+o.id;
    const card=async()=> (await viewer(path)).text();
    const post=(html,status,extra={})=>viewer(path+'/status',{
      token:html.match(/name="token" value="([^"]+)"/)[1],from:o.status,note:'Отказ клиента',
      edit_revision:o.edit_revision,last_event:0,status,...extra});
    const read=()=>one(`SELECT o.status,o.cancel_request_id,o.points_used,u.state,u.job
      FROM orders o JOIN ut_orders u ON u.order_id=o.id WHERE o.id=$1`,[o.id]);
    return {id:o.id,card,post,read};
  };

  await t.test('Онлайн по ссылке, списаны баллы, 1С подтверждает отсутствие оплаты. Отмена идёт на повторную сверку',async()=>{
    const {id,card,post,read}=await cancellable();
    await snapshot(id);
    const html=await card();
    assert.match(html,/value="cancelled"/);
    assert.doesNotMatch(html,/value="request_cancel"/);
    assert.equal((await post(html,'cancelled')).status,303);
    const saved=await read();
    assert.equal(saved.cancel_request_id,null);
    assert.equal(saved.status,'confirmed');
    assert.equal(saved.points_used,10);
    assert.equal(saved.state,'queued');
    assert.equal(saved.job.action,'cancel');
    assert.equal(saved.job.cancelCheck.actor,staff.id);
    assert.equal(saved.job.cancelCheck.note,'Отказ клиента');
    assert.equal((await db.query("SELECT FROM points WHERE reason='refund' AND ref_id=$1",[id])).rowCount,0);
  });

  await t.test('Главный менеджер не может отменить заказ в обход уже поданного запроса при последующем обновлении оплаты',async()=>{
    const lead=await user('+79000000055','lead_manager');
    const viewer=await login(lead.phone);
    const {id,read,card,post}=await cancellable({viewer});
    await snapshot(id);
    const before=await card();
    assert.match(before,/value="cancelled"/);
    await db.query("UPDATE ut_payment_snapshots SET stale=true WHERE ref=$1",[(await read()).job.ref]);
    assert.equal((await post(await card(),'request_cancel')).status,303);
    const pending=await read();
    await db.query("UPDATE ut_payment_snapshots SET stale=false WHERE ref=$1",[pending.job.ref]);
    const html=await card();
    assert.match(html,/Запрос на отмену у администратора/);
    assert.doesNotMatch(html,/value="cancelled"/);
    assert.ok([403,409].includes((await post(before,'cancelled',{last_event:pending.cancel_request_id,
      request_id:pending.cancel_request_id,reviewed:'yes'})).status));
    assert.deepEqual(await read(),pending);
    const path='/admin/desk/'+id;
    const page=await (await admin(path)).text();
    assert.match(page,/Оплата проверена/);
    const form={token:page.match(/name="token" value="([^"]+)"/)[1],from:'confirmed',
      status:'cancelled',request_id:pending.cancel_request_id,note:'Проверено',last_event:pending.cancel_request_id};
    assert.equal((await admin(path+'/status',form)).status,409);
    assert.equal((await admin(path+'/status',{...form,reviewed:'yes'})).status,303);
    const saved=await read();
    assert.equal(saved.state,'queued');
    assert.equal(saved.job.action,'cancel');
    assert.equal(saved.job.cancelCheck,undefined);
  });

  await t.test('Банк подтвердил оплату после открытия карточки. Отмена из старой формы не проходит',async()=>{
    const {id,card,post,read}=await cancellable();
    await snapshot(id);
    const before=await card();
    assert.match(before,/value="cancelled"/);
    await db.query(`INSERT INTO order_payment_checks
      (order_id,bank_id,bank_number,edit_revision,amount_kopecks,state)
      VALUES ($1,$2,$3,0,34000,'paid')`,[id,randomUUID(),randomUUID()]);
    assert.ok([403,409].includes((await post(before,'cancelled')).status));
    assert.equal((await read()).state,'synced');
    assert.match(await card(),/value="request_cancel"/);
  });

  for (const [label,opts] of [
    ['Полная оплата',{payment:'paid',paid:34000}],
    ['Частичная оплата',{payment:'partial',paid:200}],
    ['Устаревшая сверка',{stale:true}],
    ['Нет сведений об оплате',{missing:true}],
    ['Открытая ссылка без ответа банка',{link:true}],
    ['Особая проверка оплаты',{paymentReview:true}],
  ]) await t.test(label+'. Менеджер передаёт отмену администратору',async()=>{
    const {id,card,post,read}=await cancellable(opts);
    if (!opts.missing) await snapshot(id,opts);
    if (opts.link) await db.query(`INSERT INTO order_payment_links
      (code,order_id,bank_number,edit_revision,amount_kopecks,actor,expires_at)
      VALUES ($1,$2,$3,0,34000,$4,now()+interval '1 hour')`,[randomUUID(),id,randomUUID(),staff.id]);
    const html=await card();
    assert.match(html,/value="request_cancel"/);
    assert.doesNotMatch(html,/value="cancelled"/);
    assert.ok([403,409].includes((await post(html,'cancelled',{reviewed:'yes'})).status));
    assert.equal((await read()).cancel_request_id,null);
    assert.equal((await post(html,'request_cancel')).status,303);
    const saved=await read();
    assert.ok(saved.cancel_request_id);
    assert.equal(saved.status,'confirmed');
    assert.equal(saved.state,'synced');
    assert.equal(saved.job.action,'poll');
  });
});
