import { profilePages } from '../profilePages.mts';
import { renderToStaticMarkup } from 'react-dom/server';
import type { KennelBreeds } from '../applicationRules.mts';
import { KennelNames } from './KennelNames';
import { Icon, type Icons } from './Icon';
import { EmailField, type EmailFieldProps } from './Legal';
import { Token } from './Login';
import { AddressBook, type Book } from './ShopScreen';

function ClubChoice({ kind, icon, title, description, paths }: {
  kind: string; icon: string; title: string; description: string; paths: Icons;
}) {
  return <button type="submit" name="kind" value={kind}>
    <span className="ll-tile"><Icon name={icon} size={21} paths={paths} /></span>
    <span><b>{title}</b><small>{description}</small></span><Icon name="chevron-right" size={18} paths={paths} />
  </button>;
}

export function clubPage({ token, submitted, paths }: { token: string; submitted: boolean; paths: Icons }) {
  return renderToStaticMarkup(<div className="ll-dash">
    <section className="ll-hero"><b>КЛУБ ЛИГАЛАП</b><h1>Всё для питомца<br />в одном месте</h1>
      <p>Клуб для заводчиков и владельцев кошек и собак</p>
      <img className="ll-cat" src="/brand/cat.svg" width={94} height={80} alt="" fetchPriority="low" /></section>
    {submitted ? <a className="ll-cta" href="/application">Моя заявка</a> : <>
      <h2>Для кого вы покупаете?</h2>
      <form className="ll-links" method="post" action="/club"><Token value={token} />
        <ClubChoice kind="breeder" icon="paw-print" title="Я заводчик" description="Заказываю для питомника" paths={paths} />
        <ClubChoice kind="owner" icon="heart" title="Я владелец" description="Покупаю для своего питомца" paths={paths} />
      </form><a className="ll-cta" href="/application">Вступить в клуб</a>
    </>}
  </div>);
}

type Entry = { id: string; title: string; day?: string; done: boolean };
type Details = {
  section: 'details'; owner: boolean; error?: string; name: string; breed: string;
  kennelBreeds?: KennelBreeds[]; unassignedBreeds?: string; legacyBreedNote?: string; entries: Entry[];
};
type Profile = { title: string; token: string; acting: boolean; paths: Icons } & (
  Details | { section: 'addresses'; addresses: Book } |
  { section: 'notifications'; revision: string; emailError?: string; email: EmailFieldProps }
);

function Invitation({ entry, kennel }: { entry: Entry; kennel: string }) {
  const sender = kennel ? 'Питомник «' + kennel + '» приглашает' : 'Приглашаем';
  return <>
    <button type="button" data-invite="" hidden aria-label={'Поделиться приглашением · ' + entry.title}>Поделиться приглашением</button>
    <details className="ll-invite"><summary>Текст приглашения</summary>
      <p>{sender} вас в клуб «ЛигаЛап»! Питомец — {entry.title}. Чтобы вступить в клуб, подайте заявку владельца питомца.</p>
      <a href="/application?kind=owner">Ссылка на заявку для семьи</a>
    </details>
    <small className="ll-invite-status" role="status" />
  </>;
}

function ProfileField({ label, name, value, optional }: { label: string; name: string; value?: string; optional?: boolean }) {
  return <label>{label}<input id={name} name={name} defaultValue={value} maxLength={80} required={!optional} /></label>;
}

function ProfileDetails({ owner, error, name, breed, kennelBreeds = [], unassignedBreeds = '', legacyBreedNote, entries, token }: Details & { token: string }) {
  return <>
    {error && <p role="alert">{error}</p>}
    <form className="panel" method="post" action={profilePages.details}><Token value={token} />
      {owner ? <>
        <ProfileField name="name" label="Кличка" value={name} />
        <ProfileField name="breed" label="Порода" value={breed} optional />
      </> : <KennelNames field="name" initial={name} breeds={breed} kennelBreeds={kennelBreeds}
        unassignedBreeds={unassignedBreeds} />}
      {!owner && legacyBreedNote && <small>Прежняя запись о породах · {legacyBreedNote}</small>}
      <button name="action" value="save">Сохранить</button>
    </form>
    <section id="records"><h2>{owner ? 'Календарь ухода' : 'Приглашённые семьи'}</h2>
      {owner ? <p>События видны в кабинете. Автоматических напоминаний по СМС и email нет.</p> :
        <p>Сохраните приглашение и поделитесь им с семьёй. ЛигаЛап не отправляет сообщения автоматически.</p>}
      {entries.map(entry => <form key={entry.id} className="ll-event" method="post" action="/profile#records">
        <Token value={token} /><input type="hidden" name="id" value={entry.id} />
        <div><b>{entry.title}</b>{owner && <small>{entry.day}{entry.done ? ' · Выполнено' : ''}</small>}</div>
        {owner && <button className="quiet" name="action" value="toggle">{entry.done ? 'Вернуть' : 'Готово'}</button>}
        <button className="quiet" name="action" value="remove">Удалить</button>
        {!owner && <Invitation entry={entry} kennel={name.split(';')[0]!.trim()} />}</form>)}
      <form className="panel" method="post" action="/profile#records"><Token value={token} />
        <ProfileField name="title" label={owner ? 'Событие' : 'Кличка питомца'} />
        {owner && <label>Дата<input name="day" type="date" required /></label>}
        <button name="action" value="add">{owner ? 'Добавить событие' : 'Сохранить приглашение'}</button>
      </form>
    </section>
  </>;
}

export function profileSettings(props: Profile) {
  const { title, token, acting, paths, section } = props;
  return renderToStaticMarkup(<div className="ll-dash ll-profile" data-profile-details={section === 'details' ? '' : undefined}>
    <a className="ll-profile-back" href="/account"><Icon paths={paths} name="arrow-left" size={18} />В кабинет</a>
    <h1>{title}</h1>
    {acting && <p className="ll-hint">Изменения профиля, избранного, корзины и черновики заказов сохраняются до выхода из этого кабинета. Клиент их не увидит.</p>}
    {props.section === 'addresses' ? <AddressBook {...props.addresses} /> :
      props.section === 'notifications' ? <section className="ll-notifications" id="notifications">
        <form className="panel" method="post" action={profilePages.notifications}><Token value={token} />
          <input type="hidden" name="revision" value={props.revision} />
          {props.emailError && <p role="alert">{props.emailError}</p>}
          <EmailField {...props.email} />
          <button name="action" value="notification-email">Сохранить email</button>
        </form>
      </section> : <ProfileDetails {...props} />}
  </div>);
}
