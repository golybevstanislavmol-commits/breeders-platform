const { createHash } = require('node:crypto');
const { pool } = require('./db');
const text = require('../public/smsText');

const standard = 'Кот Матрос. Код {code}. Никому не сообщайте.';
const purposes = ['register', 'recover', 'archive'];

async function load(db = pool) {
  const { rows: [row] } = await db.query("SELECT value FROM settings WHERE key='sms_templates'");
  const raw = row?.value;
  const revision = createHash('sha256').update(raw ?? '').digest('hex');
  let saved;
  try { saved = JSON.parse(raw || '{}'); } catch { /* Используем исходный текст. */ }
  const templates = {};
  for (const key of purposes) {
    templates[key] = text.error(saved?.[key]) ? standard : text.normalize(saved[key]);
  }
  return { templates, revision, row };
}

// Сохраняем три текста вместе. Устаревшая вкладка не затрёт чужую правку.
async function save(templates, revision, db = pool) {
  if (purposes.some(key => text.error(templates[key]))) throw Error('Некорректный шаблон СМС');
  const current = await load(db);
  if (current.revision !== revision) return false;
  const value = JSON.stringify(Object.fromEntries(purposes.map(k => [k, text.normalize(templates[k])])));
  const r = current.row
    ? await db.query(`UPDATE settings SET value=$1, updated_at=now()
        WHERE key='sms_templates' AND value IS NOT DISTINCT FROM $2`, [value, current.row.value])
    : await db.query("INSERT INTO settings (key,value) VALUES ('sms_templates',$1) ON CONFLICT DO NOTHING", [value]);
  return r.rowCount === 1;
}

async function message(purpose, code, db = pool) {
  if (!purposes.includes(purpose) || !/^\d{6}$/.test(code)) throw Error('Проверьте назначение СМС и код');
  const { templates } = await load(db);
  return text.format(templates[purpose], code);
}

module.exports = { standard, purposes, load, save, message };
