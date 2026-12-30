'use strict';

// Only category and short filter metadata. Never import the XML's price,
// count, availability, media, document links or any new purchasable item.
const {Worker,workerData,parentPort,isMainThread}=require('node:worker_threads');
const {checkLoss}=require('../src/catalogImportGuard');
const fields=new Set(['Животное','Возраст','Размер','Страна производитель','Вкус','Назначение',
  'Показания','Особенности состава','Класс','Отпуск по рецепту','Тип корма']);
const maxBytes=24*1024*1024;
const text=v=>typeof v==='string'?v.trim().normalize('NFC').replace(/\s+/gu,' '):'';
const label=v=>{
  const s=text(v);
  return s.length<=120&&/^[\p{L}\d ().,+«»'‐–—-]+$/u.test(s)?s:'';
};
const code=v=>text(v).toUpperCase();
const list=value=>Array.isArray(value)?value:value==null?[]:[value];
function valid(ok){if(!ok)throw Error('invalid_catalog_xml')}

// Use only the written pack suffix. A shipping weight, medication dose or
// pet weight in the product name is not a sale unit.
function measurements(department,title){
  const result={};
  if(department==='Туалеты и принадлежности'){
    const dims=title.match(/(\d+)\s*[×xх]\s*(\d+)\s*см/iu);
    // Luxsan writes the pad dimensions between commas, without a unit.
    // Keep these separate from quantities such as "2 x 10 шт".
    const mat=!dims&&/(?:коврик|пел[её]нк)/iu.test(title)&&
      title.match(/,\s*(\d{2,3})\s*[×xх]\s*(\d{2,3})\s*(?=,\s*\d+\s*шт\.?$)/iu);
    if(mat)result.dims=mat[1]+' × '+mat[2];
    if(dims)result.dims=dims[1]+' × '+dims[2]+' см';
  }
  if(department==='Наполнители'||department==='Нераспределенное'&&/наполнител/iu.test(title)){
    const pack=title.match(/(?:\s+-\s+|,\s+)(\d[\d,. ]*(?:кг|л)(?:\s*\(\d[\d,. ]*(?:кг|л)\))?(?:\s*[×хx]\s*\d+\s*шт\.?)?)$/iu)?.[1];
    for(const [,n,u] of (pack||'').matchAll(/(\d+(?:[.,]\d+)?)\s*(кг|л)/giu))
      result[u.toLowerCase()==='кг'?'mass':'volume']=n.replace('.',',')+' '+u.toLowerCase();
  }
  return result;
}

// A small dictionary of literal pairs keeps the committed snapshot readable.
// Every row consists of XML offer ID, vendor code, barcode and dictionary IDs.
function parse(bytes){
  valid(bytes.byteLength<=maxBytes);
  const xml=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  const {XMLParser,XMLValidator}=require('fast-xml-parser');
  valid(!/<!ENTITY|<!DOCTYPE/iu.test(xml)&&XMLValidator.validate(xml)===true);
  const doc=new XMLParser({ignoreAttributes:false,parseTagValue:false,parseAttributeValue:false,
    processEntities:false,trimValues:true}).parse(xml).yml_catalog;
  const date=doc?.['@_date'],shop=doc?.shop;
  valid(Number.isFinite(Date.parse(date))&&text(shop?.name).toUpperCase()==='LIGALAP');
  const tree=new Map();
  for(const c of list(shop.categories?.category)){
    const id=c['@_id'],name=label(c['#text']);
    valid(/^\d{1,32}$/.test(id)&&name&&!tree.has(id));
    tree.set(id,{parent:c['@_parentId'],name});
  }
  const groups=new Map();
  for(const [id,node] of tree){
    const path=[node.name];
    let current=node;
    while(current.parent){
      current=tree.get(current.parent);
      valid(current&&path.length<12);
      path.unshift(current.name);
    }
    const [department,section]=path;
    groups.set(id,{department,...(department==='Ветаптека'&&section&&{section})});
  }
  const ids=new Set(),dictionary=[],index=new Map(),rows=[];
  function token(name,value){
    const key=name+'\n'+value;
    if(!index.has(key)){
      valid(dictionary.length<10000);
      index.set(key,dictionary.length);
      dictionary.push([name,value]);
    }
    return index.get(key);
  }
  const offers=list(shop.offers?.offer);
  valid(offers.length&&offers.length<=20000);
  for(const o of offers){
    const id=o['@_id'],sku=code(o.vendorCode),title=text(o.name)||text(o.model);
    const group=groups.get(o.categoryId);
    valid(/^\d{1,32}$/.test(id)&&!ids.has(id)&&title&&group&&/^[\p{L}\d ._+,\/-]{1,96}$/u.test(sku));
    ids.add(id);
    const barcode=text(o.barcode);
    const tags=new Set();
    for(const [k,v] of Object.entries({...group,...measurements(group.department,title)}))tags.add(token(k,v));
    for(const param of list(o.param)){
      const field=text(param['@_name']);
      if(!fields.has(field))continue;
      const val=label(param['#text']);
      if(val)tags.add(token(field,val));
    }
    rows.push([id,sku,/^\d{5,32}$/.test(barcode)?barcode:null,...tags]);
  }
  return {date,dictionary,rows};
}

function lookup(data){
  const ids=new Map(),codes=new Map();
  for(const [id,sku,barcode,...tags] of data.rows){
    const xmlCatalog={features:[]};
    for(const n of tags){
      const pair=data.dictionary[n];
      if(fields.has(pair[0]))xmlCatalog.features.push(pair);
      else xmlCatalog[pair[0]]=pair[1];
    }
    const row={sku,barcode,xmlCatalog};
    ids.set(id,row);
    if(!codes.has(sku))codes.set(sku,[]);
    codes.get(sku).push(row);
  }
  function match(p,duplicates){
    const sku=code(p.sku),barcodes=text(p.barcode).split(/[,; ]+/);
    const sameBarcode=r=>r.barcode&&barcodes.includes(r.barcode);
    // The site binds the package to offer.id. Never silently reassign that
    // package by SKU if its ID disappeared or now conflicts with the SKU.
    if(p.external_id){
      const r=ids.get(String(p.external_id));
      return r&&(!sku||r.sku===sku||sameBarcode(r))?r.xmlCatalog:null;
    }
    const candidates=codes.get(sku);
    if(!candidates)return null;
    if(candidates.length===1&&!duplicates.has(sku)){
      const r=candidates[0];
      if(r.barcode&&barcodes.some(Boolean)&&!sameBarcode(r))return null;
      return r.xmlCatalog;
    }
    const barcodeMatches=candidates.filter(sameBarcode);
    return barcodeMatches.length===1?barcodeMatches[0].xmlCatalog:null;
  }
  function enrich(report){
    const seen=new Set(),duplicates=new Set();
    for(const p of [...report.rows,...(report.excluded||[])]){
      const key=code(p.sku);
      if(seen.has(key))duplicates.add(key);
      seen.add(key);
    }
    const add=p=>({...p,xmlCatalog:match(p,duplicates)});
    return {...report,rows:report.rows.map(add),excluded:(report.excluded||[]).map(add)};
  }
  return {ids,enrich,date:data.date};
}

// XML parsing runs outside the HTTP thread, with bounded memory and duration.
function background(bytes){
  return new Promise((resolve,reject)=>{
    const w=new Worker(__filename,{workerData:{catalogXml:bytes},transferList:[bytes.buffer],
      resourceLimits:{maxOldGenerationSizeMb:150}});
    const timer=setTimeout(()=>w.terminate(),30000);
    w.once('message',resolve);
    w.once('error',reject);
    w.once('exit',()=>{clearTimeout(timer);reject(Error('catalog_xml_stopped'))});
  });
}
function create({url,request=fetch,clock=Date.now,seed=require('./catalogXmlData')}={}){
  let current=lookup(seed),nextAt=0,job;
  const allowed=typeof url==='string'&&/^https:\/\/trade\.kotmatros\.ru\/yandex_market\/[a-zA-Z0-9_-]{1,128}\.xml$/.test(url);
  async function update(){
    const response=await request(url,{method:'GET',credentials:'omit',redirect:'error',
      signal:AbortSignal.timeout(45000),headers:{'If-Modified-Since':new Date(current.date).toUTCString()}});
    if(response.status===304)return;
    if(response.status!==200||!response.body||Number(response.headers.get('content-length'))>maxBytes){
      await response.body?.cancel();
      throw Error('catalog_xml_response');
    }
    let size=0;
    const chunks=[];
    for await(const chunk of response.body){
      size+=chunk.byteLength;
      valid(size<=maxBytes);
      chunks.push(chunk);
    }
    const bytes=new Uint8Array(size);
    let offset=0;
    for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength}
    const newer=lookup(await background(bytes));
    valid(Date.parse(newer.date)>=Date.parse(current.date));
    // Some other exports contain the same articles, but no <param> nodes.
    // Never replace working filters with an otherwise healthy price list.
    let retained=0,withParams=0,keptParams=0;
    for(const [id,item] of current.ids){
      const next=newer.ids.get(id);
      if(next)retained++;
      if(!item.xmlCatalog.features.length)continue;
      withParams++;
      if(next?.xmlCatalog.features.length)keptParams++;
    }
    checkLoss('XML',current.ids.size,retained,20);
    checkLoss('XML params',withParams,keptParams,20);
    current=newer;
  }
  function refresh(){
    if(job)return job;
    if(!allowed||clock()<nextAt)return;
    nextAt=clock()+3*3600000;
    job=update().catch(()=>console.warn('Catalog XML not refreshed, keeping last complete metadata'))
      .finally(()=>{job=null});
    return job;
  }
  return {enrich:report=>current.enrich(report),refresh};
}

if(!isMainThread&&workerData?.catalogXml){
  parentPort.postMessage(parse(workerData.catalogXml));
}else if(require.main===module){
  const {date,dictionary,rows}=parse(require('node:fs').readFileSync(process.argv[2]));
  const entries=values=>values.map(x=>JSON.stringify(x)).join(',\n');
  process.stdout.write("'use strict';\n// Generated with node catalogXml.js FILE.xml > catalogXmlData.js\n"+
    'module.exports={date:'+JSON.stringify(date)+',dictionary:[\n'+entries(dictionary)+
    '],rows:[\n'+entries(rows)+']};\n');
}
module.exports={create,parse};
