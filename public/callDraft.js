'use strict';
(() => {
  const form=document.querySelector('[data-call-draft]');
  if(!form)return;
  const first=form.querySelector('[data-position]');
  const add=form.querySelector('[data-more]');
  add.hidden=false;
  add.addEventListener('click',()=>{
    const row=first.cloneNode(true);
    row.querySelector('select').value='';
    row.querySelector('input').value=1;
    const remove=document.createElement('button');
    remove.type='button';
    remove.className='link';
    remove.textContent='Убрать товар';
    remove.addEventListener('click',()=>{row.remove();add.hidden=false;});
    row.append(remove);
    add.before(row);
    row.querySelector('select').focus();
    add.hidden=form.querySelectorAll('[data-position]').length>=200;
  });
})();
