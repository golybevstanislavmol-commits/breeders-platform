// Production diagnostics use a fixed vocabulary. Names, digits and arbitrary
// delivery instructions never appear in logs, even for a single occurrence.
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {archiveAddress}:typeof import('../archiveAddress.mts')=require('../archiveAddress.mts');
const legacy=require('../../scripts/archive-addresses.js');
type Row={method?:string;required?:boolean;carrier?:string;single:boolean;address?:string;note?:string;
  delivery?:string;extra?:string;receive?:string;payment?:string;street?:string};
const vocabulary=new Set(`оплата при получении по ссылке оплачено оплачен предоплата онлайн карта картой безнал безналичная наличная наличные наличными налом нал куар кюар ку кьюар ар код кодом qr кодом коду сбп курьером курьеру курьера доставка доставке доставку доставки деньги водителю водитель на месте или и либо у с со от к за в без не нет на день до после дать сдачи сдача переводом перевод руб рубля рублей р сумма за товар товара по счету счет банк терминал терминалу оплата оплатить оплате оплаты оплачен оплачена оплачено для клиент наличкой приём только возможна самовывоз самовывозом самовывоза пункт выдачи пвз тк сдэк транспортная компания транспортной компанией компании через наша машины машина нашей машиной склад склада заберут заберет сами сам свой забрать курьер своими силами экспедитор адресу направление адрес телефон тел бесплатно заказ заказа доставка стоимость договору перевозчик передача по кассе магазин наличку картой интернет безналичные терминалом факту заранее паспорт скидка заказчика клиент получателя получения получении время возможно утра вечера по договоренности куаром куаркод куаркоду кю кью кьюар кьюаркод qrкод кода картой наличные нал оплата оплату оплачивается оплаченное оплачивают прием самовывоз самовывозы складе склад со база базы кодом платеж оплатил оплачена перевёл перевод оплатит курьеру по касса руб р рубли сумма сдача нужна будет подготовить потребуется нужно иметь готовить возможна безналу водителя наличии безналом забирать самостоятельно свой своим транспортом транспорт транспортом самовыв транспортная тк деловые линии отправка отправить постамат центр пункта терминала доставки доставить только перед звонок позвонить час накануне после примерно можно выдача забирают заберём вывоз самовывозом доставка получении получения ссылку продажа получатель домофон этаж подъезд квартира кв пометка адресметка клиентом клиенту везет привезти заказана оплачивать адресу по адресу компания доставка машины переводу водитель самовывоз складе получит нужна`.split(/\s+/u));
const placeWords=new Set('г г. город гор д дер деревня тер г.о. городской округ муниципальный снт тер. с ст-ца станица поселок пос пос. р-н п район обл область обл. мо ло край улица ул. ул проспект шоссе бульвар переулок пер. пер проезд ш. дом д. кв. кв микрорайон мкр пр-кт респ республика корпус к корп стр проезд под. подъезд этаж эт дачный сельское поселение либо х хутор'.split(' '));
function mask(line:string,dict:Set<string>){
  return line.toLowerCase().replaceAll('ё','е').replace(/[а-яa-z]+|[0-9]+/gu,w=>dict.has(w)?w:/^\d+\.?$/u.test(w)?'#':'*')
    .replace(/[^а-яa-z#*.,:;/?!-]+/gu,' ').replace(/(?:\* ){2,}/gu,'* ').trim().slice(0,90);
}
export function describe(rows:Row[]){
  const groups=new Map<string,Map<string,number>>();
  function add(k:string,t:string){if(!groups.has(k))groups.set(k,new Map());const m=groups.get(k)!;m.set(t,(m.get(t)||0)+1)}
  for(const r of rows){
    const lines=[...new Set([r.note,r.delivery,r.extra].join('\n').split(/[\r\n]+/u).map(s=>s.trim()).filter(Boolean))];
    if(!r.street&&r.single&&r.address&&r.receive==='courier'){
      const a=r.address;
      for(const l of lines)if(l.includes(a))add('duplicate',mask(l.replaceAll(a,' адресметка '),vocabulary));
    }
    if(!r.payment){
      const pay=lines.filter(s=>/оплат|плат[её]ж|предопл|карт|налич|безнал|нал(?:$|[ .])|qr|куар|кью|сбп|ссыл|терминал|перевод|сч[её]т|сдач/iu.test(s));
      if(!pay.length)add('payment','none');
      for(const l of pay){
        const t=l.toLowerCase();
        const words=t.match(/безналичн[а-я]*|наличн[а-я]*|опла[а-я]+|куар[а-я]*|киуар[а-я]*|кью[а-я]*|кю[а-я]*|перевод[а-я]*|qr[a-zа-я]*|ссыл[а-я]*|терминал[а-я]*|безнал|сбп|предоплат[а-я]+/gu)||[];
        for(const w of new Set(words))add('lex',vocabulary.has(w)?w:'other');
      }
      for(const l of pay)add('payment',mask(l,vocabulary));
    }
    if(!r.receive){
      const method=lines.filter(s=>/самовыв|машин|курьер|водител|доставк|сдэк|пвз|транспортн|забер|склад|налич|куар|само-|сдек|перевоз|^тк/iu.test(s));
      add('terms',[r.method,r.carrier,r.required,!!r.address,method.some(x=>/наша машина/iu.test(x))].join('/'));
      if(!method.length)add('delivery','none');
      for(const l of method)add('delivery',mask(l,vocabulary));
    }
    if(!r.street){
      const address=r.address||'';
      const scope=!r.single?'shared':r.receive==='pickup'?'pickup':!address?'noStructured':r.receive||'noMethod';
      add('scope',scope);
      if(!r.single||scope==='pickup')continue;
      const parsed=legacy.orderAddress({address});
      const book=archiveAddress({address});
      if(book)add('addrBook',[!!r.receive,lines.some(s=>s.includes(address)),!!archiveAddress(r)].join('/'));
      else if(parsed)add('town',mask(parsed.city,placeWords));
      else add('unparsed',mask(address,placeWords));
      for(const l of lines)if(/(?:ул\.|улица|адрес|дом |д\. |корп|домофон|этаж|подъезд|кв\.|снт )/iu.test(l))add('addressNote',mask(l,placeWords));
    }
  }
  for(const [k,v] of groups){
    if(!['payment','delivery','duplicate','lex'].includes(k))continue;
    const list=[...v].filter(pair=>pair[1]>=3).sort((a,b)=>b[1]-a[1]).slice(0,48);
    for(let i=0;i<list.length;i+=8)console.log('Cutover detail '+k+' '+i+' '+JSON.stringify(list.slice(i,i+8)));
  }
}
