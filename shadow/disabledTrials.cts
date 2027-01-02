'use strict';
import type { Db } from './serverTypes.cts';

// Empty on installation. Only the explicit pre-launch migration may populate
// this list. Never classify a customer by their name or phone at runtime.
async function install(db:Db){
  await db.query(`CREATE TABLE IF NOT EXISTS v2.disabled_trial_clients(
    user_id integer PRIMARY KEY CHECK(user_id>0),phone text UNIQUE NOT NULL,
    disabled_at timestamptz NOT NULL DEFAULT clock_timestamp())`);
}
const eligible=(id:'c.id'|'a.user_id'|'f.user_id')=>
  `NOT EXISTS(SELECT FROM v2.disabled_trial_clients trial WHERE trial.user_id=${id})`;
async function disabled(db:Db,phone:string,id?:number|null){
  return (await db.query('SELECT FROM v2.disabled_trial_clients WHERE phone=$1 OR user_id=$2 LIMIT 1',[phone,id??null])).rows.length>0;
}

// Caller owns the transaction and has verified the database binding. Refuse
// a changed cohort, an active cutover or links to any imported identity.
async function ignorePrelaunch(db:Db){
  await db.query('SAVEPOINT prelaunch_clients');
  try{
    await db.query('SELECT pg_advisory_xact_lock(915345, 2)');
    await install(db);
    await db.query('LOCK TABLE v2.client_accounts,v2.desk_clients,v2.client_applications,v2.disabled_trial_clients IN SHARE ROW EXCLUSIVE MODE');
    const {rows:[state]}=await db.query('SELECT confirmed_at FROM v2.order_cutover WHERE singleton FOR UPDATE');
    if(!state||state.confirmed_at!==null)throw Error();
    const {rows:[result]}=await db.query<{ok:boolean}>(`SELECT
      (SELECT count(*)=2 AND bool_and(translate(a.name,'ТЕСПРОВКАЫЙЯ','теспровкаыйя')
        ~* '(^|[[:space:]])(тест|тестовый|тестовая|test|проверка)([[:space:]]|$)')
        FROM v2.client_accounts a)
      AND (SELECT count(*)=1 FROM v2.client_accounts a WHERE EXISTS(
        SELECT FROM v2.client_applications x WHERE x.user_id=a.id AND x.phone=a.phone AND x.verified_at IS NOT NULL))
      AND (SELECT count(*)=1 FROM v2.desk_clients)
      AND (SELECT count(*)=1 FROM v2.desk_clients d JOIN v2.client_accounts a ON d.id=a.id AND d.phone=a.phone)
      AND NOT EXISTS(SELECT FROM v2.client_accounts a JOIN public.users u ON u.id=a.id OR u.phone IN (a.phone,substr(a.phone,2)))
      AND NOT EXISTS(SELECT FROM v2.client_accounts a JOIN public.verified_phones v ON v.phone=a.phone OR v.uid=a.id)
      AND NOT EXISTS(SELECT FROM v2.client_accounts a JOIN public.archive_contacts c ON a.phone=c.phone)
      AND NOT EXISTS(SELECT FROM v2.client_accounts a JOIN public.orders o ON a.id=o.user_id)
      AND NOT EXISTS(SELECT FROM v2.orders)
      AND NOT EXISTS(SELECT FROM v2.disabled_trial_clients t WHERE NOT EXISTS(
        SELECT FROM v2.client_accounts a WHERE t.user_id=a.id AND t.phone=a.phone)) AS ok`);
    if(!result?.ok)throw Error();
    await db.query(`INSERT INTO v2.disabled_trial_clients(user_id,phone)
      SELECT id,phone FROM v2.client_accounts ON CONFLICT (user_id) DO NOTHING`);
    const {rows:[verified]}=await db.query(`SELECT count(*)::int AS n FROM v2.disabled_trial_clients t
      JOIN v2.client_accounts a ON t.user_id=a.id AND t.phone=a.phone`);
    if(verified?.n!==2)throw Error();
    await db.query('RELEASE SAVEPOINT prelaunch_clients');
    return verified.n as number;
  }catch{
    await db.query('ROLLBACK TO SAVEPOINT prelaunch_clients');
    await db.query('RELEASE SAVEPOINT prelaunch_clients');
    throw Error('V2_PRELAUNCH_CLIENTS');
  }
}
const api={install,eligible,disabled,ignorePrelaunch};
export type Module=typeof api;
module.exports=api;
