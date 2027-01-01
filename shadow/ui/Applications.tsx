import { renderToStaticMarkup } from 'react-dom/server';
import { KennelNames } from './KennelNames';
import type { KennelBreeds } from '../applicationRules.mts';
import { ApplicationPicker } from './ApplicationPicker';
import { Icon, type Icons } from './Icon';
import { ClubConsent, EmailField, type Consent, type EmailFieldProps } from './Legal';
import { Token } from './Login';

type Labels = Record<string, string>;
type Profile = {
  id: string; name?: string; phone?: string; kind: string; kindTitle: string; petTitle: string;
  city?: string; kennel?: string; breeds?: string; reviewer?: string; question?: string;
  kennelBreeds?: KennelBreeds[]; unassignedBreeds?: string;
  verified: boolean; status: 'pending' | 'approved' | 'clarify' | 'rejected'; comment: string;
};
type Request = Profile & {
  created?: string; due?: string; late: boolean; manager?: number;
  managers: { id: number; name: string; self: boolean }[];
  match?: { manager?: string; fixed?: number; name?: string; orders?: number; subject?: string; ambiguous?: boolean };
};
type Signed = { token: string };
type Page = Signed & { paths: Icons };

function ProfileDetails({ row, audience }: { row: Profile; audience: 'applicant' | 'staff' | 'preview' }) {
  const live = audience !== 'preview';
  const breeds = row.kennelBreeds?.[0]?.breeds ?? (row.unassignedBreeds ? '' : row.breeds);
  return <><dl>
    {audience === 'applicant' && <><dt>Имя</dt><dd>{row.name}</dd></>}
    {live && row.phone && <><dt>Телефон</dt><dd><a href={'tel:' + row.phone}>{row.phone}</a></dd></>}
    <dt>Роль</dt><dd>{row.kindTitle}</dd><dt>Питомцы</dt><dd>{row.petTitle}</dd>
    {row.city && <><dt>Город</dt><dd>{row.city}</dd></>}
    {row.kennelBreeds && row.kennelBreeds.length > 1 ? <>
      <dt>Питомники</dt>
      <dd><ul className="cab-kennels">{row.kennelBreeds.map(entry => <li key={entry.name}>
        <strong>{entry.name}</strong>{entry.breeds && <span>{entry.breeds}</span>}
      </li>)}</ul></dd>
    </> : <>
      {row.kennel && <><dt>{row.kennel.includes(';') ? 'Питомники' : 'Питомник'}</dt><dd>{row.kennel}</dd></>}
      {breeds && <><dt>Породы</dt><dd>{breeds}</dd></>}
    </>}
    {row.unassignedBreeds && <><dt>Породы без привязки</dt><dd>{row.unassignedBreeds}</dd></>}
    {row.reviewer && <><dt>Решение принял</dt><dd>{row.reviewer}</dd></>}
  </dl>{live && row.question && <p className="cab-question"><strong>Комментарий</strong>{row.question}</p>}</>;
}

const statuses = {
  pending: ['syncing', 'На рассмотрении'], approved: ['ready', 'Одобрена'],
  clarify: ['warn', 'Нужно уточнение'], rejected: ['danger', 'Отклонена']
} as const;

function ApplicationDetails({ row, paths, sessionOnly, live }: {
  row: Profile; paths: Icons; sessionOnly?: boolean; live?: boolean;
}) {
  const [style, status] = sessionOnly ? ['', 'Черновик'] : statuses[row.status];
  const pending = row.status === 'pending';
  return <>
    <div className="heading"><h2>Анкета</h2><span className={'tag ' + style} role="status">{status}</span></div>
    {!sessionOnly && !live && <ol className="ll-steps">
      <li><Icon name="circle-check" size={20} paths={paths} /> Анкета получена</li>
      <li><Icon name={pending ? 'clock-3' : 'circle-check'} size={20} paths={paths} /> Проверка менеджером</li>
      <li><Icon name={pending ? 'file-text' : 'circle-check'} size={20} paths={paths} /> Решение по заявке</li>
    </ol>}
    {live && pending && row.verified && <p>Телефон подтверждён. Каталог и покупки откроются после активации аккаунта главным менеджером.</p>}
    <ProfileDetails row={row} audience={live ? 'applicant' : 'preview'} />
    {row.status === 'rejected' && <p className="ll-hint">{row.comment}</p>}
    {!sessionOnly && !live && <p>Решение по заявке не меняет права доступа и условия заказов.</p>}
  </>;
}

function ReviewFields({ token, id }: Signed & { id: string }) {
  return <><Token value={token} /><input type="hidden" name="id" value={id} /></>;
}

function RequestCard({ row, token }: Signed & { row: Request }) {
  const { match, verified } = row;
  return <article className="panel cab-request">
    <div className="heading"><h2>{row.name}</h2>
      {row.due && <span className={'tag ' + (row.late ? 'danger' : 'syncing')}>{row.late ? 'Просрочено' : 'Рассмотреть до'} {row.due}</span>}
    </div>
    {row.created && <small>Получена {row.created}</small>}
    <div className="cab-columns"><div><ProfileDetails row={row} audience="staff" />
      {match && <aside className="ll-hint">
        <strong>{match.ambiguous ? 'Нужно проверить совпадения' : 'Клиент с таким номером'}</strong>
        {match.subject && <p><a href={'/history/' + match.subject}>{match.name || 'Карточка клиента'}</a>
          {Number.isInteger(match.orders) && <> · Заказов {match.orders}</>}</p>}
        {match.manager && <p>Ответственный · {match.manager}</p>}
        {match.ambiguous && <p>Для активации нужно уточнить, кому принадлежит номер. Передайте совпадения администратору.</p>}
      </aside>}
    </div><div>
      <p className={'tag ' + (verified ? 'ready' : 'warn')}>{verified ? 'Телефон подтверждён по СМС' : 'Ожидаем подтверждения телефона'}</p>
      {verified && !match?.ambiguous && <form method="post" action="/applications" className="cab-activate">
        <ReviewFields token={token} id={row.id} />
        {match?.fixed ? <><input type="hidden" name="manager" value={match.fixed} /><p>Клиент останется у своего менеджера.</p></> :
          <label>Ответственный менеджер<select name="manager" required defaultValue={row.manager ?? ''}>
            <option value="">Выберите сотрудника</option>
            {row.managers.map(m => <option key={m.id} value={m.id}>{m.self ? 'Оставить себе · ' : ''}{m.name}</option>)}
          </select></label>}
        {match?.subject && <label className="cab-consent"><input name="confirmMatch" required type="checkbox" value="yes" />
          Данные сверены. Связать с найденной карточкой и её историей</label>}
        <button name="action" value="approve">{match?.fixed ? 'Активировать аккаунт' : 'Активировать и назначить'}</button>
      </form>}
      <details className="cab-decision"><summary>Уточнить данные или отклонить</summary>
        <form method="post" action="/applications"><ReviewFields token={token} id={row.id} />
          <label>Вопрос или причина отказа
            <small>Текст увидит клиент в кабинете.</small>
            <textarea name="comment" maxLength={500} required rows={3} />
          </label>
          <div className="actions"><button className="quiet" name="action" value="clarify">Уточнить данные</button>
            <button className="quiet cab-decline" name="action" value="reject">Отклонить</button></div>
        </form>
      </details>
    </div></div>
  </article>;
}

export function applicationError({ error }: { error: string }) {
  return renderToStaticMarkup(<div className="cab-application">
    <h1>Проверка заявки</h1><p role="alert">{error}</p>
    <a href="/applications">Вернуться к заявкам</a>
  </div>);
}

export function applicationQueue({ total, rows, page, pages, token }: Signed & {
  total: number; rows: Request[]; page: number; pages: number;
}) {
  return renderToStaticMarkup(<div className="cab-application cab-queue">
    <div className="heading"><h1>Новые клиенты</h1><span className="tag syncing">На рассмотрении · {total}</span></div>
    {rows.length ? rows.map(row => <RequestCard key={row.id} row={row} token={token} />) : <p>Новых заявок пока нет.</p>}
    {pages > 1 && <nav className="actions" aria-label="Страницы заявок">
      {page > 1 && <a href={'/applications?page=' + (page - 1)}>Назад</a>}
      <span>Страница {page} из {pages}</span>
      {page < pages && <a href={'/applications?page=' + (page + 1)}>Следующие заявки</a>}
    </nav>}
  </div>);
}

export function applicationReview({ row, token, paths, clarifications }: Page & { row?: Profile; clarifications: Labels }) {
  return renderToStaticMarkup(<div className="cab-application">
    <h1>Заявки на вступление</h1>
    {row ? <section className="panel">
      <ApplicationDetails row={row} paths={paths} />
      {row.status === 'pending' && <form method="post" action="/applications">
        <ReviewFields token={token} id={row.id} />
        <button name="action" value="approve">Одобрить</button>
        <label>Что нужно уточнить при возврате?
          <select name="reason">{Object.entries(clarifications).filter(([k]) => k !== 'kennel' || row.kind === 'breeder')
            .map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <button className="quiet" name="action" value="reject">Вернуть на уточнение</button>
      </form>}
    </section> : <p>Новых заявок пока нет.</p>}
  </div>);
}

export function applicationConfirmation({ row, token, consent }: Signed & { row: Profile; consent: Consent }) {
  return renderToStaticMarkup(<div className="cab-application">
    <h1>Моя заявка</h1>
    <section className="panel">
      <h2>Подтвердите телефон</h2>
      <p>После подтверждения номера по СМС менеджер сможет рассмотреть анкету. Каталог откроется после активации аккаунта.</p>
      <ProfileDetails row={row} audience="applicant" />
      <form method="post" action="/application"><Token value={token} />
        <ClubConsent {...consent} />
        <div className="actions"><button name="action" value="sendSms">Получить код по СМС</button></div>
      </form>
    </section>
  </div>);
}

function Choice({ name, title, options, current }: {
  name: string; title: string; options: Labels; current: string;
}) {
  return <fieldset className="ll-choice"><legend>{title}</legend><div>
    {Object.entries(options).map(([k, v]) => <label key={k}>
      <input name={name} value={k} type="radio" required defaultChecked={k === current} />
      <span>{v}</span></label>)}
  </div></fieldset>;
}

type Editor = Signed & {
  data: { city: string; kennel: string; pet: string; breeds: string; kind: string; kennelBreeds?: KennelBreeds[]; unassignedBreeds?: string };
  kinds: Labels; pets: Labels; fixed?: string; correction?: string; editing: boolean;
  error?: string; name: string; phone: string; lockedName: boolean; verifiedPhone: boolean; anonymous: boolean;
  email: EmailFieldProps; question: string; consent?: Consent; submitLabel: string;
};

function ApplicationForm({ data, kinds, pets, fixed, token, correction, editing, error, name, phone, lockedName,
  verifiedPhone, anonymous, email, question, consent, submitLabel }: Editor) {
  return <form className="panel" method="post" action="/application" autoComplete="off">
    <Token value={token} />
    {error && <p role="alert">{error}</p>}
    {correction && <input type="hidden" name="correction" value={correction} />}
    {fixed ? <>{!editing && <p>Роль · {kinds[fixed]}</p>}<input type="hidden" name="kind" value={fixed} /></> :
      <Choice name="kind" title="Кто вы?" options={kinds} current={data.kind} />}
    {consent && (!editing || !lockedName) && <label>Имя и фамилия
      <input type="text" {...lockedName ? { readOnly: true } : { name: 'name', required: true, autoComplete: 'name' }}
        defaultValue={name} maxLength={120} /></label>}
    {consent && !editing && <label>{verifiedPhone ? 'Телефон подтверждён' : 'Телефон'}
      <input type="tel" {...anonymous && !verifiedPhone ? {
        name: 'phone', 'data-phone': 'number', inputMode: 'tel', placeholder: '+7 (999) 000-00-00', autoComplete: 'tel', required: true
      } : { readOnly: true }} defaultValue={phone} /></label>}
    {anonymous && <label>Пароль для входа
      <input type="password" name="password" autoComplete="new-password" minLength={8} maxLength={72} required={!verifiedPhone} />
      <small>{verifiedPhone ? 'Необязательно. Можно входить по СМС.' : 'От 8 символов. После регистрации вы сможете войти по телефону и паролю.'}</small>
    </label>}
    <div className="cab-picker">
      <label id="city-label" htmlFor="application-city">Город</label>
      <div data-application-picker=""><ApplicationPicker name="city" initial={data.city || ''} entries={[]} /></div>
    </div>
    <Choice name="pet" title="Питомцы" options={pets} current={data.pet} />
    <KennelNames field={fixed === 'owner' ? 'owner' : 'kennel'} initial={data.kennel}
      breeds={data.breeds || ''} kennelBreeds={data.kennelBreeds} unassignedBreeds={data.unassignedBreeds} />
    <EmailField {...email} />
    {consent && <>
      <label>Комментарий <small>Необязательно</small><textarea name="question" rows={2} maxLength={500} defaultValue={question} /></label>
      <ClubConsent {...consent} />
    </>}
    <div className="actions"><button name="action" value="submit">{submitLabel}</button></div>
  </form>;
}

export function applicationPage({ token, paths, row, sessionOnly, live, correcting, needsSms, editor }: Page & {
  row?: Profile; sessionOnly: boolean; live: boolean; correcting: boolean; needsSms: boolean; editor?: Editor;
}) {
  return renderToStaticMarkup(<div className="cab-application">
    <h1>{row ? 'Моя заявка' : 'Вступление в клуб'}</h1>
    {sessionOnly && <p>Черновик доступен до выхода из кабинета. Анкета не отправляется менеджеру.</p>}
    {correcting && row && <p role="status" className="ll-hint">{live ? 'Нужно уточнение' : 'Отклонена'} · {row.reviewer}. {row.comment} Исправьте анкету и отправьте её повторно.</p>}
    {row && !correcting ? <section className="panel">
      <ApplicationDetails row={row} paths={paths} sessionOnly={sessionOnly} live={live} />
      {!sessionOnly && !live && row.status === 'pending' && <p>Решение появится на этой странице.</p>}
      {!live && <form method="post" action="/application"><Token value={token} /><div className="actions">
        <button className="quiet" name="action" value="reset">Сбросить и заполнить заново</button></div></form>}
    </section> : needsSms ? <>
      <p>Заполните анкету и подтвердите телефон кодом из СМС. Каталог и покупки откроются после активации аккаунта главным менеджером.</p>
      {editor?.anonymous && <p>Уже есть кабинет? <a href="/login">Войти</a></p>}
    </> : <p>Укажите город, вид питомца и породу.</p>}
    {editor && (editor.editing ? <details className="panel cab-edit" open={!!editor.error}>
      <summary>Изменить анкету или оставить комментарий</summary><ApplicationForm {...editor} />
    </details> : <ApplicationForm {...editor} />)}
  </div>);
}

export function applicationNotice({ error }: { error?: string }) {
  return renderToStaticMarkup(<section className="panel cab-application">
    {error ? <><p role="alert">{error}</p><a href="/application">Вернуться к анкете</a></> :
      <><h1>Вход в клуб</h1>
        <p>Если у вас уже есть кабинет, войдите с прежним паролем и проверьте статус анкеты.</p>
        <a href="/login">К странице входа</a></>}
  </section>);
}

export function breedReview({ token, path, entries }: Signed & {
  path: string; entries: { id: string; name: string; pet: 'cat' | 'dog' | null }[];
}) {
  return renderToStaticMarkup(<div className="ll-dash cab-breed-review">
    <a href="/account">← Мой кабинет</a>
    <h1>Новые породы</h1>
    {!entries.length ? <p role="status">Нет пород на проверке.</p> : <>
      <p>Проверьте название и вид животного. После одобрения порода появится в подсказках для всех.
        При отказе название останется у клиента.</p>
      {entries.map(({ id, name, pet }) => <form key={id} className="panel" aria-label={name} method="post" action={path}>
        <Token value={token} /><input type="hidden" name="id" value={id} />
        <h2>{name}</h2>
        <label>Вид животного
          <select name="pet" required defaultValue={pet ?? ''}>
            <option value="" disabled>Выберите вид</option>
            <option value="cat">Кошки</option><option value="dog">Собаки</option>
          </select>
        </label>
        <div className="actions">
          <button name="action" value="approve">Добавить в справочник</button>
          <button className="quiet" name="action" value="reject" formNoValidate>Отклонить</button>
        </div>
      </form>)}
    </>}
  </div>);
}
