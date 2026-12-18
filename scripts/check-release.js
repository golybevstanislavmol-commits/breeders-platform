// Проверка конфигурации без обращения к сети, файлам .env и рабочей БД.
// В сообщения не попадают значения переменных и текст исключений библиотек.
const { sessionSecret } = require('../src/config');
const { normPhone } = require('../src/input');
const { configuration } = require('../src/onec/metadata');
const { guid } = require('../src/onec/exchange');
const { storage } = require('../src/catalogStorage');
const { mapKey } = require('../src/delivery/mapKey');

function checkRelease(env) {
  const errors = [], warnings = [];
  const has = key => !!env[key]?.trim();
  function requireKeys(keys) {
    const absent = keys.filter(k => !has(k));
    if (absent.length) errors.push('Не заданы ' + absent.join(', '));
    return !absent.length;
  }
  function mapping(key, valid) {
    try {
      const o = JSON.parse(env[key]);
      if (o && !Array.isArray(o) && typeof o === 'object' && Object.keys(o).length &&
          Object.entries(o).every(([k, v]) => valid(k, v))) return;
    } catch { /* Никогда не печатаем исходный JSON. */ }
    errors.push('Проверьте таблицу соответствий ' + key);
  }
  if (env.NODE_ENV !== 'production') errors.push('Ожидается NODE_ENV=production');
  try { sessionSecret({ ...env, NODE_ENV:'production' }); }
  catch { errors.push('Задайте собственный SESSION_SECRET'); }
  if (requireKeys(['DATABASE_URL'])) {
    try {
      const url = new URL(env.DATABASE_URL);
      if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname) throw Error();
    } catch { errors.push('Проверьте формат DATABASE_URL'); }
  }
  if (requireKeys(['PUBLIC_URL'])) {
    try {
      const u = new URL(env.PUBLIC_URL);
      if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || u.pathname !== '/') throw Error();
    } catch { errors.push('Для PUBLIC_URL нужен корневой адрес HTTPS'); }
  }
  if (has('ADMIN_PHONE') || has('ADMIN_PASSWORD')) {
    if (requireKeys(['ADMIN_PHONE', 'ADMIN_PASSWORD']) && !normPhone(env.ADMIN_PHONE)) errors.push('Проверьте ADMIN_PHONE');
    warnings.push('Убедитесь, что ADMIN_PHONE свободен или принадлежит действующему администратору');
  } else warnings.push('Подтвердите доступ действующего администратора до выпуска');

  const s3 = ['BUCKET', 'ENDPOINT', 'REGION', 'ACCESS_KEY_ID', 'SECRET_ACCESS_KEY'].map(k => 'CATALOG_S3_' + k);
  if (s3.some(has)) {
    if (requireKeys(s3)) {
      try { storage(env); } catch { errors.push('Проверьте конфигурацию CATALOG_S3'); }
    }
  } else warnings.push('S3 отключён, фотографии будут загружаться из источника');
  if (has('CATALOG_FEED_HOURS') && !(+env.CATALOG_FEED_HOURS > 0 && +env.CATALOG_FEED_HOURS * 3600000 <= 2147483647)) {
    errors.push('Проверьте интервал CATALOG_FEED_HOURS');
  }
  if (!has('CATALOG_FEED_URL')) warnings.push('Проверьте адрес XML в настройках каталога');
  const sms = ['SMSC_LOGIN', 'SMSC_PASSWORD'];
  requireKeys(sms);
  if (!has('DADATA_TOKEN') && !has('YANDEX_SUGGEST_KEY')) warnings.push('Подсказки адресов выключены');
  if (!has('YANDEX_MAPS_KEY')) warnings.push('Для карты зон нужен YANDEX_MAPS_KEY');
  else if (!mapKey(env)) errors.push('Для YANDEX_MAPS_KEY нужен отдельный браузерный ключ JavaScript API');
  if (has('YANDEX_GEOCODER_ENABLED') && !['0','1'].includes(env.YANDEX_GEOCODER_ENABLED)) {
    errors.push('Укажите 0 или 1 для YANDEX_GEOCODER_ENABLED');
  }
  if (env.YANDEX_GEOCODER_ENABLED === '1') requireKeys(['YANDEX_GEOCODER_KEY']);
  if (has('CATALOG_MAX_LOSS_PERCENT') &&
      !/^(?:[1-9]\d?|100)$/.test(env.CATALOG_MAX_LOSS_PERCENT.trim())) {
    errors.push('Укажите целое число от 1 до 100 для CATALOG_MAX_LOSS_PERCENT');
  }

  const exchange = env.ONEC_ORDER_EXCHANGE === '1';
  const auto = env.ONEC_ORDER_AUTO === '1';
  const enroll = env.ONEC_NEW_CLIENTS === '1';
  const odata = ['ONEC_ODATA_URL', 'ONEC_USER', 'ONEC_PASSWORD'];
  if (exchange || odata.some(has)) {
    if (requireKeys(odata)) {
      try { configuration(env); } catch { errors.push('Проверьте параметры подключения OData'); }
    }
  } else warnings.push('Нет источника оптовых цен и остатков 1С');
  if (auto && !exchange) errors.push('Для ONEC_ORDER_AUTO нужен ONEC_ORDER_EXCHANGE=1');
  if (enroll && !auto) warnings.push('Автопостановка новых клиентов отключена');
  if (exchange) {
    mapping('ONEC_VAT_RATES', (k, v) => guid(k) && [0,5,7,10,20,22].includes(v));
    if (!sms.every(has)) warnings.push('Новый покупатель не сможет подтвердить телефон для обмена');
    if (enroll && auto) mapping('ONEC_PICKUP_WAREHOUSES', (k, v) => k.trim() && guid(v));
    warnings.push('Разрешена запись в 1С. Сверьте очередь, склады и НДС до запуска');
  }
  return { errors, warnings };
}

if (require.main === module) {
  const { errors, warnings } = checkRelease(process.env);
  for (const msg of warnings) console.warn('Проверить — ' + msg);
  for (const msg of errors) console.error('Ошибка — ' + msg);
  if (errors.length) process.exitCode = 1;
  else console.log('Формат проверенных настроек корректен. Подключения и права не проверялись.');
}
module.exports = { checkRelease };
