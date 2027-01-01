// Сайт питомника: управление в кабинете (/app/site/...) и публичные страницы (/k/:slug/...).
const { upload, savePhotos, MAX_FILES } = require('./photos');
const CAL = require('./calendar');
const { formQuestions, SEX_OF, CLASS_OF } = require('./kennelData');

const RESERVED = new Set(['app', 'admin', 'login', 'register', 'rules', 'api', 'new', 'edit', 'site', 'kotmatros', 'www',
  'mail', 'smtp', 'imap', 'pop', 'ftp', 'ns1', 'ns2', 'mx', 'webmail', 'cdn', 'static', 'img', 'media', 'files', 'club', 'shop',
  'help', 'support', 'blog', 'test', 'dev', 'stage', 'staging', 'demo-admin', 'm', 'my', 'id', 'auth', 'pay', 'status', '_acme-challenge']);
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const COLORS = ['#61CCF5', '#1F78B8', '#F35D6B', '#E8913A', '#3FA66A', '#8A6CD8', '#444141', '#B0855B'];

const TR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o',
  п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
const slugify = (s) => String(s || '').toLowerCase().split('').map(c => TR[c] ?? c).join('')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');

// Поддомены сайтов: если задан KENNEL_DOMAIN (например ligalap.ru), сайт питомника открывается
// по адресу slug.ligalap.ru, а старые ссылки /k/slug перенаправляются туда.
const kennelDomain = () => (process.env.KENNEL_DOMAIN || '').toLowerCase().replace(/^\.+|\.+$/g, '');
const siteUrl = (slug, base) => kennelDomain() ? `https://${slug}.${kennelDomain()}` : `${base}/k/${slug}`;
const SUB_PATH = /^\/(?:|gallery|apply|a\/\d+|l\/\d+)$/;

function subdomain(host, kd, publicUrl) {
  if (!kd) return null;
  host = String(host || '').toLowerCase().replace(/:\d+$/, '');
  if (!host.endsWith('.' + kd) || (publicUrl && new URL(publicUrl).hostname === host)) return null;
  const sub = host.slice(0, -kd.length - 1);
  return sub && !RESERVED.has(sub) && SLUG_RE.test(sub) ? sub : null;
}

function subdomainPath(sub, url) {
  const q = url.indexOf('?'), path = q < 0 ? url : url.slice(0, q), qs = q < 0 ? '' : url.slice(q);
  return SUB_PATH.test(path) ? `/k/${sub}${path === '/' ? '' : path}${qs}` : null;
}

// Ставится раньше статики и сессий: переписывает адреса поддомена во внутренние /k/slug/...
function subdomainRouter(req, res, next) {
  const sub = subdomain(req.get('Host'), kennelDomain(), process.env.PUBLIC_URL);
  if (!sub) return next();
  const path = req.url.split('?')[0];
  req.kennelSub = sub;
  if (!['GET', 'HEAD'].includes(req.method) && !(req.method === 'POST' && path === '/apply')) {
    return res.sendStatus(403);
  }
  const route = subdomainPath(sub, req.url);
  if (route) {
    req.url = route;
    return next();
  }
  // фото, стили, скрипты, логотип — как есть; всё остальное (кабинет и т.п.) — на основной сайт
  if (path === '/icons/favicon-32.png' || path === '/icons/apple-touch-icon.png') return next();
  if (/^\/(p|brand)\//.test(path) || /^\/(kennel\.(css|js)|favicon\.ico|robots\.txt)$/.test(path)) return next();
  const club = process.env.PUBLIC_URL;
  return club ? res.redirect(302, club + req.url) : res.status(404).send('Не найдено');
}

module.exports = function siteRoutes(app, h) {
  const { siteViews: SV = require('./siteViews'), breedingViews: BV = require('./breedingViews') } = h;
  // A separate host can provide its own database and notification policy.
  const { pool = require('./db').pool, notifyManagers = require('./notify').notifyManagers,
    telegram = require('./telegram') } = h;
  const { wrap, auth, page, flash, clean, toInt, normPhone, EMAIL_RE, isUrl } = h;

  const back = (req, fallback) => {
    try { const u = new URL(req.get('Referer')); if (u.host === req.get('host')) return u.pathname + u.search; } catch { /* нет Referer */ }
    return fallback;
  };
  // У заводчика может быть несколько питомников; текущий хранится в сессии.
  const MAX_KENNELS = 10;
  const myKennels = async (uid) => (await pool.query(
    `SELECT k.*, (SELECT count(*) FROM inquiries i WHERE i.kennel_id=k.id AND i.status='new')::int AS new_inq
     FROM kennel_sites k WHERE user_id=$1 ORDER BY id`, [uid])).rows;
  const loadKennel = async (req) => {
    const list = await myKennels(req.user.id);
    if (!list.length) return null;
    const site = list.find(k => k.id === req.session.kennel) || list[0];
    req.session.kennel = site.id;
    if (h.domain) site.domain = h.domain;
    site.url = h.pathOnly ? h.base(req) + '/k/' + site.slug : siteUrl(site.slug, h.base(req));
    req.site = site;
    req.kennels = list;
    req.dueCount = await CAL.dueCount(site.id, pool);
    return site;
  };
  const needSite = (fn) => wrap(async (req, res) => {
    if (!(await loadKennel(req))) return res.redirect('/app/site');
    return fn(req, res);
  });
  const cabinet = (req, res, title, body) => page(req, res, title, SV.cabinetShell({
    site: req.site, kennels: req.kennels, path: req.path, newCount: req.site.new_inq, dueCount: req.dueCount, body }));
  const files = (mw) => (req, res, next) => mw(req, res, (err) => {
    if (err) { flash(req, 'error', err.code === 'LIMIT_FILE_SIZE' ? 'Фото больше 15 МБ — уменьшите его' : `Не больше ${MAX_FILES} фото за раз`); return res.redirect(back(req, '/app/site')); }
    next();
  });
  const photosOf = async (where, args) => (await pool.query(`SELECT key, width, height FROM photos WHERE ${where} ORDER BY sort, id`, args)).rows;
  const url = (s) => { const v = clean(s, 300); if (!v) return null; const w = /^https?:\/\//.test(v) ? v : 'https://' + v; return isUrl(w) ? w : null; };
  const handle = (s) => clean(String(s || '').replace(/^@/, ''), 200);
  // WhatsApp: номер телефона или ссылка wa.me/… → храним номер.
  const whatsapp = (s) => { const v = String(s || '').trim(); if (!v) return null; const m = /wa\.me\/(\d+)/.exec(v); return normPhone(m ? m[1] : v); };
  // MAX: ссылка на профиль или ник → ссылка max.ru.
  const maxLink = (s) => {
    const v = clean(s, 300); if (!v) return null;
    if (/^https?:\/\//.test(v)) return isUrl(v) ? v : null;
    if (/max\.ru\//.test(v)) return url(v);
    const nick = v.replace(/^@/, '');
    return /^[\w.-]{2,64}$/.test(nick) ? `https://max.ru/${nick}` : null;
  };

  // Малыши помёта: «всего» и «свободно» у помёта пересчитываются по карточкам.
  const litterKids = async (litterId, onlyPublic) => (await pool.query(
    `SELECT o.*, i.name AS buyer, (SELECT key FROM photos p WHERE p.offspring_id=o.id ORDER BY sort, id LIMIT 1) AS cover
       ${onlyPublic ? ", ARRAY(SELECT key FROM photos p WHERE p.offspring_id=o.id ORDER BY sort, id) AS photos" : ''}
     FROM offspring o LEFT JOIN inquiries i ON i.id=o.inquiry_id
     WHERE o.litter_id=$1 ${onlyPublic ? 'AND o.is_public' : ''} ORDER BY o.sort, o.id`, [litterId])).rows;
  const syncLitter = async (litterId) => pool.query(
    `UPDATE site_litters l SET total=c.total, available=c.free
     FROM (SELECT count(*)::int total, count(*) FILTER (WHERE status='available' AND is_public)::int free FROM offspring WHERE litter_id=$1) c
     WHERE l.id=$1 AND c.total > 0`, [litterId]);
  const litterSpecies = async (l, site) => {
    if (l.dam_id) { const r = (await pool.query('SELECT species FROM animals WHERE id=$1', [l.dam_id])).rows[0]; if (r) return r.species; }
    return site.species;
  };

  // ---------- кабинет: создание и настройки ----------
  app.get('/app/site', auth, wrap(async (req, res) => {
    const site = await loadKennel(req);
    if (!site) {
      return page(req, res, 'Мой питомник', SV.createPage({ user: req.user, domain: h.domain, slug: slugify(req.user.kennel || req.user.name) }));
    }
    if(req.club)site.clubPage=(await pool.query('SELECT FROM home_pages WHERE kennel_id=$1 AND published IS NOT NULL',[site.id])).rowCount>0;
    const n = async (sql) => (await pool.query(sql, [site.id])).rows[0].n;
    const stats = {
      animals: await n('SELECT count(*)::int n FROM animals WHERE kennel_id=$1'),
      litters: await n('SELECT count(*)::int n FROM site_litters WHERE kennel_id=$1'),
      photos: await n('SELECT count(*)::int n FROM photos WHERE kennel_id=$1'),
      inquiries: await n('SELECT count(*)::int n FROM inquiries WHERE kennel_id=$1'),
    };
    cabinet(req, res, 'Мой питомник', SV.settingsPage({ site, stats, colors: COLORS, base: h.base(req) }));
  }));
  app.get('/app/site/new', auth, wrap(async (req, res) => {
    const list = await myKennels(req.user.id);
    if (list.length >= MAX_KENNELS) { flash(req, 'error', `Не больше ${MAX_KENNELS} питомников`); return res.redirect('/app/site'); }
    page(req, res, 'Новый питомник', SV.createPage({ user: req.user, domain: h.domain, another: list.length > 0 }));
  }));
  app.post('/app/site/switch', auth, wrap(async (req, res) => {
    const id = toInt(req.body.kennel);
    if (id && (await pool.query('SELECT 1 FROM kennel_sites WHERE id=$1 AND user_id=$2', [id, req.user.id])).rowCount) req.session.kennel = id;
    else if(req.club)return res.sendStatus(404);
    if(req.club&&['calendar','animals','gallery','inquiries','settings'].includes(req.body.section))
      return res.redirect(303,req.body.section==='settings'?'/app/site':'/app/site/'+req.body.section);
    // со страницы конкретного животного/помёта — в начало раздела
    const to = back(req, '/app/site').replace(/^(\/app\/site\/(?:animals|litters|calendar|inquiries|gallery|form))\/.*$/, '$1').replace(/^\/app\/site\/kids\/.*$/, '/app/site/litters');
    res.redirect(to.startsWith('/app/site') ? to.split('?')[0] : '/app/site');
  }));

  app.post('/app/site', auth, wrap(async (req, res) => {
    const count = (await myKennels(req.user.id)).length;
    if (count >= MAX_KENNELS) { flash(req, 'error', `Не больше ${MAX_KENNELS} питомников`); return res.redirect('/app/site'); }
    const title = clean(req.body.title, 120);
    const slug = slugify(req.body.slug || title);
    const species = ['dog', 'cat', 'both'].includes(req.body.species) ? req.body.species : 'dog';
    let err = !title ? 'Укажите название питомника' : !SLUG_RE.test(slug) || RESERVED.has(slug) ? 'Адрес сайта: латиница, цифры и дефис, от 3 до 40 символов' : null;
    if (!err && (await pool.query('SELECT 1 FROM kennel_sites WHERE slug=$1', [slug])).rowCount) err = 'Такой адрес уже занят — выберите другой';
    if (err) { flash(req, 'error', err); return page(req, res, 'Новый питомник', SV.createPage({ user: req.user, domain: h.domain, slug, title, species, another: count > 0 })); }
    const u = req.user;
    const first = count === 0;
    const id = (await pool.query(
      `INSERT INTO kennel_sites (user_id, slug, title, city, breeds, species, phone, email, social_tg, social_vk, social_inst)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [u.id, slug, title, u.city, first ? u.breeds : null, species,
        ...(req.club ? [null,null,null,null,null] : [u.phone,u.email,u.social_tg,u.social_vk,u.social_inst])])).rows[0].id;
    req.session.kennel = id;
    flash(req, 'ok', `Питомник «${title}» создан. Добавьте животных и фото, а когда всё будет готово — опубликуйте сайт.`);
    res.redirect('/app/site');
  }));

  app.post('/app/site/settings', auth, files(upload.single('cover')), needSite(async (req, res) => {
    const b = req.body, s = req.site;
    const title = clean(b.title, 120);
    const slug = slugify(b.slug);
    let err = !title ? 'Укажите название питомника' : !SLUG_RE.test(slug) || RESERVED.has(slug) ? 'Адрес сайта: латиница, цифры и дефис, от 3 до 40 символов' : null;
    if (!err && slug !== s.slug && (await pool.query('SELECT 1 FROM kennel_sites WHERE slug=$1', [slug])).rowCount) err = 'Такой адрес уже занят — выберите другой';
    const email = clean(b.email, 200);
    if (!err && email && !EMAIL_RE.test(email)) err = 'Проверьте почту для связи';
    const wa = whatsapp(b.whatsapp), mx = maxLink(b.max_link);
    if (!err && b.whatsapp && String(b.whatsapp).trim() && !wa) err = 'Проверьте номер WhatsApp';
    if (!err && b.max_link && String(b.max_link).trim() && !mx) err = 'Проверьте ссылку на MAX';
    if (err) { flash(req, 'error', err); return res.redirect('/app/site'); }
    let cover = s.cover_key;
    if (req.file) {
      const { keys } = await savePhotos(req.user.id, [req.file], { album: '_cover', kennelId: s.id }, pool);
      if (keys[0]) {
        if (cover) await pool.query('DELETE FROM photos WHERE key=$1 AND user_id=$2', [cover, req.user.id]);
        cover = keys[0];
      }
    }
    if (b.cover_remove && !req.file && cover) {
      await pool.query('DELETE FROM photos WHERE key=$1 AND user_id=$2', [cover, req.user.id]);
      cover = null;
    }
    await pool.query(
      `UPDATE kennel_sites SET slug=$2, title=$3, tagline=$4, about=$5, city=$6, breeds=$7, species=$8, color=$9, cover_key=$10,
         announcement=$11, phone=$12, email=$13, social_tg=$14, social_vk=$15, social_inst=$16, website=$17,
         apply_open=$18, apply_note=$19, whatsapp=$20, max_link=$21, updated_at=now() WHERE id=$1`,
      [s.id, slug, title, clean(b.tagline, 200), clean(b.about, 5000), clean(b.city, 100), clean(b.breeds, 200),
       ['dog', 'cat', 'both'].includes(b.species) ? b.species : s.species, COLORS.includes(b.color) ? b.color : s.color, cover,
       clean(b.announcement, 300), b.phone ? normPhone(b.phone) : null, email ? email.toLowerCase() : null,
       handle(b.social_tg), handle(b.social_vk), handle(b.social_inst), url(b.website),
       !!b.apply_open, clean(b.apply_note, 500), wa, mx]);
    flash(req, 'ok', 'Настройки сайта сохранены');
    res.redirect('/app/site');
  }));

  app.post('/app/site/publish', auth, needSite(async (req, res) => {
    const on = req.body.on === '1';
    if(req.club&&!on){
      if(req.body.on!=='0')return res.sendStatus(422);
      await require('./db/transaction').inTx(db=>require('./services/v2/home').unpublish(db,req.user.id,req.site.id));
      flash(req,'ok','Сайт и страница клуба сняты с публикации.');
      return res.redirect('/app/site');
    }
    await pool.query('UPDATE kennel_sites SET published=$2, updated_at=now() WHERE id=$1', [req.site.id, on]);
    if (on && !req.site.published) notifyManagers?.(`Опубликован сайт питомника «${req.site.title}» (${req.user.name}): ${req.site.url}`);
    flash(req, 'ok', on ? 'Сайт опубликован — им можно делиться' : 'Сайт снят с публикации');
    res.redirect('/app/site');
  }));

  // ---------- кабинет: животные ----------
  const animalFields = (b) => ({
    name: clean(b.name, 120), species: b.species === 'cat' ? 'cat' : 'dog', breed: clean(b.breed, 100), sex: b.sex === 'm' ? 'm' : 'f',
    color: clean(b.color, 100), birth_date: DATE_RE.test(b.birth_date || '') ? b.birth_date : null, reg_no: clean(b.reg_no, 100),
    titles: clean(b.titles, 500), health: clean(b.health, 1000), sire: clean(b.sire, 200), dam: clean(b.dam, 200),
    about: clean(b.about, 5000), is_public: !!b.is_public, retired: !!b.retired, sort: toInt(b.sort) || 0,
  });
  const ANIMAL_COLS = ['name', 'species', 'breed', 'sex', 'color', 'birth_date', 'reg_no', 'titles', 'health', 'sire', 'dam', 'about', 'is_public', 'retired', 'sort'];

  app.get('/app/site/animals', auth, needSite(async (req, res) => {
    const list = (await pool.query(
      `SELECT a.*, (SELECT key FROM photos p WHERE p.animal_id=a.id ORDER BY sort, id LIMIT 1) AS cover,
         (SELECT count(*)::int FROM photos p WHERE p.animal_id=a.id) AS photos
       FROM animals a WHERE kennel_id=$1 ORDER BY retired, sort, id`, [req.site.id])).rows;
    cabinet(req, res, 'Животные', SV.animalsList({ list, site: req.site }));
  }));
  app.get('/app/site/animals/new', auth, needSite(async (req, res) => {
    cabinet(req, res, 'Новое животное', SV.animalForm({ a: { species: req.site.species === 'cat' ? 'cat' : 'dog', breed: (req.site.breeds || '').split(',')[0].trim(), is_public: true }, photos: [] }));
  }));
  app.post('/app/site/animals', auth, files(upload.array('photos', MAX_FILES)), needSite(async (req, res) => {
    const f = animalFields(req.body);
    if (!f.name) { flash(req, 'error', 'Укажите кличку'); return res.redirect('/app/site/animals/new'); }
    const id = (await pool.query(
      `INSERT INTO animals (user_id, kennel_id, ${ANIMAL_COLS.join(',')}) VALUES ($1, $2, ${ANIMAL_COLS.map((_, i) => '$' + (i + 3)).join(',')}) RETURNING id`,
      [req.user.id, req.site.id, ...ANIMAL_COLS.map(c => f[c])])).rows[0].id;
    const r = await savePhotos(req.user.id, req.files, { animalId: id, kennelId: req.site.id }, pool);
    flash(req, 'ok', `Животное добавлено${r.keys.length ? `, фото: ${r.keys.length}` : ''}`);
    res.redirect(`/app/site/animals/${id}`);
  }));
  const ownAnimal = async (req) => (await pool.query('SELECT * FROM animals WHERE id=$1 AND kennel_id=$2', [toInt(req.params.id), req.site.id])).rows[0];
  app.get('/app/site/animals/:id', auth, needSite(async (req, res) => {
    const a = await ownAnimal(req);
    if (!a) return res.redirect('/app/site/animals');
    const ev = await CAL.animalEvents(req.site.id, a.id, pool);
    const forecast = a.sex === 'f' ? CAL.heatForecast(ev.heats, a.species, CAL.today()) : null;
    cabinet(req, res, a.name, SV.animalForm({ a, photos: await photosOf('animal_id=$1', [a.id]), site: req.site,
      calendarHtml: BV.animalCalendar({ a, ev, forecast }) }));
  }));
  app.post('/app/site/animals/:id', auth, files(upload.array('photos', MAX_FILES)), needSite(async (req, res) => {
    const a = await ownAnimal(req);
    if (!a) return res.redirect('/app/site/animals');
    if (req.body.delete) {
      await pool.query('DELETE FROM animals WHERE id=$1', [a.id]);
      flash(req, 'ok', `«${a.name}» удалён(а) с сайта`);
      return res.redirect('/app/site/animals');
    }
    const f = animalFields(req.body);
    if (!f.name) { flash(req, 'error', 'Укажите кличку'); return res.redirect(`/app/site/animals/${a.id}`); }
    await pool.query(`UPDATE animals SET ${ANIMAL_COLS.map((c, i) => `${c}=$${i + 2}`).join(',')} WHERE id=$1`, [a.id, ...ANIMAL_COLS.map(c => f[c])]);
    const r = await savePhotos(req.user.id, req.files, { animalId: a.id, kennelId: req.site.id }, pool);
    flash(req, 'ok', `Сохранено${r.keys.length ? `, добавлено фото: ${r.keys.length}` : ''}`);
    res.redirect(`/app/site/animals/${a.id}`);
  }));

  // ---------- кабинет: помёты ----------
  const litterFields = (b) => ({
    status: ['planned', 'born', 'closed'].includes(b.status) ? b.status : 'born', breed: clean(b.breed, 100),
    sire_id: toInt(b.sire_id), dam_id: toInt(b.dam_id), sire_name: clean(b.sire_name, 200), dam_name: clean(b.dam_name, 200),
    birth_date: DATE_RE.test(b.birth_date || '') ? b.birth_date : null, expected: clean(b.expected, 100),
    total: Math.max(0, Math.min(toInt(b.total) ?? 0, 30)) || null, available: Math.max(0, Math.min(toInt(b.available) ?? 0, 30)),
    price: clean(b.price, 100), about: clean(b.about, 5000), is_public: !!b.is_public,
    mating_date: DATE_RE.test(b.mating_date || '') ? b.mating_date : null, gohome_date: DATE_RE.test(b.gohome_date || '') ? b.gohome_date : null,
  });
  const LITTER_COLS = ['status', 'breed', 'sire_id', 'dam_id', 'sire_name', 'dam_name', 'birth_date', 'expected', 'total', 'available', 'price', 'about', 'is_public', 'mating_date', 'gohome_date'];
  const myAnimals = async (kid) => (await pool.query('SELECT id, name, sex, breed FROM animals WHERE kennel_id=$1 ORDER BY sort, id', [kid])).rows;
  const checkParents = async (kid, f) => {
    for (const k of ['sire_id', 'dam_id']) {
      if (f[k] && !(await pool.query('SELECT 1 FROM animals WHERE id=$1 AND kennel_id=$2', [f[k], kid])).rowCount) f[k] = null;
    }
    return f;
  };

  app.get('/app/site/litters', auth, needSite(async (req, res) => {
    const list = (await pool.query(
      `SELECT l.*, s.name AS sire, d.name AS dam, (SELECT key FROM photos p WHERE p.litter_id=l.id ORDER BY sort, id LIMIT 1) AS cover
       FROM site_litters l LEFT JOIN animals s ON s.id=l.sire_id LEFT JOIN animals d ON d.id=l.dam_id
       WHERE l.kennel_id=$1 ORDER BY (l.status='closed'), COALESCE(l.birth_date, l.created_at::date) DESC`, [req.site.id])).rows;
    cabinet(req, res, 'Помёты на сайте', SV.littersList({ list, site: req.site }));
  }));
  app.get('/app/site/litters/new', auth, needSite(async (req, res) => {
    cabinet(req, res, 'Новый помёт', SV.litterForm({ l: { status: 'born', breed: (req.site.breeds || '').split(',')[0].trim(), is_public: true, available: 0 }, photos: [], animals: await myAnimals(req.site.id), site: req.site }));
  }));
  app.post('/app/site/litters', auth, files(upload.array('photos', MAX_FILES)), needSite(async (req, res) => {
    const f = await checkParents(req.site.id, litterFields(req.body));
    const id = (await pool.query(
      `INSERT INTO site_litters (user_id, kennel_id, ${LITTER_COLS.join(',')}) VALUES ($1, $2, ${LITTER_COLS.map((_, i) => '$' + (i + 3)).join(',')}) RETURNING id`,
      [req.user.id, req.site.id, ...LITTER_COLS.map(c => f[c])])).rows[0].id;
    await savePhotos(req.user.id, req.files, { litterId: id, kennelId: req.site.id }, pool);
    flash(req, 'ok', 'Помёт добавлен на сайт');
    res.redirect(`/app/site/litters/${id}`);
  }));
  const ownLitter = async (req) => (await pool.query('SELECT * FROM site_litters WHERE id=$1 AND kennel_id=$2', [toInt(req.params.id), req.site.id])).rows[0];
  app.get('/app/site/litters/:id', auth, needSite(async (req, res) => {
    const l = await ownLitter(req);
    if (!l) return res.redirect('/app/site/litters');
    const kids = await litterKids(l.id);
    const species = await litterSpecies(l, req.site);
    cabinet(req, res, 'Помёт', SV.litterForm({ l, photos: await photosOf('litter_id=$1', [l.id]), animals: await myAnimals(req.site.id), site: req.site,
      hasKids: kids.length > 0, kidsHtml: BV.kidsBlock({ l, kids, species }) }));
  }));
  app.post('/app/site/litters/:id', auth, files(upload.array('photos', MAX_FILES)), needSite(async (req, res) => {
    const l = await ownLitter(req);
    if (!l) return res.redirect('/app/site/litters');
    if (req.body.delete) {
      await pool.query('DELETE FROM site_litters WHERE id=$1', [l.id]);
      flash(req, 'ok', 'Помёт удалён с сайта');
      return res.redirect('/app/site/litters');
    }
    const f = await checkParents(req.site.id, litterFields(req.body));
    await pool.query(`UPDATE site_litters SET ${LITTER_COLS.map((c, i) => `${c}=$${i + 2}`).join(',')} WHERE id=$1`, [l.id, ...LITTER_COLS.map(c => f[c])]);
    await syncLitter(l.id);
    const r = await savePhotos(req.user.id, req.files, { litterId: l.id, kennelId: req.site.id }, pool);
    flash(req, 'ok', `Сохранено${r.keys.length ? `, добавлено фото: ${r.keys.length}` : ''}`);
    res.redirect(`/app/site/litters/${l.id}`);
  }));

  // ---------- кабинет: галерея и фото ----------
  app.get('/app/site/gallery', auth, needSite(async (req, res) => {
    const photos = (await pool.query(
      `SELECT key, album FROM photos WHERE kennel_id=$1 AND album IS NOT NULL AND album <> '_cover' ORDER BY album, sort, id`, [req.site.id])).rows;
    const used = (await pool.query('SELECT count(*)::int n FROM photos WHERE user_id=$1', [req.user.id])).rows[0].n;
    cabinet(req, res, 'Галерея', SV.galleryManage({ photos, used, site: req.site }));
  }));
  app.post('/app/site/gallery', auth, files(upload.array('photos', MAX_FILES)), needSite(async (req, res) => {
    const album = clean(req.body.album, 80) || 'Фото';
    if (album === '_cover') return res.redirect('/app/site/gallery');
    const r = await savePhotos(req.user.id, req.files, { album, kennelId: req.site.id }, pool);
    flash(req, r.keys.length ? 'ok' : 'error', r.keys.length ? `Загружено фото: ${r.keys.length}` : 'Выберите фото (JPG, PNG, WEBP, HEIC)');
    res.redirect('/app/site/gallery');
  }));
  app.post('/app/site/photos/:key', auth, wrap(async (req, res) => {
    const { rows } = await pool.query('SELECT * FROM photos WHERE key=$1 AND user_id=$2', [String(req.params.key), req.user.id]);
    const p = rows[0];
    if (p && req.body.action === 'delete') await pool.query('DELETE FROM photos WHERE id=$1', [p.id]);
    if (p && req.body.action === 'first') {
      await pool.query(
        `UPDATE photos SET sort=(SELECT COALESCE(min(sort),0)-1 FROM photos WHERE user_id=$2 AND kennel_id IS NOT DISTINCT FROM $7 AND album IS NOT DISTINCT FROM $3
           AND animal_id IS NOT DISTINCT FROM $4 AND litter_id IS NOT DISTINCT FROM $5 AND offspring_id IS NOT DISTINCT FROM $6) WHERE id=$1`,
        [p.id, req.user.id, p.album, p.animal_id, p.litter_id, p.offspring_id, p.kennel_id]);
    }
    res.redirect(back(req, '/app/site'));
  }));

  // ---------- малыши, заявки и лист ожидания, анкета, календарь ----------
  require('./breeding')(app, { ...h, needSite, cabinet, files, photosOf, back, syncLitter, litterKids, litterSpecies, myAnimals, DATE_RE });

  // ---------- публичный сайт ----------
  const loadSite = async (req) => {
    // Keep the recipient stable through the consent check and insert.
    const lock = h.inquiryConsent && req.method === 'POST' ? ' FOR SHARE' : '';
    const s = (await pool.query('SELECT * FROM kennel_sites WHERE slug=$1' + lock, [String(req.params.slug).toLowerCase()])).rows[0];
    if (!s) return null;
    const owner = (req.club ? req.kennelOwnerId : req.user?.id) === s.user_id;
    if (!s.published && !owner) return null;
    s.owner = owner;
    if (h.pathOnly) s.pathOnly = true;
    s.base = req.kennelSub ? '' : `/k/${s.slug}`;
    s.club = req.kennelSub ? (h.clubUrl || process.env.PUBLIC_URL || '') : '/';
    return s;
  };
  const publicAnimals = async (s) => (await pool.query(
    `SELECT a.*, (SELECT key FROM photos p WHERE p.animal_id=a.id ORDER BY sort, id LIMIT 1) AS cover
     FROM animals a WHERE kennel_id=$1 AND is_public ORDER BY retired, sort, id`, [s.id])).rows;
  const publicLitters = async (s, extra = '', args = []) => (await pool.query(
    `SELECT l.*, sa.name AS sire, da.name AS dam, sa.is_public AS sire_pub, da.is_public AS dam_pub,
       (SELECT key FROM photos p WHERE p.litter_id=l.id ORDER BY sort, id LIMIT 1) AS cover
     FROM site_litters l LEFT JOIN animals sa ON sa.id=l.sire_id AND sa.kennel_id=l.kennel_id AND sa.is_public
       LEFT JOIN animals da ON da.id=l.dam_id AND da.kennel_id=l.kennel_id AND da.is_public
     WHERE l.kennel_id=$1 AND l.is_public ${extra}
     ORDER BY (l.status='closed'), (l.status='planned'), COALESCE(l.birth_date, l.created_at::date) DESC`, [s.id, ...args])).rows;
  const send = (res, s, view) => {
    // Уведомления из кабинета не должны попадать в общий кэш публичной страницы.
    res.set('Cache-Control', s.owner || res.req.session.uid ? 'no-store' : 'private, no-cache, must-revalidate');
    res.send(String(view));
  };
  const notFound = (res) => res.status(404).send(String(SV.publicNotFound()));
  const siteFlash = (req) => { const f = req.session.flash; delete req.session.flash; return f; };

  // Старые адреса /k/slug/... на основном домене → поддомен (если поддомены включены).
  if (!h.pathOnly) app.get(/^\/k\/([a-z0-9-]+)(\/.*)?$/, wrap(async (req, res, next) => {
    const kd = kennelDomain();
    if (!kd || req.kennelSub || !SLUG_RE.test(req.params[0])) return next();
    const rest = req.params[1] || '', q = req.url.indexOf('?');
    if (rest && !SUB_PATH.test(rest)) return next();
    // Приватный просмотр остаётся на домене с сессией владельца.
    res.set('Cache-Control', 'no-store');
    const previewUser=req.club ? req.kennelOwnerId : req.user?.id;
    if (previewUser && (await pool.query(
      'SELECT 1 FROM kennel_sites WHERE slug=$1 AND user_id=$2', [req.params[0], previewUser])).rowCount) return next();
    res.redirect(302, `https://${req.params[0]}.${kd}${rest}${q < 0 ? '' : req.url.slice(q)}`);
  }));

  app.get('/k/:slug', wrap(async (req, res) => {
    const s = await loadSite(req);
    if (!s) return notFound(res);
    const gallery = (await pool.query(
      `SELECT key FROM photos WHERE kennel_id=$1 AND album IS NOT NULL AND album <> '_cover' ORDER BY created_at DESC, id DESC LIMIT 8`, [s.id])).rows;
    send(res, s, SV.publicHome({ s, animals: await publicAnimals(s), litters: await publicLitters(s, "AND l.status <> 'closed'"), gallery,
      flash: siteFlash(req), base: h.base(req) }));
  }));
  app.get('/k/:slug/a/:id', wrap(async (req, res) => {
    const s = await loadSite(req);
    if (!s) return notFound(res);
    const a = (await pool.query('SELECT * FROM animals WHERE id=$1 AND kennel_id=$2 AND is_public', [toInt(req.params.id), s.id])).rows[0];
    if (!a) return notFound(res);
    send(res, s, SV.publicAnimal({ s, a, photos: await photosOf('animal_id=$1', [a.id]),
      litters: await publicLitters(s, 'AND (l.sire_id=$2 OR l.dam_id=$2)', [a.id]), base: h.base(req) }));
  }));
  app.get('/k/:slug/l/:id', wrap(async (req, res) => {
    const s = await loadSite(req);
    if (!s) return notFound(res);
    const l = (await publicLitters(s, 'AND l.id=$2', [toInt(req.params.id)]))[0];
    if (!l) return notFound(res);
    const kids = await litterKids(l.id, true);
    l.dam_species = await litterSpecies(l, s);
    send(res, s, SV.publicLitter({ s, l, kids, photos: await photosOf('litter_id=$1', [l.id]), base: h.base(req) }));
  }));
  app.get('/k/:slug/gallery', wrap(async (req, res) => {
    const s = await loadSite(req);
    if (!s) return notFound(res);
    const photos = (await pool.query(
      `SELECT key, album, width, height FROM photos WHERE kennel_id=$1 AND album IS NOT NULL AND album <> '_cover' ORDER BY album, sort, id`, [s.id])).rows;
    send(res, s, SV.publicGallery({ s, photos, base: h.base(req) }));
  }));

  // Заявки: простая защита от спама — скрытое поле и не больше 5 заявок в час с одного адреса.
  const hits = new Map();
  const tooMany = (ip) => {
    const now = Date.now(), list = (hits.get(ip) || []).filter(t => now - t < 3600e3);
    list.push(now); hits.set(ip, list);
    if (hits.size > 5000) hits.clear();
    return list.length > 5;
  };
  // Малыш или помёт, на который оставляют заявку (?kid=, ?litter=) — только опубликованные и свободные.
  const applyTarget = async (s, kidId, litterId) => {
    if (kidId) {
      const k = (await pool.query(
        `SELECT o.*, (SELECT key FROM photos p WHERE p.offspring_id=o.id ORDER BY sort, id LIMIT 1) AS cover
         FROM offspring o JOIN site_litters l ON l.id=o.litter_id
         WHERE o.id=$1 AND o.kennel_id=$2 AND o.is_public AND o.status='available' AND l.is_public AND l.status <> 'closed'`, [kidId, s.id])).rows[0];
      if (k) {
        const l = (await publicLitters(s, 'AND l.id=$2', [k.litter_id]))[0];
        k.litter = l ? SV.helpers.pair(l) || l.breed || '' : '';
        return { kid: k, litterId: k.litter_id };
      }
    }
    if (litterId) {
      const l = (await publicLitters(s, "AND l.id=$2 AND l.status <> 'closed'", [litterId]))[0];
      if (l) return { litter: SV.helpers.pair(l) || l.breed || 'Помёт', litterId: l.id };
    }
    return {};
  };
  const applyPage = async (req, res, s, values, extra = {}) => {
    const t = await applyTarget(s, toInt(values.kid), toInt(values.litter));
    const litters = await publicLitters(s, "AND l.status <> 'closed'");
    // При ошибке в форме остаются имя и контакты посетителя.
    res.set('Cache-Control', 'no-store').send(String(SV.publicApply({
      s, litters, values: { ...values, litter_id: t.kid ? null : t.litterId }, kid: t.kid, litter: t.litter,
      flash: siteFlash(req), base: h.base(req), consent: h.inquiryConsent?.(s), ...extra
    })));
  };
  app.get('/k/:slug/apply', wrap(async (req, res) => {
    const s = await loadSite(req);
    if (!s) return notFound(res);
    await applyPage(req, res, s, { interest: clean(req.query.about, 200) || '', kid: req.query.kid, litter: req.query.litter }, { sent: req.query.sent === '1' });
  }));
  app.post('/k/:slug/apply', wrap(async (req, res) => {
    const s = await loadSite(req);
    if (!s) return notFound(res);
    const b = req.body;
    const to = `${s.base}/apply`;
    if (b.website2) return res.redirect(to + '?sent=1');
    const consent = h.inquiryConsent?.(s);
    if (consent && !consent.matches(b)) {
      return applyPage(req, res.status(409), s, {}, { flash: { type: 'error',
        text: 'Форма устарела. Проверьте получателя и заполните заявку заново.' } });
    }
    const agreed = consent ? b.consent === '1' : b.consent;
    const name = clean(b.name, 100), phone = b.phone ? normPhone(b.phone) : null, email = clean(b.email, 200);
    // ответы на вопросы анкеты
    const questions = formQuestions(s.form_fields);
    const answers = [];
    let qErr = null;
    for (const q of questions) {
      let a = clean(b[q.name], 300);
      if (a && q.type === 'choice' && !q.options.includes(a)) a = null;
      if (!a && q.req && !qErr) qErr = `Ответьте на вопрос «${q.label}»`;
      if (a) answers.push({ k: q.name, q: q.label, a });
    }
    const ans = (k) => (answers.find(x => x.k === k) || {}).a;
    let err = !s.apply_open ? 'Питомник сейчас не принимает заявки'
      : !name ? 'Укажите имя' : !phone && !email ? 'Оставьте телефон или почту для связи'
      : email && !EMAIL_RE.test(email) ? 'Проверьте адрес почты' : qErr || (!agreed ? 'Нужно согласие на обработку персональных данных' : null);
    if (consent && !agreed) res.status(422);
    if (!err && tooMany(req.ip)) err = 'Слишком много заявок — попробуйте позже';
    if (err) return applyPage(req, res, s, b, { flash: { type: 'error', text: err } });
    const t = await applyTarget(s, toInt(b.kid), toInt(b.litter));
    const interest = t.kid ? `${BV.kidName(t.kid)} ${t.kid.sex === 'f' ? '♀' : '♂'}, помёт ${t.kid.litter}` : t.litter ? `Помёт ${t.litter}` : clean(b.interest, 200);
    await pool.query(
      `INSERT INTO inquiries (user_id, name, phone, email, city, interest, message, answers, want_sex, want_class, want_color, litter_id, offspring_id, kennel_id
         ${consent ? ',consent_version,consent_at,consent_kennel_title,consent_owner_id' : ''})
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14${consent ? ',$15,clock_timestamp(),$16,$1' : ''})`,
      [s.user_id, name, phone, email ? email.toLowerCase() : null, clean(b.city, 100), interest, clean(b.message, 3000),
       answers.length ? JSON.stringify(answers.map(({ q, a }) => ({ q, a }))) : null,
       SEX_OF[ans('want_sex')] || (t.kid ? t.kid.sex : null), CLASS_OF[ans('want_class')] || null, ans('want_color') || null,
       t.litterId || null, t.kid ? t.kid.id : null, s.id, ...(consent ? [consent.version, s.title] : [])]);
    const e = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    telegram?.notifyUser(s.user_id, `📩 <b>Новая заявка — ${e(s.title)}</b>\n${e(name)}${clean(b.city, 100) ? ', ' + e(clean(b.city, 100)) : ''}\n` +
      `${[phone, email].filter(Boolean).map(e).join(' · ')}${interest ? `\nИнтересует: ${e(interest)}` : ''}` +
      `${process.env.PUBLIC_URL && !telegram.appUrl() ? `\n\n<a href="${process.env.PUBLIC_URL}/app/site/inquiries?f=new">Открыть заявки</a>` : ''}`,
      telegram.appKb('📩 Открыть заявки', 'inquiries')).catch(() => {});
    res.redirect(to + '?sent=1');
  }));
};

module.exports.slugify = slugify;
module.exports.subdomainRouter = subdomainRouter;
module.exports.subdomain = subdomain;
module.exports.subdomainPath = subdomainPath;
