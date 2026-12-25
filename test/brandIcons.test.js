const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const sharp = require('sharp');
const { brandIcons } = require('../src/brandIcons');
const { layout, manifest } = require('../src/views');
const { publicGallery, publicNotFound } = require('../src/siteViews');
const { subdomainRouter } = require('../src/site');

test('Кабинет и сайты питомников подключают общий SVG и запасные PNG с версией', () => {
  for (const page of [layout({}), publicGallery({ s:{ title:'Питомник', base:'' }, photos:[] }), publicNotFound()]) {
    const head = String(page).split('</head>')[0];
    assert.ok(head.includes(String(brandIcons)));
    assert.match(head, /href="\/brand\/cat\.svg\?v=\d+"/);
    assert.match(head, /href="\/icons\/favicon-32\.png\?v=\d+"/);
    assert.match(head, /href="\/icons\/apple-touch-icon\.png\?v=\d+"/);
  }
});

test('У иконок браузера и приложения прозрачный фон и видимая картинка', async () => {
  const { icons, shortcuts } = manifest();
  const files = new Map([['/icons/favicon-32.png',32], ['/icons/apple-touch-icon.png',180]]);
  for (const {src, sizes} of [...icons, ...shortcuts.flatMap(s => s.icons)]) {
    assert.match(src, /\.png\?v=\d+$/);
    files.set(src.split('?')[0], Number(sizes.split('x')[0]));
  }
  for (const [file, size] of files) {
    const image = sharp(path.join(__dirname, '..', 'public', file));
    const { width, height, hasAlpha } = await image.metadata();
    assert.deepEqual([width,height,hasAlpha], [size,size,true], file);
    const { min, max } = (await image.stats()).channels[3];
    assert.deepEqual([min,max], [0,255], file);
  }
});

test('На поддомене питомника из /icons/ доступны только две иконки из шапки', t => {
  const before = process.env;
  t.after(() => { process.env = before; });
  process.env = { ...before, KENNEL_DOMAIN:'club.example', PUBLIC_URL:'https://www.club.example' };
  const route = url => subdomainRouter(
    { method:'GET', url, get:() => 'kennel.club.example' },
    { redirect:status => status }, () => 200
  );
  for (const url of ['/brand/cat.svg?v=2', '/favicon.ico', '/icons/favicon-32.png?v=2', '/icons/apple-touch-icon.png'])
    assert.equal(route(url), 200, url);
  for (const url of ['/icons/icon-192.png', '/icons/favicon-32.png/other', '/icons/other.png'])
    assert.equal(route(url), 302, url);
});
