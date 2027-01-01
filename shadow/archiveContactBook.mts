import labels from '../src/services/clientLabels.js';
import status from '../src/services/archiveStatus.js';
import { mergeAddresses, type BookAddress } from './addressMerge.mts';
import { archiveAddress } from './archiveAddress.mts';
import { addressKey } from './shopAddresses.mts';

import type { Db } from './addressImport.mts';

type RecordAddress = { contactId: number; phone: string; orderId: number; at: string; address: BookAddress };
type Fields = Pick<BookAddress, 'city' | 'street' | 'flat' | 'entrance' | 'floor'>;
type Source = Fields & {
  cid: number; oid: number; hash: string; saved: boolean;
  address: string | null; note: string | null; delivery: string | null; extra: string | null;
};
type Change = Fields & Pick<Source, 'cid' | 'oid' | 'hash' | 'saved'>;
type Book = { saved: BookAddress[]; orders: BookAddress[] };

// Read the current source again inside the caller's transaction. Only a
// delivery still visible to clientAddresses may justify a change. Include
// earlier saved destinations even when their order was not in the input.
const sources = `WITH requested AS (
  SELECT * FROM jsonb_to_recordset($1::jsonb) AS r(cid int, phone text, oid int)
), selected AS (
  SELECT * FROM requested
  UNION
  SELECT c.cid,c.phone,a.source_order_id FROM (SELECT DISTINCT cid,phone FROM requested) c
  JOIN public.archive_contact_addresses a ON a.contact_id=c.cid
)
SELECT p.cid,p.oid,h.hash,a.source_order_id IS NOT NULL AS saved,
  a.city,a.street,a.flat,a.entrance,a.floor,
  o.data->>'address' AS address,o.data->>'note' AS note,
  o.data->>'delivery' AS delivery,o.data->>'extra' AS extra
FROM selected p JOIN public.archive_contacts c ON c.id=p.cid AND c.phone=p.phone
JOIN public.archive_orders o ON o.id=p.oid AND o.phones=ARRAY[c.phone]
CROSS JOIN LATERAL (SELECT md5(jsonb_build_array(o.data->>'address',o.data->>'note',
  o.data->>'delivery',o.data->>'extra')::text) AS hash) h
LEFT JOIN public.archive_contact_addresses a ON a.source_order_id=o.id
WHERE ${labels.contactOK} AND NOT c.suspect
  AND (a.source_order_id IS NULL OR (a.contact_id=c.id AND a.source_hash=h.hash))
  AND o.posted AND o.total>0 AND o.status ~ '[^[:space:]]' AND ${status.activeStatusSql('o.status')}
  AND NOT (o.data ? 'redacted') AND NOT coalesce((o.data->'service') ? c.phone,false)
  AND EXISTS (SELECT FROM jsonb_array_elements(o.data->'lines') l
    WHERE (l->>'qty')::numeric>0 AND (l->>'cancelled') IS DISTINCT FROM 'true')
  AND NOT EXISTS (SELECT FROM public.ut_orders ut WHERE lower(ut.job->>'ref')=o.ref::text)
  AND (SELECT result FROM public.analytics_actions WHERE subject='c'||c.id ORDER BY id DESC LIMIT 1)
    IS DISTINCT FROM 'stop'
ORDER BY o.ordered DESC,o.id DESC`;

// The imported Shadow projection has ordinary indexes, not the original
// unique constraints. Check both source and destination before inserting.
const write = `WITH changes AS (
  SELECT * FROM jsonb_to_recordset($1::jsonb) AS p(cid int,oid int,hash text,saved boolean,
    city text,street text,flat text,entrance text,floor text)
), allowed AS (
  SELECT p.* FROM changes p WHERE NOT EXISTS (
    SELECT FROM public.archive_contact_addresses a WHERE a.contact_id=p.cid
      AND (a.city,a.street,a.flat)=(p.city,p.street,p.flat) AND a.source_order_id<>p.oid)
), enriched AS (
  UPDATE public.archive_contact_addresses a SET
    flat=coalesce(nullif(a.flat,''),p.flat),entrance=coalesce(nullif(a.entrance,''),p.entrance),
    floor=coalesce(nullif(a.floor,''),p.floor)
  FROM allowed p WHERE p.saved AND a.source_order_id=p.oid AND a.contact_id=p.cid AND a.source_hash=p.hash
    AND ((a.flat='' AND p.flat<>'') OR (a.entrance='' AND p.entrance<>'') OR (a.floor='' AND p.floor<>''))
  RETURNING a.contact_id
), added AS (
  INSERT INTO public.archive_contact_addresses(contact_id,source_order_id,source_hash,city,street,flat,entrance,floor)
  SELECT cid,oid,hash,city,street,flat,entrance,floor FROM allowed p WHERE NOT saved
    AND NOT EXISTS (SELECT FROM public.archive_contact_addresses a WHERE a.source_order_id=p.oid)
  ON CONFLICT DO NOTHING RETURNING contact_id
)
SELECT contact_id,true AS saved FROM enriched UNION ALL SELECT contact_id,false FROM added`;

function fields({ city, street, flat, entrance, floor }: Fields): Fields {
  return { city, street, flat, entrance, floor };
}

// The archive stores a single row per city, street and flat. Two different
// entrances or floors for that same destination cannot be resolved by date.
function sameFlat(a: BookAddress, b: BookAddress) {
  if (!!a.flat !== !!b.flat) return false;
  const address = (x: BookAddress) => ({ ...x, entrance: '', floor: '' });
  return mergeAddresses([], [address(a), address(b)]).length === 1;
}

export async function fillContacts(db: Db, records: readonly RecordAddress[]) {
  const empty = { contacts: 0, added: 0, enriched: 0 };
  if (!records.length) return empty;
  // Negative ids are temporary 1C documents without an archive source row.
  const input = records.filter(r => r.orderId > 0 && r.orderId <= 2147483647);
  if (!input.length) return empty;
  const requested = input.map(({ contactId: cid, orderId: oid, phone }) => ({ cid, oid, phone }));
  const { rows } = await db.query<Source>(sources, [JSON.stringify(requested)]);
  const byOrder = new Map(rows.map(row => [row.oid, row]));
  const current = new Map<number, BookAddress>();
  const books = new Map<number, Book>();
  for (const row of rows) {
    const parsed = archiveAddress(row);
    if (!parsed) continue;
    const address = { ...fields(parsed), id: String(row.oid), label: '', note: '', intercom: '' };
    const book = books.get(row.cid) ?? { saved: [], orders: [] };
    if (row.saved) {
      const saved = { ...address, ...fields(row) };
      if (mergeAddresses([saved], [address]).length !== 1) continue;
      book.saved.push(saved);
    }
    current.set(row.oid, address);
    books.set(row.cid, book);
  }
  for (const record of input.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))) {
    const row = byOrder.get(record.orderId);
    if (!row || row.cid !== record.contactId) continue;
    const address = current.get(row.oid);
    if (!address || addressKey(address) !== addressKey(record.address)) continue;
    books.get(row.cid)!.orders.push(address);
  }
  const changes: Change[] = [];
  for (const { saved, orders } of books.values()) {
    if (!orders.length) continue;
    const merged = mergeAddresses(saved, orders);
    for (const item of merged) {
      const { cid, oid, saved: existing, hash } = byOrder.get(Number(item.id))!;
      if (merged.some(other => other !== item && (other.id === item.id || sameFlat(other, item))) ||
          saved.some(other => other.id !== item.id && sameFlat(other, item))) continue;
      changes.push({ cid, oid, hash, saved: existing, ...fields(item) });
    }
  }
  if (!changes.length) return empty;
  const result = await db.query<{ contact_id: number; saved: boolean }>(write, [JSON.stringify(changes)]);
  const enriched = result.rows.filter(r => r.saved).length;
  return { contacts: new Set(result.rows.map(r => r.contact_id)).size, added: result.rows.length - enriched, enriched };
}
