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
function scripts(src, nonce) {
  const {html} = require('./view').helpers;
  return html`${entry('/uiRuntime.js', nonce)}
    ${entry(src, nonce)}`;
}
module.exports = {read, entry, scripts};
