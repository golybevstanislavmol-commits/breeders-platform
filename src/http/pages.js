const S = require('../shopViews');
const V = require('../views');

function flash(req, type, text) { req.session.flash = { type, text }; }

function page(req, res, title, body, opts = {}) {
  const f = req.session.flash; delete req.session.flash;
  if(req.club) return require('../clubViews').show(req, res, title, body, f);
  if (/^\/app\/(?:product|cart|checkout|order|orders|reviews)(?:\/|$)/.test(req.path)) {
    body = S.withSearch(body);
  }
  res.send(String(V.layout({ title, user: req.user, flash: f, body, path: req.path, tg: !!req.session.tg, ...opts })));
}

const baseUrl = (req) => process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
function inviteLink(req) {
  const base = baseUrl(req);
  return `${base}/register?ref=${req.user.referral_code}`;
}

module.exports = { flash, page, baseUrl, inviteLink };
