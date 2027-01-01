'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {cover,photos,imgSrc}=require('../catalogPhotos.mts');
const root='https://trade.kotmatros.ru/wa-data/public/shop/products/';
const cdn=root.replace('trade.','cdn.');
const path='17/67/106717/images/228946/228946.';
const small=root+path+'400.jpg';
const large=root+path+'970.jpg';
const second=cdn+'17/67/106717/images/228947/228947.970.webp';

test('Каталог · обложка из XML и полноразмерные фото каждой фасовки',()=>{
  const p={image:small,images:[large,second,large,cdn+path+'253.jpg',small]};
  assert.equal(cover(p),small);
  assert.deepEqual(photos(p),[large,second]);
  assert.deepEqual(photos({image:small}),[small]);
  assert.deepEqual(photos({image:cdn+path+'253.jpg',images:[cdn+path+'970.jpg']}),[cdn+path+'970.jpg']);
  assert.equal(cover({images:[null,'',second]}),second);
  assert.deepEqual(photos({image:second,images:[large]}),[second,large]);
  assert.equal(cover(null),null);
  assert.deepEqual(photos({images:large}),[]);
});

test('Каталог · CSP и отбор адресов разрешают только публичные фото товаров',()=>{
  assert.deepEqual(imgSrc.split(' '),[root,cdn]);
  const invalid=[
    null,42,[large],{url:large},'file:///etc/passwd','data:image/svg+xml;base64,AAAA',
    'http://127.0.0.1/','https://web.railway.internal/catalog-img/42/500.webp',
    large.replace('https:','http:'),large.replace('trade.',''),large.replace('trade.','fake.'),
    large.replace('.ru/','.ru.example/'),large.replace('.ru/','.ru@evil.test/'),
    large.replace('.ru/','.ru:444/'),large.replace('trade.','user:password@trade.'),
    large.replace('/images/','/../images/'),large.replace('/images/','/%2e%2e/images/'),
    root+'../'+path+'970.png',root+'9/'.repeat(500)+path+'970.png',large.replace('.jpg','.svg'),
    large+'?sig=private',large+'#id',large+'\n',large+'" onerror="alert(1)',large+'\\a',
    '/catalog-img/a/400.webp','//trade.kotmatros.ru/'+path+'400.jpg'
  ];
  for(const src of invalid){
    assert.equal(cover({image:src}),null);
    assert.deepEqual(photos({images:[src]}),[]);
    assert.equal(cover({image:src,images:[second]}),second);
  }
});
