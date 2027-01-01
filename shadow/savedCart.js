'use strict';
const {randomUUID}=require('node:crypto');

// One Shadow web process owns the encrypted profile store. Restore and save
// are synchronous. Only checkout spans awaits and needs an account-wide lock.
function create(profiles){
  const checkingOut=new Set(),cleanup=new Map();
  return function attach({identity,customer,role,profile},personalKey,version=identity.version){
    if(customer)return;
    const key='cart/'+personalKey;
    const state=profile.shop??={kind:role,lines:new Map(),history:[],sequence:0};
    function write(lines){
      // Never persist form tokens, trial history or delivery fields.
      const data={version,kind:role,revision:randomUUID(),lines};
      profiles.set(key,data);
      cleanup.delete(key);
      return data;
    }
    function read(){
      const data=profiles.get(key);
      if(!data||data.version!==version||data.kind!==role)return null;
      // Never resurrect a committed cart in another tab while its cleanup
      // is pending. Retry only the exact revision that was purchased.
      if(!cleanup.has(key))return data;
      if(cleanup.get(key)!==data.revision){
        cleanup.delete(key);
        return data;
      }
      try{return write([])}catch{return null}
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
      // The ledger key survives lost responses and restarts. This is not
      // the browser's review nonce, which must still expire independently.
      orderKey:revision,
      busy:()=>checkingOut.has(key),
      begin:()=>checkingOut.add(key),
      end:()=>checkingOut.delete(key),
      current:()=>revision===read()?.revision,
      save({purchased=false}={}){
        try{
          if(purchased&&revision!==read()?.revision)return;
          state.revision=write([...state.lines.values()]).revision;
        }catch(error){
          if(purchased&&revision)cleanup.set(key,revision);
          state.revision=null; // force a reload even if the first write failed
          throw error;
        }
      }
    };
  };
}
module.exports={create};
