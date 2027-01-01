import { renderToStaticMarkup } from 'react-dom/server';

type Defaults = {
  token: string; available: boolean; first: boolean; error?: string;
  warehouse?: string; manager?: string; pinned?: string;
  warehouses: { id: string; name: string }[]; managers: { value: string; name: string }[];
};
export function deskDefaults({ token, available, first, error, warehouse, manager, pinned, warehouses, managers }: Defaults) {
  return renderToStaticMarkup(<div className="ll-dash">
    <a href="/account">← Мой кабинет</a>
    <h1>Настройки заказов</h1>
    <p>Склад и менеджер 1С подставятся в новые заказы и повторы. Уже созданные заказы останутся без изменений.</p>
    {error && <p role="alert">{error}</p>}
    <form className="panel" method="post" action="/profile" autoComplete="off">
      <input type="hidden" name="token" value={token} />
      <label>Склад заказа
        <select name="orderWarehouse" required defaultValue={warehouse ?? ''}>
          <option value="" disabled>Выберите склад</option>
          {warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select>
      </label>
      {pinned != null ? <p>Менеджер 1С · <b>{pinned}</b></p> : <label>Менеджер 1С
        <select name="order_manager" required defaultValue={manager ?? ''}>
          <option value="" disabled>Выберите менеджера</option>
          {managers.map(m => <option key={m.value} value={m.value}>{m.name}</option>)}
        </select>
      </label>}
      <div className="actions">
        <button name="action" value="save" disabled={!available}>Сохранить</button>
        {!first && <button name="action" value="reset" className="quiet" formNoValidate>Сбросить выбор</button>}
      </div>
    </form>
    <p className="ll-hint">Для разового изменения выберите другое значение в форме заказа. Настройки профиля сохранятся.</p>
  </div>);
}
