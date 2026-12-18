const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { setImmediate: nextTurn } = require('node:timers/promises');
const sharp = require('sharp');
const { storage, readImage } = require('../src/catalogStorage');
const { createCatalogImages, download } = require('../src/catalogImages');

const first = 'https://trade.kotmatros.ru/wa-data/public/shop/products/96/04/496/images/7071/7071.970.jpg';
const second = first.replaceAll('7071','7072');
const small = first.replace('.970.', '.400.');
const untrusted = first.replace('trade.kotmatros.ru','example.org');
const db = { query:async () => ({rows:[{image:small,images:[first, second, first]}, {image:null,images:[]}, {image:untrusted}]}) };
const photograph = () => sharp({create:{width:640,height:360,channels:3,background:'orange'}}).jpeg().toBuffer();

test('Обложки сохраняются первыми, копии пропускаются, URL из адресной строки не загружаются', async () => {
  const saved = new Map(), downloads = [];
  let reads = 0;
  const image = await photograph();
  const bucket = {
    list: async () => new Map([...saved.keys()].map(id => [id,Date.now()])),
    put: async (id,bytes) => saved.set(id,bytes),
    get: async id => { reads++; return saved.get(id); }
  };
  const photos = createCatalogImages(bucket, async src => { downloads.push(src); return {bytes:image}; }, 0);
  await photos.sync(db);
  await photos.sync(db);
  assert.deepEqual(downloads,[first,second]);
  assert.equal(photos.status().saved,2);
  assert.equal(photos.status().missing,2);
  assert.equal(photos.url(untrusted,500),untrusted);
  assert.equal(photos.url(first,500),photos.url(small,500));
  const id = photos.url(first,500).split('/')[2];
  const res = { type(){return this;}, set(){return this;}, send:data=>data, sendStatus:n=>n, redirect:(n,url)=>[n,url] };
  const get = (size, ref=id) => photos.serve({params:{id:ref,size}},res);
  assert.equal(await get(499),404);
  assert.equal(await get(500,'unknown'),404);
  const [a,b] = await Promise.all([get(500),get(500)]);
  assert.equal(a,b);
  assert.equal(a,await get(500));
  assert.equal(reads,1);
  const meta = await sharp(a).metadata();
  assert.equal(meta.width,500);
  assert.equal(meta.format,'webp');
  assert.equal((await sharp(await get(970)).metadata()).width,640);
  bucket.get = async () => { throw Error('S3 offline'); };
  assert.deepEqual(await get(800),[302,first]);
  assert.deepEqual(await get(160),[302,small]);
});

async function burst(get) {
  const rows = Array.from({length:37}, (_,i) => ({image:first.replaceAll('7071',String(7071+i))}));
  const ids = rows.map(row => createHash('sha256').update(row.image).digest('hex'));
  const photos = createCatalogImages({
    list:async () => new Map(ids.map(id => [id,Date.now()])),
    get: id => get(ids.indexOf(id))
  });
  await photos.sync({query:async () => ({rows})});
  const res = { type(){return this;}, set(){return this;}, send:data=>data, redirect:(n,url)=>[n,url] };
  return i => photos.serve({params:{id:ids[i],size:160}},res);
}

test('36 разных фото и повторные запросы укладываются в очередь с 12 местами обработки', async () => {
  const image = await photograph(), reads = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const get = await burst(async i => { reads.push(i); await gate; return image; });
  const all = Array.from({length:36}, (_,i) => get(i));
  const duplicate = get(35);
  const overflow = get(36);
  await nextTurn();
  assert.equal(reads.length,12);
  release();
  const result = await Promise.all(all);
  assert.ok(result.every(Buffer.isBuffer));
  assert.equal(await duplicate,result[35]);
  assert.deepEqual(await overflow,[302,small.replaceAll('7071','7107')]);
  assert.deepEqual(reads,Array.from({length:36},(_,i) => i));
});

test('Долгое ожидание даёт запасной адрес, а просроченные задания не читают S3', {timeout:6000}, async () => {
  const image = await photograph(), reads = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const get = await burst(async i => { reads.push(i); await gate; return image; });
  const active = Array.from({length:12},(_,i) => get(i));
  const waiting = get(12);
  let done = false;
  waiting.then(() => { done = true; });
  await nextTurn();
  assert.equal(done,false);
  assert.deepEqual(await waiting,[302,small.replaceAll('7071','7083')]);
  release();
  await Promise.all(active);
  assert.equal(reads.length,12);
  assert.ok(Buffer.isBuffer(await get(12)));
  assert.equal(reads.length,13);
});

test('Сбой S3 освобождает очередь, повторный запрос отсутствующего файла идёт на источник', async () => {
  const image = await photograph(), reads = [];
  const get = await burst(async i => {
    reads.push(i);
    if (i < 12) throw new Error('S3 HTTP 404');
    return image;
  });
  const result = await Promise.all(Array.from({length:13},(_,i) => get(i)));
  assert.deepEqual(result[0],[302,small]);
  assert.ok(Buffer.isBuffer(result[12]));
  assert.deepEqual(await get(0),[302,small]);
  assert.equal(reads.length,13);
});

test('До сохранения работает источник, оборванный файл не попадает в хранилище', async t => {
  const bytes = await photograph();
  t.mock.method(global,'fetch',async src => new Response(src === first ? bytes : bytes.subarray(0,200)));
  const saved = new Map();
  const photos = createCatalogImages({
    list:async () => new Map(), put:async (id,image,type) => { assert.equal(type,'image/jpeg'); saved.set(id,image); }
  }, download, 0);
  await photos.sync(db);
  assert.equal(photos.status().errors,1);
  assert.equal(saved.size,1);
  assert.deepEqual([...saved.values()][0],bytes);
  await assert.rejects(readImage(new Response('bad',{status:500})));
  await assert.rejects(readImage(new Response('bad',{headers:{'Content-Length':'9000000'}})));
  assert.equal(createCatalogImages(null).url(small,500),small);
});

test('Закрытый Railway S3 использует virtual-host, подписанные запросы и все страницы списка', async t => {
  const client = storage({CATALOG_S3_ACCESS_KEY_ID:'key',CATALOG_S3_SECRET_ACCESS_KEY:'secret',
    CATALOG_S3_BUCKET:'example', CATALOG_S3_ENDPOINT:'https://storage.invalid',CATALOG_S3_REGION:'auto'});
  const calls = [];
  t.mock.method(global,'fetch',async req => {
    const url = new URL(req.url);
    assert.equal(url.host,'example.storage.invalid');
    assert.match(req.headers.get('authorization'),/^AWS4-HMAC-SHA256/);
    calls.push(req.method);
    if (url.pathname !== '/') return new Response(await req.text());
    const next = url.searchParams.get('continuation-token');
    return new Response(`<ListBucketResult><IsTruncated>${!next}</IsTruncated>
      <NextContinuationToken>2</NextContinuationToken><Contents><Key>catalog/v1/${next || 1}</Key>
      <LastModified>2026-03-01T10:20:30Z</LastModified></Contents></ListBucketResult>`);
  });
  assert.deepEqual([...(await client.list()).keys()],['1','2']);
  await client.put('one',Buffer.from('test'),'image/jpeg');
  await client.get('one');
  assert.deepEqual(calls,['GET','GET','PUT','GET']);
});

test('Только обложка получает src при открытии каталога', () => {
  const {cardsHtml} = require('../src/shopViews');
  const html = String(cardsHtml([{id:1,brand:'A',name:'B',price:50,image:small,images:[first,second]}],new Map()));
  assert.equal((html.match(/<img src=/g)||[]).length,1);
  assert.equal((html.match(/<img data-photo-src=/g)||[]).length,1);
  assert.match(html,/data-photo-srcset=/);
});
