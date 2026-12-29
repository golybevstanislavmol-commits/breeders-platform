'use strict';
const {regionalPlan}=require('../src/delivery/config');
const {choices}=require('../src/services/v2/shipHints');
const {toHouse}=require('../src/delivery/geo');

// Use the local V2 directory of places, never search other customers'
// deliveries. A suggestion is not a promise about service or cost.
const include=['Москва','Санкт-Петербург','Краснодар',
  ...regionalPlan().flatMap(r=>r.cities.map(c=>c.rule))];
const config={enabled:false,zones:[{active:true,include}]};
async function suggest({city,street}){
  city=toHouse(city);
  street=toHouse(street);
  if(!city&&street&&!street.includes(',')&&!/\d/.test(street)){
    city=street;
    street='';
  }
  const result=await choices({city,street},[],config);
  for(const item of result.choices)if(item.source==='Зона доставки')item.source='Справочник городов';
  return result;
}
module.exports={suggest};
