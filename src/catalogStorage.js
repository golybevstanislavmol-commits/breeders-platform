// Закрытый Railway Bucket. Подпись и ключи остаются на сервере.
const { AwsClient } = require('aws4fetch');
const { XMLParser } = require('fast-xml-parser');

const prefix = 'catalog/v1/';
const maxBytes = 8 * 1024 * 1024;
async function readImage(response) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw new Error('image HTTP ' + response.status);
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new Error('image too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function storage(env = process.env) {
  const { CATALOG_S3_ACCESS_KEY_ID: accessKeyId, CATALOG_S3_SECRET_ACCESS_KEY: secretAccessKey,
    CATALOG_S3_BUCKET: bucket, CATALOG_S3_ENDPOINT: endpoint, CATALOG_S3_REGION: region } = env;
  if (!bucket || !endpoint || !accessKeyId || !secretAccessKey || !region) return null;
  const host = new URL(endpoint);
  if (host.protocol !== 'https:' || !/^[a-z0-9-]+$/.test(bucket)) throw new Error('Invalid catalog bucket');
  host.hostname = bucket + '.' + host.hostname;
  const client = new AwsClient({ accessKeyId, secretAccessKey, region, service:'s3', retries:0 });

  async function request(path, init = {}) {
    const response = await client.fetch(host.origin + '/' + path, {
      signal: AbortSignal.timeout(8000), redirect:'error', ...init
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('S3 HTTP ' + response.status);
    }
    return response;
  }

  return {
    async list() {
      const known = new Map();
      const parser = new XMLParser({ parseTagValue:false, isArray:name => name === 'Contents' });
      const query = new URLSearchParams({ 'list-type':'2', prefix });
      for (;;) {
        const response = await request('?' + query);
        const page = parser.parse(await response.text()).ListBucketResult;
        for (const row of page.Contents || []) {
          if (row.Key.startsWith(prefix)) known.set(row.Key.slice(prefix.length), Date.parse(row.LastModified));
        }
        if (page.IsTruncated !== 'true') return known;
        const token = page.NextContinuationToken;
        if (!token || token === query.get('continuation-token')) throw new Error('S3 pagination');
        query.set('continuation-token', token);
      }
    },
    async get(id) { return readImage(await request(prefix + id)); },
    async put(id, body, type) {
      const response = await request(prefix + id, { method:'PUT', body, headers:{'Content-Type':type} });
      await response.body?.cancel();
    }
  };
}
module.exports = { storage, readImage };
