// Уведомления менеджерам в Telegram (необязательно).
// Нужны переменные TELEGRAM_BOT_TOKEN и TELEGRAM_CHAT_ID.
async function notifyManagers(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN, chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat) return;
  try {
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text }),
    });
  } catch (e) { console.error('telegram notify failed', e.message); }
}
module.exports = { notifyManagers };
