const {html,pts}=require('./html');
const warehouseLabel=require('./warehouseLabel');
const stores=['Варшавка','Краснодар','СПБ'];
const shortLabels={Варшавка:'Мск',Краснодар:'Крд',СПБ:'СПб'};

function storeStock(p, {compact = false} = {}){
  if (!p.store_stock) return '';
  return html`<dl class="store-stock" aria-label="Доступно по складам">${stores.map(name=>{
    const n=p.store_stock[name] ?? 0;
    const label=warehouseLabel(name);
    const city=compact ? html`<span>${label}</span><abbr title="${label}">${shortLabels[name]}</abbr>` : label;
    return html`<div><dt>${city}</dt><dd class="${n?'available':''}">${n?pts(n)+' шт.':'Нет'}</dd></div>`;
  })}</dl>`;
}
module.exports={stores,storeStock};
