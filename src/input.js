function normPhone(s) {
  let d = String(s || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1);
  if (d.length === 10) d = '7' + d;
  return d.length >= 11 && d.length <= 15 ? '+' + d : null;
}
const clean = (s, max = 300) => { const t = String(s || '').trim().slice(0, max); return t || null; };
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const toInt = (s) => { const n = parseInt(s, 10); return Number.isFinite(n) ? n : null; };
const isUrl = (s) => { try { const u = new URL(s); return u.protocol === 'http:' || u.protocol === 'https:'; } catch { return false; } };

// Номера из мессенджеров часто содержат неразрывные пробелы и дефисы.
function phoneSearch(q) {
  if (!/^[+\d\s().\p{Pd}\u2212\u00ad\u200b-\u200f\u2060]+$/u.test(q)) return null;
  return q.replace(/\D/g,'').replace(/^8(?=\d{10}$)/,'7') || null;
}
module.exports = { normPhone, phoneSearch, clean, EMAIL_RE, toInt, isUrl };
