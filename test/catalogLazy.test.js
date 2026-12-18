const test = require('node:test');
const assert = require('node:assert/strict');
const images = require('../src/catalogImages');
const { cardsHtml, productPage } = require('../src/shopViews');

function item(id) {
  const image = `/test/${id}.970.jpg`;
  return { id, brand:'Клуб', name:'Сухой корм', pack:id+' кг', price:500, image, images:[image, `/test/${id}-2.970.jpg`] };
}
const grouped = { ...item(1), variants:[item(1), item(2)] };
const list = [grouped, item(3), item(4)];
const render = options => String(cardsHtml(list, new Map(), null, options));

test('Сразу доступна первая обложка, остальным хватает одного резервного изображения без JS', () => {
  const page = render();
  const active = page.replace(/<noscript>.*?<\/noscript>/gs, '');
  assert.equal(active.match(/<img src=/g).length,1);
  assert.match(active,/<img src="\/test\/1.970.jpg"[^>]+loading="eager" fetchpriority="high"/);
  assert.equal(active.match(/<img data-photo-src=/g).length,7);
  assert.match(active,/<template class="pack-photos">[^]*?<img data-photo-src="\/test\/2.970.jpg"/);
  assert.equal(page.match(/<noscript><img src=/g).length,2);
  assert.match(page,/<noscript><img src="\/test\/3.970.jpg"/);
  assert.doesNotMatch(page,/<noscript><img src="\/test\/2.970.jpg"/);
  const noFirst = String(cardsHtml([{...item(5),images:[],image:null},item(6)],new Map()));
  assert.match(noFirst,/<img src="\/test\/6.970.jpg"[^>]+fetchpriority="high"/);
});

test('Новая порция ждёт наблюдателя, старые версии по-прежнему получают src обложек', () => {
  assert.doesNotMatch(render({append:true}), /<img src=|<noscript>|fetchpriority/);
  const old = render({append:true,lazyCovers:false});
  assert.equal(old.match(/<img src=/g).length,4); // Три на экране и одна в шаблоне.
  assert.match(old,/<template class="pack-photos"><\/template>/);
  const legacy = render({append:true,lazyCovers:false,legacyGallery:true});
  assert.equal(legacy.match(/<img src=/g).length,5);
  assert.doesNotMatch(legacy,/<template class="pack-photos"><\/template>/);
});

test('Размеры WebP доступны для обложек, слайдов и главного фото товара', t => {
  t.mock.method(images,'url',(src,size) => '/catalog-img/' + src.split('/').pop() + '/' + size + '.webp?v=10');
  const page = render();
  const detail = String(productPage({p:item(1),facets:{},cart:new Map(),related:[item(3)]}));
  for (const width of [160,360,500,800,970]) {
    const suffix = '/' + width + '.webp?v=10 ' + width + 'w';
    assert.ok(page.includes('1.970.jpg' + suffix));
    assert.ok(page.includes('1-2.970.jpg' + suffix));
    assert.ok(detail.includes('1.970.jpg' + suffix));
    assert.ok(detail.includes('1-2.970.jpg' + suffix));
  }
  assert.match(detail,/<img class="g-big"[^>]+srcset="[^"]+"[^>]+loading="eager" fetchpriority="high"/);
  assert.equal(detail.match(/fetchpriority="high"/g).length,1);
  assert.match(detail,/<button[^>]+data-srcset="[^"]+1-2.970.jpg\/970.webp\?v=10 970w"/);
});
