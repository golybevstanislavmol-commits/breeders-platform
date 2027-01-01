'use strict';
import type {Db} from '../serverTypes.cts';
import type {Schema,StoredNumber} from './types.cts';
import type {Review} from './archiveReview.cts';

type Group = { tag: string; n: number; ids: number[] | null; nums: (string | null)[] | null };
type Bucket = { count: number; ids: number[]; numbers: (string | null)[] };
type Example = { id: number; number: string | null; flags: string[] };
type SampleRow = {id: number; ref: string} & Record<'total' | 'qty' | 'price' | 'amount' | 'paid' | 'due',StoredNumber>;
type Position = 'adjustment' | 'partial' | 'extra';
export type Sample = Example & Record<'totalCents' | 'qty' | 'priceCents' | 'amountCents' | 'paidCents' | 'dueCents',number | null>;
export type Archive = {
  available: boolean; scanned: number; posted: number; settlements: number; at?: string; failed?: boolean;
  matched: Record<string,number>; examples: Record<string,number[]>; numbers: Record<string,(string | null)[]>;
  hints: Record<string,Bucket>; sample: Sample[]; refs?: Map<number,string>; review?: Review;
  positions?: Partial<Record<Position,number> & Record<`ids${Position}`,number[]>>;
};


// Legacy, independently imported 1C documents. The caller supplies the same
// verified READ ONLY transaction and column allow-list as for site orders.
// Do not import the old directory, which also exposes mutating operations.
const names=['archive_orders','archive_groups','archive_contacts','ut_orders','ut_payment_snapshots',
  'order_payment_links','order_payment_pages'];
const tasks=['SKU-01','PAY-04','PAY-05','PAY-06','MSG-01','MSG-02','MSG-04',
  'RET-03','RET-05','RET-07','RET-08'];
const number=/^[0-9]{0,2}УТ-[0-9]{1,9}$/;
const fold=(expr: string)=>`translate(lower(${expr}),
  'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯё','абвгдеежзийклмнопрстуфхцчшщъыьэюяе')`;

function statement(schema: Schema){
  const has=(table: string,fields: string)=>fields.split(' ').every(field=>schema.get(table)?.has(field));
  if(!has('archive_orders','id ref ordered posted status total num phones group_id data')||
    !has('ut_orders','job'))return null;
  // All relation names are constants. Exclude site references even if their
  // only remaining association is a historical payment attempt.
  const refs=["SELECT lower(job->>'ref') AS ref FROM public.ut_orders"];
  if(has('order_payment_links','ut_ref'))refs.push('SELECT lower(ut_ref::text) FROM public.order_payment_links');
  if(has('order_payment_pages','ut_ref'))refs.push('SELECT lower(ut_ref::text) FROM public.order_payment_pages');
  const groups=has('archive_groups','id phones roles reviewed_at')&&
    has('archive_contacts','phone disposition suspect');
  const settlements=has('archive_orders','imported_at')&&
    has('ut_payment_snapshots','ref source_version state stale reason total paid due');
  const roles=groups?`g.reviewed_at IS NOT NULL AND g.phones=a.phones AND
      (SELECT count(*) FILTER (WHERE g.roles->>v.phone='primary')=1 AND
          count(*) FILTER (WHERE g.roles->>v.phone='delivery')=1 AND
          bool_and(coalesce(g.roles->>v.phone IN ('primary','delivery','additional','service'),false))
       FROM unnest(a.phones) AS v(phone) JOIN public.archive_contacts c ON c.phone=v.phone
       WHERE NOT (coalesce(a.data->'service','[]'::jsonb) ? v.phone)
         AND c.disposition IN ('customer','pending') AND NOT c.suspect)`:'false';
  // A settlement is a cumulative position, never proof of a charge, a new
  // attempt or a refund. Match exactly the revision in paymentSchedule.js.
  const balance=settlements?`CASE WHEN p.stale=false AND p.reason IS NULL AND
      p.source_version=concat_ws(':','a',extract(epoch FROM a.imported_at),a.status,a.total) AND
      p.total=a.total*100 AND p.total>0 AND p.paid>=0 AND p.paid+p.due=p.total AND
      p.state=CASE WHEN p.paid=0 THEN 'unpaid' WHEN p.due=0 THEN 'paid' WHEN p.due<0 THEN 'extra' ELSE 'partial' END
      THEN p.state END`:'NULL::text';
  // Project aggregate counts plus at most three recent examples per group.
  // Names, contacts and free text never cross the connection. Only
  // selected document references are needed in memory for a bounded GET.
  // Bound text matching and avoid expanding whole merchandise arrays.
  const summary=`SELECT tag, count(*)::int AS n,
    (array_agg(id ORDER BY ordered DESC,id DESC) FILTER (WHERE sample))[1:48] AS ids,
    (array_agg(num ORDER BY ordered DESC,id DESC) FILTER (WHERE sample))[1:48] AS nums
    FROM (
      WITH site AS MATERIALIZED (${refs.join(' UNION ALL ')}),
      docs AS MATERIALIZED (
        SELECT a.id,a.ordered,a.posted,
          CASE WHEN a.num ~ '^[0-9]{0,2}УТ-[0-9]{1,9}$' THEN a.num END AS num,
          a.posted AND a.total>0 AND ${fold('a.status')} !~ 'отмен|отказ|аннулир' AS active,
          ${roles} AS reviewed,cardinality(a.phones)>1 AS multiple,
          ${balance} AS balance,
          ${settlements?`p.stale=false AND p.state='review' AND p.reason IN ('adjustments','reversed')
             AND p.source_version=concat_ws(':','a',extract(epoch FROM a.imported_at),a.status,a.total)`:'false'} AS adjustment,
          ${fold("left(concat_ws(' ',a.data->>'note',a.data->>'delivery',a.data->>'extra'),1600)")} AS note,
          jsonb_path_exists(a.data,'$.lines[*] ? (@.price > 0 && @.pack > 0 && @.cancelled == false)') AS priced,
          jsonb_path_exists(a.data,'$.lines[*] ? (@.cancelled == true)') AS cancelled_line
        FROM public.archive_orders a
        ${groups?'LEFT JOIN public.archive_groups g ON g.id=a.group_id':''}
        ${settlements?'LEFT JOIN public.ut_payment_snapshots p ON p.ref=a.ref':''}
        WHERE NOT (a.data ? 'redacted') AND NOT EXISTS (SELECT 1 FROM site WHERE site.ref=a.ref::text)
      )
      SELECT d.id,d.ordered,d.num,f.tag,f.sample FROM docs d CROSS JOIN LATERAL (VALUES
        ('scanned',true,false),('posted',posted,false),('settlements',posted AND balance IS NOT NULL,false),
        ('adjustment',posted AND adjustment,true),
        ('partial',posted AND balance='partial',true),('extra',posted AND balance='extra',true),
        ('ordinary',active,true),('roles',active AND reviewed,true),
        ('SKU-01',active AND priced,true),
        ('PAY-04',posted AND (balance='partial' OR note LIKE '%доплат%'),true),
        ('PAY-05',posted AND note ~ '(истек|истеч|продл|просроч).{0,28}(ссылк|оплат)|(ссылк|оплат).{0,28}(истек|истеч|продл|просроч)',true),
        ('PAY-06',posted AND (balance='extra' OR note ~ 'переплат|двойн.{0,12}оплат|оплачен.{0,12}дважды'),true),
        ('MSG-01',posted AND note ~ 'отписк|согласи.{0,20}(рассыл|уведом)|не присылать',true),
        ('MSG-02',posted AND note ~ 'повтор.{0,16}(смс|сообщен|письм)|(смс|сообщен|письм).{0,20}(ошибк|не дошл|не пришл)',true),
        ('MSG-04',active AND multiple AND NOT coalesce(reviewed,false),true),
        ('RET-03',posted AND (cancelled_line OR note ~ 'возврат|недостач|недовоз'),true),
        ('RET-05',posted AND note LIKE '%возврат%' AND note ~ '(^|[^а-я])(акт[а-я]?[^а-я]|корректир).{0,22}возврат|возврат.{0,22}[^а-я](акт[а-я]?([^а-я]|$)|корректир)',true),
        ('RET-07',posted AND note ~ 'возврат.{0,22}(средств|денег|сумм)|вернуть.{0,22}(деньги|средства)',true),
        ('RET-08',posted AND note LIKE '%возврат%' AND note ~ '(^|[^а-я])(спор|претензи|балл).{0,22}возврат|возврат.{0,22}[^а-я](спор|претензи|балл)',true)
      ) f(tag,hit,sample) WHERE f.hit
    ) candidates GROUP BY tag`;
  // The same snapshot guarantees a sampled id cannot be rebound between reads.
  // Use one non-cancelled merchandise line, never copy the JSON document.
  const sample=`SELECT a.id,a.ref,round(a.total*100)::bigint AS total,
      CASE WHEN (x.line->>'pack') ~ '^[0-9]{1,8}([.]0+)?$' THEN (x.line->>'pack')::numeric::int END AS qty,
      CASE WHEN (x.line->>'price') ~ '^[0-9]{1,12}([.][0-9]{1,2}0*)?$'
        THEN ((x.line->>'price')::numeric*100)::bigint END AS price,
      CASE WHEN (x.line->>'amount') ~ '^[0-9]{1,12}([.][0-9]{1,2}0*)?$'
        THEN ((x.line->>'amount')::numeric*100)::bigint END AS amount,
      ${settlements?`CASE WHEN (${balance}) IS NOT NULL THEN p.paid END AS paid,
        CASE WHEN (${balance}) IS NOT NULL THEN p.due END AS due`:'NULL AS paid,NULL AS due'}
    FROM public.archive_orders a
    ${settlements?'LEFT JOIN public.ut_payment_snapshots p ON p.ref=a.ref':''}
    CROSS JOIN LATERAL (SELECT jsonb_path_query_first(a.data,
      '$.lines[*] ? (@.price > 0 && @.pack > 0 && @.cancelled == false)') AS line) AS x
    WHERE a.id=ANY($1::int[]) AND a.posted AND NOT (a.data ? 'redacted') ORDER BY a.ordered DESC,a.id DESC`;
  return {summary,sample};
}

async function archive(db: Db,schema: Schema){
  const sql=statement(schema);
  const data: Archive={available:!!sql,scanned:0,posted:0,settlements:0,matched:{'MSG-04':0},
    examples:{'MSG-04':[]},numbers:{'MSG-04':[]},hints:{},sample:[]};
  if(!sql)return data;
  const {rows}=await db.query<Group>(sql.summary);
  const byTag=new Map(rows.map(r=>[r.tag,r]));
  function bucket(key: string): Bucket{
    const r=byTag.get(key);
    if(!r)return {count:0,ids:[],numbers:[]};
    if(!Number.isSafeInteger(r.n)||r.n<1)throw Error('archive_count');
    const ids=(r.ids||[]).slice(0,['adjustment','partial','extra'].includes(key)?48:3);
    if(!ids.every(id=>Number.isSafeInteger(id)&&id>0)||ids.length>r.n)throw Error('archive_example');
    return {count:r.n,ids,numbers:ids.map((_,i)=>{
      const s=r.nums?.[i];
      return typeof s==='string'&&number.test(s)?s:null;
    })};
  }
  for(const key of ['scanned','posted','settlements'] as const)data[key]=bucket(key).count;
  const roles=bucket('roles');
  data.matched['MSG-04']=roles.count;
  data.examples['MSG-04']=roles.ids;
  data.numbers['MSG-04']=roles.numbers;
  for(const key of tasks)data.hints[key]=bucket(key);
  if(data.posted>data.scanned||data.settlements>data.posted||roles.count+data.hints['MSG-04']!.count>data.posted||
    tasks.some(key=>data.hints[key]!.count>data.posted))throw Error('archive_count');
  const index=new Map<number,Example>();
  function take(bucket: Bucket,key?: string){
    for(const [i,id] of bucket.ids.entries()){
      if(!index.has(id))index.set(id,{id,number:bucket.numbers[i]!,flags:[]});
      if(key)index.get(id)!.flags.push(key);
    }
  }
  data.positions={};
  for(const kind of ['adjustment','partial','extra'] as const){
    const group=bucket(kind);
    data.positions[kind]=group.count;
    data.positions[`ids${kind}`]=group.ids;
    take(group);
  }
  take(bucket('ordinary'));
  take(roles,'MSG-04');
  for(const key of tasks)take(data.hints[key]!,key);
  if(!index.size)return data;
  const integer=(v: StoredNumber,signed=false)=>{
    if(v==null||v===''||!Number.isSafeInteger(+v)||(!signed&&+v<0))return null;
    return +v;
  };
  const result=await db.query<SampleRow>(sql.sample,[[...index.keys()]]);
  const refs=new Map<number,string>();
  Object.defineProperty(data,'refs',{value:refs});
  for(const row of result.rows){
    if(!index.has(row.id))throw Error('archive_unexpected');
    const totalCents=integer(row.total),paid=integer(row.paid),due=integer(row.due,true);
    const valid=totalCents!==null&&totalCents>0&&paid!==null&&due!==null&&paid+due===totalCents;
    data.sample.push({...index.get(row.id)!,totalCents,qty:integer(row.qty)||null,
      priceCents:integer(row.price),amountCents:integer(row.amount),
      paidCents:valid?paid:null,dueCents:valid?due:null});
    if(typeof row.ref==='string'&&/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(row.ref))refs.set(row.id,row.ref);
    index.delete(row.id);
  }
  if(index.size)throw Error('archive_incomplete');
  return data;
}

module.exports={archive,names};
