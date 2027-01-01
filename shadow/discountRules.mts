// Node 24 strips types at load time. Keep reduce self-contained: the same
// function is embedded in the manager's picker and campaign preview.
export function reduce(cents:number,percent:number):number {
  if(!Number.isSafeInteger(cents)||cents<1||!Number.isInteger(percent)||percent<1||percent>99)return cents;
  return Math.max(1,Math.round(cents*(100-percent)/100));
}

export const flagLabels = {none:'Без ярлыка',red:'Красный',yellow:'Жёлтый'} as const;
export type Flag = keyof typeof flagLabels;
export function isFlag(value:unknown):value is Flag {
  return typeof value==='string'&&Object.hasOwn(flagLabels,value);
}
export function flagOf(value:unknown):Flag {
  return isFlag(value)?value:'none';
}

type Kind='owner'|'breeder';
type Channel='shop'|'desk';
export type Pack={id:number,sku:string,pack?:string|null};
export type Campaign={
  id?:string, flag?:Flag,
  items:readonly Pack[], roles:readonly Kind[], channels:readonly Channel[],
  percent:number, start:number, end:number, name:string
};
type Campaigns=readonly Campaign[];
type Rate=Pick<Campaign,'percent'|'start'|'end'|'name'> & {cents:number,campaignId?:string,flag?:Flag};
type Price=Rate|{cents:number|null,percent:0};
type PackOffers=Map<number,{item:Pack,campaign:Campaign}[]>;
const indexes=new WeakMap<Campaigns,PackOffers>();

// Always match both the id and the original SKU and package. A stale
// selection in a campaign must not apply to another package.
function candidates(campaigns:Campaigns,id:number) {
  let index=indexes.get(campaigns);
  if(!index){
    index=new Map();
    for(const campaign of campaigns){
      for(const item of campaign.items){
        const entries=index.get(item.id)??[];
        entries.push({item,campaign});
        index.set(item.id,entries);
      }
    }
    indexes.set(campaigns,index);
  }
  return index.get(id)??[];
}

export function quote(campaigns:Campaigns|null|undefined,product:Pack & {cents:number|null},
  kind:Kind,channel:Channel,forOrder=false):Price {
  const {id,sku,pack,cents}=product;
  const plain={cents,percent:0} as const;
  if(!campaigns?.length||cents===null||!(cents>0))return plain;
  let best:Campaign|undefined;
  for(const {item,campaign:c} of candidates(campaigns,id)){
    if(c.percent<=(best?.percent||0)||item.sku!==sku||item.pack!==(pack||'')||
       !c.roles.includes(kind)||!c.channels.includes(channel))continue;
    best=c;
  }
  if(!best)return plain;
  const discounted=reduce(cents,best.percent);
  if(discounted===plain.cents)return plain;
  const {percent,start,end,name}=best;
  const flag=flagOf(best.flag);
  return {cents:discounted,percent,start,end,name,...(flag!=='none'&&{flag}),...(forOrder&&best.id&&{campaignId:best.id})};
}

type Offer=Rate & {before:number,shop:Kind[],desk:Kind[]};

// In the staff catalogue each channel and role is quoted independently.
// Merge only identical outcomes, keeping the exact eligibility of each.
export function staffPrice<T extends Pack & Record<Kind,number|null>>(campaigns:Campaigns,p:T) {
  const offers=new Map<string,Offer>();
  for(const kind of ['owner','breeder'] as const){
    const before=p[kind];
    if(before===null)continue;
    for(const channel of ['shop','desk'] as const){
      const rate=quote(campaigns,{...p,cents:before},kind,channel);
      if(!('start' in rate))continue;
      // The decoration cannot turn identical prices into separate conditions.
      const key=JSON.stringify([before,rate.cents,rate.percent,rate.start,rate.end,rate.name]);
      const offer:Offer=offers.get(key)??{...rate,before,shop:[],desk:[]};
      offer[channel].push(kind);
      offers.set(key,offer);
    }
  }
  const rates=[...offers.values()].sort((a,b)=>a.cents-b.cents||b.percent-a.percent);
  const best=rates[0];
  if(!best)return p;
  const conditional=best.shop.length+best.desk.length!==4;
  return {...p,owner:best.cents,breeder:best.cents,discount:{...best,rates,conditional}};
}
