const { timingSafeEqual, createHash } = require('node:crypto');
const digest = s => createHash('sha256').update(s).digest();

function previewAccess(env) {
  if (!env.LL_PREVIEW_PASSWORD) throw new Error('LL_PREVIEW_CONFIG');
  // Only this declared Railway hostname can display the ordinary guest site.
  // A missing flag, a private address or an old hostname keeps the preview locked.
  const domain = env.RAILWAY_PUBLIC_DOMAIN;
  const publicSite = env.LL_MODE === 'preview' && env.RAILWAY_PROJECT_NAME === 'ligalap-v2-test' &&
    env.RAILWAY_ENVIRONMENT_NAME === 'staging' && env.RAILWAY_SERVICE_NAME === 'll-preview' &&
    /^[a-z0-9-]+\.up\.railway\.app$/.test(domain) && env.LL_PREVIEW_PUBLIC_HOST === domain &&
    env.PUBLIC_URL === 'https://' + domain;
  const expected = digest('Basic ' + Buffer.from('test:' + env.LL_PREVIEW_PASSWORD).toString('base64'));
  return (req, res, next) => {
    res.set({
      'X-Robots-Tag':'noindex, nofollow, noarchive',
      'Cache-Control':'private, no-store',
      'Referrer-Policy':'same-origin',
      'Content-Security-Policy':"default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    });
    if ((req.method === 'GET' || req.method === 'HEAD') && req.path === '/health') return res.send('ok');
    const host = (req.get('host') || '').toLowerCase();
    if (publicSite && req.secure && (host === domain || host === domain + ':443')) return next();
    if (!timingSafeEqual(expected, digest(req.get('authorization') || ''))) {
      return res.set('WWW-Authenticate', 'Basic realm="LigaLap staging"').status(401).send('Тестовый стенд. Требуется пароль.');
    }
    next();
  };
}
module.exports = { previewAccess };
