'use strict';

document.addEventListener('change',event=>{
  const input=event.target;
  if(input.matches('.ks-form select[name=kennel]')&&input.value==='new')location.assign('/app/site/new');
  else if(input.matches('.ks-form select[name=kennel],form[action$="/status"] select[name=status]')&&input.value)input.form.requestSubmit();
});
document.addEventListener('submit',event=>{
  const text=event.submitter?.dataset.confirm||event.target.dataset.confirm;
  if(text&&!confirm(text))event.preventDefault();
});
document.addEventListener('click',async event=>{
  const box=event.target.closest('.link-box');
  if(!box)return;
  const input=box.querySelector('input');
  input.select();
  const button=event.target.closest('button');
  if(!button)return;
  try{
    await navigator.clipboard.writeText(input.value);
    button.textContent='Скопировано';
    setTimeout(()=>button.textContent='Копировать',1800);
  }catch{window.prompt('Скопируйте адрес сайта',input.value)}
});
