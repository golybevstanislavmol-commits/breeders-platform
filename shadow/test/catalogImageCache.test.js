'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const sharp=require('sharp');
const {create}=require('../catalogImageCache.mts');
const {key,variant}=require('../catalogPhotos.mts');
const src='https://trade.kotmatros.ru/wa-data/public/shop/products/10/11/12/images/13/13.970.jpg';
const small=src.replace('.970.','.400.');
const product={cover:small,photos:[src]};
const snapshot={products:[product],readOnly:true};
const jpeg=()=>sharp({create:{width:970,height:660,channels:3,background:'#3561ab'}}).jpeg().toBuffer();

test('Обложки и оригиналы преобразуются в WebP один раз, кэш доступен после перезапуска',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'ll-webp-')),file=join(dir,'photos.sqlite');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let time=100000000;
  const urls=[],input=await jpeg();
  const options={file,clock:()=>time,request:async(url,opts)=>{
    urls.push(url);
    assert.equal(opts.redirect,'error');
    return new Response(input);
  }};
  let cache=create(options);
  t.after(()=>cache.close());
  const read=w=>cache.get(snapshot,key(src),w);
  const [a,b]=await Promise.all([read(360),read(360)]);
  assert.deepEqual(urls,[small]);assert.equal(a.hit,false);
  assert.deepEqual(a,b);
  const meta=await sharp(a.bytes).metadata();
  assert.equal(meta.format,'webp');assert.equal(meta.width,360);
  // A small cover link and a full gallery link use the same 360px source.
  assert.equal((await cache.get(snapshot,key(small),360)).hit,true);
  assert.equal((await read(500)).original,input.length);
  assert.equal((await read(500)).hit,true);
  assert.deepEqual(urls,[small,src]);
  cache.close();
  cache=create(options);
  const copy=await read(360);
  assert.equal(copy.hit,true);assert.deepEqual(Buffer.from(copy.bytes),a.bytes);
  assert.equal(urls.length,2);
  time+=8*86400000;
  const duringRefresh=await read(360);
  assert.equal(duringRefresh.hit,true);
  assert.deepEqual(Buffer.from(duringRefresh.bytes),a.bytes);
  assert.equal((await read(360)).hit,true);
  assert.equal(urls.length,3);
  const other={...snapshot,products:[]};
  assert.equal(await cache.get(other,key(src),360),null);
});

test('Проверка галереи читает два разных кадра по артикулу и повторно берёт их из кэша',async t=>{
  const input=await jpeg(),second=src.replace('13/13.','14/14.');
  const photos=create({request:async()=>new Response(input)});
  t.after(()=>photos.close());
  const data={...snapshot,products:[{...product,sku:'231251',photos:[src,second]}]};
  assert.equal((await photos.probe(data,['231268'])).samples,0);
  const result=await photos.probe(data,['231251']);
  assert.equal(result.samples,2);
  assert.equal(result.hits,2);
  assert.equal(result.originalBytes,2*input.length);
  assert.ok(result.webpBytes>0&&result.smallBytes>0);
});

test('Сервис читает только известные фото текущего каталога и не кеширует ошибки',async t=>{
  const invalid='http://127.0.0.1/private';
  const requests=[];
  const cache=create({request:async url=>{
    requests.push(url);return new Response('<svg/>',{headers:{'content-type':'image/png'}});
  }});
  t.after(()=>cache.close());
  for(const id of [invalid,'../','c'.repeat(32),key(invalid)]){
    assert.equal(await cache.get({...snapshot,products:[{cover:invalid}]},id,360),null);
  }
  assert.equal(await cache.get(snapshot,key(src),600),null);
  assert.equal(await cache.get({...snapshot,readOnly:false},key(src),160),null);
  assert.deepEqual(requests,[]);
  for(let i=0;i<2;i++)assert.deepEqual(await cache.get(snapshot,key(src),500),{redirect:small});
  assert.deepEqual(requests,[src]);
});

test('Фото требуют входа и отдаются с кэшированием отдельно от страницы',async t=>{
  const input=await jpeg();
  const photos=create({request:async()=>new Response(input)});
  const server=require('../http.cts').web({catalog:()=>snapshot,store:{},photos,status:()=>({}),
    access:{login:async()=>({id:1,epoch:'1'}),current:async()=>true}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{server.close();server.closeAllConnections();photos.close()});
  const origin='http://127.0.0.1:'+server.address().port;
  const url=origin+variant(src).src;
  assert.equal((await fetch(url)).status,403);
  const login=await fetch(origin+'/login',{method:'POST',redirect:'manual',headers:{origin},
    body:new URLSearchParams({phone:'owner',password:'test'})});
  const headers={cookie:login.headers.get('set-cookie').split(';')[0]};
  assert.equal((await fetch(url+'?src=other',{headers})).status,404);
  assert.equal((await fetch(url.replace('500.webp','444.webp'),{headers})).status,404);
  for(const from of ['resize','cache']){
    const r=await fetch(url,{headers});
    assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'image/webp');
    assert.match(r.headers.get('cache-control'),/private, max-age=86400/);
    assert.ok(r.headers.get('server-timing').includes(from));
    const meta=await sharp(Buffer.from(await r.arrayBuffer())).metadata();
    assert.equal(meta.width,500);assert.equal(meta.format,'webp');
  }
});

test('Оплата 230360 · одна обложка для обоих магазинов, без доступа к остальным фото и полным размерам',async t=>{
  const {paymentKey}=require('../catalogPhotos.mts');
  const p=require('../../data/test-catalog.json').find(p=>p.sku==='230360');
  const id=paymentKey(p.image);
  assert.equal(id,'8306504722cc23ba0dffdc29da29a1db');
  assert.equal(paymentKey(p.images[0].replace('cdn.','trade.')),id);
  const calls=[],input=await jpeg();
  const photos=create({request:async url=>{calls.push(url);return new Response(input)}});
  const catalog={readOnly:true,products:[{cover:p.image,photos:p.images}]};
  const server=require('../http.cts').web({catalog:()=>catalog,store:{},photos,status:()=>({}),
    access:{login:async()=>null,current:async()=>false}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();server.closeAllConnections();photos.close()});
  const host='http://127.0.0.1:'+server.address().port;
  const path=host+'/payment-photo/',url=path+id+'.webp';
  for(const bad of [url+'?size=970',path+id+'/970.webp',path+paymentKey(p.images[1])+'.webp',path+key(p.image)+'.webp'])
    assert.equal((await fetch(bad)).status,404);
  assert.equal((await fetch(host+variant(p.image).thumb)).status,403);
  assert.deepEqual(calls,[]);
  const [one,two]=await Promise.all([fetch(url),fetch(url)]);
  assert.equal(one.status,200);
  assert.equal(one.headers.get('content-type'),'image/webp');
  assert.match(one.headers.get('cache-control'),/^public, max-age=86400/);
  assert.equal(one.headers.get('set-cookie'),null);
  const bytes=Buffer.from(await one.arrayBuffer());
  assert.deepEqual(Buffer.from(await two.arrayBuffer()),bytes);
  const meta=await sharp(bytes).metadata();
  assert.equal(meta.width,160);assert.equal(meta.format,'webp');
  assert.equal((await fetch(url,{headers:{'If-None-Match':one.headers.get('etag')}})).status,304);
  assert.ok((await photos.get(catalog,key(p.image),160)).hit);
  assert.deepEqual(calls,[p.image]);
  assert.equal(await photos.thumbnail({readOnly:true,products:[]},id),null);
});

test('Обложки при оплате · при ошибке маленького фото используем только другую версию того же кадра',async t=>{
  const {paymentKey}=require('../catalogPhotos.mts');
  const requests=[],input=await jpeg();
  const cache=create({request:async url=>{
    requests.push(url);return url===src?new Response(input):new Response('',{status:404});
  }});
  t.after(()=>cache.close());
  const id=paymentKey(small);
  assert.ok((await cache.thumbnail(snapshot,id)).bytes);
  assert.equal((await cache.thumbnail(snapshot,id)).hit,true);
  assert.deepEqual(requests,[small,src]);
});

test('Обложки одного большого заказа · параллельные запросы ограничены, не теряют фотографии',async t=>{
  const {paymentKey}=require('../catalogPhotos.mts');
  const input=await jpeg();
  let active=0,peak=0,total=0;
  const cache=create({request:async()=>{
    active++;total++;peak=Math.max(peak,active);
    await new Promise(resolve=>setTimeout(resolve,10));
    active--;return new Response(input);
  }});
  t.after(()=>cache.close());
  const rows=Array.from({length:16},(_,i)=>({cover:small.replace('13/13.',(i+1)+'/'+(i+1)+'.')}));
  const view={readOnly:true,products:rows};
  const results=await Promise.all(rows.map(row=>cache.thumbnail(view,paymentKey(row.cover))));
  assert.equal(total,16);
  assert.ok(peak<=8);
  assert.ok(results.every(x=>x?.bytes));
});
