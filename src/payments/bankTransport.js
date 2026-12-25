const https = require('node:https');
const tls = require('node:tls');
const { X509Certificate } = require('node:crypto');

const russianRootFingerprint = 'D2:6D:2D:02:31:B7:C3:9F:92:CC:73:85:12:BA:54:10:35:19:E4:40:5D:68:B5:BD:70:3E:97:88:CA:8E:CF:31';
const failure = (code,status) => Object.assign(new Error('Не получен ответ платёжного шлюза.'), {code,status});

function networkCode(err, signal) {
  const code = err?.cause?.code || err?.code;
  if (signal.aborted || err?.name === 'TimeoutError' ||
      ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(code)) {
    return 'timeout';
  }
  if (code === 'tls' || /^(?:ERR_TLS_|ERR_SSL_|CERT_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_(?:GET_ISSUER_CERT|VERIFY_LEAF_SIGNATURE))/.test(code)) {
    return 'tls';
  }
  return 'unknown';
}

async function readJson(stream) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw failure();
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// Доверие дополнительному сертификату ограничено конкретным соединением
// со шлюзом. Общий агент приложения и глобальный список CA не меняем.
function withCertificate(url, options, pem, fingerprint) {
  let ca;
  try {
    const root = new X509Certificate(pem.replace(/(?:\\r)?\\n/g, '\n').trim());
    if (!root.ca || (fingerprint && root.fingerprint256 !== fingerprint)) throw failure();
    ca = tls.rootCertificates.concat(root.toString());
  } catch {
    throw failure('tls');
  }
  return new Promise((resolve, reject) => {
    const req = https.request(url, {
      method: 'POST', headers: options.headers, signal: options.signal, agent: false,
      ca, minVersion: 'TLSv1.2', rejectUnauthorized: true, checkServerIdentity: tls.checkServerIdentity,
    }, response => {
      if (response.statusCode !== 200) {
        response.destroy();
        reject(failure('http',response.statusCode));
        return;
      }
      readJson(response).then(resolve, reject);
    });
    req.once('error', reject);
    req.end(options.body);
  });
}

module.exports = { networkCode, readJson, withCertificate, russianRootFingerprint };
