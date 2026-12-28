'use strict';
// Run with NODE_ENV=test and a loopback TEST_DATABASE_URL. Each run gets a disposable database.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {gzipSync}=require('node:zlib');
const {hash}=require('bcryptjs');
const {purchase}=require('../../../../../test/v2PurchaseFixture');

test('CJM 39 · смена фасовки при накоплении страниц каталога',async t=>{
  assert.equal(process.env.NODE_ENV,'test');
  const {one,base,browser}=await purchase(t);
  const {uid}=await browser('breeder');
  // Time the HTTP body itself, excluding assertions and fixture text processing.
  const password=randomBytes(16).toString('hex');
  const {phone}=await one('UPDATE users SET password_hash=$2 WHERE id=$1 RETURNING phone',uid,await hash(password,4));
  const login=await fetch(base+'/login',{method:'POST',body:new URLSearchParams({phone,password}),
    redirect:'manual',headers:{origin:base}});
  assert.equal(login.status,302);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  await login.arrayBuffer();
  await one('UPDATE products SET active=false');
  const {id}=await one(`WITH catalog AS (
    INSERT INTO products(brand,name,sku,pack,price,category,variant_group,sort)
    SELECT 'Клуб','Корм для собак с говядиной № '||g,(510000+2*g+i)::text,
      pack,price+g,'dry',700+g,g FROM generate_series(1,200) g
      CROSS JOIN (VALUES (0,'10 кг',2500),(1,'15 кг',3500)) AS sizes(i,pack,price)
    RETURNING id,variant_group,pack
  ) SELECT id FROM catalog WHERE variant_group=701 AND pack='15 кг'`);
  async function read(url){
    const begin=performance.now();
    const response=await fetch(url,{cache:'no-store',redirect:'manual',headers:{cookie,'accept-encoding':'identity'}});
    const data=Buffer.from(await response.arrayBuffer());
    const ms=performance.now()-begin;
    assert.equal(response.status,200);
    assert.equal(response.headers.get('content-encoding'),null);
    // Gzip is an estimate for comparison, not a measurement of a deployed proxy.
    return {bytes:data.length,gzipEstimate:gzipSync(data).length,ms,text:data.toString()};
  }
  const tiles=html=>html.match(/<article class="iam-tile"[\s\S]*?<\/article>/g)||[];
  async function pair(p,tileFirst){
    const list=base+'/app/shop?p='+p+'&variant='+id;
    const tile=list+'&tile='+id;
    const [full,part]=tileFirst?[await read(tile),await read(list)].reverse():[await read(list),await read(tile)];
    const cards=tiles(full.text);
    assert.equal(cards.length,36*p);
    const target=cards.find(c=>c.includes('id="item-'+id+'"'));
    assert.ok(target?.includes('15 кг'));
    const payload=JSON.parse(part.text);
    const returned=tiles(payload.html);
    assert.equal(returned.length,1);
    assert.ok(target===payload.html.trim(),'Карточка должна совпадать с полной выдачей');
    const frame=full.text.match(/<section class="iam-shop"[^>]*>/)?.[0];
    for(const key of ['kind','status','context','revision','epoch','cartVersion']){
      const attr=key==='cartVersion'?'cart-version':key;
      const value=frame.match(new RegExp('data-'+attr+'="([^"]+)"'))?.[1];
      assert.ok(value && String(payload[key])===value,'Несовпадение поля '+key);
    }
    assert.ok(part.bytes<full.bytes/10);
    return {p,cards:cards.length,returned:returned.length,cardBytes:Buffer.byteLength(target),
      fullBytes:full.bytes,tileBytes:part.bytes,estimatedGzip:[full.gzipEstimate,part.gzipEstimate],
      fullMs:full.ms,tileMs:part.ms};
  }
  const pages=[1,3,5], samples=[];
  for(const p of pages)await pair(p,false);
  for(let r=0;r<9;r++)for(let i=0;i<3;i++)samples.push(await pair(pages[(r+i)%3],r%2===1));
  for(const p of pages){
    const runs=samples.filter(s=>s.p===p);
    const median=key=>+runs.map(row=>row[key]).sort((a,b)=>a-b)[4].toFixed(1);
    const {fullMs,tileMs,...sizes}=runs[0];
    t.diagnostic(JSON.stringify({...sizes,pairs:runs.length,fullMedianMs:median('fullMs'),tileMedianMs:median('tileMs')}));
  }
});
