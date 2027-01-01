// One server-rendered list and detail view on every screen, enhanced in place.
// Use Shadow's public product projection, stock rules and checkout endpoints.
// Never serialize the search index, source product rows or session state.
import { createRequire } from 'node:module';
import type { Line } from './savedCart.mts';
import C from '../src/catalog.js';
import { stores } from '../src/cities.js';
import { pickerProps, type Warehouse } from './shopCity.mts';
import { html, type Markup } from './uiAssets.mts';
import { staff, shopper, type ShopperRole } from './roles.mts';
import { balanceFor, stockQuantity, gallery, cover, productName, description } from './catalogView.mts';
import { state as priceState, priceFor, orderable } from './catalogPrice.mts';
import { paramsOf, url, filters, stateOf, storeNames, type Facets } from './catalogFilterView.mts';
import { variant } from './catalogPhotos.mts';
import { pieceOptions } from './purchaseRules.mts';
import type { CatalogMode as Mode, CatalogPage, CatalogPanel, Counts } from './catalogFilterTypes.mts';
import type { Campaign } from './discountRules.mts';
import type { SearchRow } from './catalogSearchIndex.mts';

type Coverage = { shop: ShopperRole[]; desk: ShopperRole[] };
type Offer = Pick<Campaign,'name'|'percent'|'flag'|'start'|'end'> & {cents:number;before:number} & Partial<Coverage>;
type Discount = Offer & ({conditional: true; rates: Offer[]} & Coverage | {conditional?:false; rates?:Offer[]});
type Product = SearchRow & {
  owner?: number | null; breeder?: number | null; linked?: boolean; manualPrice?: boolean;
  variant_group?: number | null; boxSize?: number; variants?: Product[]; discount?: Discount;
  in_stock?: boolean | null; photos?: string[]; cover?: string | null;
};
type Snapshot = {
  products: Product[]; stale?: boolean; priceState?: string | null;
  excluded?: (Pick<SearchRow, 'sku'|'brand'|'name'|'pack'> & { active?:boolean; priced?:boolean; linked?:boolean })[];
};
type Expiry = { name:string; dates: ReadonlyMap<number,string[]> };
type Stocks = Parameters<typeof balanceFor>[0];
type Availability = { stocks?: Stocks; expiryDates?(ids:number[], id:string): Expiry['dates'] } | null;
type Profile = {
  role:string; token?:string; readOnly?:boolean; orderWarehouse?:string; warehouses?:Warehouse[]; favorites?:number[];
  shop?: { kind:ShopperRole; lines?: ReadonlyMap<number,Line> };
};
type Request = {
  profile?: Profile | null | undefined; role?: string | null | undefined; token?: string | undefined;
  query?: URLSearchParams; snapshot?: Snapshot | null; availability?: Availability;
  readOnly?: boolean | undefined; mode?: Mode; favoritesPage?: boolean;
};
type Tools = { kind: ShopperRole; city?: ReturnType<typeof pickerProps> | undefined; warehouseId?: string | undefined };
type Link = {label:string; params:URLSearchParams};
type Navigation = {brand:Link | null; categories: Link[]};
type Pricing = Pick<Request,'role'|'profile'|'token'|'readOnly'> & {
  snapshot:Snapshot; kind:ShopperRole; detail:boolean; buyer:boolean; priceOf:ReturnType<typeof priceFor>;
};
type Context = Pricing & Tools & {
  query:URLSearchParams; favoritesPage:boolean; stocks:Stocks; warehouse: Warehouse | null | undefined;
  navigation?: Map<number,Navigation>; expiry?: Expiry[];
};
type Match = { label:string; hint?:string; type:string; filter?:{ key:string; value:string } };
type Results = Pick<Facets,'f'|'xml'|'total'> & { list: Product[]; restricted: boolean };
type Screen = 'catalogAction'|'catalogResults'|'catalogDetail'|
  'catalogFavorites'|'catalogNotices'|'catalogGrid';
type View = {
  rub(cents:number):string;
  reactScreen(name: 'catalogPage', props: CatalogPage<Markup>): Markup;
  reactScreen(name: 'catalogFacets', props: CatalogPanel): Markup;
  reactScreen(name: Screen, props: object): Markup;
  catalogSearch(props: Tools & {q:string}):Markup;
  catalogSuggestions(props: {all:string; city:string|undefined; items:object[]; products:object[]}):Markup;
  header(kind:ShopperRole, section:string, counts:Counts, tools:Markup):Markup;
};
// The CommonJS view and shop adapters also call this renderer.
const require=createRequire(import.meta.url);
const search: import('./catalogSearch.cts').Module = require('./catalogSearch.cts');
const logos: import('./catalogBrandLogos.cts').Module = require('./catalogBrandLogos.cts');
const {rub,reactScreen,catalogSearch,catalogSuggestions,header}: View = require('./view.cts').helpers;
const shop:{counts(profile:Request['profile'], snapshot:Request['snapshot']):Counts}=require('./shop.cts');
const preferences:{detailRows(snapshot:Snapshot,product:Product):{label:string;value:string;highlight:boolean}[]}
  =require('./catalogPreferences.cts');

const pageSize=36;
const units=new Intl.NumberFormat('ru-RU');
const promoDate=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',
  year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function coverage({shop,desk}: Coverage){
  const who=(kinds: ShopperRole[])=>kinds.length===2?'Заводчик и владелец':kinds[0]==='owner'?'Владелец':'Заводчик';
  if(shop.join()===desk.join())return who(shop)+' · самостоятельно и через менеджера';
  return [shop.length?who(shop)+' · самостоятельно':'',desk.length?who(desk)+' · через менеджера':''].filter(Boolean).join(' / ');
}
function promotion({percent,name,start,end,shop,desk,cents}: Offer){
  return {title:'Скидка '+percent+'% · '+name,coverage:shop&&desk?rub(cents)+' · '+coverage({shop,desk}):undefined,
    period:'С '+promoDate.format(start)+' до '+promoDate.format(end)+' МСК'};
}
const title=(p: Pick<Product,'brand'|'name'>)=>[p.brand,productName(p)].filter(Boolean).join(' · ');
const variants=(p: Product)=>p.variants?.length?p.variants:[p];
const label=(p: Product)=>p.pack||p.sku||'№ '+p.id;
// Catalogue fragments replace the same buyer header used by full pages.
export const hasShopHeader=({role,profile}: Pick<Request,'role'|'profile'>)=>shopper(role)&&profile?.role===role;
export function searchTools({kind,city,warehouseId}: Tools,q=''){
  return catalogSearch({kind,q,warehouseId,city});
}
function searchBox(ctx: Tools & Pick<Request,'role'|'profile'|'snapshot'|'favoritesPage'>,q: string){
  const {kind,profile,snapshot}=ctx;
  if(!hasShopHeader(ctx))return searchTools({kind},q);
  const counts=shop.counts(profile,snapshot);
  const tools=searchTools(ctx,q);
  return header(kind,ctx.favoritesPage?'favorites':'catalog',counts,tools);
}
function suggestions({snapshot,kind,query,priceOf,stocks,warehouse,warehouseId}: Context){
  const q=(query.get('q')||'').trim().slice(0,100);
  if(q.length<2)return html``;
  const {items,products}: {items: Match[]; products: Product[]}=search.suggest(snapshot,kind,q,stocks,warehouseId);
  return catalogSuggestions({
    all:url(paramsOf(kind,{q})),city:warehouse?.name,
    items:items.map(item=>{
      const smart=item.type==='smart',target=paramsOf(kind);
      if(item.filter&&C.FILTER_KEYS.includes(item.filter.key))target.set(item.filter.key,item.filter.value);
      else target.set('q',smart?q:item.label);
      return {href:url(target),label:item.label,hint:item.hint,smart,fix:item.type==='fix'};
    }),
    products:products.slice(0,6).map(p=>{
      const src=cover(p),packs=variants(p),prices=packs.map(priceOf).filter(n=>n!==null);
      return {href:url(paramsOf(kind,{q,id:String(p.id)})),title:title(p),original:src,thumb:variant(src)?.thumb,
        packs:warehouse?packs.map(v=>{
          const {count}=balanceFor(stocks,v,warehouse.id);
          return label(v)+' · '+(count==null?'Наличие уточняется':count>0?units.format(count)+' шт.':'Под обеспечение');
        }):[packs.map(label).join(' / ')],
        price:prices.length?(packs.length>1||p.discount?.conditional?'от ':'')+rub(Math.min(...prices)):'Уточнить цену'};
    })
  });
}
const buyerWarehouse=(profile: Request['profile'])=>profile?.warehouses?.find(w=>w.id===profile.orderWarehouse)||null;
export function stock(p: Product, stocks: Stocks, warehouse: Context['warehouse'], expiry: Expiry[] | undefined,
  actions: ReturnType<ReturnType<typeof productActions>>){
  if(warehouse===null)return {message:'Выберите город, чтобы увидеть остаток',dates:[],single:false,supply:false};
  const balance=balanceFor(stocks,p,warehouse?.id);
  const {state}=balance,counts=warehouse?[balance.count??null]:balance.counts;
  return {single:!!warehouse,supply:!!counts&&state==='no',
    rows:counts?.map((n,i)=>({city:warehouse?.name||storeNames[i]!,...stockQuantity(n,actions.purchase?.options?.[1].unit)})),
    message:state==='no'?'Под обеспечение':state==='unknown'?'Наличие уточняется':!counts?'В наличии':undefined,
    dates:expiry?.filter(({dates})=>dates.get(p.id)?.length).map(({name,dates})=>({name,days:dates.get(p.id)!}))||[]};
}
const cartFor=({buyer,profile,kind}: Pricing)=>buyer&&profile?.shop?.kind===kind?profile.shop:null;
function productActions(ctx: Pricing){
  const {kind,token,profile,snapshot,priceOf,buyer,readOnly}=ctx;
  const cart=cartFor(ctx);
  return function actions(p: Product){
    const price=priceOf(p);
    const allow=buyer&&profile&&token&&!readOnly&&orderable(snapshot,p,kind);
    const has=allow&&profile?.favorites?.includes(p.id);
    const row=cart?.lines?.get(p.id);
    const changed=row&&(row.needsReview||row.sku!==p.sku||row.pack!==p.pack||row.unit!==price||row.name!==p.name);
    const details: readonly (readonly [string,string])[]=price?search.detailFeatures(snapshot,p):[];
    const types=details.filter(([key])=>key==='Тип корма');
    const dry=types.length>0&&types.every(([,value])=>value==='Сухой');
    const grams=dry&&p.pack&&/^\d+(?:[.,]\d+)?\s*(?:кг|г)$/i.test(p.pack)?C.packSize(p.pack):0;
    const amount=price?(p.discount?.conditional?'от ':'')+rub(price):p.manualPrice?'Цену назначит менеджер':'Уточнить цену';
    return {
      id:p.id,detail:ctx.detail,amount,
      sale:price&&p.discount?{before:p.discount.before,amount:rub(p.discount.before),percent:p.discount.percent,flag:p.discount.flag}:undefined,
      perKg:price&&grams>0&&Number.isFinite(grams)?rub(Math.round(price*1000/grams)):undefined,
      conditions:price&&!ctx.detail&&p.discount?.conditional?coverage(p.discount):undefined,
      purchase:allow?{
        token,kind,sku:p.sku||'',saved:!!has,cents:price,qty:row?.qty,changed:!!changed,
        options:ctx.detail&&!changed&&p.boxSize?pieceOptions(p.boxSize,row?.qty,price,amount,p.discount?.before,rub):undefined
      }:undefined
    };
  };
}
function categoryUrl(kind: ShopperRole,entry: Link){
  const params=paramsOf(kind);
  for(const [key,value] of entry.params)params.append(key,value);
  return url(params);
}
function products(ctx: Context,preferSaved=false){
  const {kind,profile,snapshot,detail,priceOf,query,stocks}=ctx;
  const actions=productActions(ctx),cart=cartFor(ctx);
  let priority=detail?1:Number(query.get('page'))>1?0:2;
  function detailLink(item: Product){
    const params=new URLSearchParams(query);
    if(ctx.favoritesPage)params.set('from','favorites');
    params.set('kind',kind);params.delete('pic');params.delete('id');params.set('id',String(item.id));
    return url(params);
  }
  return function card(p: Product){
    const packs=variants(p);
    // Pick a visible pane without changing the shared search results or their order.
    const selected=preferSaved&&packs.length>1?
      packs.find(v=>cart?.lines?.has(v.id))||packs.find(v=>profile?.favorites?.includes(v.id))||p:p;
    return {id:selected.id,group:Number(p.variant_group)>0?p.variant_group:undefined,packs:packs.map(item=>{
      const eager=item.id===selected.id&&priority>0&&!!cover(item);
      if(eager)priority--;
      const photos=gallery(item).map(src=>variant(src,detail)).filter(photo=>photo!==null);
      const index=detail&&item.id===selected.id?Number(query.get('pic'))-1:0;
      const brand=detail&&ctx.navigation?.get(item.id)?.brand;
      const controls=actions(item);
      return {id:item.id,href:detailLink(item),label:label(item),pack:item.pack,title:title(item),
        name:productName(item),brand:item.brand,eager,photos,index:photos[index]?index:0,
        brandLink:brand?{href:categoryUrl(kind,brand),label:brand.label,logo:logos.logoFor(brand.label)}:undefined,
        sku:[detail&&packs.length===1&&item.pack,item.sku&&'Арт. '+item.sku,detail&&item.barcode&&'Штрихкод '+item.barcode].filter(Boolean).join(' · '),
        price:detail&&priceOf(item)?controls.amount:undefined,offers:detail&&controls.sale?promotions(item):undefined,
        stock:stock(item,stocks,ctx.warehouse,ctx.expiry,controls),actions:controls,
        attributes:detail?preferences.detailRows(snapshot,item):[],description:detail?description(item):undefined};
    })};
  };
}
function promotions(p: Product){
  return p.discount&&(p.discount.rates||[p.discount]).map(promotion);
}
export function action({snapshot,profile,role,token,id,detail=false,availability}: Request & {id:string;detail?:boolean}){
  if(!shopper(role)||profile?.role!==role||!token)return html``;
  const p=snapshot?.products.find(item=>String(item.id)===id);
  let content=html``;
  if(snapshot&&p){
    const ctx={snapshot,profile,kind:role,token,buyer:true,readOnly:profile.readOnly,detail,priceOf:priceFor(role,snapshot)};
    const controls=productActions(ctx)(p);
    const warehouse=buyerWarehouse(profile);
    const expiry=detail&&detailExpiry({buyer:true,warehouseId:warehouse?.id},[p],availability);
    const actions=expiry?{...controls,stock:stock(p,availability?.stocks,warehouse,expiry,controls)}:controls;
    content=reactScreen('catalogAction',{actions,offers:detail&&ctx.priceOf(p)?promotions(p):undefined});
  }
  return reactScreen('catalogPage',{mode:'action',warehouse:profile.orderWarehouse,counts:shop.counts(profile,snapshot),content});
}
function detailExpiry(ctx: Pick<Context,'buyer'|'warehouseId'|'role'> & {query?:URLSearchParams}, packs: Product[], availability?: Availability){
  const expiry: Expiry[]=[];
  if(packs.length&&availability?.expiryDates&&(ctx.buyer||staff(ctx.role))){
    const ids=packs.map(item=>item.id);
    // Fetch all pack sizes together. A URL filter can never override a buyer's city.
    const selected=ctx.buyer?ctx.warehouseId:ctx.query?.get('stock');
    const single=ctx.buyer||stores.includes(selected??'');
    for(const [i,id] of stores.entries()){
      if(single&&selected!==id)continue;
      expiry.push({name:ctx.buyer?'':storeNames[i]!,dates:availability.expiryDates(ids,id)});
    }
  }
  return expiry;
}
function detailView(ctx: Context, availability?: Availability){
  const {snapshot,kind,query}=ctx;
  const params=new URLSearchParams(query);
  params.delete('pic');params.delete('id');
  const p=snapshot.products.find(p=>String(p.id)===query.get('id'));
  const saved=ctx.buyer&&params.get('from')==='favorites';
  const grouped=p&&Number(p.variant_group)>0;
  const packs=grouped?snapshot.products.filter(x=>x.variant_group===p.variant_group).sort(C.byPack):p?[p]:[];
  const expiry=detailExpiry(ctx,packs,availability);
  const navigation=new Map<number,Navigation>(packs.map(item=>[item.id,search.productNavigation(snapshot,item)]));
  const filtered=[...params.keys()].some(k=>k!=='kind'&&k!=='from');
  const body=reactScreen('catalogDetail',{
    back:!saved&&{href:url(params),label:filtered?'К результатам':'Каталог'},
    root:(saved||filtered)&&url(paramsOf(kind)),
    crumbs:packs.map(item=>({id:item.id,items:navigation.get(item.id)!.categories.map(c=>({href:categoryUrl(kind,c),label:c.label}))})),
    product:p&&products({...ctx,navigation,expiry})({...p,variants:packs})
  });
  return html`${searchBox(ctx,query.get('qs')||query.get('q')||'')}${body}`;
}
function favoritesView(ctx: Context){
  const {snapshot,profile,token,readOnly,kind}=ctx;
  const ids=[...(profile?.favorites||[])].reverse();
  const byId=new Map(snapshot.products.map(p=>[p.id,p]));
  const visible=[],unavailable=[];
  // A heart is attached to one pack. Never substitute a different pack of
  // the same product, even if the latter happens to be in the cart.
  for(const id of ids){
    const p=byId.get(id);
    if(p&&orderable(snapshot,p,kind))visible.push(p);
    else unavailable.push(id);
  }
  const body=reactScreen('catalogFavorites',{products:visible.map(products(ctx)),unavailable,token:readOnly?undefined:token});
  return html`${searchBox(ctx,'')}${body}`;
}
export function pageTitle({snapshot,query,favoritesPage}: Request){
  if(favoritesPage)return 'Избранное';
  const id=query?.get('id');
  const p=id&&snapshot?.products.find(p=>String(p.id)===id);
  return p?title(p):'Каталог';
}
function gridPage(ctx: Context,{list,total,f,restricted}: Results,page: number){
  const first=(page-1)*pageSize;
  const next=new URLSearchParams(ctx.query);next.set('page',String(page+1));
  const preferSaved=ctx.buyer&&ctx.profile&&!restricted&&!f.qs&&!f.q&&f.sort!=='cheap'&&f.sort!=='expensive';
  return {page,products:list.slice(first,first+pageSize).map(products(ctx,!!preferSaved)),next:first+pageSize<total?url(next):undefined};
}
function listView(ctx: Context,mode: Exclude<Mode,'suggest'>='list'){
  const {kind,query,snapshot,stocks,buyer}=ctx;
  if(!buyer&&!stocks&&(stores.includes(query.get('stock')??'')||query.get('stock')==='unknown'))query.delete('stock');
  const result: Results & Partial<Facets>=search.search(snapshot,kind,query,stocks,ctx.warehouseId,{withFacets:mode!=='more'});
  const {total,f}=result;
  const page=Math.min(Math.max(1,Number.parseInt(query.get('page')??'',10)||1),Math.max(1,Math.ceil(total/pageSize)));
  if(mode==='more')return reactScreen('catalogGrid',gridPage(ctx,result,page));
  const facets={...result,stops:result.stops??[],groups:result.groups??[]};
  const state=stateOf(kind,query,facets,rub);
  const {chips,without}=state;
  const panel=filters(facets,state,kind,!!stocks,buyer,mode==='filters'?query:null);
  if(mode==='filters')return reactScreen('catalogFacets',panel);
  const count=chips.filter(c=>c.key!=='q').length;
  const q=f.qs||f.q||'';
  const prev=new URLSearchParams(query);prev.set('page',String(page-1));
  const note=f.qs&&f.qs!==f.q;
  const missing=!buyer&&q?snapshot.excluded?.filter(p=>p.sku&&p.sku.toLowerCase()===q.trim().toLowerCase()):null;
  const body=reactScreen('catalogResults',{panel,
    grid:total?gridPage(ctx,result,page):undefined,previous:page>1?url(prev):undefined,reset:url(paramsOf(kind)),
    note:note?url(paramsOf(kind,{q,qs:q})):undefined,fix:!!f.fix,count,sort:f.sort,
    sorts:Object.entries(C.SORTS).filter(([key])=>key!=='relevance'||f.q),
    chips:chips.map(c=>({href:without(c),label:c.label})),
    missing:(missing||[]).map(p=>'Арт. '+p.sku+' · '+title(p)+' · '+(p.pack||'')+' '+
      [p.active===false&&'Товар снят с продажи',p.priced===false&&'Цена не указана',p.linked===false&&'Нет связи с 1С'].filter(Boolean).join('. '))
  });
  return html`${searchBox(ctx,q)}${body}`;
}
export function render({snapshot,query=new URLSearchParams(),profile,token,role,availability,mode='list',readOnly,favoritesPage=false}: Request): Markup{
  const buyer=shopper(role);
  if(profile?.role!==role)profile=null;
  const kind: ShopperRole=buyer?role:query.get('kind')==='owner'?'owner':'breeder';
  query=new URLSearchParams(query);
  query.delete('flag');
  query.set('kind',kind);
  const warehouse=buyer?buyerWarehouse(profile):undefined;
  const warehouseId=buyer?(warehouse?.id||''):undefined;
  if(buyer&&query.getAll('stock').some(v=>stores.includes(v)))query.delete('stock');
  const returnParams=new URLSearchParams(query);
  returnParams.delete('page');
  const returnTo=favoritesPage?'/favorites':url(returnParams);
  const city=buyer&&profile&&mode==='list'?pickerProps(profile,returnTo):undefined;
  if(!snapshot)return html`${buyer&&profile&&searchBox({role,kind,profile,city,warehouseId,favoritesPage},query.get('q')||'')}
    ${reactScreen('catalogNotices',{loading:returnTo})}`;
  const owner=kind==='owner',state=priceState(snapshot,kind);
  const priceOf=priceFor(kind,snapshot);
  const ctx: Context={role,kind,token,query,snapshot,profile,priceOf,buyer,favoritesPage,city,warehouse,warehouseId,readOnly:readOnly||profile?.readOnly,
    stocks:availability?.stocks instanceof Map?availability.stocks:null,detail:!favoritesPage&&!!query.get('id')};
  if(mode==='suggest')return suggestions(ctx);
  if(mode==='filters'||mode==='more')return listView(ctx,mode);
  const other=new URLSearchParams(query);
  other.set('kind',owner?'breeder':'owner');
  const notices=reactScreen('catalogNotices',{switchPrice:!role&&{href:url(other),label:owner?'Заводчик':'Владелец'},stale:!!snapshot.stale,state});
  const body=favoritesPage&&buyer&&profile?favoritesView(ctx):ctx.detail?detailView(ctx,availability):
    snapshot.products.length?listView(ctx):[searchBox(ctx,''),reactScreen('catalogNotices',{empty:true})];
  return html`${notices}${body}`;
}
export function handle<T>(options: Request & { query:URLSearchParams; mode:Mode; send(status:number,body?:string,type?:string):T }){
  const {snapshot,query,profile,token,role,send,mode}=options;
  if(options.favoritesPage&&(!shopper(role)||mode!=='list'))return send(403);
  if(!profile||profile.role!==role||!token||(!shopper(role)&&!staff(role)))return send(403);
  if(!['list','suggest','filters','more'].includes(mode)||mode==='more'&&query.has('id'))return send(400);
  if(!snapshot)return send(503);
  if(shopper(role)&&query.get('kind')&&query.get('kind')!==role)return send(403);
  const warehouse=shopper(role)?profile.orderWarehouse:undefined;
  const counts=mode==='more'&&shopper(role)?shop.counts(profile,snapshot):undefined;
  return send(200,reactScreen('catalogPage',{mode,warehouse,counts,content:render(options)}).content,'text/html');
}
