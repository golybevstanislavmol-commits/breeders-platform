import { useLayoutEffect, useRef, useState } from 'react';
import type { Item, KennelBreeds } from '../applicationRules.mts';
import { ApplicationPicker, pickerId, type FieldName } from './ApplicationPicker';
import { enter } from './motion';

type Field = 'name' | 'kennel' | 'owner';
type Props = {
  field: Field; initial: string; breeds: string;
  kennelBreeds?: KennelBreeds[] | undefined; unassignedBreeds?: string | undefined;
};
const limit = 150;
const namesTooLong = `Сократите названия питомников до ${limit} символов в сумме.`;
const maxRows = 38;

export function KennelNames({ field, initial, breeds, kennelBreeds, unassignedBreeds }: Props) {
  const names = initial.split(';').map(name => name.trim()).filter(Boolean);
  const rows = (names.length ? names : ['']).map(name => ({
    name, breeds: kennelBreeds?.find(entry => entry.name === name)?.breeds ?? (!unassignedBreeds && names.length <= 1 ? breeds : '')
  }));
  return <>
    {unassignedBreeds && <p className="cab-kennel ll-hint">Укажите, к каким питомникам относятся породы из прежнего списка. {unassignedBreeds}</p>}
    <div data-kennel-names={field}>
      <KennelFields field={field} initial={rows} entries={[]} />
    </div>
  </>;
}

export function KennelFields({ field, initial, entries }: { field: Field; initial: KennelBreeds[]; entries: Item[] }) {
  const profile = field === 'name';
  const group = useRef<HTMLDivElement>(null);
  const nextId = useRef(initial.length);
  const focus = useRef<number | null>(null);
  const [ready, setReady] = useState(false);
  const [owner, setOwner] = useState(field === 'owner');
  const [rows, setRows] = useState(() => initial.map((row, id) => ({ ...row, id })));
  const size = rows.map(row => row.name.trim()).filter(Boolean).join('; ').length;
  const tooLong = size > limit;
  const full = rows.length >= maxRows || size + 4 > limit;
  const names = () => group.current!.querySelectorAll<HTMLInputElement>('.ll-name-row input');

  useLayoutEffect(() => {
    setReady(true);
    if (field === 'owner') return;
    // Keep edits made before hydration. Each picker adopts its own input.
    const inputs = names();
    setRows(values => values.map((row, i) => ({ ...row, name: inputs[i]!.value })));
    if (profile) return;
    const form = inputs[0]!.form!;
    const sync = () => setOwner(!!form.querySelector('[name="kind"][value="owner"]:checked'));
    sync();
    form.addEventListener('change', sync);
    return () => form.removeEventListener('change', sync);
  }, [field, profile]);

  useLayoutEffect(() => {
    const inputs = names();
    inputs[0]?.setCustomValidity(tooLong ? namesTooLong : '');
    if (focus.current === null) return;
    const target = inputs[focus.current];
    focus.current = null;
    target?.focus();
    if (target) enter(target.closest('.ll-kennel'));
  }, [rows, tooLong]);

  function add() {
    const empty = rows.findIndex(row => !row.name.trim());
    if (empty >= 0) {
      names()[empty]?.focus();
      return;
    }
    focus.current = rows.length;
    setRows([...rows, { id: nextId.current++, name: '', breeds: '' }]);
  }

  function remove(index: number) {
    focus.current = Math.min(index, rows.length - 2);
    setRows(rows.filter((_, i) => i !== index));
  }

  return <div className="ll-name-list" ref={group}>
    {rows.map(({ id, name, breeds }, index) => {
      const label = index ? 'Название питомника ' + (index + 1) : 'Название питомника';
      const breedField: FieldName = index ? `kennelBreeds${index}` : profile ? 'breed' : 'breeds';
      return <div key={id} className={index ? 'll-kennel cab-kennel' : 'll-kennel'}>
        {field !== 'owner' && <div className="ll-name-row cab-kennel">
          <label>{label}
            {!index && !profile && <small>Обязательно для заводчика</small>}
            <input id={!index && profile ? 'name' : undefined} name={index ? 'kennelExtra' + index : field}
              aria-label={label} autoComplete="off" placeholder={profile ? undefined : 'Северная звезда'}
              maxLength={80} required={!index && (profile || ready && !owner)}
              disabled={owner} value={name} onChange={event => {
                const text = event.currentTarget.value;
                setRows(rows.map(row => row.id === id ? { ...row, name: text } : row));
              }} />
          </label>
          {ready && rows.length > 1 && <button className="quiet ll-name-remove" type="button"
            aria-label={'Удалить название ' + (index + 1)} onClick={() => remove(index)}>×</button>}
        </div>}
        <div className="cab-picker" data-application-picker="">
          <label id={breedField + '-label'} htmlFor={pickerId(breedField)}>
            {index ? 'Породы питомника ' + (index + 1) : 'Породы'}
          </label>
          {!index && <small id="breeds-hint">Можно указать несколько пород. Новую породу сохраним у вас и отправим администратору на проверку.</small>}
          <ApplicationPicker name={breedField} initial={breeds} entries={entries}
            required={!profile && !index} disabled={owner && index > 0} />
        </div>
      </div>;
    })}
    {ready && !owner && <>
      {profile && rows.length > 1 && <small>В приглашениях для семей используем первое название.</small>}
      <div className="ll-name-actions">
        <button type="button" className="ll-name-add" onClick={add} disabled={full}>
          <span aria-hidden="true">+</span> Добавить название
        </button>
        {(full || rows.length > 1) && <small className={tooLong ? 'df-warning' : undefined}>
          Названия питомников · {size} из {limit} символов
        </small>}
      </div>
      {tooLong && <small role="alert">{namesTooLong}</small>}
    </>}
  </div>;
}
