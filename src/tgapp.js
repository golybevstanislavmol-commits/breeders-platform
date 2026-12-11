// Кабинет внутри Telegram (Telegram Mini App).
// Бот открывает /tg кнопкой меню или кнопкой в сообщении. Страница берёт подписанные данные
// Telegram (initData), сервер проверяет подпись токеном бота и входит в аккаунт, к которому
// привязан этот Telegram. Если не привязан — один раз обычный вход или регистрация,
// после этого кабинет открывается в Telegram сам.
const crypto = require('crypto');
const express = require('express');
const { pool } = require('./db');

const PROD = process.env.NODE_ENV === 'production';
const MAX_AGE = 24 * 3600; // initData старше суток не принимаем

// Короткие имена разделов для кнопок бота и ссылок t.me/<бот>?startapp=<имя>.
const SECTIONS = {
  home: '/app', shop: '/app/shop', cart: '/app/cart', orders: '/app/orders', points: '/app/points',
  litters: '/app/litters', reviews: '/app/reviews', invite: '/app/invite', profile: '/app/profile',
  site: '/app/site', calendar: '/app/site/calendar', inquiries: '/app/site/inquiries?f=new', admin: '/admin',
};
const target = (to) => SECTIONS[String(to || '').replace(/[^a-z]/g, '')] || '/app';

// Проверка подписи по https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
function verifyInitData(initData, token, now = Date.now() / 1000) {
  if (!token || typeof initData !== 'string' || !initData || initData.length > 4096) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) return null;
  params.delete('hash');
  const check = [...params.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const key = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  const calc = crypto.createHmac('sha256', key).update(check).digest();
  if (!crypto.timingSafeEqual(calc, Buffer.from(hash, 'hex'))) return null;
  const authDate = Number(params.get('auth_date'));
  if (!authDate || now - authDate > MAX_AGE || authDate - now > 300) return null;
  let user;
  try { user = JSON.parse(params.get('user') || 'null'); } catch { return null; }
  if (!user || !Number.isSafeInteger(user.id)) return null;
  return { user, startParam: params.get('start_param') || null };
}

// Сессия, открытая из Telegram: в веб-версии Telegram кабинет живёт во фрейме,
// поэтому cookie нужна с SameSite=None. Такие сессии дополнительно защищены проверкой Origin.
function markTg(req, tgId) {
  req.session.tg = true;
  req.session.tgId = tgId;
  if (PROD) { req.session.cookie.sameSite = 'none'; req.session.cookie.secure = true; }
}

// Привязать Telegram к аккаунту, чтобы дальше входить без пароля.
async function linkLogin(uid, tgId) {
  await pool.query('UPDATE users SET tg_user_id=NULL WHERE tg_user_id=$1 AND id<>$2', [tgId, uid]);
  await pool.query('UPDATE users SET tg_user_id=$2, tg_auto=true WHERE id=$1', [uid, tgId]);
}

// Чей это Telegram: сначала по входу из Telegram, затем по подключённым уведомлениям
// (в личном чате id чата совпадает с id пользователя Telegram).
async function findUser(tgId) {
  const byLogin = (await pool.query('SELECT id, is_admin FROM users WHERE tg_user_id=$1', [tgId])).rows[0];
  if (byLogin) return byLogin;
  return (await pool.query('SELECT id, is_admin FROM users WHERE tg_chat_id=$1 AND tg_user_id IS NULL AND tg_auto ORDER BY id LIMIT 1', [tgId])).rows[0];
}

// POST из сессии Telegram принимаем только со своего сайта.
function originGuard(req, res, next) {
  if (!req.session || !req.session.tg || ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const host = req.get('host');
  const sameHost = (v) => { try { return new URL(v).host === host; } catch { return false; } };
  const origin = req.get('Origin');
  if (origin && origin !== 'null') return sameHost(origin) ? next() : res.status(403).send('Запрос отклонён');
  const ref = req.get('Referer');
  if (ref) return sameHost(ref) ? next() : res.status(403).send('Запрос отклонён');
  return origin === 'null' ? res.status(403).send('Запрос отклонён') : next();
}

const PAGE = `<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Клуб заводчиков</title>
<script src="https://telegram.org/js/telegram-web-app.js"></script>
<style>
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center; background:#F6FAFD;
    font:16px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color:#14202E; text-align:center; }
  .box { padding:24px; max-width:340px; }
  .spin { width:36px; height:36px; margin:0 auto 16px; border:3px solid #d8e6f2; border-top-color:#2a8bd8; border-radius:50%; animation:s 1s linear infinite; }
  @keyframes s { to { transform:rotate(360deg); } }
  a { color:#2a8bd8; font-weight:600; }
</style></head>
<body><div class="box"><img src="/icons/icon-192.png" width="72" height="72" alt="" style="border-radius:18px;margin-bottom:16px">
<div class="spin"></div><p id="msg">Открываем кабинет…</p></div>
<script src="/tgstart.js?v=1"></script>
</body></html>`;

function tgAppRoutes(app, { wrap }) {
  const token = () => process.env.TELEGRAM_BOT_TOKEN;

  app.get('/tg', (req, res) => { res.set('Cache-Control', 'no-store'); res.type('html').send(PAGE); });

  app.post('/tg/auth', express.json({ limit: '16kb' }), wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const data = verifyInitData(req.body && req.body.initData, token());
    if (!data) return res.status(401).json({ error: 'Не удалось проверить вход через Telegram. Закройте кабинет и откройте снова из бота.' });
    const tgId = data.user.id;
    const to = target((req.body && req.body.to) || data.startParam);
    const u = await findUser(tgId);
    if (!u) {
      markTg(req, tgId);
      req.session.tgPending = tgId;
      req.session.tgTo = to;
      req.session.flash = { type: 'ok', text: 'Войдите один раз — дальше кабинет будет открываться в Telegram сам. Нет аккаунта? Зарегистрируйтесь ниже.' };
      return req.session.save(() => res.json({ go: '/login' }));
    }
    req.session.regenerate((err) => {
      if (err) return res.status(500).json({ error: 'Ошибка входа, попробуйте ещё раз' });
      req.session.uid = u.id;
      markTg(req, tgId);
      // если вошли по подключённым уведомлениям — запоминаем и для входа
      linkLogin(u.id, tgId).catch(e => console.error('tg link', e.message));
      const go = to === '/admin' && !u.is_admin ? '/app' : to;
      req.session.save(() => res.json({ go }));
    });
  }));
}

module.exports = { tgAppRoutes, verifyInitData, originGuard, markTg, linkLogin, target, SECTIONS };
