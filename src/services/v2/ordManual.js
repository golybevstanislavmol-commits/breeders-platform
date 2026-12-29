'use strict';
const {priced}=require('../../deskPricing');
const {zero}=require('../../onec/identity');
const {stop}=require('./crmCalendar');

// Legacy imports also set active=false for packs without a price. Only a
// verified, non-archived package can make use of this exception at the desk.
// In the C locale PostgreSQL does not fold Cyrillic case.
const archived='[Аа][Рр][Хх][Ии][Вв]|^[[:space:]]*del[-[:space:]]';
const linked=`p.onec_ref<>'${zero}' AND p.onec_pack<>'${zero}' AND p.onec_units BETWEEN 1 AND 1000000
  AND p.onec_issue IS NULL AND NOT coalesce(meta.hidden,false) AND coalesce(meta.state,'active')='active'
  AND (p.active OR p.price=0) AND btrim(p.sku)<>''
  AND p.sku !~* '${archived}' AND p.name !~* '${archived}'`;

// A missing group, stale version or row with mismatched dimensions must not
// turn an existing price into a manual one. Version 0 is local demo data only.
function missing(kind){
  const breeder=kind==='breeder';
  const type=breeder?'cfg.breeder':'cfg.owner';
  const demo=breeder?'00000000-0000-4000-8000-000000000001':'00000000-0000-4000-8000-000000000002';
  return `((cfg.price_version=0 AND ${type}='${demo}' OR cfg.price_version>0 AND ${type}<>'${zero}'
    AND EXISTS (SELECT FROM sku_prices s WHERE s.price_type=${type} AND s.version=cfg.price_version))
    AND NOT EXISTS (SELECT FROM sku_prices s WHERE s.product_id=p.id AND s.price_type=${type}))`;
}

const hasInput=b=>b.addPrice!=null&&b.addPrice!==''||Object.keys(b).some(k=>k.startsWith('manual_'));
const invalid=()=>stop(422,'Цену можно указать только для выбранной фасовки без цены.');
function input(b){
  const prices=new Map();
  for(const k of Object.keys(b).filter(k=>k.startsWith('manual_'))){
    const id=k.slice(7);
    if(!/^[1-9]\d{0,9}$/.test(id)||!Object.hasOwn(b,'qty_'+id))invalid();
    if(+b['qty_'+id])prices.set(+id,b[k]);
  }
  if(b.addPrice!=null&&b.addPrice!==''){
    if(!b.addProduct||prices.has(+b.addProduct))invalid();
    prices.set(+b.addProduct,b.addPrice);
  }
  return {prices};
}

// Never take saved rates from the form, a repeat order or the buyer's basket.
function saved(items){
  const rows=items.filter(p=>p.manualPrice===true);
  return rows.length?{saved:new Map(rows.map(p=>[p.id,p]))}:null;
}
function apply(rows,desk){
  const {prices,saved}=desk;
  for(const p of rows){
    const {eligible,packKey}=p;
    delete p.eligible;
    delete p.packKey;
    const old=saved?.get(p.id);
    if(old){
      if(!eligible||old.packKey!==packKey||old.pack!==p.pack||old.sku!==p.sku||
          !Number.isSafeInteger(old.unit)||old.unit<=0){
        p.active=false;
        continue;
      }
      p.price=old.unit/100;
      p.base_price=old.base_price??0;
    }else if(prices&&eligible&&!p.price){
      // Reuse the desk's customPrice mechanism, with zero as the missing
      // group rate. Neither a free item nor another group's price is a fallback.
      const customPrice=prices.get(p.id);
      const rate=priced({price:0},{customPrice});
      if(rate?.price>0&&customPrice.split(/[.,]/)[0].length<=10)Object.assign(p,rate);
      else p.price=null;
    }else{
      if(prices?.has(p.id))invalid();
      continue;
    }
    p.manualPrice=true;
    p.manual=true;
    p.active=true;
  }
}
module.exports={linked,missing,hasInput,input,saved,apply};
