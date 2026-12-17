const {html,pts}=require('./html');
const warehouseLabel=require('./warehouseLabel');
const stores=['Варшавка','Краснодар','СПБ'];

function storeStock(p){
  if (!p.store_stock) return '';
  return html`<dl class="store-stock" aria-label="Доступно по складам">${stores.map(name=>{
    const n=p.store_stock[name] ?? 0;
    return html`<div><dt>${warehouseLabel(name)}</dt><dd class="${n?'available':''}">${n?pts(n)+' шт.':'Нет'}</dd></div>`;
  })}</dl>`;
}
module.exports={stores,storeStock};
