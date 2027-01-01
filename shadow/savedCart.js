'use strict';
const {randomUUID}=require('node:crypto');
const {ref}=require('../src/onec/identity');

// A crash can follow the order COMMIT but precede the profile COMMIT. Before
// serving carts, remove only revisions already accepted for the same buyer.
// A later addition must not carry the purchased lines into a new order.
async function reconcile(db,store){
  let cursor='';
  for(;;){
    const {rows}=await db.query(`SELECT name FROM v2.state_profiles
      WHERE name LIKE 'cart/personal/live/%' AND name>$1 ORDER BY name LIMIT 256`,[cursor]);
    if(!rows.length)break;
    cursor=rows.at(-1).name;
    const candidates=[];
    for(const {name} of rows){
      const match=/^cart\/personal\/live\/([1-9]\d{0,9})\/(owner|breeder)$/.exec(name);
      if(!match)continue;
      const cart=store.profiles.get(name);
      if(cart?.kind!==match[2]||!Array.isArray(cart.lines)||!cart.lines.length||!ref(cart.revision))continue;
      candidates.push({name,user:Number(match[1]),cart});
    }
    if(!candidates.length)continue;
    const accepted=await db.query(`SELECT checkout_key,user_id,kind FROM v2.orders
      WHERE checkout_key=ANY($1::uuid[]) AND channel='shop' AND NOT acting
        AND actor_id=user_id AND actor_role=kind`,[candidates.map(c=>c.cart.revision)]);
    const orders=new Map(accepted.rows.map(o=>[o.checkout_key,o]));
    let changed=false;
    for(const {name,user,cart} of candidates){
      const order=orders.get(cart.revision);
      if(order){
        if(order.user_id!==user||order.kind!==cart.kind)continue;
      }else{
        // Unpriced orders are durable before the manager issues their KM.
        const prior=store.trial(cart.revision);
        if(!prior?.shopPricing?.live||prior.shopPricing.actor!==user||
           prior.id!==cart.revision||prior.buyerSubject!=='u'+user||prior.details?.kind!==cart.kind)continue;
      }
      const current=store.profiles.get(name);
      if(current?.revision!==cart.revision||current.version!==cart.version||current.kind!==cart.kind)continue;
      store.profiles.set(name,{kind:cart.kind,version:cart.version,revision:randomUUID(),lines:[]});
      changed=true;
    }
    if(changed)await store.drain();
  }
}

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
module.exports={create,reconcile};
