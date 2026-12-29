'use strict';
const {photos,cover}=require('./catalogPhotos');

// Both previews deliberately use the wholesale amount on the V1 package.
// These are administrator views. They do not grant customer access to orders
// or alter the separate price types used by the standalone V2 checkout.
const priceList='Оптовый прайс';
function build(report,source,now){
  if(!source||report.source!==source||report.readOnly!==true||report.rows.length!==report.expected)
    throw Error('catalog_source');
  const seen=new Set();
  const products=report.rows.map(row=>{
    const {id,brand,name,pack,sku,barcode,category,pet,description,variant_group,in_stock}=row;
    const cents=Number(row.cents);
    if(!Number.isSafeInteger(id)||id<=0||seen.has(id)||!Number.isSafeInteger(cents)||cents<=0)
      throw Error('catalog_package');
    seen.add(id);
    const features=Array.isArray(row.features)?row.features.filter(pair=>Array.isArray(pair)&&
      typeof pair[0]==='string'&&typeof pair[1]==='string').map(pair=>pair.slice(0,2)):[];
    return {id,brand,name,pack,sku,barcode,category,pet,description,variant_group,in_stock,features,
      cover:cover(row),photos:photos(row),breeder:cents,owner:cents,linked:row.linked===true};
  });
  const at=new Date(now).toISOString();
  const excluded=(report.excluded||[]).map(({sku,brand,name,pack,active,priced,linked,illustrated})=>
    ({sku,brand,name,pack,active,priced,linked,illustrated}));
  return {at,stale:false,products,excluded,ownerLabel:priceList,breederLabel:priceList,priceState:'ready',pricesAt:at,
    expected:report.expected,illustrated:report.illustrated,readOnly:true};
}

// No rows, URLs, amounts, references, credentials, order data or user details
// cross the private status boundary.
function summary(s){
  const groups=new Map(),list=s.products;
  for(const p of list)if(p.variant_group>0)groups.set(p.variant_group,(groups.get(p.variant_group)||0)+1);
  const multi=[...groups.values()].filter(n=>n>1);
  const count=predicate=>list.filter(predicate).length;
  return {
    readOnly:s.readOnly===true, syncedAt:s.at, stale:s.stale, expected:s.expected,
    products:list.length, illustrated:s.illustrated, covers:count(p=>!!p.cover),
    galleryImages:list.reduce((n,p)=>n+p.photos.length,0),galleries:count(p=>p.photos.length>1),
    groups:multi.length, grouped:multi.reduce((a,b)=>a+b,0),packLabels:count(p=>!!p.pack),
    breeder:count(p=>p.breeder>0),owner:count(p=>p.owner>0), equal:count(p=>p.owner===p.breeder&&p.owner>0)
  };
}
function mediaSample(s){
  const images=new Set();
  for(const index of [0,Math.floor(s.products.length/2),s.products.length-1]){
    const p=s.products[index];
    if(p?.cover){
      const row={image:p.cover,images:p.photos};
      const src=cover(row);
      if(src)images.add(src);
      for(const url of photos(row).slice(0,2))images.add(url);
    }
  }
  return [...images];
}
// Private checks are limited to exact SKU matches in the same cached
// snapshot as the administrator sees. Never pass request data to Postgres.
function skuCounts(s,query){
  if(!/^[a-zA-Z0-9_.-]{1,48}(?:,[a-zA-Z0-9_.-]{1,48}){0,9}$/.test(query))return null;
  return query.toUpperCase().split(',').map(sku=>{
    const matches=p=>String(p.sku||'').trim().toUpperCase()===sku;
    const shown=s.products.filter(matches),hidden=s.excluded.filter(matches);
    const n=shown.length;
    return {visible:n,hidden:hidden.length,active:n+hidden.filter(p=>p.active).length,
      priced:n+hidden.filter(p=>p.priced).length,linked:[...shown,...hidden].filter(p=>p.linked).length,
      illustrated:shown.filter(p=>p.cover).length+hidden.filter(p=>p.illustrated).length};
  });
}
module.exports={build,summary,mediaSample,skuCounts};
