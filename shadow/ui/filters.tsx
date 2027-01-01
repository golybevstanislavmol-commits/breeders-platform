import {useLayoutEffect, useRef, useState, type KeyboardEvent} from 'react'
import {createRoot} from 'react-dom/client'

const switches = {enabled: 'В фильтрах', detail: 'В карточке', highlight: 'Выделить'}
type Field = keyof typeof switches
const fields = Object.keys(switches) as Field[]
const scopes = {all: 'Все', enabled: switches.enabled, detail: switches.detail, highlight: 'Выделенные', hidden: 'Скрытые везде'}
type Scope = keyof typeof scopes
const options = Object.keys(scopes) as Scope[]
type Row = Record<Field, boolean> & {
  key: string
  label: string
  summary: string
  example?: string
  canFilter: boolean
  canDetail: boolean
}
type Draft = {key: string, value: string}
const normalize = (text: string) => text.trim().toLowerCase().replaceAll('ё', 'е')
const hidden = (row: Row) => !row.enabled && !row.detail
const snapshot = (rows: Row[]) => JSON.stringify(rows.map(({key, enabled, detail, highlight}) =>
  ({key, enabled, detail, highlight})))

function reorder(rows: Row[], key: string, to: number) {
  const from = rows.findIndex(row => row.key === key)
  if (!Number.isInteger(to) || to < 0 || to >= rows.length || from < 0 || from === to) return rows
  const next = rows.slice()
  next.splice(from, 1)
  next.splice(to, 0, rows[from]!)
  return next
}

function finishInput(event: KeyboardEvent<HTMLInputElement>) {
  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
  event.preventDefault()
  event.currentTarget.blur()
}

function Icon({name, size}: {name: 'search' | 'arrow' | 'reset', size: number}) {
  return <svg width={size} height={size} aria-hidden="true"><use href={'#fa-' + name}/></svg>
}

function Editor({form, initial}: {form: HTMLFormElement, initial: Row[]}) {
  const [rows, setRows] = useState(initial)
  const [original] = useState(() => snapshot(initial))
  const [draft, setDraft] = useState<Draft | null>(null)
  const [search, setSearch] = useState('')
  const [scope, setScope] = useState<Scope>('all')
  const input = useRef<HTMLInputElement>(null)
  const moved = useRef<{row: HTMLLIElement, focus?: HTMLButtonElement} | null>(null)

  // Keep the full, unfiltered order in the POST, even on touch browsers
  // that submit before blur. Do not move a row mid-entry (1 → 12).
  const pending = draft ? reorder(rows, draft.key, Number(draft.value) - 1) : rows
  const value = snapshot(pending)
  const dirty = original !== value
  const words = normalize(search).split(/\s+/)
  const counts = {all: 0, enabled: 0, detail: 0, highlight: 0, hidden: 0}
  const shown = new Set<string>()
  for (const row of rows) {
    const name = normalize(row.label)
    if (!words.every(word => name.includes(word))) continue
    const flags = {...row, all: true, hidden: hidden(row)}
    for (const key of options) if (flags[key]) counts[key]++
    if (flags[scope]) shown.add(row.key)
  }

  useLayoutEffect(() => {
    const saved = document.querySelector<HTMLElement>('.fa-success')
    if (saved) saved.hidden = dirty
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    function submit(event: SubmitEvent) {
      const action = event.submitter instanceof HTMLButtonElement && event.submitter.value
      if (action !== 'save' && !(action === 'reset' && window.confirm(
        'Вернуть исходный порядок и видимость характеристик? Сохранённые настройки и текущие изменения будут заменены.'
      ))) {
        event.preventDefault()
        return
      }
      window.removeEventListener('beforeunload', warn)
    }
    form.addEventListener('submit', submit)
    if (dirty) window.addEventListener('beforeunload', warn)
    form.querySelector('fieldset')!.disabled = false
    return () => {
      form.removeEventListener('submit', submit)
      window.removeEventListener('beforeunload', warn)
    }
  }, [form, dirty])

  useLayoutEffect(() => {
    if (!moved.current) return
    const {row, focus} = moved.current
    moved.current = null
    if (focus && !focus.disabled) focus.focus({preventScroll: true})
    row.scrollIntoView({block: 'nearest'})
  }, [rows])

  function move(next: Row[], source: HTMLButtonElement | HTMLInputElement) {
    setDraft(null)
    if (next === rows) return
    const row = source.closest('li')!
    moved.current = source instanceof HTMLButtonElement ? {row, focus: source} : {row}
    setRows(next)
  }
  function toggle(row: Row, field: Field) {
    const next = {...row, [field]: !row[field]}
    if (hidden(next)) next.highlight = false
    setRows(rows.map(item => item === row ? next : item))
  }
  return <>
    <input type="hidden" name="rows" value={value}/>
    <div className="fa-tools">
      <label><Icon name="search" size={18}/>
        <input type="search" placeholder="Найти характеристику" aria-label="Найти характеристику" ref={input}
          value={search} onChange={e => setSearch(e.currentTarget.value)} onKeyDown={finishInput}/>
      </label>
      <select aria-label="Показать характеристики" value={scope} onChange={e => setScope(e.currentTarget.value as Scope)}>
        {options.map(key => <option key={key} value={key}>{scopes[key]} · {counts[key]}</option>)}
      </select>
    </div>
    <div className="fa-heading" aria-hidden="true">
      <span>Характеристика</span><span>Порядок</span>
      <div>{fields.map(key => <span key={key}>{switches[key]}</span>)}</div>
    </div>
    <ul>{rows.map((row, index) => {
      const {key, label} = row
      const unavailable = {enabled: !row.canFilter, detail: !row.canDetail, highlight: hidden(row)}
      function arrow(step: -1 | 1) {
        const title = step < 0 ? 'Поднять' : 'Опустить'
        const to = index + step
        return <button type="button" className="quiet" data-move={step} aria-label={title + ' · ' + label}
          title={title} disabled={to < 0 || to >= rows.length} onClick={e => move(reorder(rows, key, to), e.currentTarget)}>
          <Icon name="arrow" size={19}/>
        </button>
      }
      return <li key={key} data-key={key} hidden={!shown.has(key)}
        className={'fa-row' + (row.highlight ? ' fa-marked' : hidden(row) ? ' fa-hidden' : '')}>
        <div className="fa-about">
          <h2>{label}</h2>
          <small>{row.summary}</small>
          {row.example && <p>{row.example}</p>}
        </div>
        <div className="fa-order">
          <span>Порядок</span>
          {arrow(-1)}
          <input type="number" inputMode="numeric" min={1} max={rows.length} title="Введите номер позиции"
            aria-label={'Позиция · ' + label} value={draft?.key === key ? draft.value : String(index + 1)}
            onChange={e => setDraft({key, value: e.currentTarget.value})}
            onBlur={e => move(pending, e.currentTarget)} onKeyDown={finishInput}/>
          {arrow(1)}
        </div>
        <div className="fa-switches">{fields.map(field => {
          const name = switches[field]
          const reason = field === 'highlight' ? 'Сначала включите показ характеристики' : 'Недоступно для этой характеристики'
          return <label key={field} title={unavailable[field] ? reason : name}>
            <input type="checkbox" data-field={field} aria-label={name + ' · ' + label}
              checked={row[field]} disabled={unavailable[field]} onChange={() => toggle(row, field)}/>
            <span>{name}</span>
          </label>
        })}</div>
      </li>
    })}</ul>
    <p className="fa-empty" hidden={shown.size > 0}>Нет подходящих характеристик. <button className="quiet"
      type="button" data-all="" onClick={() => {setSearch(''); setScope('all'); input.current?.focus()}}>Показать все</button></p>
    <div className="fa-actions">
      <button className="quiet" type="submit" name="action" value="reset"><Icon name="reset" size={17}/> Вернуть исходные</button>
      <span role="status" aria-live="polite">{dirty ? 'Есть изменения' : ''}</span>
      <button type="submit" name="action" value="save" disabled={!dirty}>Сохранить</button>
    </div>
  </>
}

const form = document.querySelector<HTMLFormElement>('#fa-form')
if (form) {
  const root = form.querySelector('fieldset')!
  const initial = Array.from(root.querySelectorAll('template'), node => {
    const row: Row = {...JSON.parse(node.dataset.row!), key: node.dataset.key!}
    if (hidden(row)) row.highlight = false
    return row
  })
  createRoot(root).render(<Editor form={form} initial={initial}/>)
}
