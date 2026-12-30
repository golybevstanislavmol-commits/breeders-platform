'use strict';

// These reads run only inside source.readOnly, in the same snapshot for a
// search, contact policy and address check. No directory is persisted in
// Shadow. Keep the source's restricted pg_catalog search_path intact.
const {normalize}=require('./access');
const labels=require('../src/services/clientLabels');
const book=require('../src/services/clientAddresses');
const {alternateBuyer}=require('../src/department');
const {activeStatusSql}=require('../src/services/archiveStatus');
const clean=v=>typeof v==='string'?v.trim():'';
const valid=(s,re)=>typeof s==='string'&&re.test(s)&&Number(s.slice(1))<=2147483647;
const subjectOK=s=>valid(s,/^[uc][1-9]\d{0,9}$/);
const latest=`WITH latest AS (
  SELECT DISTINCT ON(subject) subject,manager,result FROM public.analytics_actions ORDER BY subject,id DESC
)`;
// Only the static SQL fragments of the storefront are inlined. All search
// terms, numbers and subjects remain separate parameters.
const qualify=sql=>sql.replace(/\b(FROM|JOIN) (users|orders|analytics_actions|archive_contacts|verified_phones|archive_contact_addresses|archive_orders|ut_orders|user_addresses|kennel_sites)\b/g,'$1 public.$2');
const addressesDB=db=>({query:(sql,params)=>db.query(qualify(sql),params)});

// A linked guest and the corresponding archive contact share exactly one
// canonical subject. A matching name, phone or delivery recipient is never
// sufficient to establish that link.
const directory=`${latest}, ${qualify(labels.buyers)}, active AS (
  SELECT b.*,coalesce(b.uid,g.id) AS profile
  FROM buyers b LEFT JOIN public.users g ON g.desk_contact_id=b.cid
  LEFT JOIN latest a ON a.subject=b.subject
  LEFT JOIN latest guest ON guest.subject='u'||g.id
  WHERE a.result IS DISTINCT FROM 'stop' AND guest.result IS DISTINCT FROM 'stop'
    AND (g.id IS NULL OR (g.desk_guest AND g.role='breeder' AND NOT g.is_admin))
    AND (b.cid IS NULL OR g.id IS NOT NULL OR (
      NOT EXISTS(SELECT FROM public.users p WHERE p.phone IN (b.phone,substr(b.phone,2)))
      AND NOT EXISTS(SELECT FROM public.verified_phones v WHERE v.phone=b.phone)))
)`;
const buyerFields=`b.subject,b.name,b.phone,b.city,b.guest,b.kennel,b.site_titles,b.profile,
  EXISTS(SELECT FROM public.orders o WHERE o.user_id=b.profile) AS has_orders,
  (SELECT o.details->>'kind' FROM public.orders o WHERE o.user_id=b.profile ORDER BY o.id DESC LIMIT 1) AS kind`;
const siteNumber=`SELECT DISTINCT o.user_id FROM public.orders o
  LEFT JOIN public.ut_orders t ON t.order_id=o.id
  WHERE o.id::text=$1 OR ${labels.fold("trim(t.job->>'number')")}=$1 LIMIT 20`;
const bySubject=`${directory} SELECT ${buyerFields} FROM active b
  WHERE b.subject=$1 OR 'u'||b.profile=$1 LIMIT 2`;
const searchText=labels.fold("concat_ws(' ',b.name,b.kennel,b.city,array_to_string(b.site_titles,'; '))");
const byQuery=`${directory}
  SELECT ${buyerFields} FROM active b
  WHERE CASE
    WHEN cardinality($1::int[])>0 THEN b.profile=ANY($1::int[])
    WHEN $2::text IS NOT NULL THEN b.phone=$2 OR b.subject=${qualify(alternateBuyer('$2'))}
    WHEN $3::text IS NOT NULL THEN strpos(b.phone,$3)>0
    ELSE NOT EXISTS(SELECT FROM unnest($4::text[]) word WHERE strpos(${searchText},word)=0) END
  ORDER BY nullif(b.name,''),b.subject LIMIT 20`;
const phoneInUse=`SELECT EXISTS(SELECT FROM public.users WHERE phone IN ($1,substr($1,2))
  UNION ALL SELECT FROM public.verified_phones WHERE phone=$1
  UNION ALL SELECT FROM public.archive_contacts WHERE phone=$1) AS used`;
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
const byArchiveNumber=`${directory}, matched AS (
  SELECT c.id,v.uid ${archiveRows} AND ${labels.fold('a.num')}=$1
) SELECT ${buyerFields} FROM active b
  WHERE EXISTS(SELECT FROM matched m WHERE b.cid=m.id OR b.uid=m.uid)
  ORDER BY b.subject LIMIT 20`;
const heads=`${latest} SELECT a.id,a.num,to_char(a.ordered,'DD.MM.YYYY') AS day
  ${archiveRows} ${owner} ORDER BY a.ordered DESC,a.id DESC LIMIT 20`;
const archiveOrder=`${latest} SELECT a.num,a.data->'lines' AS items
  ${archiveRows} ${owner} AND a.id=$2`;

function profile(row){
  const phone=normalize(row.phone),name=clean(row.name);
  if(!phone||!subjectOK(row.subject))return null;
  const guest=!!row.guest,pending=guest&&!row.has_orders;
  if(!pending&&(!Number.isSafeInteger(row.profile)||row.profile<1))return null;
  const card=labels.display({subject:row.subject,name,phone,city:row.city,guest,
    kennel:row.kennel,site_titles:row.site_titles,...(pending&&{pending:true}),
    ...(row.profile&&row.subject.startsWith('c')&&{profileSubject:'u'+row.profile})});
  const buyer={name,phone,city:row.city,kind:row.kind==='owner'?'owner':'breeder'};
  if(row.profile)buyer.id=row.profile;
  return {card,buyer};
}
async function select(db,subject){
  if(!subjectOK(subject))return null;
  const {rows}=await db.query(bySubject,[subject]);
  return rows.length===1?profile(rows[0]):null;
}
async function cards(db,profiles,phone){
  const visible=profiles.map(p=>p.card);
  const available=await book.available(addressesDB(db),visible.filter(c=>!c.pending).map(c=>c.subject));
  return visible.map(c=>({...c,hasAddresses:available.has(c.subject),
    ...(phone&&phone!==c.phone&&{alternatePhone:true})}));
}
function create(source){
  return {
    clients:({q,full,forceOrder,number,ids})=>source(async db=>{
      const digits=/^[+()\d\s.-]+$/.test(q)?q.replace(/\D/g,''):'';
      let rows=[];
      // A recently created order may predate the next mirror scan. Match a
      // real order key first, without considering names in delivery fields.
      if(!ids.length&&!full&&/\d/.test(number)&&!/[+()]/.test(number)){
        const result=await db.query(siteNumber,[number]);
        ids=result.rows.map(row=>row.user_id);
      }
      if(ids.length||full||!forceOrder&&q.length>=2&&(!digits||digits.length>=4)){
        ({rows}=await db.query(byQuery,[ids,full||null,digits||null,labels.searchKey(q).split(' ')]));
      }
      if(!ids.length&&!full&&!rows.length&&/\d/.test(number)&&number.length>=4)
        ({rows}=await db.query(byArchiveNumber,[number]));
      const items=await cards(db,rows.map(profile).filter(Boolean),full);
      const conflict=!!full&&(items.length>0||(await db.query(phoneInUse,[full])).rows[0].used);
      return {items,conflict};
    }),
    // Recheck only the visible directory page, in a single snapshot.
    orderCards:subjects=>source(async db=>{
      const keys=subjects.filter(subjectOK);
      if(!keys.length||keys.length>25)return [];
      const {rows}=await db.query(`${directory}
        SELECT ${buyerFields} FROM active b WHERE b.subject=ANY($1::text[]) OR 'u'||b.profile=ANY($1::text[])`,[keys]);
      return rows.map(profile).filter(Boolean).map(p=>p.card);
    }),
    client:subject=>source(async db=>{
      const selected=await select(db,subject);
      return selected?(await cards(db,[selected]))[0]:null;
    }),
    resolveBuyer:(subject,name)=>source(async db=>{
      const selected=await select(db,subject);
      if(!selected)return null;
      const {card,buyer}=selected;
      if(!buyer.name){
        const entered=clean(name);
        if(!entered||entered.length>120||/\p{Cc}/u.test(entered))return null;
        buyer.name=entered;
      }
      return {subject:card.subject,buyer,...(card.pending&&{pending:true})};
    }),
    addresses:subject=>source(async db=>{
      const selected=await select(db,subject);
      if(!selected||selected.card.pending)return {items:[]};
      const items=await book.list(addressesDB(db),selected.card.subject);
      return {items};
    }),
    history:subject=>source(async db=>{
      const selected=await select(db,subject);
      if(!selected)return [];
      const {rows}=await db.query(heads,[selected.card.subject]);
      return rows.map(r=>({ref:'a'+r.id,label:'№ '+r.num,day:r.day}));
    }),
    archive:(ref,subject)=>source(async db=>{
      if(!valid(ref,/^a[1-9]\d{0,9}$/))return null;
      const selected=await select(db,subject);
      if(!selected)return null;
      const {rows:[doc]}=await db.query(archiveOrder,[selected.card.subject,ref.slice(1)]);
      if(!Array.isArray(doc?.items))return null;
      const items=doc.items.filter(l=>l&&!l.cancelled&&l.qty>0)
        .map(({ref,variantRef,packRef,pack,qty})=>({ref,variantRef,packRef,pack,qty}));
      if(!items.length)return null;
      return {client:(await cards(db,[selected]))[0],items,details:{},label:'№ '+doc.num};
    })
  };
}

module.exports={create};
