// Шаблоны «Сайта питомника»: управление в кабинете и публичные страницы /k/:slug.
const { html, raw, date } = require('./html');
const { brandIcons } = require('./brandIcons');
const { photoUrl, MAX_FILES, MAX_PER_USER } = require('./photos');
const { KLASS, kidStatus, formQuestions } = require('./kennelData');

const SPECIES = { dog: 'Собаки', cat: 'Кошки', both: 'Собаки и кошки' };
const YOUNG = { dog: 'щенки', cat: 'котята', both: 'малыши' };
const YOUNG_GEN = { dog: 'щенков', cat: 'котят', both: 'малышей' };
const LSTATUS = { planned: 'Планируется', born: 'Родились', closed: 'Все пристроены' };
const SEX = { m: 'Кобель', f: 'Сука' };
const SEX_CAT = { m: 'Кот', f: 'Кошка' };
const sexLabel = (a) => (a.species === 'cat' ? SEX_CAT : SEX)[a.sex] || '';
const sexSign = (a) => a.sex === 'm' ? '♂' : '♀';

function plural(n, one, few, many) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}
function age(d) {
  if (!d) return '';
  const b = new Date(d), n = new Date();
  let m = (n.getFullYear() - b.getFullYear()) * 12 + n.getMonth() - b.getMonth() - (n.getDate() < b.getDate() ? 1 : 0);
  if (m < 0) return '';
  if (m < 1) { const days = Math.floor((n - b) / 864e5); return `${days} ${plural(days, 'день', 'дня', 'дней')}`; }
  if (m < 12) return `${m} ${plural(m, 'месяц', 'месяца', 'месяцев')}`;
  const y = Math.floor(m / 12); m %= 12;
  return `${y} ${plural(y, 'год', 'года', 'лет')}${m ? ` ${m} мес.` : ''}`;
}
const paras = (t) => String(t || '').split(/\n\s*\n|\r?\n/).map(s => s.trim()).filter(Boolean).map(p => html`<p>${p}</p>`);
const items = (t) => String(t || '').split(/\r?\n|;|,(?=\s*[A-ZА-ЯЁ])/).map(s => s.trim()).filter(Boolean);
const iso = (d) => d ? new Date(d).toISOString().slice(0, 10) : '';
const initials = (t) => String(t || '').replace(/[«»"']/g, '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('') || '•';
const ext = (h, base) => !h ? null : /^https?:\/\//.test(h) ? h : base + h;
const KD = () => process.env.KENNEL_DOMAIN;
const prefixOf = (domain = KD()) => domain ? '' : '<span class="muted">…/k/</span>';
const suffixOf = (domain = KD()) => domain ? html`<span class="muted">.${domain}</span>` : '';
// Escape the hyphen for browsers using the v flag in the new editor.
const slugPattern = domain => domain ? '[a-z0-9\\-]{3,40}' : '[a-z0-9-]{3,40}';
const youngOf = (l, s) => YOUNG_GEN[l.species || s.species] || 'малышей';

// ================= кабинет =================
const TABS = [['/app/site', 'Сайт и настройки'], ['/app/site/animals', 'Животные'], ['/app/site/litters', 'Помёты'],
  ['/app/site/gallery', 'Галерея'], ['/app/site/inquiries', 'Заявки'], ['/app/site/calendar', 'Календарь']];

function cabinetShell({ site, kennels = [], path, newCount, dueCount, body }) {
  const others = kennels.filter(k => k.id !== site.id);
  return html`
  <div class="page-head site-head">
    <div><div class="lbl">Мой питомник</div>
      <div class="kennel-switch">
        <h1 class="h1">${site.title}</h1>
        ${others.length ? html`<form method="post" action="/app/site/switch" class="ks-form"><select name="kennel" onchange="if(this.value==='new'){location.href='/app/site/new'}else if(this.value){this.form.submit()}" aria-label="Другой питомник">
          <option value="">Сменить питомник…</option>${others.map(k => html`<option value="${k.id}">${k.title}${k.new_inq ? ` · ${k.new_inq} ${plural(k.new_inq, 'новая заявка', 'новые заявки', 'новых заявок')}` : ''}</option>`)}<option value="new">+ Добавить питомник</option></select>
          <noscript><button class="btn small">OK</button></noscript></form>` : ''}
        <a href="/app/site/new" class="btn small ghost">+ Ещё питомник</a>
      </div>
      <p class="sub">${site.published ? html`<span class="badge b-confirmed">Опубликован</span>` : html`<span class="badge b-pending">Черновик</span>`}
        <a href="${site.published ? site.url : '/k/' + site.slug + '?preview=1'}" target="_blank" rel="noopener">${site.domain ? 'Предпросмотр' : site.published ? 'Открыть сайт' : 'Посмотреть, как выглядит'} ↗</a></p></div>
  </div>
  <div class="tabs">${TABS.map(([href, label]) => html`<a href="${href}" class="${path === href || (href !== '/app/site' && path.startsWith(href)) || (href.endsWith('inquiries') && path.startsWith('/app/site/form')) || (href.endsWith('litters') && path.startsWith('/app/site/kids')) ? 'on' : ''}">${label}${href.endsWith('inquiries') && newCount ? html` <span class="cnt">${newCount}</span>` : ''}${href.endsWith('calendar') && dueCount ? html` <span class="cnt warn">${dueCount}</span>` : ''}</a>`)}</div>
  ${body}`;
}

function createPage({ user, slug, title, species, another, domain }) {
  return html`
  ${another ? html`<p class="crumbs"><a href="/app/site">Мой питомник</a> / Новый питомник</p>` : ''}
  <div class="site-intro">
    <div>
      <div class="lbl">${another ? 'Ещё один питомник' : 'Новое в клубе'}</div>
      <h1 class="h1">${another ? 'Добавьте питомник' : 'Ваш питомник и его сайт — бесплатно'}</h1>
      ${another ? html`<p class="lead-s">У каждого питомника свои животные, помёты, заявки, календарь и отдельный сайт со своим адресом. Переключаться между ними — в шапке раздела «Мой питомник».</p>` : ''}
      <p class="lead-s">Страница, которую не стыдно отправить покупателю: производители с фото и тестами, текущие помёты,
        галерея и форма заявки. Заявки приходят сюда, в кабинет.</p>
      <ul class="dashes">
        <li>Свой адрес: ${user.kennel ? 'ваш-питомник' : 'название'} в ссылке</li>
        <li>Карточки производителей: родословная, титулы, тесты здоровья</li>
        <li>Помёты с количеством свободных ${user.breeds && /кош|кот|мейн|британ|сфинкс|перс|рэгдолл|сибир/i.test(user.breeds) ? 'котят' : 'малышей'}</li>
        <li>Галерея с альбомами и форма заявки</li>
      </ul>
    </div>
    <form method="post" action="/app/site" class="panel form">
      <h2 class="h3">${another ? 'Новый питомник' : 'Создать питомник'}</h2>
      <label>Название питомника*<input name="title" required maxlength="120" value="${title || (another ? '' : user.kennel || '')}" placeholder="Например, Северный ветер"></label>
      <label>Адрес сайта*
        <span class="slug-row">${raw(prefixOf(domain))}<input name="slug" required pattern="${slugPattern(domain)}" maxlength="40" value="${slug || ''}" placeholder="severny-veter">${suffixOf(domain)}</span>
        <span class="muted small">Латиница, цифры и дефис. Можно поменять позже.</span></label>
      <label>Кого разводите<select name="species">${Object.entries(SPECIES).map(([k, v]) => html`<option value="${k}" ${k === (species || 'dog') ? 'selected' : ''}>${v}</option>`)}</select></label>
      <button class="btn-cta">Создать питомник →</button>
      <p class="muted small">Сайт появится как черновик — его видите только вы, пока не нажмёте «Опубликовать».</p>
    </form>
  </div>`;
}

function photoManager(photos, { hint } = {}) {
  if (!photos.length) return html`<p class="muted">Фото пока нет.${hint ? ' ' + hint : ''}</p>`;
  return html`<div class="ph-grid">${photos.map((p, i) => html`
    <div class="ph-item ${i === 0 ? 'first' : ''}">
      <a href="${photoUrl(p.key)}" target="_blank" rel="noopener"><img src="${photoUrl(p.key, true)}" alt="" loading="lazy"></a>
      ${i === 0 ? html`<span class="ph-main">Главное</span>` : ''}
      <div class="ph-acts">
        ${i ? html`<form method="post" action="/app/site/photos/${p.key}"><button name="action" value="first" title="Сделать главным">★</button></form>` : ''}
        <form method="post" action="/app/site/photos/${p.key}" onsubmit="return confirm('Удалить фото?')"><button name="action" value="delete" title="Удалить">✕</button></form>
      </div>
    </div>`)}</div>`;
}

const fileInput = (label = 'Добавить фото') => html`<label class="file-in">${label}
  <input type="file" name="photos" accept="image/*" multiple>
  <span class="muted small">До ${MAX_FILES} фото за раз, каждое до 15 МБ. Мы сами уменьшим их для быстрой загрузки.</span></label>`;

function settingsPage({ site: s, stats, colors, base }) {
  const link = s.domain ? `https://${s.slug}.${s.domain}` : s.url;
  const ready = stats.animals || stats.litters;
  return html`
  <div class="site-grid">
    <div class="site-main">
      <form method="post" action="/app/site/settings" enctype="multipart/form-data" class="panel form">
        <h2 class="h3">Главная страница</h2>
        <label>Название питомника*<input name="title" required maxlength="120" value="${s.title}"></label>
        <label>Адрес сайта*<span class="slug-row">${raw(prefixOf(s.domain))}<input name="slug" required pattern="${slugPattern(s.domain)}" maxlength="40" value="${s.slug}">${suffixOf(s.domain)}</span></label>
        <label>Короткий девиз<input name="tagline" maxlength="200" value="${s.tagline || ''}" placeholder="Здоровые щенки с отличной психикой"></label>
        <div class="two">
          <label>Город<input name="city" maxlength="100" value="${s.city || ''}"></label>
          <label>Кого разводите<select name="species">${Object.entries(SPECIES).map(([k, v]) => html`<option value="${k}" ${k === s.species ? 'selected' : ''}>${v}</option>`)}</select></label>
        </div>
        <label>Породы<input name="breeds" maxlength="200" value="${s.breeds || ''}" placeholder="Мейн-кун, сибирская"></label>
        <label>О питомнике<textarea name="about" rows="6" maxlength="5000" placeholder="Как начинали, чем гордитесь, как растут малыши, что получает покупатель">${s.about || ''}</textarea></label>
        <label>Объявление вверху сайта<input name="announcement" maxlength="300" value="${s.announcement || ''}" placeholder="Открыта запись на весенний помёт"></label>
        <div class="cover-row">
          ${s.cover_key ? html`<img src="${photoUrl(s.cover_key, true)}" alt="" class="cover-prev">` : html`<div class="cover-prev empty">Нет обложки</div>`}
          <div>
            <label class="file-in">Обложка (главное фото)<input type="file" name="cover" accept="image/*"></label>
            ${s.cover_key ? html`<label class="check"><input type="checkbox" name="cover_remove" value="1"> <span>Убрать обложку</span></label>` : ''}
          </div>
        </div>
        <div class="fgroup-t">Цвет сайта</div>
        <div class="swatches">${colors.map(c => html`<label class="sw"><input type="radio" name="color" value="${c}" ${c === s.color ? 'checked' : ''}><span style="${raw(`background:${c}`)}"></span></label>`)}</div>

        <h2 class="h3">Мессенджеры и почта</h2>
        <p class="muted small">Достаточно одного — на сайте появится кнопка «Написать» рядом с помётами и в контактах.</p>
        <div class="two">
          <label>WhatsApp<input name="whatsapp" value="${s.whatsapp || ''}" placeholder="+7 900 000-00-00"></label>
          <label>Telegram<input name="social_tg" value="${s.social_tg || ''}" placeholder="@username или ссылка"></label>
          <label>MAX<input name="max_link" value="${s.max_link || ''}" placeholder="Ссылка на профиль в MAX"></label>
          <label>Почта<input name="email" type="email" value="${s.email || ''}"></label>
        </div>
        <h2 class="h3">Другие контакты</h2>
        <div class="two">
          <label>Телефон для звонков<input name="phone" type="tel" inputmode="tel" value="${s.phone || ''}" placeholder="+7 900 000-00-00"></label>
          <label>ВКонтакте<input name="social_vk" value="${s.social_vk || ''}" placeholder="ссылка или id"></label>
          <label>Instagram*<input name="social_inst" value="${s.social_inst || ''}"></label>
          <label>Свой сайт<input name="website" value="${s.website || ''}" placeholder="https://"></label>
        </div>
        <p class="muted small">Пустые поля на сайте не показываются. Если укажете Instagram, внизу сайта автоматически появится обязательная сноска о Meta.</p>
        <p class="muted small">* Instagram принадлежит компании Meta Platforms Inc., признанной экстремистской организацией и запрещённой в России.</p>

        <h2 class="h3">Заявки</h2>
        <label class="check"><input type="checkbox" name="apply_open" value="1" ${s.apply_open ? 'checked' : ''}> <span>Принимать заявки через сайт</span></label>
        <label>Текст над формой заявки<textarea name="apply_note" rows="2" maxlength="500" placeholder="Расскажите о себе: опыт, условия, кого ищете — для выставок или в семью">${s.apply_note || ''}</textarea></label>
        <button class="btn-cta">Сохранить</button>
      </form>
    </div>
    <aside class="site-side">
      <div class="panel ${s.published ? '' : 'pub-panel'}">
        <h2 class="h3">${s.published ? 'Сайт опубликован' : 'Сайт в черновике'}</h2>
        <p class="muted">${s.published ? s.domain ? 'До переключения домена проверяйте изменения в предпросмотре.' : 'Отправляйте ссылку покупателям, добавьте её в соцсети и в объявления.' : 'Сайт видите только вы. Добавьте животных или помёт и опубликуйте.'}</p>
        ${s.domain && html`<p class="muted small">Адрес сайта</p>`}
        <div class="link-box"><input${s.domain && html` aria-label="Адрес сайта"`} readonly value="${link}" onclick="this.select()"><button type="button" class="btn small ghost" onclick="navigator.clipboard&&navigator.clipboard.writeText('${link}');this.textContent='Скопировано'">Копировать</button></div>
        ${s.clubPage!=null&&html`<p><a href="/app/home/kennels?id=${s.id}">Страница клуба</a> · ${s.clubPage?'опубликована':'закрыта'}</p>
          <p>Публикация открывает только сайт. Снятие закрывает сайт и страницу клуба.</p>`}
        <form method="post" action="/app/site/publish">
          ${s.published
            ? html`<button class="btn-ghost" name="on" value="0">Снять с публикации</button>`
            : html`<button class="btn-cta" name="on" value="1" ${ready ? '' : 'disabled'}>Опубликовать</button>
               ${ready ? '' : html`<p class="muted small">Сначала добавьте хотя бы одно животное или помёт.</p>`}`}
          ${!s.published&&s.clubPage&&html`<button class="btn-ghost" name="on" value="0">Снять с публикации оба адреса</button>`}
        </form>
      </div>
      <div class="panel">
        <h2 class="h3">На сайте сейчас</h2>
        <ul class="site-stats">
          <li><a href="/app/site/animals">Животных</a><b>${stats.animals}</b></li>
          <li><a href="/app/site/litters">Помётов</a><b>${stats.litters}</b></li>
          <li><a href="/app/site/gallery">Фото</a><b>${stats.photos}</b></li>
          <li><a href="/app/site/inquiries">Заявок</a><b>${stats.inquiries}</b></li>
        </ul>
      </div>
    </aside>
  </div>`;
}

function animalsList({ list }) {
  return html`
  <div class="toolbar"><span class="found">${list.length ? `${list.length} ${plural(list.length, 'животное', 'животных', 'животных')}` : ''}</span>
    <a href="/app/site/animals/new" class="btn-cta">+ Добавить животное</a></div>
  ${list.length ? html`<div class="m-grid">${list.map(a => html`
    <a class="m-card" href="/app/site/animals/${a.id}">
      <span class="m-img">${a.cover ? html`<img src="${photoUrl(a.cover, true)}" alt="" loading="lazy">` : html`<span class="no-img">${sexSign(a)}</span>`}</span>
      <span class="m-body"><b>${a.name}</b><span class="muted">${[sexLabel(a), a.breed].filter(Boolean).join(' · ')}</span>
        <span class="m-tags">${!a.is_public ? html`<span class="badge b-rejected">Скрыт</span>` : ''}${a.retired ? html`<span class="badge">На пенсии</span>` : ''}<span class="muted small">Фото: ${a.photos}</span></span></span>
    </a>`)}</div>`
  : html`<div class="empty panel"><p><b>Добавьте производителей</b></p><p class="muted">Кличка, порода, окрас, тесты здоровья и пара хороших фото — этого достаточно.</p><a href="/app/site/animals/new" class="btn-cta">Добавить первое животное</a></div>`}`;
}

function animalForm({ a, photos, calendarHtml }) {
  const isNew = !a.id;
  return html`
  <p class="crumbs"><a href="/app/site/animals">Животные</a> / ${isNew ? 'Новое' : a.name}</p>
  <div class="site-grid">
    <form method="post" action="/app/site/animals${isNew ? '' : '/' + a.id}" enctype="multipart/form-data" class="panel form site-main" id="animalForm">
      <h2 class="h3">${isNew ? 'Новое животное' : a.name}</h2>
      <div class="two">
        <label>Кличка*<input name="name" required maxlength="120" value="${a.name || ''}"></label>
        <label>Вид<select name="species"><option value="dog" ${a.species !== 'cat' ? 'selected' : ''}>Собака</option><option value="cat" ${a.species === 'cat' ? 'selected' : ''}>Кошка</option></select></label>
        <label>Пол<select name="sex"><option value="f" ${a.sex !== 'm' ? 'selected' : ''}>Девочка</option><option value="m" ${a.sex === 'm' ? 'selected' : ''}>Мальчик</option></select></label>
        <label>Порода<input name="breed" maxlength="100" value="${a.breed || ''}"></label>
        <label>Окрас<input name="color" maxlength="100" value="${a.color || ''}"></label>
        <label>Дата рождения<input type="date" name="birth_date" value="${iso(a.birth_date)}"></label>
      </div>
      <label>Родословная / клеймо / чип<input name="reg_no" maxlength="100" value="${a.reg_no || ''}" placeholder="РКФ 1234567, клеймо ABC 123"></label>
      <label>Титулы<input name="titles" maxlength="500" value="${a.titles || ''}" placeholder="Чемпион России, Юный чемпион РКФ"></label>
      <label>Тесты здоровья <span class="muted small">— каждый с новой строки, покажем значками</span>
        <textarea name="health" rows="3" maxlength="1000" placeholder="HD A/A&#10;ED 0/0&#10;PRA-prcd N/N">${a.health || ''}</textarea></label>
      <div class="two">
        <label>Отец<input name="sire" maxlength="200" value="${a.sire || ''}"></label>
        <label>Мать<input name="dam" maxlength="200" value="${a.dam || ''}"></label>
      </div>
      <label>О ${a.sex === 'm' ? 'нём' : 'ней'}<textarea name="about" rows="5" maxlength="5000" placeholder="Характер, достижения, чем ценен для разведения">${a.about || ''}</textarea></label>
      ${fileInput(isNew ? 'Фото' : 'Добавить фото')}
      <label class="check"><input type="checkbox" name="is_public" value="1" ${a.is_public ? 'checked' : ''}> <span>Показывать на сайте</span></label>
      <label class="check"><input type="checkbox" name="retired" value="1" ${a.retired ? 'checked' : ''}> <span>На пенсии (покажем в конце списка)</span></label>
      <label class="short">Порядок в списке<input type="number" name="sort" value="${a.sort || 0}"></label>
      <div class="btn-row"><button class="btn-cta">${isNew ? 'Добавить' : 'Сохранить'}</button>
        ${isNew ? '' : html`<button class="btn-ghost danger" name="delete" value="1" formnovalidate onclick="return confirm('Удалить животное и все его фото?')">Удалить</button>`}</div>
    </form>
    ${isNew ? '' : html`<aside class="site-side"><div class="panel"><h2 class="h3">Фото</h2>
      ${photoManager(photos, { hint: 'Добавьте их в форме слева.' })}
      <p class="muted small">★ — сделать главным: оно будет на карточке.</p></div>${calendarHtml || ''}</aside>`}
  </div>`;
}

// Вручную введённая кличка нужна только для родителя без привязки к карточке.
const parentName = (l, k) => l[k] || (!l[k + '_id'] && l[k + '_name']) || '';
const pair = (l) => [parentName(l, 'dam'), parentName(l, 'sire')].filter(Boolean).join(' × ');

function littersList({ list, site }) {
  return html`
  <div class="toolbar"><span class="found">${list.length ? `${list.length} ${plural(list.length, 'помёт', 'помёта', 'помётов')}` : ''}</span>
    <a href="/app/site/litters/new" class="btn-cta">+ Добавить помёт</a></div>
  <p class="muted small">Это витрина для покупателей. Для наборов «Мой малыш» помёт по-прежнему регистрируется в разделе <a href="/app/litters">Помёты</a>.</p>
  ${list.length ? html`<div class="m-grid">${list.map(l => html`
    <a class="m-card" href="/app/site/litters/${l.id}">
      <span class="m-img">${l.cover ? html`<img src="${photoUrl(l.cover, true)}" alt="" loading="lazy">` : html`<span class="no-img">♥</span>`}</span>
      <span class="m-body"><b>${pair(l) || l.breed || 'Помёт'}</b>
        <span class="muted">${l.status === 'planned' ? (l.expected || 'Планируется') : date(l.birth_date)}${l.breed ? ' · ' + l.breed : ''}</span>
        <span class="m-tags"><span class="badge b-${l.status === 'closed' ? 'rejected' : l.status === 'planned' ? 'pending' : 'confirmed'}">${LSTATUS[l.status]}</span>
          ${l.status === 'born' ? html`<span class="muted small">свободно ${l.available || 0}${l.total ? ` из ${l.total}` : ''}</span>` : ''}
          ${!l.is_public ? html`<span class="badge b-rejected">Скрыт</span>` : ''}</span></span>
    </a>`)}</div>`
  : html`<div class="empty panel"><p><b>Расскажите о помётах</b></p><p class="muted">Планируемые вязки и родившиеся ${YOUNG[site.species]} — покупатели смогут оставить заявку на конкретный помёт.</p><a href="/app/site/litters/new" class="btn-cta">Добавить помёт</a></div>`}`;
}

function litterForm({ l, photos, animals, kidsHtml, hasKids }) {
  const isNew = !l.id;
  const opts = (sex, cur) => html`<option value="">— не из питомника —</option>${animals.filter(a => a.sex === sex).map(a => html`<option value="${a.id}" ${a.id === cur ? 'selected' : ''}>${a.name}${a.breed ? ` (${a.breed})` : ''}</option>`)}`;
  return html`
  <p class="crumbs"><a href="/app/site/litters">Помёты</a> / ${isNew ? 'Новый' : pair(l) || 'Помёт'}</p>
  <div class="site-grid">
    <form method="post" action="/app/site/litters${isNew ? '' : '/' + l.id}" enctype="multipart/form-data" class="panel form site-main">
      <h2 class="h3">${isNew ? 'Новый помёт' : 'Помёт'}</h2>
      <div class="two">
        <label>Статус<select name="status">${Object.entries(LSTATUS).map(([k, v]) => html`<option value="${k}" ${k === l.status ? 'selected' : ''}>${v}</option>`)}</select></label>
        <label>Порода<input name="breed" maxlength="100" value="${l.breed || ''}"></label>
        <label>Мать — из ваших<select name="dam_id">${opts('f', l.dam_id)}</select></label>
        <label>…или кличка матери<input name="dam_name" maxlength="200" value="${l.dam_name || ''}"></label>
        <label>Отец — из ваших<select name="sire_id">${opts('m', l.sire_id)}</select></label>
        <label>…или кличка отца<input name="sire_name" maxlength="200" value="${l.sire_name || ''}" placeholder="Если кобель не из питомника"></label>
        <label>Дата вязки<input type="date" name="mating_date" value="${iso(l.mating_date)}"><span class="muted small">Посчитаем дату родов для календаря</span></label>
        <label>Ожидается (текстом, для сайта)<input name="expected" maxlength="100" value="${l.expected || ''}" placeholder="Весна 2027"></label>
        <label>Дата рождения<input type="date" name="birth_date" value="${iso(l.birth_date)}"></label>
        <label>Разъезд по домам<input type="date" name="gohome_date" value="${iso(l.gohome_date)}"><span class="muted small">Если знаете точно</span></label>
        ${hasKids ? html`<input type="hidden" name="total" value="${l.total ?? ''}"><input type="hidden" name="available" value="${l.available ?? 0}">` : html`
        <label>Всего малышей<input type="number" name="total" min="0" max="30" value="${l.total ?? ''}"></label>
        <label>Из них свободно<input type="number" name="available" min="0" max="30" value="${l.available ?? 0}"></label>`}
      </div>
      ${hasKids ? html`<p class="muted small">Всего: ${l.total || 0}, свободно: ${l.available || 0} — считается по карточкам малышей ниже.</p>` : ''}
      <label>Цена<input name="price" maxlength="100" value="${l.price || ''}" placeholder="от 60 000 ₽ или «по запросу»"></label>
      <label>Описание<textarea name="about" rows="5" maxlength="5000" placeholder="Окрасы, характер, с чем уезжают малыши: документы, прививки, набор «Мой малыш»">${l.about || ''}</textarea></label>
      ${fileInput(isNew ? 'Фото' : 'Добавить фото')}
      <label class="check"><input type="checkbox" name="is_public" value="1" ${l.is_public ? 'checked' : ''}> <span>Показывать на сайте</span></label>
      <div class="btn-row"><button class="btn-cta">${isNew ? 'Добавить' : 'Сохранить'}</button>
        ${isNew ? '' : html`<button class="btn-ghost danger" name="delete" value="1" formnovalidate onclick="return confirm('Удалить помёт и его фото?')">Удалить</button>`}</div>
    </form>
    ${isNew ? '' : html`<aside class="site-side"><div class="panel"><h2 class="h3">Фото помёта</h2>${photoManager(photos)}</div></aside>`}
  </div>
  ${kidsHtml || (isNew ? html`<p class="muted small">После сохранения можно будет добавить каждого малыша отдельно: окрас, класс, цену и фото.</p>` : '')}`;
}

function galleryManage({ photos, used }) {
  const albums = [...new Set(photos.map(p => p.album))];
  return html`
  <form method="post" action="/app/site/gallery" enctype="multipart/form-data" class="panel form gal-up">
    <h2 class="h3">Загрузить в галерею</h2>
    <div class="two">
      <label>Альбом<input name="album" list="albums" maxlength="80" value="${albums[0] || ''}" placeholder="Выставки, Наши выпускники, Будни"><datalist id="albums">${albums.map(a => html`<option value="${a}">`)}</datalist></label>
      ${fileInput('Фото')}
    </div>
    <div class="gal-foot"><button class="btn-cta">Загрузить</button>
    <p class="muted small">Фото во всех ваших питомниках: ${used} из ${MAX_PER_USER}</p></div>
  </form>
  ${albums.length ? albums.map(al => html`<section class="panel"><h2 class="h3">${al} <span class="muted">· ${photos.filter(p => p.album === al).length}</span></h2>
    ${photoManager(photos.filter(p => p.album === al))}</section>`)
  : html`<p class="muted">Галерея пуста. Фото выпускников и выставок отлично работают на доверие.</p>`}`;
}

// ================= публичный сайт =================
function pub({ s, title, desc, image, body, base, path = '' }) {
  const home = s.base;
  const nav = [[(home || '/') + '#animals', s.species === 'cat' ? 'Наши кошки' : s.species === 'dog' ? 'Наши собаки' : 'Производители'],
    [(home || '/') + '#litters', 'Помёты'], [home + '/gallery', 'Галерея'], [(home || '/') + '#about', 'О нас'], [(home || '/') + '#contacts', 'Контакты']];
  const ogImg = ext(image || (s.cover_key && photoUrl(s.cover_key)), base);
  const pageTitle = title ? `${title} — ${s.title}` : `${s.title}${s.city ? ' · ' + s.city : ''}`;
  return html`<!DOCTYPE html>
<html lang="ru"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${pageTitle}</title>
${brandIcons}
<meta name="description" content="${desc || s.tagline || [s.title, s.breeds, s.city].filter(Boolean).join(' · ')}">
<meta property="og:type" content="website"><meta property="og:title" content="${pageTitle}">
<meta property="og:description" content="${desc || s.tagline || s.breeds || ''}">
${ogImg ? html`<meta property="og:image" content="${ogImg}">` : ''}
${s.published ? '' : html`<meta name="robots" content="noindex">`}
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@500;600;700;800;900&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/kennel.css?v=6">
<style>:root{--k:${raw(/^#[0-9A-Fa-f]{6}$/.test(s.color) ? s.color : '#61CCF5')}}</style>
</head><body>
${s.owner && !s.published ? html`<div class="k-draft">Черновик — сайт видите только вы. <a href="/app/site">Вернуться в кабинет</a></div>` : ''}
${s.owner && s.published ? html`<div class="k-draft ok">Это ваш сайт. <a href="/app/site">Редактировать</a></div>` : ''}
${s.announcement ? html`<div class="k-announce">${s.announcement}</div>` : ''}
<header class="k-top"><div class="k-wrap k-top-in">
  <a href="${home || '/'}" class="k-brand">${s.cover_key ? html`<img src="${photoUrl(s.cover_key, true)}" alt="">` : html`<span>${initials(s.title)}</span>`}<b>${s.title}</b></a>
  <nav class="k-nav">${nav.map(([href, label]) => html`<a href="${href}" class="${path && href.endsWith(path) ? 'on' : ''}">${label}</a>`)}</nav>
  ${s.apply_open ? !(s.pathOnly && path === '/apply') && html`<a href="${home}/apply" class="k-btn">Оставить заявку</a>`
    : (() => { const m = messengers(s, `Здравствуйте! Пишу с сайта питомника «${s.title}».`)[0]; return m ? html`<a href="${m.href}" class="k-btn" target="_blank" rel="noopener">Написать в ${m.label}</a>` : ''; })()}
</div></header>
<main>${body}</main>
<footer class="k-foot"><div class="k-wrap k-foot-in">
  <div><b>${s.title}</b>${s.city ? html` · ${s.city}` : ''}<br><span class="muted">© ${new Date().getFullYear()}</span></div>
  <a href="${s.club || '/'}" class="k-club">Сайт создан в Клубе заводчиков <img src="/brand/logo.svg" alt="КОТМАТРОС" width="96" height="28"></a>
  ${s.social_inst ? html`<p class="k-note">* Instagram принадлежит компании Meta Platforms Inc., признанной экстремистской организацией и запрещённой в России.</p>` : ''}
</div></footer>
<div class="k-lb" id="lb" hidden><button class="k-lb-x" aria-label="Закрыть">✕</button><button class="k-lb-p" aria-label="Назад">‹</button><img alt=""><button class="k-lb-n" aria-label="Вперёд">›</button></div>
<script src="/kennel.js?v=2" defer></script>
</body></html>`;
}

const healthBadges = (a, max) => {
  const list = items(a.health);
  return list.length ? html`<span class="k-health">${list.slice(0, max || list.length).map(t => html`<span>✓ ${t}</span>`)}${max && list.length > max ? html`<span>+${list.length - max}</span>` : ''}</span>` : '';
};

function animalCard(s, a) {
  return html`<a class="k-card" href="${s.base}/a/${a.id}">
    <span class="k-card-img">${a.cover ? html`<img src="${photoUrl(a.cover, true)}" alt="${a.name}" loading="lazy">` : html`<span class="k-noimg">${sexSign(a)}</span>`}
      ${a.retired ? html`<span class="k-tag">На пенсии</span>` : ''}</span>
    <span class="k-card-b"><b>${a.name} <span class="k-sex ${a.sex}">${sexSign(a)}</span></b>
      <span class="muted">${[a.breed, a.color].filter(Boolean).join(' · ')}</span>
      ${a.titles ? html`<span class="k-titles">${a.titles}</span>` : ''}
      ${healthBadges(a, 3)}</span>
  </a>`;
}

function litterCard(s, l) {
  const free = l.status === 'born' && l.available > 0;
  return html`<a class="k-card k-litter" href="${s.base}/l/${l.id}">
    <span class="k-card-img">${l.cover ? html`<img src="${photoUrl(l.cover, true)}" alt="" loading="lazy">` : html`<span class="k-noimg">♥</span>`}
      <span class="k-tag ${free ? 'free' : ''}">${free ? `Свободно ${l.available}` : l.status === 'born' ? 'Все забронированы' : LSTATUS[l.status]}</span></span>
    <span class="k-card-b"><b>${pair(l) || l.breed || 'Помёт'}</b>
      <span class="muted">${l.status === 'planned' ? `Ожидается${l.expected ? ': ' + l.expected : ''}` : html`Родились ${date(l.birth_date)}${l.birth_date ? html` · ${age(l.birth_date)}` : ''}`}</span>
      ${l.breed && pair(l) ? html`<span class="muted">${l.breed}</span>` : ''}
      ${l.price ? html`<span class="k-price">${l.price}</span>` : ''}</span>
  </a>`;
}

const MSG_ICONS = {
  wa: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2c-1.5 0-3-.4-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.2.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5c-.2 0-.4.1-.6.3-.2.2-.8.8-.8 2s.8 2.3 1 2.5c.1.2 1.7 2.6 4.1 3.6 1.5.7 2.1.7 2.9.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.1-1.2l-.4-.3z"/></svg>',
  tg: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M21.9 4.3 18.7 19.4c-.2 1-.9 1.3-1.7.8l-4.8-3.5-2.3 2.2c-.3.3-.5.5-1 .5l.3-4.9 8.9-8c.4-.3-.1-.5-.6-.2L6.5 13.2 1.8 11.7c-1-.3-1-1 .2-1.5L20.5 3c.9-.3 1.6.2 1.4 1.3z"/></svg>',
  max: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M12 2.5c-5.5 0-9.5 3.9-9.5 9 0 2.4.9 4.5 2.4 6.1L4 21.5l4.2-1.4c1.2.5 2.5.8 3.8.8 5.5 0 9.5-3.9 9.5-9s-4-9.4-9.5-9.4zM8 15.3V8.6h1.4l2.6 3.4 2.6-3.4H16v6.7h-1.7v-4l-2.3 3-2.3-3v4H8z"/></svg>',
  mail: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" d="M3 6h18v12H3zM3 7l9 6 9-6"/></svg>',
};
// Кнопки «Написать»: WhatsApp (с готовым текстом), Telegram, MAX, почта.
function messengers(s, text = '') {
  const tg = s.social_tg && (/^https?:/.test(s.social_tg) ? s.social_tg : `https://t.me/${s.social_tg}`);
  const wa = s.whatsapp && `https://wa.me/${s.whatsapp.replace(/\D/g, '')}${text ? '?text=' + encodeURIComponent(text) : ''}`;
  const mail = s.email && `mailto:${s.email}${text ? '?subject=' + encodeURIComponent(text) : ''}`;
  return [
    wa && { k: 'wa', label: 'WhatsApp', href: wa },
    tg && { k: 'tg', label: 'Telegram', href: tg },
    s.max_link && { k: 'max', label: 'MAX', href: s.max_link },
    mail && { k: 'mail', label: 'Почта', href: mail },
  ].filter(Boolean);
}
function msgButtons(s, text, { title } = {}) {
  const list = messengers(s, text);
  if (!list.length) return '';
  return html`<div class="k-msg">${title ? html`<span class="k-msg-t">${title}</span>` : ''}${list.map(m => html`<a class="k-msg-b ${m.k}" href="${m.href}" ${m.k === 'mail' ? '' : raw('target="_blank" rel="noopener"')}>${raw(MSG_ICONS[m.k])}<span>${m.label}</span></a>`)}</div>`;
}

function contacts(s) {
  const vk = s.social_vk && (/^https?:/.test(s.social_vk) ? s.social_vk : `https://vk.com/${s.social_vk}`);
  const ig = s.social_inst && (/^https?:/.test(s.social_inst) ? s.social_inst : `https://instagram.com/${s.social_inst}`);
  const list = [
    s.phone && html`<a href="tel:${s.phone}"><span>Телефон</span>${s.phone}</a>`,
    s.email && html`<div class="k-copy"><a href="mailto:${s.email}"><span>Почта</span>${s.email}</a><button type="button" data-copy="${s.email}">Копировать</button></div>`,
    vk && html`<a href="${vk}" target="_blank" rel="noopener"><span>ВКонтакте</span>${s.social_vk}</a>`,
    ig && html`<a href="${ig}" target="_blank" rel="noopener"><span>Instagram*</span>${s.social_inst}</a>`,
    s.website && html`<a href="${s.website}" target="_blank" rel="noopener"><span>Сайт</span>${s.website.replace(/^https?:\/\//, '')}</a>`,
  ].filter(Boolean);
  const msg = msgButtons(s, `Здравствуйте! Пишу с сайта питомника «${s.title}».`);
  return msg || list.length ? html`${msg}${list.length ? html`<div class="k-contacts">${list}</div>` : ''}` : '';
}

function publicHome({ s, animals, litters, gallery, flash, base }) {
  const active = animals.filter(a => !a.retired), retired = animals.filter(a => a.retired);
  return pub({ s, base, body: html`
  <section class="k-hero"><div class="k-wrap k-hero-in">
    <div class="k-hero-t">
      <div class="k-lbl">${[s.breeds, s.city].filter(Boolean).join(' · ') || SPECIES[s.species]}</div>
      <h1>${s.title}</h1>
      ${s.tagline ? html`<p class="k-lead">${s.tagline}</p>` : ''}
      <div class="k-btns">
        ${litters.length ? html`<a href="#litters" class="k-btn">Смотреть помёты</a>` : ''}
        ${s.apply_open && !s.pathOnly ? html`<a href="${s.base}/apply" class="${litters.length ? 'k-btn-o' : 'k-btn'}">Оставить заявку</a>` : ''}
      </div>
      ${msgButtons(s, `Здравствуйте! Пишу с сайта питомника «${s.title}».`, { title: 'Написать:' })}
    </div>
    ${s.cover_key ? html`<div class="k-hero-img"><img src="${photoUrl(s.cover_key)}" alt="${s.title}"></div>` : ''}
  </div></section>
  ${flash ? html`<div class="k-wrap"><div class="k-flash ${flash.type}">${flash.text}</div></div>` : ''}

  ${litters.length ? html`<section class="k-sec" id="litters"><div class="k-wrap">
    <h2>Помёты</h2>
    <div class="k-grid">${litters.map(l => litterCard(s, l))}</div>
  </div></section>` : ''}

  ${animals.length ? html`<section class="k-sec k-soft" id="animals"><div class="k-wrap">
    <h2>${s.species === 'cat' ? 'Наши кошки' : s.species === 'dog' ? 'Наши собаки' : 'Производители'}</h2>
    <div class="k-grid">${active.map(a => animalCard(s, a))}</div>
    ${retired.length ? html`<h3 class="k-sub">На пенсии</h3><div class="k-grid">${retired.map(a => animalCard(s, a))}</div>` : ''}
  </div></section>` : ''}

  ${gallery.length ? html`<section class="k-sec" id="gallery"><div class="k-wrap">
    <div class="k-sec-head"><h2>Галерея</h2><a href="${s.base}/gallery">Все фото →</a></div>
    <div class="k-photos">${gallery.map(p => html`<a href="${photoUrl(p.key)}" data-lb><img src="${photoUrl(p.key, true)}" alt="" loading="lazy"></a>`)}</div>
  </div></section>` : ''}

  ${s.about ? html`<section class="k-sec k-soft" id="about"><div class="k-wrap k-about"><h2>О питомнике</h2><div class="k-text">${paras(s.about)}</div></div></section>` : ''}

  <section class="k-sec" id="contacts"><div class="k-wrap k-cta">
    <div><h2>Свяжитесь с нами</h2>${contacts(s) || html`<p class="muted">Оставьте заявку — мы перезвоним.</p>`}</div>
    ${s.apply_open ? html`<div class="k-cta-box"><h3>Хотите ${s.species === 'cat' ? 'котёнка' : s.species === 'dog' ? 'щенка' : 'малыша'} из нашего питомника?</h3>
      <p>Расскажите о себе — ответим и расскажем о ближайших помётах.</p>${!s.pathOnly && html`<a href="${s.base}/apply" class="k-btn">Оставить заявку</a>`}</div>` : ''}
  </div></section>` });
}

function gallery(photos, cls = 'k-gal') {
  if (!photos.length) return html`<div class="k-gal-empty">Фото скоро появятся</div>`;
  return html`<div class="${cls}">
    <a class="k-gal-main" href="${photoUrl(photos[0].key)}" data-lb><img src="${photoUrl(photos[0].key)}" alt=""></a>
    ${photos.length > 1 ? html`<div class="k-gal-thumbs">${photos.slice(1, 9).map(p => html`<a href="${photoUrl(p.key)}" data-lb><img src="${photoUrl(p.key, true)}" alt="" loading="lazy"></a>`)}
      ${photos.slice(9).map(p => html`<a href="${photoUrl(p.key)}" data-lb hidden></a>`)}</div>` : ''}
  </div>`;
}

function publicAnimal({ s, a, photos, litters, base }) {
  const rows = [
    ['Порода', a.breed], ['Пол', sexLabel(a)], ['Окрас', a.color],
    ['Дата рождения', a.birth_date && `${date(a.birth_date)} (${age(a.birth_date)})`],
    ['Родословная', a.reg_no], ['Титулы', a.titles], ['Отец', a.sire], ['Мать', a.dam],
  ].filter(r => r[1]);
  return pub({ s, base, title: a.name, desc: [sexLabel(a), a.breed, a.color, a.titles].filter(Boolean).join(' · '),
    image: photos[0] && photoUrl(photos[0].key), body: html`
  <div class="k-wrap k-page">
    <p class="k-crumbs"><a href="${s.base || '/'}">${s.title}</a> / <a href="${s.base || '/'}#animals">${s.species === 'cat' ? 'Наши кошки' : s.species === 'dog' ? 'Наши собаки' : 'Производители'}</a> / ${a.name}</p>
    <div class="k-detail">
      ${gallery(photos)}
      <div class="k-info">
        <h1>${a.name} <span class="k-sex ${a.sex}">${sexSign(a)}</span></h1>
        ${a.retired ? html`<p class="k-tag-inline">На пенсии</p>` : ''}
        ${healthBadges(a)}
        <dl class="k-dl">${rows.map(([k, v]) => html`<dt>${k}</dt><dd>${v}</dd>`)}</dl>
        ${a.about ? html`<div class="k-text">${paras(a.about)}</div>` : ''}
        ${s.apply_open ? html`<a href="${s.base}/apply?about=${encodeURIComponent(`Потомство: ${a.name}`)}" class="k-btn">Хочу ${s.species === 'cat' || a.species === 'cat' ? 'котёнка' : 'щенка'} от ${a.sex === 'm' ? 'него' : 'неё'}</a>` : ''}
        ${msgButtons(s, `Здравствуйте! Пишу с сайта питомника «${s.title}» про ${a.name}.`, { title: s.apply_open ? 'или напишите:' : 'Написать:' })}
      </div>
    </div>
    ${litters.length ? html`<section class="k-sec-in"><h2>Помёты</h2><div class="k-grid">${litters.map(l => litterCard(s, l))}</div></section>` : ''}
  </div>` });
}

function publicLitter({ s, l, photos, kids = [], base }) {
  const link = (id, name, pubOk) => id && pubOk ? html`<a href="${s.base}/a/${id}">${name}</a>` : name;
  const rows = [
    ['Статус', l.status === 'born' ? (l.available > 0 ? `Свободно ${l.available}${l.total ? ` из ${l.total}` : ''}` : 'Все забронированы') : LSTATUS[l.status]],
    ['Порода', l.breed],
    ['Мать', parentName(l, 'dam') && link(l.dam_id, parentName(l, 'dam'), l.dam_pub)],
    ['Отец', parentName(l, 'sire') && link(l.sire_id, parentName(l, 'sire'), l.sire_pub)],
    ['Родились', l.birth_date && `${date(l.birth_date)} (${age(l.birth_date)})`],
    ['Ожидается', l.status === 'planned' && l.expected],
    ['Всего', l.total && `${l.total} ${youngOf(l, s)}`],
    ['Цена', l.price],
  ].filter(r => r[1]);
  const name = pair(l) || l.breed || 'Помёт';
  return pub({ s, base, title: `Помёт ${name}`, desc: rows.map(r => typeof r[1] === 'string' ? `${r[0]}: ${r[1]}` : '').filter(Boolean).join(' · '),
    image: photos[0] && photoUrl(photos[0].key), body: html`
  <div class="k-wrap k-page">
    <p class="k-crumbs"><a href="${s.base || '/'}">${s.title}</a> / <a href="${s.base || '/'}#litters">Помёты</a> / ${name}</p>
    <div class="k-detail">
      ${gallery(photos)}
      <div class="k-info">
        <div class="k-lbl">${LSTATUS[l.status]}</div>
        <h1>Помёт ${name}</h1>
        <dl class="k-dl">${rows.map(([k, v]) => html`<dt>${k}</dt><dd>${v}</dd>`)}</dl>
        ${l.about ? html`<div class="k-text">${paras(l.about)}</div>` : ''}
        ${s.apply_open && l.status !== 'closed' ? html`<a href="${s.base}/apply?about=${encodeURIComponent(`Помёт ${name}`)}" class="k-btn">${l.status === 'planned' ? 'Записаться в очередь' : 'Оставить заявку'}</a>` : ''}
        ${l.status !== 'closed' ? msgButtons(s, `Здравствуйте! Интересует помёт ${name} с сайта «${s.title}».`, { title: s.apply_open ? 'или напишите:' : 'Написать:' }) : ''}
      </div>
    </div>
    ${kids.length ? kidsSection(s, l, kids, name) : ''}
  </div>` });
}

const KIDS_T = { dog: 'Щенки', cat: 'Котята', both: 'Малыши' };
const rubles = (n) => n ? new Intl.NumberFormat('ru-RU').format(n) + ' ₽' : '';
const kidTitle = (k, i) => k.name || `${k.sex === 'f' ? 'Девочка' : 'Мальчик'}${i != null ? ' №' + (i + 1) : ''}`;
const KID_CLS = { available: 'free', reserved: 'res', sold: 'sold', kept: 'kept' };

function kidsSection(s, l, kids, name) {
  const free = kids.filter(k => k.status === 'available').length;
  const species = l.dam_species || s.species;
  return html`<section class="k-sec-in" id="kids"><h2>${KIDS_T[species] || 'Малыши'} <span class="muted">${free ? `свободно ${free} из ${kids.length}` : 'все забронированы'}</span></h2>
    <div class="k-kids">${kids.map((k, i) => html`
      <div class="k-kid ${k.status === 'available' ? '' : 'off'}">
        <span class="k-kid-img">${k.photos && k.photos.length
          ? html`<a href="${photoUrl(k.photos[0])}" data-lb><img src="${photoUrl(k.photos[0], true)}" alt="${kidTitle(k, i)}" loading="lazy"></a>${k.photos.slice(1).map(p => html`<a href="${photoUrl(p)}" data-lb hidden></a>`)}
             ${k.photos.length > 1 ? html`<span class="k-kid-n">${k.photos.length} фото</span>` : ''}`
          : html`<span class="k-noimg">${sexSign(k)}</span>`}
          <span class="k-tag ${KID_CLS[k.status]}">${kidStatus(k)}</span></span>
        <span class="k-card-b"><b>${kidTitle(k, i)} <span class="k-sex ${k.sex}">${sexSign(k)}</span></b>
          <span class="muted">${[k.sex === 'f' ? 'Девочка' : 'Мальчик', k.color].filter(Boolean).join(' · ')}</span>
          ${k.klass ? html`<span class="k-klass">${KLASS[k.klass]}-класс</span>` : ''}
          ${k.price && k.status === 'available' ? html`<span class="k-price">${rubles(k.price)}</span>` : ''}
          ${k.status === 'available' && s.apply_open ? html`<a class="k-btn small" href="${s.base}/apply?kid=${k.id}">Хочу ${k.sex === 'f' ? 'её' : 'его'}</a>` : ''}
          ${k.status === 'available' && !s.apply_open ? msgButtons(s, `Здравствуйте! Интересует ${kidTitle(k, i)} из помёта ${name} (сайт «${s.title}»).`) : ''}</span>
      </div>`)}</div></section>`;
}

function question(q, v) {
  const val = v[q.name] || '';
  const req = q.req ? '*' : '';
  if (q.type === 'choice') {
    return html`<fieldset class="k-q"><legend>${q.label}${req}</legend><div class="k-opts">${q.options.map((o, i) => html`
      <label><input type="radio" name="${q.name}" value="${o}" ${val === o ? 'checked' : ''} ${q.req && i === 0 ? 'required' : ''}><span>${o}</span></label>`)}</div></fieldset>`;
  }
  return html`<label>${q.label}${req}<input name="${q.name}" maxlength="300" value="${val}" ${q.req ? 'required' : ''} placeholder="${q.ph || ''}"></label>`;
}

function publicGallery({ s, photos, base }) {
  const albums = [...new Set(photos.map(p => p.album))];
  return pub({ s, base, title: 'Галерея', path: '/gallery', body: html`
  <div class="k-wrap k-page">
    <p class="k-crumbs"><a href="${s.base || '/'}">${s.title}</a> / Галерея</p>
    <h1>Галерея</h1>
    ${albums.length > 1 ? html`<p class="k-albums">${albums.map(a => html`<a href="#al-${albums.indexOf(a)}">${a}</a>`)}</p>` : ''}
    ${albums.length ? albums.map((a, i) => html`<section class="k-sec-in" id="al-${i}"><h2>${a} <span class="muted">${photos.filter(p => p.album === a).length}</span></h2>
      <div class="k-photos">${photos.filter(p => p.album === a).map(p => html`<a href="${photoUrl(p.key)}" data-lb><img src="${photoUrl(p.key, true)}" alt="" loading="lazy"></a>`)}</div></section>`)
    : html`<p class="muted">Фото скоро появятся.</p>`}
  </div>` });
}

function publicApply({ s, litters, values: v, flash, sent, base, kid, litter, consent }) {
  const questions = formQuestions(s.form_fields);
  return pub({ s, base, title: 'Заявка', path: s.pathOnly ? '/apply' : '', body: html`
  <div class="k-wrap k-page k-apply">
    <p class="k-crumbs"><a href="${s.base || '/'}">${s.title}</a> / Заявка</p>
    ${sent ? html`<div class="k-done"><h1>Спасибо, заявка отправлена!</h1><p>${s.title} свяжется с вами в ближайшее время.</p><a href="${s.base || '/'}" class="k-btn">Вернуться на сайт</a></div>`
    : !s.apply_open ? html`<h1>Заявки временно не принимаются</h1><p>Свяжитесь с питомником напрямую.</p>${contacts(s)}`
    : html`
    <h1>Заявка в питомник «${s.title}»</h1>
    ${s.apply_note ? html`<p class="k-lead">${s.apply_note}</p>` : html`<p class="k-lead">Расскажите немного о себе — заводчик ответит и расскажет о ближайших помётах.</p>`}
    ${flash ? html`<div class="k-flash ${flash.type}">${flash.text}</div>` : ''}
    ${kid ? html`<div class="k-for">${kid.cover ? html`<img src="${photoUrl(kid.cover, true)}" alt="">` : html`<span class="k-noimg">${sexSign(kid)}</span>`}
      <div><span class="muted">Заявка на</span><b>${kidTitle(kid)} ${sexSign(kid)}</b><span class="muted">${[kid.color, kid.klass && KLASS[kid.klass] + '-класс', rubles(kid.price)].filter(Boolean).join(' · ')}</span>
        <span class="muted">Помёт ${kid.litter}</span></div></div>`
    : litter ? html`<div class="k-for"><div><span class="muted">Заявка на помёт</span><b>${litter}</b></div></div>` : ''}
    <form method="post" action="${s.base}/apply" class="k-form">
      ${kid ? html`<input type="hidden" name="kid" value="${kid.id}">` : ''}
      ${v.litter_id ? html`<input type="hidden" name="litter" value="${v.litter_id}">` : ''}
      <div class="k-two">
        <label>Как вас зовут*<input name="name" required maxlength="100" value="${v.name || ''}"></label>
        <label>Город<input name="city" maxlength="100" value="${v.city || ''}"></label>
        <label>Телефон<input name="phone" type="tel" value="${v.phone || ''}" placeholder="+7 900 000-00-00"></label>
        <label>Почта<input name="email" type="email" value="${v.email || ''}"></label>
      </div>
      ${kid || litter ? '' : html`<label>Что интересует<input name="interest" list="lit" maxlength="200" value="${v.interest || ''}" placeholder="Например, помёт весной или девочка для выставок">
        <datalist id="lit">${litters.map(l => html`<option value="Помёт ${pair(l) || l.breed || ''}">`)}</datalist></label>`}
      ${questions.length ? html`<div class="k-qs">${questions.map(q => question(q, v))}</div>` : ''}
      <label>Расскажите о себе<textarea name="message" rows="5" maxlength="3000" placeholder="Опыт содержания, условия, кого ищете — в семью, для выставок или разведения">${v.message || ''}</textarea></label>
      <label class="k-hp" aria-hidden="true">Не заполняйте<input name="website2" tabindex="-1" autocomplete="off"></label>
      ${consent?.fields}<label class="k-check"><input type="checkbox" name="consent" value="1" required> <span>${consent?.text || 'Согласен на обработку персональных данных — заводчик увидит их, чтобы связаться со мной'}</span></label>
      ${consent&&html`<p class="muted small">${consent.policy}</p>`}
      <p class="muted small">Укажите телефон или почту — хотя бы одно.</p>
      <button class="k-btn">Отправить заявку</button>
      ${!s.pathOnly && require('./config').iamEnabled() && html`<p>Сообщение получит питомник. Чтобы вступить в клуб, <a href="${process.env.PUBLIC_URL}/family">подайте отдельную заявку в ЛигуЛап</a>.</p>`}
    </form>
    ${msgButtons(s, `Здравствуйте! Пишу с сайта питомника «${s.title}».`, { title: 'Удобнее в мессенджере?' })}`}
  </div>` });
}

function publicNotFound() {
  return html`<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Сайт не найден</title>${brandIcons}<link rel="stylesheet" href="/kennel.css?v=6"></head>
  <body><div class="k-wrap k-page k-404"><h1>Такого сайта нет</h1><p>Возможно, питомник ещё не опубликовал его или изменил адрес.</p></div></body></html>`;
}

module.exports = {
  helpers: { plural, pair, iso, paras, photoManager, fileInput, sexSign, age },
  cabinetShell, createPage, settingsPage, animalsList, animalForm, littersList, litterForm, galleryManage,
  publicHome, publicAnimal, publicLitter, publicGallery, publicApply, publicNotFound,
};
