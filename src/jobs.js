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

// Разовые исследования при внедрении 1С. Штатный обмен и аналитика от них не зависят.
function startDiagnostics() {
  if (process.env.ONEC_STARTUP_DIAGNOSTICS !== '1') return;
  simulator.run(pool).catch(()=>console.error('ut-simulator2 unavailable'));
  require('./onec/frequency').run(pool).catch(() => console.error('archive-frequency-v1 unavailable'));
  require('./onec/value').run(pool).catch(() => console.error('archive-value-v1 unavailable'));
  require('./onec/orderStudy').run(pool).catch(()=>console.error('order-study-2 failed'));
  require('./onec/settingsStudy').run(pool).catch(()=>console.error('ut-config3 failed'));
  ONEC.startup(pool).catch(() => console.error('onec-schema failed to run'));
}

function startJobs() {
  if (require('./config').isPreview(process.env)) return false;
  require('./payments/routes').start();
  require('./payments/orderLinks').start();
  utOrders.start(pool,inTx);
  images.start(pool, FEED);
  FEED.startFeedSchedule();
  require('./onec/stockSync').start(pool, require('./services/storefront').invalidateCatalog);
  require('./onec/paymentSync').start(pool);
  require('./analytics').start(pool);
  require('./onec/archive').startup(pool).catch(() => console.error('archive-import unavailable'));
  // Импорт и проверки со своими явными переключателями.
  require('./onec/audit').startup(pool).catch(() => console.error('kaudit failed'));
  require('./onec/table').verify(pool).catch(() => console.error('klatz-table-check failed'));
  KLATZ.startup(pool).catch(() => console.error('onec-klatz failed'));
  ONECProducts.startup(pool).catch(() => console.error('onec-products-v1 failed'));
  startDiagnostics();
  SEARCH.reindex().then(n => console.log(`search index: ${n} products`)).catch(e => console.error('search index', e.message));
  require('./telegram').start().catch(e => console.error('telegram start', e.message));
}

module.exports = { startJobs };
