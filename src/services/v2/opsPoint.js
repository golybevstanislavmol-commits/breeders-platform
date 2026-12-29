'use strict';
const {html}=require('../../html');
const {ref}=require('../../onec/identity');
const {addressHash}=require('../../onec/deliveryPoints');
const {stop}=require('./crmCalendar');
const ut=require('./ut');
const {one,digest}=ut;
const check='Проверьте точку доставки, адрес, состав заказа и наличие документа в 1С.';

// An optional local snapshot is supplied by a trusted source, never by the
// selection form. An old address or incomplete catalogue cannot authorize retry.
function choices(o,q){
 const d=o.details,c=q.delivery_options;
 if(!c||!d.address||d.method!=='delivery'||!d.zoneId||c.zone!==d.zoneId||c.warehouse!==d.warehouse||
    c.userId!==o.user_id||c.addressHash!==addressHash(d.address)||!ref(c.partner)||c.complete!==true||
    !Number.isSafeInteger(c.revision)||c.revision<1||c.revision>o.edit_revision||
    !Array.isArray(c.points)||c.points.length>100)return [];
 const seen=new Set(),codes=new Set(),result=[];
 for(const p of c.points){
   const key=ref(p?.ref);
   if(!key||seen.has(key)||typeof p.active!=='boolean')return [];
   seen.add(key);
   if(!p.active)continue;
   if(p.verified!==true||p.owner!==c.partner||p.zone!==c.zone||p.addressHash!==c.addressHash||
      typeof p.code!=='string'||!/^[-А-Яа-яA-Za-z0-9]{1,30}$/.test(p.code)||codes.has(p.code))return [];
   codes.add(p.code);
   result.push({key,code:p.code,value:digest([o.id,c,key])});
 }
 return result;
}
async function bind(db,o,doc){
 if(o.details.method!=='delivery')return true;
 const q=await one(db,'SELECT delivery_options,delivery_choice FROM ut_queue WHERE order_id=$1 FOR SHARE',[o.id]);
 if(!q||q.delivery_options===null&&q.delivery_choice===null)return true;
 const point=choices(o,q).find(p=>p.value===q.delivery_choice);
 if(!point)return false;
 doc.deliveryPoint=point.key;
 return true;
}
async function pending(db,id,revision){
 return one(db,`SELECT delivery_options,delivery_choice FROM ut_queue
   WHERE order_id=$1 AND revision=$2 AND NOT dispatched AND state='queued'
   AND NOT EXISTS(SELECT FROM ut_sandbox WHERE order_id=$1)
   AND NOT EXISTS(SELECT FROM ut_state WHERE order_id=$1 AND (posted OR ref IS NOT NULL OR bill IS NOT NULL OR paid>0))
   AND NOT EXISTS(SELECT FROM ut_payment_keys WHERE order_id=$1)
   AND NOT EXISTS(SELECT FROM pay_attempts WHERE order_id=$1)
   AND NOT EXISTS(SELECT FROM ut_orders WHERE order_id=$1)
   FOR UPDATE`,[id,revision]);
}

// Only the test administrator can seed this local scenario. The browser
// supplies no address, reference, buyer, warehouse or catalogue contents.
async function simulate(db,{id,revision,actor}){
 if(!require('../../config').iamEnabled())return {status:403};
 const denied={status:409,issue:'points_unavailable'};
 const o=await ut.load(db,id),d=o?.details;
 if(!o||o.status!=='confirmed'||o.approval!==revision||o.edit_revision!==revision||
    !['owner','breeder'].includes(d.kind)||d.method!=='delivery'||!d.zoneId||!d.warehouse||
    typeof d.address!=='string'||!d.address.trim()||o.address!==d.address||o.delivery_status||o.warehouse_status||
    !require('node:util').isDeepStrictEqual(o.accepted_data?.details,d)||
    await require('./stopOrder').request(db,o))return denied;
 const q=await pending(db,id,revision),s=await ut.state(db,id);
 if(!q||q.delivery_options!==null||q.delivery_choice!==null||
    s&&(s.revision!==revision||s.issue!=='terms')||
    d.feeCents&&!(await require('./sandbox').deliverySetting(db)).enabled)return denied;
 const {randomUUID}=require('node:crypto');
 const partner=randomUUID(),hash=addressHash(d.address);
 const snapshot={demo:true,userId:o.user_id,revision,warehouse:d.warehouse,zone:d.zoneId,partner,
   addressHash:hash,complete:true,points:['TEST-1','TEST-2'].map(code=>({
     code,ref:randomUUID(),zone:d.zoneId,owner:partner,verified:true,active:true,addressHash:hash}))};
 await db.query('UPDATE ut_queue SET delivery_options=$2 WHERE order_id=$1',[id,snapshot]);
 // Setting up the scenario is possible while dispatch is paused. No
 // document is sent or created until dispatch resumes and staff confirm.
 await ut.block(db,o,'delivery_point');
 await ut.event(db,id,'simulation','points-'+revision,{actor,action:'demoPoints'});
 return {ok:true};
}
async function review(db,o,user){
 const id=o.id;
 if(o.status!=='confirmed'||o.details.method!=='delivery'||o.delivery_status||o.warehouse_status||
    !await one(db,'SELECT FROM crm_open_orders WHERE order_id=$1 AND worker=$2 AND taken_at IS NOT NULL',[id,user.id])||
    !await require('./pay').allowed(db,'ut_dispatch')||await require('./stopOrder').request(db,o))return null;
 const q=await pending(db,id,o.edit_revision);
 if(!q||q.delivery_options?.revision!==o.edit_revision)return null;
 const options=choices(o,q);
 if(!options.length)return null;
 return {options,demo:q.delivery_options.demo===true,version:digest([o.id,o.edit_revision,o.total,o.items,o.details,options])};
}
async function panel(db,o,user){
 const ui=await review(db,o,user);
 if(!ui)return html`<p role="alert">${check}</p>`;
 return html`<section class="panel"><h2>Проверка точки доставки</h2>
   ${ui.demo&&html`<p>Это тестовые точки. Выбор останется в имитаторе 1С.</p>`}
   <form class="form" method="post" action="/manager/v2-orders/${o.id}/ops">
    <input type="hidden" name="revision" value="${o.edit_revision}">
    <input type="hidden" name="pointVersion" value="${ui.version}">
    <label>${o.details.address}<select name="choice" required><option value="">Выберите точку доставки</option>
      ${ui.options.map(p=>html`<option value="${p.value}">Точка № ${p.code}</option>`)}</select></label>
    <label>Основание выбора<textarea required name="reason" maxlength="500"></textarea></label>
    <label><input type="checkbox" name="verified" value="1" required> Адрес проверен, другого документа по заказу нет</label>
    <button class="btn" name="action" value="deliveryPoint">Повторить проверку и подготовить заказ</button>
   </form></section>`;
}
async function choose(db,o,u,b,log){
 if(b.verified!=='1'||typeof b.choice!=='string'||typeof b.pointVersion!=='string'||
    Object.keys(b).some(k=>!['action','revision','choice','pointVersion','reason','verified'].includes(k)))
   stop(422,'Проверьте адрес и документы.');
 const ui=await review(db,o,u),selected=ui?.options.find(p=>p.value===b.choice);
 if(!selected||ui.version!==b.pointVersion)stop(409,check);
 await db.query('UPDATE ut_queue SET delivery_choice=$2 WHERE order_id=$1',[o.id,selected.value]);
 const cfg=o.details.feeCents?await require('./sandbox').configuration(db,o.id,o.edit_revision):ut.simulation;
 const result=await ut.processJob(db,o.id,cfg);
 if(!result.ok||result.current?.last_snapshot?.deliveryPoint!==selected.key)stop(409,check);
 await log(db,o,u,b,{label:'Проверена точка доставки',code:selected.code,revision:o.edit_revision});
}
module.exports={bind,panel,choose,simulate};
