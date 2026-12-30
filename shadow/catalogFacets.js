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
builtin.set('категория','category');
function featureKey(label){
  const name=normalized(label);
  return builtin.get(name)||'fx_'+token(name);
}

function publicFeatures(p){
  return features(p).filter(([name,value])=>typeof name==='string'&&typeof value==='string')
    .map(([name,value])=>{
      const key=builtin.get(normalized(name));
      // The legacy age and taste extractors look up the exact Russian label.
      return [key?C.FILTERS[key].label:clean(name),clean(value)];
    });
}

function stats(label){
  return {label,products:new Set(),values:new Map(),canDetail:false};
}
// Imports join repeated XML fields with commas. Keep decimal commas intact.
const split=value=>value.split(/;|(?<!\d),|,(?!\d)/u).map(v=>v.trim()).filter(Boolean);

function create(docs,visible,config){
  const info=new Map(C.FILTER_KEYS.map(key=>[key,stats(C.FILTERS[key].label)]));
  const dynamic=new Map(),labels=new Map(),standard=new Map();
  function collect(p,published){
    const id=p.variant_group>0?'g'+p.variant_group:'p'+p.id;
    const base=C.facetsOf(p);
    standard.set(p.id,base);
    if(published){
      for(const [key,def] of Object.entries(C.FILTERS)){
        const field=info.get(key);
        for(const value of def.of(base))if(value){
          field.products.add(id);
          field.values.set(value,def.name?.(value)||value);
        }
      }
    }
    for(const [label,raw] of p.features){
      if(!labels.has(label))labels.set(label,featureKey(label));
      const key=labels.get(label);
      if(published&&!info.has(key)){
        info.set(key,stats(label));
        dynamic.set(key,{byId:new Map(),tokens:new Map(),names:new Map()});
      }
      const field=info.get(key);
      if(!field)continue;
      if(published)field.canDetail=true;
      const facet=dynamic.get(key);
      if(!facet)continue;
      if(published)field.products.add(id);
      // Keep prose as a whole. One lengthy value must not make the
      // entire characteristic disappear from the administrator's choices.
      const parts=raw.length>240?[raw]:split(raw);
      let options=facet.byId.get(p.id);
      for(const value of parts){
        const norm=normalized(value);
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
  for(const cfg of defaults){
    const {key}=cfg;
    const {label,canDetail,products,values}=info.get(key);
    const canFilter=!dynamic.has(key)||values.size>0;
    const example=Array.from(values.values()).slice(0,3).join(', ').slice(0,100);
    base.set(key,{...cfg,label,canDetail,detail:canDetail,highlight:false,
      canFilter,count:products.size,valuesCount:values.size,example});
    if(dynamic.has(key)&&canFilter){
      const {byId,names}=dynamic.get(key);
      traits.set(key,{label,of:(_,p)=>byId.get(p.id)||[],name:code=>names.get(code),
        allowed:(code,desk)=>desk?names.has(code):values.has(code)});
    }
  }
  let ordered,defs;
  function configure(rows){
    const remaining=new Map(base);
    ordered=[];
    defs={...C.FILTERS};
    for(const row of rows){
      const cfg=remaining.get(row?.key);
      if(!cfg)continue;
      remaining.delete(row.key);
      const enabled=cfg.canFilter&&(typeof row.enabled==='boolean'?row.enabled:cfg.enabled);
      const detail=cfg.canDetail&&row.detail!==false;
      ordered.push({...cfg,enabled,detail,highlight:row.highlight===true&&(enabled||detail)});
    }
    ordered.push(...remaining.values());
    for(const group of ordered)if(group.enabled&&traits.has(group.key))defs[group.key]=traits.get(group.key);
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
  return {settings,configure,parse,standard,get defs(){return defs},get filters(){return ordered}};
}
module.exports={create,featureKey,publicFeatures};
