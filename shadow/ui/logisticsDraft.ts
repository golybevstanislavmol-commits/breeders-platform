import { createEditor, type Editor } from './logisticsEditor';
import { byId as $, feeLabel, type Areas, type Config, type Ring,
  type Route, type Saved, type Schedule, type Settings, type Zone } from './logisticsModel';
import { enter } from './motion';
import { createCoverage, type Coverage } from './logisticsCoverageModel';

export type Tab = 'coverage' | 'zones' | 'summary' | 'check';
type Entry = {data: Zone; editor?: Editor};
type Update = () => void;
type Navigation = (tab:Tab) => void;
type Notice = (text:string, error?:boolean) => void;
export type Draft = ReturnType<typeof createDraft>;

const searchKey = (text:string) => text.trim().toLowerCase().replaceAll('ё','е').replace(/[-‐‑–—\s]+/g,' ');
export const blankRoute = (schedule:Schedule) => ({
  ...schedule, active:false, cutoff:'14:00', priority:10, include:[], exclude:[],
  polygon:[], closed:[], extra:[], min:0, price:null, freeFrom:null
});

// Retain the actual inputs and map instance per visited route. Replacing these
// on a tab switch would lose invalid number drafts or an unfinished boundary.
export function createDraft(root: HTMLElement, update:Update, navigate:Navigation, notify:Notice) {
  const settings: Settings = JSON.parse(root.dataset.state!);
  const token = root.dataset.token!;
  const { mkad, ckad } = settings;
  const rings = new Map<string, Ring>();
  for (const ring of [
    { preset:mkad, title:'МКАД', file:settings.mkadFile, label:'В пределах МКАД' },
    { preset:ckad, title:'ЦКАД', file:settings.ckadFile, label:'От МКАД до ЦКАД · А-113' }
  ]) {
    ring.preset.polygon ??= settings.config.zones.find(z => z.id === ring.preset.id)!.polygon;
    rings.set(ring.preset.id, { ...ring, original:JSON.stringify(ring.preset.polygon) });
  }
  const search = $<HTMLInputElement>('search');
  const enabled = $<HTMLInputElement>('enabled');
  const filter = $<HTMLSelectElement>('filter');
  const warehouses = [...filter.options].map(option => ({ value:option.value, label:option.text }));
  let zones: Entry[] = [];
  let current: Entry | undefined;
  let visible: Route[] = [];
  let coverage: Coverage | undefined;
  let splits = [...(settings.config.splits ?? [])];
  let dirty = false, generation = 0, saving = false;
  const inspect = ({editor, data}:Entry) => editor?.inspect() ?? data;
  const entries = () => zones.map(inspect);
  const error = (text:string) => notify(text,true);
  const changed = () => {
    dirty = true;
    generation++;
    notify('Есть несохранённые изменения');
    update();
  };

  function editor(item: Entry) {
    return item.editor ??= createEditor({
      zone:item.data, ring:rings.get(item.data.id), changed, refresh, editAreas, error,
      focus:()=>focus(item.data.id), name:id=>coverage?.name(id),
      remove(){
        item.editor?.remove();
        zones = zones.filter(other => other !== item);
        current = undefined;
        changed();
        refresh();
      },
      duplicate:zone => add(zone)
    });
  }
  function refresh() {
    const term = searchKey(search.value);
    visible = entries().filter(row => !filter.value || row.warehouse === filter.value)
      .filter(row => !term || searchKey([row.name, row.warehouse, ...row.include,
        ...(row.districts || []).map(id => coverage?.name(id))].join('\n')).includes(term));
    if (!visible.some(row => current?.data.id === row.id))
      current = zones.find(item=>item.data.id===visible[0]?.id);
    if (current) editor(current);
    for (const item of zones) if (item.editor) {
      const show = item === current;
      if (show && item.editor.panel.hidden) enter(item.editor.panel);
      item.editor.panel.hidden = !show;
    }
    $('zone').hidden = !current;
    $<HTMLButtonElement>('new').disabled = zones.length >= 100;
    for (const [name,preset] of [['mkad',mkad],['ckad',ckad]] as const) {
      $('add-'+name).hidden = zones.some(item=>item.data.id===preset.id)
        || (!!filter.value && filter.value!==preset.warehouse);
    }
    update();
  }
  function focus(id: string, keepFilters=false) {
    current = zones.find(item => item.data.id === id);
    if (!current) return;
    if (!keepFilters) {
      search.value = filter.value = '';
      navigate('zones');
    }
    refresh();
  }
  function open(id:string) {
    focus(id);
    requestAnimationFrame(()=>{
      if (current?.data.id !== id) return;
      $('zone').scrollIntoView({block:'start'});
      current.editor?.field('name').focus({preventScroll:true});
    });
  }
  function add(data: Omit<Zone,'id'>, originalId?: string, stay=false) {
    if (zones.length >= 100) { error('Доступно до 100 маршрутов.'); return false; }
    if (originalId && zones.some(item=>item.data.id === originalId)) return false;
    const id = originalId || 'zone-' + Array.from(crypto.getRandomValues(new Uint8Array(10)),
      n => n.toString(16).padStart(2,'0')).join('');
    current = {data:{ ...data, id }};
    zones.unshift(current);
    search.value = '';
    if (filter.value) filter.value = data.warehouse;
    changed();
    refresh();
    $('list').scrollTop = 0;
    if (!stay) {
      navigate('zones');
      requestAnimationFrame(()=>{
        if (current?.data.id !== id) return;
        current.editor?.field('name').focus();
        $('zone').scrollIntoView({ block:'start' });
      });
    }
    return true;
  }

  // Only update area references in an open draft. Never overwrite the user's
  // changes to prices, days and calendar entries with the saved snapshot.
  function editAreas({cuts=[], remove, restore, merge}:Areas) {
    if (saving) return false;
    if (cuts.length) splits = [...splits, ...cuts];
    if (merge) splits = splits.filter(s => s.id !== merge.id);
    for (const entry of zones) {
      const z = entry.data;
      if (rings.has(z.id)) continue;
      const assigned = new Set(z.districts), omitted = new Set(z.omitDistricts);
      for (const split of cuts) {
        if (assigned.has(split.parent)) assigned.add(split.id);
        if (omitted.has(split.parent)) omitted.add(split.id);
      }
      if (merge) { assigned.delete(merge.id); omitted.delete(merge.id); }
      if (restore?.zoneId === z.id) omitted.delete(restore.id);
      if (remove?.zoneId === z.id) {
        for (const id of remove.ids) assigned.delete(id);
        for (const id of remove.implicit) omitted.add(id);
      }
      if (z.districts?.length && !assigned.size) {
        const route = inspect(entry);
        if (!route.include.length && !route.polygon?.length) {
          z.active = false;
          if (entry.editor) entry.editor.field('active').checked = false;
        }
      }
      if (assigned.size) z.districts = [...assigned];
      else delete z.districts;
      if (omitted.size) z.omitDistricts = [...omitted];
      else delete z.omitDistricts;
      entry.editor?.renderDistricts();
    }
    changed();
    refresh();
    return true;
  }
  function reset() {
    const id = current?.data.id;
    for (const row of zones) row.editor?.remove();
    enabled.checked = settings.config.enabled;
    splits = [...(settings.config.splits || [])];
    zones = settings.config.zones.map(data => ({data:{...data}}));
    current = zones.find(row=>row.data.id===id);
    dirty = false;
    generation++;
    refresh();
    coverage?.refresh(true);
  }
  function start() {
    reset();
    coverage = createCoverage({
      plan:settings.regionalPlan, feeLabel, zones:entries, splits:()=>splits, editAreas, open,
      labelReady() {
        for (const item of zones) item.editor?.renderDistricts();
        refresh();
      },
      schedule(id, changes) {
        const item = zones.find(item => item.data.id === id);
        if (!item || saving) return;
        const { field, panel } = editor(item);
        field('warehouse').value = changes.warehouse;
        field('active').checked = changes.active;
        field('cutoff').value = changes.cutoff;
        field('price').value = changes.price;
        for (const box of panel.querySelectorAll<HTMLInputElement>('[name=days]'))
          box.checked = changes.days.includes(+box.value);
        changed();
        refresh();
      },
      assign(id, ids, create) {
        if (saving) return false;
        if (create) return add({...blankRoute(create), districts:ids}, undefined, true);
        const item = zones.find(item=>item.data.id===id);
        if (!item || rings.has(id)) return false;
        item.data.districts = [...new Set([...(item.data.districts || []), ...ids])];
        if (item.data.omitDistricts) item.data.omitDistricts = item.data.omitDistricts.filter(key => !ids.includes(key));
        item.editor?.renderDistricts();
        changed();
        refresh();
        return true;
      }
    }, update);
    const controller = new AbortController();
    const { signal } = controller;
    window.addEventListener('beforeunload', event=>{
      if (dirty) { event.preventDefault(); event.returnValue = ''; }
    }, {signal});
    enabled.addEventListener('change',changed,{signal});
    filter.addEventListener('change',refresh,{signal});
    search.addEventListener('input',refresh,{signal});
    $('add-mkad').addEventListener('click',()=>add(mkad,mkad.id),{signal});
    $('add-ckad').addEventListener('click',()=>add(ckad,ckad.id),{signal});
    $('new').addEventListener('click',()=>add(blankRoute({
      name:'', warehouse:filter.value || 'Москва', days:[]
    })),{signal});
    return ()=>controller.abort();
  }
  function read(): Config {
    return { ...(splits.length ? {splits} : {}), enabled:enabled.checked,
      zones:zones.map(item=>item.editor?.read() || item.data) };
  }
  return {
    settings, token, start, read, open, focus, entries, add, error, reset, warehouses,
    get rows(){ return visible; },
    get emptySearch(){ return !search.value.trim(); },
    get current(){ return current?.data.id; },
    get enabled(){ return enabled.checked; },
    get coverage(){ return coverage; },
    get dirty(){ return dirty; },
    get generation(){ return generation; },
    get saving(){ return saving; },
    set saving(busy:boolean){ saving = busy; },
    saved(data:Saved, version:number) {
      settings.revision = data.revision;
      settings.config = data.config;
      if (generation !== version) return notify('Остались несохранённые изменения.');
      reset();
      notify('Сохранено. Расчёт в магазине ' + (enabled.checked ? 'включён.' : 'выключен.'));
    },
    issue(index:number) {
      const row = zones[index];
      if (row) focus(row.data.id);
    }
  };
}
