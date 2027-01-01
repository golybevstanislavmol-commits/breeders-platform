import { profilePages } from '../profilePages.mts';
import { useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';

// Keep HTTP navigation and the browser's native history. No prefetch of
// session-bound documents or POST actions. Only show a bar on slow loads.
function Workspace() {
  const [loading, setLoading] = useState(false);
  useLayoutEffect(() => {
    const lifetime = new AbortController();
    const { signal } = lifetime;
    // Fragments in older bookmarks never reach the HTTP router.
    if (location.pathname === profilePages.details && document.querySelector('[data-profile-details]')) {
      const follow = () => {
        if (location.hash === '#street') location.replace(profilePages.addresses);
        if (location.hash === '#notifications') location.replace(profilePages.notifications);
      };
      follow();
      window.addEventListener('hashchange', follow, { signal });
    }
    const nav = (window as Window & { navigation?: EventTarget }).navigation;
    let delay: number, timeout: number;
    function stop() {
      clearTimeout(delay);
      clearTimeout(timeout);
      setLoading(false);
    }
    function start(event: Event) {
      stop();
      delay = window.setTimeout(() => {
        if (!event.defaultPrevented) setLoading(true);
      }, 240);
      timeout = window.setTimeout(stop, 12000);
    }
    if (nav) {
      nav.addEventListener('navigate', event => {
        const action = event as Event & { destination?: { sameDocument: boolean }; downloadRequest?: string | null };
        if (!action.destination?.sameDocument && action.downloadRequest == null) start(event);
      }, { signal });
      nav.addEventListener('navigateerror', stop, { signal });
    } else {
      window.addEventListener('click', event => {
        if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        const a = event.target instanceof Element && event.target.closest<HTMLAnchorElement>('a[href]');
        if (a && !a.target && !a.download && a.origin === location.origin &&
            (a.pathname !== location.pathname || a.search !== location.search)) start(event);
      }, { signal });
      window.addEventListener('submit', start, { signal });
    }
    window.addEventListener('pageshow', stop, { signal });
    window.addEventListener('pagehide', stop, { signal });
    window.addEventListener('keydown', e => { if (e.key === 'Escape') stop(); }, { signal });
    return () => { lifetime.abort(); stop(); };
  }, []);

  // The order list consumes the term once and validates the session key.
  // Without storage or JS, retain the existing POST search fallback.
  useLayoutEffect(() => {
    const form = document.querySelector<HTMLFormElement>('.ll-find-order');
    if (!form?.dataset.key) return;
    const search = (event: SubmitEvent) => {
      if (event.defaultPrevented) return;
      try {
        const lookup = String(new FormData(form).get('q') ?? '');
        sessionStorage.setItem('ll-list-orders', JSON.stringify({ k: form.dataset.key, at: Date.now(), lookup }));
      } catch { return; }
      event.preventDefault();
      location.assign('/');
    };
    form.addEventListener('submit', search);
    return () => form.removeEventListener('submit', search);
  }, []);
  return loading ? <div className="ll-loading" role="progressbar" aria-label="Открываем страницу" /> : null;
}

const host = document.createElement('div');
host.id = 'll-workspace';
document.body.append(host);
flushSync(() => createRoot(host).render(<Workspace />));
