const {check}=require('./exchange');
const {ref,guid,variant}=require('./identity');
const {warehouse}=require('./orderRouting');
const {validDay}=require('../delivery/runs');
const {ADDR_FIELDS}=require('../checkout');
const {parse}=require('../../public/deskAddress');

const managerError='Проверьте привязку менеджера заказа 1С к действующему сотруднику.';

async function manager(db,o,prior,x){
 const current=variant(x.Менеджер_Key);
 check(current&&(!o.onec_manager_ref||ref(o.onec_manager_ref)===ref(prior.Менеджер_Key)),managerError);
 if(current===variant(prior.Менеджер_Key)){
  return {onec_manager_id:o.onec_manager_id,onec_manager_ref:o.onec_manager_ref,changes:[]};
 }
 // Смена менеджера документа не меняет автора или ответственного за клиента.
 check(guid(current),managerError);
 const {rows}=await db.query(`SELECT u.id,u.name,m.manager_ref,
   (SELECT name FROM users WHERE id=coalesce($2::integer,(SELECT uid FROM ut_managers WHERE manager_ref=$3))) AS previous
  FROM ut_managers m JOIN users u ON u.id=m.uid WHERE m.manager_ref=$1
   AND u.role IN ('manager','lead_manager') AND NOT u.is_admin AND NOT u.desk_guest FOR SHARE OF u,m`,
  [current,o.onec_manager_id,ref(prior.Менеджер_Key)]);
 check(rows.length===1&&rows[0].manager_ref===current,managerError);
 const next=rows[0];
 return {onec_manager_id:next.id,onec_manager_ref:current,
  changes:[{label:'Менеджер 1С',from:next.previous||'',to:next.name}]};
}

function delivery(o,prior,x){
 const old=o.details;
 if(old.method!=='courier')return {details:old,address:o.address};
 const day=typeof x.ДатаОтгрузки==='string'&&x.ДатаОтгрузки.slice(0,10);
 check(validDay(day)&&day>'0001-01-01','В 1С не задана дата доставки заказа.');
 const details={...old,date:day};
 if(day!==old.date)details.slot='';
 // В строке 1С может не быть подъезда, этажа или домофона из формы сайта.
 if(x.АдресДоставки===prior.АдресДоставки)return {details,address:o.address};
 const address=typeof x.АдресДоставки==='string'&&x.АдресДоставки.trim();
 check(address&&address.length<=300&&!/[\x00-\x1f]/.test(address)&&
  guid(x.ТочкаДоставки_Key)&&guid(x.ЗонаДоставки_Key),'Проверьте новый адрес и точку доставки в 1С.');
 const fields=parse(address);
 // Не подставляем поля прежнего адреса даже при частичном разборе нового.
 // В этом случае форма показывает полный адрес и предлагает уточнить поля.
 const addr=fields&&ADDR_FIELDS.every(([k,,max])=>fields[k].length<=max)?{...fields,note:'',label:''}:null;
 const orderWarehouse=warehouse(old);
 if(orderWarehouse)details.orderWarehouse=orderWarehouse;
 for(const key of ['geo','coords','coordinates','lat','lon','lng','latitude','longitude'])delete details[key];
 Object.assign(details,{address,addr,addr_label:'',addr_note:'',slot:'',
  delivery:{matched:false,zoneId:'',warehouse:'',route:'',price:old.delivery_price}});
 return {details,address};
}

async function incomingHeader(db,o,prior,x){
 return {...delivery(o,prior,x),...await manager(db,o,prior,x)};
}

module.exports={incomingHeader};
