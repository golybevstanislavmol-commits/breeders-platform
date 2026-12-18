// Мини-шаблонизатор: html`...` экранирует подставленные значения,
// raw() пропускает уже готовую разметку.
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const raw = (s) => new Raw(String(s));

const esc = (v) => String(v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function render(v) {
  if (v === null || v === undefined || v === false) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(render).join('');
  return esc(v);
}

function html(strings, ...values) {
  let out = strings[0];
  values.forEach((v, i) => { out += render(v) + strings[i + 1]; });
  return raw(out);
}

const numbers = new Intl.NumberFormat('ru-RU');
const rub = (n) => numbers.format(n || 0) + ' ₽';
const pts = (n) => numbers.format(n || 0);
const date = (d) => d ? new Date(d).toLocaleDateString('ru-RU') : '';
const dateTime = (d) => d ? new Date(d).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) : '';

module.exports = { html, raw, esc, rub, pts, date, dateTime };
