const V = require('../../views');
const A = require('../../adminViews');
const CO = require('../../checkout');
const FEED = require('../../feed');
const { admin, wrap } = require('../../http/access');
const { pool } = require('../../db');
const { adminPage, counts } = require('../../http/admin');
const { html } = require('../../html');
const { clean } = require('../../input');
const { token } = require('../../manager');
const { change } = require('../../orderFlow');
const { orderStatusSql } = require('../../orderStatus');
const { inTx } = require('../../db/transaction');
const { flash } = require('../../http/pages');
const { checkoutConfig, checkoutRevision } = require('../../services/checkoutConfig');
const pickup = require('../../pickup');
const locks = require('../../orderEditLocks');
const audit = require('../../orderAudit');
const utPayment = require('../../utPaymentView');

module.exports = function register(app) {
  app.get('/admin/orders', admin, wrap(async (req, res) => {
    const status = typeof req.query.status === 'string' && Object.hasOwn(V.ORDER_STATUS, req.query.status) ? req.query.status : null;
    const list = (await pool.query(
      `SELECT o.*, u.name, u.phone, u.desk_guest, u.city, ut.state AS exchange, ut.job->>'dispatch'='true' AS dispatch, ut.job->>'warehouse' AS warehouse_state,
       ut.job->'shipment' AS remote_shipment, ${locks.fields}, ${utPayment.shopField}, ${require('../../cancelPayment').bankFields},
       (SELECT sum(puppies) FROM litters l WHERE l.order_id=o.id)::int AS litters
     FROM orders o JOIN users u ON u.id=o.user_id
     LEFT JOIN ut_orders ut ON ut.order_id=o.id
     ${locks.join}
     WHERE ($1::text IS NULL OR ${orderStatusSql('o')}=$1) ORDER BY o.id DESC LIMIT 300`, [status])).rows;
    adminPage(req, res, 'Заказы', A.orders({ list, counts: await counts(), status, token:token(req) }));
  }));

  app.post('/admin/orders/:id', admin, wrap(async (req, res) => {
    const { status, from, token: submitted } = req.body || {};
    if (!submitted || submitted !== req.session.staffToken) return res.sendStatus(403);
    if (!/^[1-9]\d{0,9}$/.test(req.params.id) || +req.params.id > 2147483647) return res.sendStatus(404);
    if (!['new','confirmed','shipped','delivered','cancelled'].includes(status) ||
        typeof from !== 'string' || req.body.total != null ||
        ['note','manager_note'].some(k => req.body[k] != null &&
          (typeof req.body[k] !== 'string' || req.body[k].includes('\0')))) {
      return res.status(400).send('Проверьте поля и обновите форму заказа.');
    }
    const id = +req.params.id;
    const result = await inTx(async (db) => {
      const { rows } = await db.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [id]);
      const o = rows[0];
      if (!o) return { error:'Заказ не найден.', code:404 };
      if (String(o.details?.version)==='2') return {code:409,error:'Откройте заказ в разделе «Заказы отдела». Изменения требуют согласования V2.',v2:true};
      const editor=await locks.current(db,id);
      if (editor) return { error:locks.busy(editor) };
      if (from !== o.status || (req.body.stage || '') !== (o.warehouse_status || '') ||
          (req.body.delivery_stage || '') !== (o.delivery_status || '')) {
        return { error:'Статус изменился. Откройте заказ заново.' };
      }
      if ((req.body.edit_revision ?? '0') !== String(o.edit_revision)) return { error:'Заказ изменён. Сверьте данные перед сменой статуса.' };
      const cancelReason = status === 'cancelled' ? clean(req.body.note,1000) : null;
      const managerNote=req.body.manager_note == null ? o.manager_note : clean(req.body.manager_note,500);
      const { error, queued } = await change(db, o, {status, actor:req.user.id, cancelReason,managerNote,adminList:true});
      if (error) return { error };
      const changes=queued ? [] : audit.diff(o,{...o,manager_note:managerNote});
      if (queued || o.status !== status || changes.length) {
        await audit.record(db,o,req.user.id,{status:queued?o.status:status,changes,
          note:queued ? queued + '\n' + cancelReason : cancelReason});
      }
      return { queued };
    });
    if (result.error) {
      res.status(result.code || 409);
      return adminPage(req, res, 'Заказ не изменён', html`<section class="panel">
        <h1>Заказ № ${id} не изменён</h1><p>${result.error}</p>
        ${!result.code && html`<a class="btn small" href="/admin/desk/${id}">Открыть заказ</a>`}
        ${result.v2&&html`<a class="btn small" href="/manager/v2-orders/${id}">Открыть заказ в отделе</a>`}
        <a class="btn small ghost" href="/admin/orders">К списку заказов</a>
      </section>`);
    }
    flash(req, result.queued ? 'info' : 'ok', result.queued || `Заказ №${id} обновлён`);
    res.redirect(303, result.queued ? '/admin/onec/orders/' + id : '/admin/orders');
  }));

  function settingsPage(req,res,cfg,errors=[],revision=checkoutRevision(cfg,'settings')) {
    res.set('Cache-Control','no-store');
    adminPage(req,res,'Доставка и оплата',CO.adminSettings({ cfg,errors,revision,token:token(req) }));
  }
  app.get('/admin/checkout', admin, wrap(async (req, res) => {
    settingsPage(req,res,await checkoutConfig());
  }));
  app.post('/admin/checkout', admin, wrap(async (req, res) => {
    const b=req.body;
    if (!b.token || b.token!==req.session.staffToken) return res.sendStatus(403);
    const issue=await inTx(async db=>{
      // Два администратора могли открыть настройки до создания первой строки.
      await db.query("SELECT pg_advisory_xact_lock(hashtext('settings.checkout'))");
      const current=await checkoutConfig(db);
      const revision=checkoutRevision(current,'settings');
      if (b.revision!==revision) return {status:409,cfg:current,revision,
        errors:['Настройки уже изменились. Проверьте актуальные данные и сохраните ещё раз.']};
      const {errors,values}=pickup.fromForm(current,b);
      const next={...CO.configFromForm(b,current,errors),...values};
      if (!next.payments.length) errors.push('Выберите хотя бы один способ оплаты.');
      if (errors.length) return {status:400,cfg:{...current,...next},revision,errors};
      await FEED.setSetting('checkout',JSON.stringify(next),db);
    });
    if (issue) return settingsPage(req,res.status(issue.status),issue.cfg,issue.errors,issue.revision);
    flash(req, 'ok', 'Настройки оформления сохранены');
    res.redirect(303,'/admin/checkout');
  }));
};
