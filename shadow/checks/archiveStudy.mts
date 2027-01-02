// Only the importer sees free text. No free-form comments, buyer identities,
// phone numbers or addresses can enter logs or API diagnostics.
import {createRequire} from 'node:module';
import {archiveFacts} from '../archiveFacts.mts';
import {review,verify,totals} from './archivePlan.mts';
const require=createRequire(import.meta.url);
const target:import('../v2Database.cts').Module=require('../v2Database.cts');
const source:import('../source.cts').Module=require('../source.cts');
const onec:import('../v2Onec.cts').Module=require('../v2Onec.cts');
const facts:import('../archiveSnapshot.cts').Module=require('../archiveSnapshot.cts');
const {validOnecForm}=require('../../src/paymentMethods.js');
const env=process.env,from=env.V1_COMPARE_URL,to=env.V2_COMPARE_URL;
const history:import('../historySource.cts').HistorySource=require('../historySource.cts');
type Row={ref:string;num:string;ordered:string;total:string;single:boolean;signature:string;
  city?:string;street?:string;receive?:string;payment?:string;note?:string;address?:string;delivery?:string;extra?:string;
  method?:string;form?:string;carrier?:string;required?:boolean;ship?:string};
const take=(v:string|undefined,values:string[])=>v&&values.includes(v)?v:v?'other':'';
const mode=env.ARCHIVE_JOB;
const applying=!!mode&&/^fill-[0-9a-f]{64}$/u.test(mode);
let stage='binding';
try{
  if(env.RAILWAY_SERVICE_NAME!=='ll-cutover-check'||!from||!to||!applying&&!['collect','rebuild','report','preview'].includes(mode!))throw Error();
  const config={SHADOW_MODE:'mirror',SHADOW_IMPORT:'once',SHADOW_SOURCE_URL:from,SHADOW_LIVE_URL:to,SHADOW_LIVE_PG_CA:env.V2_COMPARE_CA};
  if(target.mode(config)!=='copy')throw Error();
  const load=()=>source.readOnly(to,env.V2_COMPARE_CA,async db=>{
    const m=await target.manifest(db);
    if(m.destination!==source.sourceId(to)||m.origin!==source.sourceId(from))throw Error();
    stage='projection';
    const reuse=mode!=='collect';
    return (await db.query<Row>(`SELECT a.ref,a.num,a.total,${facts.stamp} AS signature,
      to_char(a.ordered,'YYYY-MM-DD"T"HH24:MI:SS') AS ordered,
      cardinality(a.phones)=1 AND a.group_id IS NULL AND NOT (a.data->'service' ? a.phones[1]) AS single,
      a.data->>'address' AS address,a.data->>'note' AS note,a.data->>'delivery' AS delivery,a.data->>'extra' AS extra
      ${reuse?',f.method,f.form,f.carrier,f.required,f.ship,f.receive,f.payment,f.city,f.street,f.due::text,f.shipped::text':''}
      FROM public.archive_orders a ${reuse?'LEFT JOIN v2.archive_order_facts f ON a.ref=f.ref AND f.signature='+facts.stamp:''}
      WHERE NOT (a.data ? 'redacted') ORDER BY a.ordered DESC,a.id DESC`)).rows;
  });
  const rows=await load();
  if(!rows.length)throw Error();
  stage='read';
  const documents=mode==='collect'?await onec.archiveReader(env).pages(rows[0]!.ordered):null;
  const out:Parameters<typeof facts.save>[1]=[];
  const stats={matched:0,conflict:0,address:0,ship:0,due:0,method:0,payment:0,unavailable:0};
  stage='parse';
  for(const r of rows){
    const d=documents?.get(r.ref);
    if(d&&(d.Number!==r.num||d.Date.slice(0,19)!==r.ordered||Number(r.total)!==Number(d.СуммаДокумента))){
      stats.conflict++;continue;
    }
    if(d||r.method!=null)stats.matched++;
    const method=take(d?.СпособДоставки??r.method,['ДоКлиента','Самовывоз','СиламиПеревозчика','ДоПеревозчика','НашимиСилами','ДоКлиентаНашимиСилами','ДоКлиентаПеревозчиком','Перевозчиком']);
    const carrier=take(d?.СпособДоставки25??r.carrier,['НашимиСилами','СиламиПеревозчика','Самовывоз','ДоКлиента','Перевозчиком']);
    const pay=d?.ФормаОплаты??r.form,form=pay&&validOnecForm(pay)?pay:pay?'other':'';
    const raw=d?.ДатаОтгрузки??r.ship;
    const ship=raw&&/^\d{4}-\d\d-\d\d/.test(raw)?raw.slice(0,10):'';
    const required=d?.ТребуетсяДоставка??r.required??null;
    const result=archiveFacts({Date:r.ordered,АдресДоставки:r.address,Комментарий:r.note,
      ДополнительнаяИнформацияПоДоставке:r.delivery,ДополнительнаяИнформация:r.extra,
      СпособДоставки:method,СпособДоставки25:carrier,ФормаОплаты:form,ТребуетсяДоставка:required,ДатаОтгрузки:ship});
    if(!r.single)result.city=result.street='';
    const {details,street,shipDate}=result;
    if(street)stats.address++;
    if(shipDate)stats.ship++;
    if(details.method)stats.method++;
    if(details.date)stats.due++;
    if(details.paymentLabel)stats.payment++;
    if(!(street||shipDate||details.method||details.date||details.paymentLabel))stats.unavailable++;
    out.push({...result,signature:r.signature,ref:r.ref,method,form,required,carrier,ship});
  }
  console.log('Cutover coverage '+JSON.stringify({mode,orders:rows.length,...stats}));
  stage='validation';
  if(stats.conflict||!out.length||stats.matched<out.length*(mode==='collect'?0.9:1)||out.length!==rows.length)throw Error();
  const scan=()=>history.readHistory(work=>source.readOnly(to,env.V2_COMPARE_CA,work));
  let saved=0;
  if(mode==='preview'||applying){
    stage='plan';
    const records=(await scan()).orders;
    const owners=new Set<string>(records.filter(o=>o.primary&&!o.shared).map(o=>o.ref));
    const plan=review(rows,out,owners);
    console.log('Cutover detail plan '+JSON.stringify(plan.summary));
    console.log('Cutover detail digest '+plan.digest);
    if(applying&&plan.patches.length){
      stage='guard';
      if(mode!=='fill-'+plan.digest)throw Error();
      stage='append';
      saved=await target.connect(config,async db=>{
        const m=await target.manifest(db);
        if(m.destination!==source.sourceId(to)||m.origin!==source.sourceId(from))throw Error();
        return facts.append(db,plan.patches);
      });
      stage='readback';
      const after=await load();
      verify(after,plan.expected);
      console.log('Cutover detail committed '+JSON.stringify({saved,...totals(after)}));
    }
    const left=rows.map((r,i)=>({...r,street:r.street||out[i]!.street,receive:r.receive||out[i]!.details.method||'',payment:r.payment||out[i]!.details.paymentLabel||''}));
    (await import('./archivePatterns.mts')).describe(left);
  }
  stage='publish';
  if(mode==='rebuild'||mode==='collect')await target.connect(config,async db=>{
    const m=await target.manifest(db);
    if(m.destination!==source.sourceId(to)||m.origin!==source.sourceId(from))throw Error();
    await facts.save(db,out);
  });
  stage='check';
  const {orders}=await scan();
  const count=(fn:(order:typeof orders[number])=>boolean)=>orders.filter(fn).length;
  console.log('Cutover archive '+JSON.stringify({mode,saved:mode==='rebuild'||mode==='collect'?out.length:saved,
    visible:orders.length,address:count(r=>!!r.street&&!!r.city),ship:count(r=>!!r.shipDate),
    method:count(r=>!!r.details.method),payment:count(r=>!!r.details.paymentLabel)}));
}catch{console.log('Cutover incomplete archive.'+stage)}
