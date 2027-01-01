// Local vector layer for the existing delivery editor. It shares the decoded
// district geometries with coverage, including their GeoJSON lon/lat order.
import {createRoot} from 'react-dom/client';
import {memo} from 'react';

export type Point = [number, number];
type Polygon = Point[][];
export type Feature = {id:string; name:string; box:[number,number,number,number]; polygons:Polygon[]};
type Line = {active:boolean; polygon:Point[]};
type Marker = {x:number; y:number; index:number};
type Events = {
  label:string; point?:Point; district?:Feature;
  viewChanged?:()=>void; click?:(point:Point)=>void;
  select?:(index:number)=>void; move?:(index:number, point:Point)=>void;
  hover?:(id?:string)=>void; choose?:(id:string)=>void;
  style?:(id:string)=>{strokeColor:string; strokeWidth:number; fillColor:string; fillOpacity:number};
};
type Drag = {p:Point; moved?:boolean; original?:Point[]; index?:number; distance?:number; anchor?:Point};

const Controls = memo(function Controls({zoom}: {zoom:(delta:number)=>void}) {
  return <div className="ll-map-controls">
    <button type="button" aria-label="Приблизить" onClick={()=>zoom(1)}>+</button>
    <button type="button" aria-label="Отдалить" onClick={()=>zoom(-1)}>−</button>
  </div>;
});

function Vertices({marks,selected,events}:{marks:Marker[]; selected:number; events:Events}) {
  return <>{marks.map(({x,y,index})=><span key={index} className="dm-vertex" data-index={index}
    tabIndex={0} role="button" aria-label={'Точка №'+(index+1)} aria-pressed={index===selected}
    style={{transform:'translate('+x+'px,'+y+'px)'}}
    onKeyDown={e=>{
      if (e.key==='Enter'||e.key===' ') {e.preventDefault();events.select?.(index)}
    }}/>)}</>;
}

const paths = new WeakMap<Polygon,Path2D>();
let districts: Feature[] = [];
function path(rings: Polygon) {
  if (paths.has(rings)) return paths.get(rings)!;
  const result = new Path2D();
  for (const ring of rings) {
    if (!ring.length) continue;
    result.moveTo(...project(ring[0]!));
    for (let i=1; i<ring.length; i++) result.lineTo(...project(ring[i]!));
    if (ring.length >= 3) result.closePath();
  }
  paths.set(rings, result);
  return result;
}

// Use a linear transform so the straight edges used by delivery/engine
// stay straight. The vertical scale is the same as deliveryAtlas.
const project = ([x,y]:Point):Point => [x,-1.7*y];
const unproject = ([x,y]:Point):Point => [x,-y/1.7];
const labels = new Map<string, Point>([
  ['Москва',[37.618,55.751]], ['Санкт-Петербург',[30.316,59.939]],
  ['Краснодар',[38.975,45.035]], ['Рязань',[39.735,54.629]],
  ['Нижний Новгород',[44.002,56.326]], ['Ростов-на-Дону',[39.723,47.222]],
  ['Калининград',[20.51,54.71]], ['Мурманск',[33.08,68.97]],
  ['Псков',[28.33,57.82]], ['Вологда',[39.89,59.22]],
  ['Смоленск',[32.05,54.78]], ['Воронеж',[39.20,51.66]],
  ['Волгоград',[44.52,48.71]], ['Ярославль',[39.89,57.63]],
  ['Архангельск',[40.54,64.54]], ['Сыктывкар',[50.84,61.67]],
]);
const limit = (v:number,min:number,max:number) => Math.max(min,Math.min(max,v));
const difference = (a:Point,b:Point):Point => [a[0]-b[0],a[1]-b[1]];
const middle = (a:Point,b:Point):Point => [(a[0]+b[0])/2,(a[1]+b[1])/2];

function viewport(host: HTMLElement, events: Events) {
  const canvas = document.createElement('canvas');
  canvas.className = 'll-map-layer';
  canvas.setAttribute('aria-label',events.label);
  canvas.tabIndex = 0;
  const ctx = canvas.getContext('2d')!;
  const overlay = document.createElement('div');
  overlay.className = 'll-map-overlay';
  host.replaceChildren(canvas,overlay);
  const ui = createRoot(overlay);
  const zoom = (delta:number) => zoomAt(origin(),delta);
  let width=0, height=0, ratio=1, scale=1, frame=0, selected=-1;
  let center:Point=[0,0], pending:Point[]|null=null, layers:Feature[]=[], lines:Line[]=[];
  let ring:Point[]=[], preview:Polygon[]=[], border='', dot='', canEdit=false, drag:Drag|null=null;
  const gestures = new Map<number,Point>();
  const origin = ():Point => [width/2,height/2];
  const pixel = (point:Point):Point => {
    const [x,y]=project(point);
    return [(x-center[0])*scale+width/2,(y-center[1])*scale+height/2];
  };
  const world = ([x,y]:Point):Point => [center[0]+(x-width/2)/scale,center[1]+(y-height/2)/scale];
  function refresh() {
    if (!frame) frame = requestAnimationFrame(draw);
  }
  function change(point:Point,zoom:number) {
    center = point;
    scale = 256*2**limit(zoom,1,19)/360;
    refresh();
    events.viewChanged?.();
  }
  const getZoom = () => Math.log2(scale*360/256);
  function zoomAt(p:Point,delta:number,anchor=world(p)) {
    const next = limit(getZoom()+delta,1,19);
    const z = 256*2**next/360;
    change([anchor[0]-(p[0]-width/2)/z,anchor[1]-(p[1]-height/2)/z],next);
  }
  function fit(points:Point[]) {
    if (!width || !height) {pending=points;return}
    pending = null;
    const geo = points.map(project);
    const dx = geo.map(p=>p[0]), dy = geo.map(p=>p[1]);
    const left=Math.min(...dx), right=Math.max(...dx), top=Math.min(...dy), bottom=Math.max(...dy);
    const size = Math.min((width-50)/(right-left || 1e-6), (height-50)/(bottom-top || 1e-6));
    change([(left+right)/2,(top+bottom)/2],Math.min(16,Math.log2(size*360/256)));
  }
  function resize() {
    const w=canvas.clientWidth, h=canvas.clientHeight;
    if (!(w && h)) return;
    ratio=Math.min(window.devicePixelRatio || 1,2);
    width=w; height=h;
    canvas.width=Math.round(w*ratio);
    canvas.height=Math.round(h*ratio);
    if (pending) fit(pending);
    refresh();
  }
  function paint(poly:Polygon,stroke:string,weight:number,fill?:string,opacity=1) {
    const shape=path(poly);
    if (fill) {
      ctx.fillStyle=fill;
      ctx.globalAlpha=opacity;
      ctx.fill(shape,'evenodd');
      ctx.globalAlpha=1;
    }
    ctx.strokeStyle=stroke;
    ctx.lineWidth=weight/scale;
    ctx.stroke(shape);
  }
  function draw() {
    frame=0;
    if (!width || !height) return;
    const [west,north] = unproject(world([0,0]));
    const [east,south] = unproject(world([width,height]));
    const inFrame=({box:[w,s,e,n]}:Feature) => e>=west && w<=east && n>=south && s<=north;
    const visible=districts.filter(inFrame);
    ctx.setTransform(ratio,0,0,ratio,0,0);
    ctx.fillStyle='#e2eff7';
    ctx.fillRect(0,0,width,height);
    ctx.save();
    ctx.translate(width/2-center[0]*scale,height/2-center[1]*scale);
    ctx.scale(scale,scale);
    ctx.lineJoin='round';
    for (const d of visible) for (const poly of d.polygons)
      paint(poly,'#bcced6',0.8,'#fbfcf6',1);
    for (const row of layers.filter(inFrame)) {
      const style=events.style!(row.id);
      for (const poly of row.polygons)
        paint(poly,style.strokeColor,style.strokeWidth,style.fillColor,style.fillOpacity);
    }
    for (const line of lines) {
      if (!line.active) ctx.setLineDash([5/scale,4/scale]);
      paint([line.polygon],line.active?'#105e90':'#596579',2.4);
      ctx.setLineDash([]);
    }
    for (const poly of events.district?.polygons || []) paint(poly,'#783bc5',2,'#783bc5',.17);
    for (const poly of preview) paint(poly,'#00995d',2,'#00995d',.48);
    if (ring.length>1) paint([ring],border,3,border,events.district ? .07 : .16);
    ctx.restore();

    // Clip text to this viewport and leave neighboring labels readable.
    const boxes:[number,number,number][]=[];
    function label(text:string,xy:Point,city:boolean) {
      const [x,y]=pixel(xy);
      if (x<0 || x>width || y<12 || y>height-10) return;
      ctx.font=(city?'bold 12px':'11px')+' system-ui';
      const r=ctx.measureText(text).width/2+6;
      if (x<r || x>width-r || boxes.some(([a,b,c])=>Math.abs(a-x)<r+c && Math.abs(b-y)<18)) return;
      boxes.push([x,y,r]);
      ctx.textAlign='center';
      ctx.lineWidth=3;
      ctx.strokeStyle='#ffffffec';
      ctx.strokeText(text,x,y+3);
      ctx.fillStyle=city?'#163d56':'#435c69';
      ctx.fillText(text,x,y+3);
    }
    for (const [text,xy] of labels) label(text,xy,true);
    for (const {name,box:[w,s,e,n]} of visible) {
      if ((e-w)*scale<75 || (n-s)*scale<15) continue;
      label(name.replace(/ (муниципальный округ|городской округ|район)$/i,''),[(w+e)/2,(s+n)/2],false);
    }
    if (events.point) {
      const [x,y]=pixel(events.point);
      ctx.beginPath();ctx.arc(x,y,7,0,2*Math.PI);
      ctx.fillStyle=dot;ctx.fill();ctx.strokeStyle='#fff';ctx.lineWidth=2;ctx.stroke();
    }
    const range=76/scale*111320*Math.cos(center[1]/1.7*Math.PI/180);
    const unit=10**Math.floor(Math.log10(range));
    const metres=unit*(range>=5*unit?5:range>=2*unit?2:1);
    ctx.fillStyle='#ffffffdf';ctx.fillRect(7,height-37,92,31);
    ctx.fillStyle='#173e59';ctx.textAlign='left';ctx.font='11px system-ui';
    ctx.fillText(metres>=1000?metres/1000+' км':metres+' м',14,height-20);
    ctx.fillRect(14,height-15,metres/range*76,2);
    reposition();
  }

  function reposition() {
    const marks: Marker[]=[];
    if (canEdit) ring.forEach((p,index)=>{
      const [x,y]=pixel(p);
      if (x >= -12 && x<=width+12 && y>=-12 && y<=height+12) marks.push({x,y,index});
    });
    ui.render(<><Controls zoom={zoom}/><Vertices marks={marks} selected={selected} events={events}/></>);
  }
  function pick(p:Point) {
    const [x,y]=world(p);
    const lat=-y/1.7;
    for (let i=layers.length-1;i>=0;i--) {
      const {box:[w,s,e,n],polygons,id}=layers[i]!;
      if (x<w || x>e || lat<s || lat>n) continue;
      if (polygons.some(poly=>ctx.isPointInPath(path(poly),x*ratio,y*ratio,'evenodd'))) return id;
    }
  }
  const relative=(e:MouseEvent):Point=>{
    const r=canvas.getBoundingClientRect();
    return [e.clientX-r.left,e.clientY-r.top];
  };
  function pinch() {
    const [a,b]=[...gestures.values()] as [Point,Point];
    return {p:middle(a,b), distance:Math.max(5,Math.hypot(...difference(a,b)))};
  }
  host.onpointerdown=e=>{
    if (e.button!==0 || !(e.target instanceof HTMLElement) || e.target.closest('.ll-map-controls') || gestures.size>=2) return;
    host.setPointerCapture(e.pointerId);
    const p=relative(e);
    gestures.set(e.pointerId,p);
    if (gestures.size===2) {
      if (drag?.original) {ring=drag.original;refresh()}
      drag={...pinch(),moved:true};
    } else {
      const index=e.target.dataset.index;
      drag={p,anchor:world(p),...(index!==undefined && {index:Number(index)})};
    }
  };
  host.onpointermove=e=>{
    const p=relative(e);
    if (!gestures.has(e.pointerId)) {
      if (!drag && events.hover) events.hover(pick(p));
      return;
    }
    if (!drag) return;
    if (gestures.size===2) {
      const anchor=world(drag.p);
      gestures.set(e.pointerId,p);
      const next=pinch();
      zoomAt(next.p,Math.log2(next.distance/drag.distance!),anchor);
      drag={...next,moved:true};
      return;
    }
    if (!drag.moved && Math.hypot(...difference(p,drag.p))<4) return;
    drag.moved=true;
    if (drag.index!=null) {
      drag.original ||= ring;
      ring=drag.original.slice();
      ring[drag.index]=unproject(world(p));
      refresh();
    } else zoomAt(p,0,drag.anchor);
  };
  host.onpointerleave=()=>events.hover?.();
  host.onpointerup=host.onpointercancel=e=>{
    if (!gestures.delete(e.pointerId) || !drag) return;
    if (gestures.size) {
      const p=gestures.values().next().value!;
      drag={p,anchor:world(p),moved:true};
      return;
    }
    const {p,moved,original,index}=drag;
    drag=null;
    if (original) {ring=original;refresh()}
    if (e.type==='pointercancel') return;
    if (index!=null) {
      if (moved) events.move?.(index,unproject(world(relative(e))));
      else events.select?.(index);
    } else if (!moved) {
      if (events.choose) {
        const id=pick(p);
        if (id) events.choose(id);
      } else events.click?.(unproject(world(p)));
    }
  };
  canvas.onwheel=e=>{
    e.preventDefault();
    zoomAt(relative(e),e.deltaY<0?.5:-.5);
  };
  canvas.onkeydown=e=>{
    const d:Point|undefined=({ArrowLeft:[80,0],ArrowRight:[-80,0],ArrowUp:[0,80],ArrowDown:[0,-80]} as Record<string,Point>)[e.key];
    if (d) {e.preventDefault();zoomAt([width/2+d[0],height/2+d[1]],0,center)}
  };
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();
  window.addEventListener('ll-districts',refresh);
  return {
    local:true, pixel, getZoom, fit, refresh,
    setBounds:fit,
    setCenter(p:Point,z:number){pending=null;change(project(p),z)},
    coverage(list:Feature[],routes:Line[]){layers=list;lines=routes;refresh()},
    preview(polys:Polygon[]){preview=polys;refresh()},
    shape(points:Point[],color:string,icon:string){ring=points;border=color;dot=icon;selected=-1;refresh()},
    handles(enabled:boolean){canEdit=enabled;refresh()},
    select(index:number){selected=index;refresh()},
    destroy(){
      observer.disconnect();cancelAnimationFrame(frame);
      window.removeEventListener('ll-districts',refresh);
      host.onpointerdown=host.onpointermove=host.onpointerleave=host.onpointercancel=host.onpointerup=null;
      // Preview teardown can be triggered by another React root's layout effect.
      queueMicrotask(()=>ui.unmount());
      host.replaceChildren();
    },
  };
}
export const deliveryLocal = {
  viewport,
  index(rows:Feature[]){districts=rows;window.dispatchEvent(new Event('ll-districts'))},
};
