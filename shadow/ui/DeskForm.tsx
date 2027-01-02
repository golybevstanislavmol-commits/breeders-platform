import { CheckoutTerms, Contacts, type CheckoutConfig, type CheckoutRepeat, type CheckoutRules } from './CheckoutTerms';
import { ProductPicker, ProductFilters, LotDialog, type PickerProps } from './ProductDialogs';
import { Icon } from './ProductInfo';
import type { Buyer, OrderLine } from './deskTypes';

type Manager = { id: number; revision: number; name: string };
type Shadow = {
  working: boolean; itemsOnly?: boolean; settings?: unknown; priceEdit: boolean; remember?: boolean;
  pinned?: { name: string } | null; inventoryAt?: string;
  warehouses: { id: string; name: string }[];
  defaults?: { warehouse?: { id: string }; stale?: boolean; first?: boolean } | null;
  autosave?: { revision: string; draft?: unknown };
};
type Repeat = CheckoutRepeat & {
  id: number | string; href?: string; label?: string; total?: number;
  details?: { orderWarehouse?: string; kennel?: string };
  lines: OrderLine[];
};
export type DeskFormProps = PickerProps & {
  base: string; formKey: string; token: string; rules: CheckoutRules;
  cfg: CheckoutConfig & { shadow: Shadow }; client: Buyer | null;
  repeat: Repeat | null; managers: Manager[]; actorId?: number;
};

function BuyerFields({ repeat, cfg }: Pick<DeskFormProps, 'repeat' | 'cfg'>) {
  return <section className="df-box">
    <h2><span>1</span>Покупатель</h2>
    <div className="df-row" id="df-selected" hidden>
      <Icon name="person" />
      <div className="df-info" />
      {!repeat && <button type="button" className="df-link" id="df-change">Сменить</button>}
    </div>
    <div id="df-find">
      <div className="df-row">
        <input id="df-client" type="search" aria-label="№ заказа сайта или 1С, имя, телефон или питомник"
          placeholder="№ сайта или 1С, имя, телефон" maxLength={160} />
        <button type="button" className="df-link" id="df-create">+ Новый клиент</button>
      </div>
      <div className="df-results" id="df-clients" aria-live="polite" />
    </div>
    <fieldset id="df-missing" hidden disabled>
      <label>Имя и фамилия для заказа<input name="buyer_name" required maxLength={120} /></label>
    </fieldset>
    <fieldset id="df-new" hidden disabled>
      <label>Тип клиента
        <select name="kind" required defaultValue="">
          <option value="" disabled>Выберите тип клиента</option>
          <option value="breeder">Заводчик</option>
          <option value="owner">Владелец питомца</option>
        </select>
      </label>
      <Contacts />
      <div id="df-buyer-lookup" className="df-lookup" role="status" tabIndex={-1} hidden />
    </fieldset>
    <fieldset id="df-kennels" hidden disabled inert={cfg.shadow.itemsOnly}>
      <details className="desk-kennel">
        <summary>Название питомника</summary>
        <label>Название питомника
          <input name="kennel_names" readOnly={cfg.shadow.itemsOnly} maxLength={150} aria-describedby="df-kennel-help" />
          <small id="df-kennel-help">Несколько названий через точку с запятой</small>
        </label>
      </details>
    </fieldset>
  </section>;
}

function OrderSettings({ cfg, managers, repeat, actorId, rules }: DeskFormProps) {
  const { pinned, warehouses, defaults, remember, inventoryAt } = cfg.shadow;
  const manager = managers.find(m => m.id === actorId);
  const current = defaults?.warehouse?.id || repeat?.details?.orderWarehouse;
  const linked = !!(repeat?.editVersion && repeat.change?.linked && current);
  const selected = warehouses.find(w => w.id === current);
  const locked = linked || !warehouses.length;
  return <section className="df-box desk-settings" data-approved-only="">
    <h2><span>2</span>Данные заказа</h2>
    {pinned ? <p>Менеджер 1С · <b>{pinned.name}</b></p> : managers.length > 0 && <label>Менеджер 1С
      <select name="order_manager" required defaultValue={manager ? manager.id + ':' + manager.revision : ''}>
        {!manager && <option value="" disabled>Выберите</option>}
        {managers.map(m => <option value={m.id + ':' + m.revision} key={m.id}>{m.name}</option>)}
      </select>
    </label>}
    {!managers.length && <p className="df-warning">Нет менеджеров с действующей привязкой к 1С.</p>}
    <label>Склад заказа
      <select name="orderWarehouse" disabled={locked} required={!locked} defaultValue={selected?.id ?? ''}>
        {(!linked || !selected) && <option value="">{linked && current ? rules.warehouseLabel(current) :
          warehouses.length ? 'Выберите' : 'Нет связи со складами 1С'}</option>}
        {warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
      </select>
    </label>
    {defaults && <small className="desk-defaults">
      <span role="status" data-remember={remember ? '' : undefined}>{defaults.stale ?
        'Склад или привязка менеджера изменились. Обновите настройки.' :
        remember ? 'Первый выбор склада и менеджера сохраним для новых заказов.' :
        defaults.first ? 'Склад и менеджера можно задать в профиле.' : 'Изменения действуют только для этого заказа.'}</span>
      <a href="/profile" target="_blank" rel="noopener">Настройки заказов ↗</a>
    </small>}
    <small id="df-stock-info" data-at={inventoryAt} />
    <small>{linked ? 'Склад зафиксирован в проведённом заказе 1С.' :
      'Склад определяет остатки и доступные серии. Пункт выдачи выбирается отдельно.'}</small>
  </section>;
}

function Summary({ cfg, base, repeat, client, rules }: DeskFormProps) {
  const changing = !!repeat?.editVersion;
  const pending = !!(repeat && client?.pending);
  return <aside className="df-box df-total" tabIndex={-1}>
    <h2>{pending ? 'Состав заявки' : 'Сумма заказа'}</h2>
    <div id="df-buyer" />
    <span className="desk-mount" id="df-buyer-city" />
    <small id="df-routing" hidden />
    {changing && !!repeat.total && repeat.total > 0 && <div className="df-row df-before">
      <span>До изменений</span><b>{rules.rub(repeat.total)}</b>
    </div>}
    <div id="df-summary" aria-live="polite" />
    <section className="desk-check" id="desk-check" hidden aria-live="polite" />
    <small className="df-warning" id="df-blocked" role="status" hidden />
    <div id="df-error" role="alert" tabIndex={-1} hidden />
    {!repeat && <button type="button" className="df-link" id="df-phone-conflict" aria-controls="df-buyer-lookup" hidden>
      Номер уже есть в базе · К покупателю ↑
    </button>}
    <a id="df-verify" href={changing ? repeat.href : base} target="_blank" rel="noopener" hidden>
      Проверить {changing ? 'заказ' : 'список'} в новой вкладке ↗
    </a>
    {cfg.shadow.itemsOnly && <p>Новый состав и сумма появятся в заказе после подтверждения 1С.</p>}
    <button type="submit" className="df-submit" disabled>
      {changing ? 'Сохранить изменения' : cfg.shadow.working ? 'Создать заказ' : 'Сохранить черновик'}
    </button>
    {!cfg.shadow.working && <p className="desk-safety">{pending ?
      'Заявка сохранится как черновик и не поступит в обработку.' :
      'Заказ сохранится как черновик и не поступит в обработку.'}</p>}
  </aside>;
}

export function DeskForm(props: DeskFormProps) {
  const { cfg, rules, token, formKey, client, repeat, base, paths, sorts } = props;
  const { shadow } = cfg;
  const changing = !!repeat?.editVersion;
  const autosave = changing && shadow.autosave;
  const dynamic = cfg.courier && cfg.delivery?.enabled;
  const shipping = dynamic || !shadow.settings ? '' : rules.deliveryPrice(cfg, 'courier', 0);
  return <>
    <link rel="stylesheet" href="/deskForm.css?v=25" />
    <link rel="stylesheet" href="/deskLots.css?v=2" />
    {cfg.courier && <>
      <link rel="stylesheet" href="/deliveryCheckout.css?v=2" />
      <script defer src="/deliveryCheckout.js?v=10" />
    </>}
    <form className="df" method="post" action={base + '/new'} autoComplete="off" data-base={base}
      data-shadow="" data-draft-only={shadow.working ? undefined : ''} data-trial-edit={changing ? '' : undefined}
      data-items-only={shadow.itemsOnly ? '' : undefined} data-price-edit={shadow.priceEdit ? '' : undefined} data-kennel={changing ? repeat.details?.kennel ?? '' : undefined}
      data-delivery={shipping} data-free={dynamic ? '' : cfg.free_from ?? ''} data-client={JSON.stringify(client)}
      data-stores={JSON.stringify(rules.stores.map(id => [id, rules.warehouseLabel(id)]))}>
      <input type="hidden" name="token" value={token} />
      <input type="hidden" name="key" value={formKey} />
      <input type="hidden" name="revision" value="shadow" />
      <input type="hidden" name="subject" />
      <input type="hidden" name="first_phone" />
      {repeat && <input type="hidden" name="repeat_id" value={repeat.id} data-lines={JSON.stringify(repeat.lines)} />}
      <noscript>Для оформления заказа включите JavaScript в браузере.</noscript>
      {autosave && <div className="df-draft" id="df-draft" data-version={repeat.editVersion}
        data-revision={autosave.revision} data-snapshot={JSON.stringify(autosave.draft || null)} />}
      <div className="df-main">
        {changing ? <div className="df-repeat">
          <b>{shadow.working ? 'Заказ' : 'Черновик заказа'} · Версия {repeat.editVersion}</b>
          <span>{shadow.itemsOnly ? 'Можно изменить товары, количество и цены. Покупатель, получение и комментарии закреплены за заказом.' :
            'Проверьте цены, остатки и способ получения.'}</span>
        </div> : repeat && <div className="df-repeat">
          <b>Повтор заказа <a href={repeat.href || base + '/' + repeat.id} target="_blank" rel="noopener">
            {repeat.label || '№ ' + repeat.id}
          </a></b>
          <span>{client?.pending ? 'Проверьте состав заявки. Исходный заказ останется без изменений.' :
            'Цены обновлены. Исходный заказ останется без изменений.'}</span>
        </div>}
        <BuyerFields repeat={repeat} cfg={cfg} />
        <small id="df-pending" hidden>Сохраним заявку без цен. Оформление доступно после одобрения.</small>
        <OrderSettings {...props} />
        <section className="df-box">
          <h2><span>3</span>Товары</h2>
          <div id="df-series-notice" tabIndex={-1} role="status" hidden />
          <ProductPicker purpose="order" paths={paths} sorts={sorts} />
          <div id="df-cart" />
        </section>
        <CheckoutTerms cfg={cfg} repeat={repeat} rules={rules} itemsOnly={!!shadow.itemsOnly} />
      </div>
      <Summary {...props} />
    </form>
    <ProductFilters />
    <LotDialog />
    {autosave && <script src="/deskDraft.js?v=10" defer />}
    <script src="/deskAddress.js?v=3" defer />
    {!shadow.itemsOnly && <script src="/deskNotes.js?v=4" defer />}
    <script src="/deskFilters.js?v=2" defer />
    <script src="/deskLots.js?v=4" defer />
    <script src="/deskPhone.js" defer />
    <script src="/deskForm.js?v=46" defer />
  </>;
}
