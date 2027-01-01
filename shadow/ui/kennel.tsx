import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { copyText } from './clipboard';

function Copy({ button }: { button: HTMLButtonElement }) {
  const [copied, setCopied] = useState(false);
  const [label] = useState(() => button.dataset.label || 'Копировать');
  useLayoutEffect(() => {
    const box = button.closest('.link-box');
    const field = box?.querySelector('input');
    let timer = 0;
    const events = new AbortController();
    const { signal } = events;
    field?.addEventListener('click', () => field.select(), { signal });
    button.addEventListener('click', async () => {
      const value = field?.value || button.dataset.copy;
      if (!value) return;
      if (await copyText(value, field ?? undefined)) {
        if (signal.aborted) return;
        setCopied(true);
        clearTimeout(timer);
        timer = window.setTimeout(() => setCopied(false), 1800);
      } else if (!field) window.prompt('Скопируйте адрес:', value);
    }, { signal });
    return () => { events.abort(); clearTimeout(timer); };
  }, [button]);
  useLayoutEffect(() => { button.classList.toggle('ok', copied); }, [button, copied]);
  return createPortal(copied ? 'Скопировано' : label, button);
}

type Gallery = { opener: HTMLAnchorElement; photos: HTMLAnchorElement[]; position: number };
function GalleryViewer() {
  const [gallery, setGallery] = useState<Gallery>();
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = gallery?.opener;
  const move = (step: number) => setGallery(current => current && {
    ...current, position: (current.position + step + current.photos.length) % current.photos.length
  });
  useLayoutEffect(() => {
    function open(event: MouseEvent) {
      const link = event.target instanceof Element && event.target.closest<HTMLAnchorElement>('a[data-lb]');
      if (!link || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const group = link.closest('.k-gal,.k-photos,.k-kid-img') ?? document;
      const photos = Array.from(group.querySelectorAll<HTMLAnchorElement>('a[data-lb]'));
      event.preventDefault();
      setGallery({ photos, opener: link, position: photos.indexOf(link) });
    }
    document.addEventListener('click', open);
    return () => document.removeEventListener('click', open);
  }, []);
  useLayoutEffect(() => {
    const modal = dialog.current;
    if (!modal || !opener) return;
    modal.showModal();
    return () => { modal.close(); opener.focus({ preventScroll: true }); };
  }, [opener]);
  if (!gallery) return null;
  const { position, photos } = gallery;
  const photo = photos[position]!;
  return <dialog ref={dialog} className="k-lb" aria-label="Фотографии питомника"
    onCancel={() => setGallery(undefined)}
    onClick={event => { if (event.target === dialog.current) setGallery(undefined); }}
    onKeyDown={event => {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        move(event.key === 'ArrowLeft' ? -1 : 1);
      }
    }}>
    <button type="button" className="k-lb-x" aria-label="Закрыть" onClick={() => setGallery(undefined)}>✕</button>
    {photos.length > 1 && <button type="button" className="k-lb-p" aria-label="Назад" onClick={() => move(-1)}>‹</button>}
    <img key={position} className="ll-enter" src={photo.href} alt={photo.querySelector('img')?.alt || 'Фото ' + (position + 1)} />
    {photos.length > 1 && <button type="button" className="k-lb-n" aria-label="Далее" onClick={() => move(1)}>›</button>}
  </dialog>;
}

// The server supplies the allowed periods and default for each event type.
// Once the user chooses an interval (including "never"), keep their choice.
function CalendarRepeat() {
  useLayoutEffect(() => {
    const type = document.querySelector<HTMLSelectElement>('#evType');
    const repeat = document.querySelector<HTMLSelectElement>('#evRepeat');
    const custom = document.getElementById('evCustom');
    const days = custom?.querySelector('input');
    if (!type || !repeat || !custom || !days) return;
    let edited = repeat.value !== '0';
    const update = (event?: Event) => {
      if (event?.target === repeat) edited = true;
      if (!edited) repeat.value = type.selectedOptions[0]?.dataset.repeat || '0';
      const visible = repeat.value === 'custom';
      custom.hidden = !visible;
      days.required = visible;
      if (!visible) days.value = '';
      else if (event?.target === repeat) days.focus();
    };
    type.addEventListener('change', update);
    repeat.addEventListener('change', update);
    update();
    return () => {
      type.removeEventListener('change', update);
      repeat.removeEventListener('change', update);
    };
  }, []);
  return null;
}

function Kennel({ buttons, gallery }: { buttons: HTMLButtonElement[]; gallery: boolean }) {
  useLayoutEffect(() => {
    const events = new AbortController();
    const { signal } = events;
    document.addEventListener('change', event => {
      const select = event.target;
      if (!(select instanceof HTMLSelectElement) || !select.value || !select.form) return;
      if (select.matches('.ks-form select[name=kennel]') && select.value === 'new') location.assign('/app/site/new');
      else if (select.matches('.ks-form select[name=kennel], form[action$="/status"] select[name=status]'))
        select.form.requestSubmit();
    }, { signal });
    document.addEventListener('submit', event => {
      if (!(event.target instanceof HTMLFormElement)) return;
      const prompt = event.submitter?.dataset.confirm || event.target.dataset.confirm;
      if (prompt && !window.confirm(prompt)) event.preventDefault();
    }, { signal });
    return () => events.abort();
  }, []);
  return <>
    {gallery ? <GalleryViewer /> : <CalendarRepeat />}
    {buttons.map((button, index) => <Copy key={index} button={button} />)}
  </>;
}

const box = document.getElementById('lb');
const host = box ?? document.createElement('div');
if (!box) document.body.append(host);
host.hidden = false;
host.className = 'll-kennel-controls';
const buttons = [...document.querySelectorAll<HTMLButtonElement>('button[data-copy],.link-box button')];
for (const button of buttons) {
  button.dataset.label = button.textContent;
  button.replaceChildren();
}
flushSync(() => createRoot(host).render(<Kennel buttons={buttons} gallery={!!box} />));
