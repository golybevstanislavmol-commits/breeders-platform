// point — исходный ключ обмена с 1С. Смена адреса или расписания его не меняет.
// Для новых складов используем те же ключи, что у складских остатков.
const { stores } = require('./cities');
const warehouseLabel = require('./warehouseLabel');

function blank(point) {
  return { point, city:warehouseLabel(point), address:'', hours:'', note:'', enabled:false };
}

// В прежних настройках пункт был строкой «город, адрес · часы». Распознаём
// только явный город в начале. Сохраняем также нестандартные и вторые пункты.
function legacy(cfg) {
  const rows=stores.map(blank);
  for (const point of new Set(cfg.pickup_points)) {
    let prefix;
    const index=stores.findIndex(key=>{
      prefix=[key,warehouseLabel(key)].find(name=>
        point.slice(0,name.length).toLowerCase()===name.toLowerCase() &&
        /^(?:$| *[,:·–—-])/.test(point.slice(name.length)));
      return !!prefix;
    });
    if (index===-1) {
      rows.push({...blank(point),enabled:!!cfg.pickup,legacy:true});
      continue;
    }
    const [address,...hours]=point.slice(prefix.length).replace(/^\s*[,:–—-]\s*/,'').split('·');
    const row={...blank(stores[index]),point,address:address.trim(),hours:hours.join('·').trim(),enabled:!!cfg.pickup,legacy:true};
    if (rows[index].legacy) rows.push(row);
    else rows[index]=row;
  }
  return rows;
}

function configure(cfg) {
  const stored=Array.isArray(cfg.pickup_locations);
  const rows=stored?cfg.pickup_locations:legacy(cfg);
  // Сохраняем порядок старой формы до первого редактирования.
  const allowed=rows.filter(r=>r.enabled && (r.address || r.legacy)).map(r=>r.point);
  cfg.pickup_locations=rows;
  cfg.pickup_points=stored?allowed:[...new Set(cfg.pickup_points.filter(p=>allowed.includes(p)))];
  cfg.pickup=cfg.pickup_points.length>0;
}

function locations(cfg) {
  return cfg.pickup_points.map(point=>{
    const row=cfg.pickup_locations?.find(r=>r.enabled && r.point===point) || blank(point);
    const {city,address,hours,note}=row;
    return {point,city,address,hours,note};
  });
}

function describe(details) {
  if (details?.method!=='pickup') return '';
  const row=details.pickup_location;
  if (!row) return warehouseLabel(details.point) || '';
  return [[row.city,row.address].filter(Boolean).join(', '),row.hours].filter(Boolean).join(' · ');
}

const limits={address:200,hours:120,note:300};
function fromForm(cfg,b) {
  const errors=[];
  const rows=cfg.pickup_locations.map((old,i)=>{
    const row={...old,enabled:b['pickup_enabled_'+i]==='1'};
    for (const [k,max] of Object.entries(limits)) {
      const field=b['pickup_'+k+'_'+i];
      if (field==null) continue;
      if (typeof field!=='string' || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(field) || field.trim().length>max) {
        errors.push(row.city+' — проверьте длину и формат полей.');
        continue;
      }
      row[k]=field.trim().replace(/\s+/g,' ');
    }
    // Не отключаем ранее опубликованный пункт без адреса при изменении тарифов.
    if (row.address || !row.enabled) delete row.legacy;
    if (row.enabled && !row.address && !(old.enabled && old.legacy && !old.address)) {
      errors.push(row.city+' — укажите адрес склада или выключите выдачу.');
    }
    return row;
  });
  const points=rows.filter(r=>r.enabled).map(r=>r.point);
  if (!b.courier && !points.length) errors.push('Включите курьера или хотя бы один склад самовывоза.');
  if (new Set(points).size!==points.length) errors.push('Для одного склада включено несколько одинаковых пунктов.');
  return {errors:[...new Set(errors)],values:{pickup_locations:rows,pickup_points:points,pickup:points.length>0}};
}

module.exports={configure,locations,describe,fromForm,limits};
