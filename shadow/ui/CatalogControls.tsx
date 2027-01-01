import { Fragment, useState } from 'react';
import { flagOf, type Flag } from '../discountRules.mts';
import { quantityLimit, type PieceOption } from '../purchaseRules.mts';
import { purchaseIcons as paths } from '../purchaseIcons.mts';
import { Icon } from './Icon';

type StockLevel = { quantity: string | null; available: boolean };
export type Stock = {
  single: boolean; rows?: (StockLevel & { city: string; box?: StockLevel })[];
  message?: string; supply: boolean; dates: { name?: string; days: string[] }[];
};

type Purchase = {
  token: string; kind: string; sku: string; saved: boolean;
  cents: number | null; options?: [PieceOption, PieceOption]; qty?: number; changed: boolean;
};
export type ControlProps = {
  id: number; detail: boolean; purchase?: Purchase; stock?: Stock;
  amount: string; perKg?: string; conditions?: string;
  sale?: { before: number; amount: string; percent: number; flag?: Flag };
};

function PurchaseControls({ id, purchase, choice }: {
  id: number; purchase: Purchase; choice: PieceOption | undefined;
}) {
  const { token, kind, sku, saved, qty, cents, changed } = purchase;
  const favorite = saved ? 'Удалить из избранного' : 'В избранное';
  const auth = <input type="hidden" name="token" value={token} />;
  const fields = <>{auth}
    <input type="hidden" name="kind" value={kind} />
    <input type="hidden" name="seenPrice" value={cents ?? ''} />
    {choice && choice.unit > 1 && <input type="hidden" name="box" value={choice.unit} />}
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
        <button name="action" value="less" disabled={choice?.lessDisabled}
          aria-label={choice ? 'Убрать ' + choice.unit + ' шт.' : 'Уменьшить количество, арт. ' + sku}>−</button>
        <b>{choice?.label ?? qty}{choice?.remainder && <small>{choice.remainder}</small>}</b>
        <button name="action" value="more" disabled={choice?.moreDisabled ?? qty >= quantityLimit}
          aria-label={choice ? 'Добавить ' + choice.unit + ' шт.' : 'Увеличить количество, арт. ' + sku}>+</button>
      </form> : <form className="dc-add" method="post" action="/cart/add">
        {fields}
        <button name="id" value={id} aria-label={choice?.addLabel ?? 'В корзину · ' + sku}>
          <Icon paths={paths} name="shopping-basket" size={18} />В корзину
        </button>
      </form>}
  </>;
}

export function Availability({ stock, boxed }: { stock: Stock; boxed?: boolean }) {
  return <div className="dc-stock">
    {stock.rows && <dl aria-live={stock.rows.some(row => row.box) ? 'polite' : undefined} aria-label={stock.single ? 'Наличие в городе' : 'Остатки по складам'}>
      {stock.rows.map(row => {
        const { quantity, available } = boxed && row.box ? row.box : row;
        return <Fragment key={row.city}>
          <dt>{row.city}</dt><dd className={available ? 'dc-in' : ''}>{quantity ?? <span aria-label="Нет данных">—</span>}</dd>
        </Fragment>;
      })}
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

export function ActionContent({ id, detail, purchase, amount, sale, perKg, conditions, stock }: ControlProps) {
  const [unit, setUnit] = useState(1);
  const options = purchase?.options;
  const choice = options && (unit === options[1].unit ? options[1] : options[0]);
  return <>
    {stock && <Availability stock={stock} boxed={!!choice && choice.unit > 1} />}
    {sale && !detail && flagOf(sale.flag) !== 'none' && <b className="dc-saving" data-flag={sale.flag}>−{sale.percent}%</b>}
    {options && <div className="dc-units" role="group" aria-label="Как добавить в корзину">
      {options.map(({unit: step}) => <button key={step} type="button" data-unit={step}
        aria-pressed={choice?.unit === step} onClick={() => setUnit(step)}>
        <Icon paths={paths} name={step === 1 ? 'shopping-bag' : 'package'} size={18} />
        {step === 1 ? 'Поштучно' : <>Шоубокс <small>{step + ' шт.'}</small></>}
      </button>)}
    </div>}
    <div className="dc-cost" aria-live={options ? 'polite' : undefined}>
      <strong>{choice?.amount ?? amount}</strong>
      {sale && <del data-before={sale.before}>{choice?.before ?? sale.amount}</del>}
      {perKg && <small className="dc-per-kg">{perKg}/кг</small>}
      {conditions && <small className="dc-conditions">{conditions}</small>}
      {choice && <small className="dc-quantity">{choice.calculation}</small>}
    </div>
    {purchase && <PurchaseControls id={id} purchase={purchase} choice={choice} />}
  </>;
}

// Only the product page needs interactive unit selection. Keep the token
// in the native forms, out of the public display data and query cache.
export function CatalogControls(props: ControlProps) {
  const { purchase } = props;
  const choices = purchase?.options ? JSON.stringify({ ...props, purchase: { ...purchase, token: undefined } }) : undefined;
  return <div className="dc-actions" data-actions={props.id} data-choices={choices} data-unit-price={choices && props.amount}>
    <ActionContent {...props} />
  </div>;
}
