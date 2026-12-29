'use strict';
const geo=require('../../delivery/geo');
const zones=require('../../delivery/config');
const engine=require('../../delivery/engine');
const {clean,suggestions}=require('./ship');
const fold=s=>clean(s).toLowerCase().replaceAll('ё','е').replace(/[.,]/g,' ').replace(/\s+/g,' ').trim();
const house=/(?:^|[\s,])(?:(?:дом|д)\.?\s*)?\d+[а-яёa-z]?(?:[/-]\d+[а-яёa-z]?)?(?:\s*(?:к(?:орп(?:ус)?)?|стр(?:оение)?|лит(?:ера)?)\.?\s*[0-9а-яёa-z]+)*$/iu;
const place=s=>fold(s).replace(/^(?:г|город) /u,'');
const streetKey=s=>fold(s).replace(/^(?:ул|улица) /u,'');
async function choices({city,street},saved,config){
  city=geo.toHouse(city);
  street=geo.toHouse(street);
  // Reuse the old parser, even when a geocoder key exists on the host.
  // No delivery details or user queries leave the application.
  const parsed=await geo.resolve({street:street||city},{env:{}});
  const full=!city||!street||place(parsed.city)===place(city)||/^(?:ул(?:ица)?|переулок|проспект|проезд|шоссе|бульвар|пер|пр-т)[. ]/iu.test(parsed.street);
  if(full&&parsed.city&&parsed.street&&parsed.city.length<80&&parsed.street.length<200){
    city=parsed.city;
    street=parsed.street;
  }
  const c=place(city),q=streetKey(street);
  const hits=[],used=new Set();
  const add=(city,street,source)=>{
    if(!city||city.length>120||street.length>300||hits.length>=8)return;
    const key=fold(city)+'|'+fold(street);
    if(used.has(key))return;
    used.add(key);
    hits.push({city,street,source});
  };
  const enough=!!(city&&street.length>=3&&house.test(street));
  if(enough)add(city,street,'Введённый адрес');
  const matches=label=>!c||place(label).includes(c);
  for(const a of saved){
    const name=geo.toHouse(a.city),line=geo.toHouse(a.street);
    if(line&&matches(name)&&(!q||streetKey(line).includes(q)))add(name,line,a.source);
  }
  if(c.length>=2){
    for(const name of suggestions(config,[])){
      if(matches(name)&&!/(?:район|округ|область|край)$/iu.test(name))add(name,street,'Зона доставки');
    }
  }
  const matched=enough&&config.enabled&&engine.quote(config,{city,street}).matched;
  const message=!city?'Укажите город. Для одноимённых городов добавьте область.':
    !enough?'Уточните улицу и номер дома.':
    matched?'Адрес попадает в зону доставки. Проверьте дом и пересчитайте заказ.':
    'Автоматически определить зону не удалось. Адрес и условия согласует менеджер.';
  return {choices:hits,message,matched:!!matched,complete:enough};
}
async function hints(db,{user,iam,body}){
  const {config}=await zones.load(db);
  if(!iam)return choices(body,[],config);
  const {rows}=await db.query(`SELECT city,street,'Адресная книга' AS source FROM user_addresses
    WHERE user_id=$1 ORDER BY id DESC LIMIT 100`,[user.id]);
  const past=await db.query(`SELECT details->>'city' AS city,details->>'street' AS street,'Прошлый заказ' AS source
    FROM orders WHERE user_id=$1 AND details->>'kind'=$2 AND details->>'version'='2'
      AND details->>'method'='delivery' AND details->>'recipientOther'='false' AND status='delivered'
    ORDER BY id DESC LIMIT 50`,[user.id,iam.kind]);
  return choices(body,[...rows,...past.rows,{city:user.city,street:user.address,source:'Профиль'}],config);
}
module.exports={choices,hints};
