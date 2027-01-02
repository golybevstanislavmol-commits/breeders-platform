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
const wanted=['19080','16493','13885'];
type Row={ref:string;num:string;ordered:string;total:string;single:boolean;signature:string;
  note?:string;address?:string;delivery?:string;extra?:string;
  method?:string;form?:string;carrier?:string;required?:boolean;ship?:string};
const number=(n:string)=>n.replace(/^.*?([0-9]+)$/,'$1').replace(/^0+/,'');
const take=(v:string|undefined,values:string[])=>v&&values.includes(v)?v:v?'other':'';
const mode=env.ARCHIVE_JOB;
let stage='binding';
try{
  if(env.RAILWAY_SERVICE_NAME!=='ll-cutover-check'||!from||!to||!['collect','rebuild'].includes(mode!))throw Error();
  const config={SHADOW_MODE:'mirror',SHADOW_IMPORT:'once',SHADOW_SOURCE_URL:from,SHADOW_LIVE_URL:to,SHADOW_LIVE_PG_CA:env.V2_COMPARE_CA};
  if(target.mode(config)!=='copy')throw Error();
  const rows=await source.readOnly(to,env.V2_COMPARE_CA,async db=>{
    const m=await target.manifest(db);
    if(m.destination!==source.sourceId(to)||m.origin!==source.sourceId(from))throw Error();
    stage='projection';
    const reuse=mode==='rebuild';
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
  const signals:Record<string,number>={};
  const forms:Record<string,number>={};
  const token=/наличными|наличные|наличная|наличн|нал|безналичная|безнал|налом|картой|доставк[ауеи]|деньги|онлайн|оплата|оплачено|предоплата|по ссылке|куар|кьюар|сбп|qr|кодом|при получении|наша машина|у курьера|курьеру|при выдаче|переводом|возможна|не|или|либо|[,/.:+()-]/igu;
  function payTemplate(text:string){
    return text.toLowerCase().split(/[\r\n]+/).filter(s=>/наличн|безнал|qr|сбп|куар|кьюар/iu.test(s))
      .map(line=>line.split(/\s+/u).map(s=>s.match(token)?.join('')||'*').join(' ').replace(/(?:\* ){2,}/g,'* ').slice(0,90)).slice(0,3).join(' | ');
  }
  const flags={
    cashAlone:/(?:^|[\r\n.;])\s*наличн(?:ые|ыми|ая|ыми при получении)\s*[.!]?(?=\r|\n|$)/iu,
    cash:/наличн(?:ые|ыми|ая)/iu,withoutCash:/без[ -]?нал/iu,negated:/не (?:брать|принимать|наличн)|без (?:оплаты|денег)|оплачено|оплачен|предоплат/iu,
    payCash:/оплат[аы]?[.: -]*наличн/iu,deliveryCash:/наличн(?:ыми|ые) при (?:получении|доставке)|при (?:доставке|получении)[.: -]*наличн/iu,
    cashPayment:/наличная оплата/iu, QR:/qr|куар|кьюар|сбп/iu, prepaid:/оплачен|по ссылк/iu,carrier:/наша машина/iu,
    pickup:/самовывоз/iu, signedAddress:/адрес(?: доставки)?\s*[:=-]/iu, recipient:/получател|контактное лицо|для связи/iu,
    hasTwoWords:/\(рядом [а-яё-]+\)/iu,hasDot:/рядом (?:д[. ]|деревня|с[. ])/iu,
    atEnd:/[0-9]+[ .]*$/u, separate:/[\r\n]/u, part:/подъезд|домофон|кв[ .]|этаж/iu
  };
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
    if(street)stats.address++;
    if(shipDate)stats.ship++;
    if(details.method)stats.method++;
    if(details.date)stats.due++;
    if(details.paymentLabel)stats.payment++;
    if(!(street||shipDate||details.method||details.date||details.paymentLabel))stats.unavailable++;
    out.push({...result,signature:r.signature,ref:r.ref,method,form,required,carrier,ship});
    const fields=[r.note,r.delivery,r.extra].join('\n');
    const pattern=payTemplate(fields);
    if(pattern)forms[pattern]=(forms[pattern]||0)+1;
    const detected=Object.entries(flags).filter(([key,re])=>re.test(['hasTwoWords','hasDot','atEnd','separate','part'].includes(key)?r.address||'':fields)).map(([key])=>key);
    for(const key of detected)signals[key]=(signals[key]||0)+1;
    if(wanted.includes(number(r.num))){
      const text=[r.note,r.delivery,r.extra].join('\n');
      const markers=Array.from(new Set(text.toLowerCase().match(/оплата|оплачен|наличн|безнал|ссылк|картой|qr|сбп|доставк|самовывоз|наша машина|курьер|нал при|получател|адрес|сдэк|банк|забер|по сч[её]ту|транспортн/gu)));
      const location=Array.from(new Set(r.address?.toLowerCase().match(/мо,|павлово-посадск|г\.о\.|снт|округ|деревня|улица|дом |д\.|область|район|ул\.|подъезд|телефон|получател|рядом|код|этаж|домофон|россия|квартира/gu)));
      console.log('Cutover sample '+JSON.stringify({order:number(r.num),pattern,matched:!!d||r.method!=null,method,carrier,required,form,
        address:!!street,ship:!!shipDate,due:!!details.date,receive:details.method,label:details.paymentLabel,markers,location}));
    }
  }
  console.log('Cutover detail '+JSON.stringify(Object.entries(forms).sort((a,b)=>b[1]-a[1]).slice(0,13)));
  console.log('Cutover coverage '+JSON.stringify({mode,orders:rows.length,...stats}));
  stage='validation';
  if(stats.conflict||!out.length||stats.matched<out.length*0.9||out.length!==rows.length)throw Error();
  stage='publish';
  await target.connect(config,async db=>{
    const m=await target.manifest(db);
    if(m.destination!==source.sourceId(to)||m.origin!==source.sourceId(from))throw Error();
    await facts.save(db,out);
  });
  console.log('Cutover archive '+JSON.stringify({mode,saved:out.length}));
}catch{console.log('Cutover incomplete archive.'+stage)}
