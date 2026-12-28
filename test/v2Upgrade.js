const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { Client, Pool } = require('pg');
const { migrate } = require('../src/db');
const { ledger } = require('../src/payments/orderBalance');
const { publicLink } = require('../src/payments/orderBill');

async function seedLegacy(db) {
  for (const file of ['accounts-and-orders.sql', 'club.sql']) {
    await db.query(readFileSync(join(__dirname, '../src/db', file), 'utf8'));
  }
  // Состояние до появления order_payment_pages. Две попытки, последняя открыта.
  await db.query(`
    INSERT INTO users(phone,password_hash,name,referral_code,referred_by) VALUES
      ('+79000000001','-','Заводчик','BREEDER',NULL),
      ('+79000000002','-','Владелец','OWNER',1);
    INSERT INTO orders(user_id,items,address,total,points_used,status) VALUES
      (2,'[{"price":215.25,"qty":1}]','Самовывоз',215.25,25,'confirmed'),
      (1,'[{"price":100,"qty":1}]','Самовывоз',100,0,'new'),
      (2,'[{"price":50,"qty":1}]','Самовывоз',50,0,'cancelled'),
      (1,'[{"price":125,"qty":1}]','Самовывоз',125,0,'delivered');
    INSERT INTO points(user_id,amount,reason,ref_type,ref_id) VALUES
      (1,150,'referral','user',2),(2,100,'registration','user',2),(2,-25,'redeem','order',1);
    CREATE TABLE order_payment_links (
      code text PRIMARY KEY, order_id integer NOT NULL REFERENCES orders(id),
      bank_number text UNIQUE NOT NULL, edit_revision integer NOT NULL DEFAULT 0,
      amount_kopecks bigint NOT NULL, actor integer REFERENCES users(id),
      created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
      form_url text, closed_at timestamptz, managed boolean NOT NULL DEFAULT false, ut_ref uuid
    );
    INSERT INTO order_payment_links
      (code,order_id,bank_number,amount_kopecks,created_at,expires_at,closed_at,managed,ut_ref)
    VALUES
      ('legacy_payment_code_01',1,'test-1',19025,'2026-11-18','2026-11-19','2026-11-19',true,
        '11111111-1111-4111-8111-111111111111'),
      ('legacy_payment_code_02',1,'test-2',19025,'2026-11-19','2026-11-21',NULL,true,
        '11111111-1111-4111-8111-111111111111');
  `);
}

async function snapshot(db) {
  const rows = async sql => (await db.query(sql)).rows;
  const [{ pages }] = await rows("SELECT to_regclass('order_payment_pages') AS pages");
  const state = {
    users: await rows('SELECT id,referral_code,referred_by FROM users ORDER BY id'),
    balances: await rows(`SELECT user_id,sum(amount)::int AS balance,count(*)::int AS entries
      FROM points GROUP BY user_id ORDER BY user_id`),
    points: await rows('SELECT id,user_id,amount,reason,ref_type,ref_id FROM points ORDER BY id'),
    orders: await rows(`SELECT id,user_id,status,items,(total*100)::int AS kopecks,points_used
      FROM orders ORDER BY id`),
    links: await rows(`SELECT code,order_id,bank_number,amount_kopecks::int,ut_ref,managed,
      actor,edit_revision,created_at,expires_at,closed_at,form_url FROM order_payment_links ORDER BY created_at,code`),
    pages: pages && await rows('SELECT order_id,code,by_number,ut_ref FROM order_payment_pages ORDER BY order_id'),
  };
  state.openOrders = state.orders.filter(o => !['cancelled', 'delivered'].includes(o.status)).length;
  const links = pages ? await ledger(db, 1) : state.links;
  state.publicUrl = publicLink({ PUBLIC_URL: 'https://preview.invalid' }, links.at(-1));
  if (pages) {
    state.attempts = links.map(link => ({
      total_kopecks: Number(link.total_kopecks), bank_state: link.bank_state,
    }));
  }
  return state;
}

async function upgrade(ctx, input) {
  if (input.fixture !== 'legacy' || input.runs !== 2) throw Error('Expected legacy fixture and two runs');
  const url = new URL(ctx.adapters.testDatabaseUrl);
  if (url.protocol !== 'postgres:' || url.hostname !== '127.0.0.1' ||
      url.pathname !== '/postgres' || url.search || url.hash) throw Error('Invalid local TEST_DATABASE_URL');
  const config = { host: '127.0.0.1', port: Number(url.port || 5432), ssl: false,
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password) };
  const admin = new Client({ ...config, database: 'postgres' });
  const created = [], databases = [];
  async function copy(template, run) {
    const database = 'ligalap_test_' + randomBytes(8).toString('hex');
    await admin.query(`CREATE DATABASE ${database} TEMPLATE ${template}`);
    created.push(database);
    const db = new Pool({ ...config, database });
    try {
      const { rows: [row] } = await db.query('SELECT current_database() AS name');
      if (row.name !== database) throw Error('Unexpected database for ISO-03');
      databases.push(row.name);
      return await run(db);
    } finally {
      await db.end();
    }
  }

  await admin.connect();
  try {
    const before = await copy('template0', async db => {
      await seedLegacy(db);
      if(input.negative)await db.query(`INSERT INTO points(user_id,amount,reason,ref_type,ref_id)
        VALUES(1,-200,'redeem','order',2)`);
      return snapshot(db);
    });
    // Исходная БД остаётся неизменной до конца проверки восстановления.
    const source = created[0];
    const check=input.negative&&require('../src/services/v2/cutAudit');
    const capture=async db=>{
      const conn=await db.connect();
      try{
        await conn.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        try{return await check.manifest(conn);}
        finally{await conn.query('ROLLBACK');}
      }finally{conn.release();}
    };
    const { first, retry, audit, saved } = await copy(source, async db => {
      await migrate(db);
      const first = await snapshot(db);
      const saved=check&&await capture(db);
      await migrate(db);
      const audit=check&&await check.compare(saved,await capture(db));
      return { first, retry: await snapshot(db),audit,saved };
    });
    // Keep the original fingerprints outside the recovered database. An
    // equal total or a fresh checkpoint there must not conceal a changed link.
    const recovery=check&&await copy(created[1], async db=>{
      const verified=await check.compare(saved,await capture(db));
      await db.query("UPDATE order_payment_links SET bank_number='test-damaged' WHERE bank_number='test-2'");
      const damaged=await check.compare(saved,await capture(db));
      return {verified,damaged};
    });
    const restored = await copy(source, snapshot);
    const changedOnRetry = Object.keys(first).filter(key => !isDeepStrictEqual(first[key], retry[key])).length;
    return { before, first, retry, restored, changedOnRetry, databases,audit,recovery };
  } finally {
    const errors = [];
    for (const database of created.reverse()) {
      try { await admin.query('DROP DATABASE ' + database); }
      catch (error) { errors.push(error); }
    }
    await admin.end();
    if (errors.length) throw new AggregateError(errors, 'ISO-03 database cleanup failed');
  }
}

module.exports = { upgrade };
