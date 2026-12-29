const { isPreview, preparePreview } = require('./config');
if (process.argv.includes('--preview') || isPreview(process.env)) preparePreview(process.env);

const { createApp } = require('./app');
const { migrate } = require('./db');
const { ensureAdmin } = require('./bootstrap');
const { startJobs } = require('./jobs');

async function start() {
  const app = createApp();
  await migrate();
  await ensureAdmin();
  if (isPreview(process.env) && process.env.LL_REVIEW_BATCH) await require('../scripts/previewReview').provision(process.env);
  const port = process.env.PORT || 3000;
  app.listen(port, process.env.NODE_ENV === 'test' ? '127.0.0.1' : undefined, () => console.log(`Listening on ${port}`));
  startJobs();
  if (isPreview(process.env)) require('./services/v2/sandbox').start();
}

start().catch((e) => { console.error(e); process.exit(1); });
