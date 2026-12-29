'use strict';
const {stop}=require('./crmCalendar');
const {hash}=require('../../phones');

async function forward(db,ctx,order,a){
  if(!a.proposed||a.sent_at||order.status!=='new')stop(409,'Предложение недоступно.');
  const {rows:[task]}=await db.query(`INSERT INTO crm_tasks(subject,order_id,creator,title,due_at)
    SELECT subject,order_id,$2,'Рассмотреть изменения покупателя',now() FROM crm_open_orders WHERE order_id=$1 RETURNING id`,
    [order.id,ctx.actor.id]);
  if(!task)stop(409,'Проверьте состояние заказа.');
  await db.query('UPDATE ord_attempts SET sent_at=now(),proposal_task=$2 WHERE token=$1',[a.token,task.id]);
  return {result:order.id};
}
async function list(db,ctx,order){
  const {rows}=await db.query(`SELECT token,proposed,base_revision,decision,decision_reason,proposal_task
    FROM ord_attempts WHERE base_id=$1 AND sent_at IS NOT NULL ORDER BY sent_at DESC,token`,[order.id]);
  return rows.map(r=>({...r,key:hash(JSON.stringify([ctx.scope,order.id,order.edit_revision,r.token]))}));
}
async function ensureReviewed(db,id){
  const {rowCount}=await db.query('SELECT FROM ord_attempts WHERE base_id=$1 AND sent_at IS NOT NULL AND decision IS NULL LIMIT 1',[id]);
  if(rowCount)stop(409,'Сначала рассмотрите переданные изменения покупателя.');
}
async function resolve(db,order,actor,proposal,decision,reason){
  const {rowCount}=await db.query(`UPDATE ord_attempts SET decision=$3,decision_reason=$4,decided_by=$5,decided_at=now()
    WHERE base_id=$1 AND token=$2 AND sent_at IS NOT NULL AND decision IS NULL`,[order.id,proposal.token,decision,reason,actor.id]);
  if(!rowCount)stop(409,'Изменения уже рассмотрены.');
  if(proposal.proposal_task)await db.query(`UPDATE crm_tasks SET done_at=now(),done_by=$2,revision=revision+1
    WHERE id=$1 AND order_id=$3 AND done_at IS NULL`,[proposal.proposal_task,actor.id,order.id]);
}
async function review(db,ctx,order,b,{price,values,save}){
  if(ctx.work.worker!==ctx.actor.id&&!ctx.work.lead)stop(403,'Нет доступа к заказу.');
  if(order.status!=='new'||String(order.edit_revision)!==b.revision)stop(409,'Проверьте актуальную версию заказа.');
  const entry=(await list(db,ctx,order)).find(r=>r.key===b.proposal&&!r.decision);
  if(!entry)stop(409,'Откройте предложение заново.');
  const accept=b.action==='acceptChanges';
  const reason=typeof b.reason==='string'?b.reason.trim():'';
  if(!accept&&(!reason||reason.length>500||reason.includes('\0')))stop(422,'Напишите покупателю причину отказа до 500 символов.');
  if(accept){
    if(b.agreed!=='1')stop(422,'Согласуйте изменения с покупателем.');
    const p=entry.proposed;
    if(order.edit_revision!==entry.base_revision||!p.items.length)stop(409,'Версия заказа изменилась. Согласуйте новую редакцию.');
    // Rebuild only from the stored draft. Never take price, recipient or points from the staff POST.
    const input=values({details:p.details,points_used:p.points});
    ctx.declined=p.details.declinedGifts||[];
    for(const item of require('./calc').intentRows(p.items))input['qty_'+item.id]=String(item.qty);
    const model=await price(db,ctx,input,order);
    const equal=require('node:util').isDeepStrictEqual;
    const canonical=v=>JSON.parse(JSON.stringify(v));
    if(!model.valid||model.total!==p.total||model.loyalty.redeem!==p.points||
      !equal(canonical(model.items),p.items)||!equal(canonical(model.details),p.details))
      stop(409,'Расчёт или условия получения изменились. Согласуйте новый состав с покупателем.');
    await save(db,model,entry);
  }
  await resolve(db,order,ctx.actor,entry,accept?'accepted':'declined',accept?null:reason);
  await db.query(`INSERT INTO crm_events(subject,order_id,actor,action,category,note,reason,details)
    VALUES($1,$2,$3,'proposal','orders',$4,$5,$6)`,[ctx.work.subject,order.id,ctx.actor.id,
    accept?'Согласованы изменения покупателя':'Изменения покупателя отклонены',accept?null:reason,
    {revision:order.edit_revision,task:entry.proposal_task}]);
  return order;
}
module.exports={forward,list,ensureReviewed,resolve,review};
