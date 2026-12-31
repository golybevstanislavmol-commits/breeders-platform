'use strict';

// The caller passes the existing source.readOnly wrapper. A complete generation
// comes from one MVCC snapshot. Nothing here opens a connection or stores a cache.
const {normalize}=require('./access');
const {guid}=require('../src/onec/identity');
const {labels}=require('../src/onec/commentStats');
const {staleSql,status:paymentStatus}=require('../src/utPaymentView');
const warehouseLabel=require('../src/warehouseLabel');

const batch=128;
async function scan(db,sql,consume){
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
const policies=mode=>`WITH latest AS (
    SELECT DISTINCT ON(subject) subject,result,${mode.owners?'manager':'NULL::integer AS manager'}
    FROM public.analytics_actions ORDER BY subject,id DESC
  ), restricted AS (
    SELECT u.id,u.phone,u.desk_contact_id FROM public.users u
    LEFT JOIN latest l ON l.subject='u'||u.id LEFT JOIN latest g ON g.subject='c'||u.desk_contact_id
    WHERE u.is_admin OR u.role<>'breeder' OR u.staff_login IS NOT NULL
      OR l.result='stop' OR g.result='stop' ${mode.closed?'OR u.home_closed_at IS NOT NULL':''}
  ), denied(phone) AS (
  SELECT phone FROM restricted
  UNION ALL SELECT v.phone FROM public.verified_phones v JOIN restricted r ON r.id=v.uid
  UNION ALL SELECT c.phone FROM public.archive_contacts c LEFT JOIN latest l ON l.subject='c'||c.id
    WHERE l.result='stop' OR c.suspect OR c.disposition NOT IN ('customer','pending')
      OR EXISTS(SELECT FROM restricted r WHERE r.desk_contact_id=c.id)
  ${mode.retired?'UNION ALL SELECT phone FROM public.iam_retired_phones':''}
  ${mode.cases?`UNION ALL SELECT phone FROM public.iam_identity_cases WHERE decision IS NULL
    UNION ALL SELECT old_phone FROM public.iam_identity_cases WHERE decision IS NULL`:''}
  )
  SELECT phone,NULL::text AS subject,NULL::integer AS manager,false AS admin FROM denied
  UNION ALL SELECT NULL,l.subject,l.manager,u.is_admin FROM latest l
    LEFT JOIN public.users u ON u.id=l.manager AND NOT u.desk_guest
    WHERE l.manager IS NOT NULL AND l.result IS DISTINCT FROM 'stop'
      AND l.subject ~ '^[uc][1-9][0-9]{0,9}$'`;
const directory=`SELECT id,phone,display_name AS name,city,kennel,disposition,suspect
  FROM public.archive_contacts WHERE NOT suspect AND disposition IN ('customer','pending')`;
// V1's role='breeder' includes owners. Order context is only a hint for a
// preview, never an approval. An empty order history is a valid profile.
const profiles=mode=>`SELECT u.id,u.phone,u.name,u.kennel,u.city,u.desk_guest AS guest,u.desk_contact_id AS cid,
    u.access_epoch AS epoch,u.source='iam' AS registered_iam,v.verified,
    ${mode.iam?`CASE WHEN m.user_id IS NULL THEN k.kind ELSE m.kind END AS kind,
      m.status AS membership,m.user_id IS NOT NULL AS applied`:'k.kind,NULL::text AS membership,false AS applied'}
  FROM public.users u LEFT JOIN (
    SELECT user_id,CASE WHEN count(DISTINCT details->>'kind')=1 THEN min(details->>'kind') END AS kind
    FROM public.orders WHERE details->>'kind' IN ('owner','breeder') GROUP BY user_id
  ) k ON k.user_id=u.id LEFT JOIN (
    SELECT uid,array_agg(phone ORDER BY main DESC,phone) AS verified FROM public.verified_phones GROUP BY uid
  ) v ON v.uid=u.id
  ${mode.iam?`LEFT JOIN (
    SELECT m.user_id,
      CASE WHEN count(*)=1 THEN min(m.kind) ELSE max(a.kind) END AS kind,
      CASE WHEN count(*)=1 THEN min(m.status) ELSE max(m.status) FILTER(WHERE a.kind IS NOT NULL) END AS status
    FROM public.iam_memberships m LEFT JOIN public.iam_active a USING(user_id,kind) GROUP BY m.user_id
  ) m ON m.user_id=u.id`:''}
  WHERE u.role='breeder' AND NOT u.is_admin AND u.staff_login IS NULL
    ${mode.closed?'AND u.home_closed_at IS NULL':''}`;

// A lone delivery contact is a candidate for review, never proof of purchase.
// Match the label AND that same phone in any field, including when the buyer
// is also the recipient. The shared pattern works in JS and PostgreSQL ARE.
const label=re=>re.source.replace(/\$$/,'').replaceAll('[:=–-]','[:=–—-]');
const recipient=label(labels.recipient).replace('контакт при доставке',
  'контакт(?:ное лицо)? (?:при доставке|для доставки|доставки)');
const separator=String.raw`[\s().­‐‑‒–—―−-]*`;
const taggedPhone=String.raw`(?:(${recipient})|(${label(labels.buyer)}))((?:[+]?7|8)?${separator}9(?:${separator}[0-9]){9}(?![0-9]))`;
const marked=new RegExp(taggedPhone,'giu');
function recipientOnly(fields,phone){
  let found=false;
  for(const field of fields)for(const [,recipient,buyer,number] of field.matchAll(marked)){
    if('+7'+number.replace(/\D/g,'').slice(-10)!==phone)continue;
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

// Expose only the address book's extracted city and house for that same
// single-phone order. A changed note invalidates its derived address. Free
// text, unit, access codes, payment links and exchange jobs never leave PG.
const archive=`SELECT a.id,a.ref,a.num,to_char(a.ordered,'YYYY-MM-DD"T"HH24:MI:SS')||'+03:00' AS date,
    a.posted,a.status,a.total::text,a.currency,a.phones,a.group_id,${recipientFlag} AS recipient_only,
    g.phones=a.phones AND g.reviewed_at IS NOT NULL AS reviewed,
    (SELECT jsonb_object_agg(n,g.roles->>n) FROM unnest(a.phones) n
       WHERE g.roles->>n IN ('service','delivery','separate','primary','additional')) AS roles,
    ARRAY(SELECT n FROM unnest(a.phones) n WHERE (a.data->'service') ? n) AS service,
    CASE WHEN jsonb_typeof(a.data->'name')='string' THEN a.data->>'name' END AS name,
    CASE WHEN jsonb_typeof(a.data->'kennel')='string' THEN a.data->>'kennel' END AS kennel,
    CASE WHEN jsonb_typeof(a.data->'warehouse')='string' THEN a.data->>'warehouse' END AS warehouse,
    ac.city,ac.street,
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
  LEFT JOIN public.archive_groups g ON g.id=a.group_id
  LEFT JOIN public.ut_payment_snapshots p ON p.ref=a.ref
  LEFT JOIN public.archive_contacts c ON c.phone=a.phones[1] AND cardinality(a.phones)=1
  LEFT JOIN public.archive_contact_addresses ac ON ac.source_order_id=a.id AND ac.contact_id=c.id
    AND ac.source_hash=md5(jsonb_build_array(a.data->>'address',a.data->>'note',
      a.data->>'delivery',a.data->>'extra')::text)
  WHERE NOT (a.data ? 'redacted') ORDER BY a.ordered DESC,a.id DESC`;

const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const text=value=>typeof value==='string'?value.trim():'';
const clean=value=>/[\p{Cc}<>@]|(?:\d[ ().-]*){9}|телефон|курьер|получатель|домофон|парол|доступ|подъезд|код\s|token|secret|password|www\.|https?:/iu.test(text(value))?'':text(value);
const numeric=v=>/^-?\d+(?:\.\d+)?$/.test(v)&&Math.abs(Number(v))<=Number.MAX_SAFE_INTEGER?Number(v):null;
function payment(row){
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
function buyerPhones(row,contacts){
  const shared=row.group_id!=null||row.phones.length>1;
  const role=n=>row.roles?.[n];
  const phones=row.phones.filter(n=>contacts.has(n)&&!row.service.includes(n)&&
    !['service','delivery','separate'].includes(role(n)));
  // Removing a courier must not turn the other phone into a confirmed buyer.
  const primary=shared?row.phones.filter(n=>role(n)==='primary'):phones;
  const confirmed=!shared?!row.recipient_only:row.reviewed&&row.phones.every(n=>
    ['primary','additional','service','delivery','separate'].includes(role(n)));
  return {shared,phones,primary:confirmed&&primary.length===1&&phones.includes(primary[0])?primary[0]:null};
}

async function readHistory(read){
  return read(async db=>{
    const {rows:[mode]}=await db.query(`SELECT current_setting('transaction_read_only') AS ro,
      current_setting('transaction_isolation') AS isolation,
      to_regclass('public.iam_memberships') IS NOT NULL AND to_regclass('public.iam_active') IS NOT NULL AS iam,
      to_regclass('public.iam_retired_phones') IS NOT NULL AS retired,
      to_regclass('public.iam_identity_cases') IS NOT NULL AS cases,
      EXISTS(SELECT FROM pg_attribute WHERE attrelid=to_regclass('public.analytics_actions')
        AND attname='manager' AND NOT attisdropped AND has_column_privilege(attrelid,attnum,'SELECT')) AS owners,
      EXISTS(SELECT FROM pg_attribute WHERE attrelid='public.users'::regclass
        AND attname='home_closed_at' AND NOT attisdropped) AS closed,
      (SELECT count(*)::int FROM public.archive_exclusions) AS excluded`);
    if(mode.ro!=='on'||mode.isolation!=='repeatable read')throw Error('source_mode');
    const orders=[],customers=[],managers=[],contacts=new Map(),blockedRefs=new Set(),blockedPhones=new Set();
    const siteRefs=new Set();
    await scan(db,blocked,r=>{
      if(!uuid.test(r.ref))return;
      blockedRefs.add(r.ref);
      if(r.order_id!=null&&guid(r.ref))siteRefs.add(r.ref);
    });
    await scan(db,staff,r=>managers.push({id:r.id,name:clean(r.name),ref:r.ref,...(r.revision!=null&&{revision:Number(r.revision)})}));
    const owners=mode.owners?new Map():null;
    await scan(db,policies(mode),r=>{
      if(r.subject){owners?.set(r.subject,{id:r.manager,admin:r.admin});return}
      const n=normalize(r.phone);if(n)blockedPhones.add(n);
    });
    await scan(db,directory,r=>{
      if(normalize(r.phone)!==r.phone||blockedPhones.has(r.phone))return;
      contacts.set(r.phone,{id:r.id,phone:r.phone,name:clean(r.name),kennel:clean(r.kennel),
        city:clean(r.city),street:'',disposition:r.disposition,suspect:r.suspect});
    });
    await scan(db,profiles(mode),r=>{
      const phone=normalize(r.phone);
      if(!phone||blockedPhones.has(phone)||r.cid!=null&&(!r.guest||contacts.get(phone)?.id!==r.cid))return;
      const verified=r.guest?[]:(r.verified||[]).filter(n=>normalize(n)===n&&!blockedPhones.has(n));
      customers.push({id:r.id,phone,name:clean(r.name),kennel:clean(r.kennel),city:clean(r.city),
        guest:r.guest,contactId:r.cid,verified,role:r.kind,
        staffOnly:!!r.guest&&!r.applied&&!r.registered_iam,
        epoch:r.epoch,membership:r.membership,approved:!r.guest&&r.membership==='approved',
        blocked:r.guest||!!(r.applied||r.registered_iam)&&r.membership!=='approved'});
    });
    // Product names and UUIDs repeat over many years. Reuse strings within
    // this generation, with no cross-snapshot cache of products or contacts.
    const values=new Map();
    function intern(value){
      const s=text(value);
      if(!values.has(s))values.set(s,s);
      return values.get(s);
    }
    function line(l){
      return {ref:intern(l.ref),packRef:intern(l.packRef),variantRef:intern(l.variantRef),
        name:intern(l.name),sku:intern(l.sku),qty:numeric(l.qty),pack:numeric(l.pack),
        price:numeric(l.price),amount:numeric(l.amount),vatTotal:numeric(l.vatTotal),
        manual:numeric(l.manual),auto:numeric(l.auto),cancelled:l.cancelled==='true'};
    }
    await scan(db,archive,r=>{
      if(blockedRefs.has(r.ref))return;
      const owner=buyerPhones(r,contacts);
      if(r.phones.length&&!owner.phones.length){blockedRefs.add(r.ref);return}
      const contact=contacts.get(owner.primary);
      const city=clean(r.city),street=clean(r.street);
      if(contact&&city&&street&&!contact.street&&(!contact.city||contact.city===city)){
        contact.city=city;contact.street=street;
      }
      orders.push({id:r.id,ref:r.ref,num:text(r.num),date:r.date,posted:r.posted,status:intern(r.status),
        total:numeric(r.total),currency:intern(r.currency),...owner,name:clean(r.name),kennel:clean(r.kennel),
        city,street,warehouse:uuid.test(r.warehouse)?'':intern(warehouseLabel(r.warehouse)),
        managerRef:null,managerId:null,manager:'',lines:(r.lines||[]).map(line),payment:payment(r)});
    });
    return {orders,customers,contacts:[...contacts.values()],managers,owners,siteRefs,blockedRefs,blockedPhones,excludedCount:mode.excluded};
  });
}
module.exports={readHistory,recipientOnly};
