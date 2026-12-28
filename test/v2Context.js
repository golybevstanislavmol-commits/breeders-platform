const { randomUUID } = require('node:crypto');
const { channel } = require('node:diagnostics_channel');
const { startLocal } = require('../scripts/local-test');

const runs = new WeakMap();

function validate({ source, clock }) {
  if (source !== 'fake') throw Error('Only fake adapters are allowed');
  const midnight = clock + 'T00:00:00.000Z';
  const time = Date.parse(midnight);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== midnight) throw Error('Invalid UTC clock');
  return time;
}

async function startContext(input) {
  let time = validate(input);
  const run = { start: time, liveCalls: 0 };
  const clock = {
    now: () => new Date(time),
    advance(ms) {
      if (!Number.isSafeInteger(ms) || ms < 0 || !Number.isFinite(new Date(time + ms).getTime())) {
        throw Error('Invalid clock step');
      }
      time += ms;
    },
  };
  const requests = [], events = [];
  // В журнал не попадают адресат, секреты, тело запроса и параметры URL.
  const fake = (adapter, reply) => async (url, { method = 'GET' } = {}) => {
    requests.push({ adapter, method, host: new URL(url).host, at: clock.now().toISOString() });
    if (reply === undefined) throw Error('No fake response configured for ' + adapter);
    return Response.json(reply);
  };
  const adapters = Object.freeze({
    sms: fake('sms', { cnt: 1, id: 1 }),
    bank: fake('bank', input.replies?.bank),
    onec: fake('onec', input.replies?.onec),
    telegram: fake('telegram', input.replies?.telegram),
    mail: fake('mail', input.replies?.mail),
    storage: fake('storage', input.replies?.storage),
  });

  const { db: tx, base, close, adminPhone, password } = await startLocal({ onBlocked() { run.liveCalls++; } });
  try {
    await tx.query('BEGIN');
  } catch (error) {
    await close();
    throw error;
  }
  // Считаем реальные HTTP-запросы из тестового процесса, кроме обращений к самому стенду.
  const outgoing = channel('undici:request:create');
  const observe = ({ request }) => {
    if (String(request.origin) !== base) run.liveCalls++;
  };
  const http = channel('http.client.request.start');
  const observeHttp = ({ request }) => {
    if (request.protocol + '//' + request.getHeader('host') !== base) run.liveCalls++;
  };
  outgoing.subscribe(observe);
  http.subscribe(observeHttp);
  const ctx = {
    tx, base, clock, source:input.source, adminPhone, password, adapters, requests, events,
    actor: { id: null, staffRole: null, membershipId: null, epoch: 0 },
    commandId: randomUUID(), entityId: null, expectedRevision: 0, policyVersion: 1,
    emit(event) { events.push(structuredClone(event)); },
    async close() {
      outgoing.unsubscribe(observe);
      http.unsubscribe(observeHttp);
      runs.delete(ctx);
      try { await tx.query('ROLLBACK'); }
      finally { await close(); }
    },
  };
  runs.set(ctx, run);
  return ctx;
}

async function contract(ctx, input) {
  const start = validate(input);
  const run = runs.get(ctx);
  if (!run || run.start !== start) throw Error('Expected an active context with the requested clock');
  return { liveCalls: run.liveCalls };
}

module.exports = { startContext, contract };
