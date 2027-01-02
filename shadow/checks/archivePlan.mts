// The dry run and the one-off update use the same immutable input. Keep
// customer information in memory; only totals and a whole-plan hash leave it.
import {createHash} from 'node:crypto';
import {onecForms} from '../../src/paymentMethods.js';
import type {Module} from '../archiveSnapshot.cts';
type Candidate=Parameters<Module['save']>[1][number];
type Patch=Parameters<Module['append']>[1][number];
type Row={ref:string;signature:string;single:boolean;city?:string;street?:string;
  receive?:string|null|undefined;payment?:string|null|undefined;method?:string;carrier?:string};
const labels=new Set<string>([...Object.values(onecForms).filter(s=>s&&s!=='Любая'),
  'QR или наличные','СБП или наличные','СБП','QR','Наличными','Картой','По ссылке','По счёту','Безналичная']);
const hash=(data:unknown)=>createHash('sha256').update(JSON.stringify(data)).digest('hex');

export function totals(rows:Row[]){
  const count=(f:(r:Row)=>boolean)=>rows.filter(f).length;
  return {orders:rows.length,address:count(r=>!!r.city&&!!r.street),method:count(r=>!!r.receive),
    payment:count(r=>!!r.payment),allThree:count(r=>!!r.street&&!!r.receive&&!!r.payment),
    pickup:count(r=>r.receive==='pickup'),none:count(r=>!r.street&&!r.receive&&!r.payment)};
}
export function review(rows:Row[],parsed:Candidate[],owners:Set<string>){
  if(!rows.length||parsed.length!==rows.length||new Set(rows.map(r=>r.ref)).size!==rows.length)throw Error('size');
  const patches:Patch[]=[],expected:Row[]=[];
  const payments:Record<string,number>={};
  const decisions={courier:0,pickup:0,confirmedAddress:0,withoutSingleOwner:0,pickupAddress:0,withheld:0};
  for(const [i,r] of rows.entries()){
    const p=parsed[i]!;
    if(r.ref!==p.ref||p.signature!==r.signature||r.city==null||r.street==null||!!r.city!==!!r.street)
      throw Error('mismatch');
    const receive=!r.receive&&!(p.details.method==='pickup'&&r.street)?p.details.method??null:null;
    const payment=!r.payment?p.details.paymentLabel??null:null;
    if(payment!==null){
      if(!labels.has(payment))throw Error('label');
      payments[payment]=(payments[payment]||0)+1;
    }
    if(receive)decisions[receive]++;
    let city='',street='';
    if(!r.street){
      if((r.receive||receive)==='pickup'||r.method==='Самовывоз'||r.carrier==='Самовывоз')decisions.pickupAddress++;
      else if(!r.single||!owners.has(r.ref))decisions.withoutSingleOwner++;
      else if(!p.street||!p.city||p.details.method==='pickup'||r.method==='other'||r.carrier==='other')decisions.withheld++;
      else {city=p.city;street=p.street;decisions.confirmedAddress++}
    }
    if(city||payment||receive)patches.push({ref:r.ref,signature:r.signature,city,street,payment,receive});
    expected.push({...r,city:city||r.city,street:street||r.street,receive:receive??r.receive,payment:payment??r.payment});
  }
  const summary={changed:patches.length,before:totals(rows),after:totals(expected),decisions,payments};
  return {summary,patches,expected:hash(expected),digest:hash([rows,patches])};
}
export function verify(rows:Row[],expected:string){
  if(hash(rows)!==expected)throw Error('verification');
}
