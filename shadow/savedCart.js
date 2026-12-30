'use strict';
const {randomUUID}=require('node:crypto');

// One Shadow web process owns the encrypted profile store. Restore and save
// are synchronous. Only checkout spans awaits and needs an account-wide lock.
function create(profiles){
  const checkingOut=new Set();
  return function attach({identity,customer,role,profile},personalKey,version=identity.version){
    if(customer)return;
    const key='cart/'+personalKey;
    const state=profile.shop??={kind:role,lines:new Map(),history:[],sequence:0};
    function read(){
      const data=profiles.get(key);
      return data?.version===version&&data?.kind===role?data:null;
    }
    const saved=read(),revision=saved?.revision;
    if(state.revision!==revision){
      state.lines=new Map(saved?.lines.map(line=>[line.id,line]));
      state.revision=revision;
      delete state.quote;
      delete state.notice;
      delete state.undo;
    }
    return {
      busy:()=>checkingOut.has(key),
      begin:()=>checkingOut.add(key),
      end:()=>checkingOut.delete(key),
      current:()=>revision===read()?.revision,
      save(){
        // Never persist checkout tokens, trial history or delivery fields.
        const next=randomUUID();
        try{
          profiles.set(key,{version,kind:role,revision:next,lines:[...state.lines.values()]});
          state.revision=next;
        }catch(error){
          state.revision=null; // force a reload even if the first write failed
          throw error;
        }
      }
    };
  };
}
module.exports={create};
