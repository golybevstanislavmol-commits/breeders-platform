'use strict';
import type { Owner } from './access.mts';
import type { Db } from './v2Types.cts';
type SourceClient=Db&{
  connect():Promise<void>;end():Promise<void>;release(discard:boolean):void;
  on(event:'error',handler:()=>void):void;removeListener(event:'error',handler:()=>void):void;
};
type ReaderPool={
  connect():Promise<SourceClient>;end():Promise<void>;on(event:'error',handler:()=>void):void;
};
type Shape=true|{[name:string]:Shape}|Shape[];
type InputRow=Record<string,unknown>&{id:number};
type OrderFields=Record<string,unknown>&{details?:{version?:number};items?:{product_id?:number}[]};
export type Projection={
  id:string;order:OrderFields;events?:Record<string,unknown>[];
  related:{
    buyer:Record<string,unknown>|null;payment:Record<string,unknown>|null;page:Record<string,unknown>|null;
    ut:Record<string,unknown>|null;ut_payment:Record<string,unknown>|null;
    points?:Record<string,unknown>[];payments?:Record<string,unknown>[];
  };
};
type Audit={
  extra?:unknown;fields?:unknown;catalog?:Map<number,Record<string,unknown>>;
  control?:{orders:number;open:number;gross:number;unassigned?:number;live?:number;at?:number};
  sms?:Map<string,Record<string,unknown>>;
};
type Totals={orders:string;open:string;gross:string;unassigned:string|null;live:string|null;captured:Date};
type SearchOptions={filters?:string;synonyms?:string;sold?:Map<number,number>};

const { createHash }: typeof import('node:crypto') = require('node:crypto');
const { Client, Pool }: {Client:new(config:object)=>SourceClient;Pool:new(config:object)=>ReaderPool} = require('pg');

// This process never imports the storefront pool, migrations, queue or jobs.
// Parse into explicit pg fields: query-string keys must never become pg options.
function connection(url: string, ca?: string | undefined) {
  try {
    if (typeof url !== 'string' || !/^postgres(?:ql)?:\/\//.test(url) ||
        /[\s\\#]/.test(url) || !/^postgres(?:ql)?:\/\/[^/]+\/[^/?]+(?:\?sslmode=(?:verify-full|require))?$/.test(url))
      throw Error();
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^\[(::1)\]$/, '$1');
    const port = Number(u.port || 5432);
    const user = decodeURIComponent(u.username), password = decodeURIComponent(u.password);
    const database = decodeURIComponent(u.pathname.slice(1));
    if (!host || (host !== '::1' && !/^[a-z0-9][a-z0-9._-]*$/.test(host)) ||
        !Number.isSafeInteger(port) || port < 1 || port > 65535 ||
        !/^[\w.-]{1,63}$/.test(database) || !user || !password || /[\x00-\x1f]/.test(user + password))
      throw Error();
    // Only local test sockets and Railway's private network may omit TLS.
    const local = host === '127.0.0.1' || host === '::1' || /^[a-z0-9-]+\.railway\.internal$/.test(host);
    const ssl = local && !u.search && !ca ? false : { rejectUnauthorized: true, ...(ca && { ca }) };
    return {
      host, port, user, password, database, ssl, sslnegotiation: 'postgres',
      application_name: 'ligalap_shadow_reader',
      options: '-c default_transaction_read_only=on -c search_path=pg_catalog -c timezone=UTC',
      connectionTimeoutMillis: 8000, statement_timeout: 15000, query_timeout: 18000,
      idle_in_transaction_session_timeout: 30000, lock_timeout: 1000
    };
  } catch {
    throw Error('source_config');
  }
}

function sourceId(url: string) {
  const { host, port, database } = connection(url);
  return createHash('sha256').update(JSON.stringify([host, port, database])).digest('hex');
}

// Only the known business fields of JSON columns cross into the replica.
// In particular, do not copy the whole exchange job, drafts, codes or bank forms.
const fields = (names: string, nested: Record<string,Shape> = {}):Record<string,Shape> => ({
  ...Object.fromEntries(names.split(/\s+/).map(k => [k, true as const])), ...nested
});
const series = fields('id packs label expiry available');
const noteShape=fields('order delivery');
function projectNotes(value:unknown){return project(value,noteShape)}
const shapes:Record<string,Shape> = {
  items: [fields('product_id id sku name brand pack qty price base_price offerPrice offerTotal offerGift offerGiftQty ref variantRef packRef packKey unit gross discount gift autoGift cash redeemed earned shortage stockLabel lineId', {
    seriesChoice: [series]
  })],
  changes: [fields('label from to personal', { item: fields('sku fromQty toQty') })],
  series_alert: fields('actor at message edit productId sku name qty store date units available item variant warehouse', {
    choice: [series], lots: [series]
  }),
  details: fields(`method name phone payment contact for_other address addr_note addr_label date slot point
    paymentLabel payment_review onecPaymentForm orderWarehouse delivery_price version buyer_phone kind feeCents
    recipientName recipientPhone recipientOther recipientScope interval desiredDate requestedDate pointGeneration city street flat
    entrance floor intercom warehouse route zoneId kennelId comment orderNote wish needsApproval contactRequired paymentForm
    collectMoney revision gross discount earned redeliveryCents allowBeforePayment`, {
    applied: [true],
    buyer: fields('name phone'),
    addr: fields('city street flat entrance floor intercom note label'),
    pickup_location: fields('id point city address hours note warehouse label'),
    delivery: fields('zoneId warehouse route price matched'),
    division: fields('id name'),
    onecNotes: noteShape,
    offer: fields('id title version mode start end subtotal saving freeQty gift giftQty')
  }),
  shipment: fields('stage uncertain paymentConflict reason', {
    orders: [fields('ref number posted deleted status version')],
    warning: fields('kind order invoice collect')
  })
};

function project(value: unknown, shape:Shape = true): unknown {
  if (value == null) return null;
  if (Array.isArray(shape)) return Array.isArray(value) ? value.map(v => project(v, shape[0])) : [];
  if (shape !== true) {
    return Object.fromEntries(Object.entries(shape).filter(([k]) => Object.hasOwn(value, k))
      .map(([k, child]) => [k, project((value as Record<string,unknown>)[k], child)]));
  }
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') return null;
  return typeof value !== 'string' ? value : value
    .replace(/(?:https?:\/\/|\/pay[#/?]|\/p\/)\S+/gi, '[ссылка удалена]')
    .replace(/\b(?:token|password|authorization|secret|code)\s*[:=]\s*\S+/gi, '[удалено]');
}

const tables = {
  orders: `id user_id items address comment total points_used status manager_note created_at updated_at
    details created_by cancel_request_id edit_revision onec_auto onec_review warehouse_status
    delivery_status onec_manager_id onec_manager_ref series_alert`,
  order_payment_sms: 'id recipient accepted requested_at',
  products: 'id sku onec_ref onec_pack onec_variant onec_units onec_issue',
  users: 'id name phone city email kennel desk_guest',
  order_events: 'id order_id actor created from_status status note changes actor_name source',
  // Poll timestamps are not order revisions. Keep transaction dates instead.
  ut_orders: 'order_id state observed_version',
  ut_payment_snapshots: 'ref state total paid due reason closed stale source_version',
  order_payment_checks: 'order_id bank_id bank_number edit_revision amount_kopecks state',
  order_payment_pages: 'order_id ut_ref ut_paid ut_total ut_ambiguous settled_revision',
  order_payment_links: `order_id bank_number edit_revision amount_kopecks actor created_at expires_at closed_at managed
    invalidated_at failed_at refused paid_at ut_ref bank_id bank_state refunded_kopecks credit_kopecks total_kopecks method_changed`,
  ord_events: 'id order_id actor revision event created_at',
  v2_events: 'id order_id kind created_at',
  pay_attempts: 'id order_id revision merchant_number amount status until_at renewed created_at',
  points: 'id user_id amount reason ref_id comment created_by created_at'
};

async function columnsFor(db: Db, names: string[]) {
  const { rows } = await db.query<{relname:string;attname:string}>(`
    SELECT c.relname,a.attname FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON c.relnamespace=n.oid
      JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid
    WHERE n.nspname='public' AND c.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped
      AND c.relname=ANY($1::text[])
      AND (c.relname<>'ut_payment_sync' AND
        (c.relname<>'ut_payment_snapshots' OR a.attname NOT IN ('next_check','checked_at'))
        OR has_column_privilege(c.oid,a.attnum,'SELECT'))`, [names]);
  const schema = new Map<string,Set<string>>();
  for (const { relname, attname } of rows) {
    if (!schema.has(relname)) schema.set(relname, new Set());
    schema.get(relname)!.add(attname);
  }
  return schema;
}

async function layout(db: Db,independent: boolean) {
  const schema = await columnsFor(db, [...new Set([...Object.keys(tables),'onec_series_stock','ut_payment_sync',...require('./replay/scenarios.cts').names,...require('./replay/history.cts').names])]);
  for (const [table, required] of [
    ['orders', 'id user_id items status total created_at updated_at'],
    ['users', 'id name phone'],
    ['order_events', 'id order_id created status']
  ] as const) {
    if (required.split(' ').some(key => !schema.get(table)?.has(key))) throw Error('source_schema');
  }
  // Database metadata can only enable columns predeclared in this file.
  // Use the same freshness boundary as the archive without mirroring poll
  // timestamps. Older schemas and limited readers keep the stored flag.
  const snap=schema.get('ut_payment_snapshots'),sync=schema.get('ut_payment_sync');
  const freshness=snap?.has('next_check')&&snap.has('checked_at')&&sync?.has('last_scan')&&sync.has('singleton')
    &&require('../src/utPaymentView').staleSql('ut_payment').replace('FROM ut_payment_sync','FROM public.ut_payment_sync');
  const columns = (table: keyof typeof tables, alias: string, prefix = '') => tables[table].split(/\s+/)
    .filter(k => schema.get(table)?.has(k))
    .map(k => alias==='ut_payment'&&k==='stale'&&freshness?freshness+' AS ut_payment__stale':`${alias}.${k} AS ${prefix}${k}`);
  const attrs = columns('orders', 'o');
  if(schema.get('orders')?.has('payment_choice'))
    attrs.push('CASE WHEN o.payment_choice IS NOT NULL THEN true END AS payment_choice');
  const joins: string[] = [];
  function join(table: keyof typeof tables, alias: string, on: string) {
    if (!schema.has(table)) return;
    joins.push(`LEFT JOIN public.${table} ${alias} ON ${on}`);
    attrs.push(...columns(table, alias, alias + '__'));
  }
  join('users', 'buyer', 'buyer.id=o.user_id');
  // Mark limited contacts so that old orders cannot prefill a new form.
  // The live picker also rechecks this flag in its own read-only transaction.
  const users=schema.get('users'),actions=schema.get('analytics_actions');
  if(users?.has('is_admin')&&users.has('role'))
    attrs.push(`NULLIF(buyer.is_admin OR buyer.role<>'breeder',false) AS buyer__unavailable`);
  if(users?.has('desk_contact_id')&&['subject','result','id'].every(k=>actions?.has(k))){
    attrs.push(`NULLIF(EXISTS(SELECT FROM (SELECT DISTINCT ON(a.subject) a.result FROM public.analytics_actions a
      WHERE a.subject IN ('u'||buyer.id,'c'||buyer.desk_contact_id) ORDER BY a.subject,a.id DESC) last_action
      WHERE last_action.result='stop'),false) AS buyer__stopped`);
  }
  join('order_payment_checks', 'payment', 'payment.order_id=o.id');
  join('order_payment_pages', 'page', 'page.order_id=o.id');
  join('ut_orders', 'ut', 'ut.order_id=o.id');
  if (schema.get('ut_orders')?.has('job')) {
    for (const key of ['ref','number','version','remote','warehouse','posted','closed','shipment'])
      attrs.push(`ut.job->'${key}' AS ut__${key}`);
    for (const key of ['ref','number','version','posted','annulled'])
      attrs.push(`ut.job->'invoice'->'${key}' AS ut__invoice_${key}`);
    join('ut_payment_snapshots', 'ut_payment', "ut_payment.ref::text=lower(ut.job->>'ref')");
    // A frozen import cannot renew its old payment snapshots. Keep the
    // original stale flag for every consumer. Only the local copy editor may
    // distinguish a verified zero at import from an already stale balance.
    if(independent&&freshness&&['stale','paid','due','total','state','closed','reason','source_version'].every(k=>snap?.has(k))){
      const at='(SELECT imported_at FROM v2.snapshot WHERE singleton AND version=1)';
      attrs.push(`CASE WHEN ut_payment.state='unpaid' AND ut_payment.paid=0 AND ut_payment.total>0
        AND ut_payment.total=ut_payment.due AND NOT ut_payment.closed AND ut_payment.reason IS NULL
        AND ut_payment.checked_at<=${at} AND ${at}<=now() AND NOT ${freshness.replaceAll('now()',at)}
        THEN true END AS ut_payment__unpaid_at_import`);
    }
  }
  const select = (table: keyof typeof tables) => `SELECT ${columns(table, 'r').join(',')} FROM public.${table} r`;
  return {
    schema,
    hasSms:schema.get('order_payment_links')?.has('code')&&['code','recipient','accepted'].every(k=>schema.get('order_payment_sms')?.has(k)),
    hasLinks:['closed_at','invalidated_at','paid_at','refused','failed_at','expires_at'].every(k=>schema.get('order_payment_links')?.has(k)),
    hasManager: schema.get('orders')?.has('onec_manager_id'),
    catalog: schema.get('products')?.has('onec_units') && select('products') + ' WHERE r.id=ANY($1::int[])',
    orders: `SELECT ${attrs.join(',')} FROM public.orders o ${joins.join(' ')} ORDER BY o.id`,
    events: select('order_events') + ' ORDER BY order_id,id',
    revisions: schema.has('ord_events') && select('ord_events') + ' ORDER BY order_id,id',
    operations: schema.has('v2_events') && select('v2_events') + ' ORDER BY order_id,id',
    attempts: schema.has('pay_attempts') && select('pay_attempts') + ' ORDER BY order_id,id',
    payments: schema.has('order_payment_links') &&
      select('order_payment_links') + ' ORDER BY order_id,created_at,bank_number',
    points: schema.has('points') &&
      select('points') + " WHERE ref_type='order' ORDER BY ref_id,id"
  };
}

// One ordered pass per table avoids a separate query for every order, or
// rescanning the entire points ledger on each page. ROLLBACK closes all cursors.
const PAGE = 100;
async function stream(db: Db, cursor: string, sql: string|false) {
  if (!sql) return async () => [];
  await db.query(`DECLARE ${cursor} NO SCROLL CURSOR FOR ${sql}`);
  const fetch = `FETCH FORWARD ${PAGE} FROM ${cursor}`;
  return async () => (await db.query<InputRow>(fetch)).rows;
}

async function children(db: Db, cursor: string, sql: string|false, key: string) {
  const fetch = await stream(db, cursor, sql);
  let rows = await fetch(), i = 0;
  return async (orderId: number) => {
    const matches = [];
    while (rows.length && (rows[i]![key] as number) <= orderId) {
      const row = rows[i++]!;
      if (row[key] === orderId) {
        matches.push(Object.fromEntries(Object.entries(row).map(([k,v]) => [k,project(v, shapes[k])])));
      }
      if (i === rows.length) {
        rows = rows.length < PAGE ? [] : await fetch();
        i = 0;
      }
    }
    return matches;
  };
}

function header(row: InputRow): Projection {
  const order:OrderFields = {}, related:Projection['related'] = { buyer: null, payment: null, page: null, ut: null, ut_payment: null };
  for (const [column, value] of Object.entries(row)) {
    const [group, key] = column.split('__') as [string,string?];
    if (!key) order[group] = project(value, shapes[group]);
    else if (value != null) (related[group as 'buyer'|'payment'|'page'|'ut'|'ut_payment'] ??= {})[key] = project(value, shapes[key]);
  }
  order.total = String(order.total);
  return { id: String(order.id), order, related };
}

class MirrorWriteError extends Error {}

// Only the configured read source can use this bounded pool. A different URL
// (including a one-off import) or certificate always gets its own connection.
let reader:{url:string;ca:string|undefined;pool:ReaderPool}|null=null;
function enableReadPool(url: string,ca: string | undefined){
  if(reader)throw Error('source_pool');
  const pool=new Pool({...connection(url,ca),max:6,idleTimeoutMillis:30000,maxLifetimeSeconds:300});
  pool.on('error',()=>console.warn('V2 idle reader disconnected'));
  reader={url,ca,pool};
  return async()=>{if(reader?.pool===pool)reader=null;await pool.end()};
}
async function readOnly<T>(url: string, ca: string | undefined, work: (db: Db) => Promise<T>) {
  const pool=reader&&reader.url===url&&reader.ca===ca&&reader.pool;
  let db:SourceClient|undefined,disconnected=false,rolledBack=false;
  const disconnect=()=>{disconnected=true};
  try {
    db=pool?await pool.connect():new Client(connection(url, ca));
    db.on('error',disconnect);
    if(!pool)await db.connect();
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows: [mode] } = await db.query<{ro:string;isolation:string}>(`SELECT current_setting('transaction_read_only') AS ro,
      current_setting('transaction_isolation') AS isolation`);
    if (mode!.ro !== 'on' || mode!.isolation !== 'repeatable read') throw Error('source_mode');
    const result = await work(db);
    await db.query('ROLLBACK');
    if (disconnected) throw Error('source_closed');
    rolledBack=true;
    return result;
  } catch (error) {
    if (error instanceof MirrorWriteError) throw error.cause;
    // pg errors may contain line data, hostnames or the failed username.
    const message=(error as {message?:unknown}|null)?.message;
    throw Error(message==='source_schema'||message==='source_mode' ? message : 'source_read');
  } finally {
    // A failed read or interrupted mirror write also discards its transaction.
    if(pool&&db){
      db.removeListener('error',disconnect);
      db.release(!rolledBack||disconnected);
    }else if(db)await db.end().catch(()=>{});
  }
}

// Authentication is a separate point lookup. Never feed this row to the mirror,
// session store or logs. Old databases without an access epoch cannot revoke sessions.
async function readOwner(url: string, phone: string, { ca, includeHash = false }: { ca?: string | undefined; includeHash?: boolean } = {}) {
  if (typeof phone !== 'string' || !/^\+7\d{10}$/.test(phone)) return null;
  return readOnly(url, ca, async (db: Db) => {
    const cols = (await columnsFor(db, ['users'])).get('users');
    const required = ['id','phone','is_admin','desk_guest','role','access_epoch','password_hash'];
    if (!cols||!required.every(key => cols.has(key))) return null;
    const {rows} = await db.query<Owner&{hash?:string}>(`
      SELECT id::text AS id, access_epoch::text AS epoch${includeHash === true ? ', password_hash AS hash' : ''}
      FROM public.users
      WHERE phone=$1 AND is_admin AND NOT desk_guest AND role<>'staff_disabled'
        AND access_epoch>=0 AND password_hash !~ '^[![:space:]]*$'
        ${cols.has('staff_login') ? 'AND staff_login IS NULL' : ''}
        ${cols.has('home_closed_at') ? 'AND home_closed_at IS NULL' : ''}
      LIMIT 1`,[phone]);
    return rows[0] || null;
  });
}

async function scan(url: string, onPage: (rows: Projection[]) => void|Promise<void>, { ca, audit, independent=false }: { ca?: string | undefined; audit?: Audit; independent?: boolean } = {}) {
  const source = sourceId(url);
  return readOnly(url, ca, async (db: Db) => {
    let count = 0;
    const sql = await layout(db,independent);
    if (audit) {
      audit.extra=await require('./replay/history.cts').loadHistory(db,sql.schema);
      const {rows:[check]}=await db.query<Totals>(`SELECT count(*) AS orders,
        count(*) FILTER (WHERE status NOT IN ('cancelled','delivered')) AS open,
        coalesce(sum(round(total::numeric*100)),0) AS gross,
        ${sql.hasManager?"count(*) FILTER (WHERE status NOT IN ('cancelled','delivered') AND onec_manager_id IS NULL)":"NULL"} AS unassigned,
        ${sql.hasLinks?`(SELECT count(*) FROM public.order_payment_links WHERE closed_at IS NULL
          AND invalidated_at IS NULL AND paid_at IS NULL AND NOT refused AND failed_at IS NULL
          AND expires_at>date_trunc('milliseconds',transaction_timestamp()))`:"NULL"} AS live,
        transaction_timestamp() AS captured FROM public.orders`);
      if(!check)throw Error('source_read');
      audit.control={orders:Number(check.orders),open:Number(check.open),gross:Number(check.gross)};
      if(check.unassigned!=null)audit.control.unassigned=Number(check.unassigned);
      if(check.live!=null){
        audit.control.live=Number(check.live);
        audit.control.at=check.captured.getTime();
      }
      audit.catalog=new Map();
      if(sql.hasSms){
        // Payment codes, digests, phone numbers and text stay in the source.
        const {rows}=await db.query(`SELECT l.order_id, count(*)::int AS attempts,
          count(*) FILTER(WHERE s.accepted IS TRUE)::int AS accepted,
          count(*) FILTER(WHERE s.accepted IS NULL)::int AS uncertain,
          bool_or(s.recipient='recipient') AS other
          FROM public.order_payment_sms s JOIN public.order_payment_links l ON l.code=s.code
          GROUP BY l.order_id`);
        audit.sms=new Map(rows.map(({order_id,...r})=>[String(order_id),r]));
      }
    }
    const orders = await stream(db, 'site_orders', sql.orders);
    const events = await children(db, 'site_events', sql.events, 'order_id');
    const payments = await children(db, 'site_payments', sql.payments, 'order_id');
    const revisions = await children(db, 'site_revisions', sql.revisions, 'order_id');
    const operations = await children(db, 'site_operations', sql.operations, 'order_id');
    const attempts = await children(db, 'site_attempts', sql.attempts, 'order_id');
    const points = await children(db, 'site_points', sql.points, 'ref_id');
    for (;;) {
      const rows = await orders();
      if (!rows.length) break;
      const page = [];
      for (const row of rows) {
        const entry = header(row);
        entry.events = await events(row.id);
        entry.related.payments = await payments(row.id);
        if (entry.order.details?.version === 2) {
          // The preview has separate journals. Never export the payment ticket,
          // event key, full request payload or the sandbox's pseudo-1C refs.
          for (const { id, created_at, actor, revision, event } of await revisions(row.id))
            entry.events.push({id:'ord-'+id, actor, revision, created:created_at, note:event});
          for (const { id, created_at, kind } of await operations(row.id))
            entry.events.push({id:'v2-'+id, created:created_at, note:kind});
          for (const { merchant_number, amount, status, ...metadata } of await attempts(row.id))
            entry.related.payments.push({...metadata, bank_number:merchant_number, amount_kopecks:amount, state:status});
        }
        entry.related.points = await points(row.id);
        page.push(entry);
      }
      if (audit && sql.catalog) {
        const ids=new Set<number>();
        for (const entry of page) {
          for (const item of Array.isArray(entry.order.items)?entry.order.items:[]) {
            const id=Number(item?.product_id);
            if (Number.isInteger(id)&&id>0&&id<=2147483647&&!audit.catalog!.has(id))ids.add(id);
          }
        }
        if (ids.size) {
          const {rows}=await db.query<{id:number;onec_issue?:string}>(sql.catalog,[[...ids]]);
          for (const p of rows)if(!p.onec_issue)audit.catalog!.set(p.id,p);
        }
      }
      try { await onPage(page); }
      catch (cause) { throw new MirrorWriteError('mirror_write', { cause }); }
      count += rows.length;
      if (rows.length < PAGE) break;
    }
    if(audit)audit.fields=await require('./replay/fieldReads.cts').snapshot(db,sql.schema,audit.catalog);
    return { source, count, readOnly: true };
  });
}

// The separate legacy 1C archive is read on a slower clock. Its failure
// never hides orders from the website, nor can it partially publish a scan.
async function scanArchive(url: string,{ca}: { ca?: string | undefined }={}){
  const {names,archive}=require('./replay/archive.cts');
  return readOnly(url,ca,async (db: Db)=>archive(db,await columnsFor(db,names)));
}
// Same visibility predicate and ordering as the live storefront. Do not use a
// feed URL, call the storefront image cache, or start an import in either system.
async function readCatalog(url: string,{ca,search=false}: { ca?: string | undefined; search?: boolean }={}){
  return readOnly(url,ca,async (db: Db)=>{
    const {rows:[totals]}=await db.query<{expected:number;illustrated:number}>(`SELECT count(*)::int AS expected,
        count(*) FILTER (WHERE image IS NOT NULL OR jsonb_array_length(images)>0)::int AS illustrated
      FROM public.products WHERE active AND price>0`);
    // Read the storefront's existing vector, never reindex it and never send
    // a visitor's query to PG. Search is optional on older source schemas.
    const options:SearchOptions={};
    let fields='';
    if(search){
      const schema=await columnsFor(db,['products','settings','orders']);
      const has=(table: string,...cols: string[])=>cols.every(c=>schema.get(table)?.has(c));
      if(has('products','search_doc'))fields+=',search_doc::text AS search_doc';
      if(has('products','external_id'))fields+=`,CASE WHEN external_id ~ '^[0-9]{1,32}$' THEN external_id END AS external_id`;
      if(has('settings','key','value')){
        const {rows:config}=await db.query<{key:string;value:string}>(`SELECT key,value FROM public.settings
          WHERE key IN ('shop_filters','search_synonyms')`);
        for(const r of config){
          if(r.key==='shop_filters')options.filters=r.value;
          if(r.key==='search_synonyms')options.synonyms=r.value;
        }
      }
      // V1 popularity is quantity sold, net of cancelled orders. No order,
      // contact, or user identifier is included in the result.
      if(has('orders','items','status')){
        const {rows:sales}=await db.query(`SELECT (i->>'product_id')::bigint::text AS id,
            sum((i->>'qty')::bigint)::text AS n
          FROM public.orders o CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(o.items)='array'
            THEN o.items ELSE '[]'::jsonb END) i WHERE o.status<>'cancelled'
            AND i->>'product_id' ~ '^[0-9]{1,10}$' AND i->>'qty' ~ '^[0-9]{1,10}$'
          GROUP BY 1`);
        options.sold=new Map(sales.map(r=>[Number(r.id),Number(r.n)]));
      }
    }
    const {rows}=await db.query(`SELECT id,brand,name,pack,sku,barcode,pet,category,description,features,
        image,images,variant_group,in_stock,(price*100)::bigint::text AS cents,
        onec_ref,onec_variant,onec_pack,onec_units${fields},
        (onec_issue IS NULL AND onec_ref IS NOT NULL AND onec_pack IS NOT NULL) AS linked
      FROM public.products WHERE active AND price>0 ORDER BY sort,id`);
    if(!totals)throw Error('source_read');
    if(rows.length!==totals.expected)throw Error('source_schema');
    // Keep the explanation for exact SKU searches separate from the assortment.
    // A hidden package has no purchase path, price amount or media URL here.
    const {rows:excluded}=await db.query(`SELECT id,sku,brand,name,pack,active IS TRUE AS active,
        price=0 AS unpriced,barcode,category,pet,features,image,images,variant_group,in_stock,
        onec_ref,onec_pack,onec_variant,onec_units${fields},
        (price>0) IS TRUE AS priced,
        (onec_issue IS NULL AND onec_ref IS NOT NULL AND onec_pack IS NOT NULL) AS linked,
        (image IS NOT NULL OR jsonb_array_length(images)>0) IS TRUE AS illustrated
      FROM public.products WHERE (active AND price>0) IS NOT TRUE AND btrim(sku)<>''
      ORDER BY sku,id`);
    return {rows,excluded,...totals,readOnly:true,source:sourceId(url),...(search&&{search:options})};
  });
}
const api = { projectNotes, enableReadPool, scan, sourceId, readOwner, scanArchive, readCatalog, readOnly, connection };
export type Module = typeof api;
module.exports = api;
