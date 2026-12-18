const geo = require('./geo');
const { quote } = require('./engine');

// Только для проверки администратором. Каждый сервис видит только свои ключи.
// Исключаем резервный поиск, чтобы не принять результат DaData за ответ Яндекса.
async function compare(query, config, goods, { env = process.env, request = fetch } = {}) {
  const { YANDEX_SUGGEST_KEY, YANDEX_GEOCODER_KEY, YANDEX_GEOCODER_ENABLED, DADATA_TOKEN, PUBLIC_URL } = env;
  const codes = {}, previous = {};
  const onStatus = (name, code, last) => {
    codes[name] = code;
    if (code === -1) previous[name] = last;
  };
  const yandex = { env: { YANDEX_SUGGEST_KEY, YANDEX_GEOCODER_KEY, YANDEX_GEOCODER_ENABLED, PUBLIC_URL }, request, onStatus };
  let alternatives = [];
  const dadata = { env: { DADATA_TOKEN }, request, onStatus, onSuggestions(items) { alternatives = items; } };
  const input = { street: query };
  const [suggestions, ya, da] = await Promise.all([
    geo.suggest(query, yandex), geo.resolve(input, yandex), geo.resolve(input, dadata),
  ]);
  const now = new Date();
  function result(address, items) {
    const found = address.source !== 'manual';
    return {
      suggestions: items.map(item => item.label),
      address: found ? address : null,
      quote: found ? quote(config, address, goods, now) : null,
    };
  }
  return { codes, previous, yandex: result(ya, suggestions), dadata: result(da, alternatives) };
}

module.exports = { compare };
