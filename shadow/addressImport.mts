import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { parse, type DeliveryAddress } from './addressRules.mts';
import { archiveAddress } from './archiveAddress.mts';
import { mergeAddresses, type BookAddress } from './addressMerge.mts';
import { read, replace, type AddressBook } from './shopAddresses.mts';

type Buyer = { id: number; name?: string; kennel?: string; deskCreated?: boolean; applicationApproved?: boolean; roleConflict?: boolean; phone: string; role?: string; guest?: boolean; convertedGuest?: boolean; matchedContact?: string; epoch: number | string };
type Archive = { kennelLabels?: string[]; id: number; primary: string; shared: boolean; phones: string[]; city: string; street: string };
type Entry = { uid: number; date: string; duplicate?: string; needsReview?: boolean } & (
  { origin: 'archive'; order: Archive; sale: boolean } |
  { origin: 'site'; row: { order: { id: number; user_id: number; details: unknown } } }
);
type Index = { cards: Map<number, Buyer>; contactAccount?(phone: string): Buyer | undefined; forUser(uid: number): Entry[] };
type Db = { query<T>(sql: string, params: string[]): Promise<{ rows: T[] }> };
type Profiles = { get(name: string): unknown; set(name: string, value: unknown): void };
type Store = { profiles: Profiles; withProfile<T>(work: (db: Db) => Promise<T>, apply: (result: T) => void): Promise<T> };
type Personal = AddressBook & { addressImportStamp?: string };
type Profile = { version: string; data: Personal };
type Pending = { stamp: string; addresses: BookAddress[] };
type Purchase = { uid: number; at: string; address: BookAddress };
type Row = DeliveryAddress & { id: number; label?: string; uid: number; at: string; raw?: string; source: 'site' | 'v2' };
type Extract = { address: string | null; note: string | null; delivery: string | null; extra: string | null };
type Archived = Extract & { id: number; kennel: string | null; uid: number; at: string };
const require = createRequire(import.meta.url);
const { stamp }: { stamp(u: Buyer): string } = require('./history.cts');
const { eligibleDeliveries, deliveryFields }: { eligibleDeliveries(): string; deliveryFields: string } = require('./deskBuyers.cts');

const marker = 'address-import/orders/v1';
const pendingKey = (id: number) => marker + '/' + id;
export const liveKey = (buyer: Buyer) => 'personal/live/' + buyer.id + '/' + buyer.role;

export type { Db, Store, History, Buyer, Index, Entry };
export function singleOwner(o: Archive, phone: string) {
  return !o.shared && o.primary === phone && o.phones.length === 1 && o.phones[0] === phone;
}

// Start with the same visible purchases as /purchases. Never attach orders
// by a name, address, secondary telephone or unverified contact match.
export function scope(index: Index, buyers: Iterable<Buyer> = index.cards.values()) {
  const people = [], archive = [], direct: Purchase[] = [];
  for (const buyer of buyers) {
    const { id: uid, phone, role, guest } = buyer;
    const ids: number[] = [];
    for (const entry of index.forUser(uid)) {
      if (entry.uid !== uid || entry.duplicate || entry.needsReview) continue;
      if (entry.origin === 'site') {
        if (entry.row.order.user_id === uid) ids.push(entry.row.order.id);
        continue;
      }
      const o = entry.order;
      if (!entry.sale || !singleOwner(o, phone)) continue;
      if (o.id > 0) archive.push({ uid, phone, id: o.id });
      else {
        const address = read({ city: o.city, street: o.street });
        if (address) direct.push({ uid, at: entry.date, address });
      }
    }
    const contact = buyer.matchedContact && index.contactAccount?.(phone)?.id === uid ? buyer.matchedContact : null;
    people.push({ uid, phone, kind: role, guest: !!guest, subject: 'u' + uid, ids, contact });
  }
  return { people, archive, direct };
}

const buyerOrders = (staff: boolean) => `JOIN v2.orders o ON o.kind=p.kind AND (o.user_id=p.uid OR
      o.user_id IS NULL AND o.channel='desk' AND o.details->>'buyerSubject'=p.contact
        AND o.details->>'buyer_phone'=p.phone AND coalesce(o.details->>'kind',o.kind)=o.kind)
    WHERE ${staff ? "o.channel='desk'" : 'NOT o.acting'} AND o.status IN ('new','confirmed','warehouse','to_ship','prepared','shipped','delivered')`;

export const v2BuyerOrders = buyerOrders(false);

// Only selected fields leave PostgreSQL. For V1, include local corrections
// from the very same order projection as the customer history.
function siteSql(staff: boolean, single: boolean) {
  // A confirmed desk order placed by an acting staff member is a real
  // delivery. Preview carts and drafts never reach the ledger.
  const label = staff ? `coalesce(nullif(trim(d->>'addr_label'),''),CASE WHEN source='site' THEN a->>'label' END)` : 'NULL::text';
  return `WITH selected AS (
    SELECT * FROM jsonb_to_recordset($1::jsonb)
      AS p(subject text, uid int, phone text, kind text, guest boolean, ids int[], contact text)
  ), edits AS (SELECT * FROM jsonb_to_recordset($2::jsonb) AS e(id int, details jsonb)),
  history AS (
    SELECT p.subject,p.uid,p.phone,o.id,o.created_at,coalesce(e.details,o.details) AS d,
      (o.created_by IS NULL AND NOT p.guest) AS own, 'site' AS source,
      CASE WHEN e.id IS NULL THEN o.address END AS line
    FROM selected p JOIN public.orders o ON o.user_id=p.uid AND o.id=ANY(p.ids)
    LEFT JOIN edits e ON e.id=o.id
    WHERE o.status IN ('new','confirmed','shipped','delivered') AND o.cancel_request_id IS NULL
      ${staff ? "AND o.created_by IS NOT NULL AND coalesce(o.details->>'kind',p.kind)=p.kind" : ''}
      ${single ? 'AND false' : ''}
    UNION ALL
    SELECT CASE WHEN o.user_id IS NULL THEN p.contact ELSE p.subject END,
      p.uid,p.phone,o.id,o.created_at,o.details,false,'v2',NULL
    FROM selected p ${buyerOrders(staff)} ${single ? 'AND o.id=$3' : ''}
  ), ${eligibleDeliveries()}
  SELECT uid,id,source,created_at AS at,${label} AS label,${deliveryFields},NULL::text AS raw FROM eligible
  UNION ALL
  SELECT uid,id,source,created_at AS at,${label} AS label,NULL,NULL,NULL,NULL,NULL,NULL,coalesce(nullif(d->>'address',''),line)
  FROM deliveries WHERE source='site' AND coalesce(d->>'method','courier') IN ('courier','delivery')
    AND (nullif(trim(a->>'street'),'') IS NULL OR nullif(trim(a->>'city'),'') IS NULL)
  ORDER BY at DESC, id DESC`;
}

// Read the original fields for every linked order. The legacy extraction
// table covered only a subset and kept a single delivery per destination.
const archiveSql = `SELECT p.uid,o.id,o.data->>'kennel' AS kennel,o.ordered AT TIME ZONE 'Europe/Moscow' AS at,
    o.data->>'address' AS address,o.data->>'note' AS note,
    o.data->>'delivery' AS delivery,o.data->>'extra' AS extra
  FROM jsonb_to_recordset($1::jsonb) AS p(uid int,phone text,id int)
  JOIN public.archive_orders o ON o.id=p.id AND o.phones=ARRAY[p.phone]
  JOIN public.archive_contacts c ON c.phone=p.phone
  WHERE (c.disposition='customer' OR (c.disposition='pending' AND NOT c.suspect))
    AND o.posted AND o.total>0 AND NOT (o.data ? 'redacted')
    AND NOT coalesce((o.data->'service') ? p.phone,false)
  ORDER BY o.ordered DESC,o.id DESC`;

export async function* archiveRows(db: Db, orders: { uid: number; phone: string; id: number }[]) {
  for (let i = 0; i < orders.length; i += 1000) {
    const batch = orders.slice(i, i + 1000);
    const { rows } = await db.query<Archived>(archiveSql, [JSON.stringify(batch)]);
    yield* rows;
  }
}

export function normaliseSaved(personal: Personal) {
  return (personal.addresses ?? []).map(address => {
    if (address.city) return address;
    const parsed = parse(address.street);
    if (!parsed || !read(parsed)) return address;
    return { ...address, city: parsed.city, street: parsed.street, flat: address.flat || parsed.flat,
      entrance: address.entrance || parsed.entrance, floor: address.floor || parsed.floor,
      intercom: address.intercom || parsed.intercom };
  });
}

function fill(personal: Personal, book: Pending) {
  const combined = mergeAddresses(normaliseSaved(personal), book.addresses);
  replace(personal, combined.map(a => ({ ...a, id: a.id || randomUUID() })));
  personal.addressImportStamp = book.stamp;
}

// Users without a materialized profile get a sealed initial book, not a
// login or a permission grant. Consume it exactly once, after authentication.
// Preview sessions may only edit their own copy.
export function importBook(profiles: Profiles, buyer: Buyer, personal: Personal, preview: boolean) {
  const signature = stamp(buyer);
  if (personal.addressImportStamp === signature) return false;
  if (preview) {
    const existing = profiles.get(liveKey(buyer)) as Profile | null;
    if (existing?.data?.addressImportStamp === signature) {
      replace(personal, (existing.data.addresses ?? []).map(a => ({ ...a, id: randomUUID() })));
      personal.addressImportStamp = signature;
      return true;
    }
  }
  const pending = profiles.get(pendingKey(buyer.id)) as Pending | null;
  if (pending?.stamp !== signature) return false;
  fill(personal, pending);
  if (!preview) profiles.set(pendingKey(buyer.id), null);
  return true;
}

export async function orderRows(db: Db, index: Index, original: Index,
    people: ReturnType<typeof scope>['people'], staff = false, orderId?: number) {
  if (!people.length) return [];
  const edits: { id: number; details: unknown }[] = [];
  if (index !== original) {
    for (const { uid } of people) {
      const before = original.forUser(uid);
      index.forUser(uid).forEach((entry, i) => {
        if (entry.origin !== 'site' || entry === before[i]) return;
        const { id, details } = entry.row.order;
        edits.push({ id, details });
      });
    }
  }
  const args = [JSON.stringify(people), JSON.stringify(edits)];
  if (orderId !== undefined) args.push(String(orderId));
  return (await db.query<Row>(siteSql(staff, orderId !== undefined), args)).rows;
}

type Existing = { version: string; book: Pending };
type Plan = { pending: Map<number, Pending>; saved: Map<string, Existing>; counts: Record<string, number> };
async function plan(db: Db, store: Store, index: Index, original: Index, buyers?: Buyer[]): Promise<Plan> {
  const { people, archive, direct } = scope(index, buyers);
  const purchases = [...direct];
  const counts = { site: 0, v2: 0, archive: 0, fromComments: 0, direct: direct.length,
    archiveOrders: archive.length, clients: 0, unique: 0, saved: 0, initial: 0, combined: 0 };
  const rows = await orderRows(db, index, original, people);
  for (const row of rows) {
    const parsed = row.raw && parse(row.raw);
    const address = read(parsed || row);
    if (!address) continue;
    purchases.push({ uid: row.uid, at: row.at, address });
    counts[row.source]++;
  }
  for await (const row of archiveRows(db, archive)) {
    const address = archiveAddress(row);
    if (!address) continue;
    if (!row.address?.trim() && row.note?.trim() && archiveAddress({ note: row.note })) counts.fromComments++;
    counts.archive++;
    purchases.push({ uid: row.uid, at: row.at, address });
  }
  const groups = new Map<number, BookAddress[]>();
  purchases.sort((a, b) => +new Date(b.at) - +new Date(a.at));
  for (const { uid, address } of purchases) {
    const group = groups.get(uid) ?? [];
    group.push(address);
    groups.set(uid, group);
  }
  const pending = new Map<number, Pending>(), saved = new Map<string, Existing>();
  const { lookup } = require('./liveAccess.cts');
  for (const [uid, group] of groups) {
    const buyer = index.cards.get(uid)!;
    const book = { stamp: stamp(buyer), addresses: mergeAddresses([], group) };
    counts.unique += book.addresses.length;
    counts.combined += group.length - book.addresses.length;
    const key = liveKey(buyer);
    const existing = store.profiles.get(key) as Profile | null;
    if (!buyer.guest && existing?.data?.addresses) {
      const current = await lookup(db, { id: uid });
      if (current?.identity.version === existing.version && current.identity.role === buyer.role &&
          current.identity.epoch === String(buyer.epoch) && current.user.phone === buyer.phone) {
        saved.set(key, { version: existing.version, book: { ...book, addresses: group } });
        continue;
      }
    }
    pending.set(uid, book);
  }
  counts.clients = groups.size;
  counts.saved = saved.size;
  counts.initial = pending.size;
  return { pending, saved, counts };
}

type History = { current(): Index | null };
// The one-off import may have run before the desk customer had an account.
// Rebuild only this buyer's initial book from current source records. The
// old guest stamp is never accepted and an existing empty book is final.
export async function prepareInitialBook(store: Store, history: History, buyer: Buyer) {
  if (!buyer.applicationApproved || buyer.guest || !(buyer.convertedGuest || buyer.matchedContact)) return;
  const key = pendingKey(buyer.id), owner = stamp(buyer);
  const needed = () => !(store.profiles.get(liveKey(buyer)) as Profile | null)?.data.addresses &&
    (store.profiles.get(key) as Pending | null)?.stamp !== owner;
  if (!needed()) return;
  await store.withProfile(async db => {
    const index = history.current(), current = index?.cards.get(buyer.id);
    if (!index || !current || !needed() || stamp(current) !== owner ||
        current.convertedGuest !== buyer.convertedGuest || current.matchedContact !== buyer.matchedContact) return;
    const match = current.matchedContact ?? 'u' + current.id;
    if (current.matchedContact && index.contactAccount?.(current.phone)?.id !== current.id) return;
    const active = await require('./liveAccess.cts').lookup(db, { id: current.id });
    if (!active?.user.decision || active.identity.role !== current.role ||
        active.identity.epoch !== String(current.epoch) || active.user.phone !== current.phone ||
        active.user.match_subject !== match) return;
    const { rows } = await db.query(`SELECT FROM v2.client_applications a
      WHERE a.id=$1 AND a.reviewer='desk_account' AND a.match_subject=$2 AND a.status='approved'
        AND (a.match_subject=a.subject OR EXISTS (SELECT FROM public.archive_contacts c
          WHERE 'c'||c.id=a.match_subject AND c.phone=a.phone AND NOT c.suspect
            AND c.disposition IN ('pending','customer')))
        AND (SELECT result FROM public.analytics_actions WHERE subject=a.match_subject ORDER BY id DESC LIMIT 1)
          IS DISTINCT FROM 'stop'`, [active.user.decision, match]);
    if (!rows.length) return;
    const projected = require('./orderChanges.cts').project(index, store);
    const { pending } = await plan(db, store, projected, index, [current]);
    if (history.current() === index) return pending.get(current.id);
  }, book => {
    if (book && needed()) store.profiles.set(key, book);
  });
}

export async function backfill(store: Store, history: History) {
  if (store.profiles.get(marker)) return;
  const result = await store.withProfile(async db => {
    if (store.profiles.get(marker)) return;
    const index = history.current();
    if (!index?.cards.size) throw Error('index');
    const result = await plan(db, store, require('./orderChanges.cts').project(index, store), index);
    if (index !== history.current()) throw Error('generation');
    console.log('V2 address import plan ' + JSON.stringify(result.counts));
    return result;
  }, result => {
    if (!result) return;
    // Profile changes can occur while the database lookup is in flight.
    // Read every current copy synchronously and finish validation and merging
    // before the first write. A changed account invalidates the entire plan.
    const updated = new Map<string, Profile>();
    for (const [key, { version, book }] of result.saved) {
      const latest = store.profiles.get(key) as Profile | null;
      if (!latest?.data?.addresses || latest.version !== version) throw Error('profile');
      fill(latest.data, book);
      updated.set(key, latest);
    }
    for (const [uid, book] of result.pending) store.profiles.set(pendingKey(uid), book);
    for (const [key, profile] of updated) store.profiles.set(key, profile);
    store.profiles.set(marker, result.counts);
  });
  if (result) console.log('V2 address import complete ' + JSON.stringify(result.counts));
  return result?.counts;
}

export function start(store: Store, history: History, status: () => { readOnly: boolean; matched: boolean },
    next: (store: Store, history: History) => Promise<unknown>) {
  let stopped = false, active: Promise<void> | undefined;
  async function run() {
    if (stopped) return;
    const s = status();
    if (s.readOnly && s.matched && history.current()) {
      try {
        await backfill(store, history);
        if (!stopped) await next(store, history);
        return;
      } catch (error) {
        const code = (error as { code?: string }).code ?? '';
        console.warn('V2 customer import retry ' + (/^[A-Z0-9]{5}$/.test(code) ? code : 'snapshot'));
      }
    }
    if (!stopped) timer = setTimeout(schedule, 15000);
  }
  function schedule() { active = run() }
  let timer = setTimeout(schedule, 3000);
  return () => { stopped = true; clearTimeout(timer); return active };
}
