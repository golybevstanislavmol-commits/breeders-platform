import type { ReactNode } from 'react';
import { EditorForm, litterLabels as LSTATUS, sexLabel, photoControls,
  type Animal, type Litter, type Site, type Sex, type Photo, type Resources } from './KennelShared';

const YOUNG = { dog: 'щенки', cat: 'котята', both: 'малыши' };

export function animalViews({ helpers, photos: media, date }: Resources) {
  const { pair, plural, iso, sexSign } = helpers;
  const { photoUrl } = media;
  const { photoManager, fileInput } = photoControls(media);

  function animalsList({ list }: { list: Animal[] }) {
    return (
      <>
        <div className="toolbar">
          <span className="found">{list.length ? `${list.length} ${plural(list.length, 'животное', 'животных', 'животных')}` : ''}</span>
          <a href="/app/site/animals/new" className="btn-cta">
            + Добавить животное
          </a>
        </div>
        {list.length ? (
          <div className="m-grid">
            {list.map((a) => (
              <a key={a.id} className="m-card" href={`/app/site/animals/${a.id}`}>
                <span className="m-img">
                  {a.cover ? <img src={photoUrl(a.cover, true)} alt="" loading="lazy" /> : <span className="no-img">{sexSign(a)}</span>}
                </span>
                <span className="m-body">
                  <b>{a.name}</b>
                  <span className="muted">{[sexLabel(a), a.breed].filter(Boolean).join(' · ')}</span>
                  <span className="m-tags">
                    {!a.is_public ? <span className="badge b-rejected">Скрыт</span> : ''}
                    {a.retired ? <span className="badge">На пенсии</span> : ''}
                    <span className="muted small">Фото: {a.photos}</span>
                  </span>
                </span>
              </a>
            ))}
          </div>
        ) : (
          <div className="empty panel">
            <p>
              <b>Добавьте производителей</b>
            </p>
            <p className="muted">Кличка, порода, окрас, тесты здоровья и пара хороших фото — этого достаточно.</p>
          </div>
        )}
      </>
    );
  }

  function animalForm({ a, photos, calendarHtml }: { a: Animal; photos: Photo[]; calendarHtml?: ReactNode }) {
    const isNew = !a.id;
    return (
      <>
        <p className="crumbs">
          <a href="/app/site/animals">Животные</a> / {isNew ? 'Новое' : a.name}
        </p>
        <div className="site-grid">
          <EditorForm action={`/app/site/animals${isNew ? '' : '/' + a.id}`} encType="multipart/form-data" className="panel form site-main" id="animalForm">
            <h2 className="h3">{isNew ? 'Новое животное' : a.name}</h2>
            <div className="two">
              <label>
                Кличка*
                <input name="name" required maxLength={120} defaultValue={a.name || ''} />
              </label>
              <label>
                Вид
                <select name="species" defaultValue={a.species || 'dog'}>
                  <option value="dog">Собака</option>
                  <option value="cat">Кошка</option>
                </select>
              </label>
              <label>
                Пол
                <select name="sex" defaultValue={a.sex || 'f'}>
                  <option value="f">Девочка</option>
                  <option value="m">Мальчик</option>
                </select>
              </label>
              <label>
                Порода
                <input name="breed" maxLength={100} defaultValue={a.breed || ''} />
              </label>
              <label>
                Окрас
                <input name="color" maxLength={100} defaultValue={a.color || ''} />
              </label>
              <label>
                Дата рождения
                <input type="date" name="birth_date" defaultValue={iso(a.birth_date)} />
              </label>
            </div>
            <label>
              Родословная / клеймо / чип
              <input name="reg_no" maxLength={100} defaultValue={a.reg_no || ''} placeholder="РКФ 1234567, клеймо ABC 123" />
            </label>
            <label>
              Титулы
              <input name="titles" maxLength={500} defaultValue={a.titles || ''} placeholder="Чемпион России, Юный чемпион РКФ" />
            </label>
            <label>
              Тесты здоровья <span className="muted small">— каждый с новой строки, покажем значками</span>
              <textarea
                name="health"
                rows={3}
                maxLength={1000}
                placeholder="HD A/A&#10;ED 0/0&#10;PRA-prcd N/N"
                defaultValue={a.health || ''}
              />
            </label>
            <div className="two">
              <label>
                Отец
                <input name="sire" maxLength={200} defaultValue={a.sire || ''} />
              </label>
              <label>
                Мать
                <input name="dam" maxLength={200} defaultValue={a.dam || ''} />
              </label>
            </div>
            <label>
              О {a.sex === 'm' ? 'нём' : 'ней'}
              <textarea name="about" rows={5} maxLength={5000} placeholder="Характер, достижения, чем ценен для разведения" defaultValue={a.about || ''} />
            </label>
            {fileInput(isNew ? 'Фото' : 'Добавить фото')}
            <label className="check">
              <input type="checkbox" name="is_public" defaultValue="1" defaultChecked={a.is_public} /> <span>Показывать на сайте</span>
            </label>
            <label className="check">
              <input type="checkbox" name="retired" defaultValue="1" defaultChecked={a.retired} /> <span>На пенсии (покажем в конце списка)</span>
            </label>
            <label className="short">
              Порядок в списке
              <input type="number" name="sort" defaultValue={a.sort || 0} />
            </label>
            <div className="btn-row">
              <button className="btn-cta">{isNew ? 'Добавить' : 'Сохранить'}</button>
              {isNew ? null : (
                <button className="btn-ghost danger" name="delete" value="1" formNoValidate data-confirm="Удалить животное и все его фото?">
                  Удалить
                </button>
              )}
            </div>
          </EditorForm>
          {isNew ? null : (
            <aside className="site-side">
              <div className="panel">
                <h2 className="h3">Фото</h2>
                {photoManager(photos, { hint: 'Добавьте их в форме слева.' })}
                <p className="muted small">★ — сделать главным: оно будет на карточке.</p>
              </div>
              {calendarHtml || ''}
            </aside>
          )}
        </div>
      </>
    );
  }

  function littersList({ list, site }: { list: Litter[]; site: Site }) {
    return (
      <>
        <div className="toolbar">
          <span className="found">{list.length ? `${list.length} ${plural(list.length, 'помёт', 'помёта', 'помётов')}` : ''}</span>
          <a href="/app/site/litters/new" className="btn-cta">
            + Добавить помёт
          </a>
        </div>
        {list.length ? (
          <div className="m-grid">
            {list.map((l) => (
              <a key={l.id} className="m-card" href={`/app/site/litters/${l.id}`}>
                <span className="m-img">{l.cover ? <img src={photoUrl(l.cover, true)} alt="" loading="lazy" /> : <span className="no-img">♥</span>}</span>
                <span className="m-body">
                  <b>{pair(l) || l.breed || 'Помёт'}</b>
                  <span className="muted">
                    {l.status === 'planned' ? l.expected || 'Планируется' : date(l.birth_date)}
                    {l.breed ? ' · ' + l.breed : ''}
                  </span>
                  <span className="m-tags">
                    <span className={`badge b-${l.status === 'closed' ? 'rejected' : l.status === 'planned' ? 'pending' : 'confirmed'}`}>
                      {LSTATUS[l.status]}
                    </span>
                    {l.status === 'born' ? (
                      <span className="muted small">
                        свободно {l.available || 0}
                        {l.total ? ` из ${l.total}` : ''}
                      </span>
                    ) : (
                      ''
                    )}
                    {!l.is_public ? <span className="badge b-rejected">Скрыт</span> : ''}
                  </span>
                </span>
              </a>
            ))}
          </div>
        ) : (
          <div className="empty panel">
            <p>
              <b>Расскажите о помётах</b>
            </p>
            <p className="muted">Планируемые вязки и родившиеся {YOUNG[site.species]} — покупатели смогут оставить заявку на конкретный помёт.</p>
          </div>
        )}
      </>
    );
  }

  function litterForm({ l, photos, animals, kidsHtml, hasKids }: { l: Litter; photos: Photo[]; animals: Animal[]; kidsHtml?: ReactNode; hasKids?: boolean }) {
    const isNew = !l.id;
    const opts = (sex: Sex) => (
      <>
        <option value="">— не из питомника —</option>
        {animals
          .filter((a) => a.sex === sex)
          .map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
              {a.breed ? ` (${a.breed})` : ''}
            </option>
          ))}
      </>
    );
    return (
      <>
        <p className="crumbs">
          <a href="/app/site/litters">Помёты</a> / {isNew ? 'Новый' : pair(l) || 'Помёт'}
        </p>
        <div className="site-grid">
          <EditorForm action={`/app/site/litters${isNew ? '' : '/' + l.id}`} encType="multipart/form-data" className="panel form site-main">
            <h2 className="h3">{isNew ? 'Новый помёт' : 'Помёт'}</h2>
            <div className="two">
              <label>
                Статус
                <select name="status" defaultValue={l.status}>
                  {Object.entries(LSTATUS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Порода
                <input name="breed" maxLength={100} defaultValue={l.breed || ''} />
              </label>
              <label>
                Мать — из ваших
                <select name="dam_id" defaultValue={l.dam_id ?? ''}>
                  {opts('f')}
                </select>
              </label>
              <label>
                …или кличка матери
                <input name="dam_name" maxLength={200} defaultValue={l.dam_name || ''} />
              </label>
              <label>
                Отец — из ваших
                <select name="sire_id" defaultValue={l.sire_id ?? ''}>
                  {opts('m')}
                </select>
              </label>
              <label>
                …или кличка отца
                <input name="sire_name" maxLength={200} defaultValue={l.sire_name || ''} placeholder="Если кобель не из питомника" />
              </label>
              <label>
                Дата вязки
                <input type="date" name="mating_date" defaultValue={iso(l.mating_date)} />
                <span className="muted small">Посчитаем дату родов для календаря</span>
              </label>
              <label>
                Ожидается (текстом, для сайта)
                <input name="expected" maxLength={100} defaultValue={l.expected || ''} placeholder="Весна 2027" />
              </label>
              <label>
                Дата рождения
                <input type="date" name="birth_date" defaultValue={iso(l.birth_date)} />
              </label>
              <label>
                Разъезд по домам
                <input type="date" name="gohome_date" defaultValue={iso(l.gohome_date)} />
                <span className="muted small">Если знаете точно</span>
              </label>
              {hasKids ? (
                <>
                  <input type="hidden" name="total" defaultValue={l.total ?? ''} />
                  <input type="hidden" name="available" defaultValue={l.available ?? 0} />
                </>
              ) : (
                <>
                  <label>
                    Всего малышей
                    <input type="number" name="total" min="0" max="30" defaultValue={l.total ?? ''} />
                  </label>
                  <label>
                    Из них свободно
                    <input type="number" name="available" min="0" max="30" defaultValue={l.available ?? 0} />
                  </label>
                </>
              )}
            </div>
            {hasKids ? (
              <p className="muted small">
                Всего: {l.total || 0}, свободно: {l.available || 0} — считается по карточкам малышей ниже.
              </p>
            ) : (
              ''
            )}
            <label>
              Цена
              <input name="price" maxLength={100} defaultValue={l.price || ''} placeholder="от 60 000 ₽ или «по запросу»" />
            </label>
            <label>
              Описание
              <textarea
                name="about"
                rows={5}
                maxLength={5000}
                placeholder="Окрасы, характер, с чем уезжают малыши: документы, прививки, набор «Мой малыш»"
                defaultValue={l.about || ''}
              />
            </label>
            {fileInput(isNew ? 'Фото' : 'Добавить фото')}
            <label className="check">
              <input type="checkbox" name="is_public" defaultValue="1" defaultChecked={l.is_public} /> <span>Показывать на сайте</span>
            </label>
            <div className="btn-row">
              <button className="btn-cta">{isNew ? 'Добавить' : 'Сохранить'}</button>
              {isNew ? null : (
                <button className="btn-ghost danger" name="delete" value="1" formNoValidate data-confirm="Удалить помёт и его фото?">
                  Удалить
                </button>
              )}
            </div>
          </EditorForm>
          {isNew ? null : (
            <aside className="site-side">
              <div className="panel">
                <h2 className="h3">Фото помёта</h2>
                {photoManager(photos)}
              </div>
            </aside>
          )}
        </div>
        {kidsHtml || (isNew ? <p className="muted small">После сохранения можно будет добавить каждого малыша отдельно: окрас, класс, цену и фото.</p> : '')}
      </>
    );
  }

  return { animalsList, animalForm, littersList, litterForm };
}
