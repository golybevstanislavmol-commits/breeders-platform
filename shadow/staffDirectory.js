'use strict';
const {ref}=require('../src/onec/identity');
const {normalize}=require('../src/onec/managerLinks');
const {readStaff}=require('./historyDirect');

function unavailable(error){
  // Never forward 1C response text or transport settings.
  const status=[401,403,429].includes(error?.httpStatus)?error.httpStatus:null;
  return Object.assign(Error('staff_directory_unavailable'),{httpStatus:status});
}
function person(row){
  const label=row.Description.trim();
  if(label.length>256||/[\p{Cc}\p{Cf}]/u.test(label))throw Error('invalid_label');
  return Object.freeze({ref:ref(row.Ref_Key),label});
}
function create(env,{clock=Date.now}={}){
  // Keep only display values in memory. Never reuse an earlier lookup as
  // proof that a user is still active at the time of binding.
  let cached,pending,expires=0;
  async function list(){
    if(cached&&clock()<expires)return cached;
    if(!pending)pending=(async()=>{
      try{
        const rows=await readStaff(env);
        cached=Object.freeze(rows.map(person).sort((a,b)=>a.label.localeCompare(b.label,'ru')));
        expires=clock()+60000;
        return cached;
      }catch(e){throw unavailable(e)}
    })().finally(()=>{pending=null});
    return pending;
  }
  async function byId(value){
    const id=ref(value);
    if(!id)return null;
    try{
      const row=await readStaff(env,id);
      const found=row?person(row):null;
      if(cached?.find(u=>u.ref===id)?.label!==found?.label)expires=0;
      return found;
    }catch(e){throw unavailable(e)}
  }
  async function search(value){
    if(typeof value!=='string'||value.length>90)return [];
    const q=normalize(value);
    if(!q)return [];
    if(ref(q)){
      const exact=await byId(q);
      return exact?[exact]:[];
    }
    const words=q.split(' ');
    // The 21st match tells the view to request a narrower query.
    return (await list()).filter(u=>{
      const name=normalize(u.label);
      return words.every(w=>name.includes(w));
    }).slice(0,21);
  }
  return {list,byId,search};
}
module.exports={create};
