const {read}=require('./audit');
const {guid,ref}=require('./identity');

const lines='Document_РасходныйОрдерНаТовары_ТоварыПоРаспоряжениям';
const messages={
  locked:'В 1С создан расходный ордер. Состав заказа и отмена заблокированы. Согласуйте изменения со складом.',
  unknown:'Не удалось проверить расходные ордера в 1С. Изменение состава и отмена приостановлены. Повторите сверку.'
};
function reason(state) {
  return Object.hasOwn(messages,state) ? messages[state] : '';
}

// A single matching row locks the whole order, including unposted warehouse documents.
// UT uses a polymorphic reference. A plain string filter can return a false empty result.
async function inspect(order,query=read) {
  const id=ref(order);
  if(!id)return 'unknown';
  try {
    const filter="Распоряжение eq cast(guid'"+id+"', 'Document_ЗаказКлиента')";
    const rows=await query(lines,['Ref_Key','Распоряжение','Распоряжение_Type'],filter,1);
    if(!Array.isArray(rows))return 'unknown';
    if(!rows.length)return 'clear';
    const row=rows[0];
    if(!guid(row.Ref_Key)||ref(row.Распоряжение)!==id||
      row.Распоряжение_Type!=='StandardODATA.Document_ЗаказКлиента')return 'unknown';
    return 'locked';
  } catch {
    return 'unknown';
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

module.exports={inspect,reason,displayState,forDisplay};
