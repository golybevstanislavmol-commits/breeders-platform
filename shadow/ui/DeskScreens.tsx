import { renderToStaticMarkup } from 'react-dom/server';
import { OrderRepeat } from './OrderCard';

type Markup = { content: string };
type Compose = {
  screen: 'form'; working: boolean; form: Markup;
  editor?: { changing: boolean; href: string; highlights: string };
};
type Pending = {
  screen: 'pending'; base: string; repeat: string; buyer: string; phone: string;
  items: { name: string; sku: string; pack: string; qty: number }[];
};
type View = Compose | Pending | { screen: 'styles' | 'back' }
  | { screen: 'actions'; base: string; edit?: string; repeat?: string }
  | { screen: 'notices'; version: number; previous?: string; routing?: string };

function Editor({ editor }: Compose) {
  if (!editor) return null;
  return <>
    <div className="desk-title" data-filter-highlights={editor.highlights}>
      <h1 className="h1">{editor.changing ? 'Изменить заказ' : 'Новый заказ'}</h1>
      <a href={editor.href}>{editor.changing ? 'К заказу' : 'Начать заново'}</a>
    </div>
    <section className="desk-check" id="desk-check" hidden aria-live="polite">
      <b>{editor.changing ? 'Проверить перед изменением' : 'Проверить перед созданием'}</b><span />
    </section>
    <script src="/uiRuntime.js" defer />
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
    case 'form': {
      const intro = renderToStaticMarkup(<>
        {!props.working && <p className="desk-safety">Заказ сохранится как черновик и не поступит в обработку.</p>}
        <Editor {...props} />
      </>);
      const review = props.editor ? renderToStaticMarkup(<>
        <div className="desk-review" hidden><div><small /><strong /></div><button type="button">Проверить</button></div>
        <script src="/deskTheme.js?v=3" defer />
      </>) : '';
      return intro + props.form.content + review;
    }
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
