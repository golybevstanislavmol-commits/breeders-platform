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
for (const file of scripts) if (!/^delivery(?:Admin|Coverage|SplitEditor|Atlas)\.js\?/.test(file)) add(file, 'text/javascript');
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
  return body.replace(/<script defer[^>]* src="\/(?:logisticsMapLocal|deliveryCoverage|deliverySplitEditor|deliveryAtlas)\.js"><\/script>/g, '')
    .replace(/<div class="dc-top">[\s\S]*?<div class="dc-notes">/, '<div id="dc-root"></div><div class="dc-notes">')
    .replace(/<details id="dc-unmatched"[^>]*>.*?<\/details>/, '')
    .replace('src="/deliveryAdmin.js"', 'src="/logisticsMapLocal.js"');
}

module.exports = {render, assets};
