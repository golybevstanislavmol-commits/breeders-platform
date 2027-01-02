'use strict';
import type { Row, Db, HistoryService } from './serverTypes.cts';

const {mobile}=require('../src/phones');
const {normalize}:typeof import('./phoneRules.mts')=require('./phoneRules.mts');
const {shopper,legacyBuyerRole}: typeof import('./roles.mts')=require('./roles.mts');
const {directory}=require('./clients.cts');
const {nextId}=require('./clientIntake.cts');
const one=async(db: Db,sql: string,params?: unknown[])=>(await db.query(sql,params)).rows[0];
type Match = {
  state?: never; uid: number; target: string; subject: string; card: Row;
  manager: number | null; kind: string | null; pending: boolean;
  candidate: { name: string; subject: string; orders: number } | null;
};
type Resolution = Match | { state: 'review' | 'new'; candidate?: never };
const review=Object.freeze({state:'review'});

// Recheck all candidates against the V2 database under the intake lock.
// An excluded profile may be absent from the display directory. A guest
// and an archive record count as one only with an explicit desk_contact_id.
async function source(db: Db,phone: string,allowedAccount?:{id:number;decision:string},prepare=false){
  const mode=(await one(db,`SELECT to_regclass('public.iam_memberships') IS NOT NULL AS memberships,
    to_regclass('public.iam_active') IS NOT NULL AS active,
    to_regclass('public.iam_retired_phones') IS NOT NULL AS retired,
    to_regclass('public.iam_identity_cases') IS NOT NULL AS cases,
    EXISTS(SELECT FROM pg_attribute WHERE attrelid='public.users'::regclass
      AND attname='home_closed_at' AND NOT attisdropped) AS closed`))!;
  if(mode.memberships!==mode.active)return;
  const {rows}=await db.query(`WITH contacts AS (
      SELECT id,suspect,disposition FROM public.archive_contacts WHERE phone=$1
    ), profiles AS (
      SELECT u.id,u.desk_contact_id AS contact_id,false AS local,NULL::text AS kind,
        u.desk_guest AND u.phone=substr($1,2) AND u.role='breeder' AND NOT u.is_admin
        AND u.staff_login IS NULL AND u.source IS DISTINCT FROM 'iam'
        ${mode.closed?'AND u.home_closed_at IS NULL':''}
        ${mode.memberships?`AND NOT EXISTS(SELECT FROM public.iam_memberships m WHERE m.user_id=u.id)
          AND NOT EXISTS(SELECT FROM public.iam_active a WHERE a.user_id=u.id)`:''} AS eligible
      FROM public.users u WHERE u.phone IN ($1,substr($1,2)) OR u.desk_contact_id IN (SELECT id FROM contacts)
      UNION ALL SELECT d.id,NULL,true,d.kind,NOT EXISTS(SELECT FROM public.users u WHERE u.id=d.id)
      FROM v2.desk_clients d WHERE d.phone=$1
    )
    SELECT p.id,c.id AS cid,p.kind,p.local,p.eligible,p.contact_id,
      EXISTS(SELECT FROM v2.access_reviews WHERE phone=$1) AS pending
    FROM (VALUES(1)) anchor(n) LEFT JOIN contacts c ON true LEFT JOIN profiles p ON true
    WHERE (SELECT count(*) FROM profiles)<=1
      AND (c.id IS NULL OR NOT c.suspect AND c.disposition IN ('pending','customer'))
      AND NOT EXISTS(SELECT FROM public.verified_phones v WHERE v.phone=$1 OR v.uid=p.id)
      AND NOT EXISTS(SELECT FROM v2.desk_clients d WHERE d.id=p.id AND d.phone<>$1)
      AND NOT EXISTS(SELECT FROM v2.client_accounts a WHERE (a.phone=$1 OR a.id=p.id)
        AND NOT (a.id IS NOT DISTINCT FROM $2::integer AND a.phone=$1))
      AND NOT EXISTS(SELECT FROM v2.client_credentials a WHERE a.phone=$1 OR a.user_id=p.id)
      AND NOT EXISTS(SELECT FROM v2.client_applications a WHERE (a.phone=$1 OR a.user_id=p.id)
        AND NOT (a.id IS NOT DISTINCT FROM $3::uuid AND a.user_id=$2 AND a.phone=$1
          AND a.status='approved' AND a.reviewer='desk_account'))
      AND NOT EXISTS(SELECT FROM v2.staff_contact_numbers n WHERE n.phone=$1)
      AND NOT EXISTS(SELECT FROM public.archive_groups g WHERE $1=ANY(g.phones)
        AND (g.reviewed_at IS NULL OR g.roles->>$1 IS DISTINCT FROM 'primary')
        AND NOT ($4 AND g.reviewed_at IS NULL AND cardinality(g.phones)>1))
      ${mode.retired?'AND NOT EXISTS(SELECT FROM public.iam_retired_phones WHERE phone=$1)':''}
      ${mode.cases?`AND NOT EXISTS(SELECT FROM public.iam_identity_cases
        WHERE decision IS NULL AND (phone=$1 OR old_phone=$1))`:''}`,
    [phone,allowedAccount?.id??null,allowedAccount?.decision??null,prepare||!!allowedAccount]);
  if(rows.length!==1)return;
  const row=rows[0]!;
  if(row.id!=null&&(!row.eligible||row.id<1||row.contact_id!==row.cid))return;
  return row;
}

// An orphan order or a transaction that only mentions a delivery contact
// does not allow activation. Don't treat these numbers as wholly new either.
async function unlinked(db: Db,phone: string){
  return one(db,`SELECT FROM public.archive_orders WHERE $1=ANY(phones)
    UNION ALL SELECT FROM public.archive_groups WHERE $1=ANY(phones)
    UNION ALL SELECT FROM public.orders WHERE $1 IN (details->>'buyer_phone',details#>>'{buyer,phone}',
      details->>'recipientPhone',details->>'phone')
    UNION ALL SELECT FROM v2.orders WHERE $1 IN (details->>'buyer_phone',details->>'recipientPhone')
    LIMIT 1`,[phone]);
}

// SMS claims require a sale. For a preassigned cabinet, a cancelled order
// still belongs to the original buyer. A delivery recipient never qualifies.
async function purchases(db: Db,phone: string,record: Row,card: Row,prepare=false){
  const {id,cid}=record;
  const subjects=[id&&'u'+id,cid&&'c'+cid].filter(Boolean);
  const {rows}=await db.query(`SELECT details->>'kind' AS kind,
      coalesce(nullif(details->>'buyer_phone',''),nullif(details#>>'{buyer,phone}',''),$2) IN ($2,substr($2,2)) AS linked
    FROM public.orders WHERE user_id=$1 AND total>0 AND (status IN ('confirmed','shipped','delivered') OR $5 AND status IN ('new','cancelled'))
    UNION ALL
    SELECT kind,channel='desk' AND actor_role IN ('manager','lead','admin')
      AND details->>'buyer_phone'=$2 AND details->>'buyerSubject'=ANY($3::text[])
      AND (user_id=$1 OR user_id IS NULL AND details->>'buyerSubject'=$4)
    FROM v2.orders WHERE (user_id=$1 OR details->>'buyer_phone'=$2)
      AND (status IN ('confirmed','shipped','delivered') OR $5 AND status IN ('new','cancelled')) AND total_cents>0 AND fee_cents IS NOT NULL`,
    [id,phone,subjects,cid?'c'+cid:null,prepare]);
  if(rows.some((row: Row)=>!row.linked))return;
  const kinds=new Set([record.kind,prepare&&card.role,...rows.map((row: Row)=>row.kind)].filter(Boolean));
  const [kind]=kinds;
  if(kinds.size>1||kind&&!shopper(kind)||card.role&&kind!==card.role)return;
  // Role selection may happen much later than the SMS. The directory
  // alone cannot prove that an archived order still belongs to the buyer.
  const archived=new Map<number, Row>(card.orders.filter((e: Row)=>e.origin==='archive'&&(e.sale||prepare)&&!e.duplicate&&e.order.id>0)
    .map((e: Row)=>[e.order.id,e.order]));
  if(archived.size){
    const {rows:orders}=await db.query(`SELECT a.id,a.ref,a.status,a.currency,a.total,a.posted,
        concat_ws('|',a.data->>'note',a.data->>'address',a.data->>'delivery',a.data->>'extra') AS labels
      FROM public.archive_orders a WHERE a.id=ANY($1::int[]) AND a.phones=ARRAY[$2::text]
        AND a.group_id IS NULL AND (a.posted AND a.total>0 OR $3 AND a.total>=0) AND NOT (a.data ? 'redacted')
        AND NOT coalesce((a.data->'service') ? $2,false)
        AND NOT EXISTS(SELECT FROM public.ut_orders WHERE lower(trim(job->>'ref'))=a.ref::text)
        AND NOT EXISTS(SELECT FROM public.order_payment_links WHERE ut_ref=a.ref)
        AND NOT EXISTS(SELECT FROM public.order_payment_pages WHERE ut_ref=a.ref)`,[[...archived.keys()],phone,prepare]);
    const {recipientOnly}=require('./historySource.cts');
    if(orders.length!==archived.size||orders.some((row: Row)=>{
      const previous=archived.get(row.id)!;
      return previous.ref!==row.ref||previous.posted!==row.posted||previous.status!==row.status.trim()||previous.currency!==row.currency.trim()||
        previous.total!==Number(row.total)||recipientOnly([row.labels],phone);
    }))return;
  }
  const orders=rows.length+archived.size;
  if(orders||prepare&&record.local)return {kind,orders};
}

// One read path for the queue, SMS and the final approval. A review alone
// never implies that a role is missing or that a match can be trusted.
async function resolve(db: Db,phone: string,archiveService: HistoryService,prepare=false): Promise<Resolution>{
  if(!phone||typeof phone!=='string'||(prepare?normalize(phone)!==phone:!mobile(phone)))return review;
  const record=await source(db,phone,undefined,prepare);
  if(!record)return review;
  const index=archiveService?.current();
  if(!index)return review;
  const {id,cid}=record;
  const found=directory(index).filter((u: Row)=>u.phone===phone||u.verified?.includes(phone));
  const evidence=index.visible.filter((e: Row)=>e.origin==='archive'&&e.order.phones.includes(phone));
  if(!id&&!cid){
    if(record.pending||found.length||evidence.length||await unlinked(db,phone)||archiveService.current()!==index)return review;
    return {state:'new'};
  }
  const card=found[0],subject=id?'u'+id:'c'+cid;
  if(found.length!==1||!card.guest||card.phone!==phone||card.subject!==subject||
    id&&(!card.staffOnly||Boolean(card.deskCreated)!==record.local)||
    evidence.some((e: Row)=>{
      // Unassigned documents with multiple numbers or no buyer stay in
      // review. They cannot prove ownership of any purchase or block the
      // independent, explicitly linked orders checked by purchases().
      if(prepare&&e.needsReview&&!e.choice&&!e.uid&&(e.order.shared||!e.order.primary))return false;
      return e.needsReview||e.choice||e.order.shared||e.order.primary!==phone||e.uid&&e.uid!==id;
    }))return review;
  const sales=await purchases(db,phone,record,card,prepare);
  if(!sales)return review;
  const {uid}=(await one(db,`SELECT coalesce($1::int,${nextId}) AS uid`,[id]))!;
  const target='u'+uid;
  // A contact gets a new profile. Reject a recycled ID even if the old
  // account is gone and only its orders or assignments remain.
  if(!id&&await one(db,`SELECT FROM v2.orders WHERE user_id=$1
    UNION ALL SELECT FROM public.orders WHERE user_id=$1
    UNION ALL SELECT FROM v2.client_credentials WHERE user_id=$1
    UNION ALL SELECT FROM v2.client_applications WHERE user_id=$1
    UNION ALL SELECT FROM v2.client_assignments WHERE subject=$2
    UNION ALL SELECT FROM public.analytics_actions WHERE subject=$2 LIMIT 1`,[uid,target]))return review;
  const subjects=cid?[target,'c'+cid]:[target];
  const assignments=(await db.query(require('./staffAssignment.mts').assignedSubjects,[subjects])).rows;
  const owners=new Set(assignments.map((a: Row)=>a.manager).filter(Boolean));
  if(assignments.some((a: Row)=>a.result==='stop')||owners.size>1||archiveService.current()!==index)return review;
  const manager=[...owners][0]??null;
  const candidate=sales.kind?null:{name:card.name||'',subject,orders:sales.orders};
  const linked=prepare&&cid&&id?index.contacts.get(phone):null;
  const profile=linked?.id===cid?{...card,name:card.name||linked.name,city:card.city||linked.city,
    kennel:card.kennel||linked.kennel}:card;
  return {uid,target,subject,card:profile,manager,candidate,kind:sales.kind,pending:record.pending};
}
async function inspect(db: Db,phone: string,archiveService: HistoryService){
  return (await resolve(db,phone,archiveService)).candidate??null;
}

// Called inside the SMS transaction or by the owner reviewing a verified
// request. Reuse the guest ID without altering imported records.
async function claim(db: Db,phone: string,archiveService: HistoryService,approval?: Row){
  if(typeof phone!=='string'||!mobile(phone))return review;
  await db.query('SELECT pg_advisory_xact_lock(915345, 2)');
  let adminId=null,verifiedAt=null;
  if(approval!==undefined){
    if(!shopper(approval?.kind)||typeof approval.subject!=='string'||
      !['string','number'].includes(typeof approval.adminId)||
      !/^[1-9]\d{0,9}$/.test(approval.adminId)||Number(approval.adminId)>2147483647)return review;
    adminId=Number(approval.adminId);
    const request=await one(db,'SELECT requested_at FROM v2.access_reviews WHERE phone=$1 FOR UPDATE',[phone]);
    if(!request||!await require('./liveAccess.cts').lookup(db,{id:adminId},{owner:true,lock:true}))return review;
    verifiedAt=request.requested_at;
  }
  const match=await resolve(db,phone,archiveService);
  if(adminId){
    if(!match.candidate||approval!.subject!==match.candidate.subject)return review;
  }else{
    if(match.state)return match;
    if(match.candidate)return {state:'review',candidate:match.candidate};
    if(match.pending)return review;
  }
  const kind=adminId?approval!.kind:match.kind;
  return createAccount(db,match,kind,adminId?'admin':'returning_sms',adminId,verifiedAt);
}

async function createAccount(db:Db,match:Pick<Match,'uid'|'target'|'subject'|'card'|'manager'>,
  kind:string|null,reviewer:'admin'|'returning_sms'|'desk_account',adminId:number|null,verifiedAt:unknown){
  const {uid,target,subject,card,manager}=match;
  const phone=card.phone;
  const inserted=await one(db,`INSERT INTO v2.client_accounts(id,phone,password_hash,name,city,kennel,kind)
    VALUES ($1,$2,'!',$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id`,
    [uid,phone,card.name||'',card.city||'',card.kennel||'',kind]);
  if(!inserted)return review;
  // Same activation record read by liveAccess and historySource. No form,
  // consent or first-contact task is invented here.
  const decision=await one(db,`INSERT INTO v2.client_applications(id,user_id,epoch,identity_version,
      phone,name,city,kennel,kind,breeds,pet,email,status,verified_at,decided_at,subject,match_subject,manager,reviewer,reviewer_id)
    SELECT gen_random_uuid(),id,epoch,'signup/'||id||'/'||epoch,phone,name,city,kennel,kind,
      '','','','approved',CASE WHEN $6='desk_account' THEN NULL ELSE coalesce($5::timestamptz,clock_timestamp()) END,
      clock_timestamp(),$2,$3,$4,$6,$7
    FROM v2.client_accounts WHERE id=$1 RETURNING *`,
    [uid,target,subject,manager,verifiedAt,reviewer,adminId]);
  if(!decision)throw Error('ACCOUNT_DECISION');
  if(manager)await db.query(`INSERT INTO v2.client_assignments(subject,manager,actor)
    VALUES($1,$2,$3) ON CONFLICT(subject) DO NOTHING`,[target,manager,adminId||uid]);
  return {state:'active',userId:uid,decision};
}

// The caller holds the intake lock and has already validated the employee.
// Never replace an applicant's existing credentials or a previous decision.
async function prepareDeskAccount(db:Db,row:Row){
  if(!row.id||!row.phone||normalize(row.phone)!==row.phone||!shopper(row.kind))return null;
  const subject='u'+row.id;
  const prior=await one(db,`SELECT * FROM v2.client_applications WHERE user_id=$1 AND phone=$2
    AND kind=$3 AND status='approved' AND reviewer='desk_account' AND subject=$4 AND match_subject=$4`,
    [row.id,row.phone,row.kind,subject]);
  if(prior)return prior;
  const record=await source(db,row.phone);
  if(!record?.local||record.id!==row.id||record.kind!==row.kind||record.pending||
    await require('./disabledTrials.cts').disabled(db,row.phone,row.id))return null;
  const result=await createAccount(db,{uid:row.id,target:subject,subject,card:row,manager:row.manager},
    row.kind,'desk_account',row.actor,null);
  return 'decision' in result?result.decision:null;
}

// Reuse the same directory, contact and phone checks as the verified SMS path.
// An explicit account assignment grants no credential and sends no messages.
async function prepareExisting(db:Db,archiveService:HistoryService,card:Row,apply:boolean){
  if(apply)await db.query('SELECT pg_advisory_xact_lock(915345, 2)');
  if(await require('./disabledTrials.cts').disabled(db,card.phone,card.id))return;
  const match=await resolve(db,card.phone,archiveService,true);
  if(match.state||match.pending||match.subject!==card.subject)return;
  const kind=legacyBuyerRole(match.kind);
  if(!apply)return {kind};
  const result=await createAccount(db,match,kind,'desk_account',null,null);
  if('decision' in result)return {kind,decision:result.decision};
}
// An SMS can use this unique identity check without activating a guest,
// resolving their purchasing role from prior sales or creating an account.
export type GuestSource=typeof source;
export type PrepareExisting=typeof prepareExisting;
module.exports={claim,inspect,guestSource:source,prepareDeskAccount,prepareExisting};
