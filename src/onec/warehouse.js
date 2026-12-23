const {read,condition}=require('./audit');
const {guid,ref}=require('./identity');

const entity='Document_РасходныйОрдерНаТовары';
const lines=entity+'_ТоварыПоРаспоряжениям';
const messages={
  locked:'В 1С создан расходный ордер. Состав заказа и отмена заблокированы. Согласуйте изменения со складом.',
  unknown:'Не удалось проверить расходные ордера в 1С. Изменение состава и отмена приостановлены. Повторите сверку.'
};
function reason(state) {
  return Object.hasOwn(messages,state) ? messages[state] : '';
}

// UT uses a polymorphic reference. A plain string filter can return a false empty result.
async function linked(order,query,firstOnly) {
  const id=ref(order);
  if(!id)throw Error('order reference');
  const filter="Распоряжение eq cast(guid'"+id+"', 'Document_ЗаказКлиента')";
  const rows=await query(lines,['Ref_Key','Распоряжение','Распоряжение_Type'],filter,firstOnly?1:2001,'',0,!firstOnly);
  if(!Array.isArray(rows)||rows.length>2000||!rows.every(row=>guid(row?.Ref_Key)&&ref(row.Распоряжение)===id&&
    row.Распоряжение_Type==='StandardODATA.Document_ЗаказКлиента'))throw Error('warehouse lines');
  return [...new Set(rows.map(row=>ref(row.Ref_Key)))];
}

// A single matching row locks the whole order, including unposted warehouse documents.
async function inspect(order,query=read) {
  try {
    return (await linked(order,query,true)).length?'locked':'clear';
  } catch {
    return 'unknown';
  }
}

// Статус меняется независимо от версии заказа. Для фоновой сверки читаем
// шапки всех ордеров пакетами, в том числе черновики и помеченные на удаление.
async function shipment(order,query=read) {
  try {
    const ids=await linked(order,query,false);
    const orders=[];
    for(let i=0;i<ids.length;i+=20){
      const batch=ids.slice(i,i+20),pending=new Set(batch);
      const rows=await query(entity,['Ref_Key','Number','Статус','Posted','DeletionMark'],
        condition(batch,'Ref_Key'),batch.length+1,'',0,true);
      if(!Array.isArray(rows)||rows.length!==batch.length)throw Error('warehouse count');
      for(const row of rows){
        if(!pending.delete(ref(row?.Ref_Key))||typeof row.Posted!=='boolean'||typeof row.DeletionMark!=='boolean'||
          typeof row.Number!=='string'||!row.Number.trim()||typeof row.Статус!=='string'||
          (row.Posted&&!row.DeletionMark&&!row.Статус.trim()))throw Error('warehouse header');
        orders.push({number:row.Number.trim(),status:row.Статус.trim(),posted:row.Posted,deleted:row.DeletionMark});
      }
    }
    orders.sort((a,b)=>a.number.localeCompare(b.number,'ru'));
    return {state:orders.length?'locked':'clear',orders};
  } catch {
    return {state:'unknown',orders:[]};
  }
}

// Lists use the last poll. Detail pages may tighten it, never unlock an order
// without a successful reconciliation of the document and its stock.
function displayState(order,exchange,state) {
  if(!['new','confirmed'].includes(order)||exchange!=='synced')return state;
  // With writes disabled there is no background polling. Only the card reads UT.
  if(process.env.ONEC_ORDER_EXCHANGE!=='1'||state==='clear')return 'checking';
  return state==='locked'?'locked':'unknown';
}

async function forDisplay(order,exchange,key,state) {
  const decision=displayState(order,exchange,state);
  return decision==='checking'?inspect(key):decision;
}

module.exports={inspect,shipment,reason,displayState,forDisplay};
