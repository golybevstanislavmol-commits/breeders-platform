import { createRef, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { merge, print, templates, type Lines } from '../../public/deskNotes.js';
import { enter } from './motion';

type NoteName = 'onec_comment' | 'onec_delivery';
type Saved = {
  method?: string; date?: string; slot?: string; number?: string;
  payment?: string; checkPayment?: boolean; review?: boolean;
};
type Order = {
  pickup: boolean; keep: boolean; dynamic: boolean; points: number;
  name?: string; phone?: string; address?: { city?: string; street?: string };
};
type NoteHandle = { update(next: Lines): void; reset(): void };
type NoteProps = {
  ref: Ref<NoteHandle>; name: NoteName; existing: boolean;
  value: string; rows: number; maxLength: number; wrap: string; label: string;
  buttonClass: string; buttonLabel: string; buttonText: string;
};

// The order form reads FormData in the same call stack as update(). Native
// values must already be current then, even during a batched React event.
function Note({ ref, name, existing, value, rows, maxLength, wrap, label,
  buttonClass, buttonLabel, buttonText }: NoteProps) {
  const area = useRef<HTMLTextAreaElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  const previous = useRef<Lines | undefined>(undefined);
  const manual = useRef(new Set<string>());
  const [initial, setInitial] = useState(value);
  const [changed, setChanged] = useState(false);

  function check() {
    const custom = !!previous.current && area.current!.value !== print(previous.current);
    if (!custom) manual.current.clear();
    setChanged(custom);
  }
  function restoreTemplate() {
    if (!previous.current) return;
    const field = area.current!;
    field.value = print(previous.current);
    field.dispatchEvent(new Event('input', {bubbles:true}));
    field.focus();
  }
  useLayoutEffect(() => { if (changed) enter(action.current); }, [changed]);
  useImperativeHandle(ref, () => ({
    update(next) {
      const field = area.current!;
      const text = previous.current ? merge(previous.current, next, field.value, manual.current)
        : existing || field.value ? field.value : print(next);
      if (field.value !== text) field.value = text;
      previous.current = next;
      check();
    },
    reset() {
      previous.current = undefined;
      area.current!.value = '';
      manual.current.clear();
      setInitial('');
      setChanged(false);
    }
  }), [existing]);

  return <>
    <label>{label}<textarea ref={area} name={name} rows={rows} maxLength={maxLength}
      wrap={wrap} defaultValue={initial} onInput={check}/></label>
    <button ref={action} type="button" className={buttonClass} data-refresh-note={name}
      aria-label={buttonLabel} hidden={!changed} onClick={restoreTemplate}>
      {buttonText}
    </button>
  </>;
}

function mount(form: HTMLFormElement, edit: HTMLInputElement | boolean) {
  const panel = form.querySelector<HTMLElement>('#df-notes');
  if (!panel) return;
  const saved: Saved = JSON.parse(panel.dataset.saved!);
  const box = panel.querySelector<HTMLFieldSetElement>('#df-delivery-note');
  const active = document.activeElement;
  const focus = active instanceof HTMLTextAreaElement && panel.contains(active)
    ? {name:active.name, start:active.selectionStart, end:active.selectionEnd, scroll:active.scrollTop}
    : null;
  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement | null;
  const val = (name: string) => field(name)?.value?.trim() || '';
  const comment = createRef<NoteHandle>();
  const delivery = createRef<NoteHandle>();
  function attach(name: NoteName, ref: Ref<NoteHandle>) {
    const source = panel!.querySelector<HTMLTextAreaElement>('textarea[name='+name+']')!;
    const host = source.closest<HTMLElement>('.df-note')!;
    const label = source.closest('label')!.firstChild!.textContent!;
    const restore = host.querySelector<HTMLButtonElement>('[data-refresh-note]')!;
    const existing = !!edit && (name === 'onec_comment' || saved.method === 'courier');
    createRoot(host).render(<Note ref={ref} name={name} existing={existing} label={label}
      value={source.value} rows={source.rows} maxLength={source.maxLength} wrap={source.wrap}
      buttonClass={restore.className} buttonLabel={restore.getAttribute('aria-label')!}
      buttonText={restore.textContent!}/>);
  }
  // Keep server hints and permissions. The first totals() may run immediately.
  flushSync(() => {
    attach('onec_comment', comment);
    if (box) attach('onec_delivery', delivery);
  });
  if (focus) {
    const area = form.elements.namedItem(focus.name) as HTMLTextAreaElement;
    area.focus({preventScroll:true});
    area.setSelectionRange(focus.start,focus.end);
    area.scrollTop = focus.scroll;
  }
  return {
    reset() {
      comment.current!.reset();
      delivery.current?.reset();
    },
    update({pickup, keep, dynamic, points, address, name, phone}: Order) {
      const point = form.querySelector<HTMLInputElement>('input[name=point]:checked')?.dataset;
      const payment = (form.elements.namedItem('payment') as HTMLSelectElement).selectedOptions[0];
      const data = templates({
        name, phone, other: !!field('who')?.checked, recipient: val('r_name'), recipientPhone: val('r_phone'),
        pickup, place: point?.place, hours: point?.hours, dynamic,
        city: address?.city ?? val('city'), street: address?.street ?? val('street'),
        flat: val('flat'), entrance: val('entrance'), floor: val('floor'), intercom: val('intercom'),
        date: val('date') || (keep ? saved.date : ''), slot: keep ? saved.slot : val('slot'),
        payment: payment?.value && (payment.dataset.paymentNote || payment.textContent || ''),
        onReceipt: payment?.dataset.receipt === '1',
        review: !!(saved.review || (saved.checkPayment && saved.payment !== payment?.value)),
        points, number: saved.number
      });
      comment.current!.update(data.order);
      if (box) {
        if (!pickup && box.hidden) enter(box);
        box.hidden = box.disabled = pickup;
        if (!pickup) delivery.current!.update(data.delivery);
      }
    }
  };
}

declare global { interface Window { deskNotes: typeof mount } }
Object.assign(window, {deskNotes: mount});
