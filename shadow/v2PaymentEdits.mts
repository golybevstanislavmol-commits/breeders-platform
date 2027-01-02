import type {Db, Order, OrderLine} from './v2Types.cts';
import type {Revision} from './v2Onec.cts';

type Author={id:number;name:string;role:'admin'|'lead'|'manager';acting:boolean};
export type Changes={
  inspectRevision(db:Db,order:Order):Promise<Revision>;
  applyRevision(db:Db,order:Order,revision:Revision,author?:Author):Promise<Order>;
  editRevision(db:Db,order:Order,edited:Order,guard:()=>Promise<void>):Promise<void>;
};
export type Intent={
  stage:'queued'|'sending'|'sent'|'review'|'rejected';
  before:string;author:Author;items:OrderLine[];goods:number;total:number;code?:string;
};

const problems:Record<string,string>={
  ONEC_EDIT_PICKING:'Изменения не внесены. Склад уже начал сборку. Для правки склад должен распровести расходные ордера.',
  ONEC_EDIT_WAREHOUSE:'Изменения не внесены. Склад уже принял заказ в работу или не подтвердил возможность правки.',
  ONEC_EDIT_VERSION:'Изменения не внесены. Проверьте текущую версию заказа и счёта в 1С.',
  ONEC_EDIT_INVALID:'Изменения не внесены. Уточните состав и условия заказа в 1С.',
  ONEC_EDIT_GUARD:'Изменения не внесены. Состояние заказа изменилось.'
};
export function editStatus(request:Intent|null|undefined,online=true) {
  if(!request)return;
  if(request.stage==='rejected')return problems[request.code??'']||'Изменения не внесены.';
  if(request.stage==='review')return '1С не подтвердила правку. Проверьте документы в 1С. Повторная отправка остановлена.';
  if(request.stage==='sent')return 'Правка передана в 1С. Ждём подтверждения заказа и счёта.';
  if(!online)return 'Передаём новый состав в 1С. До подтверждения показан прежний заказ.';
  return 'Передаём новый состав в 1С. Пока показан прежний заказ, оплата приостановлена.';
}
export function matchesIntent(intent:Intent,revision:Revision){
  const key=(item:OrderLine)=>(item.packKey??'').toLowerCase().replace('/00000000-0000-0000-0000-000000000000/','//');
  const amounts=(items:OrderLine[])=>JSON.stringify([...items].sort((a,b)=>a.id-b.id).map(i=>[i.id,key(i),i.qty,i.unit]));
  return revision.changed&&intent.total===revision.total&&intent.goods===revision.goods&&
    amounts(intent.items)===amounts(revision.items);
}

// A durable write-ahead marker is committed before the first HTTP write.
// On a lost reply a later worker is allowed to read back, never to replay.
export async function sendEdit(db:Db,o:Order,edit:Intent,changes:Changes){
  if(edit.before!==o.request_hash||edit.stage!=='queued')return;
  const online=o.details.payment==='online';
  const args=[o.id,o.request_hash,online?'bank':'onec'];
  const valid=`q.order_id=$1 AND q.target=$3 AND q.revision_due_at IS NOT NULL
      AND q.edit_request->>'before'=$2 AND o.id=q.order_id AND o.request_hash=$2
      AND o.status IN ('new','confirmed','warehouse','to_ship','prepared')
      AND EXISTS(SELECT FROM v2.queue u WHERE u.order_id=o.id AND u.target='onec' AND u.state='done' AND (u.warehouse_clear OR q.edit_request->>'stage'='sending'))
      AND (o.details->>'payment'='online')=($3='bank')
      AND ($3='bank' OR NOT EXISTS(SELECT FROM v2.queue b WHERE b.order_id=o.id AND b.target='bank'))`;
  const started=await db.query(`UPDATE v2.queue q SET edit_request=edit_request||'{"stage":"sending"}'::jsonb
    FROM v2.orders o WHERE ${valid} AND q.edit_request->>'stage'='queued' RETURNING q.order_id`,args);
  if(!started.rows.length){
    await db.query(`UPDATE v2.queue SET edit_request=edit_request||'{"stage":"rejected","code":"ONEC_EDIT_WAREHOUSE"}'::jsonb,
      revision_due_at=NULL WHERE order_id=$1 AND target=$3 AND edit_request->>'before'=$2
      AND edit_request->>'stage'='queued'`,args);
    return;
  }
  const guard=async()=>{
    if(!(await db.query(`SELECT 1 FROM v2.queue q,v2.orders o WHERE ${valid}
      AND q.edit_request->>'stage'='sending'`,args)).rows.length)throw Error('ONEC_EDIT_GUARD');
  };
  const desired={...o,items:edit.items,goods_cents:edit.goods,total_cents:edit.total};
  let result:Pick<Intent,'stage'|'code'>;
  try {
    await changes.editRevision(db,o,desired,guard);
    result={stage:'sent'};
  }catch(error){
    const code=error instanceof Error?error.message:'';
    result=Object.hasOwn(problems,code)?{stage:'rejected',code}:{stage:'review'};
  }
  await db.query(`UPDATE v2.queue SET edit_request=edit_request||$4::jsonb,
      revision_due_at=CASE WHEN $5 THEN NULL ELSE clock_timestamp() END
    WHERE order_id=$1 AND target=$3 AND edit_request->>'before'=$2 AND edit_request->>'stage'='sending'`,
    [...args,result,result.stage==='rejected']);
}
