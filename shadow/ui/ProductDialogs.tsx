import { Icon, type Icons } from './Icon';
import { Icon as DeskIcon } from './ProductInfo';

export type PickerProps = { paths: Icons; sorts: Record<string, string> };

// Both editors use the same control IDs and the same filter session.
// Only the manager's order has its own warehouse selector in the dialog.
export function ProductPicker({ paths, sorts, purpose }: PickerProps & { purpose: 'order' | 'discount' }) {
  const order = purpose === 'order';
  return <>
    <button type="button" id="df-picker-open" className="df-link" aria-controls="df-picker" aria-haspopup="dialog">
      <Icon paths={paths} name="search" size={20} />Подобрать товары
    </button>
    <dialog id="df-picker" aria-labelledby="df-picker-title">
      <header className="df-row">
        <h2 id="df-picker-title">Подбор товаров</h2>
        <button type="button" id="df-picker-close" className="df-close" aria-label="Закрыть подбор товаров">×</button>
      </header>
      <div className="df-find-product">
        {order && <DeskIcon name="search" />}
        <input id="df-product" type="search" placeholder="Название, артикул, штрихкод" aria-label="Поиск товара"
          aria-controls="df-products" enterKeyHint="search" maxLength={100} autoFocus />
      </div>
      <div className="df-tools">
        <button type="button" id="df-filters-open" aria-controls="df-filters" aria-haspopup="dialog">
          <Icon paths={paths} name="sliders-horizontal" size={18} />Фильтры<b id="df-filters-count" hidden />
        </button>
        <select id="df-sort" aria-label="Сортировка товаров" defaultValue="popular">
          {Object.entries(sorts).map(([value, title]) => <option key={value} value={value}>{title}</option>)}
        </select>
        {order && <span className="desk-mount" id="df-picker-store" />}
        <label className="df-check" id="df-available-wrap" hidden><input type="checkbox" id="df-available" /><span /></label>
      </div>
      <div id="df-chips" aria-label="Выбранные фильтры" />
      <div className="df-results" id="df-products" role="group" aria-label="Результаты поиска товаров" />
      <footer className="df-row">
        <div role="status" aria-atomic="true"><small id="df-picker-count" /><strong id="df-picker-cost" /></div>
        <button type="button" id="df-picker-done" className="btn">{order ? 'К заказу' : 'Готово'}</button>
      </footer>
    </dialog>
  </>;
}

// Must be outside the main form. Applying filters never submits a draft.
export function ProductFilters() {
  return <dialog id="df-filters" aria-labelledby="df-filters-title">
    <form className="df-filter-panel" autoComplete="off">
      <header>
        <h2 id="df-filters-title">Фильтры</h2>
        <button type="button" className="df-close" aria-label="Закрыть фильтры" autoFocus>×</button>
      </header>
      <div className="df-filter-context" />
      <div className="df-filter-body">
        <p role="status" className="df-filter-note" />
        <div className="df-filter-groups" />
        <fieldset className="df-filter-range"><legend>Цена, ₽</legend>
          <input name="pmin" type="number" min={0} max={9999999} inputMode="numeric" placeholder="От" aria-label="Цена от" />
          <input name="pmax" type="number" min={0} max={9999999} inputMode="numeric" placeholder="До" aria-label="Цена до" />
        </fieldset>
      </div>
      <footer>
        <button className="btn ghost" type="button" id="df-filters-reset">Сбросить</button>
        <button className="btn" id="df-filters-apply" type="submit" aria-live="polite" />
      </footer>
    </form>
  </dialog>;
}

export function LotDialog() {
  return <dialog id="df-lots" aria-labelledby="df-lots-title">
    <div className="df-filter-panel">
      <header>
        <h2 id="df-lots-title">Выбор серий</h2>
        <button type="button" id="df-lot-close" className="df-close" aria-label="Закрыть без изменений" autoFocus>×</button>
      </header>
      <div id="df-lot-context" className="df-filter-context" />
      <div className="df-filter-body">
        <b id="df-lot-product" />
        <div className="df-lot-modes" role="group" aria-label="Подбор серий" />
        <p id="df-lot-hint" />
        <p id="df-lot-limit" hidden />
        <div id="df-lot-rows" />
      </div>
      <footer />
    </div>
  </dialog>;
}
