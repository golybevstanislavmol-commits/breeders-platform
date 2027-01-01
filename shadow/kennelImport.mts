import { createRequire } from 'node:module';
import labels from '../src/services/clientLabels.js';
import { patterns } from '../src/onec/commentStats.js';
import { archiveAddress } from './archiveAddress.mts';
import { fillContacts } from './archiveContactBook.mts';
import { archiveRows, scope, singleOwner, v2BuyerOrders, type Buyer, type Db, type Entry, type History, type Index, type Store } from './addressImport.mts';
import { historicalNames, commentKennels, kennelName, enteredNames, limit } from './kennelName.mts';

const require = createRequire(import.meta.url);
export const marker = 'customer-import/kennels/v1';
export type Contact = { contactId: number; phone: string; name?: string; kennel?: string; id?: never; orders: Entry[] };
type Source = 'user' | 'contact' | 'account' | 'desk';
export type Change = { id: number; phone: string; epoch?: number | string; kennel: string; target: Source; edited?: boolean; prior?: string };
type ArchiveBook = Parameters<typeof fillContacts>[1][number];
type Candidate = { values: string[]; comments: string[]; name: string; buyer: Buyer | Contact };
type Personal = { version: string; data?: { name?: string } };
const { directory }: { directory(index: Index): (Contact | Buyer)[] } = require('./clients.cts');

// This never edits a public kennel site, an application, an order or an
// access decision. Automatic backfill only fills empty titles. Reviewed
// additions must preserve the exact prefix. Only profile edits may replace it.
const targets: Record<Source, [string, string]> = {
  user: ['public.users', `u.access_epoch=p.epoch AND NOT u.is_admin AND u.staff_login IS NULL
    AND u.role='breeder' AND u.phone IN (p.phone,substr(p.phone,2))`],
  contact: ['public.archive_contacts', `u.phone=p.phone AND NOT u.suspect AND u.disposition IN ('pending','customer')`],
  desk: ['v2.desk_clients', "u.phone=p.phone AND u.kind='breeder'"],
  account: ['v2.client_accounts', "u.phone=p.phone AND u.kind='breeder' AND u.epoch=p.epoch"]
};
export async function save(db: Db, changes: Change[]) {
  const updated: Change[] = [];
  for (const target of Object.keys(targets) as Source[]) {
    const rows = changes.filter(row => row.target === target);
    if (!rows.length) continue;
    const [table, guard] = targets[target];
    const result = await db.query<{ id: number; kennel: string }>(`UPDATE ${table} u SET kennel=p.kennel
      FROM jsonb_to_recordset($1::jsonb) p(id int,phone text,epoch int,kennel text,edited boolean,prior text)
      WHERE u.id=p.id AND (p.edited OR
        (coalesce(u.kennel,'')=p.prior AND (p.prior='' OR starts_with(p.kennel,p.prior||'; '))) OR
        (p.prior IS NULL AND coalesce(trim(u.kennel),'')='')) AND ${guard}
      RETURNING u.id,u.kennel`, [JSON.stringify(rows)]);
    const ids = new Map(result.rows.map(r => [r.id, r.kennel]));
    updated.push(...rows.filter(r => ids.get(r.id) === r.kennel));
  }
  return updated;
}

// Publish fresh rows to the current directory and any in-flight history
// generation. Do not trigger another read from 1C.
type Generation = { customers: Buyer[]; contacts: { id: number; phone: string; kennel: string }[] };
export function applyKennels(data: Generation, rows: Change[]) {
  const users = new Map(rows.filter(r => r.target !== 'contact').map(r => [r.id, r]));
  const contacts = new Map(rows.filter(r => r.target === 'contact').map(r => [r.id, r]));
  data.customers = data.customers.map(u => {
    const row = users.get(u.id);
    return row?.phone === u.phone && row.epoch === u.epoch && (!u.kennel || row.edited || row.prior === u.kennel) ? { ...u, kennel: row.kennel } : u;
  });
  data.contacts = data.contacts.map(c => {
    const row = contacts.get(c.id);
    return row?.phone === c.phone && (!c.kennel || row.prior === c.kennel) ? { ...c, kennel: row.kennel } : c;
  });
  return !!rows.length;
}

// Site titles are evidence only when the buyer explicitly selected that
// buyer's site on an order. A business title is never a pet's nickname.
const orderSql = `WITH people AS (
    SELECT * FROM jsonb_to_recordset($1::jsonb) p(uid int,phone text,kind text,ids int[],contact text)
  )
  SELECT p.uid,k.title AS kennel,o.comment,o.details->>'orderNote' AS note,o.created_at AS placed,o.id
  FROM people p JOIN public.orders o ON o.user_id=p.uid AND o.id=ANY(p.ids)
    LEFT JOIN public.kennel_sites k ON k.user_id=p.uid AND k.id::text=o.details->>'kennelId'
  WHERE p.kind='breeder' AND o.status IN ('new','confirmed','shipped','delivered')
    AND o.cancel_request_id IS NULL AND coalesce(o.details->>'kind','breeder')='breeder'
    AND coalesce(o.details->>'for_other','false')='false' AND coalesce(o.details->>'recipientOther','false')='false'
  UNION ALL
  SELECT p.uid,o.details->>'kennel',o.details->>'comment',o.details->>'orderNote',o.created_at,o.id
  FROM people p ${v2BuyerOrders}
    AND p.kind='breeder'
    AND o.details->>'buyer_phone'=p.phone AND coalesce(o.details->>'recipientOther','false')='false'
  ORDER BY placed DESC,id DESC`;

function add(row: Candidate | undefined, title: string | null | undefined, ...notes: (string | null)[]) {
  if (!row) return;
  const own = labels.searchKey(row.name);
  const allowed = (name: string) => !!name && !(' ' + own + ' ').includes(' ' + labels.searchKey(name) + ' ');
  const found = notes.flatMap(commentKennels).filter(allowed);
  row.comments.push(...found);
  row.values.push(...(title || '').split(';').map(kennelName).filter(allowed), ...found);
}

export function changeFor(buyer: Buyer | Contact, kennel: string): Change {
  const phone = buyer.phone;
  if (buyer.id === undefined) return { id: buyer.contactId, phone, target: 'contact', kennel };
  const target = buyer.deskCreated ? 'desk' : buyer.applicationApproved && 'confirmedMatch' in buyer ? 'account' : 'user';
  return { id: buyer.id, phone, epoch: buyer.epoch, target, kennel };
}

export function population(index: Index) {
  const buyers = new Map<number, Buyer | Contact>();
  const { people, archive } = scope(index);
  const candidates = new Map<number, Candidate>(), contacts = new Map<number, Contact>();
  // A negative key only denotes a contact within this batch. An unregistered
  // contact has no personal login and never acquires one through this import.
  for (const buyer of directory(index)) {
    const user = buyer.id !== undefined;
    if (user && (buyer.role === 'owner' || buyer.roleConflict)) continue;
    const key = user ? buyer.id : -buyer.contactId;
    if (!user) {
      contacts.set(key, buyer);
      people.push({ uid: key, phone: buyer.phone, kind: 'breeder', guest: true, subject: 'c' + buyer.contactId,
        ids: [], contact: 'c' + buyer.contactId });
    }
    buyers.set(key, buyer);
    if (!buyer.kennel?.trim()) candidates.set(key, { buyer, name: buyer.name || '', values: [], comments: [] });
    for (const e of user ? index.forUser(buyer.id) : buyer.orders) {
      if (e.origin !== 'archive' || !e.sale || e.duplicate || e.needsReview ||
          (user ? e.uid !== buyer.id : !!e.uid) || !singleOwner(e.order, buyer.phone)) continue;
      if (e.order.id < 0) {
        const candidate = candidates.get(key);
        const labels = e.order.kennelLabels ?? [];
        if (candidate) {
          add(candidate, labels.join(';'));
          candidate.comments.push(...labels);
        }
      } else if (!user) archive.push({ uid: key, phone: buyer.phone, id: e.order.id });
    }
  }
  return { buyers, people, archive, candidates, contacts };
}

async function plan(db: Db, store: Store, index: Index) {
  const { buyers, people, archive, candidates, contacts } = population(index);
  const addresses: ArchiveBook[] = [];
  const counts = { buyers: buyers.size, existing: buyers.size - candidates.size, tooLong: 0, multiple: 0, titles: 0, fromComments: 0, profiles: 0, contacts: 0,
    archiveOrders: 0, withNote: 0, kennelInNote: 0, addressInNote: 0, recognizedNote: 0, withAddress: 0,
    withoutAddress: 0, linkedWithNote: 0, linkedMarked: 0, linkedRecognized: 0 };
  type Title = { uid: number; kennel: string | null; comment: string | null; note: string | null };
  for (const row of (await db.query<Title>(orderSql, [JSON.stringify(people)])).rows)
    add(candidates.get(row.uid), row.kennel, row.comment, row.note);
  for await (const row of archiveRows(db, archive)) {
    counts.archiveOrders++;
    if (row.address?.trim()) counts.withAddress++;
    if (row.note?.trim()) {
      counts.withNote++;
      if (row.uid > 0) counts.linkedWithNote++;
      if (patterns.kennel.test(row.note)) counts.kennelInNote++;
      if (patterns.address.test(row.note)) {
        counts.addressInNote++;
        if (row.uid > 0) counts.linkedMarked++;
      }
      if (archiveAddress({ note: row.note })) {
        counts.recognizedNote++;
        if (row.uid > 0) counts.linkedRecognized++;
        if (!row.address?.trim()) counts.withoutAddress++;
      }
    }
    // V1 projected the first quoted title from the note, even when it
    // belonged to the recipient. Re-evaluate that source just once.
    const label = patterns.kennel.test(row.note ?? '') ? null : row.kennel;
    add(candidates.get(row.uid), label, row.note, row.extra);
    const contact = contacts.get(row.uid);
    if (contact) {
      const address = archiveAddress(row);
      if (address) addresses.push({ contactId: contact.contactId, phone: contact.phone, orderId: row.id, at: row.at, address });
    }
  }
  const updates: Change[] = [], fromComments = new Set<Change>();
  const { lookup } = require('./liveAccess.cts');
  for (const { buyer, values, comments } of candidates.values()) {
    let name = historicalNames(values).join('; ');
    if (buyer.id !== undefined && !buyer.guest) {
      const profile = store.profiles.get('personal/live/' + buyer.id + '/breeder') as Personal | null;
      if (profile?.data?.name?.trim()) {
        const current = await lookup(db, { id: buyer.id });
        if (current?.identity.version === profile.version && current.identity.role === 'breeder' &&
            current.identity.epoch === String(buyer.epoch) && current.user.phone === buyer.phone) {
          name = enteredNames({ name: profile.data.name }, 'name');
          if (!name) continue;
        }
      }
    }
    if (!name) continue;
    if (name.length > limit) {
      counts.tooLong++;
      continue;
    }

    const change = changeFor(buyer, name);
    updates.push(change);
    if (comments.length && historicalNames(comments).some(t => name.split('; ').includes(t))) fromComments.add(change);
  }
  const saved = await save(db, updates);
  counts.fromComments = saved.filter(r => fromComments.has(r)).length;
  for (const change of saved) {
    const n = change.kennel.split('; ').length;
    counts.titles += n;
    if (n > 1) counts.multiple++;
  }
  counts.contacts = saved.filter(r => r.target === 'contact').length;
  counts.profiles = saved.length - counts.contacts;
  const contactBook = await fillContacts(db, addresses);
  return { saved, report: { ...counts, contactBook } };
}

export type DirectoryHistory = History & { kennelsChanged?(rows: Change[]): void };
type Identity = { id: string; live: boolean; role: string; version: string; epoch: string; customerId: number };

// A profile edit and its search directory value must commit together.
// The canonical application and the original order comments stay intact.
export async function editTitles(store: Store, history: DirectoryHistory, identity: Identity, buyer: Buyer,
    kennel: string, current: () => boolean, apply: () => void) {
  if (!identity.live || identity.role !== 'breeder' || identity.customerId !== buyer.id || buyer.guest ||
      identity.id !== String(buyer.id) || identity.epoch !== String(buyer.epoch) ||
      !kennel || enteredNames({ name: kennel }, 'name') !== kennel) return false;
  const changed = await store.withProfile(async db => {
    const user = await require('./liveAccess.cts').validate(db, identity);
    if (!user || user.id !== buyer.id || user.phone !== buyer.phone || !current()) return;
    const [row] = await save(db, [{ id: buyer.id, phone: buyer.phone, epoch: buyer.epoch, kennel,
      target: identity.version.startsWith('signup/') ? 'account' : 'user', edited: true }]);
    if (!current()) throw Error('expired');
    return row;
  }, row => {
    if (row) apply();
  });
  if (!changed) return false;
  history.kennelsChanged?.([changed]);
  return true;
}

export async function backfill(store: Store, history: DirectoryHistory) {
  if (store.profiles.get(marker)) return;
  const result = await store.withProfile(async db => {
    if (store.profiles.get(marker)) return;
    const index = history.current();
    if (!index?.cards.size) throw Error('index');
    const prepared = await plan(db, store, index);
    if (history.current() !== index) throw Error('generation');
    return prepared;
  }, result => {
    if (result) store.profiles.set(marker, result.report);
  });
  if (!result) return;
  history.kennelsChanged?.(result.saved);
  console.log('V2 directory import complete ' + JSON.stringify(result.report));
  return result.report;
}
