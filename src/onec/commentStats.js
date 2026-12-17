// Это эвристики для оценки заполненности. Ничего не привязывают к профилям.
const patterns={
  breeder:/заводчик|бридер|breeder/iu,
  kennel:/питомник|kennel|cattery/iu,
  namedKennel:/(?:питомник[ау]?|kennel|cattery)\s*[:=«"“„-]\s*[«"“„]?[а-яёa-z]{2}/iu,
  fioLabel:/(?:ф\.?и\.?о\.?|фамилия|имя клиента|имя заказчика)\s*[:=-]?\s+[а-яё]{2}/iu,
  patronymic:/(?<![А-Яа-яЁё])[А-ЯЁ][а-яё]{1,}(?:-[А-ЯЁ][а-яё]+)?\s+[А-ЯЁ][а-яё]+\s+[А-ЯЁ][а-яё]+(?:вич|вна|ична)(?![А-Яа-яЁё])/u,
  probableName:/(?<![А-Яа-яЁё])[А-ЯЁ][а-яё]{2,}(?:ов|ев|ин|ова|ева|ина|ская|ский|енко|ян|ко)\s+[А-ЯЁ][а-яё]{2,}(?![А-Яа-яЁё])/u,
  email:/[\w.+-]+@[\w.-]+\.[a-z]{2,}/i,
  city:/(?:^|[\s,;])(?:г\.\s*|город\s*[:=]?\s+)[А-ЯЁ][а-яё]{2,}/u,
  address:/(?:^|[\s,;])(?:ул\.|улица\s|проспект\s|пр-т\s|переулок\s|шоссе\s|кв\.|адрес\s*[:=])/iu,
  logistics:/самовывоз|сдэк|доставк|пвз|курьер|транспортн[а-я]+\s+компан/iu,
  animal:/кошк|кошек|котят|собак|щенк|щенят|пород[аы]/iu,
  breedLabel:/пород[аы]\s*[:=-]\s*[а-яёa-z]/iu,
  messenger:/телеграм|telegram|ватсап|вотсап|whats\s*app|вайбер|viber|t\.me\//iu,
  orderRef:/(?:заказ|заявк[аи])\s*(?:№|#|номер|:)?\s*\d{3,}/iu,
  role:/получател|заказчик|контактное лицо|телефон клиента/iu,
};
const labels={
  buyer:/(?:заказчик[а]?|покупател[ья]|телефон клиента|клиент[а]?|заводчик[а]?)\s*[:=–-]?\s*(?:тел(?:ефон)?\.?\s*[:=–-]?\s*)?$/iu,
  recipient:/(?:получател[ья]|для связи|контакт при доставке)\s*[:=–-]?\s*(?:тел(?:ефон)?\.?\s*[:=–-]?\s*)?$/iu,
  service:/(?:менеджер[а]?|курьер[а]?|водител[ья]|экспедитор[а]?)\s*[:=–-]?\s*(?:тел(?:ефон)?\.?\s*[:=–-]?\s*)?$/iu,
};
function createStats(numbers,token){
  const flags=Object.fromEntries(Object.keys(patterns).map(k=>[k,0]));
  const comments={filled:0,phone:0,alone:0,delivery:0,onlyOutside:0,...flags};
  const multi={two:0,more:0,twoComment:0,twoElsewhere:0,twoConflict:0,twoOverlap:0,
    labelBuyer:0,labelRecipient:0,labelService:0,common:0};
  const singles=new Map(),sets=[];
  const details={nameOrFull:0,withPhoneAndName:0,noPhoneWithName:0,kennelQuoted:0,
    serviceDirect:0,serviceOtherSolo:0,serviceExtended:0,historyOnly:0,noHint:0,bothHistory:0};
  const services=new Set();
  const bump=(map,id)=>map.set(id,(map.get(id)||0)+1);
  function add(row){
    const c=String(row.Комментарий||'').trim();
    const others=[row.АдресДоставки,row.ДополнительнаяИнформацияПоДоставке,row.ДополнительнаяИнформация].map(x=>String(x||''));
    const a=numbers(c),b=new Set(others.flatMap(t=>[...numbers(t)]));
    const union=new Set([...a,...b]);
    if(c)comments.filled++;
    if(a.size)comments.phone++;
    if(a.size&&!b.size)comments.alone++;
    if(b.size)comments.delivery++;
    if(!a.size&&b.size)comments.onlyOutside++;
    for(const [k,re] of Object.entries(patterns))if(re.test(c))comments[k]++;
    if(patterns.patronymic.test(c)||patterns.probableName.test(c)){
      details.nameOrFull++;
      if(union.size===1)details.withPhoneAndName++;
      if(!union.size)details.noPhoneWithName++;
    }
    if(/(?:питомник[ау]?|kennel|cattery)\s*[:=-]?\s*[«"“„][^»"”\n]{2,70}[»"”]/iu.test(c))details.kennelQuoted++;
    if(union.size===1)bump(singles,token([...union][0]));
    if(union.size<2)return;
    const common=[...a].filter(v=>b.has(v));
    if(common.length===1)multi.common++;
    if(union.size===2){
      multi.two++;
      if(!b.size)multi.twoComment++;
      else if(!a.size)multi.twoElsewhere++;
      else if(common.length)multi.twoOverlap++;
      else multi.twoConflict++;
    }else multi.more++;
    const roles={buyer:new Set(),recipient:new Set(),service:new Set()};
    for(const s of [c,...others]){
      for(const m of s.matchAll(/(?<!\d)(?:(?:\+?7|8)[\s(.-]*)?9\d{2}[\s).-]*\d{3}[\s.-]*\d{2}[\s.-]*\d{2}(?!\d)/g)){
        const before=s.slice(Math.max(0,m.index-55),m.index);
        for(const [k,re] of Object.entries(labels))if(re.test(before))roles[k].add(token(m[0].replace(/\D/g,'').slice(-10)));
      }
    }
    if(roles.buyer.size===1)multi.labelBuyer++;
    if(roles.recipient.size===1)multi.labelRecipient++;
    if(roles.service.size===1)multi.labelService++;
    for(const n of roles.service)services.add(n);
    sets.push({service:roles.service,ids:[...union].map(token),shared:common.length===1?token(common[0]):null});
  }
  function result(){
    const history={none:0,onlyOne:0,several:0,oneRepeated:0,alsoShared:0,twoNone:0,twoOne:0,twoBoth:0};
    const pairs=new Map(),neighbors=new Map();
    const marked=new Set();
    for(const {ids,shared,service} of sets){
      const seen=ids.filter(id=>singles.has(id));
      if(!seen.length)history.none++;
      else if(seen.length===1){
        history.onlyOne++;
        if(singles.get(seen[0])>=2)history.oneRepeated++;
        if(shared===seen[0])history.alsoShared++;
      }else history.several++;
      if(ids.length===2){
        history[['twoNone','twoOne','twoBoth'][seen.length]]++;
        const pair=ids.slice().sort().join('/');
        bump(pairs,pair);
        const possible=ids.filter(id=>services.has(id));
        if(service.size===1){
          details.serviceDirect++;
          marked.add(pair);
          if(ids.some(id=>!service.has(id)&&singles.has(id)))details.serviceOtherSolo++;
        }else if(possible.length===1)details.serviceExtended++;
        else if(seen.length===1)details.historyOnly++;
        else if(seen.length===2)details.bothHistory++;
        else details.noHint++;
        for(const id of ids){
          if(!neighbors.has(id))neighbors.set(id,new Set());
          neighbors.get(id).add(ids.find(x=>x!==id));
        }
      }
    }
    const repeat=[...pairs.values()].filter(n=>n>1);
    return {comments,multi,history,detail:{...details,services:services.size,markedPairs:marked.size,
      repeatPairs:repeat.length,repeatOrders:repeat.reduce((a,b)=>a+b,0),
      frequentService:[...services].filter(id=>neighbors.get(id)?.size>=3).length},pairs:pairs.size,maxNeighbors:Math.max(0,...[...neighbors.values()].map(s=>s.size))};
  }
  return {add,result};
}
module.exports={createStats,patterns,labels};
