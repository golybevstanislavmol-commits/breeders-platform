'use strict';

// A convenience for the isolated preview. No user lookup, session change
// or authorisation decision depends on the link.
const roles={
  breeder:['Заводчик','1'],owner:['Владелец питомца','2'],
  applicant:['Заявитель','3'],both:['Заводчик и владелец','4'],
  manager:['Менеджер','manager'],lead:['Главный менеджер','lead'],admin:['Администратор','5']
};
function hint(input){
  const m=typeof input==='string'&&/^([a-z]+)-([0-9]{6})$/.exec(input);
  if(!m||!Object.hasOwn(roles,m[1]))return null;
  const [label,code]=roles[m[1]];
  const login=code.length===1?'+7900'+m[2]+code:'ll.'+code+'.'+m[2];
  return {label,login};
}
module.exports={hint,roles};
