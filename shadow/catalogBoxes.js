'use strict';

const {unitSize}=require('../src/catalog');
const norm=s=>typeof s==='string'?s.trim().normalize('NFC').toUpperCase():'';
const grams=pack=>typeof pack==='string'&&/^\d+(?:[.,]\d+)?\s*(?:кг|г)$/iu.test(pack.trim())?unitSize(pack):null;

// readCatalog selects only active products for rows. An explicitly inactive
// product (excluded rows) or an already packaged 1C unit cannot be multiplied.
function size(row){
  if(row?.linked!==true||row.active===false||![1,'1'].includes(row.onec_units))return null;
  const id=row.external_id;
  if(typeof id!=='string'&&!Number.isSafeInteger(id))return null;
  const item=byOffer.get(String(id));
  if(!item||norm(row.sku)!==item.sku||norm(row.brand)!==item.brand||grams(row.pack)!==item.grams)return null;
  // The XML may have refreshed since the previous database import.
  if(Object.hasOwn(row,'xmlCatalog')&&norm(row.xmlCatalog?.vendor)!==item.brand)return null;
  return item.units;
}

// Offline only. Both KotMatros exports must describe the same group for the
// same brand, SKU and single weight. Never infer a group from sales or stock.
function generate(files){
  if(files.length!==3)throw Error('Expected LigaLap XML and two KotMatros XML files');
  const {parseFeed}=require('../src/feed');
  const read=file=>parseFeed(require('node:fs').readFileSync(file,'utf8'));
  const key=(p,g)=>JSON.stringify([norm(p.sku),norm(p.brand),g]);
  const unique=(map,k,v)=>map.set(k,map.has(k)?null:v);
  function grouped(file){
    const map=new Map();
    for(const p of read(file)){
      const m=/^(\d+)\s*(г?)\s*[хx×]\s*(\d+)\s*шт\.?$/iu.exec(p.pack);
      if(!m||!p.sku)continue;
      const g=Number(m[1]),units=Number(m[3]);
      if(!Number.isSafeInteger(g)||g<=0||!Number.isSafeInteger(units)||units<2)continue;
      // Three ZILLII labels omit "г". Require exact corroboration by weight.
      if(!m[2]&&Math.round(p.weight*1000)!==g*units)continue;
      unique(map,key(p,g),{offer:p.external_id,units});
    }
    return map;
  }
  const [ll,first,second]=files;
  const a=grouped(first),b=grouped(second),singles=new Map();
  for(const p of read(ll)){
    const g=grams(p.pack);
    if(!g||!/^\d+$/.test(p.external_id))continue;
    const k=key(p,g),group=a.get(k),other=b.get(k);
    if(!group||group.offer!==other?.offer||group.units!==other.units)continue;
    // Some pairs have identical names, SKUs and pack labels. Discard the
    // full-weight group offer. If multiple single offers remain, skip all.
    if(Math.round(p.weight*1000)===g*group.units)continue;
    unique(singles,k,[p.external_id,p.sku,p.brand,g,group.units,group.offer]);
  }
  const rows=[...singles.values()].filter(Boolean).sort(([a],[b])=>a.localeCompare(b,'en',{numeric:true}));
  if(!rows.length)throw Error('No matching single offers');
  return "'use strict';\n// node shadow/catalogBoxes.js LIGALAP.xml KM1.xml KM2.xml > shadow/catalogBoxData.js\n"+
    "// LigaLap offer ID, SKU, brand, grams per item, pieces per group, KotMatros offer ID\n"+
    'module.exports=[\n'+rows.map(r=>'  '+JSON.stringify(r)).join(',\n')+'\n];\n';
}

const byOffer=new Map();
if(require.main===module)process.stdout.write(generate(process.argv.slice(2)));
else for(const [id,sku,brand,g,units] of require('./catalogBoxData')){
  if(byOffer.has(id)||!Number.isSafeInteger(units)||units<2)throw Error('Invalid group size data');
  byOffer.set(id,{sku:norm(sku),brand:norm(brand),grams:g,units});
}
module.exports={size};
