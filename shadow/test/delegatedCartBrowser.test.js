'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright');
const {web}=require('../http.cts');
const {productionHost}=require('../publicHost.mts');
const {fixture}=require('./liveAccessFixture');

// Production request handling on loopback. Real checkout calculation,
// with the order captured before any ledger, bank or 1C calls.
async function setup(t){
  const {store,history,access,liveAccess,snapshot,buyer,other}=await fixture(t);
  // Represent one existing payment attempt in the local order mirror.
  const rows=[...store.currentOrders()],row=rows.find(r=>r.id===String(buyer.id));
  const attempt={edit_revision:1,bank_id:randomUUID(),bank_number:'KM-15',amount_kopecks:100};
  const ref=randomUUID();
  Object.assign(row.order,{edit_revision:1,status:'confirmed'});
  row.order.details.payment='online';
  Object.assign(row.related,{ut:{ref},payment:{...attempt,state:'pending'},page:{ut_ref:ref,ut_ambiguous:false},
    payments:[{...attempt,order_id:buyer.id,bank_state:'pending',ut_ref:ref,total_kopecks:100,
      credit_kopecks:0,refunded_kopecks:0,managed:true,refused:false,method_changed:false}]});
  store.page(rows);
  store.publish({count:rows.length,source:'test',readOnly:true},new Date().toISOString());
  await history.refresh();
  const submissions=[],checks=[];
  const orders={
    submit:async({channel,key,session,buyer,record,current})=>{
      submissions.push({channel,key,session,buyer,record,current:current()});
      return {path:'/purchases'};
    },
    health:()=>({enabled:true}),
    legacyInstructions:async scope=>!!scope.employee,
    staffPayment:async({scope,key,body,valid})=>{
      checks.push([scope.admin.id,scope.employee.id,scope.role,key,body.action,valid()]);
      return 'Проверка выполнена';
    }
  };
  const desk={warehouses:[{id:'Варшавка',name:'Москва'}],options:async()=>({
    pickup:[{point:'Варшавка',city:'Москва',address:'Тестовая, 1',hours:'9–18',note:''}]
  })};
  const server=web({store,history,access,liveAccess,orders,desk,publicHost:productionHost,catalog:()=>snapshot,
    status:()=>({...store.status(),owner:true,matched:true,readOnly:true})});
  server.prependListener('request',req=>{
    req.headers.host=productionHost;
    req.headers['x-forwarded-proto']='https';
    if(req.headers.origin===origin)req.headers.origin='https://'+productionHost;
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  t.after(()=>{server.close();server.closeAllConnections()});
  return {origin,buyer,other,submissions,checks,cart:()=>store.profiles.get('cart/personal/live/'+buyer.id+'/'+buyer.role)};
}

test('«Войти как» на основном домене · корзина клиента и проверка оплаты сотрудником',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||
    (existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
  t.after(()=>browser.close());
  for(const width of [390,1440])await t.test(String(width),async t=>{
    const {origin,buyer,other,submissions,checks,cart}=await setup(t),mobile=width===390;
    const press=loc=>mobile?loc.tap():loc.click();
    const errors=[];
    async function login(phone){
      const page=await browser.newPage({baseURL:origin,viewport:{width,height:900},
        isMobile:mobile,hasTouch:mobile,locale:'ru-RU',serviceWorkers:'block'});
      t.after(()=>page.close());
      page.setDefaultTimeout(12000);
      page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      const response=await page.request.post('/login',{headers:{origin},form:{phone,password:'test'},maxRedirects:0});
      assert.equal(response.status(),303);
      return page;
    }
    const client=await login(buyer.phone),admin=await login('administrator');
    async function selectCustomer(customer){
      await admin.goto('/preview');
      await admin.locator('#ll-preview-q').fill(customer.phone);
      await press(admin.locator('.ll-preview-search button'));
      await press(admin.locator('.ll-preview-customer form').filter({has:admin.locator(
        'input[name=subject][value=u'+customer.id+']')}).locator('button[value=breeder]'));
      await admin.locator('.ll-preview-bar').waitFor();
      await admin.goto('/cart');
    }
    await client.goto('/catalog');
    await press(client.locator('.dc-add button[value="11"]'));
    await client.locator('.dc-step').waitFor();
    await selectCustomer(other);
    await admin.getByText('Корзина пуста').waitFor();
    await selectCustomer(buyer);
    const qty=page=>page.locator('#line-11 input[name=qty]');
    assert.equal(await qty(admin).inputValue(),'1');
    await press(admin.getByRole('button',{name:/Увеличить количество/}));
    await admin.locator('#line-11 [name=expected][value="2"]').waitFor({state:'attached'});
    await client.goto('/cart');
    assert.equal(await qty(client).inputValue(),'2');
    const revision=cart().revision;
    await press(admin.getByRole('link',{name:'Оформить заказ'}));
    await press(admin.locator('.df-switch label').filter({hasText:'Самовывоз'}));
    await press(admin.locator('.df-warehouse').filter({hasText:'Тестовая, 1'}));
    await press(admin.getByRole('button',{name:'Оформить заказ'}));
    await admin.waitForURL('**/purchases');
    assert.equal(submissions.length,1);
    const [{channel,key,session,buyer:recipient,record,current}]=submissions;
    assert.equal(channel,'shop');
    assert.equal(current,true);
    assert.equal(key,revision);
    assert.equal(session.admin.id,'1');
    assert.equal(session.customer.subject,'u'+buyer.id);
    assert.equal(recipient.id,buyer.id);
    assert.equal(record.items[0].qty,2);
    assert.equal(record.details.method,'pickup');
    await client.reload();
    await client.getByText('Корзина пуста').waitFor();
    assert.deepEqual(cart().lines,[]);
    const banner=admin.locator('.ll-preview-bar');
    async function exit(){
      await press(banner.locator('button[value=exit]'));
      await admin.locator('[data-home=admin]').waitFor();
      assert.equal(await banner.count(),0);
    }
    await exit();
    for(const [role,id,title] of [['manager','19','Менеджер'],['lead','20','Главный менеджер']]){
      await press(admin.locator('.ll-preview-roles button[value='+role+']'));
      const list=admin.getByRole('list',{name:'Сотрудники'});
      await list.getByText('Сотрудник '+id).waitFor();
      assert.equal(await list.locator('button[name=employee]').count(),1);
      await press(list.locator('button[name=employee][value="'+id+'"]'));
      await admin.locator('[data-home='+role+']').waitFor();
      const label='Сотрудник '+id+' · '+title;
      assert.equal(await banner.locator('span[title]').textContent(),label);
      await admin.goto('/?scope=all');
      await press(admin.locator('a.sl-target[href="/orders/15"]'));
      await press(admin.getByRole('button',{name:'Проверить оплату'}));
      await admin.locator('#order-payment').getByText(/Проверка выполнена/).waitFor();
      assert.deepEqual(checks.at(-1),['1',id,role,'15','sync',true]);
      assert.equal(await banner.locator('span[title]').textContent(),label);
      await exit();
    }
    assert.equal(checks.length,2);
    assert.deepEqual(errors,[]);
  });
});
