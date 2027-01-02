// Production diagnostics use a fixed vocabulary. Names, digits and arbitrary
// delivery instructions never appear in logs, even for a single occurrence.
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {archiveAddress}:typeof import('../archiveAddress.mts')=require('../archiveAddress.mts');
const legacy=require('../../scripts/archive-addresses.js');
type Row={method?:string;required?:boolean;carrier?:string;single:boolean;address?:string;note?:string;
  delivery?:string;extra?:string;receive?:string;payment?:string;street?:string};
const vocabulary=new Set(`ссылка ссылки ссылкой ссылку ссылке ссылку заказана платежная платежной платежную на оплату отправлена по доставка нужен нужна отправьте отправить оплатил рассрочка кукод счету оплачен банковский выдача возможна нужен возможно нужна будет сдачу наличка налом заказчику проживания адресату поставки г. самовывоза самовывоз на сегодня завтра понедельник вторник среда среду четверг пятницу субботу воскресенье складе складу складе варшавке варшавском варшавского пионерской отгрузки доставки конечный доставки для комментарий товар пункт самовывозе забора самовывоза фактический получения покупателя плательщика курьера дома отправления продажа доставки точный адрес назначения компании грузополучателя грузополучатель точка адресов отгрузки получения проживания въезда клиента фактический доставки получателя уточнение к получению заказчик согласован адресаты доставки получателя доставки погрузки погрузки факт подтверждение налик налу налички наличку наликом наличная безналичный наложенный наложенным платежом безналичная по бн на карту банковской подтверждение подтвержден оплаты безналичному безналичной безналичным картой банковская переводом перевод куаром куаркодом кьюаркод кьюаркодом куаркоду кюаркоду кюаркод куаром куаркоды куарка киуар куара куаркодом qrкоду qrкодом картами наличн безналу безналичный оплачен оплаченн оплатить оплачивает платит оплаченную оплаты оплачено оплатой оплату оплате оплачивать наличные наличный неоплачено наличными наличнми наличные налик наличные наличными оплачены оплачено неоплаченный оплатит оплачивают полная оформили безнал расчет расчёт товар самовывоз варшавка варшавке варшавки краснодар краснодаре спб мск спб склада возможна быть нужна будет со сдачу нужен потребуется должна может может быть понадобится разные готовить на брать приготовить подготовьте прошу иметь с нужна наличные возможна отправление адрес клиента доставки доставке разгрузки отгрузки заказчика точки точке точки уточнение выгрузки уточненный адреса получателя оформления продажи оплаты для рабочий должен должна обязателен необходима обязательна потребуется размен мелочь крупная крупными купюры купюра купюрами доплатой размена оплачивают оплатили сдачей остаток принять возможность заплатить карточка новый назначения заказ получает оплата при получении по ссылке оплачено оплачен предоплата онлайн карта картой безнал безналичная наличная наличные наличными налом нал куар кюар ку кьюар ар код кодом qr кодом коду сбп курьером курьеру курьера доставка доставке доставку доставки деньги водителю водитель на месте или и либо у с со от к за в без не нет на день до после дать сдачи сдача переводом перевод руб рубля рублей р сумма за товар товара по счету счет банк терминал терминалу оплата оплатить оплате оплаты оплачен оплачена оплачено для клиент наличкой приём только возможна самовывоз самовывозом самовывоза пункт выдачи пвз тк сдэк транспортная компания транспортной компанией компании через наша машины машина нашей машиной склад склада заберут заберет сами сам свой забрать курьер своими силами экспедитор адресу направление адрес телефон тел бесплатно заказ заказа доставка стоимость договору перевозчик передача по кассе магазин наличку картой интернет безналичные терминалом факту заранее паспорт скидка заказчика клиент получателя получения получении время возможно утра вечера по договоренности куаром куаркод куаркоду кю кью кьюар кьюаркод qrкод кода картой наличные нал оплата оплату оплачивается оплаченное оплачивают прием самовывоз самовывозы складе склад со база базы кодом платеж оплатил оплачена перевёл перевод оплатит курьеру по касса руб р рубли сумма сдача нужна будет подготовить потребуется нужно иметь готовить возможна безналу водителя наличии безналом забирать самостоятельно свой своим транспортом транспорт транспортом самовыв транспортная тк деловые линии отправка отправить постамат центр пункта терминала доставки доставить только перед звонок позвонить час накануне после примерно можно выдача забирают заберём вывоз самовывозом доставка получении получения ссылку продажа получатель домофон этаж подъезд квартира кв пометка адресметка клиентом клиенту везет привезти заказана оплачивать адресу по адресу компания доставка машины переводу водитель самовывоз складе получит нужна`.split(/\s+/u));
const placeWords=new Set('моск пос днп кп дачное пгт тсн го рп х р н го г ст городское городская тер территория муниципального городского сельский поселок поселения товарищество о аул микрорайона жк деревня село станица г г. город гор д дер деревня тер г.о. городской округ муниципальный снт тер. с ст-ца станица поселок пос пос. р-н п район обл область обл. мо ло край улица ул. ул проспект шоссе бульвар переулок пер. пер проезд ш. дом д. кв. кв микрорайон мкр пр-кт респ республика корпус к корп стр проезд под. подъезд этаж эт дачный сельское поселение либо х хутор'.split(' '));
function mask(line:string,dict:Set<string>){
  return line.toLowerCase().replaceAll('ё','е').replace(/[а-яa-z]+|[0-9]+/gu,w=>dict.has(w)?w:/^\d+\.?$/u.test(w)?'#':'*')
    .replace(/[^а-яa-z#*.,:;/?!-]+/gu,' ').replace(/(?:\* ){2,}/gu,'* ').trim().slice(0,90);
}
export function describe(rows:Row[]){
  const cities=new Set<string>(require('../applicationCities.cts').map((s:string)=>s.split(',')[0]!.toLowerCase().replaceAll('ё','е')));
  const groups=new Map<string,Map<string,number>>();
  function add(k:string,t:string){if(!groups.has(k))groups.set(k,new Map());const m=groups.get(k)!;m.set(t,(m.get(t)||0)+1)}
  for(const r of rows){
    const lines=[...new Set([r.note,r.delivery,r.extra].join('\n').split(/[\r\n]+/u).map(s=>s.trim()).filter(Boolean))];
    if(!r.street&&r.single&&r.address&&r.receive==='courier'){
      const a=r.address;
      const loc=(s:string)=>s.toLowerCase().replaceAll('ё','е').replace(/[а-яa-z]+|[0-9]+/gu,w=>placeWords.has(w)?w:cities.has(w)?'@':/^\d+$/u.test(w)?'#':'*').replace(/[^а-яa-z#@*.,:;/?!-]+/gu,' ').trim().slice(0,78);
      const legacyFound=legacy.orderAddress({address:a});
      const bookFound=archiveAddress({address:a});
      const alone=require('../archiveFacts.mts').archiveFacts({АдресДоставки:a});
      add('reason',[!!legacyFound,!!bookFound,!!alone.street,lines.includes(a)].join('/'));
      if(legacyFound&&!alone.street)add('city',loc(legacyFound.city));
      if(legacyFound&&!alone.street)add('street',loc(legacyFound.street));
      if(!legacyFound&&!alone.street)add('addr',loc(a));
      if(alone.street)for(const l of lines)if(l!==a&&/адрес|доставк|курьер|самов|сдэк|получат|комментар|ул[. ]/iu.test(l))add('extra',mask(l.replaceAll(a,' адресметка '),vocabulary));
      for(const l of lines)if(l.includes(a))add('duplicate',mask(l.replaceAll(a,' адресметка '),vocabulary));
    }
    if(!r.payment){
      const links=lines.filter(s=>/^ссылк[а-я]$/iu.test(s));
      if(links.length){
        const elsewhere=lines.filter(s=>!/^ссылк[а-я]$/iu.test(s)).join(' ');
        const same=[r.note,r.delivery,r.extra].filter(s=>/^\s*ссылка\s*$/imu.test(s||'')).length;
        add('links',[mask(links[0]!,vocabulary),same,/https?:|www\.|каталог|акци|реклам|сайт|канал|профил|подпи[сш]/iu.test(elsewhere),
          /qr|куар|оплат|налич|платеж|безнал|картой|терминал|ссылк/iu.test(elsewhere),/отмен|отказ/iu.test(elsewhere)].join('/'));
        for(const s of lines)if(/ссылк|оплат|налич|куар|qr/iu.test(s))add('linked',mask(s,vocabulary));
      }
      if(!r.receive&&r.method==='ДоКлиента')add('dd',[!!r.address,lines.some(s=>/^адрес доставки[: ]/iu.test(s)),lines.some(s=>s.includes(r.address||' ')),/доставк/iu.test(lines.join(' '))].join('/'));
      const pay=lines.filter(s=>/оплат|плат[её]ж|предопл|карт|налич|безнал|нал(?:$|[ .])|qr|куар|кью|сбп|ссыл|терминал|перевод|сч[её]т|сдач/iu.test(s));
      if(!pay.length)add('payment','none');
      for(const l of pay){
        const t=l.toLowerCase();
        const hits=t.match(/(?:куар|кьюар|кюар|киуар|qr|квар|kyap|qр|налич|безнал|оплат|ссылк|карт|терминал|перевод|сч[её]т|сдач|нал(?:$|[ .]))/gu)||[];
        if(mask(l,vocabulary)==='*')for(const hit of hits)add('missing',hit.trim()+' len'+Math.min(t.length,24)+' at'+Math.min(10,t.indexOf(hit)));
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
    if(!['payment','links','city','reason','street','addr','extra','terms'].includes(k))continue;
    const list=[...v].filter(pair=>pair[1]>=5).sort((a,b)=>b[1]-a[1]).slice(0,48);
    for(let i=0;i<list.length;i+=8)console.log('Cutover detail '+k+' '+i+' '+JSON.stringify(list.slice(i,i+8)));
  }
}
