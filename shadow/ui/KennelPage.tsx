import { renderToStaticMarkup } from 'react-dom/server';
import { Token } from './Login';

type Context = { token: string; siteId?: number };
type Notice = { message?: { type: string; text: string }; prefilled: boolean };
type Consent = { version: string; proof: string };
type Recipient = { origin: string; title: string };

export function kennelFields({ token, siteId }: Context) {
  return renderToStaticMarkup(<>
    <Token value={token} />
    {siteId != null && <input type="hidden" name="kennelContext" value={siteId} />}
  </>);
}

export function kennelStyles() {
  return renderToStaticMarkup(<>
    <link rel="stylesheet" href="/v2Base.css" />
    <link rel="stylesheet" href="/style.css" />
    <link rel="stylesheet" href="/kennel-cabinet.css" />
  </>);
}

export function kennelNotice({ message, prefilled }: Notice) {
  return renderToStaticMarkup(<>
    {message && <p className="kennel-note" role={message.type === 'error' ? 'alert' : 'status'}>{message.text}</p>}
    {prefilled && <p className="kennel-note">Название подставлено из профиля. Его можно изменить для сайта.</p>}
  </>);
}

export function kennelPreviewOnly() {
  return renderToStaticMarkup(<p>Для этого кабинета доступен только предпросмотр.</p>);
}

export function kennelPolicy({ origin, footer }: { origin: string; footer?: boolean }) {
  const link = <a href={origin + '/privacy'} target="_blank" rel="noopener noreferrer"><u>Политика обработки персональных данных</u></a>;
  return renderToStaticMarkup(footer ? <p className="muted small">{link}</p> : link);
}

export function kennelConsentFields({ version, proof }: Consent) {
  return renderToStaticMarkup(<>
    <input type="hidden" name="consentVersion" value={version} />
    <input type="hidden" name="consentRecipient" value={proof} />
  </>);
}

export function kennelConsentText({ origin, title }: Recipient) {
  return renderToStaticMarkup(<>Даю <a href={origin + '/consent/kennel'} target="_blank" rel="noopener noreferrer">
    <u>согласие на обработку персональных данных</u></a> и передачу данных заявки владельцу питомника «{title}», чтобы он мог ответить мне.</>);
}
