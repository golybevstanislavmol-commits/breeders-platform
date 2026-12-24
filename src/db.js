const { useDemoCatalog } = require('./config');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Pool } = require('pg');

const pool = new Pool({
  types: require('./money').types,
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : undefined,
});

// Порядок важен для обновления старых баз. Все части выполняются одним запросом.
const SCHEMA = [
  'accounts-and-orders.sql',
  'onec-exchange.sql',
  'order-history.sql',
  'club.sql',
  'storefront.sql',
  'kennels.sql',
  'offspring-and-calendar.sql',
  'telegram.sql',
  'multiple-kennels.sql',
  'loyalty.sql',
  'search-and-settings.sql',
  'promotions.sql',
  'access-security.sql',
  'auth-security.sql',
  'sber-test.sql',
  'tbank-test.sql',
].map(file => readFileSync(join(__dirname, 'db', file), 'utf8')).join('');

// Тестовый каталог (товары KLATZ! с kotmatros.ru) — до подключения XML-выгрузки.
// Новые товары добавляются; у существующих обновляются описание, фото и характеристики,
// а цена, название и видимость, заданные в админке, не трогаются.
async function seedTestCatalog() {
  const { petOf, categoryOf } = require('./catalog');
  const list = require('../data/test-catalog.json');
  for (const [i, p] of list.entries()) {
    await pool.query(
      `INSERT INTO products (external_id, sku, brand, name, pack, price, url, image, sort, description, features, images, pet, category)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       ON CONFLICT (external_id) DO UPDATE SET sku=EXCLUDED.sku, url=EXCLUDED.url, image=EXCLUDED.image,
         description=EXCLUDED.description, features=EXCLUDED.features, images=EXCLUDED.images,
         pet=EXCLUDED.pet, category=EXCLUDED.category`,
      [p.external_id, p.sku, p.brand, p.name, p.pack, p.price, p.url, p.image, 10 + i,
       p.description || null, JSON.stringify(p.features || []), JSON.stringify(p.images || []), petOf(p), categoryOf(p)]);
  }
  // Старые товары-заглушки больше не показываем.
  await pool.query(`UPDATE products SET active=false WHERE external_id IS NULL AND name LIKE '%(пример)'`);
}

async function migrate() {
  await pool.query(SCHEMA);
  await pool.query(require('./onec/archive').schema);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS desk_contact_id integer UNIQUE
    REFERENCES archive_contacts(id) ON DELETE SET NULL`);
  await pool.query(require('./phones').schema);
  await pool.query(require('./analytics').schema);
  const client=await pool.connect();
  try{
    const counts=await require('./services/clientLabels').fillOnce(client);
    if(counts)console.log('archive-client-labels',JSON.stringify(counts));
  }finally{client.release()}
  // Тестовый каталог — только пока не подключена настоящая выгрузка.
  const { rows } = await pool.query("SELECT value FROM settings WHERE key='feed_url'");
  const feed = rows[0] ? rows[0].value : process.env.CATALOG_FEED_URL;
  if (useDemoCatalog(process.env, feed)) await seedTestCatalog();
}

module.exports = { pool, migrate };
