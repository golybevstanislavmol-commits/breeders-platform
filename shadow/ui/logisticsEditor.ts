import type {Point} from './LogisticsMap';
import {byId as $, messageOf, type Areas, type Ring, type Route, type Zone} from './logisticsModel';

export type Editor = ReturnType<typeof createEditor>;
type Context = {
  zone: Zone;
  ring: Ring | undefined;
  changed():void;
  refresh():void;
  focus():void;
  name(id:string):string|undefined;
  editAreas(edit:Areas):void;
  remove():void;
  duplicate(zone:Zone):void;
  error(text:string):void;
};

function chip(text:string) {
  const node = document.createElement('button');
  node.type='button';
  node.textContent=text;
  return node;
}

// Карта загружается только после команды пользователя.
function mapButton(button:HTMLButtonElement, host:HTMLElement, mount:()=>{destroy():void}) {
  let map:{destroy():void}|null=null;
  function close() {
    map?.destroy();
    map = null;
    host.replaceChildren();
    host.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    button.textContent = 'Открыть карту';
  }
  button.onclick = () => {
    if (!host.hidden) {
      if (host.querySelector('[data-dm-pending]') && !confirm('Закрыть карту и отменить неприменённый ввод координат?')) return;
      close();
      return;
    }
    host.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    button.textContent = 'Скрыть карту';
    try { map = mount(); }
    catch (error) {
      close();
      button.textContent = messageOf(error) === 'polygon' ? 'Проверьте координаты' : 'Карта недоступна · повторить';
    }
  };
  return close;
}
function polygon(input:HTMLTextAreaElement): Point[] | null {
  let points;
  try { points = JSON.parse(input.value.trim() || '[]'); } catch { return null; }
  return Array.isArray(points) && points.length <= 2500 && points.every(p =>
    Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) &&
    Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90) ? points : null;
}

function calendar(section:HTMLElement, initial:string[], changed:()=>void) {
  const list = section.querySelector('.da-chips')!;
  const field = section.querySelector('input')!;
  const dates = new Set(initial);
  const sorted = () => Array.from(dates).sort();
  function draw() {
    list.replaceChildren(...sorted().map(day => {
      const remove = chip(day.split('-').reverse().join('.') + ' ×');
      remove.setAttribute('aria-label', 'Удалить дату ' + day);
      remove.onclick = () => { dates.delete(day); draw(); changed(); };
      return remove;
    }));
  }
  section.querySelector('button')!.onclick = () => {
    if (!field.value || !field.checkValidity()) { field.focus(); return; }
    dates.add(field.value);
    field.value = '';
    draw();
    changed();
  };
  draw();
  return sorted;
}

// У каждого открытого маршрута свой редактор. Смена вкладки, склада или
// маршрута сохраняет даже ещё невалидный текст и незаконченный контур.
export function createEditor({zone:z, ring, changed, refresh, focus, name:districtName, editAreas, remove, duplicate, error}:Context) {
  const panel = $<HTMLTemplateElement>('template').content.firstElementChild!.cloneNode(true) as HTMLElement;
  const filter = $<HTMLSelectElement>('filter');
  const search = $<HTMLInputElement>('search');
  $('zone').append(panel);
  const find = <T extends HTMLElement = HTMLElement>(s:string) => panel.querySelector<T>(s)!;
  function field(key:'include'|'exclude'):HTMLTextAreaElement;
  function field(key:'warehouse'):HTMLSelectElement;
  function field(key:string):HTMLInputElement;
  function field(key:string) { return find<HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement>('[name="' + key + '"]'); }
  const week = Array.from(panel.querySelectorAll<HTMLInputElement>('[name="days"]'));
  for (const key of ['name', 'warehouse', 'priority', 'cutoff', 'price', 'min', 'freeFrom'] as const) {
    field(key).value = String(z[key] ?? '');
  }
  for (const key of ['include', 'exclude'] as const) field(key).value = z[key].join('\n');
  week.forEach(box => { box.checked = z.days.includes(+box.value); });
  field('active').checked = z.active;
  find('[data-ckad]').hidden = !ring;
  if (ring) {
    field('include').disabled = true;
    field('include').placeholder = 'Только по границе на карте';
    field('priority').disabled = true;
    find('[data-ring-label]').textContent = ring.label;
    find<HTMLAnchorElement>('[data-ring-file]').href = '/' + ring.file;
    find('[data-duplicate]').hidden = true;
  }
  function renderDistricts() {
    const omitted = find('[data-omitted]');
    omitted.hidden = !z.omitDistricts?.length;
    omitted.querySelector('.da-chips')!.replaceChildren(...(z.omitDistricts || []).map(id => {
      const name = districtName(id) || 'Район №' + id;
      const btn = chip(name + ' ×');
      btn.setAttribute('aria-label', 'Снять исключение ' + name);
      btn.onclick = () => editAreas({ restore:{ zoneId:z.id, id } });
      return btn;
    }));
    const host = find('[data-assigned]');
    host.hidden = !z.districts?.length;
    host.querySelector('.da-chips')!.replaceChildren(...(z.districts || []).map(id => {
      const name = districtName(id) || 'Район №' + id;
      const btn = chip(name + ' ×');
      btn.setAttribute('aria-label', 'Убрать из маршрута ' + name);
      btn.onclick = () => {
        z.districts = (z.districts || []).filter(k => k !== id);
        renderDistricts();
        changed();
      };
      return btn;
    }));
  }
  renderDistricts();
  const closed = calendar(find('[data-calendar="closed"]'), z.closed, changed);
  const extra = calendar(find('[data-calendar="extra"]'), z.extra, changed);
  const coords = find<HTMLTextAreaElement>('.da-coords textarea');
  const mapHost = find('[data-map]');
  const mapToggle = find<HTMLButtonElement>('[data-map-toggle]');
  function describePolygon(points:Point[]|null) {
    find('[data-vertices]').textContent = !points ? 'Проверьте координаты'
      : points.length ? 'Точек на границе · ' + points.length : 'Граница не задана';
    if (ring) {
      const preset = JSON.stringify(points) === ring.original;
      const restore = find('[data-restore]');
      restore.hidden = preset && !mapHost.querySelector('[data-dm-pending]');
      restore.textContent = (points?.length ? 'Вернуть границу ' : 'Нанести границу ') + ring.title;
      find('[data-outline]').textContent = preset ? 'Граница нанесена по середине между проезжими частями. Проверьте адреса у развязок.'
        : points?.length ? 'Свой контур. Можно вернуть исходную границу, сохранив расписание и тариф.' : 'Для этой зоны доступна готовая граница.';
    }
  }
  function writePolygon(points:Point[]) {
    coords.value = points.length ? JSON.stringify(points) : '';
    describePolygon(points);
  }
  writePolygon(z.polygon);
  const closeMap = mapButton(mapToggle, mapHost, () => {
    const points = polygon(coords);
    if (!points) {
      find<HTMLDetailsElement>('.da-coords').open = true;
      coords.focus();
      throw new Error('polygon');
    }
    return window.deliveryMap.mount(mapHost, {
      warehouse: field('warehouse').value, polygon: points,
      onChange: points => { writePolygon(points); changed(); },
    });
  });
  mapToggle.addEventListener('click', () => { find('.da-coords').hidden = !mapHost.hidden; });
  if (ring) find('[data-restore]').onclick = () => {
    if ((coords.value.trim() || mapHost.querySelector('[data-dm-pending]')) &&
      !confirm('Заменить текущий контур исходной границей ' + ring.title + ' в черновике? Остальные поля сохранятся.')) return;
    if (!mapHost.hidden) closeMap();
    writePolygon(ring.preset.polygon);
    changed();
    mapToggle.click();
  };
  field('warehouse').onchange = () => {
    if (!mapHost.hidden && !mapHost.querySelector('[data-dm-pending]')) { closeMap(); mapToggle.click(); }
    if (filter.value) filter.value = field('warehouse').value;
    refresh();
  };
  panel.addEventListener('input', event => {
    if (!(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement)) return;
    if (mapHost.contains(event.target)) {
      if (event.target.tagName === 'TEXTAREA') changed();
      return;
    }
    if (event.target === coords) describePolygon(polygon(coords));
    changed();
    if (['name', 'active', 'days', 'priority'].includes(event.target.name)) {
      if (event.target.name === 'name') search.value = '';
      refresh();
    }
  });

  const days = () => week.filter(box => box.checked).map(box => +box.value);
  const summary = () => ({ ...(z.districts?.length ? { districts:[...z.districts] } : {}),
    ...(z.omitDistricts?.length ? { omitDistricts:[...z.omitDistricts] } : {}),
    name: field('name').value.trim(), warehouse: field('warehouse').value,
    priority: +field('priority').value, days: days(), active: field('active').checked });
  const rules = (key:'include'|'exclude') => field(key).value.split('\n').map(s => s.trim()).filter(Boolean);
  // Сводка доступна даже во время рисования контура или заполнения полей.
  // Не вызываем read(), который сообщает об ошибках и переводит фокус.
  function inspect():Route {
    const price = field('price');
    return { ...z, ...summary(), cutoff:field('cutoff').value, include: rules('include'), exclude: rules('exclude'),
      polygon: polygon(coords), pending: !!mapHost.querySelector('[data-dm-pending]'),
      price: !price.validity.valid ? NaN : price.value === '' ? null : price.valueAsNumber };
  }
  function read(): Zone {
    const name = summary().name || 'Новый маршрут';
    function invalid(input:HTMLElement, text:string):never {
      focus();
      if (input === coords && mapHost.hidden) find<HTMLDetailsElement>('.da-coords').open = true;
      const target = input === coords && !mapHost.hidden ? mapToggle : input;
      target.focus();
      target.scrollIntoView({ block: 'center' });
      throw new Error(name + '. ' + text);
    }
    for (const input of panel.querySelectorAll<HTMLInputElement>('.da-fields input')) {
      if (!input.validity.valid) invalid(input, input.validationMessage);
    }
    if (!summary().name) invalid(field('name'), 'Укажите название.');
    for (const k of ['closed', 'extra']) {
      if (field(k).value) invalid(field(k), 'Добавьте выбранную дату или очистите поле.');
    }
    const skip = closed(), add = extra();
    if (skip.some(d => add.includes(d))) invalid(field('extra'), 'Дата одновременно исключена и добавлена.');
    const points = polygon(coords);
    if (mapHost.querySelector('[data-dm-pending]')) invalid(coords, 'Проверьте и примените текст координат на карте.');
    if (!points || (points.length && points.length < 3)) invalid(coords, 'Нужны от 3 до 2500 точек в формате JSON или пустое поле.');
    const result = summary();
    if (result.active) {
      if (!result.days.length) invalid(week[0]!, 'Выберите дни доставки.');
      if (ring && !points.length) invalid(coords, 'Для ' + ring.title + ' нужна граница зоны.');
      if (!points.length && !rules('include').length && !z.districts?.length) invalid(field('include'), 'Укажите адреса или границу зоны.');
    }
    const number = (k:string) => field(k).value === '' ? null : field(k).valueAsNumber;
    return { id: z.id, ...result, polygon: points, include: rules('include'), exclude: rules('exclude'),
      min: number('min'), price: number('price'), freeFrom: number('freeFrom'),
      cutoff: field('cutoff').value, closed: skip, extra: add };
  }
  find('[data-delete]').onclick = () => {
    if (!confirm('Удалить маршрут «' + (summary().name || 'Без названия') + '» из черновика?')) return;
    remove();
  };
  find('[data-duplicate]').onclick = () => {
    try {
      const copy = read();
      duplicate({ ...copy, active: false, name: ('Копия · ' + copy.name).slice(0, 120) });
    } catch (e) { error(messageOf(e)); }
  };
  return { panel, read, summary, inspect, field, renderDistricts, remove() { closeMap(); panel.remove(); } };
}
