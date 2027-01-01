'use strict';
import type { Fields } from './serverTypes.cts';
import type { Layout, State } from './logistics.cts';
import type { CheckoutConfig } from './checkoutTypes.mts';

const {readFileSync}: typeof import('node:fs')=require('node:fs');
const checkoutForm=require('../src/checkout');
const pickup=require('../src/pickup');

const assets=new Map([
  ['/pickup.css',{type:'text/css',body:readFileSync(require.resolve('../public/pickup.css'))}],
  ['/logisticsPickup.css',{type:'text/css',body:readFileSync(require.resolve('./logisticsPickup.css'))}]
]);

// Keep existing positions (including legacy points) stable in the form. Some
// imported settings contain only the active locations, or an empty list.
function settings(checkout:State['checkout']):CheckoutConfig{
  const cfg:CheckoutConfig=checkoutForm.config(JSON.stringify(checkout));
  if(Array.isArray(checkout?.pickup_locations)){
    for(const blank of checkoutForm.config().pickup_locations){
      if(!cfg.pickup_locations.some(row=>row.point===blank.point||row.city===blank.city))
        cfg.pickup_locations.push(blank);
    }
  }
  return cfg;
}

const courierFields=['courier_price','free_from','courier_note','slots','days'] as const;
const invalid='Форма изменилась. Обновите страницу и проверьте настройки.';

function update(checkout:State['checkout'],b:Fields){
  const cfg=settings(checkout);
  // The HTTP handler checks the token and compares revision inside its write
  // transaction. Never accept product, payment or warehouse keys from the form.
  const allowed=new Set(['token','revision','courier',...courierFields]);
  cfg.pickup_locations.forEach((_,i)=>{
    for(const key of ['enabled',...Object.keys(pickup.limits)])allowed.add('pickup_'+key+'_'+i);
  });
  if(!b||Object.entries(b).some(([key,value])=>!allowed.has(key)||typeof value!=='string'||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(value)||
    (key==='courier'||key.startsWith('pickup_enabled_'))&&value!=='1'))throw Error(invalid);
  for(const key of courierFields)if(!Object.hasOwn(b,key))throw Error(invalid);
  for(const key of ['courier_price','free_from']){
    if(!/^\d{0,10}$/.test(b[key]!))throw Error('Укажите суммы в целых рублях от 0 до 9 999 999 999 или оставьте поля пустыми.');
  }
  if(!/^\d{1,2}$/.test(b.days!)||Number(b.days)>14)throw Error('Укажите число дней от 0 до 14.');
  if(b.courier_note!.length>300)throw Error('Сократите подсказку под адресом до 300 символов.');
  const lines=b.slots!.split(/\r?\n/).map((s: string)=>s.trim()).filter(Boolean);
  if(lines.length>30||lines.some(s=>s.length>40))throw Error('Укажите до 30 интервалов, по одному в строке до 40 символов.');
  const {errors,values}=pickup.fromForm(cfg,b);
  if(errors.length)throw Error(errors.join(' '));
  // configFromForm also returns payment defaults. Use only its courier fields.
  const {courier,courier_price,free_from,courier_note,days,slots}=checkoutForm.configFromForm(b);
  return {...checkout,...values,courier,courier_price,free_from,courier_note,days,slots};
}

function render({token,checkout,zones,revision,error,values}:{
  token:string;checkout:State['checkout'];zones:State['zones'];revision:string;
  error?:string|undefined;values?:Fields|undefined
},layout:Layout):string{
  const cfg=settings(checkout);
  const courier=values?values.courier==='1':cfg.courier;
  const field=(key:typeof courierFields[number])=>values?.[key]??(key==='slots'?cfg.slots.join('\n'):cfg[key]);
  if(values)cfg.pickup_locations.forEach((row,i)=>{
    row.enabled=values['pickup_enabled_'+i]==='1';
    for(const key of Object.keys(pickup.limits) as ('address'|'hours'|'note')[])row[key]=values['pickup_'+key+'_'+i]??row[key];
  });
  return require('./view.cts').helpers.reactScreen('logisticsScreen',{screen:'pickup',layout,courier,routed:!!zones?.enabled,
    token,revision,error,fields:Object.fromEntries(courierFields.map(key=>[key,field(key)??''])),
    locations:cfg.pickup_locations,limits:pickup.limits}).content;
}

const api={render,update,assets};
export type Module=typeof api;
module.exports=api;
