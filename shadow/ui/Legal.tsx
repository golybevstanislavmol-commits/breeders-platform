import { renderToStaticMarkup } from 'react-dom/server';
import { Icon, type Icons } from './Icon';

type Policy = { title: string; path: string };
export type Consent = { policy: Policy; clubPath: string; version: string };
export type EmailFieldProps = { text: string; limit: number };

export function EmailField({ text, limit }: EmailFieldProps) {
  return <label>Email для уведомлений <small>Необязательно</small>
    <input type="email" name="email" autoComplete="email" autoCapitalize="none" spellCheck={false}
      maxLength={limit} defaultValue={text} placeholder="name@example.ru" />
  </label>;
}

export function notificationField(props: EmailFieldProps) {
  return renderToStaticMarkup(<EmailField {...props} />);
}

function PolicyLink({ path, title }: Policy) {
  return <a className="ll-privacy-link" href={path} target="_blank" rel="noopener noreferrer">{title}</a>;
}

export function ClubConsent({ policy, clubPath, version }: Consent) {
  return <div className="ll-consent">
    <input type="hidden" name="consentVersion" value={version} />
    <label className="cab-consent"><input type="checkbox" required name="consent" value="yes" />
      <span>Даю <a href={clubPath} target="_blank" rel="noopener noreferrer">согласие на обработку персональных данных</a> для проверки телефона, рассмотрения заявки и связи со мной.</span>
    </label>
    <PolicyLink {...policy} />
  </div>;
}

export function privacyLink({ policy, footer }: { policy: Policy; footer: boolean }) {
  const link = <PolicyLink {...policy} />;
  return renderToStaticMarkup(footer ? <footer className="wrap ll-privacy-footer">{link}</footer> : link);
}

type LegalPage = {
  paths: Icons; edition: string; current: string;
  doc: { title: string; intro: string; sections: [string, string, ...string[]][] };
  operator: { name: string; inn: string; ogrn: string; address: string; email: string };
  nav: { key: string; path: string; title: string }[];
};
export function legalPage({ current, doc, nav, operator, edition, paths }: LegalPage) {
  return renderToStaticMarkup(<div className="ll-legal">
    <div className="ll-legal-top">
      <div className="ll-legal-meta"><Icon paths={paths} name="shield-check" size={20} /> Персональные данные <span>Редакция от {edition}</span></div>
      <h1>{doc.title}</h1>
      <p>{doc.intro}</p>
      {current === 'policy' && <p>Оператор — <a href="#operator">{operator.name}</a></p>}
      {current === 'rights' && <p><a href="#operator">Куда отправить заявление</a></p>}
    </div>
    <nav className="ll-legal-tabs" aria-label="Документы">{nav.map(({ key, title, path }) => key === current
      ? <span key={key} aria-current="page">{title}</span>
      : <a key={key} href={path}>{title}</a>)}</nav>
    <aside aria-label="Содержание"><strong>На этой странице</strong>
      {doc.sections.map(([id, title]) => <a key={id} href={'#' + id}>{title}</a>)}
      <a href="#operator">Реквизиты и контакты</a>
    </aside>
    <article>
      {doc.sections.map(([id, title, ...paragraphs]) => <section key={id} id={id}><h2>{title}</h2>
        {paragraphs.map((p, i) => p.startsWith('«Я,') ? <blockquote key={i}>{p}</blockquote> : <p key={i}>{p}</p>)}
      </section>)}
      <section id="operator" className="ll-operator">
        <h2>Оператор персональных данных</h2>
        <p><strong>{operator.name}</strong></p>
        <p>ИНН {operator.inn} · ОГРН {operator.ogrn}</p>
        <p>{operator.address}</p>
        <p>Для вопросов об обработке данных <a href={'mailto:' + operator.email}>{operator.email}</a></p>
      </section>
      <a className="ll-up" href="#content">В начало страницы ↑</a>
    </article>
  </div>);
}
