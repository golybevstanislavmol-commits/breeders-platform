'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright');
const {read}=require('../uiAssets.mts');
const {page:deskPage}=require('../desk.cts');
const {config}=require('../../src/checkout');
const {templates,print}=require('../../public/deskNotes');

function markup(courier) {
  const cfg=config(JSON.stringify({courier,pickup:true,pickup_points:['Москва, Тестовая, 1 · 10–18']}));
  const body=deskPage({working:true,settings:cfg,warehouses:[],pickup:require('../../src/pickup').locations(cfg)},
    {role:'manager',token:'local'});
  return body.match(/<form class="df"[\s\S]*?<\/form>/)[0];
}

test('Комментарии менеджера используют шаблоны 1С и не затирают ручные правки',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||
    (existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),args:['--disable-background-networking']});
  t.after(()=>browser.close());
  const customer={name:'Тестовый заказчик',phone:'+70000000001',points:0,keep:false,dynamic:true,pickup:false};
  const address={city:'Тверь',street:'Лесная, 5'};
  const base={...customer,address};
  for(const width of [375,1366])await t.test(String(width),async t=>{
    const page=await browser.newPage({viewport:{width,height:820},isMobile:width<500,hasTouch:width<500});
    t.after(()=>page.close());
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>{errors.push('Unexpected request');return route.abort()});
    await page.setContent('<meta name="viewport" content="width=device-width">'+markup(true));
    const hint=page.locator('#df-notes small');
    const original=await hint.textContent();
    await page.addScriptTag({content:read('runtime')});
    await page.addScriptTag({content:read('deskNotes')});
    const notes=page.locator('[name=onec_comment]');
    const delivery=page.locator('[name=onec_delivery]');
    const restore=page.locator('[data-refresh-note="onec_comment"]');
    const update=state=>page.evaluate(state=>{
      window.editor.update(state);
      const data=new FormData(document.querySelector('form.df'));
      return [data.get('onec_comment'),data.get('onec_delivery')];
    },state);
    await page.evaluate(()=>{
      const form=document.querySelector('form.df');
      form.elements.date.value='2027-02-03';
      form.elements.slot.value='9:00–14:00';
      form.elements.flat.value='7';
      form.elements.payment.value='qr_cash';
      window.editor=window.deskNotes(form,false);
    });
    const expected=templates({...base,...address,flat:'7',date:'2027-02-03',slot:'9:00–14:00',
      payment:'QR или наличные при получении',onReceipt:true});
    assert.deepEqual(await update(base),[print(expected.order),print(expected.delivery)]);
    assert.equal(await hint.textContent(),original);
    assert.equal(await notes.getAttribute('maxlength'),'2000');
    assert.equal(await restore.isHidden(),true);
    await notes.fill(print(expected.order).replace(expected.order.recipient,'Встречает представитель'));
    await restore.waitFor({state:'visible'});
    await delivery.fill('');
    await page.locator('[name=payment]').evaluate(select=>{select.value='online'});
    const [edited,empty]=await update({...base,address:{...address,street:'Другая, 8'}});
    assert.equal(empty,'');
    assert.match(edited,/Встречает представитель/);
    assert.match(edited,/Другая, 8/);
    assert.match(edited,/Оплата: По ссылке/);
    const [pickup,hidden]=await update({...base,pickup:true});
    assert.match(pickup,/Самовывоз · Москва, Тестовая, 1 · 10–18/);
    assert.equal(hidden,null);
    assert.equal(await delivery.isDisabled(),true);
    assert.equal((await update(base))[1],'');
    await page.locator('[data-refresh-note="onec_delivery"]').click();
    assert.match(await delivery.inputValue(),/Деньги при доставке не принимайте/);
    await restore.click();
    await restore.waitFor({state:'hidden'});
    assert.equal(await notes.evaluate(el=>document.activeElement===el),true);
    assert.match(await notes.inputValue(),/Получатель: Тестовый заказчик/);
    await notes.fill('Частная инструкция');
    await page.evaluate(()=>window.editor.reset());
    const [next]=await update({...base,name:'Другой покупатель'});
    assert.match(next,/Другой покупатель/);
    assert.doesNotMatch(next,/Частная инструкция|Тестовый заказчик/);

    // Existing intentionally blank comments, including the courier's, survive
    // editing. The saved date/slot and number are available on restore.
    await page.setContent(markup(true));
    await page.evaluate(()=>{
      const form=document.querySelector('form.df');
      form.querySelector('#df-notes').dataset.saved=JSON.stringify({
        method:'courier',date:'2027-02-03',slot:'11–12',number:'KM-10',checkPayment:true,payment:'online'
      });
      form.elements.payment.value='qr_cash';
      form.elements.onec_comment.focus();
      window.editor=window.deskNotes(form,true);
    });
    assert.equal(await notes.evaluate(el=>document.activeElement===el),true);
    assert.deepEqual(await update({...base,keep:true}),['','']);
    await restore.click();
    assert.match(await notes.inputValue(),/11–12/);
    assert.match(await notes.inputValue(),/№ KM-10/);
    await page.locator('[data-refresh-note="onec_delivery"]').click();
    assert.match(await delivery.inputValue(),/Деньги при доставке не принимайте/);
    await page.setContent(markup(false));
    await page.evaluate(()=>{window.editor=window.deskNotes(document.querySelector('form.df'),false)});
    assert.equal((await update({...base,pickup:true}))[1],null);
    assert.equal(await delivery.count(),0);
    assert.equal(await page.evaluate(()=>window.deskNotes(document.createElement('form'),false)),undefined);
    assert.deepEqual(errors,[]);
  });
});
