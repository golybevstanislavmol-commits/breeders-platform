import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const target:import('../v2Database.cts').Module=require('../v2Database.cts');
const source:import('../source.cts').Module=require('../source.cts');
const onec:import('../v2Onec.cts').Module=require('../v2Onec.cts');
const {validOnecForm}=require('../../src/paymentMethods.js');
const env=process.env,from=env.V1_COMPARE_URL,to=env.V2_COMPARE_URL;
const wanted=['19080','16493','13885'];
const selection=`SELECT a.ref,a.num,regexp_replace(a.num,'^.*[^0-9]|^0+','','g') AS n,a.total,
  to_char(a.ordered,'YYYY-MM-DD"T"HH24:MI:SS') AS ordered,
  cardinality(a.phones)=1 AND a.group_id IS NULL AS single,
  a.data->>'address' AS address,a.data->>'note' AS note,
  a.data->>'delivery' AS delivery,a.data->>'extra' AS extra,
  EXISTS(SELECT FROM public.archive_contact_addresses t WHERE t.source_order_id=a.id) AS book
  FROM public.archive_orders a WHERE NOT (a.data ? 'redacted') ORDER BY a.ordered DESC,a.id DESC`;
type Row={ref:string;num:string;ordered:string;total:string;single:boolean;book:boolean;
  note?:string;address?:string;delivery?:string;extra?:string};
const number=(n:string)=>n.replace(/^.*?([0-9]+)$/,'$1').replace(/^0+/,'');
let stage='binding';
try{
  if(env.RAILWAY_SERVICE_NAME!=='ll-cutover-check'||!from||!to||target.mode({SHADOW_MODE:'mirror',SHADOW_IMPORT:'once',
    SHADOW_SOURCE_URL:from,SHADOW_LIVE_URL:to})!=='copy')throw Error();
  const rows=await source.readOnly(to,env.V2_COMPARE_CA,async db=>{
    const m=await target.manifest(db);
    if(m.destination!==source.sourceId(to)||m.origin!==source.sourceId(from))throw Error();
    return (await db.query<Row>(selection)).rows;
  });
  const sample=rows.filter(r=>wanted.includes(number(r.num)));
  const hasAddress=(r:Row)=>!!r.address?.trim();
  const has=(r:Row,re:RegExp)=>re.test([r.note,r.delivery,r.extra].join('\n'));
  const addressInText=(r:Row)=>has(r,/адрес|ул[. ]|улица|снт/iu);
  const payInText=(r:Row)=>has(r,/оплат|наличн|QR|СБП/iu);
  console.log('Cutover coverage '+JSON.stringify({orders:rows.length,single:rows.filter(r=>r.single).length,
    book:rows.filter(r=>r.book).length,address:rows.filter(hasAddress).length,comment:rows.filter(addressInText).length,
    pay:rows.filter(payInText).length,sample:sample.length}));
  stage='sample';
  if(sample.length!==3)throw Error();
  const documents=await onec.archiveReader(env).sample(sample.map(r=>r.ref));
  for(const r of sample){
    const d=documents.find(x=>x.Ref_Key.toLowerCase()===r.ref);
    const payment=d?.ФормаОплаты,delivery=d?.СпособДоставки;
    console.log('Cutover sample '+JSON.stringify({order:number(r.num),single:r.single,book:r.book,structured:hasAddress(r),
      comment:addressInText(r),payText:payInText(r),dateInText:has(r,/\d{1,2}[.]\d{1,2}/),matched:!!d&&
      d.Date.slice(0,19)===r.ordered&&d.Number===r.num&&Number(r.total)===Number(d.СуммаДокумента),
      location:!!d?.АдресДоставки?.trim(),ship:!!d?.ДатаОтгрузки&&!d.ДатаОтгрузки.startsWith('0001'),
      method:delivery&&['ДоКлиента','Самовывоз','ДоПеревозчика'].includes(delivery)?delivery:'other',
      payment:payment&&validOnecForm(payment)?payment:'unknown'}));
  }
}catch{console.log('Cutover incomplete archive.'+stage)}
