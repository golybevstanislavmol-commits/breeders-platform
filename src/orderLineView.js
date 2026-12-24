const {html}=require('./html');

const modes=new Map([
  ['СоСклада',['Со склада','neutral']],
  ['КОбеспечению',['К обеспечению','need']],
  ['Отгрузить',['Отгрузить','ship']],
  ['НеОбеспечивать',['Не обеспечивать','neutral']],
  ['ОбеспечиватьОбособленно',['Обеспечивать обособленно','need']],
  ['ВРезервПоМереПоступления',['В резерв по мере поступления','need']],
  ['Отменено',['Отменено','cancel']]
]);

function badges(rows) {
  return html`<div class="ds-supply" role="group" aria-label="Обеспечение товара в 1С">1С
    ${rows.map(({mode,packs,inReserve})=>{
      const [label,tone]=mode==='СоСклада'&&inReserve ? ['Со склада','reserved'] :
        modes.get(mode)||['Уточнить в 1С','neutral'];
      return html`<span class="ds-supply-${tone}">${label}${packs>0?' · '+packs+' уп.':''}${tone==='reserved'?' в резерве':''}</span>`;
    })}
  </div>${rows.flatMap(r=>r.series||[]).map(l=>html`<small class="ds-series">${l.label||'Данные серии временно недоступны'} · ${l.packs} уп.</small>`)}`;
}

function forItem(order,item,product) {
  if(!order.exchange)return '';
  const statuses=product?.statuses;
  // При частичной отмене в корзине остаётся только действующее количество.
  // Для полностью отменённого заказа сохраняем исходные значки.
  const active=statuses?.filter(row=>row.mode!=='Отменено');
  const rows=active?.length?active:statuses;
  if(rows?.length && (!item.sku||item.sku===product.sku) && rows.reduce((n,row)=>n+row.packs,0)===item.qty)
    return badges(rows);
  const waiting=['queued','working'].includes(order.exchange)&&!order.remote_number;
  return html`<small>1С · ${waiting?'Ожидаем подтверждения':'Статус строки не подтверждён'}</small>`;
}

module.exports={badges,forItem};
