// Сверка взаиморасчётов только чтением. Реализация меняет долг, но сама по
// себе не подтверждает поступление денег. Все суммы результата в копейках.
const {read,condition}=require('./audit');
const {ref,zero}=require('./identity');

const order='Document_ЗаказКлиента', sale='Document_РеализацияТоваровУслуг';
const payments=new Set(['Document_ПриходныйКассовыйОрдер','Document_ПоступлениеБезналичныхДенежныхСредств',
  'Document_ОперацияПоПлатежнойКарте']);
const register='AccumulationRegister_РасчетыСКлиентами',key='ОбъектРасчетов_Key';
const header=['Ref_Key',key,'Posted','DeletionMark','Статус','СуммаДокумента','Валюта_Key','Организация_Key','Партнер_Key'];
const links=['Ref_Key','Объект','Объект_Type','DeletionMark','Организация_Key','Партнер_Key','Валюта_Key','ВалютаВзаиморасчетов_Key'];
const analyticsKey='АналитикаУчетаПоПартнерам_Key';
const entries=[key,'RecordType','Recorder_Type','Recorder','LineNumber','Сумма','КОплате','Сторно','Валюта_Key','Active',analyticsKey];
const balances=[key,'Валюта_Key','КОплатеBalance','ОплачиваетсяBalance','СуммаBalance'];
const type=name=>typeof name==='string'?name.split('.').pop():'';

function money(value){
  if(typeof value!=='number' && !(typeof value==='string' && /^-?\d+(?:\.\d{1,2}0*)?$/.test(value)))return NaN;
  const n=Number(value),k=Math.round(n*100);
  return Number.isSafeInteger(k)&&k/100===n?k:NaN;
}

// Даже когда 1С не присылает nextLink, результат ровно на границе запроса
// не доказывает полноту. Очередь повторит чтение меньшей порцией.
async function batch(query,name,ids,fields,top,field='Ref_Key',filter=''){
  const result=new Map();
  if(!ids.length)return result;
  const rows=await query(name,fields,'('+condition(ids,field)+')'+filter,top,'',0,true);
  if(!Array.isArray(rows))throw Error('format');
  if(rows.length>=top)throw Error('short');
  for(const row of rows){
    const id=ref(row?.[field]);
    if(!ids.includes(id))throw Error('unexpected');
    if(field==='Ref_Key'){
      if(result.has(id))throw Error('duplicate');
      result.set(id,row);
    }else{
      if(!result.has(id))result.set(id,[]);
      result.get(id).push(row);
    }
  }
  return result;
}

function linkIssue(o,k){
  if(!k || k.DeletionMark!==false || type(k.Объект_Type)!==order || ref(k.Объект)!==ref(o.Ref_Key))return 'noLink';
  for(const f of ['Организация_Key','Партнер_Key']){
    if(!ref(o[f]) || ref(k[f])!==ref(o[f]))return 'otherParty';
  }
  const currency=ref(o.Валюта_Key);
  if(!currency || [k.Валюта_Key,k.ВалютаВзаиморасчетов_Key].some(v=>v!=null && v!==zero && ref(v)!==currency))
    return 'wrongCurrency';
  return null;
}

function reconcile(snapshot,currency,id,lines,rows){
  if(!lines.length)return 'noMovements';
  const seen=new Set();
  let net=0,ledgerDue=0,paid=0,charge=0,pending=0,due=0,balance=0;
  for(const l of lines){
    const kind=type(l.Recorder_Type),doc=ref(l.Recorder);
    const sign=l.RecordType==='Receipt'?1:l.RecordType==='Expense'?-1:0;
    const amount=sign*money(l.Сумма),change=sign*money(l.КОплате);
    const row=kind+':'+doc+':'+Number(l.LineNumber);
    if(l.Active!==true || !sign || !doc || !/^\d+$/.test(String(l.LineNumber)) || seen.has(row) ||
       !Number.isSafeInteger(amount) || !Number.isSafeInteger(change) || ref(l.Валюта_Key)!==currency)return 'invalid';
    seen.add(row);
    if(l.Сторно!==false)return 'reversed';
    if(kind===order){
      if(doc!==id)return 'charge';
      charge+=change;
    }else if(payments.has(kind)){
      if(amount>0)return 'reversed';
      paid-=amount;
    }else if(kind!==sale)return 'adjustments';
    ledgerDue+=change;
    net+=amount;
    if(![charge,paid,ledgerDue,net].every(Number.isSafeInteger))return 'invalid';
  }
  // При полностью закрытых взаиморасчётах Balance возвращает пустой массив.
  for(const l of rows){
    if(ref(l.Валюта_Key)!==currency)return 'wrongCurrency';
    due+=money(l.КОплатеBalance);
    balance+=money(l.СуммаBalance);
    pending+=money(l.ОплачиваетсяBalance);
    if(![due,balance,pending].every(Number.isSafeInteger))return 'invalid';
  }
  if(ledgerDue!==due || net!==balance)return 'balanceMismatch';
  if(pending!==0)return 'pending';
  if(charge!==snapshot.total)return 'charge';
  if(snapshot.total-paid!==due)return 'unclear';
  snapshot.paid=paid;
  snapshot.due=due;
  snapshot.state=paid===0?'unpaid':due===0?'paid':due<0?'extra':'partial';
  return null;
}

// Номера заказов, поля *_Key, комментарии и произвольные вложенные строки
// не подтверждают связь с банковской операцией.
const paymentFields=[
  'ИдентификаторПлатежа','ИдентификаторПлатежнойОперации','ИдентификаторБанковскойОперации',
  'ИдентификаторОперации','ИдентификаторТранзакции','ВнешнийИдентификаторПлатежа',
  'ИдентификаторЗаказаВБанке','ИдентификаторПлатежаВБанке','НомерТранзакции',
  'НомерОперации','НазначениеПлатежа','НазначениеПлатежаПоДаннымБанка',
  'mdOrder','orderId','paymentId','transactionId'
];
const uuid=/(?<![\p{L}\p{N}_-])[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}(?![\p{L}\p{N}_-])/giu;
function paymentId(doc,allowed){
  const found=new Set();
  for(const field of paymentFields){
    const text=doc[field];
    if(typeof text!=='string')continue;
    for(const [token] of text.matchAll(uuid)){
      found.add(token.toLowerCase());
      if(found.size>1)return null;
    }
  }
  const [id]=found;
  return allowed.has(id)?id:null;
}

// Включается только при точечной сверке с банком. Архив и фоновый обмен
// по-прежнему читают пакет четырьмя запросами. Не сохраняем текст документов.
async function identifyCredits(query,documents,bankIds){
  if(!Array.isArray(bankIds)||!bankIds.length||!documents.size||documents.size>8)return;
  const allowed=new Set(bankIds.map(ref).filter(Boolean)),seen=new Map();
  if(!allowed.size)return;
  for(const [source,entry] of documents){
    if(!entry)continue; // Один регистратор распределён между заказами.
    const [kind,id]=source.split(':');
    const {credit,order}=entry;
    let rows;
    try{
      rows=await query(kind,['*'],condition([id],'Ref_Key'),1,'',0,true);
    }catch{continue}
    const doc=Array.isArray(rows)&&rows.length===1&&rows[0];
    if(!doc||ref(doc.Ref_Key)!==id||doc.Posted!==true||doc.DeletionMark!==false||
       doc.ПроведеноБанком===false||money(doc.СуммаДокумента)!==credit.amount||
       ['Валюта_Key','Организация_Key',key].some(k=>Object.hasOwn(doc,k)&&ref(doc[k])!==ref(order[k])))continue;
    const bankId=paymentId(doc,allowed);
    if(!bankId)continue;
    // Два разных документа с одним номером нельзя зачесть как один платёж.
    if(seen.has(bankId)){seen.get(bankId).bankId=null;continue}
    credit.bankId=bankId;
    seen.set(bankId,credit);
  }
}

async function readPayments(refs,query=read,{breakdown=false,bankIds=[]}={}){
  if(!Array.isArray(refs) || refs.length>40 || new Set(refs).size!==refs.length ||
     refs.some(id=>!id || ref(id)!==id))throw Error('ids');
  const docs=await batch(query,order,refs,header,65);
  const result=new Map(),seen=new Set(),shared=new Set();
  for(const o of docs.values()){
    const k=ref(o[key]);
    if(seen.has(k))shared.add(k);
    seen.add(k);
  }
  const wanted=new Map();
  for(const id of refs){
    const o=docs.get(id),object=ref(o?.[key]),live=o?.DeletionMark===false;
    const total=live?money(o.СуммаДокумента):NaN;
    const reason=!live?'absent':o.Posted!==true?'unposted':!(total>0)?'zero':
      !o.Статус || /отмен|отказ|аннулир/i.test(o.Статус)?'cancelled':
      !object?'nokey':shared.has(object)?'ambiguous':null;
    result.set(id,{state:'review',total:total>=0?total:null,paid:null,due:null,object:null,analytics:[],
      closed:live&&o.Статус==='Закрыт',reason});
    if(!reason)wanted.set(object,id);
  }
  const catalog=await batch(query,'Catalog_ОбъектыРасчетов',[...wanted.keys()],links,65);
  const valid=[];
  for(const [object,id] of wanted){
    const r=result.get(id);
    r.reason=linkIssue(docs.get(id),catalog.get(object));
    if(!r.reason){
      r.object=object;
      valid.push(object);
    }
  }
  const movements=await batch(query,register+'_RecordType',valid,entries,1600,key,
    ' and Active eq true and (Сумма ne 0 or КОплате ne 0)');
  const rest=await batch(query,register+'/Balance',valid,balances,500,key);
  const documents=new Map();
  for(const object of valid){
    const id=wanted.get(object),r=result.get(id),lines=movements.get(object)||[];
    r.analytics=[...new Set(lines.map(l=>ref(l[analyticsKey])).filter(Boolean))].sort();
    r.reason=reconcile(r,ref(docs.get(id).Валюта_Key),id,lines,rest.get(object)||[]);
    if (breakdown && !r.reason) {
      const receipts=new Map();
      for (const l of lines) {
        const kind=type(l.Recorder_Type);
        if (!payments.has(kind) || !money(l.Сумма)) continue;
        const key=kind+':'+ref(l.Recorder);
        const credit=receipts.get(key)||{cash:kind==='Document_ПриходныйКассовыйОрдер',amount:0,bankId:null};
        credit.amount+=(l.RecordType==='Expense'?1:-1)*money(l.Сумма);
        receipts.set(key,credit);
      }
      r.credits=[...receipts.values()];
      for(const [source,credit] of receipts){
        if(!credit.cash)documents.set(source,documents.has(source)?null:{credit,order:docs.get(id)});
      }
    }
  }
  if(breakdown)await identifyCredits(query,documents,bankIds);
  return result;
}

// Проверяем согласованность сумм в копейках и статуса. Допустимость
// закрытого заказа зависит от операции, её проверяет вызывающая сторона.
function validSettlement(p){
  if(!p||p.reason||typeof p.closed!=='boolean'||![p.total,p.paid,p.due].every(Number.isSafeInteger)||
     p.total<=0||p.paid<0||p.total-p.paid!==p.due)return false;
  return p.state===(p.paid===0?'unpaid':p.due===0?'paid':p.due>0?'partial':'extra');
}

module.exports={readPayments,validSettlement};
