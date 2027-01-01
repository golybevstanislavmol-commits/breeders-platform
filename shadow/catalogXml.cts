'use strict';
import type { Row } from './serverTypes.cts';

// Use XML category paths, vendor and every param in their original order.
// Do not import pricing, availability, media, description or purchase data.
const {Worker,workerData,parentPort,isMainThread}: typeof import('node:worker_threads')=require('node:worker_threads');
const {checkLoss}=require('../src/catalogImportGuard');
const maxBytes=24*1024*1024;
const text=(v: Row | string | null | undefined)=>typeof v==='string'?v.trim().normalize('NFC').replace(/\s+/gu,' '):'';
const code=(v: string | null | undefined)=>text(v).toUpperCase();
const list=(value: Row)=>Array.isArray(value)?value:value==null?[]:[value];
function valid(ok: unknown): asserts ok {if(!ok)throw Error('invalid_catalog_xml')}

// Markup in the source is escaped HTML. Keep the text, never an anchor's
// href. Preserve decimal separators, line breaks and comparisons such as <1%.
function plain(value: unknown,maxLength: number){
  valid(typeof value==='string'&&value.length<=maxLength);
  const result=value.replace(/<\/?[a-z][^<>]*>/giu,'').trim();
  valid(!/\/yandex_market\/[^\s<>]*\.xml/iu.test(result));
  return result;
}

// Dictionary entries are literal XML param pairs, including long ingredient
// lists. Reusing an entry never drops repeated values or changes their order.
function parse(bytes: Uint8Array){
  valid(bytes.byteLength<=maxBytes);
  const xml=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  const {XMLParser,XMLValidator}=require('fast-xml-parser');
  valid(!/<!ENTITY|<!DOCTYPE/iu.test(xml)&&XMLValidator.validate(xml)===true);
  const doc=new XMLParser({ignoreAttributes:false,parseTagValue:false,parseAttributeValue:false,
    processEntities:true,htmlEntities:true,trimValues:true}).parse(xml).yml_catalog;
  const date=doc?.['@_date'],shop=doc?.shop;
  valid(Number.isFinite(Date.parse(date))&&text(shop?.name).toUpperCase()==='LIGALAP');
  const tree=new Map();
  for(const c of list(shop.categories?.category)){
    const id=c['@_id'],name=plain(c['#text'],256);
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
    groups.set(id,path);
  }
  const ids=new Set(),dictionary: Row[]=[],index=new Map(),rows=[];
  function token(name: string,value: unknown){
    const key=JSON.stringify([name,value]);
    if(!index.has(key)){
      valid(dictionary.length<50000);
      index.set(key,dictionary.length);
      dictionary.push([name,value]);
    }
    return index.get(key);
  }
  const offers=list(shop.offers?.offer);
  valid(offers.length&&offers.length<=20000);
  for(const o of offers){
    const id=o['@_id'],sku=code(o.vendorCode),path=groups.get(o.categoryId);
    valid(/^\d{1,32}$/.test(id)&&!ids.has(id)&&path&&/^[\p{L}\d ._+,\/-]{1,96}$/u.test(sku));
    ids.add(id);
    const barcode=text(o.barcode),vendor=plain(o.vendor??'',256);
    const params=list(o.param);
    valid(params.length<=512);
    const tags=params.map(param=>{
      const name=plain(param['@_name'],256);
      valid(name);
      return token(name,plain(param['#text']??'',65536));
    });
    rows.push([id,sku,/^\d{5,32}$/.test(barcode)?barcode:null,path,vendor,...tags]);
  }
  return {date,dictionary,rows};
}

function lookup(data: Row){
  const ids=new Map(),codes=new Map();
  for(const [id,sku,barcode,path,vendor,...tags] of data.rows){
    const xmlCatalog={path,features:tags.map((i: number)=>data.dictionary[i])} as Row;
    if(vendor)xmlCatalog.vendor=vendor;
    const row={sku,barcode,xmlCatalog};
    ids.set(id,row);
    if(!codes.has(sku))codes.set(sku,[]);
    codes.get(sku).push(row);
  }
  function match(p: Row,duplicates: Row){
    const sku=code(p.sku),barcodes=text(p.barcode).split(/[,; ]+/);
    const sameBarcode=(r: Row)=>r.barcode&&barcodes.includes(r.barcode);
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
  function enrich(report: Row){
    const seen=new Set(),duplicates=new Set();
    for(const p of [...report.rows,...(report.excluded||[])]){
      const key=code(p.sku);
      if(seen.has(key))duplicates.add(key);
      seen.add(key);
    }
    const add=(p: Row)=>({...p,xmlCatalog:match(p,duplicates)});
    return {...report,rows:report.rows.map(add),excluded:(report.excluded||[]).map(add)};
  }
  return {ids,enrich,date:data.date};
}

// XML parsing runs outside the HTTP thread, with bounded memory and duration.
function background(bytes: Uint8Array<ArrayBuffer>){
  return new Promise<Row>((resolve,reject)=>{
    const w=new Worker(__filename,{workerData:{catalogXml:bytes},transferList:[bytes.buffer],
      resourceLimits:{maxOldGenerationSizeMb:150}});
    const timer=setTimeout(()=>w.terminate(),30000);
    w.once('message',resolve);
    w.once('error',reject);
    w.once('exit',()=>{clearTimeout(timer);reject(Error('catalog_xml_stopped'))});
  });
}
function create({url,request=fetch,clock=Date.now,seed=require('./catalogXmlData.cts'),cache}: { url?: string; request?: typeof fetch; clock?: () => number; seed?: Row; cache?: Row }={}){
  let current=lookup(seed),nextAt=0,job: Promise<unknown> | null | undefined,source='seed';
  const allowed=typeof url==='string'&&/^https:\/\/trade\.kotmatros\.ru\/yandex_market\/[a-zA-Z0-9_-]{1,128}\.xml$/.test(url);
  // Only the validated, parsed metadata is stored. Don't retain the feed
  // URL, raw XML, prices or references to a previously configured feed.
  const slot='catalog/xml/v1';
  const scope=allowed&&require('node:crypto').createHash('sha256').update(url).digest('hex');
  if(scope&&cache){
    try{
      const saved=cache.get(slot);
      if(saved?.scope===scope&&Date.parse(saved.data.date)>=Date.parse(seed.date)){
        const restored=lookup(saved.data);
        valid(restored.ids.size>0&&restored.ids.size===saved.data.rows.length);
        current=restored;
        source='cache';
      }
    }catch{console.warn('Catalog XML cache invalid, using bundled metadata')}
  }
  async function update(){
    const response=await request(url!,{method:'GET',credentials:'omit',redirect:'error',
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
    const parsed=await background(bytes);
    const newer=lookup(parsed);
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
    cache?.set(slot,{scope,data:parsed});
    current=newer;
    source='feed';
  }
  function refresh(){
    if(job)return job;
    if(!allowed||clock()<nextAt)return;
    nextAt=clock()+3*3600000;
    job=update().catch(()=>console.warn('Catalog XML not refreshed, keeping last complete metadata'))
      .finally(()=>{job=null});
    return job;
  }
  return {enrich:(report: Row)=>({...current.enrich(report),xmlAt:current.date,xmlSource:source}),refresh,
    pending:()=>job};
}

if(!isMainThread&&workerData?.catalogXml){
  parentPort!.postMessage(parse(workerData.catalogXml));
}else if(require.main===module){
  const data=parse(require('node:fs').readFileSync(process.argv[2]));
  const {brotliCompressSync,constants}: typeof import('node:zlib')=require('node:zlib');
  const encoded=brotliCompressSync(JSON.stringify(data),{params:{
    [constants.BROTLI_PARAM_QUALITY]:9
  }}).toString('base64');
  const lines=encoded.match(/.{1,120}/g)!.map((chunk: string)=>JSON.stringify(chunk)).join(',\n');
  process.stdout.write("'use strict';\n// Generated with node catalogXml.cts FILE.xml > catalogXmlData.cts\n"+
    "// "+data.date+" · "+data.rows.length+" XML offers · "+data.dictionary.length+" distinct param pairs\n"+
    "const encoded=[\n"+lines+"\n].join('');\n"+
    "module.exports=JSON.parse(require('node:zlib').brotliDecompressSync(Buffer.from(encoded,'base64'),"+
    "{maxOutputLength:32*1024*1024}));\n");
}
module.exports={create,parse};
