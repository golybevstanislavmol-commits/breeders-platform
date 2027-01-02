'use strict';
import type {Db, Env, Order, Scope} from './v2Types.cts';

export type Confirmation={scope:Scope;key:string;version:string;current:()=>boolean};
const ledger:import('./v2Ledger.cts').Module=require('./v2Ledger.cts');
const {ref}=require('../src/onec/identity');
const {viewer}:import('./v2Receipts.cts').Module=require('./v2Receipts.cts');
const {needsDeliveryReview}:import('./v2Orders.cts').Module=require('./v2Orders.cts');
const {reason}:import('./v2Changes.cts').Module=require('./v2Changes.cts');

// No external calls. Release the original job and record who reviewed this
// exact version in a single transaction. An edit uses the same lock order.
async function confirm(db:Db,{scope,key,version,current}:Confirmation,env:Env=process.env){
  if(!ref(key)||!/^[a-f0-9]{64}$/.test(version)||!current())return null;
  return ledger.transaction(db,async()=>{
    const staff=await viewer(db,scope,env);
    if(!staff?.staff||!current())return null;
    await ledger.lock(db);
    const {rows:[order]}=await db.query<Order>(`SELECT * FROM v2.orders
      WHERE checkout_key=$1 AND channel='shop' FOR UPDATE`,[key]);
    if(!order)return null;
    if(order.request_hash!==version)return 'Заказ изменился. Проверьте новый состав и сумму перед подтверждением.';
    const {rows:[job]}=await db.query<{state:string;reason:string|null;approved:boolean}>(`
      SELECT q.state,q.reason,EXISTS(SELECT FROM v2.order_confirmations c
        WHERE c.order_id=q.order_id) AS approved
      FROM v2.queue q WHERE q.order_id=$1 AND q.target='onec'`,[order.id]);
    if(job?.approved)return 'Заказ уже подтверждён.';
    if(order.status!=='new'||job?.state!=='held'||job.reason!=='manager_confirmation')
      return 'Этот заказ больше не ожидает подтверждения.';
    if(needsDeliveryReview(order.details,order.fee_cents===null?null:Number(order.fee_cents)))
      return 'Проверьте склад, дату и стоимость доставки. Заказ ещё не передан в 1С.';
    // Reuse the pre-dispatch checks for the job pair, ledger, order amount
    // and any previously registered document or payment.
    if(await reason(db,order,true)!=='')return 'Не удалось подтвердить заказ. Обновите карточку и повторите проверку.';
    if(!current())return null;
    const released=await db.query(`UPDATE v2.queue SET state='queued',reason=NULL,due_at=clock_timestamp()
      WHERE order_id=$1 AND target='onec' AND state='held' AND reason='manager_confirmation'
        AND attempts=0 AND revision_due_at IS NULL AND edit_request IS NULL RETURNING order_id`,[order.id]);
    if(released.rows.length!==1)return 'Состояние заказа изменилось. Обновите карточку.';
    await db.query(`INSERT INTO v2.order_confirmations(order_id,request_hash,actor_id,actor_role,acting,employee_id)
      VALUES($1,$2,$3,$4,$5,$6)`,[order.id,version,staff.id,staff.role,!!scope.admin,staff.employeeId??null]);
    return 'Заказ подтверждён и поставлен в очередь на отправку в 1С.';
  });
}
const api={confirm};
export type Module=typeof api;
module.exports=api;
