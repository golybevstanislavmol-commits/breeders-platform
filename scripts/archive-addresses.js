// Извлечение для разового переноса. На вход подаются уже проверенные
// одиночные заказы от новых к старым. Никаких запросов к геокодерам.
const nonPersonal = /само[\s-]*вывоз|самовыв|забер[еёу]|пункт выдачи|сд[эе]к|cdek|пвз|деловые линии|постамат|терминал|почт[аой]+ россии|транспортн[а-я]+ компан|(?:^|[\s,])тк[\s.«"]|получател|другому лицу|не себе|забира[ею]|вместо адреса|не доставлять|адрес измен|смена адреса|адрес поменя/iu;
const privateText = /подъез|домоф|ворот[а]?(?![а-я])|позвон|звон(ить|ок)|[зс]вяз[ьи]|тел(?:еф|[. :])|код(?:[. :]|$)|питомник|заводчик|достав[ьик]|оплат|контакт|покупат|заказ|клиент|склад|получ|курьер|магазин|переда[тй]|менеджер|охран|маршрут|адрес|координат|напротив|въезд|вход|поворот|рубл|наличн|после |внимание|[а-я]+(?:ович|евич|овна|евна|ична)(?![а-я])/iu;
const streetType = /(?:^|[ ,])(?:ул(?:ица)?|пер(?:еулок)?|пр(?:осп(?:ект)?|-к?т|-д)?|наб(?:ережная)?|пл(?:ощадь)?|бульвар|б-р|проезд|ш(?:оссе)?|тупик|мкр(?:-н)?|микрорайон|квартал|аллея|тракт)(?=[. ,]|$)/iu;
const houseEnd = /(?:^|[ ,.])((?:(?:д(?:ом|омовладение|влд)?|вл(?:д|адение)?|зд(?:ание)?|уч(?:асток)?)\.?\s*№?\s*)?\d{1,4}(?:[ -]?[а-яa-z])?(?:[/-]\d{1,4}[а-я]?)?(?:[ ,]*(?:к(?:орп?(?:ус)?)?|стр(?:оение)?|с|лит(?:ера)?)\.? *\d{1,4}[а-я]?){0,2})$/iu;
const cleanLine = s => s.replace(/\s+/g,' ').replace(/\s*,\s*/g,', ').trim().replace(/[., ]+$/,'');
const area = /(?:^|[ ,])(?:обл(?:асть)?|край|район|р-н|округ|г\.о|м\.о|республика [а-я-]+|мо|ло)\.?$/iu;
const village = /^(?:дер(?:евня)?|д|с(?:ело)?|п(?:ос(?:[её]лок)?)?|пгт|снт|ст-ца|станица|х(?:утор)?|тер)(?:\. *| +)[а-я]/iu;

function parseLine(value) {
  if (!value || value.length>350 || /[\r\n]/.test(value)) return null;
  let line=cleanLine(value).replace(/^адрес(?: доставки)?\s*[:=-]\s*/iu,'')
    .replace(/^россия[ ,]+/iu,'').replace(/^\d{6}[ ,]+/,'')
    .replace(/(\d) *- *([а-я])(?=[,. ]|$)/giu,'$1-$2');
  if (nonPersonal.test(line) || /^(?:[./,-])|(?:\d[ ().-]*){9}|\d{5}|[^\p{Script=Cyrillic}0-9 .,№/-]/iu.test(line)) return null;
  // Остаток строки обязан закончиться домом. Берём только явно подписанные
  // номер квартиры, подъезд и этаж. Инструкции и коды в карточку не переносятся.
  const a={flat:'',entrance:'',floor:''};
  line=line.replace(/([ ,])под(?:ьезд|-д)?(?=[. :\d]|$)/giu,'$1подъезд')
    .replace(/([ ,])(\d{1,3})(?:-?й)? +(подъезд|этаж)(?=[ ,.]|$)(?![. ]*\d+(?:[ ,.]|$))/giu,
      (m,sep,num,field,i,s)=>/(?:кв(?:артира)?|подъезд|этаж)[. :№]*$/iu.test(s.slice(0,i))?m:sep+field+' '+num);
  const tail=line.search(/(?:[ ,]|(?<=\d))(?:кв(?:артира)?|подъезд|эт(?:аж)?|домофон|код)(?=[. ,:№\d])/iu);
  if (tail>=0) {
    let details=line.slice(tail).replace(/[, ]*(?:домофон|код)[.: ]*[\dа-я-]+$/iu,'').replace(/\.(?=[ ,]|$)/g,'');
    line=cleanLine(line.slice(0,tail));
    while (details) {
      const match=details.match(/^[ ,]*(кв(?:артира)?|подъезд|эт(?:аж)?)[. :№]*(\d{1,4}[а-я]?)(?=[ ,]|$)/iu);
      if (!match) return null;
      const key=/^к/iu.test(match[1])?'flat':/^п/iu.test(match[1])?'entrance':'floor';
      if (a[key]) return null;
      a[key]=match[2];
      details=details.slice(match[0].length);
    }
  }
  if (privateText.test(line) || /шлагбаум|пропуск|пункт|забра|корм|пожал|собак|выдач|экспед|офис|гараж|около |спроси| водит|охран/iu.test(line)) return null;
  const house=line.match(houseEnd);
  if (!house || !house.index) return null;
  const start=cleanLine(line.slice(0,house.index));
  if (!start || /(?:^|[ ,])(?:д(?:ом)?|вл|корп|стр)\.? *\d/iu.test(start)) return null;
  if (/(?:^|[ ,])\d+$/iu.test(start) && !/(?:микрорайон|мкр|снт|квартал|линия)\.? \d+$/iu.test(start)) return null;

  // Улица может стоять до или после названия. Оставляем регион и район,
  // чтобы не смешать одноимённые деревни.
  const markers=[...start.matchAll(new RegExp(streetType,'giu'))];
  const marker=markers.at(-1);
  if (markers.slice(0,-1).some(m=>!/(?:мкр|микрорайон|квартал)/iu.test(m[0]) &&
    !(/шоссе/iu.test(m[0]) && /снт /iu.test(start.slice(m.index,marker.index))))) return null;
  const parts=start.split(', ');
  let city=start, road='';
  if (marker) {
    if (!marker.index) return null;
    const before=cleanLine(start.slice(0,marker.index));
    const after=start.slice(marker.index).replace(/^[, ]+/,'').replace(/^([а-яё-]+\.)[ ]*(?=\S)/iu,'$1 ');
    if (/^[а-яё.-]+$/iu.test(after)) {
      // «Москва, Тихая улица» или «Москва Тихая ул.»
      let i=before.lastIndexOf(',');
      if (i<0) i=before.lastIndexOf(' ');
      if (i<0) return null;
      city=cleanLine(before.slice(0,i));
      road=start.slice(i+1).trim();
    } else {
      city=before;
      road=after;
    }
  } else if (parts.length>=2 && !village.test(parts.at(-1)) && !area.test(parts.at(-2)) &&
      !/^(?:город|г)[. ]/iu.test(parts.at(-1))) {
    city=parts.slice(0,-1).join(', ');
    road=parts.at(-1);
  } else if (!village.test(parts.at(-1)) && !/(?:^|[ ,])(?:деревня|снт|поселок|село|хутор|д\.|дер\.)\s+/iu.test(start)) {
    return null;
  }
  if (road && (!/[а-я]{2}/iu.test(road.replace(streetType,'')) || /,/.test(road))) return null;
  const place=city.split(', ').at(-1);
  if (area.test(place) && !city.split(', ').some(p=>village.test(p))) return null;
  if (!/[а-я]{2}/iu.test(city.replace(/^(?:город|г|деревня|село|поселок|пос|дер)[. ]+/iu,'')) ||
      city.length>80 || /(?:^|[ ,])(?:ул|д|г|город|деревня|дер|пос|село|пр)\.?$/iu.test(city)) return null;
  const street=[road,house[1]].filter(Boolean).join(', ');
  if (street.length>200) return null;
  return {city,street,...a};
}

function addressKey(a) {
  const clean=s=>s.toLowerCase().replaceAll('ё','е')
    .replace(/(^|[ ,])(?:город|г|дом|д(?=\.? *\d)|ул(?:ица)?)(?=[. ,\d]|$)/gu,'$1')
    .replace(/корп(?:ус)?/gu,'к').replace(/область/gu,'обл').replace(/деревня/gu,'дер')
    .replace(/(?<!\d)[/-]|[/-](?!\d)/gu,'').replace(/[^а-я0-9a-z/-]/gu,'');
  return [a.city,a.street,a.flat].map(clean).join('|');
}

function orderAddress(o) {
  const notes=[o.note,o.delivery,o.extra].filter(Boolean).join('\n');
  if (nonPersonal.test(notes)) return null;
  const direct=o.address?.trim();
  const candidates=new Map();
  if (direct) {
    const a=parseLine(direct);
    if (!a) return null;
    candidates.set(addressKey(a),a);
  }
  for (const raw of new Set(notes.split(/[\n\r]+/))) {
    const s=raw.trim();
    const marked=/^адрес(?: доставки)?\s*[:=-]/iu.test(s);
    if (!marked && !(streetType.test(s) && /(?:^|[ ,])д(?:ом)?\.? *\d/iu.test(s))) continue;
    const a=parseLine(s);
    if (!a && marked) return null;
    if (a && !candidates.has(addressKey(a))) candidates.set(addressKey(a),a);
  }
  return candidates.size===1?[...candidates.values()][0]:null;
}

function uniqueAddresses(rows) {
  const distinct=new Map();
  for (const o of rows) {
    const a=orderAddress(o);
    if (!a) continue;
    const key=o.cid+'|'+addressKey(a);
    if (!distinct.has(key)) distinct.set(key,{contact_id:o.cid,source_order_id:o.oid,source_hash:o.source_hash,...a});
  }
  return [...distinct.values()];
}

module.exports={orderAddress,uniqueAddresses};
