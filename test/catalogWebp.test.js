const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const sharp = require('sharp');
const { storage } = require('../src/catalogStorage');
const { createCatalogImages } = require('../src/catalogImages');
const { createWebp } = require('../src/catalogWebp');

const image = 'https://trade.kotmatros.ru/wa-data/public/shop/products/96/04/496/images/7071/7071.970.jpg';
const id = createHash('sha256').update(image).digest('hex');
const db = {query:async () => ({rows:[{image}]})};
async function setup() {
  const values = new Map(), originals = new Map([[id,Date.now()-4000]]);
  const jpeg = await sharp({create:{width:640,height:360,channels:3,background:'orange'}}).jpeg().toBuffer();
  const calls = {reads:0, variants:0, writes:0};
  const bucket = {
    async list(){return new Map(originals);},
    async get(){calls.reads++; return jpeg;},
    async listWebp(){return new Map(Array.from(values, ([name,obj])=>[name,obj.modified]));},
    async getWebp(id,size,version){
      calls.variants++;
      const obj=values.get(id+'/'+size+'.webp');
      if(!obj) throw Error('S3 HTTP 404');
      return obj.version===version?obj.bytes:null;
    },
    async putWebp(id,size,version,bytes){
      calls.writes++;
      values.set(id+'/'+size+'.webp',{version,bytes,modified:Date.now()});
    }
  };
  return {values,bucket,originals,calls};
}
async function waitFor(fn) {
  for(let i=0;i<500;i++) {
    if(fn()) return;
    await delay(10);
  }
  assert.fail('Истекло ожидание копий');
}
async function open(bucket) {
  const photos=createCatalogImages(bucket);
  await photos.sync(db);
  await waitFor(()=>photos.status().webp?.running===false);
  return photos;
}
async function fetchPhoto(photos,size,v) {
  const headers={};
  const res={ type(){return this;}, set(k,val){headers[k]=val;return this;},send:data=>data,
    sendStatus:n=>n,redirect:(n,url)=>[n,url] };
  const data=await photos.serve({params:{id,size},query:{v}},res);
  return {data,headers};
}

test('В фоне читается один оригинал для пяти размеров. Повторный запуск использует готовые S3-копии',async () => {
  const {bucket,originals,values,calls}=await setup();
  const first=await open(bucket);
  assert.deepEqual(first.status().webp,{saved:5,total:5,errors:0,running:false});
  assert.equal(calls.reads,1);
  assert.equal(calls.writes,5);
  for (const w of [160,360,500,800,970]) {
    const meta=await sharp(values.get(id+'/'+w+'.webp').bytes).metadata();
    assert.equal(meta.width,Math.min(w,640));
    assert.equal(meta.format,'webp');
  }
  const next=await open(bucket);
  assert.equal(calls.reads,1);
  assert.equal(calls.writes,5);
  const v=String(originals.get(id));
  assert.equal(next.url(image,360),'/catalog-img/'+id+'/360.webp?v='+v);
  const {data,headers}=await fetchPhoto(next,360,v);
  assert.match(headers['Server-Timing'],/desc="s3"/);
  assert.match(headers['Cache-Control'],/immutable/);
  const hit=await fetchPhoto(next,360,'old');
  assert.match(hit.headers['Server-Timing'],/desc="memory"/);
  assert.doesNotMatch(hit.headers['Cache-Control'],/immutable/);
  assert.equal(data,hit.data);
  assert.deepEqual(calls,{reads:1,variants:1,writes:5});
  assert.equal((await fetchPhoto(next,321)).data,404);
});

test('Обновление исходника меняет URL и заменяет готовые размеры. Сбой чтения копии не удаляет оригинал',async () => {
  const {bucket,originals,values,calls}=await setup();
  const photos=await open(bucket);
  const url=photos.url(image,500);
  await fetchPhoto(photos,500);
  originals.set(id,Date.now());
  await photos.sync(db);
  await waitFor(()=>!photos.status().webp.running);
  assert.notEqual(photos.url(image,500),url);
  assert.equal(calls.writes,10);
  assert.equal(values.size,5);
  values.delete(id+'/500.webp');
  const fallback=await fetchPhoto(photos,500);
  assert.match(fallback.headers['Server-Timing'],/desc="resize"/);
  assert.ok(Buffer.isBuffer(fallback.data));
  await waitFor(()=>photos.status().webp.saved===5);
  assert.equal(calls.writes,11);
  assert.equal(photos.status().saved,1);
  values.get(id+'/360.webp').version=1;
  assert.match((await fetchPhoto(photos,360)).headers['Server-Timing'],/desc="resize"/);
  assert.equal(values.get(id+'/360.webp').version,originals.get(id));
  assert.match((await fetchPhoto(photos,800)).headers['Server-Timing'],/desc="s3"/);
});

test('Переиндексация S3 подхватывает новые источники, повторяет только пропуски и выдерживает отказ списка',async () => {
  const {bucket,originals,values}=await setup();
  let unblock;
  const gate=new Promise(resolve=>{unblock=resolve;});
  let fail=true;
  const realPut=bucket.putWebp;
  bucket.putWebp=async (id,w,...rest)=>{
    if (fail && w===160) throw Error('offline');
    return realPut(id,w,...rest);
  };
  const cache=createWebp(bucket,[160,360],async()=>{await gate;return Buffer.from('mock');},()=>false);
  const initial=cache.update(originals,originals);
  await delay(10);
  const next=new Map([['new',Date.now()]]);
  const ongoing=cache.update(next,next);
  unblock();
  await Promise.all([initial,ongoing]);
  assert.deepEqual([...values.keys()],['new/360.webp']);
  assert.equal(cache.status().errors,1);
  fail=false;
  await cache.update(next,next);
  assert.equal(cache.status().saved,2);
  assert.equal(values.size,2);
  const saved=bucket.listWebp;
  bucket.listWebp=async()=>{throw Error('offline');};
  const photo=createCatalogImages(bucket);
  await photo.sync(db);
  await waitFor(()=>photo.status().webp?.unavailable);
  assert.ok(Buffer.isBuffer((await fetchPhoto(photo,500)).data));
  bucket.listWebp=saved;
  await photo.sync(db);
  await waitFor(()=>photo.status().webp?.saved===5);
});

test('S3 хранит WebP отдельно, подписывает версию и отбрасывает несвежую копию',async t=>{
  const client=storage({CATALOG_S3_ACCESS_KEY_ID:'key',CATALOG_S3_SECRET_ACCESS_KEY:'secret',
    CATALOG_S3_BUCKET:'example',CATALOG_S3_ENDPOINT:'https://storage.invalid',CATALOG_S3_REGION:'auto'});
  const name=id+'/500.webp';
  t.mock.method(global,'fetch',async req=>{
    const url=new URL(req.url);
    assert.equal(url.host,'example.storage.invalid');
    if(url.pathname==='/'){
      assert.equal(url.searchParams.get('prefix'),'catalog/webp-v1/');
      return new Response('<ListBucketResult><Contents><Key>catalog/webp-v1/'+name+'</Key><LastModified>2026-03-01T10:20:30Z</LastModified></Contents></ListBucketResult>');
    }
    assert.equal(url.pathname,'/catalog/webp-v1/'+name);
    if(req.method==='PUT'){
      assert.equal(req.headers.get('content-type'),'image/webp');
      assert.equal(req.headers.get('x-amz-meta-source-version'),'22');
      assert.match(req.headers.get('authorization'),/x-amz-meta-source-version/);
    }
    return new Response('body',{headers:{'x-amz-meta-source-version':'22'}});
  });
  assert.deepEqual([...(await client.listWebp()).keys()],[name]);
  await client.putWebp(id,500,22,Buffer.from('body'));
  assert.equal(String(await client.getWebp(id,500,22)),'body');
  assert.equal(await client.getWebp(id,500,21),null);
});
