'use strict';

const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {adminView, scripts, styles} = require('../src/delivery/adminView');
const {mkadFile, ckadFile} = require('../src/delivery/config');
const {regions} = require('../public/districts/index.json');

// Public map files only. Neither URL paths nor saved configuration supply filenames.
const assets = new Map();
const ui = require('./uiAssets');
function add(name, type, dir = join(__dirname, '../public')) {
  const file = name.split('?')[0];
  assets.set('/'+file, {type, body:readFileSync(join(dir, file))});
}
for (const file of scripts) if (!file.startsWith('deliveryAdmin.js?')) add(file, 'text/javascript');
for (const file of styles) add(file, 'text/css');
for (const code of ['index', ...Object.keys(regions)]) add('districts/'+code+'.json', 'application/json');
for (const file of [mkadFile, ckadFile]) add(file, 'application/geo+json');
add('logisticsMap.css', 'text/css', __dirname);
assets.set('/logisticsMapLocal.js', {type:'text/javascript', body:ui.read('logistics')});

function render({token, config, revision, nonce, status = {}}) {
  const capabilities = {suggestYandex:!!status.suggestYandex, yandex:!!status.yandex, dadata:!!status.dadata};
  // Keep the shared SSR shells and polygon libraries. The React controller
  // initializes the map after its helpers, replacing the legacy page script.
  const body = String(adminView({token, config, revision, nonce, status:capabilities, offline:true}));
  return body.replace(/<script defer[^>]* src="\/logisticsMapLocal\.js"><\/script>/, '')
    .replace('src="/deliveryAdmin.js"', 'src="/logisticsMapLocal.js"');
}

module.exports = {render, assets};
