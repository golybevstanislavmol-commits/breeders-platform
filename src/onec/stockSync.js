const { stores } = require('../cities');
const { validDay } = require('../delivery/runs');
const { warehouseFor } = require('./orderRouting');
const { read, condition } = require('./audit');
const { registers } = require('./stockRegisters');
const { snapshot } = require('./stockSnapshot');
const { ref, zero } = require('./identity');

const period = 5 * 60 * 1000;
const setting = 'onec_stock_sync';

async function directory(client, current, query) {
  // После внедрения в проведённых заказах могут быть уже распроданные партии.
  const { rows } = await client.query(`
    SELECT DISTINCT lower(lot #>> '{}') AS id FROM ut_orders u
    CROSS JOIN LATERAL (
      SELECT jsonb_path_query(u.job, '$.doc."Товары"[*]."Серия_Key"') AS lot
      UNION ALL SELECT jsonb_path_query(u.job, '$.lineStatuses.byLine.*[*].series[*].id')
    ) h LEFT JOIN onec_series s ON s.id::text=lower(lot #>> '{}')
    WHERE s.id IS NULL`);
  const ids = [...new Set([...current, ...rows.map(r => ref(r.id)).filter(Boolean)])];
  const result = [], seen = new Set();
  for (let i = 0; i < ids.length; i += 20) {
    const batch = ids.slice(i, i + 20);
    const records = await query('Catalog_СерииНоменклатуры',
      ['Ref_Key','Номер','Description','ГоденДо','DeletionMark'], condition(batch,'Ref_Key'), batch.length+1,'',0,true);
    for (const r of records) {
      const id = ref(r.Ref_Key);
      if (!batch.includes(id) || seen.has(id) || typeof r.DeletionMark !== 'boolean') throw Error('metadata');
      seen.add(id);
      const expiry = r.ГоденДо?.slice(0,10);
      if (r.DeletionMark || !validDay(expiry) || expiry <= '0001-01-01') continue;
      const label = [r.Номер, r.Description].map(s => String(s ?? '').trim()).find(s => s && !ref(s) && s !== zero) || '';
      result.push({id, label, expiry});
    }
    if (batch.some(id => current.has(id) && !seen.has(id))) throw Error('incomplete directory');
  }
  return result;
}

async function publish(client, products, stock, labels, at, stats) {
  const known = new Set(labels.map(r => r.id));
  for (const row of stock) {
    // Старое название сохраняем для истории, но не предлагаем непроверенную партию.
    if (Object.keys(row.lots).some(id => !known.has(id) &&
        (row.lots[id] > 0 || Object.values(row.allocated).some(own => own[id])))) {
      row.lots = {};
      row.allocated = {};
    }
  }
  await client.query(`INSERT INTO onec_series(id,label,expiry)
    SELECT * FROM jsonb_to_recordset($1) AS b(id uuid,label text,expiry date)
    ON CONFLICT (id) DO UPDATE SET label=excluded.label, expiry=excluded.expiry
    WHERE (onec_series.label,onec_series.expiry) IS DISTINCT FROM (excluded.label,excluded.expiry)`,
    [JSON.stringify(labels)]);
  await client.query(`INSERT INTO onec_series_stock AS s (item,variant,warehouse,tracked,lots,allocated,available,checked_at)
    SELECT b.item,b.variant,b.warehouse,CASE WHEN b.observed THEN b.tracked ELSE old.tracked END,b.lots,b.allocated,b.available,$2
    FROM jsonb_to_recordset($1) AS b(item uuid,variant uuid,warehouse uuid,tracked bool,lots jsonb,allocated jsonb,available numeric,observed bool)
    LEFT JOIN onec_series_stock old USING (item,variant,warehouse)
    WHERE b.observed OR old.lots <> '{}'::jsonb
    ON CONFLICT (item,variant,warehouse) DO UPDATE
    SET tracked=excluded.tracked,lots=excluded.lots,allocated=excluded.allocated,
        available=excluded.available,checked_at=excluded.checked_at`,
    [JSON.stringify(stock),at]);
  // Не переписываем тысячи пустых скрытых карточек без изменений каждые 5 минут.
  const changes = products.filter(p => p.active || p.stock || p.in_stock || !p.store_stock ||
    Object.keys(p.next).length || Object.keys(p.store_stock).length).map(p => ({
    id:p.id,item:p.onec_ref,pack:p.onec_pack,variant:p.onec_variant,units:p.onec_units,stores:p.next,
    count:Object.values(p.next).reduce((a,b) => a+b,0)
  }));
  const update = await client.query(`UPDATE products p SET store_stock=b.stores,stock=b.count,
      in_stock=b.count>0,stock_snapshot_at=$2
    FROM jsonb_to_recordset($1) AS b(id int,item uuid,pack uuid,variant uuid,units int,stores jsonb,count int)
    WHERE p.id=b.id AND p.onec_ref=b.item AND p.onec_pack=b.pack AND p.onec_variant IS NOT DISTINCT FROM b.variant
      AND p.onec_units=b.units AND p.onec_issue IS NULL AND p.price>0 AND
      (p.stock_snapshot_at IS NULL OR p.stock_snapshot_at<=$2)`,[JSON.stringify(changes),at]);
  if (update.rowCount !== changes.length) throw Error('changed');
  await client.query(`INSERT INTO settings(key,value,updated_at) VALUES ($1,$2,$3)
    ON CONFLICT (key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`,
    [setting,JSON.stringify(stats),at]);
}

async function sync(pool, {query=read, resolveWarehouse=warehouseFor, force=false}={}) {
  const client = await pool.connect();
  let locked = false, transaction = false, discard = false, stage = 'lock';
  const start = Date.now();
  try {
    // Та же блокировка, что у полного импорта. Сеть не удерживает транзакцию.
    locked = (await client.query('SELECT pg_try_advisory_lock(7340001) AS ok')).rows[0].ok;
    if (!locked) return {ok:false,busy:true};
    const { at, recent } = (await client.query(`SELECT clock_timestamp() AS at,
      EXISTS(SELECT FROM settings WHERE key=$1 AND updated_at > clock_timestamp()-interval '299 seconds') AS recent`,
      [setting])).rows[0];
    if (!force && recent) return {ok:true,recent:true};
    stage = 'products';
    const warehouses = new Map(stores.map(name => [ref(resolveWarehouse(name)),name]));
    if (warehouses.size !== stores.length || warehouses.has(null)) throw Error('warehouses');
    const {rows:products} = await client.query(`SELECT id,onec_ref,onec_pack,onec_variant,onec_units,store_stock,stock,in_stock,active
      FROM products WHERE price>0 AND onec_issue IS NULL AND onec_ref IS NOT NULL
      AND onec_pack IS NOT NULL AND onec_units>0 ORDER BY id`);
    if (!products.length) return {ok:true,empty:true};
    stage = 'registers';
    let requests = 0;
    const fetchRows = (...args) => { requests++; return query(...args); };
    const data = await registers([...new Set(products.map(p => p.onec_ref))],[...warehouses.keys()],fetchRows);
    stage = 'balance';
    const {stock,directory:ids} = snapshot(products,warehouses,data);
    stage = 'series';
    const labels = await directory(client,ids,fetchRows);
    const stats = {ok:true,at,products:products.length,series:labels.length,requests,
      tracked:stock.filter(r => r.tracked).length,plain:stock.filter(r => r.tracked===false).length,
      byStore:Object.fromEntries(stores.map(name => [name,products.filter(p => p.next[name]>0).length]))};
    stage = 'publish';
    await client.query('BEGIN');
    transaction = true;
    await publish(client,products,stock,labels,at,stats);
    await client.query('COMMIT');
    return {...stats,ms:Date.now()-start};
  } catch (e) {
    if (transaction) await client.query('ROLLBACK').catch(() => {discard=true;});
    const error = /^(?:HTTP\d{3}|size|format|warehouses|metadata|incomplete directory|changed|empty warehouse)$/.test(e.message)
      ? e.message : e.name === 'CatalogError' ? 'coverage' : 'failed';
    return {ok:false,stage,error};
  } finally {
    if (locked) await client.query('SELECT pg_advisory_unlock(7340001)').catch(() => {discard=true;});
    client.release(discard);
  }
}

function start(pool,invalidate) {
  if (!process.env.ONEC_ODATA_URL || process.env.ONEC_STOCK_SYNC === '0') return;
  const schedule = delay => setTimeout(tick,delay).unref();
  async function tick() {
    const started = Date.now();
    let delay = period;
    try {
      const result = await sync(pool);
      if (result.busy || result.recent) delay = 15000;
      else if (result.ok) {
        if (!result.empty) invalidate();
        console.log('stock series sync',JSON.stringify(result));
      } else console.error('stock series sync',JSON.stringify(result));
    } catch { console.error('stock series sync unavailable'); }
    schedule(Math.max(10000,delay-(Date.now()-started)));
  }
  schedule(12000);
}

module.exports = {sync,start};
