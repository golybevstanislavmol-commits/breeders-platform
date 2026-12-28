'use strict';

for(const form of document.querySelectorAll('.care-editor')){
  const out=form.querySelector('output');
  if(!out)continue;
  function preview(){
    const {date,lead,telegram,email}=form.elements;
    if(!telegram?.checked&&!email?.checked)return 'Только в календаре';
    const days=lead.valueAsNumber;
    if(!Number.isFinite(date.valueAsNumber))return 'Выберите дату события.';
    if(!Number.isInteger(days)||days<0||days>365)return 'Укажите от 0 до 365 дней.';
    // Date inputs represent midnight UTC. 10:00 Moscow is 07:00 UTC.
    const at=date.valueAsNumber-days*86400000+7*3600000;
    if(at<=Date.now())return 'Время напоминания прошло. Выберите новую дату или сохраните событие без напоминания.';
    const day=new Date(at).toISOString().slice(0,10).split('-').reverse().join('.');
    const channels=telegram?.checked?(email?.checked?'Telegram и электронная почта':'Telegram'):'Электронная почта';
    return day+' в 10:00 МСК · '+channels;
  }
  const update=()=>{out.textContent=preview();};
  form.addEventListener('input',update);
  update();
}
