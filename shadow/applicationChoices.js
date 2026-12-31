'use strict';

// Keep the existing text format for submissions, SMS confirmation and corrections.
// A city can contain a region. Only a list of breeds is split at commas.
function applicationFields(){
  const limit=1000;
  const key=value=>value.toLowerCase().replaceAll('ё','е').replace(/[\s.'’‑–-]+/g,'');
  const compact=value=>value.trim().replace(/ +/g,' ');
  const shortText=value=>typeof value==='string'&&value.length<=80&&/^[\p{L}][\p{L} '’.,‑–-]+$/u.test(value.trim())?compact(value):'';
  function breeds(value){
    if(typeof value!=='string'||value.length>limit)return '';
    const names=new Map();
    for(const part of value.split(/[,;]/)){
      const name=compact(part);
      if(!name)continue;
      if(name.length>80||!/^\p{L}[\p{L} '’.()‑–-]+$/u.test(name))return '';
      if(!names.has(key(name)))names.set(key(name),name);
    }
    const result=[...names.values()].join(', ');
    return result.length<=limit?result:'';
  }
  function index(entries,type){
    return entries.map(entry=>{
      const [name,...aliases]=Array.isArray(entry)?entry:[entry];
      return {name,type,keys:[name,...aliases].map(key)};
    });
  }
  function suggest(entries,query,type,chosen=[]){
    const q=key(query),skip=new Set(chosen.map(key)),buckets=[[],[],[],[]];
    for(const item of entries){
      if(item.type&&type&&type!=='both'&&item.type!==type)continue;
      const {keys}=item;
      if(skip.has(keys[0]))continue;
      const rank=!q||keys.includes(q)?0:keys[0].startsWith(q)?1:
        keys.some(k=>k.startsWith(q))?2:keys.some(k=>k.includes(q))?3:-1;
      if(rank>=0)buckets[rank].push(item);
    }
    return buckets.flat().slice(0,8);
  }
  return {limit,key,shortText,breeds,index,suggest};
}

function enhance(fields,cities,breeds){
  const city=document.querySelector('.cab-application input[name="city"]');
  if(!city)return;
  const form=city.form;
  const pet=()=>form.elements.pet.value;
  function picker(input,entries,multiple){
    const list=document.createElement('ul');
    list.className='cab-options';
    list.id=input.name+'-options';
    list.hidden=true;
    list.setAttribute('role','listbox');
    list.setAttribute('aria-labelledby',input.labels[0].id);
    input.after(list);
    input.setAttribute('role','combobox');
    input.setAttribute('aria-controls',list.id);
    input.setAttribute('aria-autocomplete','list');
    input.setAttribute('aria-expanded','false');
    let matches=[],active=-1;
    const initial=multiple?fields.breeds(input.value):'';
    const chosen=initial?initial.split(', '):[];
    const chips=document.createElement('div');
    const combined=()=>fields.breeds([...chosen,input.value.trim()].filter(Boolean).join(', '));
    function validate(){
      if(!multiple)return;
      input.required=!chosen.length;
      input.setCustomValidity(combined()?'':'Укажите породы через запятую. От 2 до 80 символов в названии, до '+fields.limit+' во всём списке.');
    }
    function renderChips(){
      chips.replaceChildren();
      for(const [i,name] of chosen.entries()){
        const button=document.createElement('button');
        button.type='button';
        button.textContent=name;
        button.setAttribute('aria-label','Удалить породу '+name);
        button.addEventListener('click',()=>{
          chosen.splice(i,1);
          renderChips();
          (chips.children[i]||input).focus();
        });
        chips.append(button);
      }
      validate();
    }
    function close(){
      active=-1;
      list.hidden=true;
      input.setAttribute('aria-expanded','false');
      input.removeAttribute('aria-activedescendant');
    }
    function show(){
      close();
      const value=input.value.trim();
      matches=fields.suggest(entries,value,pet(),chosen);
      if(multiple&&value&&fields.breeds(value)&&combined()&&
        !chosen.some(n=>fields.key(n)===fields.key(value))&&!matches.some(m=>m.keys[0]===fields.key(value))){
        matches.push({name:value,custom:true});
      }
      if(!matches.length)return;
      list.replaceChildren();
      matches.forEach(({name,type,custom},i)=>{
        const option=document.createElement('li');
        option.id=list.id+'-'+i;
        option.setAttribute('role','option');
        option.setAttribute('aria-selected','false');
        option.textContent=custom?'Добавить «'+name+'»':name;
        if(custom)option.className='cab-custom';
        if(type&&(!pet()||pet()==='both')){
          const kind=document.createElement('small');
          kind.textContent=type==='cat'?'Кошки':'Собаки';
          option.append(kind);
        }
        list.append(option);
      });
      list.hidden=false;
      list.scrollTop=0;
      input.setAttribute('aria-expanded','true');
    }
    function select(name){
      close();
      input.value=name;
      if(multiple){
        const all=combined();
        if(!all){validate();input.reportValidity();return}
        chosen.splice(0,chosen.length,...all.split(', '));
        input.value='';
        renderChips();
      }
      input.focus({preventScroll:true});
    }
    if(multiple){
      chips.className='cab-breeds';
      chips.setAttribute('aria-live','polite');
      input.before(chips);
      input.value='';
      input.placeholder='Начните вводить породу';
      input.removeAttribute('minlength');
      renderChips();
      // Include the last typed breed even if the user goes straight to submit.
      form.addEventListener('formdata',e=>e.formData.set(input.name,combined()));
    }
    input.addEventListener('input',e=>{
      if(e.isComposing)return;
      if(multiple&&/[,;]/.test(input.value)&&combined())return select(input.value);
      validate();
      show();
    });
    input.addEventListener('focus',show);
    input.addEventListener('click',()=>{if(list.hidden)show()});
    input.addEventListener('blur',close);
    list.addEventListener('mousedown',e=>e.preventDefault());
    list.addEventListener('click',e=>{
      const option=e.target.closest('[role="option"]');
      if(option)select(matches[Array.from(list.children).indexOf(option)].name);
    });
    input.addEventListener('keydown',e=>{
      if(e.isComposing)return;
      if(e.key==='Escape'){close();return}
      if(e.key==='Enter'){
        e.preventDefault();
        if(!list.hidden&&active>=0)select(matches[active].name);
        else if(multiple&&input.value.trim())select(input.value);
        else close();
        return;
      }
      if(e.key!=='ArrowDown'&&e.key!=='ArrowUp')return;
      e.preventDefault();
      if(list.hidden)show();
      if(list.hidden)return;
      if(active>=0)list.children[active].setAttribute('aria-selected','false');
      active=e.key==='ArrowDown'?(active+1)%matches.length:active<=0?matches.length-1:active-1;
      const item=list.children[active];
      item.setAttribute('aria-selected','true');
      input.setAttribute('aria-activedescendant',item.id);
      item.scrollIntoView({block:'nearest'});
    });
  }
  picker(city,fields.index(cities),false);
  picker(form.elements.breeds,[...fields.index(breeds.cat,'cat'),...fields.index(breeds.dog,'dog')],true);
}

function asset(){
  const cities=require('./applicationCities'),breeds=require('./applicationBreeds');
  const credits='// Города России, HFLabs / DaData, https://github.com/hflabs/city (11.10.2021).\n'+
    '// Названия актуализированы, добавлены города и регионы. CC BY-SA 4.0 https://creativecommons.org/licenses/by-sa/4.0/\n';
  return Buffer.from(credits+'('+enhance+') (('+applicationFields+')(),'+JSON.stringify(cities)+','+JSON.stringify(breeds)+');');
}
module.exports={...applicationFields(),asset};
