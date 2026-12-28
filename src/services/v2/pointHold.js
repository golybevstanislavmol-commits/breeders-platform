'use strict';
const {one}=require('./ut');

// Bind both the city mapping and the point through confirmation or dispatch.
// Lock the config first, in the same order as a city reassignment.
async function locked(db,point){
 await db.query('SELECT id FROM sku_config WHERE id FOR SHARE');
 return one(db,'SELECT * FROM ship_effective_points WHERE point=$1 AND enabled FOR SHARE',[point]);
}
const sameWarehouse=(p,d)=>!!p?.effective_warehouse&&p.effective_warehouse===d.warehouse;
async function held(db,d){
 if(d.method!=='pickup'||!d.point)return false;
 const p=await locked(db,d.point);
 return !sameWarehouse(p,d)||p.generation!==(d.pointGeneration??0);
}
async function reopen(db,d){
 const p=await locked(db,d.point);
 if(!sameWarehouse(p,d))return false;
 Object.assign(d,{pointGeneration:p.generation,city:p.city,address:p.city+', '+p.address});
 return true;
}
module.exports={locked,held,reopen};
