const { randomBytes } = require('node:crypto');
const { admin, wrap } = require('../../http/access');
const { adminPage, counts } = require('../../http/admin');
const { flash } = require('../../http/pages');
const { tabs } = require('../../adminViews');
const { html } = require('../../html');
const sms = require('../../smsTemplates');
const text = require('../../../public/smsText');

const labels = {
  register: ['Регистрация', 'Новый заводчик подтверждает номер перед заполнением анкеты.'],
  recover: ['Восстановление пароля', 'Заводчик запрашивает код для смены пароля.'],
  archive: ['Подтверждение телефона', 'При оформлении заказа, доступе к истории покупок и привязке дополнительного номера.'],
};

function editor(key, value, error) {
  const [title, description] = labels[key];
  const preview = error ? '' : text.format(value, '123456');
  return html`<section class="panel sms-editor">
    <div>
      <h2><label for="sms-${key}">${title}</label></h2>
      <p class="muted" id="hint-${key}">${description}</p>
      <textarea id="sms-${key}" name="${key}" rows="3" maxlength="${text.max}" required
        aria-describedby="hint-${key} error-${key}" aria-invalid="${!!error}">${value}</textarea>
      <p class="sms-error" id="error-${key}" role="alert">${error}</p>
      <div class="sms-tools">
        <button type="button" class="link" data-insert hidden>Вставить {code}</button>
        <button type="button" class="link" data-restore hidden>Вернуть стандартный текст</button>
        <span class="muted" data-length>${value.length} / ${text.max}</span>
      </div>
    </div>
    <div class="sms-sample">
      <div class="muted">Предпросмотр</div>
      <div class="sms-bubble">${preview || 'Проверьте текст СМС'}</div>
      <span class="muted" data-parts>${preview ? 'Ориентировочно ' + text.parts(preview) + ' СМС' : ''}</span>
    </div>
  </section>`;
}

async function render(req, res, { templates, revision }, errors = {}, conflict = false) {
  adminPage(req, res, 'Тексты СМС', html`${tabs('sms', await counts())}
    <link rel="stylesheet" href="/smsEditor.css?v=1">
    <h1>Тексты СМС</h1>
    <p>Вставьте <code>{code}</code> один раз в каждый текст. При отправке сайт подставит шестизначный код.
      В примерах используется 123456.</p>
    ${conflict ? html`<p class="flash error" role="alert">Тексты уже изменили в другой вкладке. Ваши правки показаны ниже.
      Скопируйте нужные и <a href="/admin/sms">откройте актуальную версию</a>.</p>` : ''}
    <form method="post" action="/admin/sms" id="sms-settings" data-standard="${sms.standard}">
      <input type="hidden" name="token" value="${req.session.smsToken}">
      <input type="hidden" name="revision" value="${revision}">
      ${sms.purposes.map(key => editor(key, templates[key], errors[key]))}
      ${conflict ? '' : html`<div class="sms-save">
        <button class="btn">Сохранить тексты</button>
        <span class="muted">Изменения применятся при следующем запросе кода.</span>
      </div>`}
    </form>
    <script defer src="/smsText.js?v=1"></script>
    <script defer src="/smsEditor.js?v=1"></script>`);
}

module.exports = function register(app) {
  app.get('/admin/sms', admin, wrap(async (req, res) => {
    req.session.smsToken ||= randomBytes(24).toString('hex');
    await render(req, res, await sms.load());
  }));
  app.post('/admin/sms', admin, wrap(async (req, res) => {
    if (!req.session.smsToken || req.body.token !== req.session.smsToken) {
      return res.status(403).send('Форма устарела. Обновите страницу.');
    }
    const revision = typeof req.body.revision === 'string' ? req.body.revision : '';
    const templates = {}, errors = {};
    for (const key of sms.purposes) {
      templates[key] = typeof req.body[key] === 'string' ? req.body[key] : '';
      const error = text.error(templates[key]);
      if (error) errors[key] = error;
    }
    if (Object.keys(errors).length) return render(req, res.status(400), { templates, revision }, errors);
    if (!await sms.save(templates, revision)) return render(req, res.status(409), { templates, revision }, {}, true);
    flash(req, 'ok', 'Тексты СМС сохранены.');
    res.redirect(303, '/admin/sms');
  }));
};
