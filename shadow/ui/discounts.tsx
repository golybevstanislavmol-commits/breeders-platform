import {useEffect, useLayoutEffect, useState} from 'react'
import {createPortal} from 'react-dom'
import {createRoot} from 'react-dom/client'
import {useInfiniteQuery, useQuery} from '@tanstack/react-query'
import {reduce} from '../discountRules.mts'
import {query} from './query'

type Product = {
  id: number
  sku: string
  pack: string
  stamp: string
} & ({missing: true} | {missing?: false, brand?: string, name: string, price: number, image?: string})
type Suggestion = {type: string, label: string, filter?: {key: string, value: string}}
type Page = {total: number, items: Product[], next: number | null, suggestions?: Suggestion[]}
type Selection = Map<number, Product>
type Picker = {sync(): void, params(): URLSearchParams, choose(suggestion: Suggestion): void}
type DeskFilters = (options: {
  el: typeof el
  node: typeof node
  button: typeof button
  request: typeof request
  change: () => void
  orderWarehouse: HTMLSelectElement
  stores: []
}) => Picker
type Search = {params: string, choose: Picker['choose']}
type Rows = {selected: Selection, percent: number, update(next: Selection): void}

const money = new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 2})
const rub = (cents: number) => money.format(cents / 100) + ' ₽'
const byId = (id: string) => document.getElementById(id)!
const el = (key: string) => byId('df-' + key)

// Only the shared order filters need DOM factories. React owns both product lists.
function node<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') {
  const element = document.createElement(tag)
  element.className = cls
  element.textContent = text
  return element
}
function button(label: string, action: () => void, cls = 'df-link') {
  const b = node('button', cls, label)
  b.type = 'button'
  b.addEventListener('click', action)
  return b
}

async function request<T>(suffix: string, {signal}: {signal: AbortSignal}): Promise<T> {
  const response = await fetch(form.getAttribute('action') + suffix, {signal, cache: 'no-store'})
  if (!response.ok) throw new Error('Не удалось загрузить товары')
  return response.json()
}

function ProductRow({product: p, selected, percent, update, inside = false}: Rows & {product: Product, inside?: boolean}) {
  const picked = selected.get(p.id)?.stamp === p.stamp
  const label = picked ? 'Убрать' : '+ Добавить'
  const name = p.missing ? 'Фасовка недоступна' :
    p.brand && !p.name.toLowerCase().startsWith(p.brand.toLowerCase()) ? p.brand + ' ' + p.name : p.name
  const cents = p.missing ? 0 : Math.round(p.price * 100)
  function toggle() {
    const next = new Map(selected)
    if (picked) next.delete(p.id)
    else next.set(p.id, p)
    update(next)
  }
  return <div className="da-product">
    {!p.missing && p.image && <img loading="lazy" width={56} height={56} alt="" src={p.image}/>}
    <div className="da-info">
      <strong>{name}</strong>
      <small>{[p.pack, 'Арт. ' + p.sku].filter(Boolean).join(' · ')}</small>
      {!p.missing && <div className="da-price">
        {Number.isInteger(percent) && percent > 0 && percent < 100
          ? <><s>{rub(cents)}</s><b>{rub(reduce(cents, percent))}</b></> : rub(cents)}
      </div>}
    </div>
    <button type="button" className="quiet df-add" aria-label={[label, p.sku, p.pack].join(' · ')}
      aria-pressed={inside ? picked : undefined} onClick={toggle}>{label}</button>
  </div>
}

const failed = 'Не удалось загрузить товары. Повторите поиск.'
function Results({search, ...rows}: Rows & {search: Search}) {
  const {params, choose} = search
  const [selecting, setSelecting] = useState(false)
  const [notice, setNotice] = useState('')
  const products = useInfiniteQuery({
    queryKey: ['discounts', params],
    initialPageParam: 0,
    queryFn: ({signal, pageParam}) => request<Page>('/products?' + params + '&offset=' + pageParam, {signal}),
    getNextPageParam: page => page.next
  }, query)
  const first = products.data?.pages[0]
  const all = useQuery({
    queryKey: ['discounts', params, 'all'],
    queryFn: ({signal}) => request<Page>('/products?' + params + '&all=1', {signal}),
    enabled: selecting && first?.next != null
  }, query)

  // A different search or closing the dialog unmounts these observers. A late
  // result must never add packages from a previous search to the campaign.
  useEffect(() => {
    if (!selecting || !first) return
    if (first.next != null && (all.isFetching || all.isPending)) return
    const found = first.next == null ? first : all.data
    if (!found || all.isError) setNotice(failed)
    else if (found.total !== first.total || found.items.length !== first.total) {
      setNotice('Список изменился. Повторите поиск.')
    } else {
      const next = new Map(rows.selected)
      for (const product of found.items) next.set(product.id, product)
      rows.update(next)
      setNotice('')
    }
    setSelecting(false)
  }, [selecting, first, all.isFetching, all.data, all.isError, rows])

  if (!first) return <p className="df-found" role="status">{products.isError ? failed : 'Ищем товары…'}</p>
  return <>
    <p className="df-found" role="status">
      {notice || (products.isError ? failed : first.total ? 'Найдено · ' + first.total : 'Товары не найдены')}
      {first.total > 1 && <button type="button" className="df-link" disabled={selecting}
        onClick={() => setSelecting(true)}>Выбрать все найденные</button>}
    </p>
    <div className="df-hints">
      {first.suggestions?.map((s, i) => s.filter || s.type === 'fix'
        ? <button type="button" className="df-hint" key={i} onClick={() => choose(s)}>{s.label}</button>
        : s.type === 'smart' ? <span key={i}>{s.label}</span> : null)}
    </div>
    {products.data?.pages.map(page => page.items.map(product =>
      <ProductRow key={product.id} {...rows} product={product} inside/>))}
    {products.hasNextPage && <button type="button" className="df-link" disabled={products.isFetchingNextPage}
      onClick={() => void products.fetchNextPage()}>Показать ещё</button>}
  </>
}

const form = document.querySelector<HTMLFormElement>('#da-editor')!
const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement

function Editor({filters}: {filters: DeskFilters}) {
  const [selected, setSelected] = useState<Selection>(() => {
    const choices: Product[] = JSON.parse(field('items').dataset.choices!)
    return new Map(choices.map(p => [p.id, p]))
  })
  const [removed, setRemoved] = useState<Selection | null>(null)
  const [limit, setLimit] = useState(12)
  const [percent, setPercent] = useState(() => field('percent').valueAsNumber)
  const [search, setSearch] = useState<Search | null>(null)
  const [message, setMessage] = useState('')
  function update(next: Selection) {
    setRemoved(null)
    setSelected(next)
    setMessage('')
  }

  useLayoutEffect(() => {
    const dialog = el('picker') as HTMLDialogElement
    const input = el('product') as HTMLInputElement
    const picker = filters({el, node, button, request, change: () => find(), orderWarehouse: node('select'), stores: []})
    const listeners = new AbortController()
    const options = {signal: listeners.signal}
    let timer: number | undefined
    function cancel() {
      window.clearTimeout(timer)
      setSearch(null)
    }
    function find(delay = 0) {
      cancel()
      picker.sync()
      const params = picker.params().toString()
      el('products').scrollTop = 0
      timer = window.setTimeout(() => setSearch({params, choose: picker.choose}), delay)
    }
    function fit() {
      if (!dialog.open) return
      const viewport = window.visualViewport
      const height = viewport?.scale === 1 && viewport.height < innerHeight ? viewport.height + 'px' : ''
      for (const d of [dialog, el('filters')]) d.style.setProperty('--picker-height', height)
    }
    window.visualViewport?.addEventListener('resize', fit, options)
    el('picker-done').textContent = 'Готово'
    el('picker-open').addEventListener('click', () => {dialog.showModal(); fit(); find()}, options)
    for (const key of ['picker-close', 'picker-done']) el(key).addEventListener('click', () => dialog.close(), options)
    dialog.addEventListener('close', cancel, options)
    input.addEventListener('input', () => find(170), options)
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing) {event.preventDefault(); input.blur()}
    }, options)
    field('percent').addEventListener('input', () => setPercent(field('percent').valueAsNumber), options)
    return () => {listeners.abort(); window.clearTimeout(timer)}
  }, [filters])

  // Keep the native one-shot POST with CSRF, revision and [id, stamp] pairs.
  useLayoutEffect(() => {
    const save = form.querySelector<HTMLButtonElement>('[value=save]')!
    function submit(event: SubmitEvent) {
      const checked = (key: string) => field(key).checked
      const products = [...selected.values()]
      const problem = !['owner', 'breeder'].some(checked) || !['shop', 'desk'].some(checked)
        ? 'Укажите, кому и где доступна скидка.'
        : field('end').value <= field('start').value ? 'Окончание должно быть позже начала.'
        : !products.length ? 'Выберите хотя бы один товар.'
        : products.some(p => p.missing) ? 'Уберите недоступные фасовки.' : ''
      if (problem) {
        event.preventDefault()
        setMessage(problem)
        return
      }
      field('items').value = JSON.stringify(products.map(p => [p.id, p.stamp]))
    }
    form.addEventListener('submit', submit)
    save.disabled = false
    return () => {form.removeEventListener('submit', submit); save.disabled = true}
  }, [selected])

  useLayoutEffect(() => {
    const error = byId('da-error')
    error.hidden = !message
    if (message) error.focus()
  }, [message])

  const rows = {selected, percent, update}
  return <>
    {createPortal('Выбрано · ' + selected.size, el('picker-count'))}
    {createPortal('Товары · ' + selected.size, byId('da-count'))}
    {createPortal(message, byId('da-error'))}
    {createPortal(search ? <Results {...rows} search={search} key={search.params}/>
      : <p className="df-found" role="status">Ищем товары…</p>, el('products'))}
    {[...selected.values()].slice(0, limit).map(product => <ProductRow key={product.id} {...rows} product={product}/>)}
    {selected.size > limit && <button type="button" className="quiet" onClick={() => setLimit(limit + 25)}>
      Показать ещё · {selected.size - limit}</button>}
    {selected.size > 1 && <button type="button" className="quiet" onClick={() => {
      update(new Map())
      setRemoved(selected)
    }}>Убрать все товары</button>}
    {removed && <button type="button" className="quiet" onClick={() => update(removed)}>
      Вернуть товары · {removed.size}</button>}
  </>
}

const filters = (window as Window & {deskFilters?: DeskFilters}).deskFilters
if (form && filters) createRoot(byId('da-items')).render(<Editor filters={filters}/>)
