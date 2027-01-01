'use strict';
import type { Get, ODataRow as Row } from './onecRead.cts';
export type Input={ref:string;totalCents:number;currency?:string|null};
type Payment={kind:string;amountCents:number};
type Report={
  state:'review'|'unpaid'|'paid'|'extra'|'partial';reason:string|null;
  totalCents:number;paidCents:number|null;dueCents:number|null;operations:Payment[];
  multiple:boolean;returnDocument:boolean;adjustment:boolean;reversed:boolean;types:string[];
};

// One bounded group, one shared timeout provided by the GET reader in onec.cts.
// Like src/onec/paymentRead.js, reconcile both balances before reporting money.
const ORDER='Document_ЗаказКлиента',KEY='ОбъектРасчетов_Key';
const REGISTER='AccumulationRegister_РасчетыСКлиентами';
const PARTY='Организация_Key,Партнер_Key,Валюта_Key';
const ZERO='00000000-0000-0000-0000-000000000000';
const kinds=new Map([
  [ORDER,'order'],['Document_РеализацияТоваровУслуг','sale'],
  ['Document_ПриходныйКассовыйОрдер','cash'],['Document_ПоступлениеБезналичныхДенежныхСредств','bank'],
  ['Document_ОперацияПоПлатежнойКарте','card'],['Document_ВозвратТоваровОтКлиента','return'],
  ['Document_КорректировкаРеализации','correction']
]);
const guid=(v:unknown)=>typeof v==='string'&&v!==ZERO&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v)?v.toLowerCase():null;
const type=(v:unknown)=>typeof v==='string'&&/^(?:StandardODATA\.)?Document_[А-Яа-яЁёA-Za-z0-9_]+$/.test(v)?
  v.replace(/^StandardODATA\./,''):null;
function cents(value: unknown){
  if(!['string','number'].includes(typeof value)||!/^[-]?\d{1,12}(?:\.\d{1,2}0*)?$/.test(String(value)))return NaN;
  const n=Number(value),k=Math.round(n*100);
  return Number.isSafeInteger(k)&&k/100===n?k:NaN;
}

// get requests limit+1, rejects continuation and counts, and never follows links.
function group(get:Get,name:string,fields:string,ids:string[]):Promise<Map<string,Row>>;
function group(get:Get,name:string,fields:string,ids:string[],key:string,limit:number,suffix?:string):Promise<Map<string,Row[]>>;
async function group(get:Get,name:string,fields:string,ids:string[],key='Ref_Key',limit=ids.length,suffix=''){
  const out=new Map<string,Row|Row[]>();
  if(!ids.length)return out;
  const filter=ids.map((id: string)=>key+" eq guid'"+id+"'").join(' or ');
  const rows=await get(name,fields,'('+filter+')'+suffix,limit);
  if(!Array.isArray(rows)||rows.length>limit)throw Error('onec_read');
  for(const row of rows){
    const id=guid(row?.[key]);
    if(!id||!ids.includes(id))throw Error('onec_read');
    if(key==='Ref_Key'){
      if(out.has(id))throw Error('onec_read');
      out.set(id,row);
    }else{
      if(!out.has(id))out.set(id,[]);
      (out.get(id) as Row[]).push(row);
    }
  }
  return out;
}

function review(totalCents:number,reason:string|null):Report{
  return {state:'review',reason,totalCents,paidCents:null,dueCents:null,operations:[],
    multiple:false,returnDocument:false,adjustment:false,reversed:false,types:[]};
}
function reconcile({ref,totalCents}:Pick<Input,'ref'|'totalCents'>,currency:string|null,lines:Row[],balances:Row[]):Report{
  const fail=(reason: string)=>review(totalCents,reason);
  if(!lines.length)return fail('noMovements');
  const seen=new Set<string>(),documents=new Map<string,string>(),credits=new Map<string,Payment>(),types=new Set<string>();
  let net=0,ledgerDue=0,charge=0,paid=0,balance=0,due=0,pending=false,reversed=false;
  for(const row of lines){
    const name=type(row.Recorder_Type),id=guid(row.Recorder),line=Number(row.LineNumber);
    const sign=row.RecordType==='Expense'?-1:row.RecordType==='Receipt'?1:0;
    const amount=sign*cents(row.Сумма),change=sign*cents(row.КОплате);
    if(guid(row.Валюта_Key)!==currency)return fail('wrongCurrency');
    if(!name||!id||!sign||row.Active!==true||typeof row.Сторно!=='boolean'||
       !['string','number'].includes(typeof row.LineNumber)||!/^\d+$/.test(String(row.LineNumber))||!Number.isSafeInteger(line)||
       seen.has(id+':'+line)||(documents.has(id)&&documents.get(id)!==name)||
       !Number.isSafeInteger(amount)||!Number.isSafeInteger(change)||(!amount&&!change))return fail('invalid');
    seen.add(id+':'+line);
    documents.set(id,name);
    const kind=kinds.get(name)||'other';
    types.add(kind);
    if(row.Сторно)reversed=true;
    if(kind==='order'){
      if(id!==ref)return fail('charge');
      charge+=change;
    }else if(['cash','bank','card'].includes(kind)&&amount){
      if(amount>0)reversed=true;
      // Several allocations of the same recorder are one document. The
      // register alone cannot prove separate bank IDs or a late payment.
      const entry=credits.get(id)||{kind,amountCents:0};
      entry.amountCents-=amount;
      credits.set(id,entry);
      paid-=amount;
    }
    net+=amount;
    ledgerDue+=change;
    if(![net,ledgerDue,charge,paid].every(Number.isSafeInteger))return fail('invalid');
  }
  for(const row of balances){
    if(guid(row.Валюта_Key)!==currency)return fail('wrongCurrency');
    balance+=cents(row.СуммаBalance);
    due+=cents(row.КОплатеBalance);
    const waiting=cents(row.ОплачиваетсяBalance);
    if(![balance,due,waiting].every(Number.isSafeInteger))return fail('invalid');
    if(waiting!==0)pending=true;
  }
  // These labels describe recorders, never a returned quantity, a payout or
  // a dispute resolution. A reversed register cannot establish a live return.
  const flags={types:[...types].sort(),reversed,
    returnDocument:!reversed&&types.has('return'),adjustment:!reversed&&types.has('correction')};
  const reason=charge!==totalCents?'charge':ledgerDue!==due||net!==balance?'balanceMismatch':
    reversed?'reversed':flags.returnDocument||flags.adjustment||types.has('other')?'adjustments':
    pending?'pending':totalCents-paid!==due?'unclear':null;
  if(reason)return {...fail(reason),...flags,
    ...(['charge','balanceMismatch'].includes(reason)?{returnDocument:false,adjustment:false}:{})};
  const operations=[...credits.values()].sort((a,b)=>a.kind.localeCompare(b.kind)||a.amountCents-b.amountCents);
  return {...flags,reason:null,state:!paid?'unpaid':due===0?'paid':due<0?'extra':'partial',
    totalCents,paidCents:paid,dueCents:due,operations,multiple:operations.length>1};
}

async function movements(get:Get,orders:Input[]){
  try{
    if(!Array.isArray(orders)||orders.length<1||orders.length>12)throw Error('onec_read');
    const inputs=Array.from(orders,o=>({ref:guid(o.ref)!,totalCents:o.totalCents,currency:o.currency}));
    const refs=inputs.map(o=>o.ref);
    if(new Set(refs).size!==refs.length||inputs.some(o=>!o.ref||!Number.isSafeInteger(o.totalCents)||
      o.totalCents<=0||(o.currency!=null&&!guid(o.currency))))throw Error('onec_read');
    const headers=await group(get,ORDER,'Ref_Key,'+KEY+',Posted,DeletionMark,Статус,СуммаДокумента,'+PARTY,refs);
    const wanted=new Map<string,number>();
    const result=inputs.map(({ref,totalCents,currency},i)=>{
      const doc=headers.get(ref),object=guid(doc?.[KEY]);
      const reason=doc?.DeletionMark!==false?'absent':doc.Posted!==true?'unposted':
        typeof doc.Статус!=='string'||!doc.Статус.trim()||/отмен|отказ|аннулир/i.test(doc.Статус)?'cancelled':
        cents(doc.СуммаДокумента)!==totalCents?'changed':!object?'noLink':
        !guid(doc.Валюта_Key)||(currency!=null&&guid(currency)!==guid(doc.Валюта_Key))?'wrongCurrency':
        [...headers.values()].filter(h=>guid(h[KEY])===object).length!==1?'ambiguous':null;
      if(!reason)wanted.set(object!,i);
      return review(totalCents,reason);
    });
    const links=await group(get,'Catalog_ОбъектыРасчетов',
      'Ref_Key,Объект,Объект_Type,DeletionMark,'+PARTY+',ВалютаВзаиморасчетов_Key',[...wanted.keys()]);
    const valid=[];
    for(const [id,i] of wanted){
      const {ref}=inputs[i]!,doc=headers.get(ref)!,link=links.get(id);
      const reason=link?.DeletionMark!==false||type(link.Объект_Type)!==ORDER||guid(link.Объект)!==ref?'noLink':
        ['Организация_Key','Партнер_Key'].some(k=>!guid(doc[k])||guid(doc[k])!==guid(link[k]))?'otherParty':
        [link.Валюта_Key,link.ВалютаВзаиморасчетов_Key].some(v=>v!=null&&v!==ZERO&&guid(v)!==guid(doc.Валюта_Key))?'wrongCurrency':null;
      if(reason)result[i]!.reason=reason;
      else valid.push(id);
    }
    const lines=await group(get,REGISTER+'_RecordType',
      KEY+',RecordType,Recorder_Type,Recorder,LineNumber,Сумма,КОплате,Сторно,Валюта_Key,Active',
      valid,KEY,480,' and Active eq true and (Сумма ne 0 or КОплате ne 0)');
    const balances=await group(get,REGISTER+'/Balance',
      KEY+',Валюта_Key,КОплатеBalance,ОплачиваетсяBalance,СуммаBalance',valid,KEY,150);
    for(const id of valid){
      const i=wanted.get(id)!,input=inputs[i]!;
      result[i]=reconcile(input,guid(headers.get(input.ref)!.Валюта_Key),lines.get(id)||[],balances.get(id)||[]);
    }
    return result;
  }catch(error){
    throw Error((error as Error|null)?.message==='onec_pause'?'onec_pause':'onec_read');
  }
}
const api={movements};
export type Module=typeof api;
module.exports=api;
