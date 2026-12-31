'use strict';

const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {adminView, scripts, styles} = require('../src/delivery/adminView');
const {mkadFile, ckadFile} = require('../src/delivery/config');
const {regions} = require('../public/districts/index.json');

// Public map files only. Neither URL paths nor saved configuration supply filenames.
const assets = new Map();
function add(name, type, dir = join(__dirname, '../public')) {
  const file = name.split('?')[0];
  assets.set('/'+file, {type, body:readFileSync(join(dir, file))});
}
for (const file of scripts) add(file, 'text/javascript');
for (const file of styles) add(file, 'text/css');
for (const code of ['index', ...Object.keys(regions)]) add('districts/'+code+'.json', 'application/json');
for (const file of [mkadFile, ckadFile]) add(file, 'application/geo+json');
add('logisticsMap.css', 'text/css', __dirname);
add('logisticsMapLocal.js', 'text/javascript', __dirname);

function render({token, config, revision, nonce, status = {}}) {
  const capabilities = {suggestYandex:!!status.suggestYandex, yandex:!!status.yandex, dadata:!!status.dadata};
  return String(adminView({token, config, revision, nonce, status:capabilities, offline:true}));
}

module.exports = {render, assets};
