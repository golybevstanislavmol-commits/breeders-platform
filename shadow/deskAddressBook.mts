import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { liveKey, normaliseSaved, orderRows, prepareInitialBook, scope, type Buyer, type Db, type Index, type Store } from './addressImport.mts';
import { parse } from './addressRules.mts';
import { mergeDeskAddresses, type BookAddress } from './addressMerge.mts';
import { read, readAddressLabel, replace, type AddressBook } from './shopAddresses.mts';
import { shopper } from './roles.mts';

const require = createRequire(import.meta.url);
const { stamp }: { stamp(buyer: Buyer): string } = require('./history.cts');
type Directory = Index & { users: Map<number, Buyer> };
type History = { current(): Directory | null };
type Personal = AddressBook & { deskAddressStamp?: string; deskAddressSeen?: string[] };
type Profile = { version: string; data: Personal };
type Delivery = { key: string; address: BookAddress };
type Pending = { owner: string; deliveries: Delivery[] };
type Group = Pending & { buyer: Buyer; version?: string };
type Profiles = Store['profiles'];
const pendingKey = (buyer: Buyer) => 'address-import/desk/v1/' + buyer.id + '/' + buyer.role;
const addressVersion = (personal: Personal, owner: string) =>
  new Set(personal.deskAddressStamp === owner ? personal.deskAddressSeen : []);

// Remember each source delivery separately from the customer's editable
// rows. Deleting a saved address or clearing a label must survive a replay.
function apply(personal: Personal, { owner, deliveries }: Pending) {
  const seen = addressVersion(personal, owner);
  const fresh = deliveries.filter(d => !seen.has(d.key));
  const merged = mergeDeskAddresses(normaliseSaved(personal), fresh.map(d => d.address));
  if (merged.added || merged.enriched) replace(personal, merged.addresses);
  for (const d of fresh) seen.add(d.key);
  personal.deskAddressStamp = owner;
  personal.deskAddressSeen = [...seen];
  return merged;
}

// Only consume a pending book after the existing V1/profile seed has run.
// Only isolated trial sessions need a separate, session-only copy.
export function consume(profiles: Profiles, buyer: Buyer, personal: Personal, preview: boolean) {
  const owner = stamp(buyer);
  if (preview) {
    if (personal.deskAddressStamp === owner) return false;
    const live = profiles.get(liveKey(buyer)) as Profile | undefined;
    if (live?.data.deskAddressStamp === owner && live.data.addresses) {
      replace(personal, live.data.addresses.map(a => ({ ...a, id: randomUUID() })));
      personal.deskAddressStamp = owner;
      return true;
    }
  }
  const key = pendingKey(buyer);
  const pending = profiles.get(key) as Pending | undefined;
  if (pending?.owner !== owner) return false;
  apply(personal, pending);
  if (!preview) profiles.set(key, null);
  return true;
}

async function customers(db: Db, index: Directory, orderId?: number, uid?: number) {
  if (orderId !== undefined) {
    // Resolve the committed order instead of trusting a browser-supplied subject.
    const { rows: [o] } = await db.query<{ uid: number | null; phone: string }>(
      `SELECT user_id AS uid,details->>'buyer_phone' AS phone FROM v2.orders WHERE id=$1 AND channel='desk'`,
      [String(orderId)]);
    if (!o) return [];
    uid = o.uid ?? index.contactAccount?.(o.phone)?.id;
    if (!uid) return [];
  }
  const buyers = uid ? [index.users.get(uid)] : [...index.users.values()];
  return buyers.filter((buyer): buyer is Buyer => !!buyer && !buyer.guest && shopper(buyer.role));
}

async function collect(db: Db, store: Store, index: Directory, orderId?: number, uid?: number) {
  const buyers = await customers(db, index, orderId, uid);
  const source: Index = orderId !== undefined ? index : require('./orderChanges.cts').project(index, store);
  const { people } = scope(source, buyers);
  const rows = await orderRows(db, source, index, people, true, orderId);
  const groups = new Map<number, Group>();
  const counts = { eligible: 0, buyers: 0, added: 0, enriched: 0, named: 0, queued: 0, pendingAddresses: 0, pendingNames: 0, unchanged: 0, skipped: 0 };
  for (const row of rows) {
    const buyer = index.users.get(row.uid);
    const parts = row.raw ? parse(row.raw) : row;
    const address = parts && read({ ...parts, label: readAddressLabel(row.label) || '', note: '' });
    if (!buyer || !address) { counts.skipped++; continue; }
    counts.eligible++;
    const group = groups.get(buyer.id) ?? { buyer, owner: stamp(buyer), deliveries: [] };
    const key = createHash('sha256').update(JSON.stringify([row.source, row.id, address])).digest('base64url');
    group.deliveries.push({ key, address });
    groups.set(buyer.id, group);
  }
  const { lookup } = require('./liveAccess.cts');
  for (const [id, group] of groups) {
    const buyer = group.buyer;
    const existing = store.profiles.get(liveKey(buyer)) as Profile | undefined;
    if (!existing?.data.addresses) continue;
    const seen = addressVersion(existing.data, group.owner);
    if (group.deliveries.every(d => seen.has(d.key))) {
      counts.unchanged++;
      groups.delete(id);
      continue;
    }
    const active = await lookup(db, { id });
    if (!active || active.identity.version !== existing.version || active.identity.role !== buyer.role ||
        active.identity.epoch !== String(buyer.epoch) || active.user.phone !== buyer.phone) {
      groups.delete(id);
      counts.skipped++;
      continue;
    }
    group.version = existing.version;
  }
  return { groups, counts };
}

export async function sync(store: Store, history: History, orderId?: number, uid?: number) {
  const { counts } = await store.withProfile(async db => {
    const index = history.current();
    if (!index) throw Error('history');
    const result = await collect(db, store, index, orderId, uid);
    if (index !== history.current()) throw Error('generation');
    return result;
  }, ({ groups, counts }) => {
    // Re-read the latest mutable copy and finish every check before writing.
    const writes = new Map<string, Profile | Pending | null>();
    for (const group of groups.values()) {
      const { buyer, owner, version } = group;
      const key = liveKey(buyer), pending = pendingKey(buyer);
      const current = store.profiles.get(key) as Profile | undefined;
      const waiting = store.profiles.get(pending) as Pending | undefined;
      const entries = new Map(group.deliveries.map(d => [d.key, d]));
      if (orderId !== undefined && waiting?.owner === owner) {
        for (const d of waiting.deliveries) if (!entries.has(d.key)) entries.set(d.key, d);
      }
      const deliveries = [...entries.values()];
      if (version) {
        if (current?.version !== version || !current.data.addresses) throw Error('profile');
        const data = { ...current.data };
        const { added, enriched, named } = apply(data, { owner, deliveries });
        writes.set(key, { ...current, data });
        if (waiting) writes.set(pending, null);
        counts.added += added;
        counts.enriched += enriched;
        counts.named += named;
        if (added || enriched) counts.buyers++;
        else counts.unchanged++;
      } else {
        if (current?.data.addresses) throw Error('profile');
        if (waiting?.owner === owner && waiting.deliveries.length === entries.size &&
            waiting.deliveries.every(d => entries.has(d.key))) { counts.unchanged++; continue; }
        const merged = mergeDeskAddresses([], deliveries.map(d => d.address));
        counts.queued++;
        counts.pendingAddresses += merged.added;
        counts.pendingNames += merged.named;
        writes.set(pending, { owner, deliveries });
      }
    }
    for (const [key, value] of writes) store.profiles.set(key, value);
  });
  return counts;
}

// A successful order stays successful if the separate address projection
// is temporarily unavailable. Reconcile from committed rows after restart.
export function create(store: Store, history: History) {
  let timer: NodeJS.Timeout | undefined, running: Promise<void> | undefined, stopped = false;
  function schedule(delay: number) {
    if (!stopped && !timer) timer = setTimeout(() => {
      timer = undefined;
      running = reconcile();
    }, delay);
  }
  async function reconcile() {
    if (!history.current()) { schedule(10000); return; }
    try {
      const counts = await sync(store, history);
      console.log('Desk address sync ' + JSON.stringify(counts));
    } catch (error) {
      const code = (error as { code?: string }).code ?? '';
      console.warn('Desk address sync retry ' + (/^[0-9A-Z]{5}$/.test(code) ? code : 'snapshot'));
      schedule(30000);
    }
  }
  async function committed(id: number) {
    try { await sync(store, history, id); }
    catch { console.warn('Desk address sync deferred'); schedule(10000); }
  }
  // A guest may have become a verified buyer after the startup reconciliation.
  async function firstBook(buyer: Buyer) {
    if (buyer.guest) return;
    try {
      await prepareInitialBook(store, history, buyer);
      if (store.profiles.get(pendingKey(buyer)) == null) await sync(store, history, undefined, buyer.id);
    } catch { schedule(10000); }
  }
  function start() {
    schedule(3000);
    return () => { stopped = true; clearTimeout(timer); return running; };
  }
  return { start, committed, firstBook };
}
