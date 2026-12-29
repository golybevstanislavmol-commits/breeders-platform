'use strict';

const bcrypt = require('bcryptjs');
const {randomBytes} = require('node:crypto');
const {html} = require('../html');
const {normPhone} = require('../input');
const {mobile} = require('../phones');
const {passwordError} = require('../password');
const {pool} = require('../db');
const {inTx} = require('../db/transaction');
const {admin,auth,renewSession} = require('../http/access');
const {flash,page:layout} = require('../http/pages');
const {isLead} = require('../department');
const {command,review} = require('../services/v2/identity');
const {privateStand} = require('../services/v2/identityOtp');

const routes = [
  ['/join/breeder','breeder','Заявка заводчика'],
  ['/join/owner','owner','Заявка владельца'],
  ['/join/returning','returning','Я уже покупал у вас'],
  ['/join/invite','invite','Вступить по приглашению'],
  ['/recover','reset','Восстановить доступ'],
  ['/recover/help','lost','Нужна помощь с номером'],
  ['/recover/dispute','dispute','Номер перешёл ко мне'],
  ['/app/change-phone','old','Сменить номер'],
];
const mask = phone => '+7 ••• ••• ' + phone.slice(-4);
const phoneField = (label,name='phone') => html`<label>${label}<input type="tel" name="${name}" autocomplete="tel" required maxlength="30" placeholder="+7 9…"></label>`;
const field = token => html`<input type="hidden" name="token" value="${token}">`;
const phone = value => typeof value==='string' && /^[+\d ().-]{10,30}$/.test(value) ? normPhone(value) : null;
const titles = Object.fromEntries(routes.map(([,stage,title])=>[stage,title]));
titles.new = 'Подтвердите новый номер';
titles.history = 'Архив покупок';
titles.history_add = 'Заявка на доступ к архиву';

function page(req,res,title,content) {
  layout(req,res,title,html`<div class="auth"><h1 class="h1">${title}</h1>${content}</div>`);
}

function protect(req,res,next) {
  res.set({'Cache-Control':'no-store','X-Frame-Options':'DENY','Referrer-Policy':'same-origin'});
  if (req.kennelSub || !privateStand()) return res.sendStatus(404);
  if (req.method==='POST') {
    // A completed registration rotates the session. A late duplicate must
    // not initialise a fresh session and overwrite the winner's cookie.
    if (!req.session.iamForm && req.body.action==='complete' && req.path.startsWith('/join/') &&
        typeof req.body.token==='string' && /^[a-f0-9]{48}$/.test(req.body.token) &&
        typeof req.body.challenge==='string' && /^\d+$/.test(req.body.challenge)) {
      return res.status(409).send('Форма устарела. Обновите страницу.');
    }
    if (!req.session.iamForm || req.body.token!==req.session.iamForm) return res.sendStatus(403);
  } else req.session.iamForm ||= randomBytes(24).toString('hex');
  next();
}

function form(req,res,stage,title,step,error) {
  const verified = step?.verified;
  const change = stage==='old', lost = stage==='lost', reset = stage==='reset';
  const instructions = {
    lost:'Подтвердите новый номер. Главный менеджер сверит личность по ранее подтверждённому каналу.',
    dispute:'После проверки номера мы приостановим вход по нему до решения главного менеджера.',
    reset:'Для смены пароля подтвердите номер, который вы проверили в кабинете.',
    old:'Сначала подтвердите старый номер, затем новый. Другие сеансы завершатся.',
    invite:'Подтвердите ваш телефон, чтобы продолжить по приглашению.'
  };
  page(req,res,title,html`<section class="panel">
    ${error && html`<p role="alert">${error}</p>`}
    <form method="post" class="form">${field(req.session.iamForm)}
      ${step && html`<input type="hidden" name="challenge" value="${step.id}">`}
      ${!step ? html`
        <p>${instructions[stage] || 'Подтвердите ваш телефон. Если вы уже в клубе, повторная заявка не понадобится.'}</p>
        ${lost && (req.user?html`<p>Прежний номер ${mask(req.user.phone)}</p>`:phoneField('Прежний номер','oldPhone'))}
        ${change || (req.user && !lost) ? html`<p>Номер для входа ${mask(req.user.phone)}</p>` : phoneField(lost?'Новый номер':'Телефон')}
        ${change && phoneField('Новый номер','newPhone')}
        <p>Проверим по телефону, оформляли ли вы заявку или покупки.</p>
        <label class="check"><input type="checkbox" name="consent" value="yes" required> Согласен на обработку персональных данных для проверки доступа</label>
        <button class="btn" name="action" value="send">Получить код по СМС</button>`
      : verified ? html`
        <p>Номер ${mask(step.phone)} подтверждён.</p>
        ${!reset && html`<label>${step.guestId?'Имя покупателя из заказа':'Имя'}<input name="name" autocomplete="name" required maxlength="100"></label>`}
        ${step.guestId && html`<label>Номер полученного заказа<input name="order" inputmode="numeric" pattern="[0-9]{1,10}" required></label>`}
        <label>Новый пароль, от 8 символов<input type="password" name="password" minlength="8" autocomplete="new-password" required></label>
        <label>Повторите пароль<input type="password" name="password2" autocomplete="new-password" required></label>
        <button class="btn" name="action" value="complete">${reset?'Сменить пароль':'Продолжить'}</button>`
      : html`
        <p>${step.stage==='new'?'Подтвердите новый номер. ':''}Код для ${mask(step.phone)} действует 5 минут. Повторная отправка доступна через минуту.</p>
        <label>Код из СМС<input name="code" autocomplete="one-time-code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required></label>
        <button class="btn" name="action" value="verify">Подтвердить</button>
        <button class="btn" name="action" value="resend" formnovalidate>Получить код повторно</button>
        <button class="btn" name="action" value="support" formnovalidate>Код не пришёл · обратиться в отдел</button>`}
      ${step && html`<button class="btn" name="action" value="change" formnovalidate>Изменить номер</button>`}
    </form>
    </section><p><a href="/login">Войти с паролем</a> · <a href="/recover">Восстановить доступ</a></p>
    <p><a href="/recover/help">У меня сменился номер · нужна помощь</a></p>
    <p><a href="/recover/dispute">Этот номер раньше принадлежал другому человеку</a></p>`);
}

async function finish(req,res,stage,result) {
  if (result.review) return page(req,res,'Нужно уточнить данные',html`
    <section class="panel">Обращение передано главному менеджеру. История покупок закрыта до проверки.
    <p><a href="/join/owner">Подать заявку с другим номером</a></p></section>`);
  if (result.help) return res.redirect(303,'/recover/help');
  const {iamTarget,iamInvite,iamKind} = req.session;
  if (result.reset) {
    await renewSession(req);
    Object.assign(req.session,{iamTarget,iamInvite,iamKind});
    flash(req,'ok','Пароль изменён. Войдите с новым паролем.');
    return res.redirect(303,'/login');
  }
  const user = result.user;
  const kind = result.approved ? 'breeder' : ['breeder','owner'].includes(stage) ? stage : iamKind;
  const iamProof = {uid:user.id,phone:user.phone,epoch:user.access_epoch,until:result.proofUntil || Date.now()+300000};
  await renewSession(req);
  Object.assign(req.session,{iamTarget,iamInvite,iamKind:kind,iamProof});
  if (result.login) {
    flash(req,'ok','Кабинет уже есть. Введите пароль, чтобы продолжить.');
    return res.redirect(303,'/login');
  }
  Object.assign(req.session,{uid:user.id,accessEpoch:user.access_epoch});
  if (stage==='old') return res.redirect(303,'/app');
  if (stage==='invite') return res.redirect(303,'/app/invitation');
  if (result.approved) {
    const target = iamTarget && require('../services/v2/iam').safeTarget(iamTarget);
    delete req.session.iamTarget;
    return res.redirect(303,target || '/app/shop');
  }
  return res.redirect(303,'/app/application/'+(stage==='owner'?'owner':'breeder'));
}

function flow(app,[path,stage,title]) {
  const handle = async (req,res) => {
    if(path==='/app/profile/password'){
      if(!req.user||req.iam?.status!=='approved')return res.sendStatus(403);
    }else if (req.user && !['old','invite','lost'].includes(stage)) return res.redirect('/app');
    if (req.user && (!mobile(req.user.phone) || req.user.is_admin || req.user.role!=='breeder')) return res.sendStatus(403);
    const step = req.session.iamStep?.path===path ? req.session.iamStep : null;
    const fail = (status,error) => form(req,res.status(status),stage,title,step,error);
    if (req.method!=='POST') return form(req,res,stage,title,step);
    const b = req.body;
    const input = {stage,action:b.action};
    if (b.action==='send' && !step) {
      if (b.consent!=='yes') return fail(422,'Для проверки номера нужно согласие.');
      input.phone = stage==='lost' ? phone(b.phone) : req.user?.phone || phone(b.phone);
      if (!mobile(input.phone)) return fail(422,'Укажите российский мобильный номер +7 9…');
      if (stage==='old' || stage==='lost') {
        const key = stage==='old'?'newPhone':'oldPhone';
        input[key] = stage==='lost' && req.user ? req.user.phone : phone(b[key]);
        if (!mobile(input[key]) || input[key]===input.phone) return fail(422,'Укажите разные мобильные номера.');
      }
    } else {
      if (!step || b.challenge!==String(step.id) ||
          !['change',...(step.verified?['complete']:['verify','resend','support'])].includes(b.action)) {
        return fail(409,'Форма устарела. Обновите страницу.');
      }
      if (b.action==='verify') input.code = b.code;
      if (b.action==='complete') {
        const error = passwordError(b.password);
        if (error || b.password!==b.password2) return fail(422,error || 'Пароли не совпадают.');
        input.name = typeof b.name==='string' ? b.name.trim() : '';
        if (stage!=='reset' && (!input.name || input.name.length>100 || input.name.includes('\0'))) return fail(422,'Укажите имя.');
        input.order = b.order;
        input.hash = await bcrypt.hash(b.password,10);
      }
    }
    const ctx = {sid:req.sessionID,ip:req.ip,actor:req.user};
    // Bind the colleague to this registration's verified challenge, never to form input.
    if(stage==='breeder'&&!req.user&&req.session.homeReferrer?.until>Date.now()){
      ctx.referrer=req.session.homeReferrer;
    }
    const result = await inTx(db=>command(db,ctx,step,input));
    if (result.error) return fail(result.status,result.error);
    delete req.session.iamStep;
    if (result.step) req.session.iamStep = {...result.step,path};
    if (result.clear || result.step) return res.redirect(303,path);
    return finish(req,res,stage,result);
  };
  const handlers = [protect,...(stage==='old'?[auth]:[]),handle];
  app.get(path,...handlers);
  app.post(path,...handlers);
}

module.exports = function register(app) {
  if (!privateStand()) return;
  routes.forEach(route=>flow(app,route));
  flow(app,['/app/profile/password','reset','Сменить пароль']);
  app.get('/admin/iam-sms',protect,admin,async (req,res)=>{
    const {rows} = await pool.query(`SELECT s.* FROM iam_sms_outbox s JOIN phone_challenges c ON c.id=s.challenge_id
      WHERE c.digest IS NOT NULL AND c.created>now()-interval '5 minutes' ORDER BY c.id DESC`);
    page(req,res,'СМС тестового стенда',html`<p>Коды действуют 5 минут. Реальные сообщения не отправляются.</p>
      ${rows.map(s=>html`<p>${mask(s.phone)} · ${titles[s.purpose]} · <strong>${s.code}</strong></p>`)}`);
  });
  const manager = (req,res,next) => isLead(req.user) ? next() : res.sendStatus(403);
  const path = '/manager/identity';
  app.get(path,protect,manager,async (req,res)=>{
    const {rows} = await pool.query(`SELECT id,phone,old_phone,reason,archive_group_id,created>now()-interval '24 hours' AS fresh FROM iam_identity_cases
      WHERE decision IS NULL ORDER BY id`);
    const reason = {sms:'Код не пришёл · номер не проверен',lost:'Утрата номера',dispute:'Смена владельца',archive:'Сверка покупателя',assign:'Назначить ответственного'};
    page(req,res,'Проверка доступа',html`${rows.length?'':'Нет открытых обращений.'}
      ${rows.map(item=>html`<section class="panel"><h2>№ ${item.id} · ${item.archive_group_id?'Дополнительный номер для архива':reason[item.reason]}</h2>
      ${item.archive_group_id?html`<p>Номер входа ${item.old_phone} · дополнительный ${item.phone} · архивная группа № ${item.archive_group_id}</p>
        <p>${item.fresh?'Оба номера подтверждены кодом. Проверьте принадлежность покупок. Доступ только к истории по дополнительному номеру.':'Срок подтверждения истёк. Закройте обращение и попросите клиента подать заявку заново.'}</p>`:
        html`<p>${item.old_phone && item.old_phone+' → '}${item.phone}</p>`}
      <form method="post" class="form">${field(req.session.iamForm)}<input name="id" type="hidden" value="${item.id}">
      ${item.reason==='lost' && html`<label>Ранее подтверждённый дополнительный номер, по которому сверена личность<input type="tel" name="channel"></label>`}
      <label>Основание решения<input name="evidence" required maxlength="300"></label>
      ${item.reason==='dispute' ? html`
        <button class="btn" name="action" value="retain">Сохранить прежнюю привязку</button>
        <button class="btn" name="action" value="release">Отвязать для новой заявки</button>` : html`
        ${item.reason==='archive' && (item.archive_group_id?
          item.fresh&&html`<button class="btn" name="action" value="retain">Подтвердить привязку для архива</button>`:
          html`<button class="btn" name="action" value="release">Разрешить новую заявку без истории</button>`)}
        ${item.reason==='lost' && html`<button class="btn" name="action" value="change">Подтвердить смену</button>`}
        <button class="btn" name="action" value="close">Закрыть без смены номера</button>`}
      </form></section>`)}`);
  });
  app.post(path,protect,manager,async (req,res)=>{
    const {id,action,evidence,channel} = req.body;
    if (typeof id!=='string' || !/^[1-9]\d{0,9}$/.test(id) || typeof evidence!=='string' ||
        !evidence.trim() || evidence.length>300 || evidence.includes('\0')) return res.sendStatus(422);
    const result = await inTx(db=>review(db,req.user,{id,action,evidence:evidence.trim(),channel:phone(channel)}));
    if (result.done) return res.redirect(303,path);
    res.status(result.status).send(result.error || 'Проверьте данные обращения.');
  });
};
