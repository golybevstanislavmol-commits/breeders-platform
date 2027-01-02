import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { ref } from '../src/onec/identity.js';
import { manager } from './roles.mts';
import type { Session } from './sessions.mts';
import type { Entry } from './staffOrder.mts';

const require = createRequire(import.meta.url);
type Manager = { id: number; name?: string; ref?: string | null; revision?: number };
type Assignment = { key: string; name: string; ownerOnly?: boolean };
type Viewer = Pick<Session, 'role' | 'identity' | 'admin' | 'employee'>;
type Defaults = typeof import('./deskDefaults.mts');
type Preferences = Parameters<Defaults['read']>[0];
export type Client = {
  id?: number; contactId?: number | null; subject?: string;
  name?: string; phone?: string | null; kennel?: string; city?: string; verified?: readonly string[];
};
export type AssignmentIndex = {
  owners?: ReadonlyMap<string, { id: number; admin?: boolean }> | null;
  managers?: ReadonlyMap<number, Manager | null>;
  byManagerRef?: ReadonlyMap<string, Manager | null>;
  cards?: ReadonlyMap<number, Client>;
};
type Index = AssignmentIndex | null | undefined;

// Resolve permanent ownership by subject, never by phone. An explicit removal
// in the imported journal overrides the original desk order. Contact bans
// and temporary coverage are applied separately by each consumer.
export const permanentManager = "coalesce(a.manager,CASE WHEN l.subject IS NULL THEN d.manager ELSE l.manager END)";
export const assignedSubjects = `WITH latest AS (
  SELECT DISTINCT ON(subject) subject,manager,result FROM public.analytics_actions
    WHERE subject=ANY($1::text[]) ORDER BY subject,id DESC
  ) SELECT s.subject,l.result,${permanentManager} AS manager
  FROM unnest($1::text[]) s(subject) LEFT JOIN latest l USING(subject)
  LEFT JOIN v2.client_assignments a USING(subject)
  LEFT JOIN v2.desk_clients d ON 'u'||d.id=s.subject`;

// Selection keys only. They never grant access to a client or order.
const staff = (user: Manager | null | undefined): Assignment | null => user ? { key: 'u' + user.id, name: user.name || 'Сотрудник № ' + user.id } : null;
export function current(index: Index, session: Viewer) {
  const identity = session?.admin ? session.employee : session?.identity;
  if (!identity?.live || identity.role !== session.role || !manager(session.role)) return null;
  return staff(index?.managers?.get(Number(identity.id)));
}

// This is a list filter, never an authorisation check. A preview account
// has no employee ID. Its own saved, revision-checked choice can filter orders.
export function orderViewer(index: Index, session: Viewer, store?: Preferences | null) {
  const mine = current(index, session);
  if (mine || !store || session.employee || session.identity?.live || !manager(session.role)) return mine;
  // Resolve lazily because desk defaults use the shared view.
  const { read }: Defaults = require('./deskDefaults.mts');
  const choice = read(store, session)?.manager;
  if (!choice) return null;
  const user = index?.managers?.get(Number(choice.split(':')[0]));
  return user?.ref && Number.isInteger(user.revision) && choice === user.id + ':' + user.revision ? staff(user) : null;
}

export function client(index: Index, u: Client): Assignment | null {
  if (index?.owners === null) return { key: 'unknown', name: 'Нет данных' };
  // A guest linked by desk_contact_id shares the archive contact's assignment.
  // A coincident telephone, account name or order manager is never a link.
  const subject = u.contactId ? 'c' + u.contactId : u.subject || 'u' + u.id;
  const owner = index?.owners?.get(subject);
  if (!owner) return null;
  if (owner.admin) return { key: 'admin', name: 'Администратор' };
  return staff(index?.managers?.get(owner.id)) || { key: 'inactive', name: 'Сотрудник недоступен' };
}

export function order(index: Index, e: Partial<Entry>): Assignment | null {
  const row = e.row?.order, doc = e.order, d = row?.details;
  const manager = ref(e.managerRef) || ref(row?.onec_manager_ref) || ref(d?.managerRef) || ref(doc?.managerRef);
  if (manager) {
    // A saved 1C reference takes precedence over a possibly reassigned
    // local id. Keep unmapped identities distinct without exposing GUIDs.
    const linked = index?.byManagerRef?.get(manager);
    if (linked) return staff(linked);
    return {
      key: 'r' + createHash('sha256').update(manager).digest('hex').slice(0, 20),
      name: e.manager || 'Менеджер 1С'
    };
  }
  const id = row?.onec_manager_id ?? d?.onec_manager_id ?? doc?.managerId;
  if (id == null || !Number.isSafeInteger(id) || id < 1) {
    // Until the desk has assigned a 1C manager, use only the verified buyer's
    // current owner to group shop orders. Never persist this as a 1C ID.
    const u = (e.pricing || e.origin === 'v2' && e.channel === 'shop') && e.uid && index?.cards?.get(e.uid);
    const assigned = u && client(index, u);
    return assigned ? { ...assigned, ownerOnly: true } : null;
  }
  return staff(index?.managers?.get(id)) || { key: 'u' + id, name: e.manager || 'Сотрудник недоступен' };
}
