import { renderToStaticMarkup } from 'react-dom/server';
import { Card, type Product } from './CatalogCards';
import type { CatalogPanel } from '../catalogFilterTypes.mts';
import { CatalogFacets } from './CatalogFacets';
import { Icon, type Icons } from './Icon';

type GridProps = { products: Product[]; page: number; next?: string };
type Results = {
  grid?: GridProps; paths: Icons; note?: string; fix: boolean; reset: string; previous?: string;
  count: number; sorts: [string, string][]; sort: string; chips: { href: string; label: string }[]; missing: string[];
};

function ViewButtons({ paths }: { paths: Icons }) {
  return <div className="dc-views" role="group" aria-label="Вид каталога">
    <button type="button" className="dc-view-toggle" data-view="grid" aria-pressed="true" aria-label="Показать плиткой">
      <Icon paths={paths} name="layout-grid" size={19} /><span>Плитка</span></button>
    <button type="button" className="dc-view-toggle" data-view="list" aria-pressed="false" aria-label="Показать списком">
      <Icon paths={paths} name="list" size={19} /><span>Список</span></button>
  </div>;
}

function Grid({ products, page, next, paths }: { products: Product[]; page?: number; next?: string; paths: Icons }) {
  return <>
    <div className="dc-grid" data-page={page}>{products.map(p => <Card key={p.id} product={p} paths={paths} />)}</div>
    {next && <a className="dc-more" rel="next" href={next}>Показать ещё</a>}
  </>;
}

export function catalogGrid(props: GridProps & { paths: Icons }) {
  return renderToStaticMarkup(<Grid {...props} />);
}

export function catalogResults({ panel, ...results }: Results & {
  panel: CatalogPanel;
}) {
  return renderToStaticMarkup(<div className="dc-layout">
    <CatalogFacets {...panel} paths={results.paths} />
    <SearchResults {...results} />
  </div>);
}

function SearchResults({ grid, paths, note, fix, reset, previous, count, sorts, sort, chips, missing }: Results) {
  return <section className="dc-main" aria-label="Результаты поиска">
    {note && <p className="dc-note">{fix && 'Исправили опечатку. '}Подобрали фильтры по запросу.{' '}
      <a data-dc-link="" href={note}>Искать только по словам</a></p>}
    <div className="dc-toolbar">
      <button type="button" className="dc-filter-toggle" aria-expanded="false" aria-haspopup="dialog" aria-controls="catalog-filters">
        <Icon paths={paths} name="sliders-horizontal" size={18} /><span>Фильтры</span>{count > 0 && <b>{count}</b>}
      </button>
      <label className="dc-sort"><Icon paths={paths} name="arrow-up-down" size={17} />
        <select name="sort" form="dc-filters" aria-label="Сортировка" defaultValue={sort}>
          {sorts.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <ViewButtons paths={paths} />
      <div className="dc-chips">{chips.map(({ label, href }, i) =>
        <a key={i} data-dc-link="" href={href} aria-label={'Убрать фильтр ' + label}>{label} ×</a>)}</div>
    </div>
    {missing.length > 0 && <aside className="dc-panel dc-excluded">
      {missing.map((text, i) => <p key={i}>{text}</p>)}</aside>}
    {previous && <a className="dc-back" data-dc-link="" href={previous} rel="prev">← Предыдущие товары</a>}
    {grid ? <Grid paths={paths} {...grid} /> : missing.length === 0 && <div className="dc-panel dc-empty">
      <h2>Ничего не нашлось</h2><p>Попробуйте другой запрос или уберите часть фильтров.</p>
      <a data-dc-link="" href={reset}>Показать все товары</a></div>}
  </section>;
}

export function catalogFavorites({ products, unavailable, token, paths }: {
  products: Product[]; unavailable: number[]; token?: string; paths: Icons;
}) {
  return renderToStaticMarkup(<section className="dc-main dc-saved">
    <div className="dc-toolbar">
      <h1>Избранное</h1><a className="dc-back" data-dc-link="" href="/catalog">К каталогу</a>
      <ViewButtons paths={paths} />
    </div>
    <Grid products={products} paths={paths} />
    {unavailable.length > 0 && <div className="dc-unavailable">{unavailable.map(id =>
      <form key={id} className="ll-event" method="post" action="/profile">
        <span>Товар недоступен · № {id}</span>
        {token && <>
          <input type="hidden" name="token" value={token} /><input type="hidden" name="id" value={id} />
          <input type="hidden" name="favoriteState" value="0" />
          <button className="quiet" name="action" value="favorite">Убрать из избранного</button>
        </>}
      </form>)}</div>}
    <div className="dc-panel dc-empty" hidden={products.length + unavailable.length > 0}>
      <Icon paths={paths} name="heart" size={32} /><h2>В избранном пока пусто</h2>
      <p>Нажмите на сердечко у товара, чтобы сохранить нужную фасовку.</p>
    </div>
  </section>);
}

export function catalogNotices({ loading, empty, switchPrice, stale, state }: {
  loading?: string; empty?: boolean; switchPrice?: { href: string; label: string }; stale?: boolean; state?: string;
}) {
  if (empty) return renderToStaticMarkup(<p>Активных товаров пока нет.</p>);
  if (loading) return renderToStaticMarkup(<section className="panel"><h2>Загружаем каталог</h2>
    <p>После получения данных <a href={loading}>обновите страницу</a>.</p></section>);
  return renderToStaticMarkup(<>
    {switchPrice && <a href={switchPrice.href}>{switchPrice.label}</a>}
    {stale && <p role="alert">Каталог не обновился. Показана последняя доступная копия.</p>}
    {state === 'unassigned' && <p role="alert">Для владельца ещё не выбран вид цены в 1С.</p>}
    {state === 'waiting' && <p role="status">Загружаем цены для владельца из 1С.</p>}
    {state === 'error' && <p role="alert">Цены для владельца не обновились. Проверьте дату последней загрузки.</p>}
  </>);
}
