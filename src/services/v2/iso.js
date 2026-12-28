'use strict';

async function sandbox(ctx, {mode, adapter}) {
  return {allowed: mode === 'preview' && adapter === 'fake'};
}

// In the stand only pg can connect to the private Postgres endpoint. This
// runs before loading any module that may capture fetch or start a client.
function restrictNetwork({dbHost='postgres.railway.internal', dbPort=5432, onBlocked} = {}) {
  const net = require('node:net');
  const connect = net.Socket.prototype.connect;
  const denied = () => { onBlocked?.(); throw new Error('LL_PREVIEW_NETWORK'); };
  globalThis.fetch = async () => denied();
  net.Socket.prototype.connect = function (...args) {
    // net.connect wraps the options in a normalized [options, callback] pair.
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const {host,port,path} = typeof first === 'object' ? first : {port:first,host:args[1]};
    if (path || host !== dbHost || Number(port) !== dbPort) return denied();
    return connect.apply(this, args);
  };
}

// This is the status check after object-level access has already been evaluated.
async function addressPolicy(ctx, {status, posted}) {
  const { isCancelledStatus } = require('../archiveStatus');
  return {visible: ctx.mayViewAddresses === true && posted === true &&
    typeof status === 'string' && !!status.trim() && !isCancelledStatus(status)};
}

// Shared by the manual gateway and the automatic link worker. The existing
// status-only mode is preserved when the write switch is turned off.
function billingWrites(env) {
  return !require('../../config').isPreview(env) && env.SBER_ORDER_LINKS === '1';
}

// Explicit exercise of the read-only path, never a scheduled/live poll.
async function switches(ctx, {feature, enabled, pending}) {
  const numbers = ctx.pendingNumbers;
  if (feature !== 'billing' || enabled !== false ||
      !(await sandbox(ctx, {mode:'preview', adapter:ctx.source})).allowed ||
      typeof ctx.adapters?.bank !== 'function' || ctx.adapters.bank === fetch ||
      !Array.isArray(numbers) || pending !== numbers.length ||
      numbers.some(n => typeof n !== 'string' || !n)) {
    throw new Error('Expected a read-only billing simulation');
  }
  const calls = [];
  const simulate = (url, options) => {
    const action = new URL(url).pathname.split('/').at(-1);
    calls.push(action);
    if (action !== 'getOrderStatusExtended.do') throw Error('Read-only gateway');
    return ctx.adapters.bank(url, options);
  };
  const bank = require('../../payments/gateway').createGateway({
    SBER_TEST_USERNAME:'simulation', SBER_TEST_PASSWORD:'simulation'
  }, simulate);
  for (const orderNumber of numbers) {
    await bank.call('getOrderStatusExtended', {orderNumber});
  }
  return {checked:calls.length, newCharges:calls.filter(call => call === 'register.do').length};
}

module.exports = { sandbox, restrictNetwork, addressPolicy, billingWrites, switches };
