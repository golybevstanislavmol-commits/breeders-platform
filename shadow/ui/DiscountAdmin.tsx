import { flagLabels, type Flag } from '../discountRules.mts';
import { renderToStaticMarkup } from 'react-dom/server';
import { Icon, type Icons } from './Icon';

type Request = { path: string; token: string; revision: number };
type Options = Record<string, string>;
type Draft = {
  id: string; name: string; percent: number | string; start: string; end: string;
  flag: Flag; enabled: boolean; roles: string[]; channels: string[]; choices: string;
};
type Campaign = {
  id: string; name: string; percent: number; period: string; scope: string; count: string;
  flag: Flag; status: string; tone: 'ready' | 'warn' | 'syncing'; action: 'enable' | 'stop' | null;
  history: { event: string; author: string; at: string; changes: string[] }[];
};
type EditorProps = {
  draft: Draft; roles: Options; channels: Options; picker: string; filters: string;
};
type Props = Request & {
  title: string; paths: Icons; available: boolean; error?: string; saved?: string;
} & (EditorProps | { groups: { title: string; campaigns: Campaign[] }[] });

function Fields({ token, revision, id }: Omit<Request, 'path'> & { id?: string }) {
  return <>
    <input type="hidden" name="token" value={token} />
    <input type="hidden" name="revision" value={revision} />
    {id !== undefined && <input type="hidden" name="id" value={id} />}
  </>;
}

function Scope({ title, options, selected }: { title: string; options: Options; selected: string[] }) {
  return <fieldset>
    <legend>{title}</legend>
    {Object.entries(options).map(([key, label]) => <label key={key} className="da-check">
      <input name={key} type="checkbox" value="1" defaultChecked={selected.includes(key)} />{label}
    </label>)}
  </fieldset>;
}

// The two dialogs come from the order desk's static templates. Keep its
// standalone filter form outside the campaign POST and all draft data in JSX.
function Editor({ path, token, revision, draft, roles, channels, picker, filters }: Request & EditorProps) {
  return <>
    <form id="da-editor" className="panel" action={path} method="post" autoComplete="off">
      <Fields token={token} revision={revision} id={draft.id} />
      <input type="hidden" name="items" data-choices={draft.choices} />
      <div className="heading"><h2>{draft.id ? 'Изменить скидку' : 'Новая скидка'}</h2><a href={path}>Отмена</a></div>
      <div className="da-fields">
        <label>Название скидки
          <input name="name" maxLength={100} defaultValue={draft.name} placeholder="Например, весенняя неделя"
            required aria-describedby="da-name-hint" />
          <small id="da-name-hint">Покупатель увидит это название на странице товара.</small>
        </label>
        <label>Скидка, %
          <input type="number" inputMode="numeric" name="percent" min={1} max={99} step={1}
            defaultValue={draft.percent} required />
        </label>
      </div>
      <fieldset className="da-flags">
        <legend>Ярлык в каталоге</legend>
        <div>
          {Object.entries(flagLabels).map(([value, label]) => <label key={value}>
            <input type="radio" name="flag" value={value} defaultChecked={draft.flag === value} />
            {value !== 'none' && <span aria-hidden="true" data-flag={value} />}
            {label}
          </label>)}
        </div>
      </fieldset>
      <div className="da-dates">
        <label>Начало, МСК<input type="datetime-local" name="start" defaultValue={draft.start} required /></label>
        <label>Окончание, МСК<input type="datetime-local" name="end" defaultValue={draft.end} required /></label>
      </div>
      <div className="da-dates">
        <Scope title="Кому" options={roles} selected={draft.roles} />
        <Scope title="Где" options={channels} selected={draft.channels} />
      </div>
      <div className="da-selection">
        <div className="heading">
          <h2 id="da-count" aria-live="polite" />
          <div className="df" dangerouslySetInnerHTML={{ __html: picker }} />
        </div>
        <p>Выберите нужные фасовки. Цену со скидкой округляем до копейки за единицу товара.</p>
        <div id="da-items" />
      </div>
      <label className="da-check">
        <input name="enabled" type="checkbox" value="1" defaultChecked={draft.enabled} />Включить в указанный период
      </label>
      <p id="da-error" role="alert" hidden tabIndex={-1} />
      <noscript><p role="alert">Включите JavaScript для подбора товаров и сохранения скидки.</p></noscript>
      <div className="actions"><button name="action" value="save" disabled>Сохранить скидку</button></div>
    </form>
    <div dangerouslySetInnerHTML={{ __html: filters }} />
  </>;
}

function Card({ campaign: c, token, revision, path }: Request & { campaign: Campaign }) {
  return <article className="panel da-card">
    <div className="heading">
      <h3>{c.name} <b data-flag={c.flag === 'none' ? undefined : c.flag}>−{c.percent}%</b></h3>
      <span className={'tag ' + c.tone}>{c.status}</span>
    </div>
    <p>{c.period}</p>
    <p>{c.scope}</p>
    <form className="actions" action={path} method="post">
      <Fields token={token} revision={revision} id={c.id} />
      <button className="quiet" name="action" value="edit">Изменить · {c.count}</button>
      {c.action && <button className={c.action === 'stop' ? 'quiet' : undefined} name="action" value={c.action}>
        {c.action === 'enable' ? 'Включить' : 'Остановить'}
      </button>}
    </form>
    <details>
      <summary>История изменений · {c.history.length}</summary>
      {c.history.map((event, i) => <section key={i}>
        <strong>{event.event}</strong> · {event.author} · {event.at} МСК
        <ul>{event.changes.map((change, j) => <li key={j}>{change}</li>)}</ul>
      </section>)}
    </details>
  </article>;
}

export function discountAdmin(props: Props) {
  const { title, paths, error, saved, available, path, token, revision } = props;
  return renderToStaticMarkup(<section className="da-admin">
    <div className="heading">
      <h1>{title}</h1>
      {'groups' in props && available && <form action={path} method="post">
        <Fields token={token} revision={revision} />
        <button name="action" value="new"><Icon paths={paths} name="plus" size={18} /> Создать скидку</button>
      </form>}
    </div>
    <p>Если на товар действуют несколько скидок, применяется наибольшая. Время московское.</p>
    {error && <p role="alert">{error}</p>}
    {saved && <p role="status">{saved}</p>}
    {!available && <p>Каталог обновляется. До завершения можно остановить действующие и запланированные скидки.</p>}
    {'draft' in props ? <Editor {...props} /> : props.groups.length ? props.groups.map(group =>
      <section className="da-group" key={group.title}>
        <h2>{group.title} · {group.campaigns.length}</h2>
        {group.campaigns.map(campaign =>
          <Card key={campaign.id} campaign={campaign} path={path} token={token} revision={revision} />)}
      </section>) : <p className="panel">Пока нет скидок. Создайте первую и выберите товары из каталога.</p>}
  </section>);
}
