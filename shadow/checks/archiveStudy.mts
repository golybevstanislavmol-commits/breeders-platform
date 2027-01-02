// Only the importer sees free text. No free-form comments, buyer identities,
// phone numbers or addresses can enter logs or API diagnostics.
import {createRequire} from 'node:module';
import {archiveFacts} from '../archiveFacts.mts';
const require=createRequire(import.meta.url);
const target:import('../v2Database.cts').Module=require('../v2Database.cts');
const source:import('../source.cts').Module=require('../source.cts');
const onec:import('../v2Onec.cts').Module=require('../v2Onec.cts');
const facts:import('../archiveSnapshot.cts').Module=require('../archiveSnapshot.cts');
const {validOnecForm}=require('../../src/paymentMethods.js');
const env=process.env,from=env.V1_COMPARE_URL,to=env.V2_COMPARE_URL;
const history:import('../historySource.cts').HistorySource=require('../historySource.cts');
const wanted=['19080','16493','13885'];
type Row={ref:string;num:string;ordered:string;total:string;single:boolean;signature:string;
  note?:string;address?:string;delivery?:string;extra?:string;
  method?:string;form?:string;carrier?:string;required?:boolean;ship?:string};
const number=(n:string)=>n.replace(/^.*?([0-9]+)$/,'$1').replace(/^0+/,'');
const take=(v:string|undefined,values:string[])=>v&&values.includes(v)?v:v?'other':'';
const mode=env.ARCHIVE_JOB;
let stage='binding';
try{
  if(env.RAILWAY_SERVICE_NAME!=='ll-cutover-check'||!from||!to||!['collect','rebuild','report'].includes(mode!))throw Error();
  const config={SHADOW_MODE:'mirror',SHADOW_IMPORT:'once',SHADOW_SOURCE_URL:from,SHADOW_LIVE_URL:to,SHADOW_LIVE_PG_CA:env.V2_COMPARE_CA};
  if(target.mode(config)!=='copy')throw Error();
  const rows=await source.readOnly(to,env.V2_COMPARE_CA,async db=>{
    const m=await target.manifest(db);
    if(m.destination!==source.sourceId(to)||m.origin!==source.sourceId(from))throw Error();
    stage='projection';
    const reuse=mode!=='collect';
    return (await db.query<Row>(`SELECT a.ref,a.num,a.total,${facts.stamp} AS signature,
      to_char(a.ordered,'YYYY-MM-DD"T"HH24:MI:SS') AS ordered,
      cardinality(a.phones)=1 AND a.group_id IS NULL AND NOT (a.data->'service' ? a.phones[1]) AS single,
      a.data->>'address' AS address,a.data->>'note' AS note,a.data->>'delivery' AS delivery,a.data->>'extra' AS extra
      ${reuse?',f.method,f.form,f.carrier,f.required,f.ship':''}
      FROM public.archive_orders a ${reuse?'LEFT JOIN v2.archive_order_facts f ON a.ref=f.ref AND f.signature='+facts.stamp:''}
      WHERE NOT (a.data ? 'redacted') ORDER BY a.ordered DESC,a.id DESC`)).rows;
  });
  stage='read';
  const documents=mode==='collect'?await onec.archiveReader(env).pages(rows[0]!.ordered):null;
  const out:Parameters<typeof facts.save>[1]=[];
  const stats={matched:0,conflict:0,address:0,ship:0,due:0,method:0,payment:0,unavailable:0};
  const distribution:Record<string,number>={};
  function count(k:string){distribution[k]=(distribution[k]||0)+1}
  stage='parse';
  for(const r of rows){
    const d=documents?.get(r.ref);
    if(d&&(d.Number!==r.num||d.Date.slice(0,19)!==r.ordered||Number(r.total)!==Number(d.СуммаДокумента))){
      stats.conflict++;continue;
    }
    if(d||r.method!=null)stats.matched++;
    const method=take(d?.СпособДоставки??r.method,['ДоКлиента','Самовывоз','ДоПеревозчика','НашимиСилами','ДоКлиентаНашимиСилами','ДоКлиентаПеревозчиком','Перевозчиком']);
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
    if(mode==='report'){
      if(!street&&r.single&&r.address&&method!=='Самовывоз'){
        const note=[r.note,r.delivery,r.extra].join('\n');
        const address=r.address;
        const data={АдресДоставки:address,Комментарий:note};
        const courier=/^наша машина(?:[ .!]|$)/imu.test(note);
        if(courier)count('courier');
        if(method==='ДоКлиента'&&required===false&&courier)count('oldCourier');
        if(archiveFacts(data).street)count('skipped');
        if(archiveFacts({АдресДоставки:address}).street)count('clean');
        if(require('../addressRules.mts').parse(address))count('strict');
        if(require('../../scripts/archive-addresses.js').orderAddress({address}))count('legacy');
        if(/(?:^|[ ,])(?:ул(?:ица)?|пер|улица|проспект|шоссе)[., ]/iu.test(address))count('street');
        if(/^(?:г\.? ?|город )?[а-яё-]{2,},/iu.test(address))count('town');
        if(/(?:^|[ ,])(?:область|обл|район|р-н|г\.о|МО|ЛО)[., ]/iu.test(address))count('region');
        if(/(?:^|[ ,])(?:дом|д)\.? ?\d+/iu.test(address))count('d');
        if(/^[а-яё0-9 ,./-]+$/iu.test(address))count('formatted');
        if(/(?:^|[ ,])(?:ул(?:ица)?|пер|улица|проспект|шоссе)[., ]/iu.test(note))count('streetInNote');
      }
    }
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
  if(stats.conflict||!out.length||stats.matched<out.length*0.9||out.length!==rows.length)throw Error();
  stage='publish';
  if(mode==='report')console.log('Cutover detail '+JSON.stringify(distribution));
  else await target.connect(config,async db=>{
    const m=await target.manifest(db);
    if(m.destination!==source.sourceId(to)||m.origin!==source.sourceId(from))throw Error();
    await facts.save(db,out);
  });
  stage='check';
  const generation=await history.readHistory(work=>source.readOnly(to,env.V2_COMPARE_CA,work));
  const site:import('../source.cts').Projection[]=[];
  stage='list';
  await source.scan(to,page=>{site.push(...page)},{ca:env.V2_COMPARE_CA,independent:true});
  const {compile,purchases}=require('../history.cts');
  const index=compile(generation,{profiles:new Map(),currentOrders:()=>site,get:(id:string)=>site.find(x=>x.id===id)});
  stage='render';
  const view=require('../customerHistory.cts');
  for(const r of generation.orders)if(wanted.includes(number(r.num))){
    const e=index.byId.get('a'+r.id);
    const record=e?.uid&&purchases(index,e.uid,null,true).find((v:{ref:string})=>v.ref===e.ref);
    const session={readOnly:true,purchases:record?[record]:[]};
    const test=(body:string)=>!!record?.address&&body.includes(record.address)&&body.includes('Отгрузка')&&body.includes('QR или наличные')&&body.includes('Курьер');
    console.log('Cutover sample '+JSON.stringify({order:number(r.num),assigned:!!e?.uid,same:e?.uid===index.byId.get('119')?.uid,
      owner:e?.archiveDestination,visible:!!record,linkedGuest:!!index.cards.get(e?.uid)?.guest,review:e?.needsReview,
      list:!!record&&test(view.view(session,'breeder',null,false).content),card:!!record&&test(view.card(session,record,'breeder',null).content)}));
  }
  console.log('Cutover archive '+JSON.stringify({mode,saved:mode==='report'?0:out.length}));
}catch{console.log('Cutover incomplete archive.'+stage)}
