'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,randomBytes}=require('node:crypto');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright');
const ledger=require('../v2Ledger.cts');
const {web}=require('../http.cts');
const phone=id=>'+7900000000'+id;

// Run the actual checkout, approval and receipt handlers. The URL is only
// validated by the config parser. All SQL uses the private PGlite instance.
// There are no worker loops or external transports.
async function fixture(t){
  const db=await require('../v2Memory.cts').openMemory();
  t.after(()=>db.close());
  await db.exec('CREATE SCHEMA v2');
  await ledger.install(db);
  const url='postgresql://test:dummy@postgres-gegq.railway.internal:5432/ligalap_v2';
  const env={SHADOW_SOURCE_URL:url,SHADOW_LIVE_URL:url,SHADOW_MODE:'mirror',SHADOW_PHONE:phone(1),
    SHADOW_PICKUP_WAREHOUSES:JSON.stringify({Варшавка:randomUUID()}),SHADOW_KEY:randomBytes(32).toString('base64url'),
    V2_ORDER_MODE:'live',V2_PREVIOUS_EXCHANGE:'stopped',V2_FINAL_KM:'KM-000100',
    RAILWAY_PUBLIC_DOMAIN:require('../publicHost.mts').railwayHost};
  const password=randomUUID(),hash=require('bcryptjs').hashSync(password,4);
  for(const [id,role] of [[2,'manager'],[3,'lead_manager'],[4,'breeder'],[5,'breeder']]){
    await db.query(`INSERT INTO users(id,name,password_hash,phone,referral_code,role)
      VALUES($1,$2,$3,$4,$5,$6)`,[id,'Тест '+id,hash,phone(id),'user'+id,role]);
  }
  await db.exec(`INSERT INTO orders(id,user_id,items,total,address,details)
    VALUES(100,5,'[]',1,'','{"kind":"owner"}')`);
  const point={point:'Варшавка',city:'Москва',address:'Тестовая, 1',hours:'9–18',note:''};
  await db.query("INSERT INTO settings(key,value) VALUES('checkout',$1)",[JSON.stringify({
    courier:true,pickup:true,pickup_locations:[{...point,enabled:true}]})]);
  const item={id:11,sku:'1001',name:'Корм',brand:'Тест',pack:'1 кг',active:true,linked:true,
    onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1,cents:10500};
  await db.query(`INSERT INTO products(id,sku,name,brand,pack,active,price,onec_ref,onec_pack,onec_units)
    VALUES($1,$2,$3,$4,$5,true,$6,$7,$8,1)`,[item.id,item.sku,item.name,item.brand,item.pack,
    item.cents/100,item.onec_ref,item.onec_pack]);
  const snapshot=require('../catalog.cts').build({source:'test',readOnly:true,expected:1,rows:[item]},'test',Date.now());
  const store=require('../store.cts').openStore(':memory:',env.SHADOW_KEY);
  t.after(()=>store.close());
  const customers=[4,5].map(id=>({id,role:id===5?'owner':'breeder',name:'Тест '+id,phone:phone(id),epoch:0}));
  const history=require('../historySync.cts').create(store,{},{
    load:async()=>({customers,orders:[],contacts:[],managers:[]}),direct:{refresh:async x=>x}});
  await history.refresh();
  const ready=async()=>{
    await ledger.heartbeat(db,'onec',true);
    await ledger.heartbeat(db,'bank',true);
  };
  await ready();
  await ledger.activate(db,{confirmedStopped:true,finalNumber:env.V2_FINAL_KM});
  const connect=work=>work(db);
  const orders=await require('../v2Runtime.cts').create(env,{store,connect,
    onecApi:{install:require('../v2Onec.cts').install,create:()=>({ready:true})},
    bankApi:{install:require('../v2Bank.cts').install,create:()=>({ready:true})}});
  assert.equal(orders.health().enabled,true);
  const liveAccess=require('../liveAccess.cts').create(env,{read:connect});
  const access={login:async()=>null,current:async()=>false};
  const desk={warehouses:[{id:point.point,name:point.city}],options:async()=>({pickup:[point]})};
  const server=web({store,history,liveAccess,access,orders,desk,catalog:()=>snapshot,
    status:()=>({...store.status(),owner:true,matched:true,readOnly:true})});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();server.closeAllConnections()});
  const jobs=async key=>(await db.query(`SELECT q.target,q.state,q.reason,q.attempts FROM v2.queue q
    JOIN v2.orders o ON o.id=q.order_id WHERE o.checkout_key=$1 ORDER BY q.target`,[key])).rows;
  return {db,ready,jobs,origin:'http://127.0.0.1:'+server.address().port,password};
}

test('Заказ покупателя ждёт подтверждения сотрудника до отправки в 1С',async t=>{
  const {db,ready,jobs,origin,password}=await fixture(t);
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||
    (existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
  t.after(()=>browser.close());
  for(const width of [390,1440])for(const [buyer,staff,role] of [[4,2,'breeder'],[5,3,'owner']]){
    await t.test((staff===2?'Менеджер':'Главный менеджер')+' · '+width,async t=>{
      const mobile=width===390,errors=[];
      const press=loc=>mobile?loc.tap():loc.click();
      async function login(id){
        const page=await browser.newPage({baseURL:origin,viewport:{width,height:900},
          isMobile:mobile,hasTouch:mobile,locale:'ru-RU',serviceWorkers:'block'});
        t.after(()=>page.close());
        page.setDefaultTimeout(12000);
        page.on('pageerror',error=>errors.push(error.message));
        await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
        const result=await page.request.post('/login',{headers:{origin},form:{phone:phone(id),password},maxRedirects:0});
        assert.equal(result.status(),303);
        return page;
      }
      const client=await login(buyer),manager=await login(staff);
      await ready();
      await client.goto('/catalog');
      const token=await client.locator('.dc-add input[name=token]').inputValue();
      const added=await client.request.post('/cart/add',{headers:{origin},form:{token,kind:role,id:'11'},maxRedirects:0});
      assert.equal(added.status(),303);
      await client.goto('/checkout');
      await press(client.locator('.df-switch label').filter({hasText:'Самовывоз'}));
      await press(client.locator('.df-warehouse').filter({hasText:'Тестовая, 1'}));
      await client.locator('select[name=payment]').selectOption('online');
      await press(client.getByRole('button',{name:'Оформить заказ'}));
      await client.waitForURL('**/v2/orders/*');
      const path=new URL(client.url()).pathname,key=path.split('/').pop();
      const {rows:[order]}=await db.query('SELECT id,request_hash,user_id,channel FROM v2.orders WHERE checkout_key=$1',[key]);
      assert.equal(order.user_id,buyer);
      assert.equal(order.channel,'shop');
      const bank={target:'bank',state:'held',reason:'awaiting_reconciliation',attempts:0};
      const held=[bank,{target:'onec',state:'held',reason:'manager_confirmation',attempts:0}];
      assert.deepEqual(await jobs(key),held);
      const pending='Ожидает подтверждения';
      const confirm=path+'/confirm';
      const button=page=>page.getByRole('button',{name:'Подтвердить заказ',exact:true});
      assert.ok((await client.locator('body').innerText()).includes(pending));
      assert.match(await client.locator('body').innerText(),/Ссылка после подтверждения/);
      assert.equal(await button(client).count(),0);
      const post=(page,token)=>page.request.post(confirm,{headers:{origin},form:{token,version:order.request_hash},maxRedirects:0});
      assert.equal((await post(client,token)).status(),403);
      await manager.goto('/?scope=all');
      const row=manager.locator('li.sl-orders').filter({has:manager.locator('a[href="'+path+'"]')});
      assert.ok((await row.innerText()).includes(pending));
      await press(row.locator('a.sl-target'));
      await manager.waitForURL('**'+path);
      assert.ok((await manager.locator('body').innerText()).includes(pending));
      assert.equal(await button(manager).count(),1);
      assert.equal(await manager.locator('[data-tbank-link],#order-payment').count(),0);
      const form=manager.locator('form[action="'+confirm+'"]');
      assert.equal(await form.locator('[name=version]').inputValue(),order.request_hash);
      assert.equal((await post(manager,'bad-token')).status(),403);
      assert.deepEqual(await jobs(key),held);
      const accepted=manager.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname===confirm);
      await press(button(manager));
      assert.equal((await accepted).status(),303);
      await manager.getByText(/Заказ подтверждён и поставлен в очередь/).waitFor();
      assert.deepEqual(await jobs(key),[bank,{target:'onec',state:'queued',reason:null,attempts:0}]);
      const audit=await db.query('SELECT request_hash,actor_id,actor_role,acting FROM v2.order_confirmations WHERE order_id=$1',[order.id]);
      assert.deepEqual(audit.rows,[{request_hash:order.request_hash,actor_id:staff,actor_role:staff===2?'manager':'lead',acting:false}]);
      assert.equal(await button(manager).count(),0);
      assert.ok(!(await manager.locator('body').innerText()).includes(pending));
      await client.reload();
      assert.ok(!(await client.locator('body').innerText()).includes(pending));
      assert.deepEqual(errors,[]);
    });
  }
});
