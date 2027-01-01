import { Fragment } from 'react';
import { renderToStaticMarkup, renderToString } from 'react-dom/server';
import { Icon, type Icons } from './Icon';
import { CatalogControls, type ControlProps } from './CatalogControls';

type Photo = { src: string; srcset: string; original: string };
type Offer = { title: string; coverage?: string; period: string };
type Link = { label: string; href: string };
type Stock = {
  single: boolean; rows?: { city: string; quantity: string | null; available: boolean }[];
  message?: string; supply: boolean; dates: { name?: string; days: string[] }[];
};
type Pack = {
  id: number; label: string; pack?: string; price?: string; href: string;
  title: string; name: string; brand?: string; brandLink?: Link & { logo?: string };
  sku: string; stock: Stock; actions: ControlProps; offers?: Offer[];
  photos: Photo[]; index: number; eager: boolean;
  attributes: { label: string; value: string; highlight?: boolean }[]; description?: string;
};
export type Product = { id: number; group?: number; packs: Pack[] };
type PaneProps = { paths: Icons; pack: Pack; detail: boolean };

function Pictures({ pack: p, paths, detail }: PaneProps) {
  const current = p.photos[p.index];
  const sizes = detail ? '(max-width: 768px) 92vw, 530px' : '(max-width: 600px) 46vw, 240px';
  const image = current ? <span className="dc-frame">
    <img src={current.src} srcSet={current.srcset} sizes={(p.eager ? '' : 'auto, ') + sizes}
      data-original={current.original} alt={p.title + ' · ' + p.label} draggable={false}
      loading={p.eager ? 'eager' : 'lazy'} fetchPriority={p.eager ? 'high' : undefined}
      decoding="async" referrerPolicy="no-referrer" />
  </span> : <span><Icon paths={paths} name="shopping-bag" size={30} />Нет фото</span>;
  return <div className="dc-gallery">
    {detail && current ? <button type="button" className="dc-photo" aria-label="Увеличить фото" aria-haspopup="dialog">
      {image}<span className="dc-enlarge" aria-hidden="true"><Icon paths={paths} name="search" size={19} /></span>
    </button> : detail ? <div className="dc-photo">{image}</div> :
      <a className="dc-photo" data-dc-link="" href={p.href} draggable={false} tabIndex={-1}>{image}</a>}
    {p.photos.length > 1 && <>
      <button type="button" className="dc-photo-prev" data-slide="-1" aria-label="Предыдущее фото">
        <Icon paths={paths} name="chevron-right" size={18} /></button>
      <button type="button" className="dc-photo-next" data-slide="1" aria-label="Следующее фото">
        <Icon paths={paths} name="chevron-right" size={18} /></button>
    </>}
    <div className="dc-dots" role="group" aria-label="Фотографии товара">
      {p.photos.length > 1 && p.photos.map((photo, i) => {
        const attrs = { 'data-image': photo.src, 'data-srcset': photo.srcset, 'data-original': photo.original,
          'aria-pressed': i === p.index, 'aria-label': 'Фото ' + (i + 1) };
        return detail ? <a key={i} role="button" href={p.href + '&pic=' + (i + 1)} {...attrs} /> :
          <button key={i} type="button" {...attrs} />;
      })}
    </div>
  </div>;
}

function Availability({ stock }: { stock: Stock }) {
  return <div className="dc-stock">
    {stock.rows && <dl aria-label={stock.single ? 'Наличие в городе' : 'Остатки по складам'}>
      {stock.rows.map(({ city, available, quantity }) => <Fragment key={city}>
        <dt>{city}</dt><dd className={available ? 'dc-in' : ''}>{quantity ?? <span aria-label="Нет данных">—</span>}</dd>
      </Fragment>)}
    </dl>}
    {stock.message && <small className={stock.supply ? 'dc-supply' : undefined}>{stock.message}</small>}
    {stock.dates.length > 0 && <section className="dc-expiry"><h2>Сроки годности</h2>
      {stock.dates.map(({ name, days }, i) => <div key={i}>
        {name && <b>{name}</b>}
        {days.map(day => <Fragment key={day}><time dateTime={day}>{'до ' + day.split('-').reverse().join('.')}</time>{' '}</Fragment>)}
      </div>)}
      <small>Даты указаны для справки. Выбрать срок годности при заказе пока нельзя.</small>
    </section>}
  </div>;
}

function Promotions({ offers = [] }: { offers?: Offer[] | undefined }) {
  return offers.map(({ title, coverage, period }, i) => <div key={i} className="dc-promotion">
    <b>{title}</b>{coverage && <span>{coverage}</span>}<span>{period}</span>
  </div>);
}

function Description({ pack }: { pack: Pack }) {
  return <div className="dc-description">
    {pack.attributes.length > 0 && <><h2>Характеристики</h2><dl>
      {pack.attributes.map(({ label, value, highlight }, i) => {
        const style = highlight ? 'dc-highlight' : undefined;
        return <Fragment key={i}><dt className={style}>{label}</dt><dd className={style}>{value}</dd></Fragment>;
      })}
    </dl></>}
    {pack.description && <><h2>Описание</h2><p>{pack.description}</p></>}
  </div>;
}

export function Card({ product: p, paths, detail = false }: { product: Product; paths: Icons; detail?: boolean }) {
  return <article className={'dc-panel dc-card' + (detail ? ' dc-detail' : '')} data-group={p.group} data-product={p.id}>
    {p.packs.map(pack => <div key={pack.id} className="dc-pane" data-item={pack.id} hidden={pack.id !== p.id}>
      <Pictures pack={pack} paths={paths} detail={detail} />
      {pack.brandLink && <a className="dc-brand" data-dc-link="" href={pack.brandLink.href}>
        {pack.brandLink.logo && <img src={pack.brandLink.logo} alt="" width={88} height={40} decoding="async" fetchPriority="low" />}
        <span>Все товары {pack.brandLink.label}</span><Icon paths={paths} name="chevron-right" size={16} />
      </a>}
      {detail ? <h1 tabIndex={-1}>{pack.title}</h1> :
        <h2><a href={pack.href} data-dc-link="">{pack.brand && <><b>{pack.brand}</b>{' '}</>}{pack.name}</a></h2>}
      <div className="dc-sku">{pack.sku}<Promotions offers={pack.offers} /></div>
      <Availability stock={pack.stock} />
      <CatalogControls {...pack.actions} />
      {detail && <Description pack={pack} />}
    </div>)}
    {p.packs.length > 1 ? <div className="dc-packs" role="group" aria-label="Фасовка">
      {p.packs.map(pack => {
        const attrs = { 'data-pack': pack.id, 'aria-pressed': p.id === pack.id };
        return detail ? <a key={pack.id} role="button" href={pack.href} {...attrs}>
          {pack.label}{pack.price && <small>{pack.price}</small>}</a> :
          <button key={pack.id} type="button" {...attrs}>{pack.label}</button>;
      })}
    </div> : !detail && p.packs[0]?.pack && <div className="dc-packs"><span>{p.packs[0].pack}</span></div>}
  </article>;
}

export function catalogAction({ actions, offers }: {
  paths: Icons; actions: Pack['actions']; offers?: Offer[];
}) {
  const render = actions.purchase?.options ? renderToString : renderToStaticMarkup;
  return render(<><CatalogControls {...actions} /><Promotions offers={offers} /></>);
}

export function catalogDetail({ paths, back, root, product, crumbs }: {
  paths: Icons; back?: Link; root?: string; product?: Product; crumbs: { id: number; items: Link[] }[];
}) {
  const render = product?.packs.some(pack => pack.actions.purchase?.options) ? renderToString : renderToStaticMarkup;
  return render(<>
    <nav className="dc-crumbs" aria-label="Путь к товару">
      {back && <a className="dc-back" data-dc-link="" href={back.href}><Icon paths={paths} name="arrow-left" size={17} />{back.label}</a>}
      {root && <a className="dc-root" data-dc-link="" href={root}>Каталог</a>}
      {crumbs.map(({ id, items }) => <span key={id} data-crumbs-for={id} hidden={product?.id !== id}>
        {items.map(({ href, label }, i) => <Fragment key={i}>
          <Icon paths={paths} name="chevron-right" size={14} /><a data-category="" data-dc-link="" href={href}>{label}</a>
        </Fragment>)}
      </span>)}
    </nav>
    {product ? <Card product={product} paths={paths} detail /> : <p className="dc-panel">Эта позиция больше недоступна.</p>}
  </>);
}
