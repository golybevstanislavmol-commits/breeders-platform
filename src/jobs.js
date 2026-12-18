const simulator = require('./onec/simulator');
const KLATZ = require('./onec/klatz');
const ONECProducts = require('./onec/products');
const ONEC = require('./onec/probe');
const utOrders = require('./onec/exchangeAdmin');
const images = require('./catalogImages');
const FEED = require('./feed');
const SEARCH = require('./search');
const { pool } = require('./db');
const { inTx } = require('./db/transaction');

function startDiagnostics() {
  simulator.run(pool).catch(()=>console.error('ut-simulator2 unavailable'));
  require('./onec/frequency').run(pool).catch(() => console.error('archive-frequency-v1 unavailable'));
  require('./onec/value').run(pool).catch(() => console.error('archive-value-v1 unavailable'));
  require('./onec/audit').startup(pool).catch(() => console.error('kaudit failed'));
  require('./onec/orderStudy').run(pool).catch(()=>console.error('order-study-2 failed'));
  require('./onec/settingsStudy').run(pool).catch(()=>console.error('ut-config3 failed'));
  require('./onec/table').verify(pool).catch(() => console.error('klatz-table-check failed'));
  KLATZ.startup(pool).catch(() => console.error('onec-klatz failed'));
  ONECProducts.startup(pool).catch(() => console.error('onec-products-v1 failed'));
  ONEC.startup(pool).catch(() => console.error('onec-schema failed to run'));
}

function startJobs() {
  require('./payments/routes').start();
  utOrders.start(pool,inTx);
  images.start(pool, FEED);
  FEED.startFeedSchedule();
  require('./analytics').start(pool);
  require('./onec/archive').startup(pool).catch(() => console.error('archive-import unavailable'));
  startDiagnostics();
  SEARCH.reindex().then(n => console.log(`search index: ${n} products`)).catch(e => console.error('search index', e.message));
  require('./telegram').start().catch(e => console.error('telegram start', e.message));
}

module.exports = { startJobs };
