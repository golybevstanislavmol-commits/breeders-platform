'use strict';
const {isLead}=require('../../department');
const {stop}=require('./crmCalendar');
const changed=()=>stop(409,'Пункт или часы приёма изменились. Повторно согласуйте возврат.');
const listing=`SELECT p.point,p.city,p.address,p.generation,p.enabled,
  coalesce(r.id,0) AS version,r.hours,
  coalesce(r.enabled AND p.enabled AND p.generation=r.generation,false) AS accepting
  FROM ship_points p LEFT JOIN LATERAL (
    SELECT id,enabled,generation,hours FROM ret_points WHERE point=p.point ORDER BY id DESC LIMIT 1
  ) r ON true`;

async function list(db){
  return (await db.query(listing+' ORDER BY p.city,p.address,p.point')).rows;
}
async function save(db,u,b){
  if(!isLead(u)&&!u.is_admin)stop(403,'Нет доступа.');
  if(typeof b.point!=='string'||!['0','1'].includes(b.enabled))stop(422,'Выберите пункт и режим приёма.');
  const enabled=b.enabled==='1',hours=typeof b.returnHours==='string'?b.returnHours.trim():'';
  if(enabled&&!hours||hours.length>180||hours.includes('\0'))stop(422,'Укажите часы приёма возвратов.');
  await db.query('SELECT FROM ship_points WHERE point=$1 FOR UPDATE',[b.point]);
  const {rows:[p]}=await db.query(listing+' WHERE p.point=$1',[b.point]);
  if(!p||!p.enabled||String(p.version)!==b.pointVersion||String(p.generation)!==b.generation)changed();
  await db.query('INSERT INTO ret_points(point,generation,hours,enabled,actor) VALUES($1,$2,$3,$4,$5)',
    [p.point,p.generation,hours,enabled,u.id]);
}
async function select(db,version,checked='1'){
  if(typeof version!=='string'||!/^[1-9]\d{0,9}$/.test(version)||+version>2147483647||checked!=='1')
    stop(422,'Выберите действующий склад и подтвердите часы приёма.');
  // Wait for a concurrent schedule change first. The next statement needs
  // a new READ COMMITTED snapshot of the append-only return-point history.
  await db.query(`SELECT FROM ship_points p JOIN ret_points r USING(point)
    WHERE r.id=$1 FOR SHARE OF p`,[version]);
  const {rows:[p]}=await db.query(listing+' WHERE r.id=$1',[version]);
  if(!p?.accepting)changed();
  return {id:p.version,place:p.city+', '+p.address,hours:p.hours};
}

function needsPoint(c){
  return c.kind==='physical'&&c.method==='warehouse'&&!c.parent;
}
module.exports={list,save,select,needsPoint};
