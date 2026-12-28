'use strict';
// Optional local browser check. Requires Playwright and Chromium. Never run against an external site.
if (process.env.IAM_BROWSER==='1' && process.env.NODE_ENV==='test') run().catch(err=>{
  console.error(err);
  process.exitCode=1;
});

async function run(){
  const assert=require('node:assert/strict');
  const {chromium}=require('playwright');
  const {startLocal}=require('../scripts/local-test');
  const errors=[];
  const {base,db,adminPhone,password,close}=await startLocal({iam:true,onBlocked(){errors.push('Исходящий запрос сервера');}});
  let browser;
  try {
    await db.query("INSERT INTO users(name,phone,role,password_hash,referral_code) SELECT 'Сотрудник','+79007997771','manager',password_hash,'demo-iam-manager' FROM users WHERE is_admin LIMIT 1");
    await db.query("UPDATE products SET active=false");
    const {rows:[{id:pid}]}=await db.query("INSERT INTO products(name,brand,sku,pack,price,stock) VALUES('Тестовый корм','Тест','DEMO-ONE','2 кг',572.19,6) RETURNING id");
    await db.query("INSERT INTO iam_owner_prices(product_id,price) VALUES($1,874.33)",[pid]);
    browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',
      args:['--disable-background-networking','--disable-dev-shm-usage','--disable-sync']});
    async function visit(width=390){
      const context=await browser.newContext({viewport:{width,height:850},locale:'ru-RU',serviceWorkers:'block'});
      await context.route('**/*',route=>{
        const url=new URL(route.request().url());
        if (url.origin===base||url.protocol==='data:')return route.continue();
        errors.push('Внешний адрес в браузере');
        return route.abort();
      });
      const p=await context.newPage();
      p.setDefaultTimeout(6000);
      p.on('pageerror',e=>errors.push(e.name));
      p.on('response',r=>{if(r.status()>=500)errors.push('Ошибка на сервере');});
      return p;
    }
    const visible=(p,text)=>p.getByText(text).first().waitFor();
    const action=(p,name)=>p.getByRole('button',{name,exact:true}).click();
    const fit=async p=>assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Горизонтальная прокрутка');
    const signIn=async(phone,url)=>{
      const p=await visit(1280);
      await p.goto(base+'/login');
      await p.fill('input[name=phone]',phone);
      await p.fill('input[name=password]',password);
      await p.press('input[name=password]','Enter');
      await p.waitForURL(base+url);
      return p;
    };
    const admin=await signIn(adminPhone,'/admin/iam-sms');
    const staff=await signIn('+79007997771','/manager/applications');
    console.log('Рабочие кабинеты менеджера и администратора открыты');
    async function otp(p,phone,name){
      await p.fill('input[name=phone]',phone);
      await p.check('input[name=consent]');
      await p.click('button[value=send]');
      await p.waitForSelector('input[name=code]');
      await admin.reload();
      const code=await admin.locator('strong').filter({hasText:/^\d{6}$/}).first().innerText();
      await p.fill('input[name=code]',code);
      await p.click('button[value=verify]');
      await p.fill('input[name=name]',name);
      await p.fill('input[name=password]',password);
      await p.fill('input[name=password2]',password);
      await p.click('button[value=complete]');
    }
    const breeder=await visit();
    const product=base+'/app/product/'+pid;
    await breeder.goto(product);
    await breeder.locator('a[href="/join/breeder"]').first().click();
    await otp(breeder,'+79007997772','Вера');
    await breeder.fill('input[name=city]','Казань');
    await breeder.fill('input[name=breeds]','Колли');
    await breeder.fill('input[name=kennel]','Север');
    await action(breeder,'Отправить заявку');
    await breeder.waitForURL(product);
    await visible(breeder,'Ответ до');
    await action(breeder,'Подключить тестовый Telegram');
    await visible(breeder,'подключён тестовый Telegram');
    assert.doesNotMatch(await breeder.innerText('body'),/₽/);
    await fit(breeder);
    await breeder.click('.iam-add button');
    await visible(breeder,'В корзине · 1');
    console.log('Мобильная заявка и возврат в товар, тестовый Telegram, корзина без цен');
    await staff.reload();
    await staff.click('button[value=take]');
    await staff.fill('textarea[name=reason]','Уточните адрес');
    await staff.click('button[value=ask]');
    await breeder.reload();
    await breeder.getByRole('link',{name:'Ответить'}).first().click();
    await breeder.fill('textarea[name=answer]','Уточнённый адрес');
    await action(breeder,'Отправить дополнение');
    await breeder.waitForURL(product);
    await staff.reload();
    await visible(staff,'Уточнённый адрес');
    await staff.click('button[value=approve]');
    await breeder.reload();
    await visible(breeder,'Цены открыты');
    await visible(breeder,'В корзине · 1');
    await visible(breeder,'572,19');
    await fit(breeder);
    assert.deepEqual((await db.query('SELECT channel FROM iam_approval_notices')).rows,[{channel:'telegram'}]);
    console.log('Уточнение и одобрение, одна квитанция Telegram, открытые цены заводчика и прежняя корзина');
    await breeder.goto(base+'/app/invitations');
    await action(breeder,'Создать ссылку');
    const invite=await breeder.locator('input[readonly]').inputValue();
    assert.equal(new URL(invite).origin,base);
    const owner=await visit();
    await owner.goto(invite);
    await owner.reload();
    await owner.click('a[href="/join/invite"]');
    await otp(owner,'+79007997773','Юлия');
    await action(owner,'Принять приглашение');
    await owner.waitForURL(base+'/app/shop');
    await visible(owner,'874,33');
    await fit(owner);
    await owner.fill('input[name=q]','DEMO-ONE');
    await owner.locator('.iam-hints a').first().waitFor();
    const hint=await owner.locator('.iam-hints a').first().innerText();
    assert.ok(hint.includes('DEMO-ONE')&&hint.includes('2 кг'),'Артикул и фасовка в подсказке');
    await owner.locator('.iam-hints a').first().click();
    await owner.waitForURL(product);
    assert.equal(await owner.locator('.iam-add [role=status]:visible').count(),0);
    await owner.click('.iam-add button');
    await visible(owner,'В корзине · 1');
    await owner.goto(base+'/app/cart');
    await visible(owner,'874,33');
    await db.query('UPDATE iam_owner_prices SET price=901.17 WHERE product_id=$1',[pid]);
    await owner.reload();
    await visible(owner,'Цена за упаковку изменилась');
    await visible(owner,'901,17');
    await fit(owner);
    console.log('Артикул в подсказке, переход без добавления, сравнение изменившейся цены на мобильном');
    await owner.goto(invite);
    await owner.waitForURL('**/app/pets?pet=*');
    const guest=await visit();
    assert.equal((await guest.goto(invite)).status(),404);
    assert.doesNotMatch(await guest.innerText('body'),/Вера|Юлия|Север/);
    for(const table of ['iam_pets','iam_attribution','iam_applications']){
      assert.equal((await db.query('SELECT FROM '+table)).rowCount,1);
    }
    await owner.goto(base+'/app/cart');
    await db.query("UPDATE iam_memberships SET status='clarify',revision=revision+1 WHERE kind='owner'");
    await owner.locator('.iam-shop[data-status=clarify]').waitFor({timeout:18000});
    assert.doesNotMatch(await owner.innerText('body'),/₽|874,33|901,17|Цена за упаковку изменилась/);
    assert.equal((await db.query("SELECT FROM v2_baskets WHERE kind='owner' AND seen IS NOT NULL")).rowCount,0);
    console.log('При отзыве допуска открытая корзина обновилась, прежняя и новая цены скрыты, снимок удалён');
    assert.deepEqual(errors,[]);
    console.log('Двукратный просмотр и приём приглашения, цены владельца, один питомец и одна связь, для постороннего 404. Внешних запросов и ошибок нет.');
  } finally {
    try {await browser?.close();} finally {await close();}
  }
}
