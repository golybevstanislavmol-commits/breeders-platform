'use strict';

const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {regionalPlan, mkadTemplate, ckadTemplate, mkadFile, ckadFile} = require('../src/delivery/config');
const {stores} = require('../src/cities');
const warehouseLabel = require('../src/warehouseLabel');
const {regions} = require('../public/districts/index.json');

// Public map files only. The helper scripts are dependencies of the React
// editor and must run in order. No legacy page controller or remote map SDK.
const assets = new Map();
const ui = require('./uiAssets.mts');
const scripts = [
  'deliveryMap.js', 'deliveryNames.js', 'deliveryDistricts.js', 'deliveryOverlap.js',
  'vendor/polygon-clipping.umd.min.js', 'deliveryRings.js', 'deliveryParts.js', 'deliveryCoverageModel.js'
];
const styles = ['deliveryAdmin.css', 'deliveryCoverage.css', 'deliveryMap.css'];
function add(file, type, dir = join(__dirname, '../public')) {
  assets.set('/'+file, {type, body:readFileSync(join(dir, file))});
}
for (const file of scripts) add(file, 'text/javascript');
for (const file of styles) add(file, 'text/css');
for (const code of ['index', ...Object.keys(regions)]) add('districts/'+code+'.json', 'application/json');
for (const file of [mkadFile, ckadFile]) add(file, 'application/geo+json');
add('logisticsMap.css', 'text/css', __dirname);
assets.set('/logisticsMapLocal.js', {type:'text/javascript', body:ui.read('logistics')});

function render({token, config, revision, nonce, status = {}}, layout) {
  const capabilities = {suggestYandex:!!status.suggestYandex, yandex:!!status.yandex, dadata:!!status.dadata};
  const ckad = ckadTemplate(), mkad = mkadTemplate();
  // A matching ring already travels in config. createDraft restores this
  // reference on load. Keep the original when the admin has edited the line.
  for (const preset of [mkad, ckad]) {
    const current = config.zones.find(z => z.id === preset.id);
    if (JSON.stringify(current?.polygon) === JSON.stringify(preset.polygon)) delete preset.polygon;
  }
  return require('./view').helpers.reactScreen('logisticsScreen',{
    screen:'map',layout,token,nonce,warehouses:stores.map(warehouseLabel),
    scripts:[...scripts,'logisticsMapLocal.js'],styles:[...styles,'logisticsMap.css'],
    settings:{config,revision,status:capabilities,ckad,mkad,ckadFile,mkadFile,regionalPlan:regionalPlan()}
  }).content;
}

module.exports = {render, assets};
