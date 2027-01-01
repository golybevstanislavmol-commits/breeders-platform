import type { Ref } from 'react';

export type QuantityFields = {
  min: string; max: string; step: string; label: string; less: string; more: string;
};
type Props = {
  row: QuantityFields; raw: string;
  live?: { input: Ref<HTMLInputElement>; adjust(delta: number): void; edit(text: string): void; blur(next: EventTarget | null): void };
};

// Before JS loads, +/- are ordinary POST actions. The client attaches the
// existing queue to exactly the same labelled, constrained number control.
export function ShopQuantity({ row, raw, live }: Props) {
  const value = raw ? Number(raw) : NaN;
  const type = live ? 'button' : 'submit';
  return <>
    <button type={type} name="action" value="less" aria-label={row.less}
      disabled={!(value > Number(row.min))} onClick={() => live?.adjust(-1)}>−</button>
    <input ref={live?.input} name="qty" type="number" min={row.min} max={row.max} step={row.step}
      inputMode="numeric" aria-label={row.label} required {...(live ? { value: raw } : { defaultValue: raw })}
      onInput={event => live?.edit(event.currentTarget.value)} onBlur={event => live?.blur(event.relatedTarget)} />
    <button type={type} name="action" value="more" aria-label={row.more}
      disabled={!(value < Number(row.max))} onClick={() => live?.adjust(1)}>+</button>
  </>;
}
