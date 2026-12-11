// Telegram-бот: заводчик привязывает свой Telegram в кабинете и получает
// утреннюю сводку календаря и уведомления о новых заявках.
// Работает, только если задана переменная TELEGRAM_BOT_TOKEN.
const crypto = require('crypto');
const express = require('express');
const { pool } = require('./db');
const CAL = require('./calendar');
const { EV } = require('./kennelData');

const token = () => process.env.TELEGRAM_BOT_TOKEN;
const enabled = () => !!token();
const secret = () => crypto.createHash('sha256').update('tg:' + token()).digest('hex').slice(0, 32);
let botName = null;
const DIGEST_HOUR = 9; // по Москве

async function api(method, body) {
  if (!enabled()) return null;
  try {
    const r = await fetch(`https://api.telegram.org/bot${token()}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
    });
    const j = await r.json();
    if (!j.ok) console.error('telegram', method, j.description);
    return j.ok ? j.result : null;
  } catch (e) { console.error('telegram', method, e.message); return null; }
}
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const send = (chat, text, extra = {}) => api('sendMessage', { chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra });

async function notifyUser(userId, text) {
  if (!enabled()) return;
  const u = (await pool.query('SELECT tg_chat_id FROM users WHERE id=$1', [userId])).rows[0];
  if (u && u.tg_chat_id) await send(u.tg_chat_id, text);
}

// Сводка: просрочено, сегодня, завтра и что будет на неделе.
const fmt = (d) => d.split('-').reverse().slice(0, 2).join('.');
const line = (e) => {
  const t = EV[e.type] || EV.other;
  const about = !e.auto && [e.animal, e.litter && `помёт ${e.litter}`].filter(Boolean).join(', ');
  return `• ${esc(e.title || t.label)}${about ? ` — ${esc(about)}` : ''}`;
};
async function kennelDigest(k, force) {
  const cal = await CAL.loadCalendar(k.id, k.species === 'cat' ? 'cat' : 'dog', 7, '');
  const t = cal.from, tm = CAL.addDays(t, 1);
  const open = (e) => !e.done;
  const today = cal.upcoming.filter(e => e.date === t && open(e));
  const tomorrow = cal.upcoming.filter(e => e.date === tm && open(e));
  const week = cal.upcoming.filter(e => e.date > tm && open(e));
  if (!force && !cal.overdue.length && !today.length && !tomorrow.length) return null;
  const parts = [];
  if (cal.overdue.length) parts.push(`<b>Просрочено</b>\n${cal.overdue.map(e => `${line(e)} (${fmt(e.date)})`).join('\n')}`);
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
    const b = await kennelDigest(k, force);
    if (b) blocks.push(kennels.length > 1 ? `🐾 <b>${esc(k.title)}</b>\n${b}` : b);
  }
  if (!blocks.length) return null;
  const base = process.env.PUBLIC_URL || '';
  return `🗓 <b>Календарь ${kennels.length > 1 ? 'питомников' : 'питомника'}</b>\n\n${blocks.join('\n\n')}${base ? `\n\n<a href="${base}/app/site/calendar">Открыть календарь</a>` : ''}`;
}

async function sendDigests() {
  const t = CAL.today();
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Moscow', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  if (hour < DIGEST_HOUR) return;
  const users = (await pool.query(
    `SELECT id, tg_chat_id FROM users WHERE tg_chat_id IS NOT NULL AND (tg_digest_date IS NULL OR tg_digest_date < $1)`, [t])).rows;
  for (const u of users) {
    // сначала отмечаем, чтобы при сбое не слать дважды
    await pool.query('UPDATE users SET tg_digest_date=$2 WHERE id=$1', [u.id, t]);
    const text = await digest(u.id);
    if (text) await send(u.tg_chat_id, text);
  }
}

async function onUpdate(upd) {
  const m = upd.message;
  if (!m || !m.chat || m.chat.type !== 'private' || typeof m.text !== 'string') return;
  const chat = m.chat.id, text = m.text.trim();
  const linked = (await pool.query('SELECT id, name FROM users WHERE tg_chat_id=$1', [chat])).rows[0];
  const start = /^\/start(?:\s+(\S+))?$/.exec(text);
  if (start && start[1]) {
    const u = (await pool.query('SELECT id, name FROM users WHERE tg_link_code=$1', [start[1]])).rows[0];
    if (!u) return send(chat, 'Ссылка устарела. Откройте кабинет → Мой питомник → Календарь и нажмите «Подключить Telegram» ещё раз.');
    await pool.query('UPDATE users SET tg_chat_id=NULL WHERE tg_chat_id=$1 AND id<>$2', [chat, u.id]);
    await pool.query('UPDATE users SET tg_chat_id=$2, tg_link_code=NULL WHERE id=$1', [u.id, chat]);
    await send(chat, `Готово, ${esc(u.name)}! Telegram подключён к Клубу заводчиков.\n\nКаждое утро в ${DIGEST_HOUR}:00 пришлю, что запланировано в календаре питомника, и сразу сообщу о новых заявках с сайта.\n\n/today — сводка сейчас\n/stop — отключить`);
    const d = await digest(u.id, { force: true });
    if (d) await send(chat, d);
    return;
  }
  if (!linked) return send(chat, 'Это бот Клуба заводчиков КотМатрос. Чтобы получать напоминания, откройте кабинет → Мой питомник → Календарь и нажмите «Подключить Telegram».');
  if (/^\/stop\b/.test(text)) {
    await pool.query('UPDATE users SET tg_chat_id=NULL WHERE id=$1', [linked.id]);
    return send(chat, 'Напоминания отключены. Подключить снова можно в кабинете, в разделе «Календарь».');
  }
  if (/^\/(today|start)\b/.test(text) || /^сегодня$/i.test(text)) return send(chat, await digest(linked.id, { force: true }));
  return send(chat, '/today — сводка календаря\n/stop — отключить напоминания');
}

function telegramRoutes(app, { auth, wrap, flash }) {
  const back = (req) => { try { const u = new URL(req.get('Referer')); if (u.host === req.get('host')) return u.pathname + u.search; } catch { /* нет Referer */ } return '/app/profile'; };
  app.post('/tg/hook/:secret', express.json({ limit: '1mb' }), (req, res) => {
    if (!enabled() || req.params.secret !== secret() || req.get('X-Telegram-Bot-Api-Secret-Token') !== secret()) return res.sendStatus(404);
    res.sendStatus(200);
    onUpdate(req.body || {}).catch(e => console.error('telegram update', e.message));
  });
  app.get('/app/telegram/link', auth, wrap(async (req, res) => {
    if (enabled() && !botName) { const me = await api('getMe'); if (me) botName = me.username; }
    if (!enabled() || !botName) { flash(req, 'error', 'Telegram сейчас недоступен — попробуйте через минуту'); return res.redirect(back(req)); }
    const code = crypto.randomBytes(12).toString('base64url');
    await pool.query('UPDATE users SET tg_link_code=$2 WHERE id=$1', [req.user.id, code]);
    res.redirect(`https://t.me/${botName}?start=${code}`);
  }));
  app.post('/app/telegram/unlink', auth, wrap(async (req, res) => {
    const old = (await pool.query('SELECT tg_chat_id FROM users WHERE id=$1', [req.user.id])).rows[0].tg_chat_id;
    await pool.query('UPDATE users SET tg_chat_id=NULL WHERE id=$1', [req.user.id]);
    if (old) send(old, 'Напоминания отключены из кабинета.');
    res.redirect(back(req));
  }));
}

async function start() {
  if (!enabled()) return;
  const me = await api('getMe');
  if (me) botName = me.username;
  const base = process.env.PUBLIC_URL;
  const hook = base ? await api('setWebhook', { url: `${base}/tg/hook/${secret()}`, secret_token: secret(), allowed_updates: ['message'] }) : null;
  await api('setMyCommands', { commands: [{ command: 'today', description: 'Сводка календаря' }, { command: 'stop', description: 'Отключить напоминания' }] });
  console.log('telegram bot', botName || '(getMe failed)', !base ? 'no PUBLIC_URL' : hook ? 'webhook set' : 'webhook failed');
  const tick = () => sendDigests().catch(e => console.error('digest', e.message));
  setTimeout(tick, 30e3);
  setInterval(tick, 5 * 60e3);
}

module.exports = { enabled, botReady: () => enabled(), telegramRoutes, start, notifyUser, digest, onUpdate, send };
