import C from '../src/catalog.js';
import { stores } from '../src/cities.js';
import { findBrands } from './catalogBrandSearch.mts';
import { categoryIcon } from './catalogCategoryIcon.mts';
import { productCount } from './catalogView.mts';
import type { CatalogPanel, Group, Weight } from './catalogFilterTypes.mts';
import type { ShopperRole } from './roles.mts';

type Value = { value: string; label: string; count: number };
type Facet = {
  key: string; label: string; kind?: string; level?: number; view: string;
  limit: number; hideEmpty: boolean; highlight: boolean; expanded?: boolean; values: Value[];
};
type Criteria = {
  q: string; qs: string; fix: boolean; sort: string;
  wmin: number; wmax: number; pmin: number; pmax: number; vml: number;
  [key: string]: unknown;
};
export type Facets = { total: number; f: Criteria; xml: boolean; stops: number[]; groups: Facet[] };
type Chip = { key: string; label: string; value?: string; other?: string };
type Format = (value: number) => string;
const builtins: Readonly<Record<string, { label: string; name?: (value: string) => string }>> = C.FILTERS;
const selectedValues = (f: Criteria, key: string): readonly string[] => Array.isArray(f[key]) ? f[key] : [];

export const storeNames=['Москва','Краснодар','СПб'];
const extras: [string, string, [string, string][]][]=[
  ['stock','Наличие',[['yes','В наличии'],...stores.map((name,i): [string, string]=>[name,storeNames[i] ?? name]),['no','Под обеспечение'],['unknown','Наличие уточняется']]],
  ['photo','Фото',[['yes','С фото'],['no','Без фото']]],
  ['price','Цена',[['yes','Есть цена'],['no','Без цены']]]
];
export function url(params: URLSearchParams){
  return '/catalog?'+params.toString();
}
export const paramsOf=(kind: ShopperRole,props: Record<string,string>={})=>new URLSearchParams({kind,...props});
export function stateOf(kind: ShopperRole, query: URLSearchParams, result: Facets, rub: Format){
  // qs stores what was typed. q contains the residual text after parsing.
  // Retain both so deleting a chip doesn't reintroduce it on the next GET.
  const {f}=result,params=paramsOf(kind),chips: Chip[]=[];
  function choice(key: string,value: string | number,label: string){
    if(!value)return;
    params.append(key,String(value));
    chips.push({key,value:String(value),label});
  }
  if(f.qs)params.set('qs',f.qs);
  if(f.fix)params.set('fix','1');
  choice('q',f.q,'«'+f.q+'»');
  for(const key of C.FILTER_KEYS)for(const value of selectedValues(f,key)){
    const name=builtins[key]?.name?.(value);
    choice(key,value,typeof name==='string'?name:value);
  }
  for(const group of result.groups){
    if(!group.key.startsWith('fx_'))continue;
    for(const value of selectedValues(f,group.key)){
      const item=group.values.find(option=>option.value===value);
      if(item){
        const label=group.kind?item.label:group.label+' · '+item.label;
        choice(group.key,value,label.length>96?label.slice(0,95)+'…':label);
      }
    }
  }
  if(!result.xml)for(const [key,,options] of extras){
    const option=options.find(([value])=>value===query.get(key));
    if(option)choice(key,...option);
  }
  choice('vml',f.vml,C.fmtVolume(f.vml));
  for(const [a,b,fmt] of [['wmin','wmax',C.fmtWeight],['pmin','pmax',(v: number)=>rub(v*100)]] as const){
    const min=f[a],max=f[b];
    if(!min&&!max)continue;
    if(min)params.set(a,String(min));
    if(max)params.set(b,String(max));
    chips.push({key:a,other:b,label:min&&max?(min===max?fmt(min):fmt(min)+' — '+fmt(max)):min?'от '+fmt(min):'до '+fmt(max)});
  }
  if(f.sort)params.set('sort',f.sort);
  function without({key,value,other}: Chip){
    const next=new URLSearchParams(params);
    next.delete(key,value);
    const parent=result.groups.find(g=>g.key===key);
    if(parent?.kind==='dept'||parent?.kind==='section'){
      for(const group of result.groups)if(group.kind==='section'&&(group.level||0)>(parent.level||0))next.delete(group.key);
    }
    if(other)next.delete(other);
    if(!next.get('q')&&next.get('sort')==='relevance')next.delete('sort');
    if(key==='q'||chips.length===1){next.delete('qs');next.delete('fix')}
    else if((key==='brand'||parent?.label==='Бренд')&&next.has('qs')){
      if(next.has('q'))next.set('qs',next.get('q')!);
      else next.delete('qs');
      next.delete('fix');
    }
    return url(next);
  }
  return {params,chips,without};
}
function weightSlider(stops: number[], f: Criteria): Weight | undefined{
  const weights=[...new Set([...stops,f.wmin,f.wmax].filter(n=>n>0))].sort((a,b)=>a-b);
  if(weights.length<2)return;
  const a=f.wmin||weights[0]!,b=f.wmax||weights.at(-1)!;
  return {stops:weights,min:C.fmtWeight(weights[0]),max:C.fmtWeight(weights.at(-1)),
    from:{label:C.fmtWeight(a),index:weights.indexOf(a),value:f.wmin||''},
    to:{label:C.fmtWeight(b),index:weights.indexOf(b),value:f.wmax||''}};
}
// A long characteristic can contain thousands of distinct full product
// descriptions. Send one page of literal XML values and keep checked values
// in the form even when the buyer is searching another page.
const valuePage=8;
const matchText=(s: string)=>s.toLocaleLowerCase('ru-RU').replaceAll('ё','е').trim();
export function filters(result: Facets, {params,chips}: ReturnType<typeof stateOf>, kind: ShopperRole,
  stocks: boolean, buyer: boolean, draft: URLSearchParams | null): CatalogPanel{
  const {f,groups,stops,xml}=result;
  const managed=new Set<string>();
  const featured=groups.some(group=>group.highlight);
  function section(group: Facet): Group | null{
    const {key,label,view,limit,hideEmpty,highlight,kind:type}=group;
    const selected=selectedValues(f,key);
    const dept=type==='dept',branch=dept||type==='section';
    const brand=key==='brand'||type==='vendor'||label==='Бренд';
    const list=brand||key==='pet'||label==='Животное';
    const values=group.values.filter(v=>!hideEmpty||v.count||selected.includes(v.value));
    const on=(v: Value)=>selected.includes(v.value);
    const checked=values.filter(on);
    const picked=checked.map(v=>v.label).join(', ');
    const option=({value,label,count}: Value)=>({label,value,checked:selected.includes(value),
      disabled:!count&&!selected.includes(value),...(branch&&{icon:categoryIcon(label)})});
    const slider=!xml&&key==='pack'&&view==='slider'?weightSlider(stops,f):undefined;
    if(!slider&&!values.length)return null;
    const paged=xml&&!list&&(values.length>250||values.reduce((n,v)=>n+v.label.length,0)>16000);
    const term=paged||brand?matchText(draft?.get('find_'+key)||'').slice(0,90):'';
    const filtered=brand&&term?findBrands(values,term):
      paged?values.filter(v=>!on(v)&&matchText(v.label).includes(term)):values;
    const pages=Math.ceil(filtered.length/valuePage);
    const page=paged?Math.max(0,Math.min(pages-1,Number.parseInt(draft?.get('part_'+key)??'',10)||0)):0;
    const n=!branch&&!list&&limit>0?limit:values.length;
    const head=paged?checked.concat(filtered.slice(page*valuePage,(page+1)*valuePage)):filtered.slice(0,n);
    const tail=paged?[]:filtered.slice(head.length);
    const expanded=highlight||!!picked||!!(slider&&(f.wmin||f.wmax))||(group.expanded??(!featured&&!managed.size));
    if(slider){managed.add('wmin');managed.add('wmax')}else managed.add(key);
    const finder=brand||!list&&(paged||values.length>10);
    const shown=branch?(!picked||highlight):expanded;
    return {key,label,highlight,shown,type:type||key,list,...(branch&&{level:group.level||0}),
      picked,...(branch&&picked&&{pickedIcon:categoryIcon(picked)}),...(slider&&{slider}),brand,term,finder,
      empty:!!term&&!filtered.length&&!(paged&&checked.some(v=>matchText(v.label).includes(term))),
      ...(paged&&{page}),pages,hidden:brand&&term?checked.filter(v=>!filtered.includes(v)).map(v=>v.value):[],
      head:head.map(option),tail:tail.map(option)};
  }
  const sections=groups.map(section).filter(s=>s!==null);
  const extraCount=extras.some(([key])=>params.has(key))||!!(f.pmin||f.pmax);
  // Preserve parsed words that did not get a visible control in this context.
  const hidden=['kind','q','qs','fix','vml','wmin','wmax',...(xml?['pmin','pmax']:[]),...C.FILTER_KEYS].filter(k=>!managed.has(k));
  const selectedPath=groups.filter(g=>g.kind==='dept'||g.kind==='section')
    .map(g=>selectedValues(f,g.key)[0]).filter(Boolean).join('/');
  return {department:selectedPath,sections,labels:chips.map(c=>c.label),
    hidden:hidden.flatMap(key=>params.getAll(key).map((value): [string,string]=>[key,value])),
    total:result.total,caption:productCount(result.total),reset:url(paramsOf(kind)),
    ...(!xml&&{extras:{enabled:extraCount,min:f.pmin||'',max:f.pmax||'',
      fields:extras.map(([key,label,options])=>({key,label,value:params.get(key)||'',
        options:options.filter(([value])=>key!=='stock'||(buyer?!stores.includes(value):stocks||['yes','no'].includes(value)))}))}})
  };
}
