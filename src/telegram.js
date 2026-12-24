// Telegram-бот: заводчик привязывает свой Telegram в кабинете и получает
// утреннюю сводку календаря и уведомления о новых заявках.
// Работает, только если задана переменная TELEGRAM_BOT_TOKEN.
const crypto = require('crypto');
const express = require('express');
const { pool } = require('./db');
const { inTx } = require('./db/transaction');
const { isStaff } = require('./department');
const CAL = require('./calendar');
const { EV, TG_FREQ, TG_HOURS, WDAYS_SHORT, tgPrefs, tgDescribe } = require('./kennelData');

const token = () => process.env.TELEGRAM_BOT_TOKEN;
const enabled = () => !!token();
const secret = () => crypto.createHash('sha256').update('tg:' + token()).digest('hex').slice(0, 32);
let botName = null;

async function api(method, body) {
  if (!enabled()) return null;
  try {
    const r = await fetch(`https://api.telegram.org/bot${token()}/${method}`, {
      signal: AbortSignal.timeout(12000),
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
    });
    const j = await r.json();
    if (!j.ok) console.error('telegram', method, j.error_code);
    return j.ok ? j.result : null;
  } catch (e) { console.error('telegram', method, e.name); return null; }
}
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const send = (chat, text, extra = {}) => api('sendMessage', { chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra });

// Кнопка, которая открывает кабинет прямо в Telegram (Mini App) на нужном разделе.
// Telegram принимает такие кнопки только для сайта на https.
const appUrl = () => { const b = process.env.PUBLIC_URL || ''; return /^https:\/\//.test(b) ? b.replace(/\/+$/, '') + '/tg' : null; };
const appButton = (text, to) => appUrl() && { text, web_app: { url: appUrl() + (to ? `?to=${to}` : '') } };
const appKb = (text, to) => { const b = appButton(text, to); return b ? { reply_markup: { inline_keyboard: [[b]] } } : {}; };

// Обычная ссылка на защищённую страницу. Привязка уведомлений не даёт входа в рабочее место.
function ordersKb(id) {
  const base = appUrl();
  if (!base) return {};
  const url = new URL('/manager/orders' + (id ? '/' + id : ''), base).href;
  return { reply_markup: { inline_keyboard: [[{ text: id ? 'Открыть заказ' : 'К заказам', url }]] } };
}
const staffIntro = 'Уведомления о новых заказах включены. Для отключения отправьте /stop.';
const adminIntro = u => u.is_admin ? 'Новые заказы и изменения пришлю сразу, сводку за день — в 21:00 МСК.\n\n' : '';

async function notifyUser(userId, text, extra = {}) {
  if (!enabled()) return;
  const u = (await pool.query('SELECT tg_chat_id FROM users WHERE id=$1', [userId])).rows[0];
  if (u && u.tg_chat_id) await send(u.tg_chat_id, text, extra);
}

// Сводка: просрочено, сегодня, завтра и что будет на неделе.
const fmt = (d) => d.split('-').reverse().slice(0, 2).join('.');
const line = (e) => {
  const t = EV[e.type] || EV.other;
  const about = !e.auto && [e.animal, e.litter && `помёт ${e.litter}`].filter(Boolean).join(', ');
  return `• ${esc(e.title || t.label)}${about ? ` — ${esc(about)}` : ''}`;
};
async function kennelDigest(k, { force } = {}) {
  const cal = await CAL.loadCalendar(k.id, k.species === 'cat' ? 'cat' : 'dog', 7, '');
  const t = cal.from, tm = CAL.addDays(t, 1);
  const open = cal.all.filter(e => !e.done);
  const parts = [];
  if (cal.overdue.length) parts.push(`<b>Просрочено</b>\n${cal.overdue.map(e => `${line(e)} (${fmt(e.date)})`).join('\n')}`);
  const today = open.filter(e => e.date === t), tomorrow = open.filter(e => e.date === tm), week = open.filter(e => e.date > tm);
  if (!force && !cal.overdue.length && !today.length && !tomorrow.length) return null;
  if (today.length) parts.push(`<b>Сегодня</b>\n${today.map(line).join('\n')}`);
  if (tomorrow.length) parts.push(`<b>Завтра</b>\n${tomorrow.map(line).join('\n')}`);
  if (week.length) parts.push(`<b>На неделе</b>\n${week.slice(0, 8).map(e => `${line(e)} — ${fmt(e.date)}`).join('\n')}`);
  if (!parts.length) parts.push('На ближайшую неделю событий нет.');
  return parts.join('\n\n');
}
// Сводка по всем питомникам заводчика; если их несколько — блок на каждый.
async function digest(uid, { force } = {}) {
  const kennels = (await pool.query('SELECT id, title, species FROM kennel_sites WHERE user_id=$1 ORDER BY id', [uid])).rows;
  if (!kennels.length) return force ? 'Сначала создайте питомник в кабинете — календарь находится там.' : null;
  const blocks = [];
  for (const k of kennels) {
    const b = await kennelDigest(k, { force });
    if (b) blocks.push(kennels.length > 1 ? `🐾 <b>${esc(k.title)}</b>\n${b}` : b);
  }
  if (!blocks.length) return null;
  const base = process.env.PUBLIC_URL || '';
  const head = `🗓 <b>Календарь ${kennels.length > 1 ? 'питомников' : 'питомника'}</b>`;
  return `${head}\n\n${blocks.join('\n\n')}${base && !appUrl() ? `\n\n<a href="${base}/app/site/calendar">Открыть календарь</a>` : ''}`;
}

// Время по Москве: час и день недели (1 — понедельник).
function mskNow(d = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Moscow', hour: '2-digit', hourCycle: 'h23', weekday: 'short' })
    .formatToParts(d).map(p => [p.type, p.value]));
  return { hour: Number(parts.hour), wday: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(parts.weekday) + 1 };
}
// Пора ли слать сводку этому пользователю сейчас.
const due = (u, now) => { const p = tgPrefs(u); return p.freq !== 'off' && now.hour >= p.hour && (p.freq === 'daily' || now.wday === p.wday); };

async function sendDigests() {
  const t = CAL.today(), now = mskNow();
  const users = (await pool.query(
    `SELECT id, tg_chat_id, tg_freq, tg_hour, tg_wday FROM users
     WHERE staff_login IS NULL AND tg_chat_id IS NOT NULL AND tg_freq <> 'off' AND (tg_digest_date IS NULL OR tg_digest_date < $1)`, [t])).rows;
  for (const u of users.filter(x => due(x, now))) {
    // сначала отмечаем, чтобы при сбое не слать дважды
    await pool.query('UPDATE users SET tg_digest_date=$2 WHERE id=$1', [u.id, t]);
    const hasKennel = (await pool.query('SELECT 1 FROM kennel_sites WHERE user_id=$1 LIMIT 1', [u.id])).rowCount;
    const text = hasKennel ? await digest(u.id, { force: true }) : null;
    if (text) await send(u.tg_chat_id, text, appKb('🗓 Открыть календарь', 'calendar'));
  }
}

// Настройки сводки: частота, час, день недели.
async function setPrefs(uid, { freq, hour, wday }) {
  const sets = [], vals = [uid];
  if (TG_FREQ[freq]) { vals.push(freq); sets.push(`tg_freq=$${vals.length}`); }
  if (TG_HOURS.includes(hour)) { vals.push(hour); sets.push(`tg_hour=$${vals.length}`); }
  if (wday >= 1 && wday <= 7) { vals.push(wday); sets.push(`tg_wday=$${vals.length}`); }
  if (sets.length) await pool.query(`UPDATE users SET ${sets.join(', ')} WHERE id=$1`, vals);
}
// Сообщение с кнопками в самом боте.
function settingsMsg(u) {
  const p = tgPrefs(u), mark = (on, t) => (on ? '✓ ' : '') + t;
  const kb = [Object.entries(TG_FREQ).map(([k, t]) => ({ text: mark(p.freq === k, t), callback_data: `f:${k}` }))];
  if (p.freq !== 'off') {
    const hrs = TG_HOURS.map(h => ({ text: mark(p.hour === h, `${h}:00`), callback_data: `h:${h}` }));
    for (let i = 0; i < hrs.length; i += 5) kb.push(hrs.slice(i, i + 5));
    if (p.freq === 'weekly') kb.push(WDAYS_SHORT.map((d, i) => ({ text: mark(p.wday === i + 1, d), callback_data: `d:${i + 1}` })));
  }
  const ask = p.freq === 'off' ? 'Выберите, как часто присылать сводку.'
    : p.freq === 'weekly' ? 'Выберите частоту, время и день недели.' : 'Выберите частоту и время.';
  return {
    text: `⚙️ <b>Сводка календаря</b>\nСейчас: ${tgDescribe(u)}${p.freq === 'off' ? '' : ' (по Москве)'}.\n\n${ask} О новых заявках с сайта сообщаю сразу, независимо от этой настройки.`,
    reply_markup: { inline_keyboard: kb },
  };
}
const userByChat = async (chat) => (await pool.query('SELECT id, name, role, is_admin, desk_guest, staff_login, tg_freq, tg_hour, tg_wday FROM users WHERE tg_chat_id=$1', [chat])).rows[0];
const codeHash = code => crypto.createHash('sha256').update(code).digest('hex');

// Смена роли, сброс пароля или повторная выдача ссылки делают старую ссылку
// недействительной. Привязка чата не разрешает автоматический вход в кабинет.
async function connectChat(chat, { code, uid, epoch }) {
  return inTx(async db => {
    await db.query('SELECT pg_advisory_xact_lock(915344)');
    const user = code
      ? await db.query(`SELECT id FROM users WHERE tg_link_code=$1 AND tg_link_until > now()
                        AND NOT desk_guest FOR UPDATE`, [codeHash(code)])
      : await db.query(`SELECT id FROM users WHERE id=$1 AND access_epoch=$2
                        AND NOT desk_guest FOR UPDATE`, [uid, epoch]);
    if (!user.rowCount) return null;
    const id = user.rows[0].id;
    await db.query('UPDATE users SET tg_chat_id=NULL WHERE tg_chat_id=$1 AND id<>$2', [chat, id]);
    return (await db.query(
      `UPDATE users SET tg_chat_id=$2,tg_link_code=NULL,tg_link_until=NULL WHERE id=$1
       RETURNING id,name,role,is_admin,desk_guest,tg_freq,tg_hour,tg_wday`, [id, chat])).rows[0];
  });
}

async function onCallback(q) {
  const chat = q.message && q.message.chat && q.message.chat.id;
  const u = chat && await userByChat(chat);
  if (u?.staff_login) return api('answerCallbackQuery', { callback_query_id: q.id, text: staffIntro });
  if (!u) return api('answerCallbackQuery', { callback_query_id: q.id, text: 'Telegram не подключён к кабинету' });
  const [k, v] = String(q.data || '').split(':');
  await setPrefs(u.id, { freq: k === 'f' ? v : null, hour: k === 'h' ? Number(v) : null, wday: k === 'd' ? Number(v) : null });
  const fresh = await userByChat(chat);
  const m = settingsMsg(fresh);
  await api('editMessageText', { chat_id: chat, message_id: q.message.message_id, text: m.text, parse_mode: 'HTML', reply_markup: m.reply_markup });
  return api('answerCallbackQuery', { callback_query_id: q.id, text: `Сохранено: ${tgDescribe(fresh)}` });
}

async function onUpdate(upd) {
  if (upd.callback_query) return onCallback(upd.callback_query);
  const m = upd.message;
  if (!m || !m.chat || m.chat.type !== 'private' || typeof m.text !== 'string') return;
  const chat = m.chat.id, text = m.text.trim();
  const linked = await userByChat(chat);
  const start = /^\/start(?:\s+(\S+))?$/.exec(text);
  if (start && start[1]) {
    const u = await connectChat(chat, { code: start[1] });
    if (!u) return send(chat, 'Ссылка устарела. Откройте профиль на сайте и подключите Telegram ещё раз.');
    if (isStaff(u)) return send(chat, `Готово, ${esc(u.name)}! ${staffIntro}`, ordersKb());
    await send(chat, `Готово, ${esc(u.name)}! Telegram подключён к Клубу заводчиков.\n\n${adminIntro(u)}Сводку календаря пришлю ${tgDescribe(u)}, а о новых заявках с сайта сообщу сразу.${appUrl() ? '\n\nВесь кабинет открывается прямо здесь — кнопка «Кабинет» внизу или /app.' : ''}\n\n/today — сводка сейчас\n/settings — как часто и во сколько присылать\n/stop — отключить`, appKb('Открыть кабинет'));
    const d = await digest(u.id, { force: true });
    if (d) await send(chat, d, appKb('🗓 Открыть календарь', 'calendar'));
    return;
  }
  if (linked && /^\/stop\b/.test(text)) {
    await pool.query('UPDATE users SET tg_chat_id=NULL,tg_link_code=NULL,tg_link_until=NULL WHERE id=$1 AND tg_chat_id=$2', [linked.id, chat]);
    if (isStaff(linked)) return send(chat, 'Уведомления отключены. Подключить их снова можно на странице заказов.', ordersKb());
    return send(chat, 'Напоминания отключены. Подключить снова можно в кабинете, в разделе «Календарь».');
  }
  if (isStaff(linked) && (linked.staff_login || /^\/(app|start)\b/.test(text) || /^кабинет$/i.test(text))) {
    return send(chat, staffIntro, ordersKb());
  }
  if (/^\/app\b/.test(text) || /^кабинет$/i.test(text)) {
    return appUrl() ? send(chat, 'Кабинет клуба: магазин, заказы, баллы, помёты, сайт питомника, заявки и календарь.', appKb('Открыть кабинет'))
      : send(chat, 'Кабинет пока открывается только на сайте.');
  }
  if (!linked) {
    return send(chat, appUrl()
      ? 'Это бот Клуба заводчиков КотМатрос. Здесь открывается весь ваш кабинет: нажмите «Открыть кабинет» и войдите один раз по телефону и паролю.\n\nЧтобы получать сводку календаря и заявки, в кабинете откройте Мой питомник → Календарь → «Подключить Telegram».'
      : 'Это бот Клуба заводчиков КотМатрос. Чтобы получать напоминания, откройте кабинет → Мой питомник → Календарь и нажмите «Подключить Telegram».', appKb('Открыть кабинет'));
  }
  if (/^\/settings\b/.test(text) || /^настройки$/i.test(text)) { const sm = settingsMsg(linked); return send(chat, sm.text, { reply_markup: sm.reply_markup }); }
  if (/^\/(today|start)\b/.test(text) || /^сегодня$/i.test(text)) return send(chat, await digest(linked.id, { force: true }), appKb('🗓 Открыть календарь', 'calendar'));
  return send(chat, `${appUrl() ? '/app — открыть кабинет\n' : ''}/today — сводка сейчас\n/settings — как часто присылать сводку (сейчас: ${tgDescribe(linked)})\n/stop — отключить напоминания`);
}

function telegramRoutes(app, { auth, wrap, flash }) {
  const back = (req) => { try { const u = new URL(req.get('Referer')); if (u.host === req.get('host')) return u.pathname + u.search; } catch { /* нет Referer */ } return '/app/profile'; };
  app.post('/tg/hook/:secret', express.json({ limit: '1mb' }), (req, res) => {
    if (!enabled() || req.params.secret !== secret() || req.get('X-Telegram-Bot-Api-Secret-Token') !== secret()) return res.sendStatus(404);
    res.sendStatus(200);
    onUpdate(req.body || {}).catch(e => console.error('telegram update', e.message));
  });
  app.get('/app/telegram/link', auth, wrap(async (req, res) => {
    // кабинет открыт в Telegram: подключаем этот же Telegram сразу, без перехода в бота
    if (enabled() && req.session.tg && req.session.tgId) {
      const chat = req.session.tgId;
      const u = (await pool.query('SELECT id, name, tg_freq, tg_hour, tg_wday FROM users WHERE id=$1', [req.user.id])).rows[0];
      const staff = isStaff(req.user);
      const ok = staff ? await send(chat, staffIntro, ordersKb()) :
        await send(chat, `Готово, ${esc(u.name)}! ${adminIntro(req.user)}Сводку календаря пришлю ${tgDescribe(u)}, а о новых заявках с сайта сообщу сразу.\n\n/today — сводка сейчас\n/settings — как часто присылать\n/stop — отключить`);
      if (!ok) { flash(req, 'error', 'Бот не может вам написать. Откройте чат с ботом, нажмите «Запустить» и попробуйте ещё раз.'); return res.redirect(back(req)); }
      if (!await connectChat(chat, { uid: u.id, epoch: req.session.accessEpoch })) return res.redirect('/login');
      flash(req, 'ok', staff ? 'Уведомления о новых заказах включены' : req.user.is_admin ? 'Telegram подключён. '+adminIntro(req.user).trim() : 'Telegram подключён: сводка и заявки будут приходить в чат с ботом');
      return res.redirect(back(req));
    }
    if (enabled() && !botName) { const me = await api('getMe'); if (me) botName = me.username; }
    if (!enabled() || !botName) { flash(req, 'error', 'Telegram сейчас недоступен — попробуйте через минуту'); return res.redirect(back(req)); }
    const code = crypto.randomBytes(12).toString('base64url');
    const issued = await pool.query(
      `UPDATE users SET tg_link_code=$2,tg_link_until=now()+interval '10 minutes'
       WHERE id=$1 AND access_epoch=$3`, [req.user.id, codeHash(code), req.session.accessEpoch]);
    if (!issued.rowCount) return res.redirect('/login');
    res.redirect(`https://t.me/${botName}?start=${code}`);
  }));
  app.post('/app/telegram/settings', auth, wrap(async (req, res) => {
    const b = req.body;
    await setPrefs(req.user.id, { freq: b.freq, hour: Number(b.hour), wday: Number(b.wday) });
    const u = (await pool.query('SELECT tg_freq, tg_hour, tg_wday FROM users WHERE id=$1', [req.user.id])).rows[0];
    flash(req, 'ok', `Сводка в Telegram: ${tgDescribe(u)}`);
    res.redirect(back(req));
  }));
  app.post('/app/telegram/unlink', auth, wrap(async (req, res) => {
    const old = (await pool.query('SELECT tg_chat_id FROM users WHERE id=$1', [req.user.id])).rows[0].tg_chat_id;
    await pool.query('UPDATE users SET tg_chat_id=NULL,tg_link_code=NULL,tg_link_until=NULL WHERE id=$1 AND access_epoch=$2', [req.user.id, req.session.accessEpoch]);
    if (old) send(old, isStaff(req.user) ? 'Уведомления о новых заказах отключены.' : 'Напоминания отключены из кабинета.');
    res.redirect(back(req));
  }));
}

async function start() {
  if (!enabled()) return;
  require('./adminOrderWorker').start();
  const me = await api('getMe');
  if (me) botName = me.username;
  const base = process.env.PUBLIC_URL;
  const hook = base ? await api('setWebhook', { url: `${base}/tg/hook/${secret()}`, secret_token: secret(), allowed_updates: ['message', 'callback_query'] }) : null;
  const cmds = [{ command: 'today', description: 'Сводка сейчас' }, { command: 'settings', description: 'Как часто присылать сводку' }, { command: 'stop', description: 'Отключить напоминания' }];
  if (appUrl()) cmds.unshift({ command: 'app', description: 'Открыть кабинет' });
  await api('setMyCommands', { commands: cmds });
  // Кнопка «Кабинет» слева от поля ввода во всех чатах с ботом открывает кабинет как мини-приложение.
  const menu = appUrl() ? await api('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Кабинет', web_app: { url: appUrl() } } }) : null;
  console.log('telegram bot', botName || '(getMe failed)', !base ? 'no PUBLIC_URL' : hook ? 'webhook set' : 'webhook failed', menu ? 'menu app set' : 'no menu app');
  const tick = () => sendDigests().catch(e => console.error('digest', e.message));
  setTimeout(tick, 30e3);
  setInterval(tick, 5 * 60e3);
}

module.exports = { appKb, appUrl, ordersKb, sendDigests, mskNow, due, setPrefs, settingsMsg, enabled, botReady: () => enabled(), telegramRoutes, start, notifyUser, digest, onUpdate, send };
