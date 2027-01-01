'use strict';

// New snapshots have one wholesale price and state ready. Old owner snapshots
// may still display a previous price during refresh, but cannot sell at it.
const state=(snapshot,kind)=>kind==='owner'?(snapshot?.priceState||'ready'):'ready';
const positive=(p,kind)=>Number.isSafeInteger(p?.[kind])&&p[kind]>0;
function priceFor(kind,snapshot){
  const assigned=state(snapshot,kind)!=='unassigned';
  return p=>assigned&&positive(p,kind)?p[kind]:null;
}
const canBuy=(snapshot,p,kind)=>!snapshot?.stale&&state(snapshot,kind)==='ready'&&
  p?.linked===true&&p.manualPrice!==true&&positive(p,kind);
// Manual quotes require a ready feed for both roles. A validated pack
// outside the storefront may be repeated, never added by submitting its id.
const manual=(snapshot,p,kind,repeat=false)=>!snapshot?.stale&&(!snapshot?.priceState||snapshot.priceState==='ready')&&
  p?.manualPrice===true&&(p.linked===true&&p[kind]===null||repeat&&p.repeatOnly===true);
const orderable=(snapshot,p,kind)=>canBuy(snapshot,p,kind)||manual(snapshot,p,kind);
module.exports={state,priceFor,canBuy,manual,orderable};
