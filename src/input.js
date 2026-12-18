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

module.exports = { normPhone, clean, EMAIL_RE, toInt, isUrl };
