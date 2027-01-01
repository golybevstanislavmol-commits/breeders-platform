'use strict';
const {createHash}=require('node:crypto');
const {ref}=require('../src/onec/identity');
const roles=require('./roles.mts');

// Resolve permanent ownership by subject, never by phone. An explicit removal
// in the imported journal overrides the original desk order. Contact bans
// and temporary coverage are applied separately by each consumer.
const permanentManager="coalesce(a.manager,CASE WHEN l.subject IS NULL THEN d.manager ELSE l.manager END)";
const assignedSubjects=`WITH latest AS (
  SELECT DISTINCT ON(subject) subject,manager,result FROM public.analytics_actions
    WHERE subject=ANY($1::text[]) ORDER BY subject,id DESC
  ) SELECT s.subject,l.result,${permanentManager} AS manager
  FROM unnest($1::text[]) s(subject) LEFT JOIN latest l USING(subject)
  LEFT JOIN v2.client_assignments a USING(subject)
  LEFT JOIN v2.desk_clients d ON 'u'||d.id=s.subject`;

// Selection keys only. They never grant access to a client or order.
const staff=user=>user?{key:'u'+user.id,name:user.name||'Сотрудник № '+user.id}:null;
function current(index,session){
  const identity=session?.identity;
  if(!identity?.live||session.admin||identity.role!==session.role||!roles.manager(session.role))return null;
  return staff(index?.managers?.get(Number(identity.id)));
}

// This is a list filter, never an authorisation check. A preview account
// has no employee ID. Its own saved, revision-checked choice can filter orders.
function orderViewer(index,session,store){
  const mine=current(index,session);
  if(mine||!store||session.identity?.live||!roles.manager(session.role))return mine;
  const choice=require('./deskDefaults').read(store,session)?.manager;
  if(!choice)return null;
  const user=index?.managers?.get(Number(choice.split(':')[0]));
  return user?.ref&&Number.isInteger(user.revision)&&choice===user.id+':'+user.revision?staff(user):null;
}

function client(index,u){
  if(index?.owners===null)return {key:'unknown',name:'Нет данных'};
  // A guest linked by desk_contact_id shares the archive contact's assignment.
  // A coincident telephone, account name or order manager is never a link.
  const subject=u.contactId?'c'+u.contactId:u.subject||'u'+u.id;
  const owner=index?.owners?.get(subject);
  if(!owner)return null;
  if(owner.admin)return {key:'admin',name:'Администратор'};
  return staff(index.managers?.get(owner.id))||{key:'inactive',name:'Сотрудник недоступен'};
}

function order(index,e){
  const row=e.row?.order,doc=e.order,d=row?.details;
  const manager=ref(e.managerRef)||ref(row?.onec_manager_ref)||ref(d?.managerRef)||ref(doc?.managerRef);
  if(manager){
    // A saved 1C reference takes precedence over a possibly reassigned
    // local id. Keep unmapped identities distinct without exposing GUIDs.
    const linked=index?.byManagerRef?.get(manager);
    if(linked)return staff(linked);
    return {key:'r'+createHash('sha256').update(manager).digest('hex').slice(0,20),
      name:e.manager||'Менеджер 1С'};
  }
  const id=row?.onec_manager_id??d?.onec_manager_id??doc?.managerId;
  if(!Number.isSafeInteger(id)||id<1){
    // Until the desk has assigned a 1C manager, use only the verified buyer's
    // current owner to group shop orders. Never persist this as a 1C ID.
    const u=(e.pricing||e.origin==='v2'&&e.channel==='shop')&&e.uid&&index?.cards?.get(e.uid);
    const assigned=u&&client(index,u);
    return assigned?{...assigned,ownerOnly:true}:null;
  }
  return staff(index?.managers?.get(id))||{key:'u'+id,name:e.manager||'Сотрудник недоступен'};
}

module.exports={client,current,order,orderViewer,permanentManager,assignedSubjects};
