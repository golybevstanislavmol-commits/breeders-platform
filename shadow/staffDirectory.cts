'use strict';
import type { Row } from './serverTypes.cts';
const {ref}=require('../src/onec/identity');
const {normalize}=require('../src/onec/managerLinks');
const {readStaff}=require('./historyDirect.cts');

function unavailable(error: {httpStatus: number}){
  // Never forward 1C response text or transport settings.
  const status=[401,403,429].includes(error?.httpStatus)?error.httpStatus:null;
  return Object.assign(Error('staff_directory_unavailable'),{httpStatus:status});
}
function person(row: Row){
  const label: string=row.Description.trim();
  if(label.length>256||/[\p{Cc}\p{Cf}]/u.test(label))throw Error('invalid_label');
  return Object.freeze({ref:ref(row.Ref_Key),label});
}
function create(env: NodeJS.ProcessEnv,{clock=Date.now}: { clock?: () => number }={}){
  // Keep only display values in memory. Never reuse an earlier lookup as
  // proof that a user is still active at the time of binding.
  type Directory = readonly {ref:string; label:string}[];
  let cached: Directory | undefined,pending: Promise<Directory> | null | undefined,expires=0;
  async function list(){
    if(cached&&clock()<expires)return cached;
    if(!pending)pending=(async()=>{
      try{
        const rows: Row[]=await readStaff(env);
        cached=Object.freeze(rows.map(person).sort((a: Row,b: Row)=>a.label.localeCompare(b.label,'ru')));
        expires=clock()+60000;
        return cached;
      }catch(e){throw unavailable(e as {httpStatus: number})}
    })().finally(()=>{pending=null});
    return pending;
  }
  async function byId(value: string){
    const id=ref(value);
    if(!id)return null;
    try{
      const row=await readStaff(env,id);
      const found=row?person(row):null;
      if(cached?.find((u: Row)=>u.ref===id)?.label!==found?.label)expires=0;
      return found;
    }catch(e){throw unavailable(e as {httpStatus: number})}
  }
  async function search(value: unknown){
    if(typeof value!=='string'||value.length>90)return [];
    const q=normalize(value);
    if(!q)return [];
    if(ref(q)){
      const exact=await byId(q);
      return exact?[exact]:[];
    }
    const words=q.split(' ');
    // The 21st match tells the view to request a narrower query.
    return (await list()).filter((u: Row)=>{
      const name=normalize(u.label);
      return words.every((w: string)=>name.includes(w));
    }).slice(0,21);
  }
  return {list,byId,search};
}
module.exports={create};
