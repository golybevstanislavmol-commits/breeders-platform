(function () {
  'use strict';
  const $ = id => document.getElementById('dc-'+id);
  const model = window.deliveryCoverageModel;
  const labels = {
    all:['Все районы','#487494','#344862'],
    full:['Полностью','#22b589','#107657'],
    partial:['Частично','#ffb443','#a86509'],
    empty:['Без маршрута','#f47979','#bc5054'],
    off:['Выключено','#9da8be','#617286'],
    other:['В другие дни','#ced9e4','#92a5ba'],
  };
  const names = ['Пн','Вт','Ср','Чт','Пт','Сб','Вс'];
  const days = list => list.length === 7 ? 'Ежедневно' : list.map(n => names[n-1]).join(', ');
  const key = text => window.deliveryNames.words(text).replace(/[\s-]+/g,' ');
  const collator = new Intl.Collator('ru');
  const short = row => row.name.replace(/^(городской округ|муниципальный округ|район) /i,'')
    .replace(/ (городской округ|муниципальный округ|район)$/i,'');
  const ringColors = { 'mk-mkad':['#8966e4','#4d2e99'], 'mk-ckad':['#369de5','#1368a3'] };
  const describe = row => [row.name, row.ring && row.status === 'full' ? '' : labels[row.status][0],
    row.clipped && 'За ЦКАД', days(row.days)].filter(Boolean).join(' · ');
  function el(tag, text, cls = '') {
    const node = document.createElement(tag);
    if (tag === 'button') node.type = 'button';
    node.textContent = text;
    node.className = cls;
    return node;
  }
  function action(title, cls, fn) {
    const node = el('button',title,cls);
    node.onclick = fn;
    return node;
  }
  async function get(name) {
    const res = await fetch('/districts/'+name+'.json?v=2', {credentials:'omit'});
    if (!res.ok) throw new Error('districts');
    return res.json();
  }

  window.deliveryCoverage = function ({ plan, feeLabel, zones, splits, editAreas, labelReady, open, assign, schedule }) {
    let catalog, atlas, all, visible, rings = [], shown = [], day = 0, filter = 'all', routes, lines, byId, legend;
    const picked = new Set(), buttons = new Map();
    const region = $('region'), store = $('warehouse'), trial = $('trial');
    const target = $('route'), search = $('search');
    const checks = [...$('new').querySelectorAll('input[type=checkbox]')];
    const isNew = () => target.value === '+';
    const isTrial = () => !$('try').hidden && trial.checked;
    const districtName = id => {
      const name = catalog?.byId.get(id)?.name || splits().find(s => s.id === id)?.name;
      return name && splits().some(s => s.parent === id) ? name+' · остаток' : name;
    };
    // У арктических островов широта до 82°. При общем обзоре они сжимают
    // основную часть карты. «Показать все» и поиск сохраняют полные границы.
    function overview(rows) {
      return rows.length > 50 ? rows.filter(r => r.box[3] < 71) : rows;
    }
    function fit(rows, full = false) {
      const list = rows.length ? rows : [...catalog.byId.values()];
      atlas.fit(full ? list : overview(list));
    }
    function routeLabel(z) {
      const flags = [z.warehouse,days(z.days) || 'Нет дней',!z.active && 'Выключен'].filter(Boolean);
      return (z.name || 'Без названия')+' · '+flags.join(' · ');
    }
    function note() {
      $('assignment').hidden = [...picked].some(model.isRing);
      if ($('assignment').hidden) return;
      const zone = routes.find(z => z.id === target.value);
      $('new').hidden = !isNew();
      const unchanged = zone && [...picked].every(id => zone.districts?.includes(id));
      $('assign').disabled = unchanged || !picked.size || !target.value;
      $('assign').textContent = isNew() ? 'Создать черновик' : unchanged ? 'Уже добавлено' : 'Добавить в маршрут';
      $('note').textContent = isNew() ? 'Новый рейс будет выключен. Приём до 14:00 МСК, доставка бесплатная.'
        : zone ? routeLabel(zone)+' · до '+(zone.cutoff || '14:00')+' МСК. Добавится территория вне кольцевых зон.'
        : 'Выберите маршрут или создайте новый для отмеченных районов.';
    }
    function quick(z) {
      const box = el('details','','dc-quick');
      const warehouse = $('store').cloneNode(true);
      warehouse.removeAttribute('id');
      warehouse.setAttribute('aria-label','Склад рейса');
      warehouse.value = z.warehouse;
      const week = $('new').querySelector('fieldset').cloneNode(true);
      const boxes = [...week.querySelectorAll('input')];
      for (const b of boxes) b.checked = z.days.includes(+b.value);
      function field(title,type,value) {
        const label = el('label',title);
        const input = el('input','');
        input.type = type;
        input.value = value ?? '';
        label.append(input);
        return { label,input };
      }
      const time = field('Приём до, МСК','time',z.cutoff);
      const price = field('Доставка, ₽','number',z.price);
      Object.assign(price.input,{ min:0,max:9999999.99,step:0.01,placeholder:'Бесплатно' });
      const active = field('Рейс включён','checkbox','');
      active.input.checked = z.active;
      active.label.className = 'da-toggle';
      const error = el('p','','da-warn');
      const apply = action('Применить к рейсу','da-secondary',() => {
        const selected = boxes.filter(b => b.checked).map(b => +b.value);
        if (!time.input.value || !time.input.reportValidity()) return time.input.focus();
        if (!price.input.reportValidity()) return;
        if (!selected.length && active.input.checked) {
          error.textContent = 'Укажите дни доставки.';
          return;
        }
        schedule(z.id,{days:selected, active:active.input.checked, price:price.input.value,
          warehouse:warehouse.value, cutoff:time.input.value});
        refresh();
      });
      const pair = el('div','','dc-pair');
      pair.append(time.label,price.label);
      box.append(el('summary','Изменить рейс на карте'),
        el('p','Изменения затронут весь рейс. Если оставить цену пустой, доставка будет бесплатной.','da-note'),
        warehouse,week,pair,active.label,error,apply);
      box.ontoggle = () => { if (box.open) $('detail').scrollTop = box.offsetTop - $('detail').offsetTop; };
      return box;
    }
    function afterEdit(ids = []) {
      if (ids.length) {
        picked.clear();
        for (const id of ids) picked.add(id);
        search.value = '';
        target.value = '';
      }
      filter = 'all';
      refresh();
      if (ids.length) fit(ids.map(id => byId.get(id)).filter(Boolean));
      $('detail').scrollTop = 0;
    }
    function removeButton(zone, selection) {
      const ids = selection.map(r => r.id);
      const implicit = selection.filter(r => r.hits.some(h => h.zone === zone && h.implicit)).map(r => r.id);
      const b = action('Убрать из маршрута','da-route-link dc-remove',() => {
        const name = selection.length === 1 ? '«'+selection[0].name+'»' : 'выбранные территории ('+ids.length+')';
        const last = zone.active && !zone.include.length && !zone.polygon?.length &&
          (zone.districts || []).every(id => ids.includes(id));
        if (!confirm('Убрать '+name+' из рейса «'+zone.name+'» в черновике?'+
          (last ? ' Это последняя территория. Рейс будет выключен.' : '')+
          (implicit.length ? ' В пределах исключения перестанут действовать текст и контур этого рейса.' : ''))) return;
        if (editAreas({ remove:{ zoneId:zone.id, ids, implicit } })) afterEdit();
      });
      b.title = zone.name;
      return b;
    }
    function partActions(selection, links) {
      const history = splits(), row = selection[0];
      const title = selection.length > 1 ? 'Разделить территорию' : row.baseId ? 'Разделить дальше' : 'Разделить район';
      const cut = action(title,'da-secondary dc-split',() => {
        if (selection.some(r => !shown.includes(r)) && !confirm('Часть выбора скрыта фильтром. Открыть все выбранные районы?')) return;
        window.deliverySplitEditor(selection,history,(cuts,whole,routeId) => {
          const ids = [...cuts.map(c => c.id), ...whole.map(r => r.id)];
          const remove = { zoneId:routeId,ids:[],implicit:[] };
          for (const {id,parent} of [...cuts,...whole]) {
            const hit = byId.get(parent || id).hits.find(h => h.zone.id === routeId);
            if (!hit) continue;
            remove.ids.push(id);
            if (hit.implicit) remove.implicit.push(id);
          }
          if (whole.length && routeId && !confirm('В контур целиком попали территории ('+whole.length+'). Убрать из выбранного рейса также их?')) return false;
          if (!editAreas({ cuts,remove })) return false;
          afterEdit(ids);
          return true;
        });
      });
      cut.disabled = history.length >= 100;
      links.append(cut);
      if (cut.disabled) links.append(el('span','Достигнут предел в 100 разделений.','da-warn'));
      if (selection.length > 1) return;
      // Соединяем только соседние половины, не затрагивая более поздние разрезы.
      const i = history.findIndex(s => s.id === row.id);
      if (i < 0) return;
      const merge = history[i];
      links.append(el('span','Часть района · '+catalog.byId.get(row.baseId).name,'da-note'));
      if (history.slice(i+1).some(s => s.parent === merge.id || s.parent === merge.parent)) return;
      links.append(action('Объединить с остатком','da-route-link',() => {
        if (!confirm('Вернуть «'+row.name+'» в «'+districtName(merge.parent)+'»? Для всей территории останутся правила остатка. Рейсы, потерявшие последнюю территорию, будут выключены.')) return;
        if (editAreas({ merge })) afterEdit([merge.parent]);
      }));
    }
    function detail() {
      $('detail').hidden = !picked.size;
      if (!picked.size) return;
      const hidden = picked.size - shown.filter(d => picked.has(d.id)).length;
      $('picked').textContent = [...picked].some(model.isRing) ? 'Зона доставки' : 'Выбрано · '+picked.size+(hidden ? ' · вне фильтра '+hidden : '');
      const selection = [...picked].map(id => byId.get(id));
      $('chosen').replaceChildren(...selection.map(row => {
        const b = action(short(row)+' ×','',() => toggle(row.id));
        b.title = row.region+' · '+row.name;
        b.setAttribute('aria-label','Убрать из выбора '+b.title);
        return b;
      }));
      const links = $('links');
      links.replaceChildren();
      if (selection.length === 1) {
        const row = selection[0];
        links.append(el('strong',row.name),el('span',row.region+(row.ring ? '' : ' · '+labels[row.status][0]),'da-note'));
        if (!row.ring && !row.hits.length) links.append(el('span','Склад · '+row.warehouse));
        if (row.clipped) links.append(el('span','Настройки района действуют только за ЦКАД.','da-note'));
        if (!row.ring) partActions(selection,links);
        for (const z of row.omitted) {
          links.append(el('span','Исключено из «'+z.name+'»','da-note'),
            action('Снять исключение','da-route-link',() => {
              if (editAreas({ restore:{ zoneId:z.id, id:row.id } })) afterEdit();
            }));
        }
        for (const h of row.hits) {
          const z = h.zone;
          const rule = { ring:'Единая зона по границе дороги', explicit:'По границе района', polygon:'Внутри контура',
            partial:'Часть контура', district:'Район в списке', city:'Указан город или посёлок' }[h.reason];
          const desc = [z.warehouse,days(z.days) || 'Нет дней',h.simulated ? 'Пробный' : !h.live ? 'Выключен' : '',
            z.cutoff && 'до '+z.cutoff,feeLabel(z.price)].filter(Boolean);
          links.append(action((z.name || 'Новый маршрут')+' →','da-route-link',() => open(z.id)),
            el('span',desc.join(' · ')),
            el('span',[rule,h.label,h.exception && 'Есть исключения'].filter(Boolean).join(' · '),'da-note'),quick(z));
          if (!row.ring) links.append(removeButton(z,selection));
        }
      } else {
        partActions(selection,links);
        const used = selection.filter(r => r.hits.some(h => h.live)).length;
        const common = selection[0].hits.filter(h => selection.every(r => r.hits.some(x => x.zone.id === h.zone.id)));
        const stores = new Set(selection.map(r => r.warehouse));
        if (stores.size > 1) links.append(el('span','Выбраны районы разных складов. Проверьте склад рейса.','da-warn'));
        else if (!common.length) links.append(el('span','Склад · '+selection[0].warehouse));
        for (const {zone:z} of common) links.append(action((z.name || 'Новый маршрут')+' →','da-route-link',() => open(z.id)),
          el('span',routeLabel(z)),quick(z),removeButton(z,selection));
        if (used) links.append(el('span','С действующим рейсом · '+used+'. Проверьте пересечения.','da-warn'));
      }
      note();
    }
    function mark(ids) {
      for (const id of ids) buttons.get(id)?.setAttribute('aria-pressed',String(picked.has(id)));
      atlas.mark(ids);
      $('bulk').textContent = visible.length && visible.every(r => picked.has(r.id)) ? 'Снять видимые' : 'Выбрать все';
      detail();
    }
    function toggle(id) {
      if (!byId.has(id)) return;
      const remove = picked.has(id);
      const old = [];
      if (model.isRing(id) || [...picked].some(model.isRing)) {
        old.push(...picked);
        picked.clear();
        target.value = '';
      }
      if (remove) picked.delete(id);
      else {
        if (!picked.size) {
          const first = byId.get(id);
          $('store').value = store.value || first.hits[0]?.zone.warehouse || first.warehouse;
          for (const c of checks) c.checked = +c.value === day;
        }
        picked.add(id);
      }
      mark([...old,id]);
      $('detail').scrollTop = 0;
    }
    function list() {
      const pos = $('list').scrollTop;
      for (const id of buttons.keys()) if (!model.isRing(id)) buttons.delete(id);
      $('list').replaceChildren(...visible.map(row => {
        const b = action('','dc-result',() => {
          toggle(row.id);
          if (picked.has(row.id)) fit([row]);
        });
        b.setAttribute('aria-pressed',String(picked.has(row.id)));
        b.setAttribute('aria-label',row.region+' · '+describe(row));
        b.dataset.id = row.id;
        const text = el('span','');
        text.append(el('strong',short(row)), el('small', [region.value === row.region ? '' : row.region,
          row.clipped && 'За ЦКАД', labels[row.status][0]].filter(Boolean).join(' · ')));
        const dot = el('i','','dc-dot dc-'+row.status);
        b.append(dot,text,el('b',days(row.days) || '—'));
        buttons.set(row.id,b);
        return b;
      }));
      if (!visible.length) $('list').append(el('p','Ничего не найдено. Измените фильтры.','da-note'));
      $('list').scrollTop = pos;
      $('found').textContent = 'Районы · '+visible.length;
      $('bulk').disabled = !visible.length;
      $('bulk').textContent = visible.length && visible.every(r => picked.has(r.id)) ? 'Снять видимые' : 'Выбрать все';
    }
    function render(recenter = true) {
      const q = key(search.value);
      const subset = all.filter(r => model.inScope(r,region.value,store.value) && (!q || r.search.includes(q)));
      if (!day && filter === 'other') filter = 'all';
      const counts = { all:subset.length };
      for (const row of subset) counts[row.status] = (counts[row.status] || 0) + 1;
      for (const [k,b] of Object.entries(legend)) {
        b.hidden = k === 'other' && !day;
        b.setAttribute('aria-pressed',String(k === filter));
        b.lastChild.textContent = String(counts[k] || 0);
      }
      visible = subset.filter(r => filter === 'all' || filter === r.status);
      const local = !region.value || region.value === 'ЦФО' || region.value === 'Москва' || region.value === 'Московская область';
      const nearby = rings.filter(r => local && r.hits.length && (!q || r.search.includes(q)) &&
        (filter === 'all' || filter === r.status));
      shown = [...visible, ...nearby];
      $('rings').replaceChildren(...rings.filter(r => local && r.hits.length).map(row => {
        const label = row.status === 'full' ? days(row.days) : labels[row.status][0];
        const b = action('', 'dc-ring', () => {
          store.value = '';
          search.value = '';
          region.value = '';
          filter = 'all';
          evaluate(snapshot);
          render(false);
          if (!picked.has(row.id)) toggle(row.id);
          fit([row]);
        });
        b.dataset.ring = row.id;
        b.setAttribute('aria-pressed',String(picked.has(row.id)));
        b.append(el('i','','dc-dot'), el('strong',row.name), el('span',label));
        buttons.set(row.id,b);
        return b;
      }));
      atlas.render(shown,picked,lines);
      if (recenter) fit(shown.length ? shown : subset);
      list();
      detail();
    }
    function evaluate(rows) {
      const group = rows.map(r => {
        const row = model.view(r,store.value,day);
        if (row.baseId) row.name = districtName(row.id);
        const [color,stroke] = row.ring && row.status === 'full'
          ? ringColors[row.id] : labels[row.status].slice(1);
        return { ...row, color, stroke, search:key([row.name,r.region,catalog.byId.get(row.baseId)?.name,...(r.places || []),
          ...r.hits.map(h => h.label || '')].join(' ')) };
      });
      rings = group.filter(r => r.ring);
      all = group.filter(r => !r.ring);
      byId = new Map(group.map(d => [d.id,d]));
      for (const id of picked) if (!byId.has(id)) picked.delete(id);
      lines = routes.filter(z => !model.isRing(z.id) && z.polygon?.length >= 3 && (!store.value || z.warehouse === store.value) &&
        (!day || z.days.includes(day)));
      $('caption').textContent = (isTrial() ? 'Пробный вид с ЦКАД · ' : '') +
        'Регулярные рейсы · '+ (day ? names[day-1] : 'вся неделя')+' · '+(store.value || 'все склады')+
        '. В списке только районы вне кольцевых зон.';
    }
    let snapshot;
    function refresh(reset = false) {
      if (!catalog) return;
      if (reset) {
        picked.clear();
        target.value = '';
        trial.checked = false;
        $('name').value = '';
        if ($('board').closest('#da-coverage').hidden) return;
      }
      routes = zones();
      const ring = routes.find(z => z.id === 'mk-ckad');
      $('try').hidden = !ring || ring.active || !ring.days.length || !(ring.polygon?.length >= 3);
      if ($('try').hidden) trial.checked = false;
      const last = target.value;
      target.replaceChildren(new Option('Выберите маршрут…',''),new Option('+ Новый маршрут','+'),
        ...routes.filter(z => !model.isRing(z.id)).map(z => new Option(routeLabel(z),z.id)));
      if ([...target.options].some(o => o.value === last)) target.value = last;
      let computed;
      try {
        computed = model.build(catalog,routes,isTrial(),splits());
      } catch (e) {
        $('board').hidden = true;
        $('rings').replaceChildren();
        $('info').textContent = 'Проверьте границы в разделе «Зоны и маршруты». '+e.message;
        return;
      }
      if ($('board').hidden) {
        $('board').hidden = false;
        $('info').textContent = '';
      }
      snapshot = [...computed.rings,...computed.rows];
      const unknown = $('unmatched');
      unknown.hidden = !computed.unknown.length;
      unknown.querySelector('summary').textContent = 'Правила вне карты · '+computed.unknown.length;
      unknown.querySelector('div').replaceChildren(...computed.unknown.map(({zone,rule}) =>
        action(rule+' · '+zone.name,'da-route-link',() => open(zone.id))));
      evaluate(snapshot);
      render(false);
    }
    function setup() {
      legend = {};
      for (const [k,[label]] of Object.entries(labels)) {
        const b = action('','dc-filter',() => { filter = k; render(); });
        if (k !== 'all') b.append(el('i','','dc-dot dc-'+k));
        b.append(el('span',label),el('b',''));
        legend[k] = b;
        $('filters').append(b);
      }
      for (const b of $('day').children) b.onclick = () => {
        day = +b.dataset.day;
        for (const btn of $('day').children) btn.setAttribute('aria-pressed',String(b === btn));
        evaluate(snapshot);
        render(false);
      };
      trial.onchange = () => refresh();
      const compatible = () => snapshot.some(r => !r.ring && model.inScope(r,region.value,store.value));
      store.onchange = () => {
        if (!compatible()) region.value = '';
        evaluate(snapshot);
        render();
      };
      region.onchange = () => {
        if (!compatible()) { store.value = ''; evaluate(snapshot); }
        search.value = '';
        render();
      };
      let timer;
      search.oninput = () => {
        clearTimeout(timer);
        timer = setTimeout(() => render(),170);
      };
      $('fit').onclick = () => fit(shown,true);
      $('clear').onclick = () => {
        const ids = [...picked];
        picked.clear();
        mark(ids);
      };
      $('bulk').onclick = () => {
        if ([...picked].some(model.isRing)) $('clear').click();
        const remove = visible.every(row => picked.has(row.id));
        if (!remove && !picked.size && visible.length) toggle(visible[0].id);
        for (const row of visible) remove ? picked.delete(row.id) : picked.add(row.id);
        mark(visible.map(r => r.id));
      };
      target.onchange = note;
      $('assign').onclick = () => {
        if (!picked.size || !target.value || [...picked].some(model.isRing)) return;
        const ids = [...picked];
        const hidden = ids.length - visible.filter(d => picked.has(d.id)).length;
        if (hidden && !confirm('Вне фильтра осталось районов — '+hidden+'. Добавить все выбранные районы ('+ids.length+')?')) return;
        let create;
        if (isNew()) {
          const name = $('name').value.trim();
          if (!name) { $('name').focus(); $('note').textContent = 'Введите название рейса.'; return; }
          const chosen = checks.filter(c => c.checked).map(c => +c.value);
          if (!chosen.length) { $('note').textContent = 'Выберите дни доставки.'; return; }
          create = { name, warehouse:$('store').value, days:chosen };
        }
        const zone = routes.find(z => z.id === target.value);
        if (zone && snapshot.some(d => picked.has(d.id) && d.hits.some(h => h.live && h.zone !== zone)) &&
          !confirm('Есть районы с другим действующим рейсом. При равном приоритете может потребоваться согласование. Добавить в черновик?')) return;
        if (!assign(target.value,ids,create)) return;
        $('detail').scrollTop = 0;
        $('name').value = '';
        target.value = '';
        filter = 'all';
        refresh();
      };
    }
    async function init() {
      try {
        const directory = await get('index');
        const areas = window.unpackDistrict.territories(directory);
        const batches = await Promise.all(areas.map(async ({code,region,group,warehouse}) => {
          const items = await get(code);
          return items.map(d => ({ ...window.unpackDistrict(d,region),group,warehouse }));
        }));
        const rows = batches.flat().sort((a,b) => collator.compare(short(a),short(b)));
        window.deliveryLocal?.index(rows);
        catalog = model.indexDistricts(rows,plan);
        for (const [group,{codes,warehouse}] of Object.entries(directory.groups)) {
          if (codes.length > 1) region.add(new Option(group+' · '+warehouse,group));
        }
        for (const name of Object.values(directory.regions).sort(collator.compare)) region.add(new Option(name,name));
        labelReady();
        $('info').textContent = '';
        $('board').hidden = false;
        atlas = window.deliveryAtlas($('map'),overview(rows),toggle,describe,msg => { $('info').textContent = msg; });
        setup();
        refresh();
        atlas.start();
      } catch {
        $('info').replaceChildren('Не удалось загрузить районы. ',action('Повторить','da-route-link',init));
      }
    }
    init();
    function matches(rule, ids) {
      if (!catalog) return true;
      const roots = new Set(catalog.lookup(rule).map(h => h.id));
      const parents = new Map(splits().map(s => [s.id,s.parent]));
      return ids.some(id => {
        while (parents.has(id)) id = parents.get(id);
        return roots.has(id);
      });
    }
    return { refresh, name:districtName, matches };
  };
})();
