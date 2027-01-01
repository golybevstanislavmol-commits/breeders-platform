import { useLayoutEffect, useReducer, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { Icon, ProductInfo, type Product, type ProductContext } from './ProductInfo';

// deskForm owns the order. Keep its line identities for lots, drafts and submission.
type LineId = number | symbol;
export type Line = {
  p: Product | null;
  name?: string;
  qty: number;
  price?: number;
  customPrice?: string;
  previousPrice?: number;
  offerTotal?: number;
  offerGiftQty?: number;
};

type Form = {
  list: HTMLElement;
  cart: Map<LineId, Line>;
  focusId?: LineId;
  initialLines: Line[];
  savedOffer: unknown;
  pending: boolean;
  ctx: ProductContext;
  quantityLimit: (p: Product) => number;
  automaticPrice: (p: Product) => number;
  unitPrice: (line: Line) => number | null;
  renderCart: (id?: LineId) => void;
  totals: () => void;
  pickerOpen: HTMLElement;
};

type Row = { form: Form; id: LineId; line: Line };
const priceWarning = 'Укажите цену за упаковку больше нуля.';

// Both surfaces edit the same order line. Register the committed editor
// so the picker never has to simulate typing into another component.
type Controls = {
  price: string; unit: number | null; max: number;
  setPrice(value: string): void; adjust(delta: number): void; remove(): void;
};
const editors = new WeakMap<Line, Controls>();
export const editorFor = (line?: Line) => line && editors.get(line);

function removeLine(form: Form, id: LineId) {
  form.cart.delete(id);
  form.renderCart();
}

function Remove({ form, id, line }: Row) {
  const { p } = line;
  const title = p ? productTitle(p) : line.name || 'Товар из прошлого заказа';
  function remove() {
    removeLine(form, id);
    form.pickerOpen.focus();
  }
  return <button type="button" className="df-delete" aria-label={'Убрать из заказа ' + title} onClick={remove}>
    Убрать<Icon name="delete" />
  </button>;
}

function productTitle(p: Product) {
  return [p.name, p.pack, p.sku].filter(Boolean).join(' · ');
}

function OrderLine({ form, id, line }: Row) {
  const { p } = line;
  const { ctx, savedOffer, initialLines } = form;
  if (!p) return <div className="df-item df-unavailable">
    <div className="df-info">
      <b>{line.name || 'Товар из прошлого заказа'}</b>
      <small>Количество {line.qty}{line.price != null && ' · Ранее ' + ctx.money(+line.price) + ' за шт.'}</small>
      <small className="df-warning">Товар недоступен. Уберите его и при необходимости подберите замену.</small>
    </div>
    <Remove form={form} id={id} line={line} />
  </div>;
  if (savedOffer) {
    const original = initialLines.find(item => item.p?.id === id);
    const total = original?.offerTotal ?? line.qty * Math.round(p.price * 100) / 100;
    return <div className="df-row df-item">
      <ProductInfo ctx={ctx} product={p} inCart>
        <b className="df-fixed-price">{line.qty} шт. · {ctx.money(total)}
          {!!original?.offerGiftQty && ' · В подарок ' + original.offerGiftQty + ' шт.'}
        </b>
      </ProductInfo>
      <div hidden className="df-lot-block" id={'df-lot-' + p.id} />
    </div>;
  }
  return <Editor form={form} id={id} line={line} product={p} />;
}

function Editor({ form, id, line, product: p }: Row & { product: Product }) {
  const { ctx, pending } = form;
  const { money } = ctx;
  const qty = useRef<HTMLInputElement>(null);
  const price = useRef<HTMLInputElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState(false);
  const [, refresh] = useReducer((version: number) => version + 1, 0);
  const title = productTitle(p);
  const max = form.quantityLimit(p);
  const invalid = !Number.isInteger(line.qty) || line.qty < 1 || line.qty > max;
  const automatic = form.automaticPrice(p);
  const original = p.manualPrice ? '' : String(automatic).replace('.', ',');
  const unit = form.unitPrice(line);
  const amount = invalid || unit === null ? '—' : unit === 0 ? 'Подарок' : money(line.qty * Math.round(unit * 100) / 100);

  useLayoutEffect(() => {
    price.current?.setCustomValidity(unit === null ? priceWarning : '');
    const input = qty.current;
    if (input && (input.valueAsNumber || 0) !== line.qty) input.value = String(line.qty);
    editors.set(line, {
      price: line.customPrice ?? original, unit, max, setPrice, adjust, remove: () => removeLine(form, id)
    });
    return () => { editors.delete(line); };
  });

  function update() {
    if (qty.current) line.qty = qty.current.valueAsNumber || 0;
    flushSync(refresh);
    form.totals();
  }
  function adjust(delta: number) {
    if (qty.current) qty.current.value = String(Math.max(1, Math.min(max, line.qty + delta)));
    update();
  }
  function setPrice(value: string) {
    if (value === original) delete line.customPrice;
    else line.customPrice = value;
    update();
  }
  function start() {
    flushSync(() => setEditing(true));
    price.current?.focus();
    price.current?.select();
  }
  function finish() {
    if (!price.current?.reportValidity()) return;
    setEditing(false);
    toggle.current?.focus({ preventScroll: true });
  }
  function accept() {
    delete line.previousPrice;
    form.renderCart(id);
  }

  return <div className={'df-row df-item' + (editing ? ' dd-editing' : '')}>
    <Icon name="pack" />
    <ProductInfo ctx={ctx} product={p} inCart hideDiscount={line.customPrice != null}>
      {line.previousPrice == null && line.price != null && (
        p.manualPrice && line.price > 0 ?
          <small className="df-change-price">В прошлом заказе · {money(+line.price)} за шт. Укажите текущую цену.</small> :
          +line.price !== +p.price && <small className="df-change-price">Цена за шт. изменилась с {money(+line.price)} до {money(+p.price)}</small>
      )}
      <small className="df-warning" hidden={line.qty <= max}>Уменьшите количество до {max} шт. или удалите товар.</small>
    </ProductInfo>
    {line.previousPrice != null && <div className="df-check-price">
      <span id={'df-change-' + p.id}>Цена за шт. изменилась с {money(+line.previousPrice)} до {money(automatic)}. Согласуйте с клиентом.</span>
      <button type="button" className="df-link" onClick={accept} aria-describedby={'df-change-' + p.id}>Согласовано</button>
    </div>}
    <div className="df-pricing" hidden={pending}>
      <label>Цена за {p.pack || 'шт.'}, ₽
        <input ref={price} inputMode="decimal" autoComplete="off" required disabled={pending}
          aria-label={'Цена за шт., ₽ — ' + title} aria-invalid={unit === null}
          data-manual-label={unit ? money(unit) : undefined} value={line.customPrice ?? original} onFocus={() => setEditing(true)}
          onInput={event => setPrice(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') {
              event.preventDefault();
              finish();
            }
          }} />
      </label>
      <button type="button" className="df-link" hidden={!!p.manualPrice || line.customPrice == null}
        onClick={() => setPrice(original)}>Вернуть {money(automatic)}</button>
      <button type="button" className="dd-finish" title="Завершить изменение цены"
        aria-label="Завершить изменение цены" onClick={finish}>Готово</button>
      <small className="df-warning" hidden={unit !== null}>{priceWarning}</small>
    </div>
    <div className="df-controls">
      <button type="button" className="df-link" aria-label={'Уменьшить количество — ' + title}
        disabled={line.qty <= 1} onClick={() => adjust(-1)}>−</button>
      <input ref={qty} type="number" inputMode="numeric" min={1} max={max} required
        defaultValue={line.qty} aria-label={'Количество — ' + title} aria-invalid={invalid} onInput={update} />
      <button type="button" className="df-link" aria-label={'Увеличить количество — ' + title}
        disabled={line.qty >= max} onClick={() => adjust(1)}>+</button>
      <b className="df-line-total" hidden={pending} id={'df-amount-' + p.id} data-original={amount}>{amount}</b>
      <Remove form={form} id={id} line={line} />
      <button ref={toggle} type="button" className="dd-pencil" title="Изменить цену за упаковку"
        aria-label="Изменить цену за упаковку" onClick={start}><Icon name="pen" /></button>
    </div>
    {/* deskSeries fills this node after the commit. Reset it when moving to an unpriced request. */}
    <div key={pending ? 'request' : 'order'} className="df-lot-block" id={'df-lot-' + p.id} hidden />
  </div>;
}

const roots = new WeakMap<HTMLElement, Root>();

export function renderLines(form: Form) {
  const { list, cart, focusId } = form;
  let root = roots.get(list);
  if (!root) {
    root = createRoot(list);
    roots.set(list, root);
  }
  const lines = Array.from(cart);
  flushSync(() => root.render(lines.map(([id, line], index) =>
    <OrderLine key={typeof id === 'number' ? id : 'missing-' + index} form={form} id={id} line={line} />
  )));
  form.totals();
  if (focusId !== undefined) {
    const row = list.children[lines.findIndex(([id]) => id === focusId)];
    row?.querySelector<HTMLElement>('.df-check-price button, .df-controls input, .df-delete')?.focus();
  }
}
