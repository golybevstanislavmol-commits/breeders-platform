import { profilePages } from '../profilePages.mts';
import type { ReactNode } from 'react';

// Only these display fields cross into the renderer. Passwords, codes,
// identities and full challenge/session objects never belong in the props.
type LoginProps = {
  view: 'login'; fixedLogin?: string; retry?: string; training?: boolean; error: boolean;
  role?: string; roleTitle?: string; catalogKind?: string; resume?: string; staff: boolean;
  intake: boolean; smsAccess: boolean;
};
type SignedForm = { token: string; error?: string };
type Review = {
  id: string; phone: string; requested: string;
  candidate?: { name: string; orders: number };
};
export type AccessProps = LoginProps | SignedForm & (
  { view: 'entry'; phone?: string } |
  { view: 'review'; requested: boolean } |
  { view: 'reviews'; rows: Review[] } |
  { view: 'password'; recent: boolean } |
  { view: 'challenge'; challenge: string; ending: string; expires: string; resend: string;
    signin: boolean; signedIn: boolean }
);

const destinations = new Map([
  ['/application?kind=owner', 'Приглашение в ЛигаЛап · Войдите, чтобы открыть анкету владельца питомца. Если у вас уже есть роль, откроется ваш кабинет.'],
  ['/favorites', 'Избранное'], ['/clients', 'Клиенты'], [profilePages.details, 'Настройки профиля'],
  [profilePages.addresses, 'Мои адреса'], [profilePages.notifications, 'Уведомления'],
  ['/preview', 'Выбор кабинета'], ['/admin/staff', 'Сотрудники'],
  ['/admin/catalog-filters', 'Фильтры и характеристики каталога'], ['/admin/discounts', 'Скидки на товары'],
  ['/history/review', 'Связать заказы с клиентами'], ['/history/report', 'Продажи по менеджерам']
]);

function Login({ screen, icon }: { screen: LoginProps; icon: ReactNode }) {
  const { fixedLogin, retry, training, error, role, roleTitle, catalogKind, resume, staff, intake, smsAccess } = screen;
  const live = training === false;
  const admin = role === 'admin';
  const phoneOnly = admin || training;
  const destination = resume && (/^\/admin\/(delivery|checkout)/.test(resume)
    ? 'Логистика · Зоны, тарифы, рейсы и самовывоз' : destinations.get(resume));
  const label = fixedLogin ? 'Логин' : phoneOnly ? 'Телефон администратора' :
    staff ? 'Телефон или логин сотрудника' : 'Телефон или логин';
  const description = staff ? 'Введите логин сотрудника или привязанный телефон и пароль.' :
    live ? fixedLogin ? 'Введите пароль кабинета.' :
    'Введите номер телефона и действующий пароль или логин и пароль кабинета.' :
    training ? 'Введите телефон и пароль администратора.' : 'Войдите для сверки заказов сайта и 1С.';
  return <section className="panel login">
    <div className="ll-bubble">{icon}</div>
    <h1>{live ? admin ? 'Вход администратора' : 'Вход в ЛигаЛап' : 'Закрытый доступ'}</h1>
    {role && <p className="catalog-destination">Кабинет · {roleTitle}</p>}
    {destination && <p className="catalog-destination">{destination}</p>}
    {resume === '/admin/discounts' && <p>Управление скидками доступно администратору и главному менеджеру.</p>}
    {resume === '/history/report' && <p>Отчёт доступен только главному менеджеру и администратору.</p>}
    {catalogKind && <p className="catalog-destination">{catalogKind === 'manager' ? 'Заказ менеджера' :
      catalogKind === 'auto' ? 'Каталог' : 'Каталог · ' + (catalogKind === 'owner' ? 'Владелец' : 'Заводчик')}</p>}
    {training && <span className="data-mode tag warn" data-mode="training">Данные для ознакомления</span>}
    <p>{description}</p>
    <form method="post" action="/login">
      {resume && <input type="hidden" name="resume" value={resume} />}
      {role && <input type="hidden" name="role" value={role} />}
      {catalogKind && <input type="hidden" name="catalog" value={catalogKind} />}
      <label>{label}{fixedLogin ?
        <input type="text" name="phone" defaultValue={fixedLogin} readOnly autoComplete="username" required /> :
        <input type={phoneOnly ? 'tel' : 'text'} name="phone" data-phone={phoneOnly ? 'number' : 'login'}
          inputMode={phoneOnly ? 'tel' : undefined} placeholder={phoneOnly ? '+7 (999) 000-00-00' : undefined}
          defaultValue={retry} autoComplete="username" autoCapitalize="none" spellCheck={false} required />}
      </label>
      <label>Пароль<input type="password" name="password" required autoComplete="current-password" autoFocus={!!retry} /></label>
      {error && <p role="alert">Войти не удалось. Проверьте логин, пароль и выбранный кабинет.</p>}
      <button {...live && !catalogKind && !resume && { name: 'start', value: 'account' }}>Войти</button>
    </form>
    {smsAccess && !staff && !admin && <div className="cab-sms-entry">
      <strong>Уже покупали или забыли пароль?</strong><a className="quiet" href="/access">Получить доступ по СМС</a>
    </div>}
    {intake && !staff && !admin && <a className="switch-roles" href="/application">Подать заявку на вступление в клуб</a>}
  </section>;
}

export function Token({ value }: { value: string }) {
  return <input type="hidden" name="token" value={value} />;
}

function Challenge({ screen }: { screen: Extract<AccessProps, { view: 'challenge' }> }) {
  const { token, challenge, error, signin, signedIn, ending, expires, resend } = screen;
  const path = signin ? signedIn ? '/password' : '/access' : '/application';
  const fields = <><Token value={token} /><input type="hidden" name="challenge" value={challenge} /></>;
  return <div className="cab-application cab-sms">
    <h1>{signin ? 'Код из СМС' : 'Подтвердите телефон'}</h1>
    <section className="panel">
      <p>Отправили СМС на номер <strong>+7 ••• ••• {ending}</strong>.</p>
      <form method="post" action={path}>{fields}
        {error && <p role="alert" id="sms-error">{error}</p>}
        <label>Код из СМС
          <input type="text" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}"
            maxLength={6} required placeholder="6 цифр" aria-describedby={error ? 'sms-error sms-hint' : 'sms-hint'} />
        </label>
        <small id="sms-hint">Код действует до {expires} МСК. Никому его не сообщайте.</small>
        <button name="action" value="verifySms">{signin && !signedIn ? 'Войти' : 'Подтвердить телефон'}</button>
      </form>
      <form method="post" action={path}>{fields}
        <small>Повторная отправка доступна с {resend} МСК.</small>
        <button className="quiet" name="action" value="resendSms">Отправить код ещё раз</button>
        <button className="quiet" name="action" value="cancelSms">
          {signedIn ? signin ? 'Отмена' : 'Вернуться к анкете' : 'Изменить номер'}
        </button>
      </form>
    </section>
  </div>;
}

function Requests({ token, rows }: { token: string; rows: Review[] }) {
  return <div className="cab-application">
    <a href="/account">В кабинет</a><h1>Помощь со входом</h1>
    {rows.length === 0 ? <p>Новых обращений нет.</p> : <>
      <p>Сверьте данные с клиентом. Закрытие обращения не открывает доступ к заказам.</p>
      <a href="/history/review">Проверить привязки заказов</a>
    </>}
    {rows.map(row => <section key={row.id} className="panel">
      <h2><a href={'tel:' + row.phone}>{row.phone}</a></h2>
      <p>Просит связаться · {row.requested}</p>
      {row.candidate && <form method="post" action="/access/reviews"><Token value={token} />
        <p>{row.candidate.name || 'Клиент'} · Заказов с подтверждённой покупкой — {row.candidate.orders}</p>
        <label>Уточните роль у клиента<select name="kind" required>
          <option value="">Выберите роль</option>
          <option value="owner">Владелец питомца</option><option value="breeder">Заводчик</option>
        </select></label>
        <small>При следующем входе по СМС клиент увидит свои заказы без заполнения анкеты.</small>
        <button name="approve" value={row.id}>Подтвердить роль и открыть доступ</button>
      </form>}
      <form method="post" action="/access/reviews"><Token value={token} />
        <div className="actions"><button className="quiet" name="close" value={row.id}>Закрыть обращение</button></div>
      </form>
    </section>)}
  </div>;
}

export function Access({ screen, icon }: { screen: AccessProps; icon: ReactNode }) {
  if (screen.view === 'login') return <Login screen={screen} icon={icon} />;
  if (screen.view === 'challenge') return <Challenge screen={screen} />;
  if (screen.view === 'reviews') return <Requests token={screen.token} rows={screen.rows} />;
  const alert = screen.error && <p role="alert">{screen.error}</p>;
  const csrf = <Token value={screen.token} />;
  const send = <button name="action" value="sendSms">Получить код</button>;
  return <section className="panel login">
    {screen.view === 'entry' && <>
      <div className="ll-bubble">{icon}</div><h1>Вход по СМС</h1>
      <p>Укажите основной номер, на который оформляли заказы или подавали анкету.</p>
      {alert}
      <form method="post" action="/access">{csrf}
        <label>Телефон<input type="tel" name="phone" data-phone="number" autoComplete="tel" placeholder="+7 (999) 000-00-00"
          maxLength={30} inputMode="tel" required defaultValue={screen.phone || ''} /></label>
        {send}
      </form><a className="switch-roles" href="/login">Войти с паролем</a>
    </>}
    {screen.view === 'review' && <>
      {screen.requested ? <><h1>Запрос принят</h1><p>Сотрудник свяжется с вами по подтверждённому номеру.</p></> :
        <><h1>Нужно уточнение</h1><p>Номер подтверждён. Чтобы открыть историю заказов, нужно уточнить данные у менеджера.</p>
          {alert}<form action="/access" method="post">{csrf}
            <button name="action" value="review">Попросить связаться со мной</button>
          </form>
        </>}
      <a className="switch-roles" href="/login">Ко входу</a>
    </>}
    {screen.view === 'password' && <>
      <h1>Пароль для входа</h1>
      {alert}
      <form method="post" action="/password">{csrf}
        {screen.recent ? <>
          <p>После сохранения завершим вход на других устройствах. Здесь вы останетесь в кабинете.</p>
          <label>Новый пароль<input type="password" name="password" autoComplete="new-password" required minLength={8} maxLength={72} /></label>
          <small>Не менее 8 символов. Вход по СМС останется доступен.</small>
          <button name="action" value="save">Сохранить пароль</button>
        </> : <><p>Для изменения пароля подтвердите основной телефон по СМС.</p>{send}</>}
      </form><a className="switch-roles" href="/account">В кабинет</a>
    </>}
  </section>;
}
