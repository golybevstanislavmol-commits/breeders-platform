import { renderToStaticMarkup } from 'react-dom/server';
import { Icon, type Icons } from './Icon';

type WeightEdge = { label: string; index: number; value: number | '' };
type Weight = { stops: number[]; min: string; max: string; from: WeightEdge; to: WeightEdge };
type Choice = { value: string; label: string; checked: boolean; disabled: boolean; icon?: string };
type Group = {
  key: string; label: string; highlight: boolean; shown: boolean; type: string; list: boolean;
  level?: number; picked: string; pickedIcon?: string; slider?: Weight; brand: boolean;
  term: string; finder: boolean; empty: boolean; page?: number; pages: number; hidden: string[];
  head: Choice[]; tail: Choice[];
};
type Extra = {
  enabled: boolean; min: number | ''; max: number | '';
  fields: { key: string; label: string; value: string; options: [string,string][] }[];
};
type Props = {
  paths: Icons; reset: string; total: number; caption: string; department: string;
  hidden: [string,string][]; sections: Group[]; labels: string[]; extras?: Extra;
};

function Hidden({ name, value }: { name: string; value: string | number }) {
  return <input type="hidden" name={name} value={value} />;
}

function Heading({ name, picked, paths }: { name: string; picked?: string; paths: Icons }) {
  return <summary><span>{name}</span>{picked && <small>{picked}</small>}
    <Icon name="chevron-right" size={18} paths={paths} /></summary>;
}

function Range({ stops, min, max, from, to }: Weight) {
  return <div className="dc-weight" data-stops={stops.join(',')}>
    <output>{from.label} — {to.label}</output>
    <div className="dc-range">
      <input type="range" min={0} max={stops.length - 1} defaultValue={from.index} aria-label="Вес от" aria-valuetext={from.label} />
      <input type="range" min={0} max={stops.length - 1} defaultValue={to.index} aria-label="Вес до" aria-valuetext={to.label} />
    </div>
    <div className="dc-ends"><span>{min}</span><span>{max}</span></div>
    <Hidden name="wmin" value={from.value} /><Hidden name="wmax" value={to.value} />
  </div>;
}

function GroupFields({ group: g, paths }: { group: Group; paths: Icons }) {
  const search = g.brand ? 'Поиск по брендам' : 'Поиск по значениям';
  const choice = (v: Choice) => <label key={v.value} className="dc-check">
    <input type="checkbox" name={g.key} value={v.value} defaultChecked={v.checked} disabled={v.disabled} />
    {v.icon && <Icon paths={paths} name={v.icon} size={20} />}<span>{v.label}</span>
  </label>;
  return <details className="dc-facet" data-key={g.key} data-highlight={g.highlight ? '' : undefined} open={g.shown}
    data-kind={g.type} data-level={g.level} data-picked={g.pickedIcon ? '' : undefined}
    data-list={g.list ? '' : undefined} data-brand={g.brand ? g.term : undefined} data-part={g.page}>
    {g.pickedIcon ? <summary><Icon paths={paths} name={g.pickedIcon} size={20} /><span>{g.picked}</span>
      <em>Сменить</em><Icon paths={paths} name="chevron-right" size={16} /></summary> :
      <Heading name={g.label} picked={g.picked} paths={paths} />}
    {g.slider ? <Range {...g.slider} /> : <>
      {g.finder && <>
        <label className="dc-find-value"><Icon paths={paths} name="search" size={18} />
          <input type="search" maxLength={90} autoComplete="off" placeholder={search}
            aria-label={g.brand ? search : 'Поиск в группе «' + g.label + '»'} /></label>
        <small className="dc-brand-empty" role="status" hidden={!g.empty}>{g.brand ? 'Бренд не найден' : 'Значений не найдено'}</small>
      </>}
      <div className="dc-options">
        {g.hidden.map(value => <Hidden key={value} name={g.key} value={value} />)}
        {g.head.map(choice)}
        {g.tail.length > 0 && <details className="dc-more-values" open={g.tail.some(v => v.checked)}>
          <summary><span>Показать все</span><span>Свернуть</span><Icon paths={paths} name="chevron-right" size={15} /></summary>
          {g.tail.map(choice)}</details>}
      </div>
      {g.page != null && g.pages > 1 && <div className="dc-value-pages">
        <button type="button" data-part-step="-1" disabled={g.page === 0}>Назад</button>
        <span>{g.page + 1} / {g.pages}</span>
        <button type="button" data-part-step="1" disabled={g.page + 1 >= g.pages}>Дальше</button>
      </div>}
    </>}
  </details>;
}

function Extras({ fields, min, max, enabled, paths }: Extra & { paths: Icons }) {
  return <details className="dc-extra" data-key="extras" open={enabled}>
    <Heading paths={paths} name="Цена, наличие и фото" />
    <div className="dc-price-fields">
      <label>От, ₽<input name="pmin" type="number" inputMode="numeric" min={0} max={9999999} step={1} defaultValue={min} /></label>
      <label>До, ₽<input name="pmax" type="number" inputMode="numeric" min={0} max={9999999} step={1} defaultValue={max} /></label>
    </div>
    {fields.map(field => <label key={field.key}>{field.label}<select name={field.key} defaultValue={field.value}>
      <option value="">Все товары</option>
      {field.options.map(([value, caption]) => <option key={value} value={value}>{caption}</option>)}
    </select></label>)}
  </details>;
}

function EmptyFilters({ labels, total, paths }: Pick<Props, 'labels' | 'total' | 'paths'>) {
  return <div className="dc-filter-empty" role="status">
    <Icon name="sliders-horizontal" size={25} paths={paths} />
    <strong>{total ? 'Нет доступных фильтров' : 'Товаров не найдено'}</strong>
    {labels.length > 0 && <div>{labels.map((label, i) => <span key={i}>{label}</span>)}</div>}
    <p>{labels.length ? 'Нажмите «Сбросить», чтобы выбрать фильтры по всему каталогу.'
      : 'В каталоге пока нет доступных характеристик для фильтрации.'}</p>
  </div>;
}

export function catalogFacets({ reset, total, caption, department, hidden, sections, paths, labels, extras }: Props) {
  return renderToStaticMarkup(<dialog id="catalog-filters" className="dc-panel dc-filters" open aria-labelledby="dc-filter-title">
    <div className="dc-between">
      <h2 id="dc-filter-title">Фильтры</h2>
      <button type="button" className="dc-close" aria-label="Закрыть фильтры">×</button>
    </div>
    <form id="dc-filters" action="/catalog" method="get">
      <div className="dc-filter-body" data-department={department}>
        {hidden.map(([key, value], i) => <Hidden key={i} name={key} value={value} />)}
        {!extras && !sections.length && <EmptyFilters paths={paths} labels={labels} total={total} />}
        {sections.length > 6 && <>
          <input className="dc-find-facet" type="search" autoComplete="off" placeholder="Найти характеристику" aria-label="Найти характеристику" />
          <small role="status" className="dc-find-empty" hidden>Характеристик не найдено</small>
        </>}
        {sections.map(group => <GroupFields group={group} key={group.key} paths={paths} />)}
        {extras && <Extras {...extras} paths={paths} />}
      </div>
      <div className="dc-filter-bottom">
        <small role="status" hidden />
        <a className="dc-reset" href={reset}>Сбросить</a>
        <button className="dc-apply" type="submit" data-total={total} aria-live="polite">
          <span>Показать {caption}</span><span>Применить фильтры</span>
        </button>
      </div>
    </form>
  </dialog>);
}
