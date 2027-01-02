'use strict';
import type {Row} from './serverTypes.cts';
import type {Connect,Db,Env,Scope} from './v2Types.cts';
const {ref}=require('../src/onec/identity');
const {activeCoverage,eligible}=require('./staffTasks.cts');
const {staff}:typeof import('./roles.mts')=require('./roles.mts');
const {transaction}:import('./v2Ledger.cts').Module=require('./v2Ledger.cts');
const {orderStatus,ORDER_STATUS}=require('../src/orderStatus');
const {existingAttempt}:typeof import('./legacyBank.mts')=require('./legacyBank.mts');
const {projectNotes}:import('./source.cts').Module=require('./source.cts');
const {isDeepStrictEqual}:typeof import('node:util')=require('node:util');

// The list's selected employee is never a credential. Recheck the actor and
// binding in the caller's transaction, including when following a direct URL.
async function canAct(db:Db,scope:Scope|null,row:Row,env:Env,entry?:Row,paymentOnly=false){
  const o=row?.order,buyer=row?.related?.buyer;
  if(!scope||!staff(scope.role)||scope.admin||scope.customer||!o||row.training||row.removed||
    !buyer||buyer.stopped||buyer.unavailable||!Number.isSafeInteger(o.id)||String(o.id)!==String(row.id)||
    !Number.isSafeInteger(o.user_id)||buyer.id!==o.user_id||
    !Object.hasOwn(ORDER_STATUS,orderStatus(o))||orderStatus(o)==='cancelled')return false;
  if(entry&&(entry.origin!=='site'||entry.ref!==String(o.id)||entry.row?.order?.user_id!==o.user_id))return false;
  // After delivery only a read of the original, fully captured payment is
  // possible. This never grants access to delivery instructions.
  if((orderStatus(o)==='delivered'||row.related?.ut?.closed===true)&&
    !(paymentOnly&&existingAttempt(row,entry?.total)?.paid))return false;
  const receipts:import('./v2Receipts.cts').Module=require('./v2Receipts.cts');
  const who=await receipts.viewer(db,scope,env);
  if(!who?.staff)return false;
  // A linked document can be reassigned in 1C. Its explicit manager takes
  // precedence over the previous local employee or the buyer's assignment.
  const key=ref(entry?.managerRef)||ref(o.onec_manager_ref);
  const {rows}=await db.query<{author:number|null;manager:number|null;substitute:number|null;notes:unknown}>(`
    SELECT o.created_by AS author,a.manager,x.substitute,o.details->'onecNotes' AS notes
    FROM public.orders o JOIN public.users b ON b.id=o.user_id
    LEFT JOIN LATERAL (
      SELECT CASE
        WHEN $3::text IS NOT NULL THEN (
          SELECT CASE WHEN count(*)=1 THEN min(m.uid) END
          FROM public.ut_managers m JOIN public.users u ON u.id=m.uid
          WHERE lower(m.manager_ref::text)=$3 AND ${eligible})
        WHEN o.onec_manager_id IS NULL AND o.onec_manager_ref IS NULL AND o.created_by IS NULL AND NOT $4::boolean THEN coalesce(
          (SELECT manager FROM v2.client_assignments WHERE subject='u'||b.id),
          (SELECT manager FROM public.analytics_actions WHERE subject='u'||b.id ORDER BY id DESC LIMIT 1))
      END AS manager
    ) a ON true
    LEFT JOIN v2.staff_absences x ON x.manager=a.manager AND ${activeCoverage('x')}
    WHERE o.id=$1 AND b.id=$2 AND b.role='breeder' AND NOT b.is_admin AND to_jsonb(b)->>'home_closed_at' IS NULL
      AND o.status=$5 AND o.created_by IS NOT DISTINCT FROM $6 AND o.onec_manager_id IS NOT DISTINCT FROM $7
      AND lower(o.onec_manager_ref::text) IS NOT DISTINCT FROM $8
      AND NOT EXISTS(SELECT FROM (
        SELECT DISTINCT ON(subject) result FROM public.analytics_actions
        WHERE subject IN ('u'||b.id,'c'||b.desk_contact_id) ORDER BY subject,id DESC
      ) action WHERE action.result='stop')
    FOR SHARE OF o,b`,[o.id,o.user_id,key,!!entry?.managerPending||!!row.related?.ut?.ref&&!entry,o.status,o.created_by??null,o.onec_manager_id??null,
      o.onec_manager_ref?.toLowerCase()??null]);
  const assignment=rows[0];
  return !!assignment&&rows.length===1&&isDeepStrictEqual(projectNotes(assignment.notes),projectNotes(o.details?.onecNotes))&&
    (who.role==='admin'||who.id===assignment.author||
    who.id===assignment.manager||who.id===assignment.substitute);
}

async function allowed({connect,env,scope,row,entry,paymentOnly=false}:{
  connect:Connect;env:Env;scope:Scope;row:Row;entry?:Row|undefined;paymentOnly?:boolean
}){
  try{return await connect(db=>transaction(db,()=>canAct(db,scope,row,env,entry,paymentOnly)))}
  catch{return false}
}

// Legacy templates embed contact details and access codes in the text.
// Do not expand access to those fields when showing staff instructions.
function instructions(notes:Row|undefined,recipient?:unknown){
  const other=typeof recipient==='string'?recipient.trim().toLowerCase():'';
  const privateLine=/(?:^|\s)(?:получатель|заказчик|контакт|телефон|тел\.?)\s*[:=–—-]|домофон|(?:^|[^\p{L}])(?:код[а-яё]*|пароль|логин|ключ|pin|pin-код)(?:$|[^\p{L}])|https?:|www\.|:\/\/|@|(?:[\p{L}\d-]+\.)+(?:[a-z]{2,}|рф)(?!\p{L})|(?:\d[\s().\p{Pd}\u2212\u00ad]*){7}/iu;
  function clean(v:unknown){
    if(typeof v!=='string')return '';
    return v.split(/[\r\n]+/u).map(s=>s.trim()).filter(s=>s&&s!=='[удалено]'&&s!=='[ссылка удалена]'&&
      !privateLine.test(s)&&(!other||!s.toLowerCase().includes(other))).join('\n');
  }
  return {order:clean(notes?.order),delivery:clean(notes?.delivery)};
}

const api={allowed,canAct,instructions};
export type Module=typeof api;
module.exports=api;
