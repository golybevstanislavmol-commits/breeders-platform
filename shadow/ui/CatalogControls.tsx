import { flagOf, type Flag } from '../discountRules.mts';
import { Icon, type Icons } from './Icon';

type Purchase = {
  token: string; kind: string; sku: string; saved: boolean;
  cents: number | null; box?: number; qty?: number; changed: boolean;
};
export type ControlProps = {
  paths: Icons; id: number; detail: boolean; purchase?: Purchase;
  amount: string; perKg?: string; conditions?: string;
  sale?: { before: number; amount: string; percent: number; flag?: Flag };
};

function PurchaseControls({ id, paths, purchase }: Pick<ControlProps, 'id' | 'paths'> & { purchase: Purchase }) {
  const { token, kind, sku, saved, qty, cents, changed } = purchase;
  const favorite = saved ? 'Удалить из избранного' : 'В избранное';
  const auth = <input type="hidden" name="token" value={token} />;
  const fields = <>{auth}
    <input type="hidden" name="kind" value={kind} />
    <input type="hidden" name="seenPrice" value={cents ?? ''} />
  </>;
  return <>
    <form className="dc-favorite" method="post" action="/profile">
      {auth}
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="favoriteState" value={saved ? '0' : '1'} />
      <button name="action" value="favorite" aria-pressed={saved} title={favorite} aria-label={favorite + ' · ' + sku}>
        <Icon paths={paths} name="heart" size={20} />
      </button>
    </form>
    {changed ? <a className="dc-changed" href="/cart">Проверить корзину</a> :
      qty != null ? <form className="dc-step" method="post" action="/cart">
        {fields}
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="qty" value={qty} />
        <button name="action" value="less" aria-label={'Уменьшить количество, арт. ' + sku}>−</button>
        <b>{qty}</b>
        <button name="action" value="more" aria-label={'Увеличить количество, арт. ' + sku} disabled={qty >= 999}>+</button>
      </form> : <form className="dc-add" method="post" action="/cart/add">
        {fields}
        <button name="id" value={id} aria-label={'В корзину · ' + sku}>
          <Icon paths={paths} name="shopping-basket" size={18} />В корзину
        </button>
      </form>}
  </>;
}

// Initial pages and cart/favorite responses render the same pack-specific
// controls. The product page already includes the percent in its dated offer.
export function CatalogControls({ paths, id, detail, purchase, amount, sale, perKg, conditions }: ControlProps) {
  return <div className="dc-actions" data-actions={id}>
    {sale && !detail && flagOf(sale.flag) !== 'none' && <b className="dc-saving" data-flag={sale.flag}>−{sale.percent}%</b>}
    {purchase?.box ? <div className="dc-units" role="group" aria-label="Как добавить в корзину" data-price={purchase.cents ?? ''}>
      <button type="button" data-unit="1" aria-pressed="true">
        <Icon paths={paths} name="shopping-bag" size={18} />Поштучно
      </button>
      <button type="button" data-unit={purchase.box} aria-pressed="false">
        <Icon paths={paths} name="package" size={18} />Шоубокс <small>{purchase.box} шт.</small>
      </button>
    </div> : null}
    <div className="dc-cost">
      <strong>{amount}</strong>
      {sale && <del data-before={sale.before}>{sale.amount}</del>}
      {perKg && <small className="dc-per-kg">{perKg}/кг</small>}
      {conditions && <small className="dc-conditions">{conditions}</small>}
    </div>
    {purchase && <PurchaseControls id={id} paths={paths} purchase={purchase} />}
  </div>;
}
