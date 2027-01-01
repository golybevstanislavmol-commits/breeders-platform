// Кабинет: малыши помёта, заявки и лист ожидания, анкета, календарь.
const { upload, savePhotos, MAX_FILES } = require('./photos');
const CAL = require('./calendar');
const { KLASS, KID_STATUS, PRESETS, MAX_CUSTOM, EV, REPEATS, DEFAULT_FORM } = require('./kennelData');

module.exports = function breedingRoutes(app, h) {
  const { pool = require('./db').pool, breedingViews: BV = require('./breedingViews') } = h;
  const { wrap, auth, flash, clean, toInt, normPhone, needSite, cabinet, files, photosOf, back, syncLitter, litterKids, litterSpecies, myAnimals, DATE_RE } = h;

  const ownLitter = async (uid, id) => (await pool.query('SELECT * FROM site_litters WHERE id=$1 AND kennel_id=$2', [toInt(id), uid])).rows[0];
  const ownKid = async (uid, id) => (await pool.query('SELECT * FROM offspring WHERE id=$1 AND kennel_id=$2', [toInt(id), uid])).rows[0];
  const ownInq = async (uid, id) => (await pool.query('SELECT * FROM inquiries WHERE id=$1 AND kennel_id=$2', [toInt(id), uid])).rows[0];
  const buyers = async (uid) => (await pool.query(
    `SELECT id, name, phone, status FROM inquiries WHERE kennel_id=$1 AND status IN ('new','waitlist','matched') ORDER BY status='matched', id DESC LIMIT 300`, [uid])).rows;

  // Привязка покупателя к малышу и обратно — держим статусы заявки и малыша согласованными.
  async function setBuyer(uid, kid, inquiryId, status) {
    const prev = kid.inquiry_id;
    let st = status || kid.status;
    if (inquiryId && st === 'available') st = 'reserved';
    if (!inquiryId && !status && st === 'reserved') st = 'available';
    await pool.query('UPDATE offspring SET inquiry_id=$2, status=$3 WHERE id=$1', [kid.id, inquiryId || null, st]);
    if (inquiryId) {
      await pool.query(`UPDATE inquiries SET status=$3 WHERE id=$1 AND kennel_id=$2 AND status IN ('new','waitlist','matched')`,
        [inquiryId, uid, st === 'sold' ? 'done' : 'matched']);
    }
    if (prev && prev !== inquiryId) {
      // у прежнего покупателя не осталось малышей — возвращаем в лист ожидания
      await pool.query(`UPDATE inquiries SET status='waitlist', waitlisted_at=COALESCE(waitlisted_at, now())
        WHERE id=$1 AND status='matched' AND NOT EXISTS (SELECT 1 FROM offspring WHERE inquiry_id=$1)`, [prev]);
    }
    await syncLitter(kid.litter_id);
  }

  // ---------- малыши ----------
  const kidFields = (b) => ({
    name: clean(b.name, 120), sex: b.sex === 'f' ? 'f' : 'm', color: clean(b.color, 100), klass: KLASS[b.klass] ? b.klass : null,
    price: Math.max(0, Math.min(toInt(b.price) || 0, 100000000)) || null, status: KID_STATUS[b.status] ? b.status : 'available',
    note: clean(b.note, 1000), is_public: !!b.is_public, sort: toInt(b.sort) || 0,
  });
  const KID_COLS = ['name', 'sex', 'color', 'klass', 'price', 'status', 'note', 'is_public', 'sort'];
  const validBuyer = async (uid, id) => id && (await pool.query('SELECT 1 FROM inquiries WHERE id=$1 AND kennel_id=$2', [id, uid])).rowCount ? id : null;

  app.get('/app/site/litters/:id/kids/new', auth, needSite(async (req, res) => {
    const l = await ownLitter(req.site.id, req.params.id);
    if (!l) return res.redirect('/app/site/litters');
    const n = (await pool.query('SELECT count(*)::int n FROM offspring WHERE litter_id=$1', [l.id])).rows[0].n;
    cabinet(req, res, 'Новый малыш', BV.kidForm({ k: { sex: 'm', status: 'available', is_public: true, sort: n + 1 }, l, photos: [],
      buyers: await buyers(req.site.id), species: await litterSpecies(l, req.site) }));
  }));
  app.post('/app/site/litters/:id/kids', auth, files(upload.array('photos', MAX_FILES)), needSite(async (req, res) => {
    const l = await ownLitter(req.site.id, req.params.id);
    if (!l) return res.redirect('/app/site/litters');
    const f = kidFields(req.body);
    const kid = (await pool.query(
      `INSERT INTO offspring (user_id, litter_id, kennel_id, ${KID_COLS.join(',')}) VALUES ($1,$2,$3,${KID_COLS.map((_, i) => '$' + (i + 4)).join(',')}) RETURNING *`,
      [req.user.id, l.id, req.site.id, ...KID_COLS.map(c => f[c])])).rows[0];
    await setBuyer(req.site.id, kid, await validBuyer(req.site.id, toInt(req.body.inquiry_id)), f.status);
    await savePhotos(req.user.id, req.files, { offspringId: kid.id, kennelId: req.site.id }, pool);
    flash(req, 'ok', 'Карточка добавлена');
    res.redirect(`/app/site/litters/${l.id}#kids`);
  }));
  app.post('/app/site/litters/:id/kids/bulk', auth, needSite(async (req, res) => {
    const l = await ownLitter(req.site.id, req.params.id);
    if (!l) return res.redirect('/app/site/litters');
    const m = Math.max(0, Math.min(toInt(req.body.males) || 0, 20)), f = Math.max(0, Math.min(toInt(req.body.females) || 0, 20));
    const price = Math.max(0, toInt(req.body.price) || 0) || null;
    let sort = 0;
    for (const [sex, n] of [['m', m], ['f', f]]) {
      for (let i = 0; i < n; i++) {
        await pool.query('INSERT INTO offspring (user_id, litter_id, sex, price, sort, kennel_id) VALUES ($1,$2,$3,$4,$5,$6)', [req.user.id, l.id, sex, price, ++sort, req.site.id]);
      }
    }
    await syncLitter(l.id);
    flash(req, m + f ? 'ok' : 'error', m + f ? `Создано карточек: ${m + f}. Добавьте клички, окрасы и фото.` : 'Укажите, сколько мальчиков и девочек');
    res.redirect(`/app/site/litters/${l.id}#kids`);
  }));
  app.get('/app/site/kids/:id', auth, needSite(async (req, res) => {
    const k = await ownKid(req.site.id, req.params.id);
    if (!k) return res.redirect('/app/site/litters');
    const l = await ownLitter(req.site.id, k.litter_id);
    const list = await buyers(req.site.id);
    if (k.inquiry_id && !list.some(b => b.id === k.inquiry_id)) {
      const b = await ownInq(req.site.id, k.inquiry_id); if (b) list.unshift(b);
    }
    cabinet(req, res, BV.kidName(k), BV.kidForm({ k, l, photos: await photosOf('offspring_id=$1', [k.id]), buyers: list, species: await litterSpecies(l, req.site) }));
  }));
  app.post('/app/site/kids/:id', auth, files(upload.array('photos', MAX_FILES)), needSite(async (req, res) => {
    const k = await ownKid(req.site.id, req.params.id);
    if (!k) return res.redirect('/app/site/litters');
    if (req.body.delete) {
      await pool.query('DELETE FROM offspring WHERE id=$1', [k.id]);
      if (k.inquiry_id) await pool.query(`UPDATE inquiries SET status='waitlist' WHERE id=$1 AND status='matched' AND NOT EXISTS (SELECT 1 FROM offspring WHERE inquiry_id=$1)`, [k.inquiry_id]);
      await syncLitter(k.litter_id);
      flash(req, 'ok', 'Карточка удалена');
      return res.redirect(`/app/site/litters/${k.litter_id}#kids`);
    }
    const f = kidFields(req.body);
    await pool.query(`UPDATE offspring SET ${KID_COLS.map((c, i) => `${c}=$${i + 2}`).join(',')} WHERE id=$1`, [k.id, ...KID_COLS.map(c => f[c])]);
    await setBuyer(req.site.id, { ...k, status: f.status }, await validBuyer(req.site.id, toInt(req.body.inquiry_id)), f.status);
    const r = await savePhotos(req.user.id, req.files, { offspringId: k.id, kennelId: req.site.id }, pool);
    flash(req, 'ok', `Сохранено${r.keys.length ? `, добавлено фото: ${r.keys.length}` : ''}`);
    res.redirect(`/app/site/kids/${k.id}`);
  }));
  app.post('/app/site/kids/:id/status', auth, needSite(async (req, res) => {
    const k = await ownKid(req.site.id, req.params.id);
    if (k && KID_STATUS[req.body.status]) {
      const st = req.body.status;
      // «свободен» снимает бронь с покупателя
      await setBuyer(req.site.id, k, st === 'available' ? null : k.inquiry_id, st);
    }
    res.redirect(back(req, '/app/site/litters') + '#kids');
  }));

  // ---------- заявки и лист ожидания ----------
  const FILTER_SQL = {
    all: "status IN ('new','waitlist','matched')", new: "status='new'", waitlist: "status='waitlist'",
    matched: "status='matched'", archive: "status IN ('done','rejected')",
  };
  app.get('/app/site/inquiries', auth, needSite(async (req, res) => {
    const uid = req.site.id;
    const filter = FILTER_SQL[req.query.f] ? req.query.f : 'all';
    const order = filter === 'waitlist' ? 'waitlisted_at, id' : filter === 'archive' ? 'id DESC' : "(status='new') DESC, (status='waitlist') DESC, waitlisted_at, id DESC";
    const list = (await pool.query(
      `SELECT i.* FROM inquiries i WHERE kennel_id=$1 AND ${FILTER_SQL[filter]} ORDER BY ${order} LIMIT 500`, [uid])).rows;
    // позиция в очереди считается по всему листу ожидания, а не по фильтру
    const pos = new Map((await pool.query(
      `SELECT id, row_number() OVER (ORDER BY waitlisted_at, id)::int AS pos FROM inquiries WHERE kennel_id=$1 AND status='waitlist'`, [uid])).rows.map(r => [r.id, r.pos]));
    const litterName = `COALESCE(NULLIF(concat_ws(' × ', COALESCE(d.name, l.dam_name), COALESCE(s.name, l.sire_name)), ''), l.breed, 'помёт')`;
    const kids = (await pool.query(
      `SELECT o.*, ${litterName} AS litter FROM offspring o JOIN site_litters l ON l.id=o.litter_id
       LEFT JOIN animals s ON s.id=l.sire_id LEFT JOIN animals d ON d.id=l.dam_id
       WHERE o.kennel_id=$1 ORDER BY l.id DESC, o.sort, o.id`, [uid])).rows;
    for (const q of list) {
      q.pos = pos.get(q.id) || null;
      q.kids = kids.filter(k => k.inquiry_id === q.id);
      const rk = q.offspring_id && kids.find(k => k.id === q.offspring_id);
      if (rk && !q.kids.some(k => k.id === rk.id)) q.req_kid = `${BV.kidName(rk)} ${rk.sex === 'f' ? '♀' : '♂'}, помёт ${rk.litter} (${KID_STATUS[rk.status]})`;
    }
    const freeKids = kids.filter(k => k.status === 'available' || (k.status === 'reserved' && !k.inquiry_id));
    const c = (await pool.query(
      `SELECT count(*) FILTER (WHERE status IN ('new','waitlist','matched'))::int AS all, count(*) FILTER (WHERE status='new')::int AS new,
         count(*) FILTER (WHERE status='waitlist')::int AS waitlist, count(*) FILTER (WHERE status='matched')::int AS matched,
         count(*) FILTER (WHERE status IN ('done','rejected'))::int AS archive FROM inquiries WHERE kennel_id=$1`, [uid])).rows[0];
    cabinet(req, res, 'Заявки', BV.inquiriesPage({ list, filter, counts: c, freeKids, species: req.site.species }));
  }));

  const setStatus = (uid, ids, st) => pool.query(
    `UPDATE inquiries SET status=$3, waitlisted_at=CASE WHEN $3='waitlist' THEN COALESCE(waitlisted_at, now()) ELSE waitlisted_at END
     WHERE kennel_id=$1 AND id = ANY($2::int[])`, [uid, ids, st]);
  const releaseKids = async (uid, inqId, sold) => {
    const kids = (await pool.query('SELECT * FROM offspring WHERE inquiry_id=$1 AND kennel_id=$2', [inqId, uid])).rows;
    for (const k of kids) {
      if (sold) await pool.query("UPDATE offspring SET status='sold' WHERE id=$1", [k.id]);
      else await pool.query("UPDATE offspring SET inquiry_id=NULL, status=CASE WHEN status='reserved' THEN 'available' ELSE status END WHERE id=$1", [k.id]);
      await syncLitter(k.litter_id);
    }
    return kids.length;
  };

  app.post('/app/site/inquiries/add', auth, needSite(async (req, res) => {
    const b = req.body, name = clean(b.name, 100);
    if (!name) { flash(req, 'error', 'Укажите имя'); return res.redirect('/app/site/inquiries?f=waitlist'); }
    await pool.query(
      `INSERT INTO inquiries (user_id, name, phone, want_sex, want_class, want_color, note, status, waitlisted_at, source, kennel_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'waitlist',now(),'manual',$8)`,
      [req.user.id, name, b.phone ? normPhone(b.phone) : null, ['m', 'f'].includes(b.want_sex) ? b.want_sex : null,
       KLASS[b.want_class] ? b.want_class : null, clean(b.want_color, 200), clean(b.note, 1000), req.site.id]);
    flash(req, 'ok', `${name} — в листе ожидания`);
    res.redirect('/app/site/inquiries?f=waitlist');
  }));
  app.post('/app/site/inquiries/bulk', auth, needSite(async (req, res) => {
    const ids = [].concat(req.body.ids || []).map(toInt).filter(Boolean).slice(0, 500);
    const st = ['waitlist', 'done', 'rejected'].includes(req.body.action) ? req.body.action : null;
    if (ids.length && st) {
      if (st !== 'waitlist') for (const id of ids) await releaseKids(req.site.id, id, false);
      await setStatus(req.site.id, ids, st);
      flash(req, 'ok', `Обновлено заявок: ${ids.length}`);
    }
    res.redirect(back(req, '/app/site/inquiries'));
  }));
  app.post('/app/site/inquiries/:id', auth, needSite(async (req, res) => {
    const q = await ownInq(req.site.id, req.params.id);
    if (!q) return res.redirect('/app/site/inquiries');
    const a = req.body.action;
    if (a === 'note') await pool.query('UPDATE inquiries SET note=$2 WHERE id=$1', [q.id, clean(req.body.note, 1000)]);
    if (a === 'waitlist' || a === 'done' || a === 'rejected') {
      if (a !== 'waitlist') await releaseKids(req.site.id, q.id, false);
      await setStatus(req.site.id, [q.id], a);
      if (a === 'waitlist') flash(req, 'ok', `${q.name} — в листе ожидания`);
    }
    if (a === 'match') {
      const k = await ownKid(req.site.id, req.body.offspring_id);
      if (k && (k.status === 'available' || (k.status === 'reserved' && (!k.inquiry_id || k.inquiry_id === q.id)))) {
        await setBuyer(req.site.id, k, q.id, 'reserved');
        flash(req, 'ok', `${BV.kidName(k)} ${k.sex === 'f' ? 'забронирована' : 'забронирован'} за покупателем ${q.name}`);
      } else flash(req, 'error', 'Этот малыш уже занят');
    }
    if (a === 'unmatch') {
      await releaseKids(req.site.id, q.id, false);
      await setStatus(req.site.id, [q.id], 'waitlist');
    }
    if (a === 'sold') {
      await releaseKids(req.site.id, q.id, true);
      await setStatus(req.site.id, [q.id], 'done');
      flash(req, 'ok', 'Готово — малыш отмечен как уехавший домой, заявка в архиве');
    }
    res.redirect(back(req, '/app/site/inquiries') + '#q' + q.id);
  }));

  // ---------- анкета ----------
  app.get('/app/site/form', auth, needSite(async (req, res) => {
    cabinet(req, res, 'Анкета', BV.formSettings({ cfg: req.site.form_fields || DEFAULT_FORM }));
  }));
  app.get('/app/site/form/preview', auth, needSite(async (req, res) => res.redirect(req.site.url + '/apply')));
  app.post('/app/site/form', auth, needSite(async (req, res) => {
    const b = req.body, presets = {}, custom = [];
    for (const q of PRESETS) if (['on', 'req'].includes(b['p_' + q.k])) presets[q.k] = b['p_' + q.k];
    for (let i = 0; i < MAX_CUSTOM; i++) {
      const label = clean(b['c_label_' + i], 200);
      if (!label) continue;
      const options = String(b['c_options_' + i] || '').split(',').map(o => clean(o, 80)).filter(Boolean).slice(0, 10);
      const type = b['c_type_' + i] === 'choice' && options.length >= 2 ? 'choice' : 'text';
      custom.push({ label, type, options: type === 'choice' ? options : [], req: !!b['c_req_' + i] });
    }
    await pool.query('UPDATE kennel_sites SET form_fields=$2, updated_at=now() WHERE id=$1', [req.site.id, JSON.stringify({ presets, custom })]);
    flash(req, 'ok', 'Анкета сохранена');
    res.redirect('/app/site/form');
  }));

  // ---------- календарь ----------
  const myLitters = async (uid) => (await pool.query(
    `SELECT l.id, l.breed, l.sire_name, l.dam_name, s.name AS sire, d.name AS dam FROM site_litters l
     LEFT JOIN animals s ON s.id=l.sire_id LEFT JOIN animals d ON d.id=l.dam_id WHERE l.kennel_id=$1 ORDER BY l.id DESC`, [uid])).rows;

  app.get('/app/site/calendar', auth, needSite(async (req, res) => {
    const days = [30, 60, 120].includes(toInt(req.query.d)) ? toInt(req.query.d) : 60;
    const type = EV[req.query.t] ? req.query.t : '';
    const cal = await CAL.loadCalendar(req.site.id, req.site.species === 'cat' ? 'cat' : 'dog', days, type, pool);
    const tg = h.telegram === null ? '' : require('./views').tgCard(req.user);
    cabinet(req, res, 'Календарь', BV.calendarPage({ cal, days, type, tg, animals: await myAnimals(req.site.id), litters: await myLitters(req.site.id) }));
  }));
  app.get('/app/site/calendar/done', auth, needSite(async (req, res) => {
    const type = EV[req.query.t] ? req.query.t : '';
    const limit = Math.min(Math.max(toInt(req.query.n) || 50, 50), 1000);
    const done = await CAL.loadDone(req.site.id, type, limit, pool);
    cabinet(req, res, 'Выполненные события', BV.donePage({ done, type, limit }));
  }));
  app.get('/app/site/calendar/new', auth, needSite(async (req, res) => {
    const q = req.query;
    const e = { type: EV[q.type] ? q.type : 'vaccine', date: DATE_RE.test(q.date || '') ? q.date : CAL.today(), animal_id: toInt(q.animal), litter_id: toInt(q.litter), title: clean(q.title, 200) };
    cabinet(req, res, 'Новое событие', BV.eventForm({ e, animals: await myAnimals(req.site.id), litters: await myLitters(req.site.id) }));
  }));
  app.post('/app/site/calendar', auth, needSite(async (req, res) => {
    const b = req.body, uid = req.site.id;
    const type = EV[b.type] ? b.type : 'other';
    if (!DATE_RE.test(b.date || '')) { flash(req, 'error', 'Укажите дату'); return res.redirect(back(req, '/app/site/calendar')); }
    const own = async (table, id) => id && (await pool.query(`SELECT 1 FROM ${table} WHERE id=$1 AND kennel_id=$2`, [id, uid])).rowCount ? id : null;
    const custom = b.repeat_days === 'custom' ? toInt(b.repeat_custom) : null;
    const repeat = custom ? Math.max(1, Math.min(custom, 1095))
      : REPEATS.some(([d]) => d === toInt(b.repeat_days)) ? toInt(b.repeat_days) || null : null;
    // событие в прошлом — это запись о сделанном, а не напоминание
    const done = b.date < CAL.today() || (type === 'heat' && b.date <= CAL.today() && !repeat);
    await pool.query(
      'INSERT INTO events (user_id, type, title, date, animal_id, litter_id, repeat_days, note, done, kennel_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [req.user.id, type, clean(b.title, 200), b.date, await own('animals', toInt(b.animal_id)), await own('site_litters', toInt(b.litter_id)), repeat, clean(b.note, 1000), done, uid]);
    flash(req, 'ok', type === 'heat' && done ? 'Течка отмечена — прогноз обновлён' : 'Событие добавлено');
    const ref = back(req, '/app/site/calendar');
    res.redirect(ref.startsWith('/app/site/calendar/new') ? '/app/site/calendar' : ref);
  }));
  app.post('/app/site/calendar/:id', auth, needSite(async (req, res) => {
    const e = (await pool.query(`SELECT *, to_char(date,'YYYY-MM-DD') AS d FROM events WHERE id=$1 AND kennel_id=$2`, [toInt(req.params.id), req.site.id])).rows[0];
    if (e) {
      const a = req.body.action;
      if (a === 'delete') await pool.query('DELETE FROM events WHERE id=$1', [e.id]);
      if (a === 'undo' && e.done) {
        await pool.query('UPDATE events SET done=false WHERE id=$1', [e.id]);
        flash(req, 'ok', e.d < CAL.today() ? 'Событие вернулось в календарь — оно в «Просрочено»' : 'Событие вернулось в календарь');
      }
      if (a === 'done' && !e.done) {
        await pool.query('UPDATE events SET done=true WHERE id=$1', [e.id]);
        flash(req, 'ok', 'Готово. Событие убрано в «Выполненные» — оттуда его можно вернуть');
        if (e.repeat_days) {
          const t = CAL.today(), next = CAL.addDays(e.d > t ? e.d : t, e.repeat_days);
          await pool.query(
            'INSERT INTO events (user_id, type, title, date, animal_id, litter_id, repeat_days, note, kennel_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
            [e.user_id, e.type, e.title, next, e.animal_id, e.litter_id, e.repeat_days, e.note, e.kennel_id]);
          flash(req, 'ok', `Готово. Следующее — ${next.split('-').reverse().join('.')}, а это событие в «Выполненных»`);
        }
      }
    }
    res.redirect(back(req, '/app/site/calendar'));
  }));
};
