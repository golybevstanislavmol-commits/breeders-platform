import './kennelNamesClient';
import { useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { copyText } from './clipboard';

type Invite = { text: string; url: string; label: string; summary: string; open: boolean };

function Invitation({ text, url, label, summary, open }: Invite) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const details = useRef<HTMLDetailsElement>(null);
  const preview = useRef<HTMLTextAreaElement>(null);
  const invitation = text + '\n' + url;
  async function share() {
    if (busy) return;
    setBusy(true);
    setNote('');
    try {
      if (navigator.share) {
        try {
          // Never share a record ID or a link to a private profile.
          await navigator.share({ text, url });
          return;
        } catch (error) {
          if (error instanceof Error && error.name === 'AbortError') return;
        }
      }
      if (await copyText(invitation)) {
        setNote('Приглашение скопировано. Вставьте его в сообщение семье.');
      } else {
        details.current!.open = true;
        preview.current!.focus();
        preview.current!.select();
        setNote('Скопируйте текст со ссылкой и отправьте его семье.');
      }
    } finally { setBusy(false); }
  }
  return <>
    <button type="button" data-invite="" aria-label={label} disabled={busy} onClick={share}>
      Поделиться приглашением
    </button>
    <details className="ll-invite" ref={details} open={open}>
      <summary>{summary}</summary>
      <textarea readOnly rows={5} value={invitation} ref={preview} aria-label="Текст приглашения со ссылкой" />
    </details>
    <small className="ll-invite-status" role="status">{note}</small>
  </>;
}

function Payment({ panel }: { panel: HTMLElement }) {
  const [note, setNote] = useState('');
  const expires = Number(panel.dataset.expiresAt);
  const [expired, setExpired] = useState(!(expires > Date.now()));
  useLayoutEffect(() => {
    if (expired) {
      panel.remove();
      return;
    }
    const check = () => {
      if (Date.now() < expires) return true;
      setExpired(true);
      return false;
    };
    const timer = window.setTimeout(check, Math.max(0, expires - Date.now()));
    const events = new AbortController();
    const { signal } = events;
    panel.querySelector('[data-tbank-open]')?.addEventListener('click', e => {
      if (!check()) e.preventDefault();
    }, { signal });
    // The SMS confirmation is inside the expiring panel. Guard even if
    // a suspended tab resumes before its timer has had a chance to fire.
    let sending = false;
    panel.addEventListener('submit', e => {
      if (!check() || sending) return e.preventDefault();
      sending = true;
      setNote('Отправляем СМС…');
    }, { signal });
    window.addEventListener('pageshow', () => {
      if (sending) setNote('');
      sending = false;
      check();
    }, { signal });
    const field = panel.querySelector<HTMLInputElement>('[data-tbank-url]');
    panel.querySelector('[data-tbank-copy]')?.addEventListener('click', async () => {
      if (!field || !check()) return;
      const copied = await copyText(field.value, field);
      if (!signal.aborted && check()) setNote(copied ? 'Ссылка скопирована.' : 'Ссылка выделена. Скопируйте её вручную.');
    }, { signal });
    document.addEventListener('visibilitychange', check, { signal });
    return () => { clearTimeout(timer); events.abort(); };
  }, [expired, expires, panel]);
  return expired ? 'Срок ссылки истёк. Проверьте статус платежа.' : note;
}

for (const button of document.querySelectorAll<HTMLButtonElement>('#records [data-invite]')) {
  const details = button.form?.querySelector<HTMLDetailsElement>('.ll-invite');
  const link = details?.querySelector<HTMLAnchorElement>('a');
  const text = details?.querySelector('p')?.textContent;
  if (!details || !text || !link || link.origin !== location.origin || link.pathname + link.search !== '/application?kind=owner') continue;
  const props = { text, url: link.href, label: button.ariaLabel || button.textContent,
    open: details.open, summary: details.querySelector('summary')!.textContent };
  const host = document.createElement('div');
  host.className = 'll-invite-controls';
  button.form?.querySelector('.ll-invite-status')?.remove();
  button.replaceWith(host);
  details.remove();
  flushSync(() => createRoot(host).render(<Invitation {...props} />));
}

const panel = document.querySelector<HTMLElement>('[data-tbank-link]');
const feedback = document.querySelector<HTMLElement>('[data-tbank-feedback]');
if (panel && feedback) {
  flushSync(() => createRoot(feedback).render(<Payment panel={panel} />));
}
