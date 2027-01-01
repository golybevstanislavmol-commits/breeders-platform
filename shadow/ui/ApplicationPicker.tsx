import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { breeds, key, limit, suggest, type Item, type Pet } from '../applicationRules.mts';

type Choice = { name: string; type?: Pet | undefined; custom?: boolean };
export type FieldName = 'city' | 'breeds' | 'breed' | `kennelBreeds${number}`;
type Field = { name: FieldName; initial: string; entries: Item[]; required?: boolean; disabled?: boolean };
export function pickerId(name: FieldName) {
  return name === 'breed' ? name : 'application-' + name;
}
function combine(chosen: string[], value: string) {
  return breeds([...chosen, value.trim()].filter(Boolean).join(', '));
}
// A few viewports of variable-height rows are enough to open and type
// immediately. Search and keyboard navigation always use the full directory.
const batch = 16;
const invalidBreeds = 'Укажите породы через запятую. От 2 до 80 символов в названии, до ' + limit + ' во всём списке.';

export function ApplicationPicker({ name, initial, entries, required = true, disabled = false }: Field) {
  const multiple = name !== 'city';
  const listId = name + '-options';
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const chips = useRef<HTMLDivElement>(null);
  const focusAfterRemoval = useRef<number | null>(null);
  const [ready, setReady] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [value, setValue] = useState(initial);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [shown, setShown] = useState(batch);
  const [pet, setPet] = useState('');
  const query = value.trim();
  const combined = multiple ? combine(chosen, query) : '';
  const options = useMemo<Choice[]>(() => {
    if (!ready) return [];
    // The directory and chosen names are already valid. Only check the
    // remaining space instead of re-parsing the whole list per option.
    const remaining = limit - (chosen.length ? chosen.join(', ').length + 2 : 0);
    const rows = suggest(entries, query, pet, chosen)
      .filter(item => !multiple || item.name.length <= remaining);
    if (multiple && query && breeds(query) && combined) {
      const search = key(query);
      if (!chosen.some(text => key(text) === search) && !rows.some(row => row.keys[0] === search))
        return [...rows, { name: query, custom: true }];
    }
    return rows;
  }, [entries, query, pet, chosen, multiple, combined, ready]);
  const visible = ready && open && options.length > 0;

  useLayoutEffect(() => {
    // Adopt text entered before the deferred script ran. Only turn a saved
    // list into chips when it has not already been edited in this document.
    const field = input.current!;
    const saved = multiple && field.value === initial && breeds(initial);
    if (saved) setChosen(saved.split(', '));
    setValue(saved ? '' : field.value);
    setOpen(document.activeElement === field);
    setReady(true);
    if (!multiple) return;
    const form = field.form!;
    function syncPet() {
      setPet(form.querySelector<HTMLInputElement>('[name=pet]:checked')?.value ?? '');
    }
    syncPet();
    form.addEventListener('change', syncPet);
    return () => form.removeEventListener('change', syncPet);
  }, [initial, multiple]);

  useLayoutEffect(() => {
    if (!multiple || !ready) return;
    const field = input.current!;
    const form = field.form!;
    field.setCustomValidity(combined || (!required && !query && !chosen.length) ? '' : invalidBreeds);
    // Include a last typed breed when the applicant submits without Enter.
    function serialize(event: FormDataEvent) {
      if (!field.disabled) event.formData.set(name, combine(chosen, field.value));
    }
    form.addEventListener('formdata', serialize);
    return () => form.removeEventListener('formdata', serialize);
  }, [chosen, combined, multiple, name, query, ready, required]);

  useLayoutEffect(() => {
    const position = focusAfterRemoval.current;
    if (position === null) return;
    focusAfterRemoval.current = null;
    (chips.current?.querySelectorAll('button')[position] ?? input.current)?.focus();
  }, [chosen]);

  useLayoutEffect(() => {
    if (!visible || !list.current) return;
    if (active < 0) list.current.scrollTop = 0;
    else list.current.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active, visible, options]);

  function close() { setOpen(false); setActive(-1); setShown(batch); }
  function select(text: string) {
    if (multiple) {
      const names = combine(chosen, text);
      if (!names) {
        input.current?.setCustomValidity(invalidBreeds);
        input.current?.reportValidity();
        return;
      }
      setChosen(names.split(', '));
      setValue('');
    } else setValue(text);
    input.current?.focus({ preventScroll: true });
    close();
  }
  function change(text: string, composing: boolean) {
    if (!composing && multiple && /[,;]/.test(text) && combine(chosen, text)) {
      select(text);
      return;
    }
    setValue(text);
    setShown(batch);
    setActive(-1);
    setOpen(!composing);
  }
  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') { close(); return; }
    if (event.key === 'Enter') {
      event.preventDefault();
      const option = visible && options[active];
      if (option) select(option.name);
      else if (multiple && query) select(query);
      else close();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    if (!options.length) return;
    setOpen(true);
    const next = event.key === 'ArrowDown' ? (active + 1) % options.length : active <= 0 ? options.length - 1 : active - 1;
    if (next >= shown) setShown(Math.min(options.length, next + batch));
    setActive(next);
  }

  return <>
    {ready && multiple && <div ref={chips} className="cab-breeds" aria-live="polite">
      {chosen.map((breed, i) => <button type="button" className="ll-enter" key={key(breed)} aria-label={'Удалить породу ' + breed}
        onClick={() => {
          focusAfterRemoval.current = i;
          setChosen(chosen.filter((_, index) => index !== i));
        }}>{breed}</button>)}
    </div>}
    <input ref={input} id={pickerId(name)} name={name} disabled={disabled} required={required && !chosen.length}
      minLength={multiple && ready ? undefined : 2} maxLength={multiple ? limit : 80}
      autoComplete="off" aria-describedby={multiple ? 'breeds-hint' : undefined}
      placeholder={multiple ? ready ? 'Начните вводить породу' : 'Бигль, корги' : 'Начните вводить город'}
      {...ready && { role: 'combobox', 'aria-controls': listId, 'aria-autocomplete': 'list', 'aria-expanded': visible }}
      aria-activedescendant={visible && active >= 0 ? listId + '-' + active : undefined}
      value={value} onChange={event => change(event.target.value,
        event.nativeEvent instanceof InputEvent && event.nativeEvent.isComposing)}
      onCompositionEnd={event => change(event.currentTarget.value, false)}
      onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onBlur={close} onKeyDown={navigate} />
    {ready && <ul ref={list} id={listId} className="cab-options ll-enter" role="listbox" aria-labelledby={name + '-label'}
      hidden={!visible} onMouseDown={event => event.preventDefault()}
      onScroll={({currentTarget: box}) => {
        if (visible && shown < options.length && box.scrollHeight - box.scrollTop <= 3 * box.clientHeight)
          setShown(shown + batch);
      }}>
      {visible && options.slice(0, shown).map((item, i) => <li key={item.name} id={listId + '-' + i}
        role="option" aria-setsize={options.length} aria-posinset={i + 1} aria-selected={active === i} className={item.custom ? 'cab-custom' : undefined}
        onClick={() => select(item.name)}>
        {item.custom ? 'Добавить «' + item.name + '»' : item.name}
        {item.type && (!pet || pet === 'both') && <small>{item.type === 'cat' ? 'Кошки' : 'Собаки'}</small>}
      </li>)}
    </ul>}
  </>;
}
