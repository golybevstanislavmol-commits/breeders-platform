const TGA = require('../tgapp');
const { wrap, auth } = require('../http/access');
const { flash, page, baseUrl } = require('../http/pages');
const { clean, toInt, normPhone, EMAIL_RE, isUrl } = require('../input');
const { pool } = require('../db');
const { inTx } = require('../db/transaction');

module.exports = function register(app) {
  if (require('../config').iamEnabled()) require('./v2')(app);
  require('./public')(app);
  require('./auth')(app);

  // --- сайт питомника -------------------------------------------------------
  require('../photos').photoRoutes(app);
  require('../telegram').telegramRoutes(app, { wrap, auth, flash });
  TGA.tgAppRoutes(app, { wrap });
  require('../site')(app, { wrap, auth, page, flash, clean, toInt, normPhone, EMAIL_RE, isUrl, base: baseUrl });

  // --- cabinet -------------------------------------------------------------
  require('../phones').routes(app,{auth,wrap,page,flash,normPhone,pool,inTx});

  require('./account')(app);
  require('./shop')(app);
  require('./cart')(app);
  require('./checkout')(app);
  require('./club')(app);
  require('./admin')(app);
};
