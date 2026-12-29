const { hash } = require('../phones');
const { pool } = require('../db');
const { inTx } = require('../db/transaction');
const { auth, wrap } = require('../http/access');
const { page } = require('../http/pages');
const { html } = require('../html');
const { plural } = require('../views');
const { title, productUrl, queryWithout } = require('../shopViews');
const C = require('../catalog');
const shop = require('../services/v2/iamShop');
const view = require('../v2ShopViews');
const cartService=require('../services/v2/cart');
const cat=require('../services/v2/cat');
async function inventory(req) {
  const location=await cartService.customerLocation(pool,req);
  const cart=req.basket=await cartService.read(pool,req,location);
  const saved=await cat.lists(pool,req.user.id);
  const all=cat.decorate(await shop.catalog(pool,req.iam,location),cart.rules,saved.favorites);
  return {cart,all,saved};
}

// Brand searches and the live counter don't need a basket or favourites.
// Only the promotion facet needs the approved buyer's current tier.
async function searchInventory(req) {
  const location=await cartService.customerLocation(pool,req);
  const all=await shop.catalog(pool,req.iam,location);
  if(req.iam.status!=='approved'||!req.query.promo)return all;
  const kind=req.iam.kind;
  const {tier}=await require('../services/v2/level').quote(pool,{kind,userId:req.user.id});
  const {rows:[basket]}=await pool.query('SELECT declined_gifts FROM v2_baskets WHERE user_id=$1 AND kind=$2',[req.user.id,kind]);
  const rules=await require('../services/v2/calc').rules(pool,{kind,tier:tier?.name,userId:req.user.id,
    location,channel:'shop',warehouse:location?.pickupWarehouse||location?.routeWarehouse,declined:basket?.declined_gifts});
  return cat.decorate(all,rules,[]);
}

const PAGE = 36;
function guard(req, res, next) {
  if (!shop.canBrowse(req.iam)) return res.sendStatus(403);
  req.iam.context = hash('iam-cart:' + req.sessionID);
  next();
}

async function render(req,res,title,build) {
  const cart = req.basket || await cartService.read(pool,req);
  req.basket = cart;
  req.iam.version=cart.version;
  req.user.cart_count = cart.count;
  const body = view.frame(req.iam, cart, build(cart));
  page(req,res,title,body,{wide:true});
}

module.exports = function register(app) {
  const get = (path, fn) => app.get(path, auth, guard, wrap(fn));
  get('/app/shop/media/:file',require('../services/v2/productPhotos').serve);
  get('/app/shop/status', (req,res) => {
    const { kind,status,revision,epoch,context } = req.iam;
    res.json({kind,status,revision,epoch,context});
  });

  get('/app/shop', async (req,res) => {
    const {all,cart}=await inventory(req);
    const {recommended,alternatives} = await shop.recommendation(pool,req,all);
    const {f,cards:raw,facets}=await shop.search(all,req.iam,req.query,recommended);
    const filtered=!!(f.wmin||f.wmax||f.pmin||f.pmax||f.vml||Object.keys(f.filterDefs).some(k=>f[k].length));
    const order={q:f.q||f.qs,sort:f.sort};
    const cards=await cat.sortCards(pool,req.iam,raw,order,recommended,filtered);
    const pageLink = p => {
      const href = view.filters.link({...f,p});
      return recommended ? href + (href.includes('?') ? '&' : '?') + 'recommended=' + recommended.id : href;
    };
    const pages = Math.min(shop.positiveInt(req.query.p) || 1, Math.ceil(cards.length / PAGE) || 1);
    const end = pages * PAGE;
    // A chosen pack can only replace a card already visible to this customer.
    const requested=new Set([req.query.variant].flat().map(shop.positiveInt).filter(Boolean));
    const list = cards.slice(req.query.part ? end - PAGE : 0, end).map(p=>{
      const pick=p.variants?.find(v=>requested.has(v.id));
      return pick?{...pick,variants:p.variants}:p;
    });
    if(req.query.tile!==undefined){
      const target=shop.positiveInt(req.query.tile);
      const item=list.find(v=>v.id===target);
      if(!item||req.query.part!==undefined||!requested.has(target))return res.sendStatus(409);
      req.iam.version=cart.version;
      const {kind,status,revision,epoch,context}=req.iam;
      return res.set('Cache-Control','private, no-store').json({
        html:String(view.tiles(req.iam,cart,[item])),kind,status,revision,epoch,context,cartVersion:String(cart.version)
      });
    }
    const more = cards.length > end && html`<a class="btn ghost more-btn" data-more href="${pageLink(pages + 1)}#item-${list.at(-1).id}">Показать ещё · ${cards.length - end}</a>`;
    if (req.query.part) {
      req.iam.version=cart.version;
      return res.json({ html:String(view.tiles(req.iam,cart,list)), more:more ? String(more) : null,
        url:pageLink(pages),kind:req.iam.kind,status:req.iam.status,revision:req.iam.revision,
        epoch:req.iam.epoch,context:req.iam.context,cartVersion:String(cart.version) });
    }
    const settings=await require('../feed').getSetting('shop_filters');
    await render(req,res,'Каталог',cart => html`
      ${recommended && html`<aside class="iam-recommend">Рекомендация из приглашения · <a href="${productUrl(recommended)}">${title(recommended)} · ${recommended.pack}</a></aside>`}
      ${alternatives && html`<aside class="iam-recommend">
        ${alternatives.length ? html`<strong>Другие фасовки</strong>
          ${alternatives.map(p=>html`<p><a href="${productUrl(p)}">${title(p)} · ${p.pack}</a></p>`)}` :
          'Выберите корм в каталоге или попросите помочь с подбором.'}
        <a href="/help">Написать менеджеру</a>
      </aside>`}
      <div class="iam-catalog">
      ${view.filters(req.iam,f,facets,C.weightStops(all),settings,cards.length)}
      <div class="iam-results">
      ${view.filters.toolbar(req.iam,f,cards.length)}
      <div class="iam-tools"><button class="photo-size" type="button" hidden>По два в ряд</button>
       <button class="link" data-display type="button" hidden>Списком</button></div>
      <div class="iam-tiles">${view.tiles(req.iam,cart,list)}</div>
      ${!cards.length && html`<p>Нет подходящих товаров. <a href="#shop-filter">Изменить фильтры</a> · <a href="/app/shop">Сбросить фильтры</a></p>`}
      ${more && html`<p>${more}</p>`}</div></div>`);
  });

  get('/app/shop/suggest', async (req,res) => {
    const { q } = C.parseFilters(req.query);
    if (q.length < 2) return res.json({ items:[],products:[],total:0 });
    const all=await searchInventory(req);
    const { cards,f,hints } = await shop.search(all,req.iam,{ ...req.query,q },null,false);
    // Build suggestions from this member's catalog only. Never redistribute
    // raw search queries entered by other customers.
    const allHref=view.filters.link(f);
    const items=require('../services/productSearch').suggestions(all,q,hints).map(({type,label,filter,hint,count})=>{
      const href=filter?queryWithout({...f,q:'',[filter.key]:[filter.value]}):
        type==='fix'?queryWithout({...f,q:label}):allHref;
      return {type,label,hint,href,count:type==='smart'?cards.length:count};
    });
    const products = cards.slice(0,6).map(p => ({
      type:'product', label:title(p), pack:p.pack, sku:p.sku, href:productUrl(p), stockLabel:p.stockLabel, image:view.photos(p)[0],
      ...(p.price > 0 && {price:p.price}),
    }));
    const {kind,status,revision,epoch,context}=req.iam;
    res.json({ items,products,total:cards.length,allHref,kind,status,revision,epoch,context });
  });

  get('/app/shop/count', async (req,res) => {
    const all=await searchInventory(req);
    const { cards } = await shop.search(all,req.iam,req.query,null,false);
    const n = cards.length;
    res.json({n,label:n + ' ' + plural(n,'товар','товара','товаров')});
  });

  get('/app/product/:id', async (req,res) => {
    const pid = shop.positiveInt(req.params.id);
    const {all}=await inventory(req);
    const p = all.find(x => x.id === pid);
    if (!p) return page(req,res,'Товар недоступен',html`<section class="panel"><h1>Товар пока недоступен</h1>
      <a href="/app/shop">Выбрать другой товар</a></section>`);
    const variants = p.variant_group && all.filter(x => x.variant_group === p.variant_group).sort(C.byPack);
    const tastes=p.line_id?all.filter(x=>x.line_id===p.line_id):[];
    const from=all.find(x=>x.id===shop.positiveInt(req.query.from)&&tastes.includes(x));
    const reviews=req.iam.status==='approved'&&await require('../services/v2/homeReviews').publicReviews(pool,pid,req.query,req.user.id);
    await cat.visit(pool,req.user.id,pid);
    await render(req,res,title(p), cart => html`
      ${view.product(req.iam,cart,{...p,variants,tastes,from})}${reviews}
      ${!p.in_stock&&variants?.length && variants.some(x=>x.in_stock)&&html`<h2>Другие фасовки в наличии</h2>
       <div class="iam-tiles">${view.tiles(req.iam,cart,variants.filter(x=>x.in_stock))}</div>`}
      ${cat.similar(p,all).length>0&&html`<h2>Похожие товары</h2>
       <div class="iam-tiles">${view.tiles(req.iam,cart,cat.similar(p,all))}</div>`}`);
  });
  get('/app/shop/saved',async(req,res)=>{
    const {saved,all}=await inventory(req);
    await render(req,res,'Мой выбор',cart=>html`
     ${['favorites','recent'].map(k=>html`<h1>${k==='favorites'?'Избранное':'Недавно смотрели'}</h1>
       ${!saved[k].length?'Пока пусто':html`<div class="iam-tiles">${saved[k].map(id=>{
         const p=all.find(x=>x.id===id);
         return p?view.tiles(req.iam,cart,[p]):html`<article class="iam-tile">Фасовка № ${id} · Временно недоступен
            ${k==='favorites'&&view.save(req.iam,{id,favorite:true})}</article>`;
       })}</div>`}`)}
     <form method="post">${view.version(req.iam,{})}<button class="link" name="action" value="clear">Очистить историю</button></form>`);
  });
  app.post('/app/shop/saved',auth,guard,wrap(async(req,res)=>{
    const code=await inTx(async db=>{
      const access=await cartService.permission(db,req,req.body);
      if(access!==200)return access;
      if(req.body.action==='favorite'&&!(await shop.catalog(db,req.iam)).some(p=>String(p.id)===req.body.product_id))return 404;
      return cat.update(db,req);
    });
    if(code!==303)return res.sendStatus(code);
    res.redirect(303,req.body.back==='product'?'/app/product/'+shop.positiveInt(req.body.product_id):'/app/shop/saved');
  }));
  for(const [path,type] of [['/app/cart','add'],['/app/cart/select','select'],['/app/cart/action','action']]){
    app.post(path,auth,guard,wrap(async(req,res)=>{
      let result;
      try{result=await inTx(db=>cartService.mutate(db,req,type));}
      catch(e){if(e.cartStatus)return res.sendStatus(e.cartStatus);throw e;}
      if(result.status===409){
        res.status(409);
        return page(req,res,'Корзина изменилась',view.conflict(req));
      }
      if(result.prompt){
        req.basket=result.before;
        req.iam.version=result.before.version;
        return page(req,res,'Изменить корзину',view.prompt(req.iam,req.body,result));
      }
      if(result.status!==303)return res.sendStatus(result.status);
      if(req.get('Accept')==='application/json')return res.json(result);
      res.redirect(303,req.body.next==='checkout'?'/app/checkout':'/app/cart');
    }));
  }
  get('/app/cart', async(req,res)=>{
    if(req.iam.status==='approved'){
      const ship=require('../services/v2/ship');
      const d=await ship.prepare(pool,req,{});
      const location=await cartService.customerLocation(pool,req,d);
      const cart=req.basket=await cartService.read(pool,req,location,false,true);
      if(cart.selected.length){
        const q=ship.quote(d,{goodsCents:cart.q.total,rows:cart.q.lines});
        const more=q.remainingFree||q.remainingMin;
        const picks=more?(await shop.catalog(pool,req.iam,location)).filter(p=>p.price>0&&p.in_stock&&
           !cart.rows.some(x=>x.id===p.id)).sort((x,y)=>Math.abs(x.price*100-more)-Math.abs(y.price*100-more)).slice(0,3):[];
        cart.shipping=html`${require('../v2ShipViews').summary(d,q)}
          ${picks.length>0&&html`<h3>Дополнить заказ</h3>${picks.map(x=>html`<p>
          <a href="${productUrl(x)}">${title(x)} · ${x.pack}</a></p>`)}`}`;
      }
    }
    return render(req,res,'Корзина',cart=>view.cartPage(req.iam,cart,false));
  });
  app.post(['/app/cart/remove','/app/order'],auth,(req,res)=>res.sendStatus(403));
};
