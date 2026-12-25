const {isDeepStrictEqual}=require('node:util');
const {read,condition}=require('./audit');
const {guid,ref,variant,stockKey}=require('./identity');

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
async function linked(order,query,firstOnly,details=[]) {
  const id=ref(order);
  if(!id)throw Error('order reference');
  const filter="Распоряжение eq cast(guid'"+id+"', 'Document_ЗаказКлиента')";
  const rows=await query(lines,['Ref_Key','Распоряжение','Распоряжение_Type',...details],filter,firstOnly?1:2001,'',0,!firstOnly);
  if(!Array.isArray(rows)||rows.length>2000||!rows.every(row=>guid(row?.Ref_Key)&&ref(row.Распоряжение)===id&&
    row.Распоряжение_Type==='StandardODATA.Document_ЗаказКлиента'))throw Error('warehouse lines');
  return rows;
}

// A single matching row locks the whole order, including unposted warehouse documents.
async function inspect(order,query=read) {
  try {
    return (await linked(order,query,true)).length?'locked':'clear';
  } catch {
    return 'unknown';
  }
}

async function headers(ids,query,versioned) {
  const fields=['Ref_Key','Number','Статус','Posted','DeletionMark'];
  if(versioned)fields.push('DataVersion');
  const result=new Map();
  for(let i=0;i<ids.length;i+=20){
    const batch=ids.slice(i,i+20),pending=new Set(batch);
    const rows=await query(entity,fields,condition(batch,'Ref_Key'),batch.length+1,'',0,true);
    if(!Array.isArray(rows)||rows.length!==batch.length)throw Error('warehouse count');
    for(const row of rows){
      const id=ref(row?.Ref_Key);
      if(!pending.delete(id)||typeof row.Posted!=='boolean'||typeof row.DeletionMark!=='boolean'||
        typeof row.Number!=='string'||!row.Number.trim()||typeof row.Статус!=='string'||
        (row.Posted&&!row.DeletionMark&&!row.Статус.trim()))throw Error('warehouse header');
      result.set(id,{number:row.Number.trim(),status:row.Статус.trim(),posted:row.Posted,
        deleted:row.DeletionMark,version:row.DataVersion});
    }
  }
  return result;
}

// Сопоставляем базовые единицы, включая строки к обеспечению. Одна
// номенклатура с характеристикой может быть разбита на серии и ордера.
async function coverage(order,query,items,links,included,before) {
  if(!Array.isArray(items)||!items.length)return 'unknown';
  for(const {version} of before.values())if(typeof version!=='string'||!version.trim())return 'unknown';
  const left=new Map();
  function apply(row,sign){
    if(!guid(row?.Номенклатура_Key)||!variant(row.Характеристика_Key)||
      !Number.isSafeInteger(row.Количество)||row.Количество<=0)return false;
    const key=stockKey(row),qty=(left.get(key)||0)+sign*row.Количество;
    if(!Number.isSafeInteger(qty)||qty<0)return false;
    left.set(key,qty);
    return true;
  }
  for(const item of items){
    if(item?.Отменено===true)continue;
    if(item?.Отменено!==false||!apply(item,1))return 'unknown';
  }
  // Запрашиваем количества отдельно. Если УТ не отдаёт реквизиты,
  // сохраняем проверенные шапки ордеров и блокировку редактирования.
  const rows=await linked(order,query,false,['LineNumber','Номенклатура_Key','Характеристика_Key','Количество']);
  if(rows.length!==links.length)return 'unknown';
  const counts=new Map(),seen=new Set();
  for(const row of links){
    const id=ref(row.Ref_Key);
    counts.set(id,(counts.get(id)||0)+1);
  }
  for(const row of rows){
    const id=ref(row.Ref_Key);
    if(!counts.get(id))return 'unknown';
    counts.set(id,counts.get(id)-1);
    if(!included.has(id))continue;
    const n=typeof row.LineNumber==='string'&&/^[1-9]\d*$/.test(row.LineNumber)?Number(row.LineNumber):row.LineNumber;
    const line=id+'/'+n;
    if(!Number.isSafeInteger(n)||n<1||seen.has(line)||
      !Object.hasOwn(row,'Характеристика_Key')||!apply(row,-1))return 'unknown';
    seen.add(line);
  }
  // Пока читались строки, склад мог изменить количество, распровести
  // ордер или провести ещё один. Подтверждаем версии и статусы всех шапок.
  const after=await headers([...before.keys()],query,true);
  if(!isDeepStrictEqual(before,after))return 'unknown';
  return [...left.values()].some(qty=>qty>0)?'partial':'full';
}

// Статус меняется независимо от версии заказа. Для фоновой сверки читаем
// шапки всех ордеров пакетами, в том числе черновики и помеченные на удаление.
async function shipment(order,query=read,items,forPayment=false) {
  try {
    const links=await linked(order,query,false);
    const ids=[...new Set(links.map(row=>ref(row.Ref_Key)))];
    const before=await headers(ids,query,items!==undefined);
    const orders=[],shipped=new Set(),active=new Set();
    for(const [id,{version,...doc}] of before){
      if(!doc.deleted)active.add(id);
      if(doc.posted&&!doc.deleted&&doc.status==='Отгружен')shipped.add(id);
      orders.push(doc);
    }
    orders.sort((a,b)=>a.number.localeCompare(b.number,'ru'));
    const result={state:orders.length?'locked':'clear',orders};
    if(items!==undefined&&shipped.size)
      result.coverage=await coverage(order,query,items,links,shipped,before).catch(()=>'unknown');
    // До отгрузки сверяем все проведённые ордера только для оплаты по ссылке.
    // После начала отгрузки нельзя добирать недостающее ещё не отгруженными строками.
    if(forPayment&&active.size&&orders.every(d=>d.deleted||d.posted)){
      result.paymentCoverage=shipped.size
        ?(shipped.size===active.size?result.coverage:'unknown')
        :await coverage(order,query,items,links,active,before).catch(()=>'unknown');
    }
    return result;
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
