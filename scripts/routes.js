// Снимаем реальный порядок регистрации без открытия порта, миграций и фоновых задач.
const express = require('express');
const { MemoryStore } = require('express-session');
const { createApp } = require('../src/app');
const { auth, admin } = require('../src/http/access');

function inventory() {
  const app = express();
  const routes = [];
  for (const method of ['get', 'post', 'put', 'patch', 'delete', 'use']) {
    const register = app[method];
    app[method] = function (path, ...handlers) {
      // app.get('setting') читает настройку Express. Общие app.use без пути пропускаем.
      if ((typeof path === 'string' || path instanceof RegExp) && handlers.length) {
        const chain = handlers.flat().map(h => h === auth ? 'auth' : h === admin ? 'admin' : '-');
        routes.push([method, String(path), chain.join(',')]);
      }
      return register.call(this, path, ...handlers);
    };
  }
  createApp({ app, store: new MemoryStore() });
  return routes;
}

function markdown(routes) {
  const endpointCount = routes.filter(([method]) => method !== 'use').length;
  return [
    '# Карта HTTP-маршрутов',
    '',
    '[Архитектура](architecture.md) · [Роли](club.md) · [Заказы](commerce.md)',
    '',
    `В порядке регистрации — ${endpointCount} обработчиков и ${routes.length - endpointCount} подключений middleware по префиксу.`,
    '`auth` требует входа, `admin` проверяет признак администратора. `-` обозначает прочий обработчик.',
    'Проверки на префиксе `USE` действуют и на последующие вложенные маршруты. ' +
      'Права менеджера, владение объектом, токены форм и условия внутри функций здесь не показаны.',
    '',
    'Список формирует `npm run routes`. После изменения маршрутов проверьте разницу в Git и запустите `npm test`.',
    '',
    '| Метод | Путь | Цепочка |',
    '|---|---|---|',
    ...routes.map(([method, path, chain]) =>
      `| ${method.toUpperCase()} | \`${path.replaceAll('|', '\\|')}\` | \`${chain}\` |`),
    '',
  ].join('\n');
}

if (require.main === module) {
  require('node:fs').writeFileSync(require('node:path').join(__dirname, '../docs/routes.md'), markdown(inventory()));
}
module.exports = { inventory, markdown };
