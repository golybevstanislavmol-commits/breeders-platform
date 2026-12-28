// На рабочем сайте запуск с общедоступным ключом подписи недопустим.
function sessionSecret(env) {
  const local = 'dev-secret-change-me';
  const value = env.SESSION_SECRET;
  if ((env.NODE_ENV === 'production' || env.RAILWAY_ENVIRONMENT_ID) && (!value?.trim() || value.trim() === local)) {
    throw new Error('В production нужен собственный SESSION_SECRET');
  }
  return value || local;
}

// В Railway отсутствие выгрузки не должно перезаписывать настоящий каталог.
function useDemoCatalog(env, feed) {
  return !feed && env.NODE_ENV !== 'production' && !env.RAILWAY_ENVIRONMENT_ID;
}

module.exports = { sessionSecret, useDemoCatalog };

function isPreview(env) {
  return env.LL_MODE === 'preview' || env.RAILWAY_PROJECT_NAME === 'ligalap-v2-test' ||
    env.RAILWAY_GIT_BRANCH === 'integration/ll-v2';
}

// Validate before importing the DB pool. Never print an incoming URL or secret.
function preparePreview(env) {
  const reject = () => { throw new Error('LL_PREVIEW_CONFIG'); };
  if (env.LL_MODE !== 'preview' || env.RAILWAY_ENVIRONMENT_NAME !== 'staging' ||
      env.RAILWAY_PROJECT_NAME !== 'ligalap-v2-test' || env.RAILWAY_SERVICE_NAME !== 'll-preview' ||
      (env.RAILWAY_GIT_BRANCH && env.RAILWAY_GIT_BRANCH !== 'integration/ll-v2')) reject();

  if (!/^postgres(?:ql)?:\/\/postgres:[^\s/:@?#\\]+@postgres\.railway\.internal:5432\/railway$/.test(env.DATABASE_URL)) reject();
  if (!/^[A-Za-z0-9_-]{32,80}$/.test(env.LL_PREVIEW_PASSWORD || '') ||
      (env.SESSION_SECRET?.trim().length || 0) < 32 ||
      env.SESSION_SECRET === env.LL_PREVIEW_PASSWORD) reject();
  const forbidden = /^(ONEC_|SBER_|TBANK_|SMSC?_|TELEGRAM_|SMTP_|MAIL_|EMAIL_|CATALOG_|AWS_|S3_|YANDEX_|DADATA_|KENNEL_DOMAIN$|PG[A-Z_]|NODE_TLS_REJECT_UNAUTHORIZED$)/;
  if (Object.keys(env).some(key => forbidden.test(key) && env[key])) reject();
  if ((env.ADMIN_PHONE || env.ADMIN_PASSWORD) &&
      (env.ADMIN_PHONE !== '70000000000' || !/^[A-Za-z0-9_-]{32,60}$/.test(env.ADMIN_PASSWORD || '') ||
       [env.SESSION_SECRET,env.LL_PREVIEW_PASSWORD].includes(env.ADMIN_PASSWORD))) reject();

  const domain = env.RAILWAY_PUBLIC_DOMAIN || env.RAILWAY_PRIVATE_DOMAIN;
  if (!(env.RAILWAY_PUBLIC_DOMAIN ? /^[a-z0-9-]+\.up\.railway\.app$/.test(domain) :
      domain === 'll-preview.railway.internal')) reject();
  const origin = 'https://' + domain;
  if (env.PUBLIC_URL && env.PUBLIC_URL !== origin) reject();
  env.PUBLIC_URL = origin;
  require('./services/v2/iso').restrictNetwork();
}

module.exports.isPreview = isPreview;
module.exports.preparePreview = preparePreview;
// Only the validated test project or the isolated opt-in local test runner.
module.exports.iamEnabled = (env = process.env) =>
  (env.LL_MODE === 'preview' && env.RAILWAY_PROJECT_NAME === 'ligalap-v2-test' &&
    env.RAILWAY_ENVIRONMENT_NAME === 'staging' && env.RAILWAY_SERVICE_NAME === 'll-preview') ||
  (env.NODE_ENV === 'test' && !env.RAILWAY_ENVIRONMENT_ID && env.LL_IAM === '1');
