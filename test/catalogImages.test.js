const test = require('node:test');
const assert = require('node:assert/strict');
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
