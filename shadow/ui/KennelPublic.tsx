import { contacts, messengers, msgButtons } from './KennelContacts';
import { Fragment, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  speciesLabels as SPECIES,
  litterLabels as LSTATUS,
  sexLabel,
  paragraphs as paras,
  statusClasses as statusCls,
  youngLabels as KIDS_T,
  Policy,
  type Resources,
  groupAlbums,
  type AlbumPhoto,
  type Animal,
  type Litter,
  type Photo,
  type Site,
  type Notice,
  type Kid,
  type Question
} from './KennelShared';
type PublicSite = Site & { owner: boolean; base: string; club?: string };
type Page = { s: PublicSite; base: string };
type Document = Page & { body: ReactNode; title?: string; desc?: string; image?: string | undefined; path?: string };
type Consent = { version: string; proof: string };
type Application = Page & {
  values: Record<string, string>;
  sent?: boolean;
  flash?: Notice;
  litters: Litter[];
  kid?: Kid;
  litter?: string;
  consent: Consent;
};
const animalsLabel = (s: Site) => (s.species === 'cat' ? 'Наши кошки' : s.species === 'dog' ? 'Наши собаки' : 'Производители');
const items = (t?: string) =>
  String(t || '')
    .split(/\r?\n|;|,(?=\s*[A-ZА-ЯЁ])/)
    .map((s) => s.trim())
    .filter(Boolean);
const initials = (title: string) =>
  title
    .replace(/[«»"']/g, '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('') || '•';
const youngOf = (l: Litter, s: Site) => ({ dog: 'щенков', cat: 'котят', both: 'малышей' })[l.species || s.species] || 'малышей';
const parentName = (l: Litter, key: 'dam' | 'sire') => l[key] || (!l[`${key}_id`] && l[`${key}_name`]) || '';
function PageHead({ title }: { title: string }) {
  return (
    <>
      <meta charSet="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>{title}</title>
      <link rel="icon" href="/favicon.ico?v=2" type="image/x-icon" />
      <link rel="stylesheet" href="/shadow-shell.css?v=4" />
      <link rel="stylesheet" href="/kennel.css?v=6" />
    </>
  );
}
function publicNotFound() {
  return (
    '<!doctype html>' +
    renderToStaticMarkup(
      <html lang="ru">
        <head>
          <PageHead title="Сайт не найден" />
        </head>
        <body>
          <div className="k-wrap k-page k-404">
            <h1>Такого сайта нет</h1>
            <p>Возможно, питомник ещё не опубликовал его или изменил адрес.</p>
          </div>
        </body>
      </html>
    )
  );
}

export function publicViews({ helpers, photos, data, date, kidName, rubles }: Resources, origin: string, getNonce: () => string) {
  const { photoUrl } = photos;
  const { pair, sexSign, age } = helpers;
  const { KLASS, kidStatus, formQuestions } = data;

  function ConsentFields({ consent, title }: { consent: Consent; title: string }) {
    return (
      <>
        <input type="hidden" name="consentVersion" value={consent.version} />
        <input type="hidden" name="consentRecipient" value={consent.proof} />
        <label className="k-check">
          <input type="checkbox" name="consent" value="1" required />
          <span>
            Даю{' '}
            <a href={origin + '/consent/kennel'} target="_blank" rel="noopener noreferrer">
              <u>согласие на обработку персональных данных</u>
            </a>{' '}
            и передачу данных заявки владельцу питомника «{title}», чтобы он мог ответить мне.
          </span>
        </label>
        <Policy origin={origin} />
      </>
    );
  }

  function pub({ s, title, desc, image, body, base, path = '' }: Document) {
    const nonce = getNonce();
    const home = s.base;
    const nav: [string, string][] = [
      [(home || '/') + '#animals', animalsLabel(s)],
      [(home || '/') + '#litters', 'Помёты'],
      [home + '/gallery', 'Галерея'],
      [(home || '/') + '#about', 'О нас'],
      [(home || '/') + '#contacts', 'Контакты']
    ];
    const cover = image || (s.cover_key && photoUrl(s.cover_key));
    const pageTitle = title ? `${title} — ${s.title}` : `${s.title}${s.city ? ' · ' + s.city : ''}`;
    const contact = messengers(s, `Здравствуйте! Пишу с сайта питомника «${s.title}».`)[0];
    const color = /^#[0-9A-Fa-f]{6}$/.test(s.color) ? s.color : '#61CCF5';
    return (
      '<!doctype html>' +
      renderToStaticMarkup(
        <html lang="ru">
          <head>
            <PageHead title={pageTitle} />
            <meta name="description" content={desc || s.tagline || [s.title, s.breeds, s.city].filter(Boolean).join(' · ')} />
            <meta property="og:type" content="website" />
            <meta property="og:title" content={pageTitle} />
            <meta property="og:description" content={desc || s.tagline || s.breeds || ''} />
            {cover && <meta property="og:image" content={new URL(cover, base).href} />}
            {!s.published && <meta name="robots" content="noindex" />}
            <style nonce={nonce}>{`:root{--k:${color}}`}</style>
          </head>
          <body>
            {s.owner && !s.published && (
              <div className="k-draft">
                Черновик — сайт видите только вы. <a href="/app/site">Вернуться в кабинет</a>
              </div>
            )}
            {s.owner && s.published && (
              <div className="k-draft ok">
                Это ваш сайт. <a href="/app/site">Редактировать</a>
              </div>
            )}
            {s.announcement && <div className="k-announce">{s.announcement}</div>}
            <header className="k-top">
              <div className="k-wrap k-top-in">
                <a href={home || '/'} className="k-brand">
                  {s.cover_key ? <img src={photoUrl(s.cover_key, true)} alt="" /> : <span>{initials(s.title)}</span>}
                  <b>{s.title}</b>
                </a>
                <nav className="k-nav">
                  {nav.map(([href, label]) => (
                    <a key={href} href={href} className={path && href.endsWith(path) ? 'on' : ''}>
                      {label}
                    </a>
                  ))}
                </nav>
                {s.apply_open
                  ? path !== '/apply' && (
                      <a href={home + '/apply'} className="k-btn">
                        Оставить заявку
                      </a>
                    )
                  : contact && (
                      <a href={contact.href} className="k-btn" target="_blank" rel="noopener">
                        Написать в {contact.label}
                      </a>
                    )}
              </div>
            </header>
            <main>{body}</main>
            <footer className="k-foot">
              <div className="k-wrap k-foot-in">
                <div>
                  <b>{s.title}</b>
                  {s.city && ' · ' + s.city}
                  <br />
                  <span className="muted">© {new Date().getFullYear()}</span>
                </div>
                <a href={s.club || '/'} className="k-club">
                  Сайт создан в Клубе заводчиков <img src="/brand/ligalap.svg?v=2" alt="ЛигаЛап" width="134" height="25" />
                </a>
                {s.social_inst && (
                  <p className="k-note">
                    * Instagram принадлежит компании Meta Platforms Inc., признанной экстремистской организацией и запрещённой в России.
                  </p>
                )}
              </div>
            </footer>
            <div id="lb" hidden />
            <script src="/uiRuntime.js" nonce={nonce} defer />
            <script src="/kennel.js?v=2" nonce={nonce} defer />
            <script src="/deskPhone.js" nonce={nonce} defer />
          </body>
        </html>
      )
    );
  }
  const healthBadges = (a: Animal, max?: number) => {
    const list = items(a.health);
    return list.length ? (
      <span className="k-health">
        {list.slice(0, max || list.length).map((t, i) => (
          <span key={i}>✓ {t}</span>
        ))}
        {max && list.length > max ? <span>+{list.length - max}</span> : ''}
      </span>
    ) : (
      ''
    );
  };

  function animalCard(s: PublicSite, a: Animal) {
    return (
      <a key={a.id} className="k-card" href={`${s.base}/a/${a.id}`}>
        <span className="k-card-img">
          {a.cover ? <img src={photoUrl(a.cover, true)} alt={a.name} loading="lazy" /> : <span className="k-noimg">{sexSign(a)}</span>}
          {a.retired ? <span className="k-tag">На пенсии</span> : ''}
        </span>
        <span className="k-card-b">
          <b>
            {a.name} <span className={`k-sex ${a.sex}`}>{sexSign(a)}</span>
          </b>
          <span className="muted">{[a.breed, a.color].filter(Boolean).join(' · ')}</span>
          {a.titles ? <span className="k-titles">{a.titles}</span> : ''}
          {healthBadges(a, 3)}
        </span>
      </a>
    );
  }

  function litterCard(s: PublicSite, l: Litter) {
    const free = l.status === 'born' && l.available > 0;
    return (
      <a key={l.id} className="k-card k-litter" href={`${s.base}/l/${l.id}`}>
        <span className="k-card-img">
          {l.cover ? <img src={photoUrl(l.cover, true)} alt="" loading="lazy" /> : <span className="k-noimg">♥</span>}
          <span className={`k-tag ${free ? 'free' : ''}`}>
            {free ? `Свободно ${l.available}` : l.status === 'born' ? 'Все забронированы' : LSTATUS[l.status]}
          </span>
        </span>
        <span className="k-card-b">
          <b>{pair(l) || l.breed || 'Помёт'}</b>
          <span className="muted">
            {l.status === 'planned' ? (
              `Ожидается${l.expected ? ': ' + l.expected : ''}`
            ) : (
              <>
                Родились {date(l.birth_date)}
                {l.birth_date ? <> · {age(l.birth_date)}</> : ''}
              </>
            )}
          </span>
          {l.breed && pair(l) ? <span className="muted">{l.breed}</span> : ''}
          {l.price ? <span className="k-price">{l.price}</span> : ''}
        </span>
      </a>
    );
  }
  function publicHome({ s, animals, litters, gallery, flash, base }: Page & { animals: Animal[]; litters: Litter[]; gallery: Photo[]; flash?: Notice }) {
    const active = animals.filter((a) => !a.retired),
      retired = animals.filter((a) => a.retired);
    return pub({
      s,
      base,
      body: (
        <>
          <section className="k-hero">
            <div className="k-wrap k-hero-in">
              <div className="k-hero-t">
                <div className="k-lbl">{[s.breeds, s.city].filter(Boolean).join(' · ') || SPECIES[s.species]}</div>
                <h1>{s.title}</h1>
                {s.tagline ? <p className="k-lead">{s.tagline}</p> : ''}
                <div className="k-btns">
                  {litters.length ? (
                    <a href="#litters" className="k-btn">
                      Смотреть помёты
                    </a>
                  ) : (
                    ''
                  )}
                </div>
                {msgButtons(s, `Здравствуйте! Пишу с сайта питомника «${s.title}».`, { title: 'Написать:' })}
              </div>
              {s.cover_key ? (
                <div className="k-hero-img">
                  <img src={photoUrl(s.cover_key)} alt={s.title} />
                </div>
              ) : (
                ''
              )}
            </div>
          </section>
          {flash ? (
            <div className="k-wrap">
              <div className={`k-flash ${flash.type}`}>{flash.text}</div>
            </div>
          ) : (
            ''
          )}
          {litters.length ? (
            <section className="k-sec" id="litters">
              <div className="k-wrap">
                <h2>Помёты</h2>
                <div className="k-grid">{litters.map((l) => litterCard(s, l))}</div>
              </div>
            </section>
          ) : (
            ''
          )}
          {animals.length ? (
            <section className="k-sec k-soft" id="animals">
              <div className="k-wrap">
                <h2>{animalsLabel(s)}</h2>
                <div className="k-grid">{active.map((a) => animalCard(s, a))}</div>
                {retired.length ? (
                  <>
                    <h3 className="k-sub">На пенсии</h3>
                    <div className="k-grid">{retired.map((a) => animalCard(s, a))}</div>
                  </>
                ) : (
                  ''
                )}
              </div>
            </section>
          ) : (
            ''
          )}
          {gallery.length ? (
            <section className="k-sec" id="gallery">
              <div className="k-wrap">
                <div className="k-sec-head">
                  <h2>Галерея</h2>
                  <a href={`${s.base}/gallery`}>Все фото →</a>
                </div>
                <div className="k-photos">{gallery.map(photoLink)}</div>
              </div>
            </section>
          ) : (
            ''
          )}
          {s.about ? (
            <section className="k-sec k-soft" id="about">
              <div className="k-wrap k-about">
                <h2>О питомнике</h2>
                <div className="k-text">{paras(s.about)}</div>
              </div>
            </section>
          ) : (
            ''
          )}
          <section className="k-sec" id="contacts">
            <div className="k-wrap k-cta">
              <div>
                <h2>Свяжитесь с нами</h2>
                {contacts(s) || <p className="muted">Оставьте заявку — мы перезвоним.</p>}
              </div>
              {s.apply_open ? (
                <div className="k-cta-box">
                  <h3>Хотите {s.species === 'cat' ? 'котёнка' : s.species === 'dog' ? 'щенка' : 'малыша'} из нашего питомника?</h3>
                  <p>Расскажите о себе — ответим и расскажем о ближайших помётах.</p>
                </div>
              ) : (
                ''
              )}
            </div>
          </section>
        </>
      )
    });
  }

  function photoLink(p: Photo) {
    return (
      <a key={p.key} href={photoUrl(p.key)} data-lb="">
        <img src={photoUrl(p.key, true)} alt="" loading="lazy" />
      </a>
    );
  }

  function gallery(photos: Photo[], cls = 'k-gal') {
    if (!photos.length) return <div className="k-gal-empty">Фото скоро появятся</div>;
    return (
      <div className={cls}>
        <a className="k-gal-main" href={photoUrl(photos[0]!.key)} data-lb="">
          <img src={photoUrl(photos[0]!.key)} alt="" />
        </a>
        {photos.length > 1 ? (
          <div className="k-gal-thumbs">
            {photos.slice(1, 9).map(photoLink)}
            {photos.slice(9).map((p) => (
              <a key={p.key} href={photoUrl(p.key)} data-lb="" hidden></a>
            ))}
          </div>
        ) : (
          ''
        )}
      </div>
    );
  }

  function publicAnimal({ s, a, photos, litters, base }: Page & { a: Animal; photos: Photo[]; litters: Litter[] }) {
    const rows = [
      ['Порода', a.breed],
      ['Пол', sexLabel(a)],
      ['Окрас', a.color],
      ['Дата рождения', a.birth_date && `${date(a.birth_date)} (${age(a.birth_date)})`],
      ['Родословная', a.reg_no],
      ['Титулы', a.titles],
      ['Отец', a.sire],
      ['Мать', a.dam]
    ].filter((r) => r[1]);
    return pub({
      s,
      base,
      title: a.name,
      desc: [sexLabel(a), a.breed, a.color, a.titles].filter(Boolean).join(' · '),
      image: photos[0] && photoUrl(photos[0]!.key),
      body: (
        <div className="k-wrap k-page">
          <p className="k-crumbs">
            <a href={s.base || '/'}>{s.title}</a> / <a href={`${s.base || '/'}#animals`}>{animalsLabel(s)}</a> / {a.name}
          </p>
          <div className="k-detail">
            {gallery(photos)}
            <div className="k-info">
              <h1>
                {a.name} <span className={`k-sex ${a.sex}`}>{sexSign(a)}</span>
              </h1>
              {a.retired ? <p className="k-tag-inline">На пенсии</p> : ''}
              {healthBadges(a)}
              <dl className="k-dl">
                {rows.map(([k, v]) => (
                  <Fragment key={String(k)}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </Fragment>
                ))}
              </dl>
              {a.about ? <div className="k-text">{paras(a.about)}</div> : ''}
              {s.apply_open ? (
                <a href={`${s.base}/apply?about=${encodeURIComponent(`Потомство: ${a.name}`)}`} className="k-btn">
                  Хочу {s.species === 'cat' || a.species === 'cat' ? 'котёнка' : 'щенка'} от {a.sex === 'm' ? 'него' : 'неё'}
                </a>
              ) : (
                ''
              )}
              {msgButtons(s, `Здравствуйте! Пишу с сайта питомника «${s.title}» про ${a.name}.`, { title: s.apply_open ? 'или напишите:' : 'Написать:' })}
            </div>
          </div>
          {litters.length ? (
            <section className="k-sec-in">
              <h2>Помёты</h2>
              <div className="k-grid">{litters.map((l) => litterCard(s, l))}</div>
            </section>
          ) : (
            ''
          )}
        </div>
      )
    });
  }

  function publicLitter({ s, l, photos, kids = [], base }: Page & { l: Litter; photos: Photo[]; kids?: Kid[] }) {
    const link = (id: number | undefined, name: string, pubOk?: boolean) => (id && pubOk ? <a href={`${s.base}/a/${id}`}>{name}</a> : name);
    const rows = [
      [
        'Статус',
        l.status === 'born' ? (l.available > 0 ? `Свободно ${l.available}${l.total ? ` из ${l.total}` : ''}` : 'Все забронированы') : LSTATUS[l.status]
      ],
      ['Порода', l.breed],
      ['Мать', parentName(l, 'dam') && link(l.dam_id, parentName(l, 'dam'), l.dam_pub)],
      ['Отец', parentName(l, 'sire') && link(l.sire_id, parentName(l, 'sire'), l.sire_pub)],
      ['Родились', l.birth_date && `${date(l.birth_date)} (${age(l.birth_date)})`],
      ['Ожидается', l.status === 'planned' && l.expected],
      ['Всего', l.total && `${l.total} ${youngOf(l, s)}`],
      ['Цена', l.price]
    ].filter((r) => r[1]);
    const name = pair(l) || l.breed || 'Помёт';
    return pub({
      s,
      base,
      title: `Помёт ${name}`,
      desc: rows
        .map((r) => (typeof r[1] === 'string' ? `${r[0]}: ${r[1]}` : ''))
        .filter(Boolean)
        .join(' · '),
      image: photos[0] && photoUrl(photos[0]!.key),
      body: (
        <div className="k-wrap k-page">
          <p className="k-crumbs">
            <a href={s.base || '/'}>{s.title}</a> / <a href={`${s.base || '/'}#litters`}>Помёты</a> / {name}
          </p>
          <div className="k-detail">
            {gallery(photos)}
            <div className="k-info">
              <div className="k-lbl">{LSTATUS[l.status]}</div>
              <h1>Помёт {name}</h1>
              <dl className="k-dl">
                {rows.map(([k, v]) => (
                  <Fragment key={String(k)}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </Fragment>
                ))}
              </dl>
              {l.about ? <div className="k-text">{paras(l.about)}</div> : ''}
              {s.apply_open && l.status !== 'closed' ? (
                <a href={`${s.base}/apply?about=${encodeURIComponent(`Помёт ${name}`)}`} className="k-btn">
                  {l.status === 'planned' ? 'Записаться в очередь' : 'Оставить заявку'}
                </a>
              ) : (
                ''
              )}
              {l.status !== 'closed'
                ? msgButtons(s, `Здравствуйте! Интересует помёт ${name} с сайта «${s.title}».`, { title: s.apply_open ? 'или напишите:' : 'Написать:' })
                : ''}
            </div>
          </div>
          {kids.length ? kidsSection(s, l, kids, name) : ''}
        </div>
      )
    });
  }

  function kidsSection(s: PublicSite, l: Litter, kids: Kid[], name: string) {
    const free = kids.filter((k) => k.status === 'available').length;
    const species = l.dam_species || s.species;
    return (
      <section className="k-sec-in" id="kids">
        <h2>
          {KIDS_T[species] || 'Малыши'} <span className="muted">{free ? `свободно ${free} из ${kids.length}` : 'все забронированы'}</span>
        </h2>
        <div className="k-kids">
          {kids.map((k, i) => (
            <div key={k.id} className={`k-kid ${k.status === 'available' ? '' : 'off'}`}>
              <span className="k-kid-img">
                {k.photos && k.photos.length ? (
                  <>
                    <a href={photoUrl(k.photos[0]!)} data-lb="">
                      <img src={photoUrl(k.photos[0]!, true)} alt={kidName(k, i)} loading="lazy" />
                    </a>
                    {k.photos.slice(1).map((p) => (
                      <a key={p} href={photoUrl(p)} data-lb="" hidden></a>
                    ))}
                    {k.photos.length > 1 ? <span className="k-kid-n">{k.photos.length} фото</span> : ''}
                  </>
                ) : (
                  <span className="k-noimg">{sexSign(k)}</span>
                )}
                <span className={`k-tag ${statusCls[k.status]}`}>{kidStatus(k)}</span>
              </span>
              <span className="k-card-b">
                <b>
                  {kidName(k, i)} <span className={`k-sex ${k.sex}`}>{sexSign(k)}</span>
                </b>
                <span className="muted">{[k.sex === 'f' ? 'Девочка' : 'Мальчик', k.color].filter(Boolean).join(' · ')}</span>
                {k.klass ? <span className="k-klass">{KLASS[k.klass]}-класс</span> : ''}
                {k.price && k.status === 'available' ? <span className="k-price">{rubles(k.price)}</span> : ''}
                {k.status === 'available' && s.apply_open ? (
                  <a className="k-btn small" href={`${s.base}/apply?kid=${k.id}`}>
                    Хочу {k.sex === 'f' ? 'её' : 'его'}
                  </a>
                ) : (
                  ''
                )}
                {k.status === 'available' && !s.apply_open
                  ? msgButtons(s, `Здравствуйте! Интересует ${kidName(k, i)} из помёта ${name} (сайт «${s.title}»).`)
                  : ''}
              </span>
            </div>
          ))}
        </div>
      </section>
    );
  }

  function question(q: Question, v: Application['values']) {
    const val = v[q.name] || '';
    const req = q.req ? '*' : '';
    if (q.type === 'choice') {
      return (
        <fieldset key={q.name} className="k-q">
          <legend>
            {q.label}
            {req}
          </legend>
          <div className="k-opts">
            {q.options.map((o, i) => (
              <label key={i}>
                <input type="radio" name={q.name} defaultValue={o} defaultChecked={val === o} required={q.req && i === 0} />
                <span>{o}</span>
              </label>
            ))}
          </div>
        </fieldset>
      );
    }
    return (
      <label key={q.name}>
        {q.label}
        {req}
        <input name={q.name} maxLength={300} defaultValue={val} required={q.req} placeholder={q.ph || ''} />
      </label>
    );
  }

  function publicGallery({ s, photos, base }: Page & { photos: AlbumPhoto[] }) {
    const albums = groupAlbums(photos);
    return pub({
      s,
      base,
      title: 'Галерея',
      path: '/gallery',
      body: (
        <div className="k-wrap k-page">
          <p className="k-crumbs">
            <a href={s.base || '/'}>{s.title}</a> / Галерея
          </p>
          <h1>Галерея</h1>
          {albums.length > 1 ? (
            <p className="k-albums">
              {albums.map(([a], i) => (
                <a key={a} href={`#al-${i}`}>
                  {a}
                </a>
              ))}
            </p>
          ) : (
            ''
          )}
          {albums.length ? (
            albums.map(([a, group], i) => (
              <section key={a} className="k-sec-in" id={`al-${i}`}>
                <h2>
                  {a} <span className="muted">{group.length}</span>
                </h2>
                <div className="k-photos">{group.map(photoLink)}</div>
              </section>
            ))
          ) : (
            <p className="muted">Фото скоро появятся.</p>
          )}
        </div>
      )
    });
  }

  function publicApply({ s, litters, values: v, flash, sent, base, kid, litter, consent }: Application) {
    const questions = formQuestions(s.form_fields);
    return pub({
      s,
      base,
      title: 'Заявка',
      path: '/apply',
      body: (
        <div className="k-wrap k-page k-apply">
          <p className="k-crumbs">
            <a href={s.base || '/'}>{s.title}</a> / Заявка
          </p>
          {sent ? (
            <div className="k-done">
              <h1>Спасибо, заявка отправлена!</h1>
              <p>{s.title} свяжется с вами в ближайшее время.</p>
              <a href={s.base || '/'} className="k-btn">
                Вернуться на сайт
              </a>
            </div>
          ) : !s.apply_open ? (
            <>
              <h1>Заявки временно не принимаются</h1>
              <p>Свяжитесь с питомником напрямую.</p>
              {contacts(s)}
            </>
          ) : (
            <>
              <h1>Заявка в питомник «{s.title}»</h1>
              {s.apply_note ? (
                <p className="k-lead">{s.apply_note}</p>
              ) : (
                <p className="k-lead">Расскажите немного о себе — заводчик ответит и расскажет о ближайших помётах.</p>
              )}
              {flash ? <div className={`k-flash ${flash.type}`}>{flash.text}</div> : ''}
              {kid ? (
                <div className="k-for">
                  {kid.cover ? <img src={photoUrl(kid.cover, true)} alt="" /> : <span className="k-noimg">{sexSign(kid)}</span>}
                  <div>
                    <span className="muted">Заявка на</span>
                    <b>
                      {kidName(kid)} {sexSign(kid)}
                    </b>
                    <span className="muted">{[kid.color, kid.klass && KLASS[kid.klass] + '-класс', rubles(kid.price)].filter(Boolean).join(' · ')}</span>
                    <span className="muted">Помёт {kid.litter}</span>
                  </div>
                </div>
              ) : litter ? (
                <div className="k-for">
                  <div>
                    <span className="muted">Заявка на помёт</span>
                    <b>{litter}</b>
                  </div>
                </div>
              ) : (
                ''
              )}
              <form method="post" action={`${s.base}/apply`} className="k-form">
                {kid ? <input type="hidden" name="kid" defaultValue={kid.id} /> : ''}
                {v.litter_id ? <input type="hidden" name="litter" defaultValue={v.litter_id} /> : ''}
                <div className="k-two">
                  <label>
                    Как вас зовут*
                    <input name="name" required maxLength={100} defaultValue={v.name || ''} />
                  </label>
                  <label>
                    Город
                    <input name="city" maxLength={100} defaultValue={v.city || ''} />
                  </label>
                  <label>
                    Телефон
                    <input name="phone" type="tel" defaultValue={v.phone || ''} placeholder="+7 900 000-00-00" />
                  </label>
                  <label>
                    Почта
                    <input name="email" type="email" defaultValue={v.email || ''} />
                  </label>
                </div>
                {kid || litter ? null : (
                  <label>
                    Что интересует
                    <input
                      name="interest"
                      list="lit"
                      maxLength={200}
                      defaultValue={v.interest || ''}
                      placeholder="Например, помёт весной или девочка для выставок"
                    />
                    <datalist id="lit">
                      {litters.map((l) => (
                        <option key={l.id} value={`Помёт ${pair(l) || l.breed || ''}`} />
                      ))}
                    </datalist>
                  </label>
                )}
                {questions.length ? <div className="k-qs">{questions.map((q) => question(q, v))}</div> : ''}
                <label>
                  Расскажите о себе
                  <textarea
                    name="message"
                    rows={5}
                    maxLength={3000}
                    placeholder="Опыт содержания, условия, кого ищете — в семью, для выставок или разведения"
                    defaultValue={v.message || ''}
                  />
                </label>
                <label className="k-hp" aria-hidden="true">
                  Не заполняйте
                  <input name="website2" tabIndex={-1} autoComplete="off" />
                </label>
                <ConsentFields consent={consent} title={s.title} />
                <p className="muted small">Укажите телефон или почту — хотя бы одно.</p>
                <button className="k-btn">Отправить заявку</button>
              </form>
              {msgButtons(s, `Здравствуйте! Пишу с сайта питомника «${s.title}».`, { title: 'Удобнее в мессенджере?' })}
            </>
          )}
        </div>
      )
    });
  }
  return { publicNotFound, publicHome, publicLitter, publicAnimal, publicGallery, publicApply };
}
