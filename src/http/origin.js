// Учитываем внешний адрес приложения, даже когда TLS заканчивается на прокси.
// Адрес поддомена определяет subdomainRouter по Host, без X-Forwarded-Host.
function originGuard(env) {
  const strict = env.NODE_ENV === 'production' || !!env.RAILWAY_ENVIRONMENT_ID;
  const club = env.PUBLIC_URL ? new URL(env.PUBLIC_URL) : null;
  return (req, res, next) => {
    const reject = () => res.status(403).send('Запрос отклонён. Откройте страницу сайта заново.');
    const host = String(req.get('Host') || '').toLowerCase();
    const read = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (read && req.path === '/health') return next();
    if (!req.kennelSub && club && host !== club.host) return reject();

    // Уведомления сервера Telegram проходят отдельную проверку пути и секретного заголовка.
    if (req.method === 'POST' && /^\/tg\/hook\/[^/]+$/.test(req.path)) return next();
    // Этот переход из профиля также создаёт код привязки.
    if (read && !/^\/app\/telegram\/link\/?$/i.test(req.path)) return next();
    const site = req.get('Sec-Fetch-Site');
    if (site === 'cross-site' || site === 'same-site') return reject();

    // Учитываем схему, домен и порт. Соседний питомник не может отправлять
    // запросы в кабинет пользователя даже при совпадении родительского домена.
    if (strict && (!club || club.protocol !== 'https:')) return reject();
    const expected = req.kennelSub ? 'https://' + host : club?.origin || req.protocol + '://' + host;
    const origin = req.get('Origin');
    if (origin !== undefined) return origin === expected ? next() : reject();
    const ref = req.get('Referer');
    if (ref !== undefined) {
      try { if (new URL(ref).origin === expected) return next(); } catch { /* неверный адрес */ }
      return reject();
    }
    // В т. ч. локальные тесты и клиенты, у которых браузер отключил Referer.
    return !strict || site === 'same-origin' ? next() : reject();
  };
}

module.exports = { originGuard };
