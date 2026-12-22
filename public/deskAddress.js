(function () {
  'use strict';
  const streetType=/(?:^|\s)(?:ул(?:ица)?|пр-кт|просп(?:ект)?|пр-т|переулок|пер|пр-д|проезд|бульвар|б-р|набережная|наб|шоссе|ш|линия|площадь|пл|аллея|тупик)\.?(?:\s|$)/iu;
  const territory=/^(?:тер(?:ритория)?\.?\s+)?(?:ТСН|СНТ|ДНТ|ДНП|ГСК|КП|микрорайон|мкр)\.?\s+/iu;
  const house=/^(?:(?:дом|д)\.?\s*|№\s*)?\d+[а-яёa-z]?(?:[/-]\d+[а-яёa-z]?)?(?:\s*(?:к(?:орп(?:ус)?)?|стр(?:оение)?|лит(?:ера)?)\.?\s*(?:\d+[а-яёa-z]?|[а-яёa-z]))*$/iu;
  const details=[['flat',/^(?:кв(?:артира)?|офис|оф)\.?\s*№?\s*(\d[\wа-яё/-]*)$/iu],
    ['entrance',/^(?:подъезд|под)\.?\s*№?\s*(\d+[а-яё]?)$/iu],
    ['floor',/^(?:этаж|эт)\.?\s*(-?\d+)$/iu],['intercom',/^домофон\s*[:№]?\s*(.+)$/iu]];
  function parse(raw) {
    const parts=raw.trim().replace(/\s+/g,' ').split(/\s*[,;]\s*/).filter(Boolean);
    if (/^\d{6}$/.test(parts[0])) parts.shift();
    if (parts[0]?.toLowerCase()==='россия') parts.shift();
    const result={flat:'',entrance:'',floor:'',intercom:''};
    const base=[];
    for (const part of parts) {
      const field=details.find(([,pattern])=>pattern.test(part));
      if (!field) base.push(part);
      else {
        if(result[field[0]]) return null;
        result[field[0]]=field[1].exec(part)[1];
      }
    }
    if (base.length<2) return null;
    let index=base.findIndex((s,i)=>i>0 && (streetType.test(s)||house.test(s)));
    if(index<0) index=base.length-1;
    if(index>1 && territory.test(base[index-1]) &&
        !/(?:область|край|район|округ|обл\.)$/iu.test(base[index-2])) index--;
    // В строке «Москва, Тверская, 5» название улицы может быть без «ул.».
    if (index>1 && house.test(base[index]) && !territory.test(base[index-1]) &&
        !/^(?:г|город|деревня|дер|д|пос[её]лок|пос|п|село|с|хутор|ст-ца)\.?\s+/iu.test(base[index-1]) &&
        !/(?:область|край|район|округ|обл\.)$/iu.test(base[index-2])) index--;
    const city=base.slice(0,index).join(', '),street=base.slice(index).join(', ');
    if (!city || !street || streetType.test(base[0]) || house.test(base[0]) ||
        !base.slice(index).some(s=>house.test(s)||/(?:^|\s)(?:д(?:ом)?\.?\s*)?\d+[а-яёa-z]?(?:[к/-]\d+)?$/iu.test(s)))
      return null;
    return {city,street,...result};
  }

  function bind(form,addressFields,refresh) {
    const input=form.querySelector('#df-full-address');
    if(!input) return;
    const note=form.querySelector('#df-address-result');
    const field=k=>form.elements.namedItem(k);
    function apply(){
      const row=parse(input.value.trim());
      if (!row||Object.entries(row).some(([k,v])=>v.length>field(k).maxLength)) {
        note.textContent='Проверьте населённый пункт, улицу и дом. Разделите части адреса запятыми.';
        input.focus();
        return;
      }
      for(const [k,v] of Object.entries(row))field(k).value=v;
      field('addr_note').value='';
      addressFields?.load(row.city,row.street);
      input.value='';
      input.setCustomValidity('');
      note.textContent='Проверьте адрес — '+row.city+', '+row.street;
      field('street').dispatchEvent(new Event('change',{bubbles:true}));
      refresh();
    }
    input.addEventListener('input',()=>{
      input.setCustomValidity(input.value.trim()?'Нажмите «Разобрать» или очистите строку.':'');
      note.textContent='';
    });
    input.addEventListener('keydown',e=>{
      if(e.key==='Enter'){e.preventDefault();apply()}
    });
    form.addEventListener('input',e=>{
      if (['city','street'].includes(e.target.name)) note.textContent='';
    });
    form.querySelector('#df-parse-address').addEventListener('click',apply);
  }
  if(typeof module!=='undefined')module.exports={parse,bind};
  else window.deskAddress=bind;
})();
