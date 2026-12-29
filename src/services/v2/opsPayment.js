'use strict';
const {html,rub}=require('../../html');
const {stop}=require('./crmCalendar');
const ship=require('./ship');
const ut=require('./ut');
const {one}=ut;
const verify='Проверьте актуальную версию заказа, счёта, поступления и отгрузки.';
const blocked=reason=>({reason});
const money=cents=>rub(cents/100);

// Читаем под блокировкой заказа. Перед сохранением проверяем заново всю
// цепочку, включая ранее отозванные поступления и прежние попытки банка.
async function evidence(db,o,s){
 const id=o.id,total=Math.round(Number(o.total)*100),paid=Number(s?.paid);
 if(!s?.posted||s.issue||s.revision!==o.edit_revision||!s.bill||Number(s.bill_total)!==total||
    !Number.isSafeInteger(total)||total<=0||!Number.isSafeInteger(paid)||paid<0||paid>total||
    o.status!=='confirmed'||!['owner','breeder'].includes(o.details.kind))return blocked(verify);
 if(await one(db,`SELECT FROM pay_attempts WHERE order_id=$1
     UNION ALL SELECT FROM order_payment_links WHERE order_id=$1
     UNION ALL SELECT FROM order_payment_checks WHERE order_id=$1 LIMIT 1`,[id]))
   return blocked('Банковская оплата уже запускалась. Перед сменой способа нужна сверка с банком.');
 if((await require('./ret').signal(db,id)).blocked||await require('./stopOrder').request(db,o)||
    await one(db,`SELECT FROM ret_claims WHERE order_id=$1 AND status='pending'
      UNION ALL SELECT FROM v2_events WHERE order_id=$1 AND kind='refund' LIMIT 1`,[id]))return blocked(verify);
 const proof=await ut.receiptBasis(db,o.accepted_data?o:await ut.load(db,id),s);
 if(!proof||s.last_snapshot.total!==total)return blocked(verify);
 return {...proof,total,paid,due:total-paid};
}
async function beforePayment(db,o,s,proof){
 const checked=proof||await evidence(db,o,s);
 if(checked.reason)return checked;
 if(!checked.due)return blocked('Заказ полностью оплачен.');
 if(s.covered||s.ready||s.shipped||o.delivery_status||o.warehouse_status||checked.packages||
    await one(db,"SELECT FROM v2_events WHERE order_id=$1 AND kind IN ('assembly_seen','shipment_seen','ready','shipped')",[o.id]))
   return blocked('Сначала проверьте сборку, отгрузку и оплату.');
 if(!await require('./pay').allowed(db,'ut_dispatch'))return blocked('Обновление документов отключено.');
 return checked;
}
async function inspect(db,o,s,actor,proof){
 const id=o.id,d=o.details;
 if(!await one(db,'SELECT FROM crm_open_orders WHERE order_id=$1 AND worker=$2 AND taken_at IS NOT NULL',[id,actor]))
   return blocked('Изменить способ оплаты может только исполнитель, взявший заказ в работу.');
 const checked=await beforePayment(db,o,s,proof);
 if(checked.reason)return checked;
 const cfg=await ship.settings(db,true);
 if(await require('./pointHold').held(db,d))return blocked('Выдача приостановлена. Проверьте пункт выдачи.');
 const options=cfg.payments.filter(p=>p[d.kind]&&p.key!==d.payment);
 if(!options.length)return blocked('Других доступных способов оплаты нет.');
 return {...checked,options,version:ut.digest([o.edit_revision,s.ref,s.bill,s.sequence,cfg.revision,checked,d.payment,options])};
}

async function change(db,o,s,actor,b,revise){
 if(Object.keys(b).some(k=>!['action','revision','reason','agreed','payment','paymentVersion'].includes(k))||
    typeof b.payment!=='string'||typeof b.paymentVersion!=='string')stop(422,'Выберите способ оплаты.');
 const ui=await inspect(db,o,s,actor.id);
 if(ui.reason||ui.version!==b.paymentVersion)stop(409,ui.reason||'Условия оплаты изменились. Обновите заказ.');
 const option=ui.options.find(p=>p.key===b.payment);
 if(!option)stop(422,'Способ оплаты недоступен для покупателя.');
 const d={...o.details,paymentRevision:o.edit_revision+1,payment:option.key,paymentForm:option.form,paymentLabel:option.label,collectMoney:option.receipt};
 if(ui.paid)d.paymentReceipts=ui.receipts;
 const audit={label:'Согласована смена способа оплаты',from:o.details.payment,to:option.key,amount:ui.due,paid:ui.paid,total:ui.total};
 await revise(db,o,actor,b,d,audit);
 // Весь переход идёт в одной локальной транзакции. При ошибке имитатора
 // прежняя согласованная версия, очередь и снимки остаются без изменений.
 const cfg=d.feeCents?await require('./sandbox').configuration(db,o.id,o.edit_revision+1):ut.simulation;
 const result=await ut.processJob(db,o.id,cfg);
 const next=result.current;
 const after=result.ok&&next&&await evidence(db,await ut.load(db,o.id),next);
 if(!after||after.reason||after.packages||next.revision!==o.edit_revision+1||s.ref!==next.ref||s.bill!==next.bill||s.number!==next.number||
    after.total!==ui.total||after.paid!==ui.paid||after.due!==ui.due||
    !require('node:util').isDeepStrictEqual(after.receipts,ui.receipts))stop(409,'Не удалось сверить обновлённый заказ и счёт. Способ оплаты сохранён прежним.');
}
// Derive the instruction from the current settlement instead of storing a
// second amount that would be stale after a late payment or reversal.
function instruction(d,proof){
 if(d.method!=='delivery')return '';
 if(d.payment==='online'||d.collectMoney===false)return 'Курьеру не принимать оплату.';
 if(d.collectMoney!==true||proof.reason)return 'До сверки оплаты деньги не принимать.';
 if(!proof.due)return 'Оплачено. Курьеру не принимать оплату.';
 return 'К получению курьером · '+money(proof.due);
}
async function panel(db,o,s,user,form,proof){
 if(!user||!s.bill)return '';
 proof??=await evidence(db,o,s);
 const note=instruction(o.details,proof);
 const courier=note&&html`<p><strong>${note}</strong></p>`;
 if(s.shipped)return courier;
 const ui=await inspect(db,o,s,user.id,proof);
 const d=o.details;
 return html`<p>Оплата · ${d.paymentLabel||d.payment}</p>${courier}
   ${ui.reason?html`<p class="hint">${ui.reason}</p>`:form('payment','Сменить способ оплаты',html`
     <input type="hidden" name="paymentVersion" value="${ui.version}">
     ${ui.paid?html`<p>Частичная оплата по данным 1С · ${money(ui.paid)}. Остаток · <b>${money(ui.due)}</b>.</p>
       <p>Новый способ действует только на остаток. Сумма счёта остаётся ${money(ui.total)}.</p>`:
       html`<p>К оплате · ${money(ui.total)}. Состав заказа и сумма сохранятся.</p>`}
     <label>Новый способ оплаты<select name="payment" required><option value="">Выберите способ</option>
      ${ui.options.map(p=>html`<option value="${p.key}">${p.label} · ${p.receipt?'принять при получении':'не принимать при выдаче'}</option>`)}
     </select></label>`)}`;
}
module.exports={panel,change,beforePayment,evidence};
