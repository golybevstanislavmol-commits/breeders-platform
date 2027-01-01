'use strict';
const {readFileSync} = require('node:fs');
const {join} = require('node:path');

function read(name) {
  return readFileSync(join(__dirname, 'dist', name + '.js'), 'utf8');
}
function scripts(src, nonce) {
  const {html} = require('./view').helpers;
  return html`<script src="/uiRuntime.js" nonce="${nonce}" defer></script>
    <script src="${src}" nonce="${nonce}" defer></script>`;
}
module.exports = {read, scripts};
