'use strict';
const {html,rub}=require('../../html');
const {stop}=require('./crmCalendar');
const ship=require('./ship');
const ut=require('./ut');
const {one}=ut;
const verify='Проверьте актуальную версию заказа, счёта, поступления и отгрузки.';
const blocked=reason=>({reason});
const money=cents=>rub(cents/100);

// Обе проверки идут под блокировкой заказа. Для смены способа важны также
// незавершённая сборка, прежние попытки банка и отозванные платежи.
async function inspect(db,o,s,actor){
 const id=o.id,d=o.details,total=Math.round(Number(o.total)*100);
 if(!s?.posted||s.issue||s.revision!==o.edit_revision||!s.bill||Number(s.bill_total)!==total||
    !Number.isSafeInteger(total)||total<=0||o.status!=='confirmed'||!['owner','breeder'].includes(d.kind))return blocked(verify);
 if(!await one(db,'SELECT FROM crm_open_orders WHERE order_id=$1 AND worker=$2 AND taken_at IS NOT NULL',[id,actor]))
   return blocked('Изменить способ оплаты может только исполнитель, взявший заказ в работу.');
 const current=await ut.load(db,id);
 if(!await ut.currentSnapshot(db,current,s)||s.last_snapshot.total!==total)return blocked(verify);
 if(await one(db,'SELECT FROM pay_attempts WHERE order_id=$1',[id]))
   return blocked('Банковская оплата уже запускалась. Перед сменой способа нужна сверка с банком.');
 if((await require('./ret').signal(db,id)).blocked||await require('./stopOrder').request(db,o))return blocked(verify);
 const paid=Number(s.paid);
 if(paid>0&&paid<total)return blocked('Частичная оплата по данным 1С · '+money(paid)+'. Остаток · '+money(total-paid)+'. Для смены способа нужна сверка поступлений.');
 if(paid||s.movements.length||await one(db,'SELECT FROM ut_payment_keys WHERE order_id=$1',[id]))
   return blocked('По заказу уже были поступления. Проверьте взаиморасчёты.');
 if(s.covered||s.ready||s.shipped||o.delivery_status||o.warehouse_status||
    await one(db,"SELECT FROM v2_events WHERE order_id=$1 AND kind IN ('shipment_seen','shipped')",[id])||
    !await one(db,"SELECT FROM ut_sandbox WHERE order_id=$1 AND payments='[]' AND packages='[]'",[id]))
   return blocked('Сначала проверьте сборку, отгрузку и оплату.');
 if(!await require('./pay').allowed(db,'ut_dispatch'))return blocked('Обновление документов отключено.');
 const cfg=await ship.settings(db,true);
 if(await require('./pointHold').held(db,d))return blocked('Выдача приостановлена. Проверьте пункт выдачи.');
 const options=cfg.payments.filter(p=>p[d.kind]&&p.key!==d.payment);
 if(!options.length)return blocked('Других доступных способов оплаты нет.');
 return {options,total,version:ut.digest([o.edit_revision,s.ref,s.bill,s.sequence,cfg.revision,total,d.payment,options])};
}

async function change(db,o,s,actor,b,revise){
 if(Object.keys(b).some(k=>!['action','revision','reason','agreed','payment','paymentVersion'].includes(k))||
    typeof b.payment!=='string'||typeof b.paymentVersion!=='string')stop(422,'Выберите способ оплаты.');
 const ui=await inspect(db,o,s,actor.id);
 if(ui.reason||ui.version!==b.paymentVersion)stop(409,ui.reason||'Условия оплаты изменились. Обновите заказ.');
 const option=ui.options.find(p=>p.key===b.payment);
 if(!option)stop(422,'Способ оплаты недоступен для покупателя.');
 const d={...o.details,paymentRevision:o.edit_revision+1,payment:option.key,paymentForm:option.form,paymentLabel:option.label,collectMoney:option.receipt};
 const audit={label:'Согласована смена способа оплаты',from:o.details.payment,to:option.key,amount:ui.total};
 await revise(db,o,actor,b,d,audit);
 // Весь переход идёт в одной локальной транзакции. При ошибке имитатора
 // прежняя согласованная версия, очередь и снимки остаются без изменений.
 const cfg=d.feeCents?await require('./sandbox').configuration(db,o.id,o.edit_revision+1):ut.simulation;
 const result=await ut.processJob(db,o.id,cfg);
 const next=result.current;
 if(!result.ok||!next||next.revision!==o.edit_revision+1||s.ref!==next.ref||s.bill!==next.bill||
    Number(next.bill_total)!==ui.total||Number(next.paid)!==0)stop(409,'Не удалось сверить обновлённый заказ и счёт. Способ оплаты сохранён прежним.');
}
// Derive the instruction from the current settlement instead of storing a
// second amount that would be stale after a late payment or reversal.
async function instruction(db,o,s){
 const d=o.details;
 if(d.method!=='delivery')return '';
 if(d.payment==='online'||d.collectMoney===false)return 'Курьеру не принимать оплату.';
 const pause='До сверки оплаты деньги не принимать.';
 const total=Math.round(Number(o.total)*100),paid=Number(s.paid);
 if(d.collectMoney!==true||!Number.isSafeInteger(total)||!Number.isSafeInteger(paid)||paid<0||
    Number(s.bill_total)!==total||paid>total||s.issue||s.revision!==o.edit_revision||
    !await ut.currentSnapshot(db,await ut.load(db,o.id),s)||
    await one(db,'SELECT FROM pay_attempts WHERE order_id=$1',[o.id])||
    await require('./stopOrder').request(db,o)||(await require('./ret').signal(db,o.id)).blocked)return pause;
 if(paid===total)return 'Оплачено. Курьеру не принимать оплату.';
 return 'К получению курьером · '+money(total-paid);
}
async function panel(db,o,s,user,form){
 if(!user||!s.bill)return '';
 const note=await instruction(db,o,s);
 const courier=note&&html`<p><strong>${note}</strong></p>`;
 if(s.shipped)return courier;
 const ui=await inspect(db,o,s,user.id);
 const d=o.details;
 return html`<p>Оплата · ${d.paymentLabel||d.payment}</p>${courier}
   ${ui.reason?html`<p class="hint">${ui.reason}</p>`:form('payment','Сменить способ оплаты',html`
     <input type="hidden" name="paymentVersion" value="${ui.version}">
     <p>К оплате · ${money(ui.total)}. Состав заказа и сумма сохранятся.</p>
     <label>Новый способ оплаты<select name="payment" required><option value="">Выберите способ</option>
      ${ui.options.map(p=>html`<option value="${p.key}">${p.label} · ${p.receipt?'принять при получении':'не принимать при выдаче'}</option>`)}
     </select></label>`)}`;
}
module.exports={panel,change};
