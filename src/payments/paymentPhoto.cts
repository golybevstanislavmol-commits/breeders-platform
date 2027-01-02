'use strict';
const { createHash }: typeof import('node:crypto') = require('node:crypto');

// Match the V2 payment thumbnail by its image path, regardless of CDN or size.
// The old payment process has no catalogue jobs, S3 index or shop session.
const roots = ['trade', 'cdn'].map(host => 'https://' + host + '.kotmatros.ru/wa-data/public/shop/products/');
const file = /^((?:\d+\/)+images\/(?:\d+\/)+\d+)\.(253|400|970)\.(?:jpe?g|png|webp)$/i;

function paymentPhoto({image,images}: {image?: unknown; images?: unknown}): string | null {
  for (const source of [image,...(Array.isArray(images) ? images : [])]) {
    if (typeof source !== 'string' || source.length > 512) continue;
    const root = roots.find(base => source.startsWith(base));
    const key = root && file.exec(source.slice(root.length))?.[1];
    if (key) return '/payment-photo/' + createHash('sha256').update('cover:' + key).digest('hex').slice(0,32) + '.webp';
  }
  return null;
}

module.exports = {paymentPhoto};
