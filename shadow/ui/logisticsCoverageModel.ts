import type { Feature, Point } from './LogisticsMap';
import { weekdays, type CoverageOptions, type Route, type Segment } from './logisticsModel';

export const labels = {
  all:['Все районы','#487494','#344862'], full:['Полностью','#22b589','#107657'],
  partial:['Частично','#ffb443','#a86509'], empty:['Без маршрута','#f47979','#bc5054'],
  off:['Выключено','#9da8be','#617286'], other:['В другие дни','#ced9e4','#92a5ba'],
} as const;
export type Filter = keyof typeof labels;
const ringColors = new Map([['mk-mkad',['#8966e4','#4d2e99']], ['mk-ckad',['#369de5','#1368a3']]]);
export type Warehouses = {value:string; label:string}[];
type Directory = {groups:Record<string,{codes:string[]; warehouse:string}>; regions:Record<string,string>};
type District = Feature & {region:string; warehouse:string; group:string; places?:string[]};
type Hit = {
  zone:Route; live:boolean; exception:boolean; simulated?:boolean; implicit?:boolean; label?:string;
  reason:'ring'|'explicit'|'polygon'|'partial'|'district'|'city';
};
type Area = District & {baseId?:string; ring?:boolean; clipped?:boolean; hits:Hit[]; omitted?:Route[]};
type View = Area & {days:number[]; status:Exclude<Filter,'all'>; omitted:Route[]};
export type Row = View & {color:string; stroke:string; search:string};
type Catalog = {byId:Map<string,District>; lookup(rule:string):{id:string}[]};
export type Preview = {whole:Row[]; partial:{row:Row; polygons:Feature['polygons']}[]};
type Computed = {rows:Area[]; rings:Area[]; unknown:{zone:Route; rule:string}[]};

// These are the same geometry and district modules used in server-side delivery checks.
declare global {
  interface Window {
    deliveryNames:{words(input:string):string};
    unpackDistrict:{
      (item:unknown, region:string):Feature & {region:string};
      territories(directory:Directory):{code:string; region:string; group:string; warehouse:string}[];
    };
    deliveryParts:{preview(rows:Row[], polygon:Point[]):Preview};
    deliveryCoverageModel:{
      indexDistricts(rows:District[],plan:CoverageOptions['plan']):Catalog;
      isRing(id:string):boolean;
      inScope(row:Area,region:string,warehouse:string):boolean;
      view(row:Area,warehouse:string,day:number):View;
      build(catalog:Catalog,routes:Route[],trial:boolean,splits:Segment[]):Computed;
    };
  }
}

export const days = (list:number[])=>list.length===7?'Ежедневно':list.map(n=>weekdays[n-1]).join(', ');
export const searchKey = (text:string)=>window.deliveryNames.words(text).replace(/[\s-]+/g,' ');
export const short = ({name}:Feature)=>name.replace(/^(городской округ|муниципальный округ|район) /i,'')
  .replace(/ (городской округ|муниципальный округ|район)$/i,'');
export const describe = (row:Row)=>[row.name,row.ring && row.status==='full'?'':labels[row.status][0],
  row.clipped && 'За ЦКАД',days(row.days)].filter(Boolean).join(' · ');
export const routeLabel = (z:Route)=>[z.name||'Без названия',z.warehouse,days(z.days)||'Нет дней',
  !z.active && 'Выключен'].filter(Boolean).join(' · ');

export async function loadDistricts(plan:CoverageOptions['plan'], signal:AbortSignal) {
  async function get<T>(name:string):Promise<T> {
    const response = await fetch('/districts/'+name+'.json?v=2',{credentials:'omit',signal});
    if (!response.ok) throw Error('Не удалось загрузить районы.');
    return response.json();
  }
  const directory = await get<Directory>('index');
  const areas = window.unpackDistrict.territories(directory);
  const batches = await Promise.all(areas.map(async({code,region,group,warehouse})=>{
    const items = await get<unknown[]>(code);
    return items.map(item=>({...window.unpackDistrict(item,region),group,warehouse}));
  }));
  const {compare} = new Intl.Collator('ru');
  const rows = batches.flat().sort((a,b)=>compare(short(a),short(b)));
  const regions = Object.entries(directory.groups).filter(([,group])=>group.codes.length>1)
    .map(([value,{warehouse}])=>({value,label:value+' · '+warehouse}))
    .concat(Object.values(directory.regions).sort(compare).map(value=>({value,label:value})));
  return {rows,regions,catalog:window.deliveryCoverageModel.indexDistricts(rows,plan)};
}
export type Districts = Awaited<ReturnType<typeof loadDistricts>>;

export type Coverage = ReturnType<typeof createCoverage>;
export function createCoverage(options:CoverageOptions, update:()=>void) {
  let catalog:Catalog|undefined, resetCount=0;
  let routes = options.zones();
  return {
    ...options,
    get routes(){return routes},
    get resetCount(){return resetCount},
    refresh(reset=false) {
      if (reset) resetCount++;
      routes=options.zones();
      update();
    },
    ready(index:Catalog) {
      catalog=index;
      options.labelReady();
    },
    name(id:string) {
      const splits=options.splits();
      const name=catalog?.byId.get(id)?.name || splits.find(s=>s.id===id)?.name;
      return name && splits.some(s=>s.parent===id)?name+' · остаток':name;
    },
    matches(rule:string,ids:string[]) {
      if (!catalog) return true;
      const roots = new Set(catalog.lookup(rule).map(hit=>hit.id));
      const parents = new Map(options.splits().map(s=>[s.id,s.parent]));
      return ids.some(id=>{
        while (parents.has(id)) id=parents.get(id)!;
        return roots.has(id);
      });
    }
  };
}

export function evaluate(data:Computed,catalog:Catalog,coverage:Coverage,store:string,day:number) {
  function view(area:Area):Row {
    const row=window.deliveryCoverageModel.view(area,store,day);
    const name = row.baseId ? coverage.name(row.id) || row.name : row.name;
    const [,fill,outline] = labels[row.status];
    const colors = row.ring && row.status==='full' ? ringColors.get(row.id) : undefined;
    const parent = row.baseId && catalog.byId.get(row.baseId)?.name;
    const search=searchKey([name,area.region,parent,...(area.places||[]),...area.hits.map(h=>h.label)].join(' '));
    return {...row,name,color:colors?.[0]||fill,stroke:colors?.[1]||outline,search};
  }
  const all=data.rows.map(view), rings=data.rings.map(view);
  const byId=new Map([...all,...rings].map(row=>[row.id,row]));
  const lines=coverage.routes.flatMap(z=>!window.deliveryCoverageModel.isRing(z.id) &&
    z.polygon && z.polygon.length>=3 && (!store || store===z.warehouse) && (!day || z.days.includes(day))
    ? [{active:z.active,polygon:z.polygon}]:[]);
  return {all,rings,byId,lines};
}

export function bounds(rows:Feature[]):Feature['box'] {
  const edge=(index:number,calc:typeof Math.min)=>calc(...rows.map(row=>row.box[index]!));
  return [edge(0,Math.min),edge(1,Math.min),edge(2,Math.max),edge(3,Math.max)];
}
