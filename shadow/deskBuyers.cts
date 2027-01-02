'use strict';
const trials:import('./disabledTrials.cts').Module=require('./disabledTrials.cts');
import type { Row, Db, Connect } from './serverTypes.cts';

// Search, policy and address checks share a snapshot. Only the independent
// V2 database has a local extension of the imported customer directory.
const {normalize}=require('./access.mts');
const {phoneSearch}=require('./phoneRules.mts');
const {legacyBuyerRole,legacyKindSQL,accountConfirmedSQL}=require('./roles.mts');
const labels=require('../src/services/clientLabels');
const book=require('../src/services/clientAddresses');
const {ADDR_FIELDS}=require('../src/checkoutFields');
const {addressParts:parts,addressKey,uniqueAddresses,readAddressLabel,seed}=require('./shopAddresses.mts');
const {alternateBuyer}=require('../src/department');
const {activeStatusSql}=require('../src/services/archiveStatus');
const clean=(v: string)=>typeof v==='string'?v.trim():'';
const valid=(s: Row | string,re: Row)=>typeof s==='string'&&re.test(s)&&Number(s.slice(1))<=2147483647;
const subjectOK=(s: string)=>valid(s,/^[uc][1-9]\d{0,9}$/);
const latest=`WITH latest AS (
  SELECT DISTINCT ON(subject) subject,manager,result FROM public.analytics_actions ORDER BY subject,id DESC
)`;
// Only the static SQL fragments of the storefront are inlined. All search
// terms, numbers and subjects remain separate parameters.
const qualify=(sql: string)=>sql.replace(/\b(FROM|JOIN) (users|orders|analytics_actions|archive_contacts|verified_phones|archive_contact_addresses|archive_orders|ut_orders|user_addresses|kennel_sites)\b/g,'$1 public.$2');
const addressesDB=(db: Db)=>({query:(sql: string,params: unknown[])=>db.query(qualify(sql),params)});

// A linked guest and the corresponding archive contact share exactly one
// canonical subject. A matching name, phone or delivery recipient is never
// sufficient to establish that link.
const directory=(intake: boolean)=>`${latest}, ${qualify(labels.buyers)}, imported AS (
  SELECT b.*,coalesce(b.uid,g.id) AS profile
  FROM buyers b LEFT JOIN public.users g ON g.desk_contact_id=b.cid
  LEFT JOIN latest a ON a.subject=b.subject
  LEFT JOIN latest guest ON guest.subject='u'||g.id
  WHERE a.result IS DISTINCT FROM 'stop' AND guest.result IS DISTINCT FROM 'stop'
    AND (g.id IS NULL OR (g.desk_guest AND g.role='breeder' AND NOT g.is_admin AND g.phone IN (b.phone,substr(b.phone,2))))
    AND (b.cid IS NULL OR g.id IS NOT NULL OR (
      NOT EXISTS(SELECT FROM public.users p WHERE p.phone IN (b.phone,substr(b.phone,2)))
      AND NOT EXISTS(SELECT FROM public.verified_phones v WHERE v.phone=b.phone)))
)${intake?`, activated AS (
  SELECT c.*,a.match_subject FROM v2.client_accounts c JOIN v2.client_applications a
    ON a.user_id=c.id AND a.phone=c.phone AND a.epoch=c.epoch AND a.kind=c.kind
    AND a.identity_version='signup/'||c.id||'/'||c.epoch AND a.status='approved'
    AND ${accountConfirmedSQL} AND a.subject='u'||c.id AND ${trials.eligible('c.id')}
)`:''}, active AS (
  SELECT b.subject,b.phone,b.guest,b.site_titles,b.profile,b.cid,b.uid,false AS local,
    ${intake?`coalesce(a.name,b.name) AS name,coalesce(a.city,b.city) AS city,
    coalesce(nullif(trim(b.kennel),''),a.kennel,'') AS kennel,a.kind AS local_kind
  FROM imported b LEFT JOIN public.users u ON NOT b.guest AND u.id=b.profile
  LEFT JOIN LATERAL (SELECT name,city,kennel,kind FROM v2.client_applications
    WHERE user_id=u.id AND phone=b.phone AND epoch=u.access_epoch AND status='approved'
    ORDER BY decided_at DESC LIMIT 1) a ON true
  WHERE NOT EXISTS(SELECT FROM activated x WHERE x.id=b.profile OR x.match_subject=b.subject)
  UNION ALL SELECT 'u'||c.id,c.phone,false,NULL,c.id,
      CASE WHEN c.match_subject LIKE 'c%' THEN substr(c.match_subject,2)::int
        WHEN c.match_subject='u'||c.id THEN (SELECT i.cid FROM imported i WHERE i.profile=c.id AND i.phone=c.phone AND i.guest)
      END,c.id,false,c.name,c.city,c.kennel,c.kind
    FROM activated c LEFT JOIN latest l ON l.subject='u'||c.id
    WHERE l.result IS DISTINCT FROM 'stop'
  UNION ALL SELECT 'u'||c.id,c.phone,true,NULL,c.id,NULL,c.id,true,c.name,c.city,c.kennel,c.kind
    FROM v2.desk_clients c LEFT JOIN latest l ON l.subject='u'||c.id
    WHERE l.result IS DISTINCT FROM 'stop' AND ${trials.eligible('c.id')}
      AND NOT EXISTS(SELECT FROM activated x WHERE x.id=c.id)
      AND NOT EXISTS(SELECT FROM public.users u WHERE u.id=c.id OR u.phone IN (c.phone,substr(c.phone,2)))
      AND NOT EXISTS(SELECT FROM public.verified_phones v WHERE v.phone=c.phone)
      AND NOT EXISTS(SELECT FROM public.archive_contacts a WHERE a.phone=c.phone)`:
    'b.name,b.city,b.kennel,NULL::text AS local_kind FROM imported b'}
)`;
const buyerFields=`b.subject,b.name,b.phone,b.city,b.guest,b.kennel,b.site_titles,b.profile,b.local,
  CASE WHEN NOT b.guest AND b.cid IS NOT NULL AND EXISTS(
    SELECT FROM imported i JOIN public.archive_contacts c ON c.id=i.cid
    WHERE i.cid=b.cid AND i.phone=b.phone AND (i.profile IS NULL OR i.profile=b.profile) AND NOT c.suspect
  ) THEN 'c'||b.cid END AS address_contact,
  EXISTS(SELECT FROM public.orders o WHERE o.user_id=b.profile) AS has_orders,
  coalesce(b.local_kind,CASE WHEN b.guest THEN
    (SELECT o.details->>'kind' FROM public.orders o WHERE o.user_id=b.profile ORDER BY o.id DESC LIMIT 1)
    ELSE (SELECT ${legacyKindSQL} FROM public.orders WHERE user_id=b.profile AND details->>'kind' IN ('owner','breeder')) END) AS kind`;
// SQL fallback for a fresh order not yet in the staff snapshot. Mirror the
// document namespace only for numeric keys, retaining custom prefixes as-is.
const documentNo=(column: string)=>`regexp_replace(${labels.fold('trim('+column+')')},'^((00)?ут-)?0*([0-9]+)$','\\3')`;
const siteNumber=`SELECT DISTINCT o.user_id FROM public.orders o
  LEFT JOIN public.ut_orders t ON t.order_id=o.id
  WHERE CASE WHEN $3 THEN o.id::text=$1 AND ${documentNo("t.job->>'number'")}=$2
    ELSE o.id::text=$1 OR ${documentNo("t.job->>'number'")}=$2 END LIMIT 20`;
const bySubject=` SELECT ${buyerFields} FROM active b
  WHERE b.subject=$1 OR 'u'||b.profile=$1 LIMIT 2`;
const searchText=labels.fold("concat_ws(' ',b.name,b.kennel,b.city,array_to_string(b.site_titles,'; '))");
const byQuery=`
  SELECT ${buyerFields} FROM active b
  WHERE CASE
    WHEN cardinality($1::int[])>0 THEN b.profile=ANY($1::int[])
    WHEN $2::text IS NOT NULL THEN b.phone=$2 OR b.subject=${qualify(alternateBuyer('$2'))}
    WHEN $3::text IS NOT NULL THEN strpos(b.phone,$3)>0 OR starts_with(ltrim(b.phone,'+'),$5::text)
    ELSE NOT EXISTS(SELECT FROM unnest($4::text[]) word WHERE strpos(${searchText},word)=0) END
  ORDER BY nullif(b.name,''),b.subject LIMIT 20`;
const phoneInUse=`SELECT EXISTS(SELECT FROM public.users WHERE phone IN ($1,substr($1,2))
  UNION ALL SELECT FROM public.verified_phones WHERE phone=$1
  UNION ALL SELECT FROM public.archive_contacts WHERE phone=$1) AS used`;
async function phoneUsed(db: Db,phone: string,intake: boolean){
  if((await db.query(phoneInUse,[phone])).rows[0]!.used)return true;
  if(!intake)return false;
  const {rows:[mode]}=await db.query(`SELECT to_regclass('public.iam_retired_phones') IS NOT NULL AS retired,
    to_regclass('public.iam_identity_cases') IS NOT NULL AS cases`);
  if(!mode)throw Error('Missing database result');
  return (await db.query(`SELECT EXISTS(SELECT FROM v2.desk_clients WHERE phone=$1
    UNION ALL SELECT FROM v2.client_applications WHERE phone=$1 AND status='approved'
    ${mode.retired?'UNION ALL SELECT FROM public.iam_retired_phones WHERE phone=$1':''}
    ${mode.cases?'UNION ALL SELECT FROM public.iam_identity_cases WHERE decision IS NULL AND (phone=$1 OR old_phone=$1)':''}) AS used`,[phone])).rows[0]!.used;
}
const primary=`CASE WHEN a.group_id IS NULL AND cardinality(a.phones)=1 THEN a.phones[1] ELSE
  (SELECT min(n) FROM unnest(a.phones) n WHERE g.roles->>n='primary' HAVING count(*)=1) END`;
// Include archive orders only for their primary buyer. A document already
// linked to a site order is handled by that order's actual user_id.
const archiveRows=`FROM public.archive_orders a LEFT JOIN public.archive_groups g ON g.id=a.group_id
  JOIN public.archive_contacts c ON c.phone=${primary}
  LEFT JOIN public.verified_phones v ON v.phone=c.phone AND c.disposition='customer'
  LEFT JOIN latest l ON l.subject='c'||c.id
  LEFT JOIN latest u ON u.subject='u'||v.uid
  WHERE ${labels.contactOK} AND l.result IS DISTINCT FROM 'stop' AND u.result IS DISTINCT FROM 'stop'
    AND (v.uid IS NULL OR NOT EXISTS(
      SELECT FROM public.users p WHERE p.phone IN (v.phone,substr(v.phone,2)) AND p.id<>v.uid
        AND p.desk_contact_id IS DISTINCT FROM c.id))
    AND a.posted AND a.total>0 AND ${activeStatusSql('a.status')} AND NOT (a.data ? 'redacted')
    AND NOT coalesce((a.data->'service') ? c.phone,false)
    AND NOT EXISTS(SELECT FROM public.ut_orders ut WHERE lower(ut.job->>'ref')=a.ref::text)
    AND EXISTS(SELECT FROM jsonb_array_elements(a.data->'lines') item
      WHERE item->>'cancelled' IS DISTINCT FROM 'true' AND (item->>'qty')::numeric>0)`;
const owner=`AND ('c'||c.id=$1 OR 'u'||v.uid=$1)`;
const byArchiveNumber=`, matched AS (
  SELECT c.id,v.uid ${archiveRows} AND ${documentNo('a.num')}=$1
) SELECT ${buyerFields} FROM active b
  WHERE EXISTS(SELECT FROM matched m WHERE b.cid=m.id OR b.uid=m.uid)
  ORDER BY b.subject LIMIT 20`;
const heads=`${latest} SELECT a.id,a.num,to_char(a.ordered AT TIME ZONE 'Europe/Moscow','DD.MM.YYYY') AS day
  ${archiveRows} ${owner} ORDER BY a.ordered DESC,a.id DESC`;
const archiveOrder=`${latest} SELECT a.num,a.data->'lines' AS items
  ${archiveRows} ${owner} AND a.id=$2`;

function profile(row: Row,archiveService: Row){
  const phone=normalize(row.phone),name=clean(row.name);
  if(!phone||!subjectOK(row.subject))return null;
  const guest=!!row.guest,index=archiveService?.current();
  const contact=guest&&row.profile==null&&require('./clients.cts').returning(index,row.subject,phone);
  const pending=guest&&!row.local&&!row.has_orders&&!contact;
  if(!pending&&!contact&&(!Number.isSafeInteger(row.profile)||row.profile<1))return null;
  const profile=row.profile&&index?.users?.get(row.profile);
  const kind=legacyBuyerRole(profile?.phone===phone&&profile.role?profile.role:row.kind);
  const card=labels.display({subject:row.subject,name,phone,city:row.city,guest,kind,
    kennel:row.kennel,site_titles:row.site_titles,...(pending&&{pending:true}),
    ...(row.profile&&row.subject.startsWith('c')&&{profileSubject:'u'+row.profile})});
  const buyer={name,phone,city:row.city,kind} as Row;
  if(contact)Object.assign(buyer,{id:null,contactId:contact.contactId});
  else if(row.profile)buyer.id=row.profile;
  if(row.local)buyer.deskCreated=true;
  // Keep the legacy subject private to this lookup. Both the current
  // directory and the history index must confirm the same c… → u… pair.
  const linked=row.address_contact&&index?.contactAccount?.(phone);
  const matches=linked&&linked.id===buyer.id&&linked.matchedContact===row.address_contact;
  const original=profile?.convertedGuest&&profile.phone===phone&&profile.contactId&&
    'c'+profile.contactId===row.address_contact;
  const addressContact:string|undefined=matches||original?row.address_contact:undefined;
  return {card,buyer,addressContact};
}
async function select(db: Db,subject: string,archiveService: Row,prefix: string){
  if(!subjectOK(subject))return null;
  const {rows}=await db.query(prefix+bySubject,[subject]);
  return rows.length===1?profile(rows[0]!,archiveService):null;
}

const dayKey=(a: Row)=>a.day?.split('.').reverse().join('')||'';

// For self-service V1 orders the storefront's current book remains
// authoritative. Its five exact fields can unlock the code on that delivery,
// never a deleted address. Guests and orders placed by staff had no book.
const exactAddress=(addr: string)=>parts.map((k: Row)=>`b.${k}=coalesce(${addr}->>'${k}','')`).join(' AND ');
const ownBook=`o.details->>'method'='courier' AND EXISTS (
  SELECT FROM jsonb_to_recordset($2::jsonb) b(${parts.map((k: Row)=>k+' text').join(',')})
  WHERE ${exactAddress("o.details->'addr'")})`;
const goodStatus="o.status IN ('new','confirmed','shipped','delivered')";
const deliveryFields=ADDR_FIELDS.map(([k]: [string, ...unknown[]])=>`coalesce(trim(a->>'${k}'),'') AS ${k}`).join(',');
const validAddress=ADDR_FIELDS.map(([k,,max]: [string, string, number])=>`(coalesce(jsonb_typeof(a->'${k}'),'null') IN ('null','string','number')
  AND length(coalesce(a->>'${k}',''))<=${max})`).join(' AND ');
function deliveries(present: Row,scope: string){
  const personal=scope==='personal';
  const origin=personal?'o.created_by IS NULL':
    `o.created_by IS NOT NULL OR p.guest${scope==='desk'?' OR ('+ownBook+')':''}`;
  const v2=present?`UNION ALL
    SELECT p.*,o.id,o.created_at,o.details,false AS own,o.channel='desk' AS desk_order
    FROM selected p JOIN v2.orders o ON (o.user_id=p.uid${personal?'':`
      OR p.uid IS NULL AND p.guest AND o.user_id IS NULL AND o.details->>'buyerSubject'=p.subject`})
    WHERE ${goodStatus}${personal?" AND o.channel='shop'":''}`:'';
  return `history AS (
    SELECT p.*,o.id,o.created_at,o.details AS d,(o.created_by IS NULL AND NOT p.guest) AS own,false AS desk_order
    FROM selected p JOIN public.orders o ON o.user_id=p.uid
    WHERE ${goodStatus} AND o.cancel_request_id IS NULL AND (${origin})
    ${v2}
  ), ${eligibleDeliveries()}`;
}

// The one-time customer import and interactive lookups enforce the same
// recipient and phone checks, including orders placed by a member of staff.
function eligibleDeliveries(){
  return `deliveries AS (
    SELECT *,CASE d->>'method' WHEN 'courier' THEN d->'addr' WHEN 'delivery' THEN d END AS a
    FROM history
    WHERE coalesce(d->>'for_other','false')='false' AND coalesce(d->>'recipientOther','false')='false'
      AND coalesce(d->>'recipientScope','buyer')='buyer'
      AND coalesce(d->>'buyerSubject',subject) IN (subject,'u'||uid)
      AND coalesce((SELECT bool_and(regexp_replace(n,'[[:space:]().-]','','g')
          IN (phone,substr(phone,2),right(phone,10),'8'||right(phone,10)))
        FROM unnest(ARRAY[d->>'phone',d->>'buyer_phone',d->>'recipientPhone',d#>>'{buyer,phone}']) n
        WHERE trim(n)<>''),own)
  ), eligible AS (
    SELECT * FROM deliveries
    WHERE trim(a->>'city')<>'' AND trim(a->>'street')<>'' AND ${validAddress}
  )`;
}
type Selection = NonNullable<ReturnType<typeof profile>>;
function addressSubjects({card,addressContact}:Selection):string[]{
  return addressContact?[card.subject,addressContact]:[card.subject];
}
async function orderAddresses(db: Db,profiles: Selection[],saved?: Row){
  if(!profiles.length)return [];
  const preview=saved===undefined;
  const people=profiles.flatMap(p=>addressSubjects(p).map(subject=>subject===p.card.subject
    ?{subject,uid:p.buyer.id,phone:p.buyer.phone,guest:p.card.guest}
    :{subject,uid:null,phone:p.buyer.phone,guest:true}));
  const {rows:[{present}={}]}=await db.query("SELECT to_regclass('v2.orders') IS NOT NULL AS present");
  // A lookup returns only a presence flag. No codes, comments or order JSON
  // leave Postgres until a single authorized buyer has been selected.
  const fields=preview?'DISTINCT subject':`${deliveryFields},CASE WHEN desk_order THEN d->'addr_label' END AS addr_label,
    to_char(created_at AT TIME ZONE 'Europe/Moscow','DD.MM.YYYY') AS day`;
  const {rows}=await db.query(`WITH selected AS (
    SELECT * FROM jsonb_to_recordset($1::jsonb) p(subject text,uid int,phone text,guest boolean)
  ), ${deliveries(present,preview?'preview':'desk')}
    SELECT ${fields} FROM eligible
    ${preview?'':'ORDER BY created_at DESC,id DESC'}`,preview?[JSON.stringify(people)]:[JSON.stringify(people),JSON.stringify(saved)]);
  return rows;
}

// An unnamed later delivery can update the door code without erasing a title.
// Only use the selected buyer's already authorized desk orders for this lookup.
function deskAddresses(items: Row[]){
  const names=new Map<string,string>();
  for(const row of items){
    const label=readAddressLabel(row.addr_label);
    if(!label)continue;
    const key=addressKey(row);
    if(!names.has(key))names.set(key,label);
  }
  return uniqueAddresses(items).map(({addr_label,...row}: Row)=>{
    const label=names.get(addressKey(row));
    return label?{...row,addr_label:label}:row;
  });
}

// The imported personal book has only user_id and the five address fields.
// An order may supply a code but can never add a missing or deleted entry.
async function personalAddresses(db: Db,uid: number,phone: string){
  const number=normalize(phone);
  if(!number||!['string','number'].includes(typeof uid)||!subjectOK('u'+uid))return [];
  const {rows:[{present,closed}={}]}=await db.query(`SELECT to_regclass('v2.orders') IS NOT NULL AS present,
    EXISTS(SELECT FROM pg_catalog.pg_attribute WHERE attrelid='public.users'::regclass
      AND attname='home_closed_at' AND NOT attisdropped) AS closed`);
  const {rows}=await db.query(`WITH selected AS (
    SELECT 'u'||id AS subject,id AS uid,phone,desk_guest AS guest FROM public.users
    WHERE id=$1 AND phone=$2 AND role='breeder' AND NOT is_admin AND NOT desk_guest
      AND desk_contact_id IS NULL AND staff_login IS NULL ${closed?'AND home_closed_at IS NULL':''}
  ), ${deliveries(present,'personal')}
    SELECT ${parts.map((k: Row)=>`coalesce(b.${k},'') AS ${k}`).join(',')},coalesce(latest.code,'') AS intercom
    FROM selected p JOIN public.user_addresses b ON b.user_id=p.uid
    LEFT JOIN LATERAL (
      SELECT a->>'intercom' AS code,created_at,id FROM eligible
      WHERE uid=p.uid AND ${exactAddress('a')}
      ORDER BY created_at DESC,id DESC LIMIT 1
    ) latest ON true
    ORDER BY latest.created_at DESC NULLS LAST,latest.id DESC,b.city,b.street,b.flat,b.entrance,b.floor`,[uid,number]);
  return uniqueAddresses(rows);
}
async function cards(db: Db,profiles: Selection[],phone?: string){
  const active=profiles.filter(p=>!p.card.pending);
  const available=await book.available(addressesDB(db),active.flatMap(addressSubjects));
  const hasAddresses=(p:Selection)=>addressSubjects(p).some(subject=>available.has(subject));
  for(const row of await orderAddresses(db,active.filter(p=>!hasAddresses(p))))available.add(row.subject);
  return profiles.map(p=>({...p.card,hasAddresses:hasAddresses(p),
    ...(phone&&phone!==p.card.phone&&{alternatePhone:true})}));
}
function create(source: Connect,archiveService: Row,intake=false){
  const prefix=directory(intake);
  const selectedProfile=(row: Row)=>profile(row,archiveService);
  const lookup=(db: Db,subject: string)=>select(db,subject,archiveService,prefix);
  const profilesFor=async(db: Db,keys: string[])=>{
    if(!keys.length)return [];
    const {rows}=await db.query(`${prefix}
      SELECT ${buyerFields} FROM active b WHERE b.subject=ANY($1::text[]) OR 'u'||b.profile=ANY($1::text[])`,[keys]);
    return rows.map(selectedProfile).filter(p=>p!=null);
  };
  async function clients({q,full,forceOrder,query,ids=[],ctx}: { q: string; full: string; forceOrder: Row; query: Row; ids?: Row[]; ctx: Row }){
    const base=query&&archiveService?.current();
    if(base){
      // Use exactly the same eligible buyers as the staff history, including
      // explicit admin decisions, and re-check the current profile and phone.
      const index=await require('./orderChanges.cts').staffHistory(base,ctx&&{...ctx,includePricing:!!query.pricing});
      const {byNumber}=require('./staffOrder.mts'),directory=require('./clients.cts');
      const hits=new Set(index.visible.filter((e: Row)=>byNumber(e,query)));
      if(hits.size){
        const eligible=directory.directory(index).filter((u: Row)=>u.orders.some((o: Row)=>hits.has(o))).slice(0,20);
        const items=await source(async (db: Db)=>{
          const selected=await profilesFor(db,eligible.map((u: Row)=>u.subject));
          return cards(db,selected.filter(p=>eligible.some((u: Row)=>directory.available(u,p.card))));
        });
        return {items:base===archiveService.current()?items:[],conflict:false};
      }
    }
    return source(async (db: Db)=>{
      const {fragment,prefix:phonePrefix,searchable}=phoneSearch(q);
      let rows: Row[]=[];
      if(query){
        const result=await db.query(siteNumber,[query.site??null,query.doc??null,!!query.pair]);
        ids=[...new Set([...ids,...result.rows.map((row: Row)=>row.user_id)])];
        if(!base&&query.doc&&!query.pair)({rows}=await db.query(prefix+byArchiveNumber,[query.doc]));
      }
      if(ids.length||full||!rows.length&&!forceOrder&&q.length>=2&&(!fragment||searchable)){
        const result=await db.query(prefix+byQuery,[ids,full||null,fragment||null,labels.searchKey(q).split(' '),phonePrefix]);
        rows=[...new Map([...result.rows,...rows].map(row=>[row.subject,row])).values()].slice(0,20);
      }
      const items=await cards(db,rows.map(selectedProfile).filter(p=>p!=null),full);
      const conflict=!!full&&(items.length>0||await phoneUsed(db,full,intake));
      return {items,conflict};
    });
  }
  return {
    clients,
    // Recheck only the visible directory page, in a single snapshot.
    orderCards:(subjects: string[])=>source(async (db: Db)=>{
      const keys=subjects.filter(subjectOK);
      if(!keys.length||keys.length>25)return [];
      return (await profilesFor(db,keys)).map((p: Row)=>p.card);
    }),
    client:(subject: string)=>source(async (db: Db)=>{
      const selected=await lookup(db,subject);
      return selected?(await cards(db,[selected]))[0]:null;
    }),
    resolveBuyer:(subject: string,name: string)=>source(async (db: Db)=>{
      const selected=await lookup(db,subject);
      if(!selected)return null;
      const {card,buyer}=selected;
      if(!buyer.name){
        const entered=clean(name);
        if(!entered||entered.length>120||/\p{Cc}/u.test(entered))return null;
        buyer.name=entered;
      }
      return {subject:card.subject,buyer,...(card.pending&&{pending:true})};
    }),
    addresses:(subject: string,local: (card: Row) => Promise<Row[]>)=>source(async (db: Db)=>{
      const selected=await lookup(db,subject);
      if(!selected||selected.card.pending)return {items:[]};
      const recent=await local?.(selected.card)||[];
      const books=addressesDB(db);
      const saved=await book.list(books,selected.card.subject);
      const orders=await orderAddresses(db,[selected],saved);
      // An archive address cannot unlock a deleted personal V1 entry.
      const archived=selected.addressContact?await book.list(books,selected.addressContact):[];
      const prior=[...orders,...saved,...archived].sort((a,b)=>dayKey(b).localeCompare(dayKey(a)));
      return {items:deskAddresses([...recent,...prior])};
    }),
    personalAddresses:(uid: number,phone: string)=>source((db: Db)=>personalAddresses(db,uid,phone)),
    // The private acceptance check samples the actual address book. A
    // manager's structured delivery does not imply a personal book entry.
    checkPersonal:()=>source(async (db: Db)=>{
      const {rows}=await db.query(`SELECT DISTINCT ON (u.id) u.id,u.phone,b.city,b.street,b.flat,b.entrance,b.floor
        FROM public.users u JOIN public.user_addresses b ON b.user_id=u.id
        WHERE u.role='breeder' AND NOT u.is_admin AND NOT u.desk_guest
          AND u.staff_login IS NULL AND u.desk_contact_id IS NULL
          AND (to_jsonb(u)->>'home_closed_at') IS NULL AND trim(b.street)<>''
        ORDER BY u.id,trim(b.city)<>'' DESC,b.street LIMIT 3`);
      const book={checked:rows.length,loaded:0,matched:0,withCode:0};
      for(const entry of rows){
        const data: Row={};
        seed(data,await personalAddresses(db,entry.id,entry.phone));
        if(data.addresses.length)book.loaded++;
        const found=data.addresses.find((a: Row)=>addressKey(a)===addressKey(entry));
        if(found)book.matched++;
        if(found?.intercom)book.withCode++;
      }
      return book;
    }),
    history:(subject: string)=>source(async (db: Db)=>{
      const selected=await lookup(db,subject);
      if(!selected)return [];
      const {rows}=await db.query(heads,[selected.card.subject]);
      return rows.map((r: Row)=>({ref:'a'+r.id,label:'№ '+r.num,day:r.day}));
    }),
    archive:(ref: string,subject: string)=>source(async (db: Db)=>{
      if(!valid(ref,/^a[1-9]\d{0,9}$/))return null;
      const selected=await lookup(db,subject);
      if(!selected)return null;
      const {rows:[doc]}=await db.query(archiveOrder,[selected.card.subject,ref.slice(1)]);
      if(!Array.isArray(doc?.items))return null;
      const items=doc.items.filter((l: Row)=>l&&!l.cancelled&&l.qty>0)
        .map(({ref,variantRef,packRef,pack,qty}: { ref: string; variantRef: Row; packRef: Row; pack: Row; qty: number })=>({ref,variantRef,packRef,pack,qty}));
      if(!items.length)return null;
      return {client:(await cards(db,[selected]))[0],items,details:{},label:'№ '+doc.num};
    })
  };
}

module.exports={create,uniqueAddresses,deskAddresses,addressKey,phoneUsed,eligibleDeliveries,deliveryFields};
