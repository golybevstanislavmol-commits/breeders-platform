// Отдельная база на локальном PostgreSQL. Не наследуем переменные приложения.
const { Client } = require('pg');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const path = require('node:path');

async function startLocal({ sberOrderLinks, onBlocked, iam } = {}) {
  const port = Number(process.env.TEST_PORT || 35439);
  const base = 'http://127.0.0.1:' + port;
  const url = new URL(process.env.TEST_DATABASE_URL);
  if (url.protocol !== 'postgres:' || url.hostname !== '127.0.0.1' || url.search || url.pathname !== '/postgres') {
    throw Error('Use postgres://user:password@127.0.0.1:port/postgres without options');
  }
  const database = 'ligalap_test_' + randomBytes(8).toString('hex');
  const admin = new Client({ connectionString: url.href });
  await admin.connect();
  await admin.query('CREATE DATABASE ' + database);
  url.pathname = '/' + database;
  const db = new Client({ connectionString: url.href, types: require('../src/money').types });
  const password = randomBytes(16).toString('hex');
  const adminPhone = '70000000000';
  const args = onBlocked ? ['--require', './test/v2Child.js', 'src/server.js'] : ['src/server.js'];
  const child = spawn(process.execPath, args, {
    cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'inherit', ...(onBlocked ? ['ipc'] : [])],
    env: { ...(iam && {LL_IAM:'1'}), NODE_ENV: 'test', DATABASE_URL: url.href, SESSION_SECRET: randomBytes(32).toString('hex'),
      ...(sberOrderLinks != null && { SBER_ORDER_LINKS: sberOrderLinks === true ? '1' : '0' }),
      PORT: String(port), ADMIN_PHONE: adminPhone, ADMIN_PASSWORD: password, PUBLIC_URL: base },
  });
  if (onBlocked) child.on('message', message => {
    if (message === 'blocked-egress') onBlocked();
  });
  async function close() {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    }
    await db.end();
    await admin.query('DROP DATABASE ' + database);
    await admin.end();
  }
  try {
    await db.connect();
    let ready = false;
    child.stdout.on('data', data => { if (data.toString().includes('Listening on ' + port)) ready = true; });
    for (let i = 0; i < 150 && !ready && child.exitCode === null; i++) await delay(100);
    if (!ready || !(await fetch(base + '/health')).ok) throw Error('Test server did not start');
    return { base, db, adminPhone, password, close };
  } catch (error) {
    await close();
    throw error;
  }
}
module.exports = { startLocal };
if (require.main === module) startLocal().then(({ base, close }) => {
  console.log('Локальный стенд:', base, '— зарегистрируйте тестового пользователя. Для остановки нажмите Ctrl+C.');
  const stop = () => close().catch(console.error);
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
});
