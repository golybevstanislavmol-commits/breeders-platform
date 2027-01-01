import { useState, type ReactNode } from 'react';

export type Product = {
  id: number; name: string; price: number; sku?: string; brand?: string; pack?: string;
  image?: string; manualPrice?: boolean; unavailable?: boolean;
  store_stock?: Record<string, number>; partial?: boolean; stock?: number;
};
type Quote = {
  price: number; percent?: number; before?: number;
  rates?: { owner: number; breeder: number }; breeder?: number; owner?: number;
};
export type ProductContext = {
  money: (n: number) => string;
  priceKind: string;
  stores: [string, string][];
  warehouse: string;
  deskQuote: (p: Product) => Quote;
  stockText: (label: string, n: number | null) => string;
};

const paths = {
  pen: 'M14.8 5.2 18 2l4 4-3.2 3.2m-4-4L4 16l-1 5 5-1L18.8 9.2z',
  delete: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  pack: 'M3 7 12 2l9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10M8 4.5l9 5'
};
export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg className={'dd-icon dd-' + name} viewBox="0 0 24 24" aria-hidden="true"><path d={paths[name]} /></svg>;
}
export const titleOf = (p: Product) => p.brand && !p.name.toLowerCase().startsWith(p.brand.toLowerCase())
  ? p.brand + ' · ' + p.name : p.name;

type Props = {
  product: Product;
  ctx: ProductContext;
  inCart?: boolean;
  hideDiscount?: boolean;
  children?: ReactNode;
};

export function ProductInfo({ product: p, ctx, inCart, hideDiscount, children }: Props) {
  const [failed, setFailed] = useState<string>();
  const { money, priceKind, stockText } = ctx;
  const quote = ctx.deskQuote(p);
  const before = quote.before ?? +p.price;
  const condition = (role: 'owner' | 'breeder') => quote.rates?.[role] ? '−' + quote.rates[role] + '%' +
    (quote.breeder === quote.owner ? '' : ' (' + money(quote[role] ?? quote.price) + ')') : 'без скидки';
  return <>
    {p.image && p.image !== failed && /^(https?:\/\/|\/[^/])/i.test(p.image) &&
      <img src={p.image} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(p.image)} />}
    <div className="df-info">
      {p.unavailable || p.manualPrice ? <b>{titleOf(p)}</b> :
        <a className="ds-product" href={'/catalog?kind=' + (priceKind || 'breeder') + '&id=' + p.id}
          target="_blank" rel="noopener" title="Открыть товар в новой вкладке">{titleOf(p)}</a>}
      <small>{[p.pack, p.sku && 'Арт. ' + p.sku].filter(Boolean).join(' · ')}</small>
      {(!!quote.percent || !!quote.rates) && <small className="df-discount" hidden={hideDiscount}>
        {quote.percent ? 'Скидка ' + quote.percent + '%' :
          'Заводчик ' + condition('breeder') + ' · Владелец ' + condition('owner')}
        {quote.price < before && <> · <s>{money(before)}</s></>}
      </small>}
      {p.unavailable ?
        <small className="df-warning">Товар больше недоступен. Можно оставить прежнее количество, уменьшить его или убрать товар.</small>
        : p.store_stock || inCart ? <>
          <small className="df-stock" data-shadow-stock={p.id}>
            {ctx.stores.map(([id, label]) => {
              const n = p.store_stock?.[id] ?? (p.partial !== false ? null : 0);
              return <span key={id} data-store={id} className={[!n && 'df-zero', id === ctx.warehouse && 'df-chosen'].filter(Boolean).join(' ')}>
                {stockText(label, n)}
              </span>;
            })}
          </small>
          {!inCart && <div className="df-series" data-id={p.id} data-sku={p.sku || ''} />}
        </> : <small>{p.stock != null ? 'По каталогу · ' + p.stock + ' шт.' : 'Остатки · нет данных'}</small>}
      {children}
    </div>
  </>;
}
