const { pool } = require('./db');
const { rub } = require('./html');
const telegram = require('./telegram');

// Подробные уведомления клуба по-прежнему получает служебный чат или администраторы.
async function notifyClub(text, channel) {
  const chats = channel ? [channel] : (await pool.query(
    'SELECT DISTINCT tg_chat_id FROM users WHERE is_admin AND tg_chat_id IS NOT NULL'
  )).rows.map(r => r.tg_chat_id);
  await Promise.all(chats.map(chat => telegram.send(chat, text, { parse_mode: undefined })));
}

// В личных чатах сотрудников нет данных клиента. Карточка открывается с проверкой прав.
async function notifyOrder(order, chats) {
  const { amount } = require('./payments/orderBill');
  const sum = rub(amount(order) / 100);
  const text = `Новый заказ № ${order.id} · ${sum}`;
  const button = telegram.ordersKb(order.id);
  await Promise.all(chats.map(chat => telegram.send(chat, text, button)));
}

// Вызывается после сохранения. Ошибка одной рассылки не должна прерывать другую или оформление.
async function notifyManagers(text, order) {
  if (!telegram.enabled()) return;
  const channel = process.env.TELEGRAM_CHAT_ID?.trim();
  const chats = order ? await require('./deskData').orderChats(pool, order.id).catch(() => {
    console.error('telegram order recipients unavailable');
    return [];
  }) : [];
  // При оформлении у администраторов своя очередь. Длинная версия заказа
  // предназначена только для явно настроенной служебной группы.
  await Promise.all([
    (!order || channel && !/^\+?\d+$/.test(channel)) &&
      notifyClub(text, channel).catch(() => console.error('telegram club notification failed')),
    chats.length && notifyOrder(order, chats).catch(() => console.error('telegram order notification failed')),
  ]);
}
module.exports = { notifyManagers };
