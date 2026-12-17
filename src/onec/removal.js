const {createHmac}=require('node:crypto');
const schema=`
CREATE TABLE IF NOT EXISTS archive_filter_key(singleton boolean PRIMARY KEY CHECK(singleton), secret uuid DEFAULT gen_random_uuid());
INSERT INTO archive_filter_key(singleton) VALUES(true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS archive_exclusions(digest text PRIMARY KEY, removed_by int, removed_at timestamptz DEFAULT now());`;

async function filter(db){
  await db.query('SELECT pg_advisory_xact_lock(915338)');
  const {rows:[{secret}]}=await db.query('SELECT secret FROM archive_filter_key');
  const hash=n=>createHmac('sha256',secret).update(n).digest('hex');
  const excluded=new Set((await db.query('SELECT digest FROM archive_exclusions')).rows.map(r=>r.digest));
  return {hash,excluded};
}
function strip(order,skip){
  const phones=order.phones.filter(n=>!skip(n));
  if(phones.length===order.phones.length)return order;
  if(!phones.length)return null;
  const {lines,warehouse,store,service=[]}=order.data;
  return {...order,phones,data:{lines,warehouse,store,service:service.filter(n=>phones.includes(n)),redacted:true}};
}
async function prepare(db,orders){
  const {hash,excluded}=await filter(db);
  if(!excluded.size)return orders;
  return orders.map(o=>strip(o,n=>excluded.has(hash(n)))).filter(Boolean);
}
async function remove(pool,id,revision,admin){
  const db=await pool.connect();
  try{
    await db.query('BEGIN');
    const {hash}=await filter(db);
    const {rows:[contact]}=await db.query('DELETE FROM archive_contacts WHERE id=$1 AND revision=$2 RETURNING phone',[id,revision]);
    if(!contact){await db.query('ROLLBACK');return false}
    await db.query("DELETE FROM analytics_actions WHERE subject=$1",['c'+id]);
    const n=contact.phone;
    await db.query('INSERT INTO archive_exclusions(digest,removed_by) VALUES($1,$2)',[hash(n),admin]);
    await db.query('DELETE FROM archive_orders WHERE phones=ARRAY[$1::text]',[n]);
    const {rows}=await db.query('SELECT id,phones,data FROM archive_orders WHERE $1=ANY(phones) FOR UPDATE',[n]);
    for(const row of rows){
      const {phones,data}=strip(row,v=>v===n);
      let group=null;
      if(phones.length>1){
        await db.query('INSERT INTO archive_groups(phones) VALUES($1) ON CONFLICT DO NOTHING',[phones]);
        group=(await db.query('SELECT id FROM archive_groups WHERE phones=$1',[phones])).rows[0].id;
      }
      await db.query('UPDATE archive_orders SET phones=$2,data=$3,group_id=$4 WHERE id=$1',[row.id,phones,data,group]);
    }
    await db.query('DELETE FROM archive_groups WHERE $1=ANY(phones)',[n]);
    await db.query('COMMIT');
    return true;
  }catch(e){await db.query('ROLLBACK');throw e}
  finally{db.release()}
}
module.exports={schema,prepare,remove};
