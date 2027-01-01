import { renderToStaticMarkup } from 'react-dom/server';
import { Icon, type Icons } from './Icon';
import { ProductThumb } from './ProductThumb';
import { RepeatOrderLink } from './CustomerHistory';
import { Token } from './Login';

type Photo = { href: string; title: string; src: string | null };
type Order = {
  title: string; sub?: string; url: string; amount: string; status: string;
  at: string; date: string; photos?: Photo[]; repeat?: { href: string; number: number | string };
};
type Feed = { paths: Icons; orders: Order[] } & (
  { staff: true; personal: boolean; token: string; listKey: string } |
  { staff: false; readOnly: boolean; partial: boolean }
);

function Entry({ order, paths }: { order: Order; paths: Icons }) {
  const { title, sub, url, status, amount, at, date, repeat, photos } = order;
  const color = /отмен|отклон/i.test(status) ? 'cancelled' : /отгружен|доставлен/i.test(status) ? 'done' : 'waiting';
  const caption = <><b>{title}</b><small>{sub}</small></>;
  return <li className="ll-order-line">
    <div className="ll-order-link">
      {repeat ? <a href={url}>{caption}</a> : caption}
      {photos && photos.length > 0 && <span className="ll-photos">{photos.map(photo =>
        <a key={photo.href} href={photo.href} aria-label={photo.title}><ProductThumb src={photo.src} /></a>)}</span>}
    </div>
    <strong>{amount}</strong><span className={'ll-stage ' + color}>{status}</span>
    <time title={at + ' МСК'}>{date}</time>
    {repeat ? <RepeatOrderLink link={repeat} paths={paths} /> :
      <a className="ll-more" href={url}>Подробнее <Icon paths={paths} name="chevron-right" size={15} /></a>}
  </li>;
}

export function homeOrders(data: Feed) {
  const { paths, orders } = data;
  return renderToStaticMarkup(<>
    <div className="ll-order-head"><h2>{data.staff && data.personal ? 'Мои заказы' : 'Последние заказы'}</h2>
      {data.staff && <form className="ll-find-order" data-key={data.listKey} action="/search" method="post" role="search" autoComplete="off">
        <Token value={data.token} /><button aria-label="Найти заказ"><Icon paths={paths} name="search" size={20} /></button>
        <input type="search" name="q" data-phone="search" aria-label="Поиск заказов" maxLength={120} placeholder="Телефон, имя или № заказа" />
      </form>}
    </div>
    {!data.staff && data.readOnly && <p className="ll-hint">Показана история заказов клиента.</p>}
    {!orders.length && (data.staff ? <p>Здесь появятся новые заказы после обновления данных.</p> :
      !data.partial && <div className="ll-first"><span className="ll-tile"><Icon paths={paths} name="package" size={27} /></span>
        <div><h3>Покупок пока нет</h3><p>Здесь можно будет посмотреть состав заказа и повторить покупку.</p></div></div>)}
    <ul>{orders.map(order => <Entry key={order.url} order={order} paths={paths} />)}</ul>
  </>);
}

export function applicantHome({ saved, status, summary, next, paths }: {
  saved: boolean; status: string; summary?: string; next?: string; paths: Icons;
}) {
  return renderToStaticMarkup(<>
    <h2>Вступление в клуб</h2>
    <div className="ll-first"><span className="ll-tile"><Icon name={saved ? 'clock-3' : 'file-text'} size={26} paths={paths} /></span>
      <div><h3>{status}</h3>
        <p>{saved ? summary : 'Выберите, для кого покупаете, и заполните анкету.'}</p>
        {next && <p>{next}</p>}</div>
    </div>
  </>);
}
