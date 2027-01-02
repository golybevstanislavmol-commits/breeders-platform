'use strict';
const trials:import('./disabledTrials.cts').Module=require('./disabledTrials.cts');
export type Manager = {id:number; name:string; ref:string | null; revision?:number | undefined};
export type Contact = {id:number; phone:string; name:string; kennel:string; city:string; street:string; disposition:string; suspect:boolean};
type People = {
  customers: Client[]; contacts: Map<string,Contact> | Contact[]; blockedPhones: Set<string>;
  owners: Map<string,{id:number;admin:boolean}> | null; unassigned: Set<string>; stopped: Set<string>;
};
type Mode = {ro:string;isolation:string;excluded:number} &
  Record<'archiveFacts'|'owners'|'closed'|'breeds'|'iam'|'legacy'|'desk'|'retired'|'cases'|'applications'|'assignments'|'mapped_breeds',boolean>;

import type { Row, Db, Connect, Client } from './serverTypes.cts';

// The caller passes the existing source.readOnly wrapper. A complete generation
// comes from one MVCC snapshot. Nothing here opens a connection or stores a cache.
const {normalize}: typeof import('./access.mts')=require('./access.mts');
const {legacyKindSQL,legacyBuyerRole,isPreparedAccount}: typeof import('./roles.mts')=require('./roles.mts');
const {guid}=require('../src/onec/identity');
const {labels}=require('../src/onec/commentStats');
const {staleSql,status:paymentStatus}=require('../src/utPaymentView');
const warehouseLabel=require('../src/warehouseLabel');

const batch=128;
async function scan(db: Db,sql: string,consume: (row: Row) => void){
  await db.query(`DECLARE history_rows NO SCROLL CURSOR FOR ${sql}`);
  for(;;){
    const {rows}=await db.query(`FETCH FORWARD ${batch} FROM history_rows`);
    for(const row of rows)consume(row);
    if(rows.length<batch)break;
  }
  await db.query('CLOSE history_rows');
}

// Every reference here stays excluded from the archive. Only a direct
// order link can also supply the manager of an existing site order.
const blocked=`SELECT lower(trim(job->>'ref')) AS ref,order_id FROM public.ut_orders
    WHERE job->>'ref' IS NOT NULL
  UNION ALL SELECT ut_ref::text,NULL FROM public.order_payment_links WHERE ut_ref IS NOT NULL
  UNION ALL SELECT ut_ref::text,NULL FROM public.order_payment_pages
  UNION ALL SELECT ref::text,NULL FROM public.archive_orders WHERE data ? 'redacted'
  ORDER BY order_id DESC NULLS LAST`;
const staff=`SELECT u.id,u.name,m.manager_ref AS ref,to_jsonb(m)->>'revision' AS revision FROM public.users u
  LEFT JOIN public.ut_managers m ON m.uid=u.id
  WHERE u.role IN ('manager','lead_manager') AND NOT u.is_admin AND NOT u.desk_guest`;
// Propagate a stop to the linked guest and verified numbers. A caller must
// never reintroduce these numbers from a newer 1C document. Reuse that same
// latest-action snapshot for assignments, including a NULL after unassignment.
const policies=(mode: Mode)=>`WITH latest AS (
    SELECT DISTINCT ON(subject) subject,result,${mode.owners?'manager':'NULL::integer AS manager'}
    FROM public.analytics_actions ORDER BY subject,id DESC
  ), restricted AS (
    SELECT u.id,u.phone,u.desk_contact_id FROM public.users u
    LEFT JOIN latest l ON l.subject='u'||u.id LEFT JOIN latest g ON g.subject='c'||u.desk_contact_id
    WHERE u.is_admin OR u.role<>'breeder' OR u.staff_login IS NOT NULL
      OR l.result='stop' OR g.result='stop' ${mode.closed?'OR u.home_closed_at IS NOT NULL':''}
  ), denied(phone) AS (
  SELECT phone FROM restricted
  ${mode.desk?`UNION ALL SELECT c.phone FROM v2.desk_clients c JOIN latest l ON l.subject='u'||c.id
    WHERE l.result='stop'`:''}
  UNION ALL SELECT v.phone FROM public.verified_phones v JOIN restricted r ON r.id=v.uid
  UNION ALL SELECT c.phone FROM public.archive_contacts c LEFT JOIN latest l ON l.subject='c'||c.id
    WHERE l.result='stop' OR c.suspect OR c.disposition NOT IN ('customer','pending')
      OR EXISTS(SELECT FROM restricted r WHERE r.desk_contact_id=c.id)
  ${mode.retired?'UNION ALL SELECT phone FROM public.iam_retired_phones':''}
  ${mode.cases?`UNION ALL SELECT phone FROM public.iam_identity_cases WHERE decision IS NULL
    UNION ALL SELECT old_phone FROM public.iam_identity_cases WHERE decision IS NULL`:''}
  )
  SELECT phone,NULL::text AS subject,NULL::integer AS manager,false AS admin,false AS stopped FROM denied
  UNION ALL SELECT NULL,l.subject,l.manager,u.is_admin,l.result='stop' FROM latest l
    LEFT JOIN public.users u ON u.id=l.manager AND NOT u.desk_guest
    WHERE l.subject ~ '^[uc][1-9][0-9]{0,9}$'`;
const directory=`SELECT id,phone,display_name AS name,city,kennel,disposition,suspect
  FROM public.archive_contacts WHERE NOT suspect AND disposition IN ('customer','pending')`;
// V1's role='breeder' includes owners. Order context is only a hint for a
// preview, never an approval. An empty order history is a valid profile.
const profiles=(mode: Mode)=>`SELECT u.id,u.phone,u.name,u.kennel,u.city,
    ${mode.breeds?'u.breeds,':''}u.desk_guest AS guest,u.desk_contact_id AS cid,
    u.access_epoch AS epoch,u.staff_epoch,u.source='iam' AS registered_iam,v.verified,k.mixed,
    ${mode.iam?`CASE WHEN m.user_id IS NULL THEN k.kind ELSE m.kind END AS kind,
      m.status AS membership,m.user_id IS NOT NULL AS applied,m.has_approved,m.revision,m.active_epoch`:
      'k.kind,NULL::text AS membership,false AS applied,false AS has_approved'}
  FROM public.users u LEFT JOIN (
    SELECT user_id,${legacyKindSQL} AS kind,count(DISTINCT details->>'kind')>1 AS mixed
    FROM public.orders WHERE details->>'kind' IN ('owner','breeder') GROUP BY user_id
  ) k ON k.user_id=u.id LEFT JOIN (
    SELECT uid,array_agg(phone ORDER BY main DESC,phone) AS verified FROM public.verified_phones GROUP BY uid
  ) v ON v.uid=u.id
  ${mode.iam?`LEFT JOIN (
    SELECT m.user_id,bool_or(m.status='approved') AS has_approved,
      max(a.epoch) AS active_epoch,
      CASE WHEN count(*)=1 THEN min(m.revision) ELSE max(m.revision) FILTER(WHERE a.kind IS NOT NULL) END AS revision,
      CASE WHEN count(*)=1 THEN min(m.kind) ELSE max(a.kind) END AS kind,
      CASE WHEN count(*)=1 THEN min(m.status) ELSE max(m.status) FILTER(WHERE a.kind IS NOT NULL) END AS status
    FROM public.iam_memberships m LEFT JOIN public.iam_active a USING(user_id,kind) GROUP BY m.user_id
  ) m ON m.user_id=u.id`:''}
  WHERE u.role='breeder' AND NOT u.is_admin AND u.staff_login IS NULL
    ${mode.closed?'AND u.home_closed_at IS NULL':''}`;

// A lone delivery contact is a candidate for review, never proof of purchase.
// Match the label AND that same phone in any field, including when the buyer
// is also the recipient. The shared pattern works in JS and PostgreSQL ARE.
const label=(re: RegExp)=>re.source.replace(/\$$/,'').replaceAll('[:=–-]','[:=–—-]');
const recipient=label(labels.recipient).replace('контакт при доставке',
  'контакт(?:ное лицо)? (?:при доставке|для доставки|доставки)');
const separator=String.raw`[\s().­‐‑‒–—―−-]*`;
const taggedPhone=String.raw`(?:(${recipient})|(${label(labels.buyer)}))((?:[+]?7|8)?${separator}9(?:${separator}[0-9]){9}(?![0-9]))`;
const marked=new RegExp(taggedPhone,'giu');
function recipientOnly(fields: string[],phone: string){
  let found=false;
  for(const field of fields)for(const [,recipient,buyer,number] of field.matchAll(marked)){
    if('+7'+number!.replace(/\D/g,'').slice(-10)!==phone)continue;
    if(buyer)return false;
    if(recipient)found=true;
  }
  return found;
}
// Only the flag leaves Postgres. Explicit case folding also works with C locale.
const recipientFlag=`CASE WHEN cardinality(a.phones)=1 AND a.group_id IS NULL THEN (
    SELECT bool_or(m[1] IS NOT NULL) AND NOT bool_or(m[2] IS NOT NULL)
    FROM regexp_matches(translate(concat_ws('|',a.data->>'note',a.data->>'address',
      a.data->>'delivery',a.data->>'extra'),'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ',
      'абвгдеёжзийклмнопрстуфхцчшщъыьэюя'),$role$${taggedPhone}$role$,'g') m
    WHERE '+7'||right(regexp_replace(m[3],'[^0-9]','','g'),10)=a.phones[1]
  ) END`;

// The contact book is deduplicated. Prefer the individual order projection,
// with the original source hash and one verified owner. Free text, units,
// door codes and bank links never leave Postgres in the history scan.
const archive=(enabled:boolean)=>`SELECT a.id,a.ref,a.num,to_char(a.ordered,'YYYY-MM-DD"T"HH24:MI:SS')||'+03:00' AS date,
    a.posted,a.status,a.total::text,a.currency,a.phones,a.group_id,${recipientFlag} AS recipient_only,
    g.phones=a.phones AND g.reviewed_at IS NOT NULL AS reviewed,
    (SELECT jsonb_object_agg(n,g.roles->>n) FROM unnest(a.phones) n
       WHERE g.roles->>n IN ('service','delivery','separate','primary','additional')) AS roles,
    ARRAY(SELECT n FROM unnest(a.phones) n WHERE (a.data->'service') ? n) AS service,
    CASE WHEN jsonb_typeof(a.data->'name')='string' THEN a.data->>'name' END AS name,
    CASE WHEN jsonb_typeof(a.data->'kennel')='string' THEN a.data->>'kennel' END AS kennel,
    CASE WHEN jsonb_typeof(a.data->'warehouse')='string' THEN a.data->>'warehouse' END AS warehouse,
    ac.city,ac.street,
    ${enabled?"f.city AS destination_city,f.street AS destination_street,f.payment,f.receive,to_char(f.due,'YYYY-MM-DD') AS receipt_day,to_char(f.shipped,'YYYY-MM-DD') AS ship_day,":''}
    (SELECT jsonb_agg(jsonb_build_object(
       'ref',l->'ref','variantRef',l->'variantRef','packRef',l->'packRef',
       'name',l->'name','sku',l->'sku','qty',l->>'qty','pack',l->>'pack',
       'price',l->>'price','amount',l->>'amount','vatTotal',l->>'vatTotal',
       'manual',l->>'manual','auto',l->>'auto','cancelled',l->>'cancelled') ORDER BY pos)
     FROM jsonb_array_elements(CASE WHEN jsonb_typeof(a.data->'lines')='array'
       THEN a.data->'lines' ELSE '[]'::jsonb END) WITH ORDINALITY x(l,pos)) AS lines,
    p.state,p.total::text AS expected,p.paid::text,p.due::text,p.checked_at,
    (${staleSql('p').replace('FROM ut_payment_sync','FROM public.ut_payment_sync')}
      OR p.checked_at<a.imported_at OR p.source_version<>concat_ws(':','a',
        extract(epoch FROM a.imported_at),a.status,a.total)) AS stale
  FROM public.archive_orders a
  ${enabled?'LEFT JOIN v2.archive_order_facts f ON f.ref=a.ref AND f.signature='+require('./archiveSnapshot.cts').stamp:''}
  LEFT JOIN public.archive_groups g ON g.id=a.group_id
  LEFT JOIN public.ut_payment_snapshots p ON p.ref=a.ref
  LEFT JOIN public.archive_contacts c ON c.phone=a.phones[1] AND cardinality(a.phones)=1
  LEFT JOIN public.archive_contact_addresses ac ON ac.source_order_id=a.id AND ac.contact_id=c.id
    AND ac.source_hash=md5(jsonb_build_array(a.data->>'address',a.data->>'note',
      a.data->>'delivery',a.data->>'extra')::text)
  WHERE NOT (a.data ? 'redacted') ORDER BY a.ordered DESC,a.id DESC`;

const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const text=(value: unknown)=>typeof value==='string'?value.trim():'';
const clean=(value: unknown)=>/[\p{Cc}<>@]|(?:\d[ ().-]*){9}|телефон|курьер|получатель|домофон|парол|доступ|подъезд|код\s|token|secret|password|www\.|https?:/iu.test(text(value))?'':text(value);
const numeric=(v: string)=>/^-?\d+(?:\.\d+)?$/.test(v)&&Math.abs(Number(v))<=Number.MAX_SAFE_INTEGER?Number(v):null;
function payment(row: Row){
  if(!row.state)return null;
  // Reuse the storefront's checks on currency, posting, cancellation,
  // freshness, state and amounts. 1C payment snapshots are in kopecks.
  const {state,expected,paid,due,checked_at,stale,total,posted,status,currency}=row;
  const ut_payment={state,total:expected,paid,due,checked_at,stale};
  const p=paymentStatus({total,posted,status,currency,ut_payment},{archive:true});
  const checkedAt=checked_at&&Number.isFinite(+new Date(checked_at))?new Date(checked_at).toISOString():null;
  return p.reason?{state:'review',paid:null,due:null,checkedAt}:
    {state,paid:p.paid/100,due:p.due/100,checkedAt};
}
function buyerPhones(row: Row,contacts: ReadonlyMap<string,Contact>){
  const shared=row.group_id!=null||row.phones.length>1;
  const role=(n: string)=>row.roles?.[n];
  const phones=row.phones.filter((n: string)=>contacts.has(n)&&!row.service.includes(n)&&
    !['service','delivery','separate'].includes(role(n)));
  // Removing a courier must not turn the other phone into a confirmed buyer.
  const primary=shared?row.phones.filter((n: string)=>role(n)==='primary'):phones;
  const confirmed=!shared?!row.recipient_only:row.reviewed&&row.phones.every((n: string)=>
    ['primary','additional','service','delivery','separate'].includes(role(n)));
  return {shared,phones,primary:confirmed&&primary.length===1&&phones.includes(primary[0])?primary[0]:null};
}

// Apply the same checks on commit and on the next read-only scan. Never
// overwrite an assignment (including removal) with the original reviewer.
function initialOwner(data: People,id: number,manager: number){
  const subject='u'+id;
  if(Number.isInteger(manager)&&manager>0&&!data.unassigned?.has(subject)&&!data.owners?.has(subject))
    data.owners?.set(subject,{id:manager,admin:false});
}
function clientAdded(data: People,r: Row,positions?: Map<number,number>){
  if(!Number.isInteger(r?.id)||r.id<=0||r.id>2147483647||!r.phone||normalize(r.phone)!==r.phone||
    !['owner','breeder'].includes(r.kind)||data.blockedPhones?.has(r.phone)||data.stopped?.has('u'+r.id)||
    (positions?positions.has(r.id):data.customers.some((c: Row)=>c.id===r.id)))return false;
  positions?.set(r.id,data.customers.length);
  data.customers.push({id:r.id,phone:r.phone,name:clean(r.name),kennel:clean(r.kennel),city:clean(r.city),
    guest:true,staffOnly:true,blocked:true,deskCreated:true,role:r.kind,verified:[],approved:false});
  initialOwner(data,r.id,r.manager);
  return true;
}
function breederFields(row: Row){
  if(row.kind!=='breeder'||!row.breeds)return {};
  return {breeds:row.breeds,kennelBreeds:row.kennel_breeds};
}
function applicationApproved(data: People,r: Row,positions?: Map<number,number>){
  if(r?.status!=='approved'||!Number.isInteger(r.user_id)||!Number.isInteger(r.epoch)||
     !['owner','breeder'].includes(r.kind)||data.blockedPhones?.has(r.phone))return false;
  const position=positions?positions.get(r.user_id):data.customers.findIndex((c: Row)=>c.id===r.user_id);
  const u=data.customers[position!];
  if(r.identity_version==='signup/'+r.user_id+'/'+r.epoch){
    const subject='u'+r.user_id,match=r.match_subject;
    const contact=data.contacts instanceof Map?data.contacts.get(r.phone):data.contacts?.find((c: Row)=>c.phone===r.phone);
    if(!r.verified_at&&!isPreparedAccount(r)||r.subject!==subject||normalize(r.phone)!==r.phone||data.stopped?.has(subject)||
       u&&(!u.guest||u.phone!==r.phone||match!==subject)||
       match&&match!==subject&&(!contact||match!=='c'+contact.id||contact.suspect||
         !['pending','customer'].includes(contact.disposition)||data.stopped?.has(match)))return false;
    const card={id:r.user_id,...breederFields(r),name:clean(r.name),phone:r.phone,city:clean(r.city),kennel:clean(r.kennel),
      membership:'approved',approved:true,role:r.kind,epoch:r.epoch,verified:[],guest:false,blocked:false,
      applicationApproved:true,convertedGuest:match===subject,confirmedMatch:!!match,
      ...(match===subject&&u?.contactId&&u.contactId===contact?.id&&{contactId:u.contactId}),
      ...(match&&match!==subject&&{matchedContact:match})};
    if(u)data.customers[position!]=card;
    else{
      positions?.set(card.id,data.customers.length);
      data.customers.push(card);
    }
    initialOwner(data,card.id,r.manager);
    return true;
  }
  if(!u?.applicationVersion||u.applicationVersion!==r.identity_version||
      u.guest||u.approved||r.phone!==u.phone||r.epoch!==u.epoch||
      u.membership&&u.role!==r.kind)return false;
  data.customers[position!]={...u,...breederFields(r),name:clean(r.name)||u.name,city:clean(r.city)||u.city,kennel:u.kennel||clean(r.kennel),
    membership:'approved',approved:true,blocked:false,role:r.kind,applicationVersion:null,applicationApproved:true};
  initialOwner(data,u.id,r.manager||r.reviewer_id);
  return true;
}
async function readHistory(read: Connect){
  return read(async (db: Db)=>{
    const {rows:[mode]}=await db.query<Mode>(`SELECT current_setting('transaction_read_only') AS ro,
      current_setting('transaction_isolation') AS isolation,
      CASE WHEN has_schema_privilege(to_regnamespace('v2'),'USAGE')
        THEN has_table_privilege(to_regclass('v2.desk_clients'),'SELECT') END AS desk,
      CASE WHEN has_schema_privilege(to_regnamespace('v2'),'USAGE')
        THEN has_table_privilege(to_regclass('v2.archive_order_facts'),'SELECT') END AS "archiveFacts",
      CASE WHEN has_schema_privilege(to_regnamespace('v2'),'USAGE')
        THEN has_table_privilege(to_regclass('v2.client_applications'),'SELECT') END AS applications,
      CASE WHEN has_schema_privilege(to_regnamespace('v2'),'USAGE')
        THEN has_table_privilege(to_regclass('v2.client_assignments'),'SELECT') END AS assignments,
      to_regclass('public.iam_memberships') IS NOT NULL AND to_regclass('public.iam_active') IS NOT NULL AS iam,
      to_regclass('public.iam_memberships') IS NULL AND to_regclass('public.iam_active') IS NULL AS legacy,
      to_regclass('public.iam_retired_phones') IS NOT NULL AS retired,
      to_regclass('public.iam_identity_cases') IS NOT NULL AS cases,
      EXISTS(SELECT FROM pg_attribute WHERE attrelid=to_regclass('public.analytics_actions')
        AND attname='manager' AND NOT attisdropped AND has_column_privilege(attrelid,attnum,'SELECT')) AS owners,
      EXISTS(SELECT FROM pg_attribute WHERE attrelid='public.users'::regclass
        AND attname='home_closed_at' AND NOT attisdropped) AS closed,
      EXISTS(SELECT FROM pg_attribute WHERE attrelid='public.users'::regclass
        AND attname='breeds' AND NOT attisdropped AND has_column_privilege(attrelid,attnum,'SELECT')) AS breeds,
      CASE WHEN has_schema_privilege(to_regnamespace('v2'),'USAGE')
        THEN EXISTS(SELECT FROM pg_attribute WHERE attrelid=to_regclass('v2.client_applications')
          AND attname='kennel_breeds' AND NOT attisdropped) END AS mapped_breeds,
      (SELECT count(*)::int FROM public.archive_exclusions) AS excluded`);
    if(!mode)throw Error('Missing database result');
    if(mode.ro!=='on'||mode.isolation!=='repeatable read')throw Error('source_mode');
    const orders: Row[]=[],customers: Client[]=[],managers: Manager[]=[],contacts=new Map<string,Contact>(),blockedRefs=new Set<string>(),blockedPhones=new Set<string>();
    const siteRefs=new Set<string>();
    await scan(db,blocked,(r: Row)=>{
      if(!uuid.test(r.ref))return;
      blockedRefs.add(r.ref);
      if(r.order_id!=null&&guid(r.ref))siteRefs.add(r.ref);
    });
    await scan(db,staff,(r: Row)=>managers.push({id:r.id,name:clean(r.name),ref:r.ref,...(r.revision!=null&&{revision:Number(r.revision)})}));
    const owners=mode.owners?new Map<string,{id:number;admin:boolean}>():null,unassigned=new Set<string>(),stopped=new Set<string>();
    const people={customers,contacts,blockedPhones,owners,unassigned,stopped};
    await scan(db,policies(mode),(r: Row)=>{
      if(r.subject){
        if(r.stopped)stopped.add(r.subject);
        else if(r.manager!=null)owners?.set(r.subject,{id:r.manager,admin:r.admin});
        else unassigned.add(r.subject);
        return;
      }
      const n=normalize(r.phone);if(n)blockedPhones.add(n);
    });
    await scan(db,directory,(r: Row)=>{
      if(normalize(r.phone)!==r.phone||blockedPhones.has(r.phone))return;
      contacts.set(r.phone,{id:r.id,phone:r.phone,name:clean(r.name),kennel:clean(r.kennel),
        city:clean(r.city),street:'',disposition:r.disposition,suspect:r.suspect});
    });
    await scan(db,profiles(mode),(r: Row)=>{
      const phone=normalize(r.phone);
      if(!phone||blockedPhones.has(phone)||r.cid!=null&&(!r.guest||contacts.get(phone)?.id!==r.cid))return;
      const verified=r.guest?[]:(r.verified||[]).filter((n: string)=>normalize(n)===n&&!blockedPhones.has(n));
      const canApprove=(mode.iam||mode.legacy)&&!r.guest&&!r.has_approved&&(['pending','clarify'].includes(r.membership)||
        !r.applied&&r.registered_iam);
      // Match liveAccess's immutable applicant version, including the
      // membership revision. A fresh decision voids the old approval.
      const decision=r.applied?[r.kind,r.membership,r.revision,r.active_epoch].join('/'):'new';
      const legacy=(mode.iam||mode.legacy)&&!r.guest&&!r.applied&&!r.registered_iam;
      customers.push({id:r.id,phone,...!r.guest&&breederFields(r),name:clean(r.name),kennel:clean(r.kennel),city:clean(r.city),
        guest:r.guest,contactId:r.cid,verified,role:legacy?legacyBuyerRole(r.kind):r.kind,
        ...(legacy&&!r.kind&&{legacyFallback:true,roleConflict:!!r.mixed}),
        ...(canApprove&&{applicationVersion:['v1',r.id,r.epoch,r.staff_epoch,'applicant',decision].join('/')}),
        staffOnly:!!r.guest&&!r.applied&&!r.registered_iam,
        epoch:r.epoch,membership:r.membership,approved:!r.guest&&r.membership==='approved',
        blocked:r.guest||!!(r.applied||r.registered_iam)&&r.membership!=='approved'});
    });
    if(mode.applications||mode.desk){
      const positions=new Map(customers.map((c,i)=>[c.id,i]));
      if(mode.desk)await scan(db,`SELECT id,phone,kind,name,city,kennel,manager FROM v2.desk_clients c
        WHERE ${trials.eligible('c.id')} AND NOT EXISTS(SELECT FROM public.users u WHERE u.id=c.id)`,(r: Row)=>clientAdded(people,r,positions));
      if(mode.applications)await scan(db,`SELECT user_id,phone,kind,epoch,identity_version,name,city,
        coalesce((SELECT nullif(trim(c.kennel),'') FROM v2.client_accounts c
          WHERE c.id=a.user_id AND c.epoch=a.epoch AND c.phone=a.phone AND c.kind=a.kind
            AND a.identity_version='signup/'||c.id||'/'||c.epoch),a.kennel,'') AS kennel,status,reviewer_id,
        manager,subject,match_subject,verified_at,reviewer,a.breeds${mode.mapped_breeds?',a.kennel_breeds':''} FROM v2.client_applications a
        WHERE user_id IS NOT NULL AND status='approved' AND ${trials.eligible('a.user_id')} AND (identity_version NOT LIKE 'signup/%' OR EXISTS(
          SELECT FROM v2.client_accounts c WHERE c.id=a.user_id AND c.epoch=a.epoch AND c.phone=a.phone AND c.kind=a.kind))
        ORDER BY decided_at DESC`,(r: Row)=>applicationApproved(people,r,positions));
      if(mode.assignments)await scan(db,'SELECT subject,manager FROM v2.client_assignments',(r: Row)=>{
        if(!stopped.has(r.subject))owners?.set(r.subject,{id:r.manager,admin:false});
      });
    }
    // Product names and UUIDs repeat over many years. Reuse strings within
    // this generation, with no cross-snapshot cache of products or contacts.
    const values=new Map<string,string>();
    function intern(value: unknown){
      const s=text(value);
      if(!values.has(s))values.set(s,s);
      return values.get(s)!;
    }
    function line(l: Row){
      return {ref:intern(l.ref),packRef:intern(l.packRef),variantRef:intern(l.variantRef),
        name:intern(l.name),sku:intern(l.sku),qty:numeric(l.qty),pack:numeric(l.pack),
        price:numeric(l.price),amount:numeric(l.amount),vatTotal:numeric(l.vatTotal),
        manual:numeric(l.manual),auto:numeric(l.auto),cancelled:l.cancelled==='true'};
    }
    await scan(db,archive(mode.archiveFacts),(r: Row)=>{
      if(blockedRefs.has(r.ref))return;
      const owner=buyerPhones(r,contacts);
      if(r.phones.length&&!owner.phones.length){blockedRefs.add(r.ref);return}
      const contact=contacts.get(owner.primary);
      const savedCity=clean(r.city),savedStreet=clean(r.street);
      if(contact&&savedCity&&savedStreet&&!contact.street&&(!contact.city||contact.city===savedCity)){
        contact.city=savedCity;contact.street=savedStreet;
      }
      const details={...(r.receive&&{method:r.receive}),...(r.receipt_day&&{date:r.receipt_day}),
        ...(r.payment&&{paymentLabel:clean(r.payment)})};
      const eligible=contact&&!owner.shared&&!r.recipient_only&&r.receive!=='pickup';
      // Empty projected fields are a deliberate rejection. A legacy book
      // entry can only substitute when there is no projection for this order.
      const projected=r.destination_city!=null;
      const city=eligible?(projected?clean(r.destination_city):savedCity):'';
      const street=eligible?(projected?clean(r.destination_street):savedStreet):'';
      orders.push({id:r.id,ref:r.ref,num:text(r.num),date:r.date,posted:r.posted,status:intern(r.status),
        total:numeric(r.total),currency:intern(r.currency),...owner,name:clean(r.name),kennel:clean(r.kennel),
        city,street,details,...(r.ship_day&&{shipDate:r.ship_day}),warehouse:uuid.test(r.warehouse)?'':intern(warehouseLabel(r.warehouse)),
        managerRef:null,managerId:null,manager:'',lines:(r.lines||[]).map(line),payment:payment(r)});
    });
    return {orders,...people,contacts:[...contacts.values()],managers,siteRefs,blockedRefs,excludedCount:mode.excluded};
  });
}
export type SourceReport = Awaited<ReturnType<typeof readHistory>>;
export type HistorySource = {readHistory: typeof readHistory; recipientOnly: typeof recipientOnly; clientAdded: typeof clientAdded; applicationApproved: typeof applicationApproved};
module.exports={readHistory,recipientOnly,clientAdded,applicationApproved};
