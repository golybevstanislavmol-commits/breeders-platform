'use strict';

// Independent cache for the V2 public product photos. Only source addresses
// registered by the current catalogue can be read. Browser input is a hash
// and a fixed output width, never a URL or a file name.
const {DatabaseSync}=require('node:sqlite');
const {statfsSync}=require('node:fs');
const {dirname}=require('node:path');
const sharp=require('sharp');
const {key,widths}=require('./catalogPhotos');
const {gallery,cover}=require('./catalogView');
const day=86400000,maxBytes=8*1024*1024;

async function download(src,request){
  const response=await request(src,{redirect:'error',signal:AbortSignal.timeout(4500)});
  if(!response.ok||!response.body||Number(response.headers.get('content-length'))>maxBytes){
    await response.body?.cancel();
    throw Error('photo unavailable');
  }
  let bytes=0;
  const blocks=[];
  for await(const chunk of response.body){
    bytes+=chunk.length;
    if(bytes>maxBytes)throw Error('photo too large');
    blocks.push(chunk);
  }
  const input=Buffer.concat(blocks);
  // Reject non-raster formats before sending any data to the decoder.
  if(!(input[0]===255&&input[1]===216&&input[2]===255)&&
     input.toString('hex',0,8)!=='89504e470d0a1a0a'&&
     !(input.toString('ascii',0,4)==='RIFF'&&input.toString('ascii',8,12)==='WEBP'))throw Error('format');
  return input;
}

function disk(file){
  const db=new DatabaseSync(file);
  // This separate, disposable file never contains orders or credentials.
  db.exec(`PRAGMA page_size=4096; PRAGMA max_page_count=32768;
    PRAGMA cache_size=-8192; PRAGMA journal_mode=MEMORY;
    CREATE TABLE IF NOT EXISTS images (name TEXT PRIMARY KEY, at INTEGER, bytes BLOB, original INTEGER);
    CREATE INDEX IF NOT EXISTS created ON images(at)`);
  const read=db.prepare('SELECT at,bytes,original FROM images WHERE name=?');
  const write=db.prepare('INSERT OR REPLACE INTO images VALUES (?,?,?,?)');
  const prune=db.prepare('DELETE FROM images WHERE name IN (SELECT name FROM images ORDER BY at LIMIT 100)');
  const pages=db.prepare('PRAGMA page_count'),free=db.prepare('PRAGMA freelist_count');
  return {
    get(name){return read.get(name)},
    save(name,at,bytes,original){
      if(file!==':memory:'){
        const {bavail,bsize}=statfsSync(dirname(file));
        if(bavail*bsize<64*1024*1024)return;
      }
      if(pages.get().page_count-free.get().freelist_count>31000)prune.run();
      write.run(name,at,bytes,original);
    },
    close:()=>db.close()
  };
}

function create({file=':memory:',request=fetch,clock=Date.now}={}){
  let cache;
  try{cache=disk(file)}catch{console.warn('Photo cache unavailable, using public originals')}
  const pending=new Map(),failures=new Map();
  let closed=false;
  // Warming priced goods and serving the orderable list can overlap.
  // Cache each allow-list until its product snapshot is discarded.
  const indexes=new WeakMap();
  function index(snapshot){
    if(indexes.has(snapshot.products))return indexes.get(snapshot.products);
    const sources=new Map();
    for(const product of snapshot.products){
      const small=cover(product),photos=gallery(product);
      if(small)sources.set(key(small),{full:small,small});
      for(const [i,full] of photos.entries())
        sources.set(key(full),{full,small:i===0&&small||full});
    }
    indexes.set(snapshot.products,sources);
    return sources;
  }

  const downloads=new Map();
  async function encode(source,width){
    let job=downloads.get(source);
    if(!job){
      job=download(source,request).finally(()=>downloads.delete(source));
      downloads.set(source,job);
    }
    const input=await job;
    const bytes=await sharp(input,{limitInputPixels:12000000,failOn:'warning'}).rotate()
      .resize(width,width,{fit:'inside',withoutEnlargement:true})
      .webp({quality:width===160?78:86,effort:3}).toBuffer();
    return {bytes,original:input.length};
  }

  async function get(snapshot,id,width){
    if(closed||!snapshot?.readOnly||!widths.includes(width))return null;
    const entry=index(snapshot).get(id);
    if(!entry)return null;
    // The cart cover and a gallery can refer to the same thumbnail
    // through different entries. Reuse just that size's actual source.
    const source=width<=360?entry.small:entry.full;
    const name=(width<=360?key(source):id)+'/'+width;
    const fallback={redirect:width<=500?entry.small:entry.full};
    if(!cache)return fallback;
    let saved;
    try{saved=cache.get(name)}catch{return fallback}
    if(saved&&clock()-saved.at<7*day)return {...saved,hit:true};
    // A known image stays usable while one background job refreshes it.
    // Never fall back to an image absent from this catalog's allow-list.
    const usable=saved&&clock()-saved.at<14*day;
    if(pending.has(name))return usable?{...saved,hit:true}:pending.get(name);
    const stale=saved?{...saved,hit:true}:fallback;
    if(pending.size>=8||failures.get(name)>clock())return stale;
    const job=(async()=>{
      try{
        const result=await encode(source,width);
        failures.delete(name);
        if(!closed)try{cache.save(name,clock(),result.bytes,result.original)}catch{/* disk is optional */}
        return {...result,hit:false};
      }catch{
        if(failures.size>=512)failures.delete(failures.keys().next().value);
        failures.set(name,clock()+60000);
        return stale;
      }finally{pending.delete(name)}
    })();
    pending.set(name,job);
    return usable?{...saved,hit:true}:job;
  }

  // Warm just the first screen and common phone sizes. An open catalogue
  // takes precedence over warming. Other packs are prepared on first use.
  async function warm(snapshot){
    const {list}=require('./catalogSearch').search(snapshot,'breeder',{});
    for(const product of list.slice(0,12)){
      if(closed||pending.size>=6)return;
      const src=gallery(product)[0];
      if(src)await Promise.all([360,500].map(width=>get(snapshot,key(src),width)));
    }
  }
  // Private smoke check, returning only aggregate byte counts and hits.
  async function probe(snapshot,skus){
    const stats={samples:0,originalBytes:0,webpBytes:0,hits:0,smallBytes:0};
    const list=snapshot.products;
    const sample=skus?skus.map(sku=>list.find(p=>p.sku===sku)):[list[0],list[Math.floor(list.length/2)],list.at(-1)];
    const frames=new Set(sample.filter(Boolean).flatMap(p=>gallery(p).slice(0,2)));
    for(const frame of frames){
      const id=key(frame);
      const image=await get(snapshot,id,500);
      if(!image?.bytes)continue;
      const again=await get(snapshot,id,500);
      const small=await get(snapshot,id,360);
      stats.samples++;
      stats.originalBytes+=image.original;
      stats.webpBytes+=image.bytes.length;
      stats.smallBytes+=small?.bytes?.length||0;
      if(again?.hit&&Buffer.from(again.bytes).equals(image.bytes))stats.hits++;
    }
    return stats;
  }
  return {get,warm,probe,close(){closed=true;cache?.close()}};
}

module.exports={create};
