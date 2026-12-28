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

const PAGE = 36;
function guard(req, res, next) {
  if (!shop.canBrowse(req.iam)) return res.sendStatus(403);
  req.iam.context = hash('iam-cart:' + req.sessionID);
  next();
}

async function render(req,res,title,build) {
  const cart = await shop.basket(pool, req.user.id, req.iam);
  req.user.cart_count = cart.count;
  const body = view.frame(req.iam, cart, build(cart));
  page(req,res,title,body,{wide:true});
}

module.exports = function register(app) {
  const get = (path, fn) => app.get(path, auth, guard, wrap(fn));
  get('/app/shop/status', (req,res) => {
    const { kind,status,revision,epoch,context } = req.iam;
    res.json({kind,status,revision,epoch,context});
  });

  get('/app/shop', async (req,res) => {
    const all = await shop.catalog(pool,req.iam);
    const recommended = await shop.recommendation(pool,req,all);
    const { f,cards,facets } = await shop.search(all,req.iam,req.query,recommended);
    const pageLink = p => {
      const href = queryWithout({...f,p});
      return recommended ? href + (href.includes('?') ? '&' : '?') + 'recommended=' + recommended.id : href;
    };
    const pages = Math.min(shop.positiveInt(req.query.p) || 1, Math.ceil(cards.length / PAGE) || 1);
    const end = pages * PAGE;
    const list = cards.slice(req.query.part ? end - PAGE : 0, end);
    const more = cards.length > end && html`<a class="btn" href="${pageLink(pages + 1)}#item-${list.at(-1).id}">Показать ещё · ${cards.length - end}</a>`;
    if (req.query.part) {
      const cart = await shop.basket(pool,req.user.id,req.iam);
      return res.json({ html:String(view.tiles(req.iam,cart,list)), more:more ? String(more) : null,
        url:pageLink(pages) });
    }
    await render(req,res,'Каталог',cart => html`
      ${recommended && html`<aside class="iam-recommend">Рекомендация из приглашения · <a href="${productUrl(recommended)}">${title(recommended)} · ${recommended.pack}</a></aside>`}
      ${view.filters(req.iam,f,facets)}
      <p class="muted">Найдено · ${cards.length}</p>
      <div class="iam-tiles">${view.tiles(req.iam,cart,list)}</div>
      ${!cards.length && html`<p>Нет подходящих товаров. <a href="/app/shop">Сбросить фильтры</a></p>`}
      ${more && html`<p>${more}</p>`}`);
  });

  get('/app/shop/suggest', async (req,res) => {
    const { q } = C.parseFilters(req.query);
    if (q.length < 2) return res.json({ items:[],products:[],total:0 });
    const all = await shop.catalog(pool,req.iam);
    const { cards } = await shop.search(all,req.iam,{ q });
    const products = cards.slice(0,6).map(p => ({
      type:'product', label:title(p), pack:p.pack, sku:p.sku, href:productUrl(p),
      ...(p.price > 0 && {price:p.price}),
    }));
    res.json({ items:[],products,total:cards.length,allHref:queryWithout({q}) });
  });

  get('/app/shop/count', async (req,res) => {
    const all = await shop.catalog(pool,req.iam);
    const { cards } = await shop.search(all,req.iam,req.query);
    const n = cards.length;
    res.json({n,label:n + ' ' + plural(n,'товар','товара','товаров')});
  });

  get('/app/product/:id', async (req,res) => {
    const pid = shop.positiveInt(req.params.id);
    const all = await shop.catalog(pool,req.iam);
    const p = all.find(x => x.id === pid);
    if (!p) return page(req,res,'Товар недоступен',html`<section class="panel"><h1>Товар пока недоступен</h1>
      <a href="/app/shop">Выбрать другой товар</a></section>`);
    const variants = p.variant_group && all.filter(x => x.variant_group === p.variant_group).sort(C.byPack);
    await render(req,res,title(p), cart => view.product(req.iam,cart,{...p,variants}));
  });

  for (const path of ['/app/cart','/app/cart/select']) {
    app.post(path, auth, guard, wrap(async (req,res) => {
      const result = await inTx(tx => shop.changeCart(tx,req,req.body,path.endsWith('/select')));
      if (result.status === 409) return res.status(409).send('Доступ изменился. Откройте корзину заново.');
      if (result.status !== 200) return res.sendStatus(result.status);
      if (req.get('Accept') === 'application/json') return res.json({ok:true,qty:result.qty,count:result.count});
      res.redirect(303,'/app/cart');
    }));
  }
  get('/app/cart', (req,res) => render(req,res,'Корзина',cart => view.cartPage(req.iam,cart,false)));
  get('/app/checkout', (req,res) => {
    if (req.iam.status !== 'approved') return res.sendStatus(403);
    return render(req,res,'Проверка корзины',cart => view.cartPage(req.iam,cart,true));
  });
  // У старых форм нет права отправлять заказ или менять общую корзину в режиме IAM.
  app.post(['/app/cart/remove','/app/order','/app/checkout'], auth, (req,res) => res.sendStatus(403));
};
