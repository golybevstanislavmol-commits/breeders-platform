import { useLayoutEffect, useRef, useState } from 'react';
import { enter } from './motion';

type Field = 'name' | 'kennel';
type Row = { id: number; value: string };
const limit = 150;
const maxRows = 38;

export function KennelNames({ field, initial }: { field: Field; initial: string }) {
  return <div data-kennel-names="" className={field === 'kennel' ? 'cab-kennel' : undefined}>
    <KennelFields field={field} initial={initial} />
  </div>;
}

export function KennelFields({ field, initial }: { field: Field; initial: string }) {
  const profile = field === 'name';
  const group = useRef<HTMLDivElement>(null);
  const nextId = useRef(1);
  const focus = useRef<number | null>(null);
  const [ready, setReady] = useState(false);
  const [owner, setOwner] = useState(false);
  const [rows, setRows] = useState<Row[]>([{ id: 0, value: initial }]);
  const size = rows.map(row => row.value.trim()).filter(Boolean).join('; ').length;
  const tooLong = size > limit;
  const full = rows.length >= maxRows || size + 4 > limit;

  // Until hydration, one ordinary field accepts the existing semicolon list.
  // Adopt any text entered while the script was loading.
  useLayoutEffect(() => {
    const first = group.current!.querySelector('input')!;
    const values = first.value.split(';').map(value => value.trim()).filter(Boolean);
    if (values.length) {
      setRows(values.map((value, id) => ({ id, value })));
      nextId.current = values.length;
    }
    setReady(true);
    if (profile) return;
    const form = first.form!;
    const sync = () => setOwner(!!form.querySelector('[name="kind"][value="owner"]:checked'));
    sync();
    form.addEventListener('change', sync);
    return () => form.removeEventListener('change', sync);
  }, [profile]);

  useLayoutEffect(() => {
    const inputs = group.current!.querySelectorAll('input');
    inputs[0]!.setCustomValidity(tooLong ? 'Сократите список до 150 символов.' : '');
    if (focus.current === null) return;
    const target = inputs[focus.current];
    focus.current = null;
    target?.focus();
    if (target) enter(target.closest('.ll-name-row'));
  }, [rows, tooLong]);

  function add() {
    const empty = rows.findIndex(row => !row.value.trim());
    if (empty >= 0) {
      group.current!.querySelectorAll('input')[empty]?.focus();
      return;
    }
    focus.current = rows.length;
    setRows([...rows, { id: nextId.current++, value: '' }]);
  }

  function remove(index: number) {
    focus.current = Math.min(index, rows.length - 2);
    setRows(rows.filter((_, i) => i !== index));
  }

  return <div className="ll-name-list" ref={group}>
    {rows.map(({ id, value }, index) => {
      const label = index ? 'Название питомника ' + (index + 1) : 'Название питомника';
      return <div key={id} className="ll-name-row">
        <label>{label}
          {!index && !profile && <small>Обязательно для заводчика</small>}
          <input id={!index && profile ? 'name' : undefined} name={index ? 'kennelExtra' + index : field}
            aria-label={label} autoComplete="off" placeholder={profile ? undefined : 'Северная звезда'}
            maxLength={ready ? 80 : limit} required={!index && (profile || ready && !owner)}
            disabled={owner} value={value} onChange={event => {
              const text = event.currentTarget.value;
              setRows(rows.map(row => row.id === id ? { id, value: text } : row));
            }} />
        </label>
        {rows.length > 1 && <button className="quiet ll-name-remove" type="button"
          aria-label={'Удалить название ' + (index + 1)} onClick={() => remove(index)}>×</button>}
      </div>;
    })}
    {!ready && <small>Несколько названий можно указать через точку с запятой.</small>}
    {ready && <>
      {profile && rows.length > 1 && <small>В приглашениях для семей используем первое название.</small>}
      <div className="ll-name-actions">
        <button type="button" className="ll-name-add" onClick={add} disabled={full}>
          <span aria-hidden="true">+</span> Добавить название
        </button>
        {(full || rows.length > 1) && <small className={tooLong ? 'df-warning' : undefined}>
          {size} из {limit}
        </small>}
      </div>
      {tooLong && <small role="alert">Сократите список до 150 символов.</small>}
    </>}
  </div>;
}
