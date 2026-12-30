'use strict';

// Only public structured characteristics can become filters. Labels and
// values live in this snapshot; query strings and preferences use stable IDs.
const {createHash}=require('node:crypto');
const C=require('../src/catalog');
const {features}=require('./catalogView');

const clean=s=>s.normalize('NFC').trim().replace(/\s+/gu,' ');
const normalized=s=>clean(s).toLowerCase().replaceAll('ё','е');
const token=s=>createHash('sha256').update(s).digest('hex').slice(0,16);
const builtin=new Map(C.FILTER_KEYS.map(key=>[normalized(C.FILTERS[key].label),key]));
// Keep the two legacy search dimensions (dry/wet, cat/dog) separate from
// the actual XML tree. The latter can contain several animals per package.
const types={
  dept:'Категория',pet:'Животное',section:'Раздел ветаптеки',purpose:'Назначение',
  feed:'Тип корма',size:'Размер',grade:'Класс',special:'Особенности состава',
  ind:'Показания',country:'Страна производитель',rx:'Отпуск по рецепту',
  volume:'Объём',mass:'Вес',dims:'Размер пелёнки',pack:'Фасовка',brand:'Бренд',
  age:'Возраст',taste:'Вкус'
};
const captions={dims:'Размер пелёнки или коврика',country:'Страна производства',pet:'Для кого',size:'Размер породы'};
const choices={
  pet:new Map(Object.entries({'Для кошек':'Кошки','Для собак':'Собаки','Для грызунов':'Грызуны',
    'Для хорьков':'Хорьки','Для лошадей':'Лошади','Для птиц':'Птицы',
    'Для сельскохозяйственных животных':'Сельхозживотные','Для людей':'Люди'})),
  dept:new Map([['Нераспределенное','Прочие товары']]),
  rx:new Map([['Нет','Без рецепта'],['Да','По рецепту']])
};
const layout=new Map([
  ['Корма','feed taste age brand pack purpose special grade ind size country'],
  ['Лакомства','taste age brand pack purpose size special ind grade country'],
  ['Наполнители','volume mass special brand age grade country'],
  ['Ветаптека','section purpose rx ind brand age size pack country'],
  ['Средства по уходу','purpose brand pack age country'],
  ['Кормовые добавки','ind purpose brand age size pack country'],
  ['Туалеты и принадлежности','dims pack brand country size'],
  ['Нераспределенное','brand purpose pack country age size ind rx']
]);
const general='brand purpose country pack';
const displayOrder=['pet','dept',...new Set([general,...layout.values()].join(' ').split(' '))];
const fixed={dept:[...layout.keys()],pet:[...choices.pet.keys()],rx:['Нет','Да','Не указано'],feed:['Сухой','Влажный']};
const kinds=new Map(Object.entries(types).map(([kind,name])=>[featureKey(name),kind]));
const departmentKey=featureKey(types.dept),petKey=featureKey(types.pet);
const supplied=new Set([...Object.values(types).map(normalized),...builtin.keys()]);
function featureKey(label){
  const name=normalized(label);
  return builtin.get(name)||'fx_'+token(name);
}

function publicFeatures(p){
  const xml=p.xmlCatalog;
  // The feed contains one <param> per value. The shared age and taste
  // parsers expect one entry per label, so consolidate only public fields.
  // Preserve unrelated, locally configured attributes (e.g. ingredients).
  // Never fill an absent XML prescription flag from an older import.
  const custom=xml?features(p).filter(([name])=>typeof name==='string'&&!supplied.has(normalized(name))):[];
  const cleanPairs=features(xml||p).concat(custom).filter(([name,value])=>
    typeof name==='string'&&typeof value==='string').map(([name,value])=>{
      const key=builtin.get(normalized(name));
      return [key?C.FILTERS[key].label:clean(name),clean(value)];
    });
  if(!xml)return cleanPairs;
  const grouped=new Map();
  for(const [name,value] of cleanPairs){
    if(!grouped.has(name))grouped.set(name,new Set());
    grouped.get(name).add(value);
  }
  return Array.from(grouped,([name,values])=>[name,[...values].join(', ')]);
}

const deptFallback=new Map([['dry','Корма'],['wet','Корма'],['litter','Наполнители'],
  ['supplements','Кормовые добавки'],['treats','Лакомства']]);
function enrich(p,base){
  const xml=p.xmlCatalog;
  const byName=new Map(p.features);
  const dept=xml?.department||deptFallback.get(base.category)||'Нераспределенное';
  const fields=[[types.dept,dept]];
  for(const kind of ['section','volume','mass','dims'])if(xml?.[kind])fields.push([types[kind],xml[kind]]);
  const pet=byName.get(types.pet);
  if(pet){
    const animals=split(pet);
    base.pets=[];
    if(animals.includes('Для кошек'))base.pets.push('cat');
    if(animals.includes('Для собак'))base.pets.push('dog');
    base.pet=base.pets[0]||null;
  }else if(!xml&&C.PETS[base.pet]){
    fields.push([types.pet,base.pet==='cat'?'Для кошек':'Для собак']);
  }else if(xml){
    base.pet=null;
  }
  if(xml&&!byName.has(types.age))base.ages=[];
  if(dept==='Ветаптека'&&!byName.has(types.rx))fields.push([types.rx,'Не указано']);
  // A few litters are not yet filed by the supplier. Preserve their original
  // department, but do not lose literal matches in a parsed litter query.
  if(dept==='Наполнители'||dept==='Нераспределенное'&&/наполнител/iu.test(p.name))base.category='litter';
  if(dept==='Корма'){
    const type=byName.get(types.feed);
    if(type==='Сухой'||type==='Влажный')base.category=type==='Сухой'?'dry':'wet';
  }
  if(dept==='Лакомства')base.category='treats';
  if(dept==='Кормовые добавки')base.category='supplements';
  return fields;
}

function stats(label){
  return {label,products:new Set(),values:new Map(),canDetail:false};
}
// Imports join repeated XML fields with commas. Keep decimal commas intact.
const split=value=>value.split(/;|(?<!\d),|,(?!\d)/u).map(v=>v.trim()).filter(Boolean);

function create(docs,visible,config){
  const xml=docs.some((p,i)=>i<visible&&p.xmlCatalog?.department);
  const details=new Map();
  const info=new Map(C.FILTER_KEYS.map(key=>[key,stats(C.FILTERS[key].label)]));
  const dynamic=new Map(),labels=new Map(),standard=new Map();
  function collect(p,published){
    const id=p.variant_group>0?'g'+p.variant_group:'p'+p.id;
    const base=C.facetsOf(p);
    const derived=xml?enrich(p,base):[];
    standard.set(p.id,base);
    if(published&&p.xmlCatalog)details.set(p.id,p.features);
    if(published){
      for(const [key,def] of Object.entries(C.FILTERS)){
        const field=info.get(key);
        for(const value of def.of(base))if(value){
          field.products.add(id);
          field.values.set(value,def.name?.(value)||value);
        }
      }
    }
    for(const [label,raw] of derived.concat(p.features)){
      if(!labels.has(label))labels.set(label,featureKey(label));
      const key=labels.get(label);
      if(published&&!info.has(key)){
        info.set(key,stats(label));
        dynamic.set(key,{byId:new Map(),tokens:new Map(),names:new Map()});
      }
      const field=info.get(key);
      if(!field)continue;
      if(published&&!derived.some(([k])=>k===label))field.canDetail=true;
      const facet=dynamic.get(key);
      if(!facet)continue;
      if(published)field.products.add(id);
      // Keep prose as a whole. One lengthy value must not make the
      // entire characteristic disappear from the administrator's choices.
      const parts=raw.length>240?[raw]:split(raw);
      let options=facet.byId.get(p.id);
      for(const value of parts){
        // One size choice for "60 × 90" and "60 × 90 см". Keep the
        // existing IDs of explicit measurements, even across feed updates.
        const norm=normalized(label===types.dims?value.replace(/(?: см)?$/u,' см'):value);
        if(!facet.tokens.has(norm)){
          const code=token(key+'\0'+norm);
          // Most products have a single value for a given characteristic.
          // Reuse that array and copy it only when a second value is added.
          facet.tokens.set(norm,[code]);
          facet.names.set(code,value);
        }
        const single=facet.tokens.get(norm),[code]=single;
        if(published)field.values.set(code,facet.names.get(code));
        if(!options)options=single;
        else if(!options.includes(code))options=options.concat(code);
      }
      if(options)facet.byId.set(p.id,options);
    }
  }
  // A manager-only package can match a configured field. It never creates
  // a public label or makes its values selectable in a customer's catalogue.
  docs.forEach((p,i)=>collect(p,i<visible));

  const defaults=config.concat([...dynamic.keys()].map(key=>({
    key,enabled:false,view:'list',order:'alpha',limit:6,hideEmpty:true
  })));
  const base=new Map(),traits=new Map();
  const previous=new Map(config.map(o=>[o.key,o]));
  for(const cfg of defaults){
    const {key}=cfg;
    if(xml&&(key==='category'||key==='pet'))continue;
    const kind=xml&&kinds.get(key);
    const {label,canDetail,products,values}=info.get(key);
    const canFilter=!dynamic.has(key)||values.size>0;
    const example=Array.from(values.values()).slice(0,3).join(', ').slice(0,100);
    base.set(key,{...cfg,label,canDetail,detail:canDetail,highlight:false,
      canFilter,count:products.size,valuesCount:values.size,example});
    if(kind){
      const inherited=previous.get(kind==='dept'?'category':kind==='pet'?'pet':key);
      const group=base.get(key);
      if(kind==='dims')group.label=captions.dims;
      Object.assign(group,{kind,enabled:canFilter&&(inherited?.enabled??true),view:'chips',
        order:fixed[kind]?'auto':kind==='pack'?'size':kind==='brand'&&cfg.order==='manual'?'manual':'count',
        limit:fixed[kind]?0:kind==='brand'?4:kind==='section'?2:6,hideEmpty:true});
    }
    if(dynamic.has(key)&&canFilter){
      const {byId,names,tokens}=dynamic.get(key);
      const fixedCodes=fixed[kind]?.map(item=>tokens.get(normalized(item))?.[0]).filter(Boolean);
      traits.set(key,{label:captions[kind]||label,of:(_,p)=>byId.get(p.id)||[],
        fixed:fixedCodes,name:code=>choices[kind]?.get(names.get(code))||names.get(code),
        allowed:(code,desk)=>desk?names.has(code):values.has(code)});
    }
  }
  let ordered,defs,customOrder=false;
  const defaultsByKind=new Map(displayOrder.map((kind,i)=>[kind,i]));
  const position=(keys,k)=>keys.get(k)??keys.size;
  function configure(rows){
    const remaining=new Map(base);
    ordered=[];
    defs={...C.FILTERS};
    if(xml){
      defs.pet={...C.FILTERS.pet,of:x=>x.pets||[x.pet]};
      // Settings saved before the XML tree used category and pet. The old
      // Животное checkbox was a duplicate, disabled by default.
      if(!rows.some(r=>r?.key===departmentKey)&&rows.some(r=>r?.key==='category'||r?.key==='pet')){
        const oldPet=rows.find(r=>r?.key===petKey);
        rows=rows.filter(r=>r?.key!==petKey).map(r=>r?.key==='category'?{...r,key:departmentKey}:
          r?.key==='pet'?{...r,key:petKey,detail:oldPet?.detail??true,enabled:r.enabled||oldPet?.enabled}:r);
      }
    }
    for(const row of rows){
      const cfg=remaining.get(row?.key);
      if(!cfg)continue;
      remaining.delete(row.key);
      const enabled=cfg.canFilter&&(typeof row.enabled==='boolean'?row.enabled:cfg.enabled);
      const detail=cfg.canDetail&&row.detail!==false;
      ordered.push({...cfg,enabled,detail,highlight:row.highlight===true&&(enabled||detail)});
    }
    const pending=Array.from(remaining.values());
    if(xml)pending.sort((a,b)=>position(defaultsByKind,a.kind)-position(defaultsByKind,b.kind));
    ordered.push(...pending);
    customOrder=xml&&ordered.some((g,i)=>i&&position(defaultsByKind,g.kind)<position(defaultsByKind,ordered[i-1].kind));
    for(const group of ordered)if(group.enabled&&traits.has(group.key))defs[group.key]=traits.get(group.key);
  }
  function visibleGroups(f,facets,total){
    const enabled=ordered.filter(g=>g.enabled);
    if(!xml)return enabled;
    // A picker asks for all its facets in one request. Customer filters
    // refresh with the selection and only need the applicable groups.
    const desk=!!f.filterDefs;
    const dept=traits.get(departmentKey)?.name(f[departmentKey]?.[0]);
    const name=dept==='Прочие товары'?'Нераспределенное':dept;
    const context=(layout.get(name)||general).split(' ');
    const leading=dept?['dept','pet']:['pet','dept'];
    const order=new Map([...leading,...context].map((kind,i)=>[kind,i]));
    const expand=name==='Ветаптека'?['purpose','rx']:name==='Наполнители'?['volume','mass','special']:
      name?context.slice(0,2):['brand'];
    const active=enabled.filter(g=>{
      if(desk||!defs[departmentKey]||!g.kind||g.highlight||f[g.key]?.length)return true;
      // No decision to make when every matching litter is for cats.
      if(name==='Наполнители'&&g.kind==='pet'&&total&&
        facets[petKey]?.get(defs[petKey].fixed?.[0])===total&&
        defs[petKey].name(defs[petKey].fixed[0])==='Кошки')return false;
      return order.has(g.kind);
    });
    if(!customOrder&&!desk)active.sort((a,b)=>position(order,a.kind)-position(order,b.kind));
    return active.map(g=>({...g,expanded:g.highlight||leading.includes(g.kind)||expand.includes(g.kind)}));
  }
  function departmentOptions(subset,applied,facets){
    if(!xml||!applied[departmentKey]?.length)return;
    // Switching departments resets only department-specific checkboxes.
    // Keep stock, price, animal, brand, country and smart search constraints.
    const shared=new Set(['dept','pet','brand','country']);
    const filterDefs={...defs};
    let changed=false;
    for(const {key,kind,enabled} of ordered){
      if(!enabled||shared.has(kind)||!applied[key]?.length)continue;
      delete filterDefs[key];
      changed=true;
    }
    if(!changed)return;
    for(const key of Object.keys(filterDefs))if(!applied[key]?.length)delete filterDefs[key];
    facets[departmentKey]=C.filterProducts(subset,{...applied,filterDefs}).facets[departmentKey];
  }
  configure([]);
  function settings(){
    return ordered.map(({key,label,enabled,highlight,detail,canDetail,canFilter,count,valuesCount,example})=>
      ({key,label,enabled,highlight,detail,canDetail,canFilter,count,valuesCount,example}));
  }
  function parse(params,f,desk){
    for(const [key,def] of Object.entries(defs)){
      if(!def.allowed)continue;
      f[key]=[...new Set(params.getAll(key).filter(v=>def.allowed(v,desk)))].slice(0,30);
    }
    return f;
  }
  return {settings,configure,parse,standard,details,visibleGroups,departmentOptions,xml,
    get defs(){return defs},get filters(){return ordered}};
}
module.exports={create,featureKey,publicFeatures};
