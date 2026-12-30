'use strict';
(()=>{
  const form=document.querySelector('#fa-form');
  if(!form)return;
  const list=form.querySelector('ul');
  const rows=Array.from(list.children);
  const search=form.querySelector('[type=search]');
  const scope=form.querySelector('select');
  const captions=Array.from(scope.options,opt=>opt.textContent);
  const save=form.querySelector('[value=save]');
  const status=form.querySelector('.fa-actions [role=status]');
  const saved=document.querySelector('.fa-success');
  const normalize=value=>value.trim().toLowerCase().replaceAll('ё','е');
  const data=new Map(rows.map(row=>[row,{
    name:normalize(row.querySelector('h2').textContent),
    position:row.querySelector('[type=number]'),
    buttons:row.querySelectorAll('[data-move]'),
    fields:Object.fromEntries(Array.from(row.querySelectorAll('[data-field]'),input=>[input.dataset.field,input]))
  }]));
  function state(row){
    const {enabled,detail,highlight}=data.get(row).fields;
    return {key:row.dataset.key,enabled:enabled.checked,detail:detail.checked,highlight:highlight.checked};
  }
  function visibility(row){
    const {enabled,detail,highlight}=data.get(row).fields;
    const hidden=!enabled.checked&&!detail.checked;
    highlight.disabled=hidden;
    if(hidden)highlight.checked=false;
    highlight.parentElement.title=hidden?'Сначала включите показ характеристики':'Выделить';
    row.classList.toggle('fa-marked',highlight.checked);
    row.classList.toggle('fa-hidden',hidden);
  }
  function reorder(){
    rows.forEach((row,index)=>{
      const {position,buttons}=data.get(row);
      position.value=index+1;
      buttons[0].disabled=index===0;
      buttons[1].disabled=index+1===rows.length;
    });
  }
  function filter(){
    const words=normalize(search.value).split(/\s+/);
    const count={all:0,enabled:0,detail:0,highlight:0,hidden:0};
    let shown=0;
    for(const row of rows){
      const {name,fields}=data.get(row);
      const match=words.every(word=>name.includes(word));
      const flags={all:true,enabled:fields.enabled.checked,detail:fields.detail.checked,
        highlight:fields.highlight.checked,hidden:row.classList.contains('fa-hidden')};
      row.hidden=!match||!flags[scope.value];
      if(!row.hidden)shown++;
      if(match)for(const key of Object.keys(flags))if(flags[key])count[key]++;
    }
    Array.from(scope.options).forEach((opt,i)=>opt.textContent=captions[i]+' · '+count[opt.value]);
    form.querySelector('.fa-empty').hidden=shown>0;
  }

  rows.forEach(visibility);
  const snapshot=()=>JSON.stringify(rows.map(state));
  const initial=snapshot();
  function dirty(changed){
    save.disabled=!changed;
    if(saved)saved.hidden=!save.disabled;
    status.textContent=save.disabled?'':'Есть изменения';
  }
  function update(){
    const current=snapshot();
    form.elements.rows.value=current;
    dirty(current!==initial);
    filter();
  }
  function move(row,target){
    const from=rows.indexOf(row);
    const to=Number.isInteger(target)&&target>=0&&target<rows.length?target:from;
    if(from===to){data.get(row).position.value=from+1;dirty(snapshot()!==initial);return}
    rows.splice(from,1);
    rows.splice(to,0,row);
    const active=row.contains(document.activeElement)?document.activeElement:null;
    list.insertBefore(row,rows[to+1]||null);
    reorder();
    update();
    if(active&&!active.disabled)active.focus({preventScroll:true});
    row.scrollIntoView({block:'nearest'});
  }
  search.addEventListener('input',filter);
  scope.addEventListener('change',filter);
  form.querySelector('[data-all]').addEventListener('click',()=>{
    search.value='';
    scope.value='all';
    filter();
    search.focus();
  });
  list.addEventListener('click',event=>{
    const button=event.target.closest('[data-move]');
    if(!button)return;
    const row=button.closest('li');
    move(row,rows.indexOf(row)+Number(button.dataset.move));
  });
  // Keep Save available while typing a multi-digit position. Commit the
  // move only on blur, so the first digit never moves a field mid-edit.
  list.addEventListener('input',event=>{
    const input=event.target;
    if(input.type!=='number')return;
    dirty((input.validity.valid&&input.valueAsNumber!==rows.indexOf(input.closest('li'))+1)||snapshot()!==initial);
  });
  list.addEventListener('change',event=>{
    const input=event.target;
    const row=input.closest('li');
    if(input.type==='number')move(row,input.valueAsNumber-1);
    if(input.type==='checkbox'){visibility(row);update()}
  });
  // Enter in the search box or a position field must never reset the catalog.
  form.addEventListener('keydown',event=>{
    if(event.key==='Enter'&&['search','number'].includes(event.target.type)){
      event.preventDefault();
      event.target.blur();
    }
  });
  function warn(event){
    if(save.disabled)return;
    event.preventDefault();
    event.returnValue=true;
  }
  form.addEventListener('submit',event=>{
    const action=event.submitter?.value;
    if(!action||action==='reset'&&!window.confirm('Вернуть исходный порядок и видимость характеристик? Сохранённые настройки и текущие изменения будут заменены.')){
      event.preventDefault();
      return;
    }
    // Some touch browsers submit before the number field loses focus.
    if(action==='save'){
      const edited=rows.find((row,i)=>data.get(row).position.valueAsNumber!==i+1);
      if(edited)move(edited,data.get(edited).position.valueAsNumber-1);
    }
    form.elements.rows.value=snapshot();
    window.removeEventListener('beforeunload',warn);
  });
  update();
  window.addEventListener('beforeunload',warn);
  form.querySelector('fieldset').disabled=false;
})();
