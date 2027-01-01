import type { ReactNode } from 'react';
import { EditorForm, speciesLabels as SPECIES, photoControls, groupAlbums,
  type AlbumPhoto, type Site, type Resources } from './KennelShared';

const slugPattern = '[a-z0-9\\-]{3,40}';
const prefixOf = (domain?: string) => !domain && <span className="muted">…/k/</span>;
const suffixOf = (domain?: string) => domain && <span className="muted">.{domain}</span>;

export function editorViews({ helpers: { plural }, photos: media }: Resources) {
  const { photoUrl, MAX_PER_USER } = media;
  const { photoManager, fileInput } = photoControls(media);
  const TABS: [string, string][] = [
    ['/app/site', 'Сайт и настройки'],
    ['/app/site/animals', 'Животные'],
    ['/app/site/litters', 'Помёты'],
    ['/app/site/gallery', 'Галерея'],
    ['/app/site/inquiries', 'Заявки'],
    ['/app/site/calendar', 'Календарь']
  ];

  function cabinetShell({
    site,
    kennels = [],
    path,
    newCount,
    dueCount,
    body
  }: {
    site: Site;
    kennels?: Site[];
    path: string;
    newCount: number;
    dueCount: number;
    body: ReactNode;
  }) {
    const others = kennels.filter((k) => k.id !== site.id);
    return (
      <>
        <div className="page-head site-head">
          <div>
            <div className="lbl">Мой питомник</div>
            <div className="kennel-switch">
              <h1 className="h1">{site.title}</h1>
              {others.length ? (
                <EditorForm action="/app/site/switch" className="ks-form">
                  <select name="kennel" aria-label="Другой питомник">
                    <option value="">Сменить питомник…</option>
                    {others.map((k) => (
                      <option key={k.id} value={k.id}>
                        {k.title}
                        {k.new_inq ? ` · ${k.new_inq} ${plural(k.new_inq, 'новая заявка', 'новые заявки', 'новых заявок')}` : ''}
                      </option>
                    ))}
                  </select>
                  <noscript>
                    <button className="btn small">OK</button>
                  </noscript>
                </EditorForm>
              ) : (
                ''
              )}
              <a href="/app/site/new" className="btn small ghost">
                + Ещё питомник
              </a>
            </div>
            <p className="sub">
              {site.published ? <span className="badge b-confirmed">Опубликован</span> : <span className="badge b-pending">Черновик</span>}
              <a href={site.published ? site.url : '/k/' + site.slug + '?preview=1'} target="_blank" rel="noopener">
                {site.domain ? 'Предпросмотр' : site.published ? 'Открыть сайт' : 'Посмотреть, как выглядит'} ↗
              </a>
            </p>
          </div>
        </div>
        <div className="tabs">
          {TABS.map(([href, label]) => (
            <a
              key={href}
              href={href}
              className={
                path === href ||
                (href !== '/app/site' && path.startsWith(href)) ||
                (href.endsWith('inquiries') && path.startsWith('/app/site/form')) ||
                (href.endsWith('litters') && path.startsWith('/app/site/kids'))
                  ? 'on'
                  : ''
              }
            >
              {label}
              {href.endsWith('inquiries') && newCount ? <span className="cnt">{newCount}</span> : ''}
              {href.endsWith('calendar') && dueCount ? <span className="cnt warn">{dueCount}</span> : ''}
            </a>
          ))}
        </div>
        {body}
      </>
    );
  }

  function createPage({
    user,
    slug,
    title,
    species,
    another,
    domain
  }: {
    user: { kennel?: string; breeds?: string };
    slug?: string;
    title?: string;
    species?: string;
    another?: boolean;
    domain?: string;
  }) {
    return (
      <>
        {another ? (
          <p className="crumbs">
            <a href="/app/site">Мой питомник</a> / Новый питомник
          </p>
        ) : (
          ''
        )}
        <div className="site-intro">
          <div>
            <div className="lbl">{another ? 'Ещё один питомник' : 'Новое в клубе'}</div>
            <h1 className="h1">{another ? 'Добавьте питомник' : 'Ваш питомник и его сайт — бесплатно'}</h1>
            {another ? (
              <p className="lead-s">
                У каждого питомника свои животные, помёты, заявки, календарь и отдельный сайт со своим адресом. Переключаться между ними — в шапке раздела
                «Мой питомник».
              </p>
            ) : (
              ''
            )}
            <p className="lead-s">
              Страница, которую не стыдно отправить покупателю: производители с фото и тестами, текущие помёты, галерея и форма заявки. Заявки приходят сюда,
              в кабинет.
            </p>
            <ul className="dashes">
              <li>Свой адрес: {user.kennel ? 'ваш-питомник' : 'название'} в ссылке</li>
              <li>Карточки производителей: родословная, титулы, тесты здоровья</li>
              <li>
                Помёты с количеством свободных {user.breeds && /кош|кот|мейн|британ|сфинкс|перс|рэгдолл|сибир/i.test(user.breeds) ? 'котят' : 'малышей'}
              </li>
              <li>Галерея с альбомами и форма заявки</li>
            </ul>
          </div>
          <EditorForm action="/app/site" className="panel form">
            <h2 className="h3">{another ? 'Новый питомник' : 'Создать питомник'}</h2>
            <label>
              Название питомника*
              <input
                name="title"
                required
                maxLength={120}
                defaultValue={title || (another ? '' : user.kennel || '')}
                placeholder="Например, Северный ветер"
              />
            </label>
            <label>
              Адрес сайта*
              <span className="slug-row">
                {prefixOf(domain)}
                <input name="slug" required pattern={slugPattern} maxLength={40} defaultValue={slug || ''} placeholder="severny-veter" />
                {suffixOf(domain)}
              </span>
              <span className="muted small">Латиница, цифры и дефис. Можно поменять позже.</span>
            </label>
            <label>
              Кого разводите
              <select name="species" defaultValue={species || 'dog'}>
                {Object.entries(SPECIES).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <button className="btn-cta">Создать питомник →</button>
            <p className="muted small">Сайт появится как черновик — его видите только вы, пока не нажмёте «Опубликовать».</p>
          </EditorForm>
        </div>
      </>
    );
  }

  function settingsPage({ site: s, stats, colors }: { site: Site; stats: Record<'animals' | 'litters' | 'photos' | 'inquiries', number>; colors: string[] }) {
    const link = s.domain ? `https://${s.slug}.${s.domain}` : s.url;
    const ready = stats.animals || stats.litters;
    return (
      <div className="site-grid">
        <div className="site-main">
          <EditorForm action="/app/site/settings" encType="multipart/form-data" className="panel form">
            <h2 className="h3">Главная страница</h2>
            <label>
              Название питомника*
              <input name="title" required maxLength={120} defaultValue={s.title} />
            </label>
            <label>
              Адрес сайта*
              <span className="slug-row">
                {prefixOf(s.domain)}
                <input name="slug" required pattern={slugPattern} maxLength={40} defaultValue={s.slug} />
                {suffixOf(s.domain)}
              </span>
            </label>
            <label>
              Короткий девиз
              <input name="tagline" maxLength={200} defaultValue={s.tagline || ''} placeholder="Здоровые щенки с отличной психикой" />
            </label>
            <div className="two">
              <label>
                Город
                <input name="city" maxLength={100} defaultValue={s.city || ''} />
              </label>
              <label>
                Кого разводите
                <select name="species" defaultValue={s.species}>
                  {Object.entries(SPECIES).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label>
              Породы
              <input name="breeds" maxLength={200} defaultValue={s.breeds || ''} placeholder="Мейн-кун, сибирская" />
            </label>
            <label>
              О питомнике
              <textarea
                name="about"
                rows={6}
                maxLength={5000}
                placeholder="Как начинали, чем гордитесь, как растут малыши, что получает покупатель"
                defaultValue={s.about || ''}
              />
            </label>
            <label>
              Объявление вверху сайта
              <input name="announcement" maxLength={300} defaultValue={s.announcement || ''} placeholder="Открыта запись на весенний помёт" />
            </label>
            <div className="cover-row">
              {s.cover_key ? <img src={photoUrl(s.cover_key, true)} alt="" className="cover-prev" /> : <div className="cover-prev empty">Нет обложки</div>}
              <div>
                <label className="file-in">
                  Обложка (главное фото)
                  <input type="file" name="cover" accept="image/*" />
                </label>
                {s.cover_key ? (
                  <label className="check">
                    <input type="checkbox" name="cover_remove" defaultValue="1" /> <span>Убрать обложку</span>
                  </label>
                ) : (
                  ''
                )}
              </div>
            </div>
            <div className="fgroup-t">Цвет сайта</div>
            <div className="swatches">
              {colors.map((c) => (
                <label key={c} className="sw">
                  <input type="radio" name="color" aria-label={c} defaultValue={c} defaultChecked={c === s.color} />
                  <span style={{ background: c }}></span>
                </label>
              ))}
            </div>
            <h2 className="h3">Мессенджеры и почта</h2>
            <p className="muted small">Достаточно одного — на сайте появится кнопка «Написать» рядом с помётами и в контактах.</p>
            <div className="two">
              <label>
                WhatsApp
                <input name="whatsapp" defaultValue={s.whatsapp || ''} placeholder="+7 900 000-00-00" />
              </label>
              <label>
                Telegram
                <input name="social_tg" defaultValue={s.social_tg || ''} placeholder="@username или ссылка" />
              </label>
              <label>
                MAX
                <input name="max_link" defaultValue={s.max_link || ''} placeholder="Ссылка на профиль в MAX" />
              </label>
              <label>
                Почта
                <input name="email" type="email" defaultValue={s.email || ''} />
              </label>
            </div>
            <h2 className="h3">Другие контакты</h2>
            <div className="two">
              <label>
                Телефон для звонков
                <input name="phone" type="tel" inputMode="tel" defaultValue={s.phone || ''} placeholder="+7 900 000-00-00" />
              </label>
              <label>
                ВКонтакте
                <input name="social_vk" defaultValue={s.social_vk || ''} placeholder="ссылка или id" />
              </label>
              <label>
                Instagram*
                <input name="social_inst" defaultValue={s.social_inst || ''} />
              </label>
              <label>
                Свой сайт
                <input name="website" defaultValue={s.website || ''} placeholder="https://" />
              </label>
            </div>
            <p className="muted small">
              Пустые поля на сайте не показываются. Если укажете Instagram, внизу сайта автоматически появится обязательная сноска о Meta.
            </p>
            <p className="muted small">
              * Instagram принадлежит компании Meta Platforms Inc., признанной экстремистской организацией и запрещённой в России.
            </p>
            <h2 className="h3">Заявки</h2>
            <label className="check">
              <input type="checkbox" name="apply_open" defaultValue="1" defaultChecked={s.apply_open} /> <span>Принимать заявки через сайт</span>
            </label>
            <label>
              Текст над формой заявки
              <textarea
                name="apply_note"
                rows={2}
                maxLength={500}
                placeholder="Расскажите о себе: опыт, условия, кого ищете — для выставок или в семью"
                defaultValue={s.apply_note || ''}
              />
            </label>
            <button className="btn-cta">Сохранить</button>
          </EditorForm>
        </div>
        <aside className="site-side">
          <div className={`panel ${s.published ? '' : 'pub-panel'}`}>
            <h2 className="h3">{s.published ? 'Сайт опубликован' : 'Сайт в черновике'}</h2>
            <p className="muted">
              {s.published
                ? s.domain
                  ? 'До переключения домена проверяйте изменения в предпросмотре.'
                  : 'Отправляйте ссылку покупателям, добавьте её в соцсети и в объявления.'
                : 'Сайт видите только вы. Добавьте животных или помёт и опубликуйте.'}
            </p>
            {s.domain && <p className="muted small">Адрес сайта</p>}
            <div className="link-box">
              <input aria-label="Адрес сайта" readOnly defaultValue={link} />
              <button type="button" className="btn small ghost">
                Копировать
              </button>
            </div>
            <EditorForm action="/app/site/publish">
              {s.published ? (
                <button className="btn-ghost" name="on" value="0">
                  Снять с публикации
                </button>
              ) : (
                <>
                  <button className="btn-cta" name="on" value="1" disabled={!ready}>
                    Опубликовать
                  </button>
                  {ready ? null : <p className="muted small">Сначала добавьте хотя бы одно животное или помёт.</p>}
                </>
              )}
            </EditorForm>
          </div>
          <div className="panel">
            <h2 className="h3">На сайте сейчас</h2>
            <ul className="site-stats">
              <li>
                <a href="/app/site/animals">Животных</a>
                <b>{stats.animals}</b>
              </li>
              <li>
                <a href="/app/site/litters">Помётов</a>
                <b>{stats.litters}</b>
              </li>
              <li>
                <a href="/app/site/gallery">Фото</a>
                <b>{stats.photos}</b>
              </li>
              <li>
                <a href="/app/site/inquiries">Заявок</a>
                <b>{stats.inquiries}</b>
              </li>
            </ul>
          </div>
        </aside>
      </div>
    );
  }

  function galleryManage({ photos, used }: { photos: AlbumPhoto[]; used: number }) {
    const albums = groupAlbums(photos);
    return (
      <>
        <EditorForm action="/app/site/gallery" encType="multipart/form-data" className="panel form gal-up">
          <h2 className="h3">Загрузить в галерею</h2>
          <div className="two">
            <label>
              Альбом
              <input name="album" list="albums" maxLength={80} defaultValue={albums[0]?.[0] || ''} placeholder="Выставки, Наши выпускники, Будни" />
              <datalist id="albums">
                {albums.map(([a]) => (
                  <option key={a} value={a} />
                ))}
              </datalist>
            </label>
            {fileInput('Фото')}
          </div>
          <div className="gal-foot">
            <button className="btn-cta">Загрузить</button>
            <p className="muted small">
              Фото во всех ваших питомниках: {used} из {MAX_PER_USER}
            </p>
          </div>
        </EditorForm>
        {albums.length ? (
          albums.map(([al, group]) => (
            <section key={al} className="panel">
              <h2 className="h3">
                {al} <span className="muted">· {group.length}</span>
              </h2>
              {photoManager(group)}
            </section>
          ))
        ) : (
          <p className="muted">Галерея пуста. Фото выпускников и выставок отлично работают на доверие.</p>
        )}
      </>
    );
  }
  return { cabinetShell, createPage, settingsPage, galleryManage };
}
