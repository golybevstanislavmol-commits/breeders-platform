// Store identifiers, never a name or a 1C reference. Admin edits supply a
// verified staff identity, self-service edits use the current session.
import { createRequire } from 'node:module';
import { manager as isManager, type Role } from './roles.mts';
import type { Session } from './sessions.mts';

type Account = Pick<Session, 'role' | 'identity' | 'employee'>;
type User = Account & Pick<Session, 'token' | 'profile'>;
type Defaults = { version: string; warehouse: string; manager: string };
type Store = {
  profiles: {
    get(key: string): Defaults | null | undefined;
    set(key: string, value: Defaults | null): void;
  };
};
type Manager = { id: number; name: string; value: string; unlinked?: false };
type Missing = { name: string; unlinked: true };
type Warehouse = { id: string; name: string };
type Options = { managers: Manager[]; warehouses: Warehouse[] };
type Order = {
  draft?: boolean; repeatedFrom?: string | null;
  details: { orderWarehouse?: string; onec_manager_id?: number; managerRevision?: number };
};
type Handler = {
  store: Store; session: User; options: Options; post: boolean; b: Record<string, string>;
  send(code: number, body?: string, type?: string): void;
  redirect(path: string): void;
};
type Markup = { content: string };
type Renderer = {
  reactScreen(name: 'deskDefaults', props: Options & {
    token: string; available: boolean; first: boolean; error: string | false | undefined;
    warehouse: string | undefined; manager: string | undefined; pinned: string | undefined;
  }): Markup;
  frame(title: string, content: Markup, token: string, canCreate: boolean, role: Role): string;
};

const require = createRequire(import.meta.url);
const { reactScreen, frame }: Renderer = require('./view.cts').helpers;

function binding({ role, identity, employee }: Account) {
  identity = employee ?? identity;
  if (!isManager(role) || !identity?.id || identity.role !== role || !identity.version) return null;
  return { id: 'order-defaults/' + role + '/' + identity.id, version: identity.version };
}
export function key(session: Account) {
  return binding(session)?.id ?? null;
}
export function read(store: Store, session: Account) {
  const target = binding(session);
  if (!target) return null;
  const saved = store.profiles.get(target.id);
  return saved?.version === target.version ? saved : null;
}
export function write(store: Store, session: Account, warehouse: string, manager: string) {
  const target = binding(session);
  if (!target) throw Error('staff_identity');
  store.profiles.set(target.id, { version: target.version, warehouse, manager });
}
// A live manager can never fall back to another employee's binding.
// Keep the selectable list for leads and independent preview accounts.
const unlinked = 'Попросите администратора привязать ваш аккаунт к пользователю 1С.';
export function pin(session: Account, own?: Manager): Manager | Missing | null | undefined {
  if (session.role === 'manager') return own || ((session.employee ?? session.identity)?.live ? { name: unlinked, unlinked: true } : null);
}
// Do not carry an old binding across a change to the accounting directory.
export function resolve(store: Store, session: Account, options: Options) {
  if (!key(session)) return null;
  const saved = read(store, session);
  const pinned = pin(session, options.managers.find(m => m.id === Number((session.employee ?? session.identity).id)));
  const manager = pinned?.unlinked ? null : pinned || options.managers.find(m => m.value === saved?.manager);
  const warehouse = options.warehouses.find(w => w.id === saved?.warehouse);
  return { manager, pinned, warehouse, first: !saved, stale: !!saved && (!manager || !warehouse) };
}
export function rememberOrder(store: Store, session: Account, record: Order) {
  if (!key(session) || record.draft || record.repeatedFrom || read(store, session)) return;
  const { orderWarehouse, onec_manager_id, managerRevision } = record.details;
  if (orderWarehouse && onec_manager_id && Number.isInteger(managerRevision))
    write(store, session, orderWarehouse, onec_manager_id + ':' + managerRevision);
}

function page(session: User, options: Options, prefs: NonNullable<ReturnType<typeof resolve>>, error?: string) {
  const { role, token } = session;
  const { warehouse, manager, pinned } = prefs;
  const available = options.managers.length && options.warehouses.length && !pinned?.unlinked;
  const warning = !pinned?.unlinked && (!available ? 'Не удалось получить доступные склады или менеджеров. Попробуйте позже.' :
    prefs.stale ? 'Склад или привязка менеджера изменились. Выберите доступное значение.' : undefined);
  return frame('Настройки заказов', reactScreen('deskDefaults', {
    token, available: !!available, first: prefs.first, error: error || warning,
    warehouse: warehouse?.id, manager: manager?.value, pinned: pinned?.name,
    warehouses: options.warehouses, managers: options.managers
  }), token, false, role);
}
export function handle({ store, session, options, post, b, send, redirect }: Handler) {
  const prefs = resolve(store, session, options);
  if (!prefs) return send(403);
  if (!post) return send(200, page(session, options, prefs));
  const remember = b.action === 'remember';
  const status = (saved: boolean, code = 200) => send(code, JSON.stringify({ saved }), 'application/json');
  if (Object.keys(b).some(k => !['action', 'token', 'order_manager', 'orderWarehouse'].includes(k))) return send(422);
  if (b.action === 'reset') {
    if (prefs.first || !prefs.stale && (prefs.warehouse?.id !== b.orderWarehouse ||
        !prefs.pinned && prefs.manager?.value !== b.order_manager))
      return send(409, page(session, options, prefs, 'Настройки изменились. Проверьте текущий выбор.'));
    store.profiles.set(key(session)!, null);
    return redirect('/profile');
  }
  if (!remember && b.action !== 'save') return send(422);
  const manager = prefs.pinned || options.managers.find(m => m.value === b.order_manager);
  const warehouse = options.warehouses.find(w => w.id === b.orderWarehouse);
  if (!manager || manager.unlinked || !warehouse || b.order_manager && manager.value !== b.order_manager) {
    if (remember) return status(false, 422);
    return send(422, page(session, options, prefs, 'Проверьте склад и менеджера. Список мог измениться.'));
  }
  // A delayed first-selection request cannot overwrite explicit settings,
  // even if it was sent from another tab before the profile was updated.
  if (remember && !prefs.first) return status(false);
  write(store, session, warehouse.id, manager.value);
  if (remember) return status(true);
  session.profile.defaultsSaved = true;
  return redirect('/account');
}
