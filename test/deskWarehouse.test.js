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
    return path=>fetch(base+path,{redirect:'manual',headers:{cookie}});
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

  for (const [read,path,status] of [[manager,'/manager/orders/','new'],[admin,'/admin/desk/','confirmed']]) {
    await t.test(path+id+' · '+status,async()=>{
      await db.query('UPDATE orders SET status=$2 WHERE id=$1',[id,status]);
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
});
