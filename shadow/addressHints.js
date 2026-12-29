'use strict';
const {regionalPlan}=require('../src/delivery/config');
const {choices}=require('../src/services/v2/shipHints');
const geo=require('../src/delivery/geo');

// These are public place names, not locations collected from customer orders.
const include=['Москва','Санкт-Петербург','Краснодар',
  ...regionalPlan().flatMap(r=>r.cities.map(c=>c.rule))];
const config={enabled:false,zones:[{active:true,include}]};
const fold=s=>s.toLowerCase().replaceAll('ё','е');
const trim=s=>s.replace(/^[ ,]+|[ ,]+$/g,'');
let directory;
function places(){
  if(directory)return directory;
  const {regions}=require('../public/districts/index.json');
  const cities=new Map(),areas=new Map();
  for(const [code,region] of Object.entries(regions)){
    if(!include.includes(region))areas.set(fold(region),region);
    for(const row of require('../public/districts/'+code+'.json')){
      for(const name of row.places||[])cities.set(fold(name),name);
    }
  }
  for(const rule of include){
    const city=rule.split(' / ').at(-1);
    cities.set(fold(city),city);
  }
  directory={cities,areas};
  return directory;
}

// A raw one-line query can start with the region and/or locality. Only
// accept an exact directory entry or an isolated prefix while typing.
function matchPlace(raw,names){
  let match;
  for(const end of raw.matchAll(/[ ,]|$/g)){
    const name=names.get(fold(raw.slice(0,end.index)));
    if(name)match={name,rest:trim(raw.slice(end.index))};
    if(raw[end.index]===',')break;
  }
  return match;
}
function locality(raw){
  const {cities,areas}=places();
  const area=matchPlace(raw,areas);
  const region=area?.rest?area.name+', ':'';
  const place=(region?area.rest:raw).replace(/^(?:город|г|посёлок|поселок|пос|пгт|деревня|село|д|с)(?:\.\s*|\s+)/iu,'');
  const city=matchPlace(place,cities);
  if(city)return {city:region+city.name,street:city.rest};
  if(/^[а-яё-]{2,36}$/iu.test(place)){
    const prefix=fold(place);
    for(const name of cities.keys())if(name.startsWith(prefix))return {city:region+place,street:'',partial:true};
  }
  return null;
}

// Reconstruct a street and optional building. Never forward the unmatched
// tail, even if it has no apartment/phone marker. Unknown prose, initials,
// a recipient's name before the address and ambiguous numbers stay local.
const kind='(?:ул(?:ица)?|пр-кт|просп(?:ект)?|пр-т|пер(?:еулок)?|пр-д|проезд|бульвар|б-р|набережная|наб|шоссе|ш|линия|площадь|пл|аллея|тупик|мкр|микрорайон)';
const before=new RegExp('^'+kind+'(?:\\.\\s*|\\s+)','iu');
const after=new RegExp('^'+kind+'\\.?(?=[ ,]|$)','iu');
const road=/^(?:(?:большая|большой|малый|малая|верхняя|нижняя|старый|новый|красная|красный|академика|маршала|генерала|имени|\d{1,3}-(?:й|я|е)|\d{1,3} лет) )?[а-яё]{2,36}(?:-[а-яё]{2,30})?(?=[ ,]|$)|^(?:8 марта|9 мая|1905 года)(?=[ ,]|$)/iu;
const building=/^(?:(?:дом|д|вл)\.?\s*|№\s*)?\d{1,4}(?!\d)(?:[а-яёa-z](?=$|[ ,./]|(?:к|стр)\d))?(?:\/\d{1,3}(?!\d))?(?:[, ]*(?:корпус|корп|к|строение|стр|литера|лит)\.?\s*\d{1,3}(?!\d)[а-яё]?(?=$|[ ,.]|(?:к|стр)\d)){0,2}/iu;
const common=['Тверская','Пушкина','Мира','Ленина','Ленинградское','Ленинский','Гагарина',
  'Герцена','Советская','Московская','Невский','Победы','Садовая','Новослободская','Арбат',
  'Кутузовский','Красная','Новая','Лесная','Свободы','Строителей','Садовническая','Молодёжная',
  'Кирова','Жукова','Лермонтова','Гоголя','Маяковского','Чехова','Толстого','Чайковского',
  '8 Марта','9 Мая','1905 года'].map(fold);
function roadOnly(value){
  const type=before.exec(value)?.[0]||'';
  const name=road.exec(value.slice(type.length))?.[0];
  if(!name)return null;
  let rest=trim(value.slice(type.length+name.length));
  const suffix=after.exec(rest)?.[0]||'';
  rest=trim(rest.slice(suffix.length));
  if(type&&suffix)return null;
  const house=building.exec(rest)?.[0]||'';
  if(rest&&!house)return null;
  // Require street-like wording for unlabelled input. In particular, an
  // arbitrary single name in the street field is not a search query.
  const stem=fold(name);
  const recognizable=/(?:ая|яя|ый|ный|ский|ской|цкий|ное|кое|вое|овка|инка)$/iu.test(name)||
    /^(?:\d{1,3} лет |академика |маршала |генерала |имени )/iu.test(name)||
    common.some(word=>word===stem||!house&&word.startsWith(stem));
  if(!recognizable)return null;
  if(/^(?:тел|имя|контакт|клиент|получател|коммент|позвон|достав|заказ|курьер|код|домофон|подъезд|квартир|офис|этаж|остав|встреч|вход|пароль|секрет)/iu.test(name))return null;
  return type+name+(suffix?' '+suffix:'')+(house?(value.includes(',')?', ':' ')+house:'');
}
function address(body){
  const {city='',street=''}=body;
  if(typeof city!=='string'||typeof street!=='string'||city.length>120||street.length>300||
    /[\x00-\x1f\x7f]/.test(city+street))return null;
  const place=locality(geo.toHouse(city||street));
  if(!place||city&&place.street)return null;
  const line=city?geo.toHouse(street):place.street;
  if(!line)return {city:place.city,street:'',localOnly:place.partial||!city||!!street.trim()};
  const safe=!place.partial&&roadOnly(line);
  return safe?{city:place.city,street:safe}:null;
}

function createHints({env=process.env,request=globalThis.fetch,clock=Date.now}={}){
  const sessions=new WeakMap();
  let recent=[],active=0;
  function allow(session){
    if(!session||typeof session!=='object'||active>=4)return false;
    const now=clock();
    recent=recent.filter(at=>now-at<60000);
    const times=(sessions.get(session)||[]).filter(at=>now-at<60000);
    if(recent.length>=120||times.length>=48||times.filter(at=>now-at<1000).length>=5)return false;
    recent.push(now);
    times.push(now);
    sessions.set(session,times);
    return true;
  }
  return async function suggest(body,{interactive=false,session,diagnostics=false}={}){
    const safe=address(body);
    const result=await choices(safe||{city:'',street:''},[],config);
    if(diagnostics)result.providerStatus=null;
    for(const item of result.choices)if(item.source==='Зона доставки')item.source='Справочник городов';
    if(safe&&!safe.street){
      const prefix=fold(safe.city.split(', ').at(-1));
      for(const [name,city] of places().cities){
        if(result.choices.length>=8)break;
        if(name.startsWith(prefix)&&!result.choices.some(c=>c.city===city)){
          result.choices.push({city,street:'',hasHouse:false,source:'Справочник городов'});
        }
      }
    }
    if(!safe||safe.localOnly||interactive!==true||env.SHADOW_MODE==='training')return result;
    const key=env.SHADOW_YANDEX_SUGGEST_KEY?.trim(),domain=env.RAILWAY_PUBLIC_DOMAIN;
    const query=[safe.city,safe.street].filter(Boolean).join(', ');
    if(!key||!/^ll-shadow[-a-z0-9]*\.up\.railway\.app$/.test(domain)||query.length<3||
      Object.keys(body).some(k=>!['city','street','token'].includes(k))||!allow(session))return result;
    active++;
    try{
      // No customer data, session, browser headers or other API credentials
      // are passed to geo.suggest. It pins the endpoint and refuses redirects.
      const rows=await geo.suggest(query,{
        request,env:{YANDEX_SUGGEST_KEY:key,PUBLIC_URL:'https://'+domain},
        onStatus(_service,code){
          if(diagnostics&&Number.isInteger(code))result.providerStatus=code;
        }
      });
      const merged=new Map();
      for(const row of rows){
        const city=geo.toHouse(row.city),street=geo.toHouse(row.street);
        if(!city||(city+street).includes(key))continue;
        merged.set(fold(city+'|'+street),{city,street,source:'Яндекс Геосаджест',hasHouse:row.hasHouse===true});
      }
      for(const item of result.choices){
        const id=fold(item.city+'|'+item.street);
        if(!merged.has(id))merged.set(id,item);
      }
      result.choices=[...merged.values()].slice(0,8);
    }catch{
      // A timeout, unavailable provider or malformed reply only removes hints.
    }finally{active--}
    return result;
  };
}
module.exports={suggest:createHints(),createHints};
