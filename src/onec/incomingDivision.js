const {variant,zero,ref}=require('./identity');
const {condition}=require('./audit');

const message='Проверьте подразделение заказа в 1С.';

async function resolve(prior,x,query){
 const {check}=require('./exchange');
 check(prior&&x&&typeof prior==='object'&&typeof x==='object',message);
 const before=variant(prior.Подразделение_Key),id=variant(x.Подразделение_Key);
 check(before&&id,message);
 if(before===id)return null;
 check(id!==zero&&typeof query==='function',message);

 // Подразделение документа может отличаться от подсказки для склада.
 // При изменении проверяем именно эту ссылку, без чтения всего справочника.
 let rows;
 try{
  rows=await query('Catalog_СтруктураПредприятия',['*'],
   'DeletionMark eq false and '+condition([id],'Ref_Key'),2,'',0,true);
 }catch{
  check(false,'Не удалось проверить подразделение заказа в 1С.');
 }
 const unit=Array.isArray(rows)&&rows.length===1&&rows[0];
 const name=typeof unit?.Description==='string'&&unit.Description.trim();
 check(name&&ref(unit.Ref_Key)===id&&unit.DeletionMark===false&&(!Object.hasOwn(unit,'IsFolder')||unit.IsFolder===false),message);
 return {id,name};
}

module.exports={resolve};
