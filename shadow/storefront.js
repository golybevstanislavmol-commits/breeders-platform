'use strict';

// One server-rendered list and detail view on every screen, enhanced in place.
// Use Shadow's public product projection, stock rules and checkout endpoints.
// Never serialize the search index, source product rows or session state.
const C=require('../src/catalog');
const {stores}=require('../src/cities');
const {html,rub,reactScreen,catalogSearch,catalogSuggestions}=require('./view').helpers;
const {balanceFor,stockQuantity,gallery,cover,productName,description,productCount}=require('./catalogView.mts');
const {detailRows}=require('./catalogPreferences');
const {variant}=require('./catalogPhotos.mts');
const {detailFeatures}=require('./catalogSearch');
const categoryIcon=require('./catalogCategoryIcon.mts');
const {staff,shopper}=require('./roles.mts');
const shop=require('./shop');
const {pieceOptions}=require('./purchaseRules.mts');
const pageSize=36;
const units=new Intl.NumberFormat('ru-RU');
const promoDate=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',
  year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function coverage({shop,desk}){
  const who=kinds=>kinds.length===2?'Заводчик и владелец':kinds[0]==='owner'?'Владелец':'Заводчик';
  if(shop.join()===desk.join())return who(shop)+' · самостоятельно и через менеджера';
  return [shop.length?who(shop)+' · самостоятельно':'',desk.length?who(desk)+' · через менеджера':''].filter(Boolean).join(' / ');
}
function promotion({percent,name,start,end,shop,desk,cents}){
  return {title:'Скидка '+percent+'% · '+name,coverage:shop?rub(cents)+' · '+coverage({shop,desk}):undefined,
    period:'С '+promoDate.format(start)+' до '+promoDate.format(end)+' МСК'};
}
const storeNames=['Москва','Краснодар','СПб'];
const extras=[
  ['stock','Наличие',[['yes','В наличии'],...stores.map((name,i)=>[name,storeNames[i]]),['no','Под обеспечение'],['unknown','Наличие уточняется']]],
  ['photo','Фото',[['yes','С фото'],['no','Без фото']]],
  ['price','Цена',[['yes','Есть цена'],['no','Без цены']]]
];
function url(params){
  return '/catalog?'+params.toString();
}
const paramsOf=(kind,props={})=>new URLSearchParams({kind,...props});
const title=p=>[p.brand,productName(p)].filter(Boolean).join(' · ');
const variants=p=>p.variants?.length?p.variants:[p];
const label=p=>p.pack||p.sku||'№ '+p.id;
function stateOf(kind,query,result){
  // qs stores what was typed. q contains the residual text after parsing.
  // Retain both so deleting a chip doesn't reintroduce it on the next GET.
  const {f}=result,params=paramsOf(kind),chips=[];
  function choice(key,value,label){
    if(!value)return;
    params.append(key,value);
    chips.push({key,value:String(value),label});
  }
  if(f.qs)params.set('qs',f.qs);
  if(f.fix)params.set('fix','1');
  choice('q',f.q,'«'+f.q+'»');
  for(const key of C.FILTER_KEYS)for(const value of f[key]||[]){
    const name=C.FILTERS[key].name?.(value);
    choice(key,value,typeof name==='string'?name:value);
  }
  for(const group of result.groups){
    if(!group.key.startsWith('fx_'))continue;
    for(const value of f[group.key]||[]){
      const item=group.values.find(option=>option.value===value);
      if(item){
        const label=group.kind?item.label:group.label+' · '+item.label;
        choice(group.key,value,label.length>96?label.slice(0,95)+'…':label);
      }
    }
  }
  if(!result.xml)for(const [key,,options] of extras){
    const option=options.find(([value])=>value===query.get(key));
    if(option)choice(key,...option);
  }
  choice('vml',f.vml,C.fmtVolume(f.vml));
  for(const [a,b,fmt] of [['wmin','wmax',C.fmtWeight],['pmin','pmax',v=>rub(v*100)]]){
    const min=f[a],max=f[b];
    if(!min&&!max)continue;
    if(min)params.set(a,min);
    if(max)params.set(b,max);
    chips.push({key:a,other:b,label:min&&max?(min===max?fmt(min):fmt(min)+' — '+fmt(max)):min?'от '+fmt(min):'до '+fmt(max)});
  }
  if(f.sort)params.set('sort',f.sort);
  function without({key,value,other}){
    const next=new URLSearchParams(params);
    next.delete(key,value);
    const parent=result.groups.find(g=>g.key===key);
    if(parent?.kind==='dept'||parent?.kind==='section'){
      for(const group of result.groups)if(group.kind==='section'&&group.level>(parent.level||0))next.delete(group.key);
    }
    if(other)next.delete(other);
    if(!next.get('q')&&next.get('sort')==='relevance')next.delete('sort');
    if(key==='q'||chips.length===1){next.delete('qs');next.delete('fix')}
    else if((key==='brand'||parent?.label==='Бренд')&&next.has('qs')){
      if(next.has('q'))next.set('qs',next.get('q'));
      else next.delete('qs');
      next.delete('fix');
    }
    return url(next);
  }
  return {params,chips,without};
}
function weightSlider(stops,f){
  const weights=[...new Set([...stops,f.wmin,f.wmax].filter(n=>n>0))].sort((a,b)=>a-b);
  if(weights.length<2)return '';
  const a=f.wmin||weights[0],b=f.wmax||weights.at(-1);
  return {stops:weights,min:C.fmtWeight(weights[0]),max:C.fmtWeight(weights.at(-1)),
    from:{label:C.fmtWeight(a),index:weights.indexOf(a),value:f.wmin||''},
    to:{label:C.fmtWeight(b),index:weights.indexOf(b),value:f.wmax||''}};
}
// A long characteristic can contain thousands of distinct full product
// descriptions. Send one page of literal XML values and keep checked values
// in the form even when the buyer is searching another page.
const valuePage=8;
const matchText=s=>s.toLocaleLowerCase('ru-RU').replaceAll('ё','е').trim();
function filters(result,{params,chips},kind,stocks,buyer,draft){
  const {f,groups,stops,xml}=result;
  const managed=new Set();
  const featured=groups.some(group=>group.highlight);
  function section(group){
    const {key,label,view,limit,hideEmpty,highlight,kind:type}=group;
    const selected=f[key]||[];
    const dept=type==='dept',branch=dept||type==='section';
    const brand=key==='brand'||type==='vendor'||label==='Бренд';
    const list=brand||key==='pet'||label==='Животное';
    const values=group.values.filter(v=>!hideEmpty||v.count||selected.includes(v.value));
    const on=v=>selected.includes(v.value);
    const checked=values.filter(on);
    const picked=checked.map(v=>v.label).join(', ');
    const option=({value,label,count})=>({label,value,checked:selected.includes(value),
      disabled:!count&&!selected.includes(value),icon:branch?categoryIcon(label):undefined});
    const slider=!xml&&key==='pack'&&view==='slider'&&weightSlider(stops,f);
    if(!slider&&!values.length)return '';
    const paged=xml&&!list&&(values.length>250||values.reduce((n,v)=>n+v.label.length,0)>16000);
    const term=paged||brand?matchText(draft?.get('find_'+key)||'').slice(0,90):'';
    const filtered=brand&&term?require('./catalogBrandSearch.mts')(values,term):
      paged?values.filter(v=>!on(v)&&matchText(v.label).includes(term)):values;
    const pages=Math.ceil(filtered.length/valuePage);
    const page=paged?Math.max(0,Math.min(pages-1,Number.parseInt(draft?.get('part_'+key),10)||0)):0;
    const n=!branch&&!list&&limit>0?limit:values.length;
    const head=paged?checked.concat(filtered.slice(page*valuePage,(page+1)*valuePage)):filtered.slice(0,n);
    const tail=paged?[]:filtered.slice(head.length);
    const expanded=highlight||!!picked||!!(slider&&(f.wmin||f.wmax))||(group.expanded??(!featured&&!managed.size));
    if(slider){managed.add('wmin');managed.add('wmax')}else managed.add(key);
    const finder=brand||!list&&(paged||values.length>10);
    const shown=branch?(!picked||highlight):expanded;
    return {key,label,highlight,shown,type:type||key,list,level:branch?group.level||0:undefined,
      picked,pickedIcon:branch&&picked?categoryIcon(picked):undefined,slider,brand,term,finder,
      empty:!!term&&!filtered.length&&!(paged&&checked.some(v=>matchText(v.label).includes(term))),
      page:paged?page:undefined,pages,hidden:brand&&term?checked.filter(v=>!filtered.includes(v)).map(v=>v.value):[],
      head:head.map(option),tail:tail.map(option)};
  }
  const sections=groups.map(section).filter(Boolean);
  const extraCount=extras.some(([key])=>params.has(key))||!!(f.pmin||f.pmax);
  // Preserve parsed words that did not get a visible control in this context.
  const hidden=['kind','q','qs','fix','vml','wmin','wmax',...(xml?['pmin','pmax']:[]),...C.FILTER_KEYS].filter(k=>!managed.has(k));
  const selectedPath=groups.filter(g=>g.kind==='dept'||g.kind==='section')
    .map(g=>f[g.key]?.[0]).filter(Boolean).join('/');
  return reactScreen('catalogFacets',{department:selectedPath,sections,labels:chips.map(c=>c.label),
    hidden:hidden.flatMap(key=>params.getAll(key).map(value=>[key,value])),
    total:result.total,caption:productCount(result.total),reset:url(paramsOf(kind)),
    extras:xml?undefined:{enabled:extraCount,min:f.pmin||'',max:f.pmax||'',
      fields:extras.map(([key,label,options])=>({key,label,value:params.get(key)||'',
        options:options.filter(([value])=>key!=='stock'||(buyer?!stores.includes(value):stocks||['yes','no'].includes(value)))}))}
  });
}
// Catalogue fragments replace the same buyer header used by full pages.
const hasShopHeader=({role,profile})=>shopper(role)&&profile?.role===role;
function searchTools({kind,city,warehouseId},q=''){
  const search=catalogSearch({kind,q});
  if(city===undefined)return search;
  return html`<div class="dc-buyer-row" data-warehouse="${warehouseId}">${city}${search}</div>`;
}
function searchBox(ctx,q){
  const {kind,profile,snapshot}=ctx;
  if(!hasShopHeader(ctx))return searchTools({kind},q);
  const counts=shop.counts(profile,snapshot);
  const tools=searchTools(ctx,q);
  return require('./view').helpers.header(kind,ctx.favoritesPage?'favorites':'catalog',counts,tools);
}
function suggestions({snapshot,kind,query,priceOf,stocks,warehouse,warehouseId}){
  const q=(query.get('q')||'').trim().slice(0,100);
  if(q.length<2)return html``;
  const {items,products}=require('./catalogSearch').suggest(snapshot,kind,q,stocks,warehouseId);
  return catalogSuggestions({
    all:url(paramsOf(kind,{q})),city:warehouse?.name,
    items:items.map(item=>{
      const smart=item.type==='smart',target=paramsOf(kind);
      if(item.filter&&C.FILTER_KEYS.includes(item.filter.key))target.set(item.filter.key,item.filter.value);
      else target.set('q',smart?q:item.label);
      return {href:url(target),label:item.label,hint:item.hint,smart,fix:item.type==='fix'};
    }),
    products:products.slice(0,6).map(p=>{
      const src=cover(p),packs=variants(p),prices=packs.map(priceOf).filter(Boolean);
      return {href:url(paramsOf(kind,{q,id:p.id})),title:title(p),original:src,thumb:src&&variant(src).thumb,
        packs:warehouse?packs.map(v=>{
          const {count}=balanceFor(stocks,v,warehouse.id);
          return label(v)+' · '+(count==null?'Наличие уточняется':count>0?units.format(count)+' шт.':'Под обеспечение');
        }):[packs.map(label).join(' / ')],
        price:prices.length?(packs.length>1||p.discount?.conditional?'от ':'')+rub(Math.min(...prices)):'Уточнить цену'};
    })
  });
}
const buyerWarehouse=profile=>profile?.warehouses?.find(w=>w.id===profile.orderWarehouse)||null;
function stock(p,stocks,warehouse,expiry,actions){
  if(warehouse===null)return {message:'Выберите город, чтобы увидеть остаток',dates:[],single:false,supply:false};
  const balance=balanceFor(stocks,p,warehouse?.id);
  const {state}=balance,counts=warehouse?[balance.count]:balance.counts;
  return {single:!!warehouse,supply:!!counts&&state==='no',
    rows:counts?.map((n,i)=>({city:warehouse?.name||storeNames[i],...stockQuantity(n,actions.purchase?.options?.[1].unit)})),
    message:state==='no'?'Под обеспечение':state==='unknown'?'Наличие уточняется':!counts?'В наличии':undefined,
    dates:expiry?.filter(({dates})=>dates.get(p.id)?.length).map(({name,dates})=>({name,days:dates.get(p.id)}))||[]};
}
const cartFor=({buyer,profile,kind})=>buyer&&profile?.shop?.kind===kind?profile.shop:null;
const {state:priceState,priceFor,orderable}=require('./catalogPrice.mts');
function productActions(ctx){
  const {kind,token,profile,snapshot,priceOf,buyer,readOnly}=ctx;
  const cart=cartFor(ctx);
  return function actions(p){
    const price=priceOf(p);
    const allow=buyer&&profile&&token&&!readOnly&&orderable(snapshot,p,kind);
    const has=allow&&profile.favorites?.includes(p.id);
    const row=cart?.lines?.get(p.id);
    const changed=row&&(row.needsReview||row.sku!==p.sku||row.pack!==p.pack||row.unit!==price||row.name!==p.name);
    const types=price?detailFeatures(snapshot,p).filter(([key])=>key==='Тип корма'):[];
    const dry=types.length>0&&types.every(([,value])=>value==='Сухой');
    const grams=dry&&/^\d+(?:[.,]\d+)?\s*(?:кг|г)$/i.test(p.pack)&&C.packSize(p.pack);
    const amount=price?(p.discount?.conditional?'от ':'')+rub(price):p.manualPrice?'Цену назначит менеджер':'Уточнить цену';
    return {
      id:p.id,detail:ctx.detail,amount,
      sale:price&&p.discount?{before:p.discount.before,amount:rub(p.discount.before),percent:p.discount.percent,flag:p.discount.flag}:undefined,
      perKg:grams>0&&Number.isFinite(grams)?rub(Math.round(price*1000/grams)):undefined,
      conditions:price&&!ctx.detail&&p.discount?.conditional?coverage(p.discount):undefined,
      purchase:allow?{
        token,kind,sku:p.sku||'',saved:!!has,cents:price,qty:row?.qty,changed:!!changed,
        options:ctx.detail&&!changed&&p.boxSize?pieceOptions(p.boxSize,row?.qty,price,amount,p.discount?.before,rub):undefined
      }:undefined
    };
  };
}
function categoryUrl(kind,entry){
  const params=paramsOf(kind);
  for(const [key,value] of entry.params)params.append(key,value);
  return url(params);
}
function products(ctx,preferSaved=false){
  const {kind,profile,snapshot,detail,priceOf,query,stocks}=ctx;
  const actions=productActions(ctx),cart=cartFor(ctx);
  let priority=detail?1:Number(query.get('page'))>1?0:2;
  function detailLink(item){
    const params=new URLSearchParams(query);
    if(ctx.favoritesPage)params.set('from','favorites');
    params.set('kind',kind);params.delete('pic');params.delete('id');params.set('id',item.id);
    return url(params);
  }
  return function card(p){
    const packs=variants(p);
    // Pick a visible pane without changing the shared search results or their order.
    const selected=preferSaved&&packs.length>1?
      packs.find(v=>cart?.lines?.has(v.id))||packs.find(v=>profile.favorites?.includes(v.id))||p:p;
    return {id:selected.id,group:+p.variant_group>0?p.variant_group:undefined,packs:packs.map(item=>{
      const eager=item.id===selected.id&&priority>0&&!!cover(item);
      if(eager)priority--;
      const photos=gallery(item).map(src=>variant(src,detail)).filter(Boolean);
      const index=detail&&item.id===selected.id?Number(query.get('pic'))-1:0;
      const brand=detail&&ctx.navigation.get(item.id).brand;
      const controls=actions(item);
      return {id:item.id,href:detailLink(item),label:label(item),pack:item.pack,title:title(item),
        name:productName(item),brand:item.brand,eager,photos,index:photos[index]?index:0,
        brandLink:brand?{href:categoryUrl(kind,brand),label:brand.label,logo:require('./catalogBrandLogos').logoFor(brand.label)}:undefined,
        sku:[detail&&packs.length===1&&item.pack,item.sku&&'Арт. '+item.sku,detail&&item.barcode&&'Штрихкод '+item.barcode].filter(Boolean).join(' · '),
        price:detail&&priceOf(item)?controls.amount:undefined,offers:detail&&controls.sale?promotions(item):undefined,
        stock:stock(item,stocks,ctx.warehouse,ctx.expiry,controls),actions:controls,
        attributes:detail?detailRows(snapshot,item):[],description:detail?description(item):undefined};
    })};
  };
}
function promotions(p){
  return p.discount&&(p.discount.rates||[p.discount]).map(promotion);
}
function badgeData(profile,snapshot){
  const counts=shop.counts(profile,snapshot);
  return html` data-cart-count="${counts.cart}" data-cart-total="${counts.total}" data-favorites-count="${counts.favorites}"`;
}
function action({snapshot,profile,role,token,id,detail=false,availability}){
  if(!shopper(role)||profile?.role!==role||!token)return html``;
  const ctx={snapshot,profile,kind:role,token,buyer:true,readOnly:profile.readOnly,detail,priceOf:priceFor(role,snapshot)};
  const p=snapshot?.products.find(item=>String(item.id)===id);
  const actions=p&&productActions(ctx)(p);
  if(p&&detail){
    const warehouse=buyerWarehouse(profile);
    const expiry=detailExpiry({...ctx,warehouseId:warehouse?.id},[p],availability);
    actions.stock=stock(p,availability?.stocks,warehouse,expiry,actions);
  }
  return html`<div data-dc-fragment="action" data-warehouse="${profile.orderWarehouse}"${badgeData(profile,snapshot)}>
    ${p&&reactScreen('catalogAction',{actions,offers:detail&&ctx.priceOf(p)?promotions(p):undefined})}
  </div>`;
}
function detailExpiry(ctx,packs,availability){
  const expiry=[];
  if(packs.length&&availability?.expiryDates&&(ctx.buyer||staff(ctx.role))){
    const ids=packs.map(item=>item.id);
    // Fetch all pack sizes together. A URL filter can never override a buyer's city.
    const selected=ctx.buyer?ctx.warehouseId:ctx.query.get('stock');
    const single=ctx.buyer||stores.includes(selected);
    for(const [i,id] of stores.entries()){
      if(single&&selected!==id)continue;
      expiry.push({name:ctx.buyer?'':storeNames[i],dates:availability.expiryDates(ids,id)});
    }
  }
  return expiry;
}
function detailView(ctx,availability){
  const {snapshot,kind,query}=ctx;
  const params=new URLSearchParams(query);
  params.delete('pic');params.delete('id');
  const p=snapshot.products.find(p=>String(p.id)===query.get('id'));
  const saved=ctx.buyer&&params.get('from')==='favorites';
  const grouped=p&&+p.variant_group>0;
  const packs=grouped?snapshot.products.filter(x=>x.variant_group===p.variant_group).sort(C.byPack):p?[p]:[];
  const expiry=detailExpiry(ctx,packs,availability);
  const {productNavigation}=require('./catalogSearch');
  const navigation=new Map(packs.map(item=>[item.id,productNavigation(snapshot,item)]));
  const filtered=[...params.keys()].some(k=>k!=='kind'&&k!=='from');
  const body=reactScreen('catalogDetail',{
    back:!saved&&{href:url(params),label:filtered?'К результатам':'Каталог'},
    root:(saved||filtered)&&url(paramsOf(kind)),
    crumbs:packs.map(item=>({id:item.id,items:navigation.get(item.id).categories.map(c=>({href:categoryUrl(kind,c),label:c.label}))})),
    product:p&&products({...ctx,navigation,expiry})({...p,variants:packs})
  });
  return html`${searchBox(ctx,query.get('qs')||query.get('q')||'')}${body}`;
}
function favoritesView(ctx){
  const {snapshot,profile,token,readOnly,kind}=ctx;
  const ids=[...(profile.favorites||[])].reverse();
  const byId=new Map(snapshot.products.map(p=>[p.id,p]));
  const visible=[],unavailable=[];
  // A heart is attached to one pack. Never substitute a different pack of
  // the same product, even if the latter happens to be in the cart.
  for(const id of ids){
    const p=byId.get(id);
    if(orderable(snapshot,p,kind))visible.push(p);
    else unavailable.push(id);
  }
  const body=reactScreen('catalogFavorites',{products:visible.map(products(ctx)),unavailable,token:readOnly?undefined:token});
  return html`${searchBox(ctx,'')}${body}`;
}
function pageTitle({snapshot,query,favoritesPage}){
  if(favoritesPage)return 'Избранное';
  const id=query?.get('id');
  const p=id&&snapshot?.products.find(p=>String(p.id)===id);
  return p?title(p):'Каталог';
}
function gridPage(ctx,{list,total,f,restricted},page){
  const first=(page-1)*pageSize;
  const next=new URLSearchParams(ctx.query);next.set('page',page+1);
  const preferSaved=ctx.buyer&&ctx.profile&&!restricted&&!f.qs&&!f.q&&f.sort!=='cheap'&&f.sort!=='expensive';
  return {page,products:list.slice(first,first+pageSize).map(products(ctx,preferSaved)),next:first+pageSize<total?url(next):undefined};
}
function listView(ctx,mode='list'){
  const {kind,query,snapshot,stocks,buyer}=ctx;
  if(!buyer&&!stocks&&(stores.includes(query.get('stock'))||query.get('stock')==='unknown'))query.delete('stock');
  const result=require('./catalogSearch').search(snapshot,kind,query,stocks,ctx.warehouseId,{withFacets:mode!=='more'});
  const {total,f}=result;
  const page=Math.min(Math.max(1,Number.parseInt(query.get('page'),10)||1),Math.max(1,Math.ceil(total/pageSize)));
  if(mode==='more')return reactScreen('catalogGrid',gridPage(ctx,result,page));
  const state=stateOf(kind,query,result);
  const {chips,without}=state;
  const panel=filters(result,state,kind,stocks,buyer,mode==='filters'?query:null);
  if(mode==='filters')return panel;
  const count=chips.filter(c=>c.key!=='q').length;
  const q=f.qs||f.q||'';
  const prev=new URLSearchParams(query);prev.set('page',page-1);
  const note=f.qs&&f.qs!==f.q;
  const missing=!buyer&&q?snapshot.excluded?.filter(p=>p.sku&&p.sku.toLowerCase()===q.trim().toLowerCase()):null;
  const body=reactScreen('catalogResults',{
    grid:total?gridPage(ctx,result,page):undefined,previous:page>1?url(prev):undefined,reset:url(paramsOf(kind)),
    note:note?url(paramsOf(kind,{q,qs:q})):undefined,fix:!!f.fix,count,sort:f.sort,
    sorts:Object.entries(C.SORTS).filter(([key])=>key!=='relevance'||f.q),
    chips:chips.map(c=>({href:without(c),label:c.label})),
    missing:(missing||[]).map(p=>'Арт. '+p.sku+' · '+title(p)+' · '+(p.pack||'')+' '+
      [p.active===false&&'Товар снят с продажи',p.priced===false&&'Цена не указана',p.linked===false&&'Нет связи с 1С'].filter(Boolean).join('. '))
  });
  return html`${searchBox(ctx,q)}<div class="dc-layout">${panel}${body}</div>`;
}
function render({snapshot,query=new URLSearchParams(),profile,token,role,availability,mode='list',readOnly,favoritesPage=false}){
  const buyer=shopper(role);
  if(profile?.role!==role)profile=null;
  const kind=buyer?role:query.get('kind')==='owner'?'owner':'breeder';
  query=new URLSearchParams(query);
  query.delete('flag');
  query.set('kind',kind);
  const warehouse=buyer?buyerWarehouse(profile):undefined;
  const warehouseId=buyer?(warehouse?.id||''):undefined;
  if(buyer&&query.getAll('stock').some(v=>stores.includes(v)))query.delete('stock');
  const returnParams=new URLSearchParams(query);
  returnParams.delete('page');
  const returnTo=favoritesPage?'/favorites':url(returnParams);
  const city=buyer&&profile&&mode==='list'&&require('./shopCity').picker(profile,returnTo);
  if(!snapshot)return html`${buyer&&profile&&searchBox({role,kind,profile,token,city,warehouseId,favoritesPage},query.get('q')||'')}
    ${reactScreen('catalogNotices',{loading:returnTo})}`;
  const owner=kind==='owner',state=priceState(snapshot,kind);
  const priceOf=priceFor(kind,snapshot);
  const ctx={role,kind,token,query,snapshot,profile,priceOf,buyer,favoritesPage,city,warehouse,warehouseId,readOnly:readOnly||profile?.readOnly,
    stocks:availability?.stocks instanceof Map?availability.stocks:null,detail:!favoritesPage&&!!query.get('id')};
  if(mode==='suggest')return suggestions(ctx);
  if(mode==='filters'||mode==='more')return listView(ctx,mode);
  const other=new URLSearchParams(query);
  other.set('kind',owner?'breeder':'owner');
  const notices=reactScreen('catalogNotices',{switchPrice:!role&&{href:url(other),label:owner?'Заводчик':'Владелец'},stale:!!snapshot.stale,state});
  return html`${notices}
    ${favoritesPage&&buyer&&profile?favoritesView(ctx):ctx.detail?detailView(ctx,availability):snapshot.products.length?listView(ctx):html`${searchBox(ctx,'')}<p>Активных товаров пока нет.</p>`}`;
}
function handle(options){
  const {snapshot,query,profile,token,role,send,mode}=options;
  if(options.favoritesPage&&(!shopper(role)||mode!=='list'))return send(403);
  if(!profile||profile.role!==role||!token||(!shopper(role)&&!staff(role)))return send(403);
  if(!['list','suggest','filters','more'].includes(mode)||mode==='more'&&query.has('id'))return send(400);
  if(!snapshot)return send(503);
  if(shopper(role)&&query.get('kind')&&query.get('kind')!==role)return send(403);
  const badges=mode==='more'&&shopper(role)&&badgeData(profile,snapshot);
  return send(200,html`<div data-dc-fragment="${mode}" data-warehouse="${shopper(role)&&profile.orderWarehouse}"${badges}>${render(options)}</div>`.content,'text/html');
}
module.exports={render,handle,stock,action,hasShopHeader,searchTools,pageTitle};
