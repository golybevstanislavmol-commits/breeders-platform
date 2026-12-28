// Preloaded only in the isolated server started by the ISO test fixture.
const { restrictNetwork } = require('../src/services/v2/iso');
const db = new URL(process.env.DATABASE_URL);
if (process.env.NODE_ENV !== 'test' || db.hostname !== '127.0.0.1' ||
    !/^\/ligalap_test_[a-f0-9]{16}$/.test(db.pathname)) throw Error('Expected temporary local database');
restrictNetwork({
  dbHost: db.hostname, dbPort: Number(db.port || 5432),
  onBlocked() { if (process.connected) process.send('blocked-egress'); },
});
