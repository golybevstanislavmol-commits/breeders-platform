// Это единственный ключ, который можно передать в браузер администратора.
// Не публикуем настройку, если в неё скопировали серверный ключ адресов.
function mapKey(env = process.env) {
  const key = env.YANDEX_MAPS_KEY?.trim();
  if (!key || !/^[a-z0-9_-]+$/i.test(key)) return '';
  for (const name of ['YANDEX_GEOCODER_KEY', 'YANDEX_SUGGEST_KEY', 'DADATA_TOKEN']) {
    if (env[name]?.trim() === key) return '';
  }
  return key;
}

module.exports = { mapKey };
