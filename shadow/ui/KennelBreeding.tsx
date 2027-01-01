import { EditorForm, photoControls, youngLabels as YOUNG_MANY, statusClasses as statusCls,
  type Litter, type Species, type Kid, type Buyer, type Photo, type Resources } from './KennelShared';

const YOUNG_ONE = { dog: 'щенок', cat: 'котёнок', both: 'малыш' };

export function breedingViews({ helpers, data, photos: media, kidName, rubles }: Resources) {
  const { KLASS, KLASS_LONG, KID_STATUS, INQ_STATUS } = data;
  const { pair, sexSign: sign } = helpers;
  const { photoUrl } = media;
  const { photoManager, fileInput } = photoControls(media);
  // ---------- малыши ----------

  function kidCounts(kids: Kid[]) {
    const c = { total: kids.length, available: 0, reserved: 0, sold: 0, kept: 0 };
    kids.forEach((k) => {
      c[k.status] = (c[k.status] || 0) + 1;
    });
    return c;
  }

  function kidsBlock({ l, kids, species }: { l: Litter; kids: Kid[]; species: Species }) {
    const c = kidCounts(kids);
    const many = YOUNG_MANY[species] || 'Малыши';
    return (
      <section className="panel kids-panel" id="kids">
        <div className="kids-head">
          <h2 className="h3">{many} помёта</h2>
          <a href={`/app/site/litters/${l.id}/kids/new`} className="btn small">
            + Добавить
          </a>
        </div>
        {kids.length ? (
          <>
            <div className="kid-stats">
              <div>
                <span>Всего</span>
                <b>{c.total}</b>
              </div>
              <div className="free">
                <span>Свободно</span>
                <b>{c.available}</b>
              </div>
              <div className="res">
                <span>Бронь</span>
                <b>{c.reserved}</b>
              </div>
              <div className="sold">
                <span>Уехали</span>
                <b>{c.sold}</b>
              </div>
              {c.kept ? (
                <div>
                  <span>Оставлены</span>
                  <b>{c.kept}</b>
                </div>
              ) : (
                ''
              )}
            </div>
            <div className="kid-grid">
              {kids.map((k, i) => (
                <div key={k.id} className="kid-card">
                  <a href={`/app/site/kids/${k.id}`} className="kid-img">
                    {k.cover ? <img src={photoUrl(k.cover, true)} alt="" loading="lazy" /> : <span>{sign(k)}</span>}
                  </a>
                  <div className="kid-b">
                    <a href={`/app/site/kids/${k.id}`}>
                      <b>
                        {kidName(k, i)} <span className={`k-sx ${k.sex}`}>{sign(k)}</span>
                      </b>
                    </a>
                    <span className="muted small">{[k.color, k.klass && KLASS[k.klass]].filter(Boolean).join(' · ') || ' '}</span>
                    {k.buyer ? (
                      <span className="small">
                        Покупатель: <a href={`/app/site/inquiries#q${k.inquiry_id}`}>{k.buyer}</a>
                      </span>
                    ) : (
                      ''
                    )}
                    <div className="kid-foot">
                      <EditorForm action={`/app/site/kids/${k.id}/status`}>
                        <select name="status" defaultValue={k.status} className={`st-${statusCls[k.status]}`}>
                          {Object.entries(KID_STATUS).map(([v, t]) => (
                            <option key={v} value={v}>
                              {t}
                            </option>
                          ))}
                        </select>
                        <noscript>
                          <button className="btn small">OK</button>
                        </noscript>
                      </EditorForm>
                      <b className="kid-price">{rubles(k.price)}</b>
                    </div>
                    {!k.is_public ? <span className="badge b-rejected">Скрыт с сайта</span> : ''}
                  </div>
                </div>
              ))}
            </div>
            <p className="muted small">«Всего» и «свободно» на сайте теперь считаются по этим карточкам.</p>
          </>
        ) : (
          <>
            <p className="muted">
              Добавьте каждого малыша отдельно: окрас, класс, цена, фото и статус. Покупатели увидят, кто свободен, и смогут оставить заявку на конкретного.
            </p>
            <EditorForm action={`/app/site/litters/${l.id}/kids/bulk`} className="form kids-bulk">
              <div className="three">
                <label>
                  Мальчиков
                  <input type="number" name="males" min="0" max="20" defaultValue={l.total ? Math.ceil(l.total / 2) : 0} />
                </label>
                <label>
                  Девочек
                  <input type="number" name="females" min="0" max="20" defaultValue={l.total ? Math.floor(l.total / 2) : 0} />
                </label>
                <label>
                  Цена, ₽<input type="number" name="price" min="0" step="500" placeholder="60000" />
                </label>
              </div>
              <button className="btn">Создать карточки</button>
              <span className="muted small">Клички, окрасы и фото заполните потом.</span>
            </EditorForm>
          </>
        )}
      </section>
    );
  }

  function kidForm({ k, l, photos, buyers, species }: { k: Kid; l: Litter; photos: Photo[]; buyers: Buyer[]; species: Species }) {
    const isNew = !k.id;
    const one = YOUNG_ONE[species] || 'малыш';
    return (
      <>
        <p className="crumbs">
          <a href="/app/site/litters">Помёты</a> / <a href={`/app/site/litters/${l.id}#kids`}>{pair(l) || l.breed || 'Помёт'}</a> /{' '}
          {isNew ? 'Новый' : kidName(k)}
        </p>
        <div className="site-grid">
          <EditorForm
            action={isNew ? `/app/site/litters/${l.id}/kids` : `/app/site/kids/${k.id}`}
            encType="multipart/form-data"
            className="panel form site-main"
          >
            <h2 className="h3">{isNew ? `Новый ${one}` : kidName(k)}</h2>
            <div className="two">
              <label>
                Кличка
                <input name="name" maxLength={120} defaultValue={k.name || ''} placeholder="Можно оставить пустым" />
              </label>
              <label>
                Пол
                <select name="sex" defaultValue={k.sex || 'm'}>
                  <option value="m">Мальчик</option>
                  <option value="f">Девочка</option>
                </select>
              </label>
              <label>
                Окрас
                <input name="color" maxLength={100} defaultValue={k.color || ''} />
              </label>
              <label>
                Класс
                <select name="klass" defaultValue={k.klass ?? ''}>
                  <option value="">— не указан —</option>
                  {Object.entries(KLASS_LONG).map(([v, t]) => (
                    <option key={v} value={v}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Цена, ₽<input type="number" name="price" min="0" step="500" defaultValue={k.price ?? ''} />
              </label>
              <label>
                Статус
                <select name="status" defaultValue={k.status}>
                  {Object.entries(KID_STATUS).map(([v, t]) => (
                    <option key={v} value={v}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label>
              Покупатель <span className="muted small">— из заявок и листа ожидания</span>
              <select name="inquiry_id" defaultValue={k.inquiry_id ?? ''}>
                <option value="">— нет —</option>
                {buyers.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                    {b.phone ? ' · ' + b.phone : ''} ({INQ_STATUS[b.status]})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Заметка для себя <span className="muted small">— на сайте не видна</span>
              <textarea name="note" rows={2} maxLength={1000} defaultValue={k.note || ''} />
            </label>
            {fileInput(isNew ? 'Фото' : 'Добавить фото')}
            <label className="check">
              <input type="checkbox" name="is_public" defaultValue="1" defaultChecked={k.is_public} /> <span>Показывать на сайте</span>
            </label>
            <label className="short">
              Порядок
              <input type="number" name="sort" defaultValue={k.sort || 0} />
            </label>
            <div className="btn-row">
              <button className="btn-cta">{isNew ? 'Добавить' : 'Сохранить'}</button>
              {isNew ? null : (
                <button className="btn-ghost danger" name="delete" value="1" formNoValidate data-confirm="Удалить карточку и её фото?">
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
              </div>
            </aside>
          )}
        </div>
      </>
    );
  }

  return { kidsBlock, kidForm, kidName };
}
