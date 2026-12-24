const A = require('../../adminViews');
const staff = require('../../manager');
const { admin, wrap, auth } = require('../../http/access');
const { pool } = require('../../db');
const { flash, page } = require('../../http/pages');
const { adminPage, counts } = require('../../http/admin');
const { html } = require('../../html');
const { inTx } = require('../../db/transaction');
const { normPhone } = require('../../input');
const { checkoutConfig } = require('../../services/checkoutConfig');

module.exports = function register(app) {
  app.get('/admin', admin, (req, res) => res.redirect('/admin/orders'));

  // Обращения к 1С только по адресу и с авторизацией из окружения сервера.
  require('../../onec/directory').register({app,pool,admin,wrap,flash,
    render:async(req,res,content)=>adminPage(req,res,'База заводчиков',
      html`${A.tabs('breeders',await counts())}<div class="archive">${content}</div>`)});

  require('./productOffers')(app);
  staff.register({app,pool,admin,auth,wrap,flash,page,inTx,normPhone,checkoutConfig});
  require('../../analyticsViews').register({app,pool,admin,wrap,flash,inTx,
    render:async(req,res,content)=>adminPage(req,res,'Аналитика',
      html`${A.tabs('analytics',await counts())}${content}`)});

  require('./onec')(app);
  require('./orders')(app);
  require('../../payments/routes').register(app);
  require('../../delivery/routes')(app);
  require('./moderation')(app);
  require('./users')(app);
  require('./sms')(app);
  require('./loyalty')(app);
  require('./transfer')(app);
  require('./products')(app);
  require('./export')(app);
};
