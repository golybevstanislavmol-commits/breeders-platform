'use strict';

// Денежные поля в копейках. Распределение по наибольшим остаткам без
// промежуточного округления дробных долей или зависимости от порядка SQL.
function apportion(weights,amount,keys=weights.map((_,i)=>i)) {
  if(![amount,...weights].every(n=>Number.isSafeInteger(n)&&n>=0)) throw RangeError('amount');
  const sum=weights.reduce((s,w)=>s+BigInt(w),0n);
  if(!sum){ if(amount) throw RangeError('zero weights'); return weights.map(()=>0); }
  const parts=weights.map((w,i)=>{
    const scaled=BigInt(w)*BigInt(amount);
    return {i,key:keys[i],value:Number(scaled/sum),rem:scaled%sum};
  });
  const left=amount-parts.reduce((s,p)=>s+p.value,0);
  [...parts].sort((a,b)=>a.rem===b.rem ?
    String(a.key).localeCompare(String(b.key),'en',{numeric:true}) : a.rem>b.rem?-1:1)
    .slice(0,left).forEach(p=>p.value++);
  return parts.map(p=>p.value);
}

const {eligible,available}=require('./campaignScope');
// Historical 'gift' rules without another SKU are same-item bundles.
const separateGift=r=>r.mode==='gift'&&!!(r.giftSku||r.giftId);
const giftMatch=(p,r)=>r.giftId?p.id===r.giftId&&p.sku===r.giftSku:p.sku===r.giftSku;
const manual=p=>p.manualPrice||p.manual||p.base_price!=null||p.customPrice!=null;
const matches=(p,r)=> !manual(p)&&!(r.excludeIds?r.excludeIds.includes(p.id):r.exclude?.includes(p.sku))&&
  !(separateGift(r)&&giftMatch(p,r))&&!!((r.ids?r.ids.includes(p.id):r.skus?.includes(p.sku))||
    r.brands?.includes(p.brand)||(r.brand&&p.brand===r.brand));
const total=lines=>lines.reduce((n,l)=>n+l.qty*l.unit,0);
function proposal(lines,r) {
  const group=lines.filter(l=>matches(l,r)).sort((a,b)=>b.unit-a.unit||String(a.id).localeCompare(String(b.id),'en',{numeric:true}));
  const gross=total(group);
  if(!gross || (r.scope==='cart'?total(lines):gross)<(r.min||0))return;
  const changes=new Map();
  if(r.mode==='fixed') {
    for(const p of group){
      const save=Math.max(0,p.unit-r.fixed)*p.qty;
      if(save)changes.set(p.id,{discount:save,gift:0});
    }
  } else if(separateGift(r)) {
    // Add a separate free quantity. Paid packages of that SKU remain paid
    // and are never inferred from a previous bonus or a stale checkout.
    const gift=r.award;
    const paid=lines.find(p=>giftMatch(p,r));
    if(!gift||manual(gift)||!giftMatch(gift,r)||!gift.unit||paid&&(manual(paid)||paid.unit!==gift.unit))return;
    const qty=group.reduce((n,p)=>n+p.qty,0);
    const sets=Math.min(r.repeat,Math.floor(qty/r.buy));
    const free=sets*r.free;
    if(!sets||(paid?.qty||0)+free>999||!paid&&lines.length>=200)return;
    const extra=free*gift.unit;
    if(!Number.isSafeInteger(extra))return;
    return {rule:r,discount:extra,extra,award:gift,
      changes:new Map([[gift.id,{discount:extra,gift:free,autoGift:free}]]),
      ids:new Set([...group.map(l=>l.id),gift.id]),qualifying:group.map(l=>l.id)};
  } else if(r.mode==='percent'&&r.sourceOffer) {
    // The old engine rounds the discounted price of one package first.
    for(const p of group){
      const unit=Math.max(1,Number((BigInt(p.unit)*BigInt(10000-r.bps)+5000n)/10000n));
      if(unit<p.unit)changes.set(p.id,{discount:(p.unit-unit)*p.qty,gift:0});
    }
  } else if(r.mode==='percent') {
    const discount=Number((BigInt(gross)*BigInt(r.bps)+5000n)/10000n);
    const parts=apportion(group.map(p=>p.unit*p.qty),discount,group.map(p=>p.id));
    group.forEach((p,i)=>changes.set(p.id,{discount:parts[i],gift:0}));
  } else {
    const size=r.buy+r.free;
    let limit=r.unlimited?Number.MAX_SAFE_INTEGER:r.repeat;
    for(const part of (r.mix?[group]:group.map(l=>[l]))){
      const qty=part.reduce((n,l)=>n+l.qty,0);
      const sets=Math.min(limit,Math.floor(qty/size));
      if(!sets)continue;
      limit-=sets;
      // При группировке от дорогих в подарок идут последние free единиц
      // каждой полной группы. При общем подсчёте берём самые дешёвые.
      const freeUpTo=n=>r.method==='groups' ?
        Math.min(sets*r.free,Math.floor(n/size)*r.free+Math.max(0,n%size-r.buy)) :
        Math.max(0,n-(qty-sets*r.free));
      let offset=0;
      for(const l of part){
        const count=freeUpTo(offset+l.qty)-freeUpTo(offset);
        if(count)changes.set(l.id,{discount:count*l.unit,gift:count});
        offset+=l.qty;
      }
    }
  }
  const discount=[...changes.values()].reduce((n,x)=>n+x.discount,0);
  if(discount)return {rule:r,discount,changes,ids:new Set(group.map(p=>p.id))};
}

function compatible(a,b) {
  return a.rule.combine && b.rule.combine && ![...a.ids].some(id=>b.ids.has(id));
}
function choose(options,preferred){
  // До 12 включённых предложений на стенде. Исключаем пересекающиеся
  // основания, даже если подарок приходится на другую строку.
  const forced=options.find(o=>o.rule.id===preferred);
  let best=[],saving=-1,bonus=-1;
  // A bonus must not displace a better cash price. Break ties by the value of gifts.
  function visit(rest,taken,total,free){
    if(total>saving||total===saving&&free>bonus){best=taken;saving=total;bonus=free;}
    rest.forEach((o,i)=>visit(rest.slice(i+1).filter(other=>compatible(o,other)),[...taken,o],
      total+o.discount-(o.extra||0),free+(o.extra||0)));
  }
  if(forced)visit(options.filter(o=>compatible(o,forced)),[forced],forced.discount-(forced.extra||0),forced.extra||0);
  else visit(options,[],0,0);
  return best;
}
function quote(rows,rules=[],preferred=null) {
  const lines=rows.filter(l=>l.selected!==false && l.active!==false && l.unit>0 && l.qty>0)
    .map(({giftBasis,...l})=>({...l,gross:l.unit*l.qty,discount:0,gift:0}));
  if(lines.some(l=>!Number.isSafeInteger(l.gross)) || !Number.isSafeInteger(total(lines)))throw RangeError('total');
  const options=rules.map(r=>proposal(lines,r)).filter(Boolean)
    .sort((a,b)=>(b.rule.priority||0)-(a.rule.priority||0)||a.rule.id-b.rule.id);
  const base=total(lines);
  const wins=choose(options,preferred);
  for(const o of wins){
    const r=o.rule;
    if(o.award){
      let row=lines.find(p=>p.id===o.award.id);
      if(!row){row={...o.award,qty:0,gross:0};lines.push(row);}
      row.qty+=o.changes.get(row.id).autoGift;
      row.gross+=o.extra;
    }
    // Paid lines without a discount also count towards the winning bundle.
    // The minimum applies to the whole campaign even for separate SKU sets.
    const prices=lines.filter(l=>o.ids.has(l.id)).map(({id,unit})=>({id,unit}));
    const gifts=[...o.changes.values()].reduce((n,c)=>n+c.gift,0);
    for(const l of lines){
      const change=o.changes.get(l.id);
      if(!change)continue;
      Object.assign(l,change,{offer:r.id});
      if(o.qualifying){
        l.giftBasis={ids:o.qualifying,required:gifts/r.free*r.buy,minimum:r.min||0,
          prices:prices.filter(p=>o.qualifying.includes(p.id)),separate:true};
      }else if(change.gift)l.giftBasis={ids:r.mix?[...o.ids]:[l.id],
        required:(r.mix?gifts:change.gift)/r.free*r.buy,minimum:r.min||0,prices,
        ...(r.mix&&r.method==='groups'&&{groups:{buy:r.buy,free:r.free,repeat:r.repeat}})};
    }
  }
  const gross=total(lines),discount=wins.reduce((s,o)=>s+o.discount,0);
  return {lines,gross,total:gross-discount,discount,gifts:lines.reduce((s,l)=>s+l.gift,0),
    versions:wins.map(o=>[o.rule.id,o.rule.version]),applied:wins.map(o=>o.rule.id),alternatives:options.map(o=>({id:o.rule.id,title:o.rule.title,
      total:base-choose(options,o.rule.id).reduce((s,c)=>s+c.discount-(c.extra||0),0)}))};
}
// A retained set can still have the same size but a different free SKU.
function groupedGifts(basis,qty){
  const lines=basis.prices.map(({id,unit})=>({sku:id,id,unit,qty:qty.get(id)})).filter(l=>l.qty>0);
  return proposal(lines,{...basis.groups,skus:basis.ids,mix:true,method:'groups',min:basis.minimum})?.changes||new Map();
}
function points(q,redeem,earned){
  if(redeem*100>q.total)throw RangeError('redeem');
  const ids=q.lines.map(l=>l.id);
  const spend=apportion(q.lines.map(l=>l.gross-l.discount),redeem*100,ids);
  q.lines.forEach((l,i)=>Object.assign(l,{redeemed:spend[i],cash:l.gross-l.discount-spend[i]}));
  const credit=apportion(q.lines.map(l=>l.cash),earned,ids);
  q.lines.forEach((l,i)=>l.earned=credit[i]);
  return q;
}
function preview(rows,extra,rules,preferred=null,payable=x=>x){
  const base=quote(rows,rules,preferred),old=rows.find(l=>l.id===extra.id);
  const q=quote([...rows.filter(l=>l!==old),{...extra,qty:extra.qty+(old?.qty||0)}],rules,preferred);
  const total=payable(q.total);
  return {extraCost:total-payable(base.total),total,gifts:q.gifts-base.gifts,discount:q.discount-base.discount};
}
// Quantities submitted by a user or restored from an order exclude automatic gifts.
function intentRows(rows){
  return rows.map(({autoGift,...line})=>({...line,qty:line.qty-(autoGift||0)})).filter(l=>l.qty>0);
}
async function priced(db,ctx,rows,rules,preferred){
  // Check shared stock for all winning packs together. Drop a conflicting
  // bonus and re-select; never put a shortage in the basket on a paid basis.
  for(;;){
    const q=quote(rows,rules,preferred);
    const free=q.lines.filter(l=>l.autoGift);
    if(!free.length)return {q,rules};
    const {selected}=await require('./iamShop').basket(db,ctx.user.id,ctx.iam,ctx.location,q.lines,ctx.deskPrices);
    const failed=free.slice().reverse().find(g=>!selected.some(p=>p.id===g.id&&p.sku===g.sku&&
      p.pack===g.pack&&p.in_stock&&!p.shortage&&Math.round(p.price*100)===g.unit));
    if(!failed&&q.lines.length<=200)return {q,rules};
    const drop=failed||free.at(-1);
    rules=rules.filter(r=>r.id!==drop.offer);
  }
}
async function rules(db,ctx) {
  const {rows}=await db.query(`SELECT id,title,ends::text AS until,version,params FROM v2_campaigns WHERE enabled
    AND (now() AT TIME ZONE 'Europe/Moscow')::date BETWEEN starts AND ends ORDER BY id ${ctx.lock?'FOR SHARE':''}`);
  return available(db,ctx,rows.map(({params,...r})=>({...params,...r})));
}
const bundle={mode:'bundle',id:1,skus:['sku'],buy:2,free:1,repeat:999,mix:true};
const example=(unit,id=1,qty=1)=>({unit,qty,id,sku:'sku'});
function label(r){
  if(r.mode==='fixed')return 'До '+require('../../html').rub(r.fixed/100)+' за штуку';
  if(separateGift(r))return 'За '+r.buy+' шт. автоматически добавим '+r.free+' шт. в подарок · '+(r.giftSku||'№ '+r.giftId);
  return (r.mode==='bundle'||r.mode==='gift')?r.buy+' + '+r.free:'−'+r.bps/100+'%';
}
module.exports={label,quote,priced,intentRows,groupedGifts,apportion,preview,points,eligible,matches,rules,
  pack:async(ctx,{selected,discountPack,unit=10000,bps=2000})=>quote([{...example(unit),sku:selected}],
    [{id:1,mode:'percent',bps,skus:[discountPack]}]),
  gift:async(ctx,{unit,qty,buy,free})=>quote([example(unit,1,qty)],[{...bundle,buy,free}]),
  delta:async(ctx,{cart,extra})=>preview(cart.map((n,i)=>example(n,i)),example(extra,cart.length),[bundle]),
  stack:async(ctx,{selected,compatible,overlap})=>{
    const items=selected.map((id,i)=>({...example(100,i),sku:id}));
    const offers=selected.map((id,i)=>({id:i+1,mode:'percent',bps:2000,combine:compatible,skus:overlap?selected:[id]}));
    return {applied:quote(items,offers).applied.map(i=>selected[i-1])};
  },
  allocation:async(ctx,{weights,discount})=>({shares:apportion(weights,discount)})};
