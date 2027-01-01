'use strict';
const {readFileSync} = require('node:fs');
const {join} = require('node:path');

function read(name) {
  return readFileSync(join(__dirname, 'dist', name + '.js'), 'utf8');
}
function entry(src, nonce) {
  const {html} = require('./view').helpers;
  return html`<script src="${src}" nonce="${nonce}" defer></script>`;
}
function addressScripts(nonce) {
  return ['/deskAddress.js?v=2', '/deliveryCheckout.js?v=3', '/shopCheckout.js'].map(src => entry(src, nonce));
}
function scripts(src, nonce) {
  const {html} = require('./view').helpers;
  return html`${entry('/uiRuntime.js', nonce)}
    ${entry(src, nonce)}`;
}
// Standalone templates include their own dependencies. When composing a
// full document, put one runtime before every deferred screen entry. Only
// the CSP nonce from the HTTP response can authorize these scripts.
function workspace(body,nonce) {
  const auth=nonce?' nonce="'+nonce+'"':'';
  const head=['/uiRuntime.js','/workspace.js'].map(src=>'<script src="'+src+'"'+auth+' defer></script>').join('');
  return body.replace(/<script src="\/uiRuntime\.js"(?: nonce="[\w-]+")? defer(?:="")?><\/script>/g,'')
    .replace('<head>','<head>'+head);
}
module.exports = {read, entry, scripts, addressScripts, workspace};
