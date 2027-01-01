import type { ReactNode } from 'react';
import type { Site } from './KennelShared';

const MSG_ICONS: Record<string, ReactNode> = {
  wa: (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2c-1.5 0-3-.4-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.2.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5c-.2 0-.4.1-.6.3-.2.2-.8.8-.8 2s.8 2.3 1 2.5c.1.2 1.7 2.6 4.1 3.6 1.5.7 2.1.7 2.9.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.1-1.2l-.4-.3z"
      />
    </svg>
  ),
  tg: (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path
        fill="currentColor"
        d="M21.9 4.3 18.7 19.4c-.2 1-.9 1.3-1.7.8l-4.8-3.5-2.3 2.2c-.3.3-.5.5-1 .5l.3-4.9 8.9-8c.4-.3-.1-.5-.6-.2L6.5 13.2 1.8 11.7c-1-.3-1-1 .2-1.5L20.5 3c.9-.3 1.6.2 1.4 1.3z"
      />
    </svg>
  ),
  max: (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 2.5c-5.5 0-9.5 3.9-9.5 9 0 2.4.9 4.5 2.4 6.1L4 21.5l4.2-1.4c1.2.5 2.5.8 3.8.8 5.5 0 9.5-3.9 9.5-9s-4-9.4-9.5-9.4zM8 15.3V8.6h1.4l2.6 3.4 2.6-3.4H16v6.7h-1.7v-4l-2.3 3-2.3-3v4H8z"
      />
    </svg>
  ),
  mail: (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" d="M3 6h18v12H3zM3 7l9 6 9-6" />
    </svg>
  )
};
// Кнопки «Написать»: WhatsApp (с готовым текстом), Telegram, MAX, почта.

export function messengers(s: Site, text = '') {
  const tg = s.social_tg && (/^https?:/.test(s.social_tg) ? s.social_tg : `https://t.me/${s.social_tg}`);
  const wa = s.whatsapp && `https://wa.me/${s.whatsapp.replace(/\D/g, '')}${text ? '?text=' + encodeURIComponent(text) : ''}`;
  const mail = s.email && `mailto:${s.email}${text ? '?subject=' + encodeURIComponent(text) : ''}`;
  return [
    wa && { k: 'wa', label: 'WhatsApp', href: wa },
    tg && { k: 'tg', label: 'Telegram', href: tg },
    s.max_link && { k: 'max', label: 'MAX', href: s.max_link },
    mail && { k: 'mail', label: 'Почта', href: mail }
  ].filter((m) => !!m);
}

export function msgButtons(s: Site, text: string, { title }: { title?: string } = {}) {
  const list = messengers(s, text);
  if (!list.length) return '';
  return (
    <div className="k-msg">
      {title ? <span className="k-msg-t">{title}</span> : ''}
      {list.map((m) => (
        <a key={m.k} className={`k-msg-b ${m.k}`} href={m.href} target={m.k === 'mail' ? undefined : '_blank'} rel="noopener">
          {MSG_ICONS[m.k]}
          <span>{m.label}</span>
        </a>
      ))}
    </div>
  );
}

export function contacts(s: Site) {
  const vk = s.social_vk && (/^https?:/.test(s.social_vk) ? s.social_vk : `https://vk.com/${s.social_vk}`);
  const ig = s.social_inst && (/^https?:/.test(s.social_inst) ? s.social_inst : `https://instagram.com/${s.social_inst}`);
  const list = [
    s.phone && (
      <a key="phone" href={`tel:${s.phone}`}>
        <span>Телефон</span>
        {s.phone}
      </a>
    ),
    s.email && (
      <div key="email" className="k-copy">
        <a href={`mailto:${s.email}`}>
          <span>Почта</span>
          {s.email}
        </a>
        <button type="button" data-copy={s.email}>
          Копировать
        </button>
      </div>
    ),
    vk && (
      <a key="vk" href={vk} target="_blank" rel="noopener">
        <span>ВКонтакте</span>
        {s.social_vk}
      </a>
    ),
    ig && (
      <a key="ig" href={ig} target="_blank" rel="noopener">
        <span>Instagram*</span>
        {s.social_inst}
      </a>
    ),
    s.website && (
      <a key="website" href={s.website} target="_blank" rel="noopener">
        <span>Сайт</span>
        {s.website.replace(/^https?:\/\//, '')}
      </a>
    )
  ].filter(Boolean);
  const msg = msgButtons(s, `Здравствуйте! Пишу с сайта питомника «${s.title}».`);
  return msg || list.length ? (
    <>
      {msg}
      {list.length ? <div className="k-contacts">{list}</div> : ''}
    </>
  ) : (
    ''
  );
}
