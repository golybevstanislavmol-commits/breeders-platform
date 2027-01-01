import { renderToStaticMarkup } from 'react-dom/server';
import { OrderRepeat } from './OrderCard';
import { DeskForm, type DeskFormProps } from './DeskForm';

type Compose = DeskFormProps & { screen: 'form'; highlights: string };
type Pending = {
  screen: 'pending'; base: string; repeat: string; buyer: string; phone: string;
  items: { name: string; sku: string; pack: string; qty: number }[];
};
type View = Compose | Pending | { screen: 'styles' | 'back' }
  | { screen: 'actions'; base: string; edit?: string; repeat?: string }
  | { screen: 'notices'; version: number; previous?: string; routing?: string };

function Editor(props: Compose) {
  const { base, repeat, highlights } = props;
  const changing = !!repeat?.editVersion;
  return <>
    <div className="desk-title" data-filter-highlights={highlights}>
      <h1 className="h1">{changing ? 'Изменить заказ' : 'Новый заказ'}</h1>
      <a href={changing ? repeat.href : base}>{changing ? 'К заказу' : 'Начать заново'}</a>
    </div>
    <script src="/uiRuntime.js" defer />
    <DeskForm {...props} />
    <div className="desk-review" hidden />
    <script src="/deskTheme.js?v=3" defer />
  </>;
}

function PendingReceipt({ buyer, phone, items, repeat, base }: Pending) {
  return <section className="panel"><h1 className="h1">Черновик заявки сохранён</h1>
    <p>Заказ не передан в обработку.</p>
    <p>{buyer} · {phone}</p><p>Цены рассчитаются после одобрения клиента.</p>
    {items.map((i, index) => <p key={index}>{i.name} · {i.pack} · арт. {i.sku} · {i.qty} шт.</p>)}
    <a href={repeat}>Оформить после одобрения</a> · <a href={base}>Создать заказ</a>
  </section>;
}

export function deskScreen(props: View) {
  switch (props.screen) {
    case 'styles': return renderToStaticMarkup(<>
      <link rel="stylesheet" href="/v2Base.css" /><link rel="stylesheet" href="/club.css" />
      <link rel="stylesheet" href="/shadow-shell.css?v=4" />
      <link rel="stylesheet" href="/deskTheme.css?v=3" />
    </>);
    case 'back': return renderToStaticMarkup(<a className="desk-back" href="/">К заказам</a>);
    case 'form': return renderToStaticMarkup(<Editor {...props} />);
    case 'pending': return renderToStaticMarkup(<PendingReceipt {...props} />);
    case 'actions': return renderToStaticMarkup(<>
      {props.edit && <a href={props.edit}>Изменить черновик</a>}
      {props.repeat && <OrderRepeat href={props.repeat} />}
      <a href={props.base}>Создать ещё заказ</a>
    </>);
    case 'notices': return renderToStaticMarkup(<>
      <p>Заказ не передан в обработку.</p>
      {props.previous && <p>Версия {props.version} · Прежняя сумма {props.previous}</p>}
      {props.routing && <p role="status">{props.routing} Подразделение не подтверждено.</p>}
    </>);
  }
}
