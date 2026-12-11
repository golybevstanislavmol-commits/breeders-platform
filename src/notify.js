// Уведомления менеджерам в Telegram (необязательно).
// Нужна переменная TELEGRAM_BOT_TOKEN. Получатели — TELEGRAM_CHAT_ID, а если он не задан,
// администраторы, подключившие Telegram в кабинете.
async function notifyManagers(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return;
  let chats = process.env.TELEGRAM_CHAT_ID ? [process.env.TELEGRAM_CHAT_ID] : [];
  if (!chats.length) {
    const { pool } = require('./db');
    chats = (await pool.query('SELECT tg_chat_id FROM users WHERE is_admin AND tg_chat_id IS NOT NULL')).rows.map(r => r.tg_chat_id);
  }
  for (const chat of chats) {
    try {
      await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chat, text }),
      });
    } catch (e) { console.error('telegram notify failed', e.message); }
  }
}
module.exports = { notifyManagers };
