// Локальный предпросмотр. В черновик передаём только контур, а не вычисленные полигоны.
(function () {
  'use strict';
  const $ = id => document.getElementById('dc-split-' + id);
  const normal = text => text.trim().toLowerCase().replaceAll('ё','е');
  function outline(rows) {
    const edge = (i,f) => f(...rows.map(r => r.box[i]));
    return {
      box:[edge(0,Math.min),edge(1,Math.min),edge(2,Math.max),edge(3,Math.max)],
      polygons:rows.flatMap(r => r.polygons),
    };
  }
  window.deliverySplitEditor = function (rows, splits, onApply) {
    const dlg = $('dialog'), host = $('map'), info = $('info'), apply = $('apply');
    const name = $('name'), route = $('route');
    const available = 10000 - splits.reduce((n, item) => n + item.polygon.length, 0);
    const multi = rows.length > 1, first = rows[0];
    let shape = [], map, previewed;
    $('title').textContent = multi ? 'Разделить территорию' : 'Разделить район';
    $('origin').textContent = multi ? 'Выбрано территорий · '+rows.length :
      first.region+' · '+first.name+(first.clipped ? ' · за ЦКАД' : '');
    name.setCustomValidity('');
    name.value = multi ? 'Участок '+(splits.length+1) :
      first.name.replace(/ · остаток$/, '').slice(0,100)+' · часть '+(splits.filter(s => s.parent === first.id).length+1);
    name.oninput = () => name.setCustomValidity('');
    function choices(selected) {
      const current = route.value;
      const routes = new Map(selected.flatMap(r => r.hits.map(({zone:z}) => [z.id,z.name])));
      route.replaceChildren(new Option('Оставить прежние правила', ''),
        ...[...routes].map(([id,title]) => new Option('Убрать из «'+title+'»',id)));
      route.disabled = !routes.size;
      if (routes.has(current)) route.value = current;
    }
    function status(text, valid = false) {
      info.textContent = text;
      info.className = valid ? 'da-live' : 'da-note';
      apply.disabled = !valid;
    }
    function preview(polygon) {
      shape = polygon;
      previewed = null;
      map?.preview([]);
      const problem = window.deliveryMap.geometryError(shape);
      if (problem) return status(shape.length ? problem : 'Поставьте на карте минимум три точки.');
      try {
        const { whole,partial } = window.deliveryParts.preview(rows,polygon);
        if (!partial.length) return status(whole.length ?
          'Оставьте часть территории за контуром. Целые районы можно убрать прямо с карты.' :
          'Внутри контура нет площади выбранной территории.');
        if (partial.length+splits.length > 100 || partial.length*shape.length > available)
          return status('Уменьшите число точек или районов. В настройках доступно ещё разделений — '+(100-splits.length)+', точек — '+available+'.');
        choices([...whole,...partial.map(p => p.row)]);
        previewed = { whole,partial };
        map?.preview([...whole,...partial].flatMap(p => p.polygons));
        status(multi ? 'Новых частей · '+partial.length+'   Целиком внутри · '+whole.length :
          'Часть выделена. Остаток сохранит прежние рейсы.',true);
      } catch (e) {
        status(e.message);
      }
    }
    dlg.onclose = () => {
      map?.destroy();
      apply.onclick = dlg.onclose = $('cancel').onclick = null;
    };
    $('cancel').onclick = () => dlg.close();
    choices(rows);
    dlg.showModal();
    status('Поставьте на карте минимум три точки.');
    map = window.deliveryMap.mount(host,{ district:outline(rows),polygon:[],onChange:preview });
    apply.onclick = () => {
      if (!previewed) return;
      if (host.querySelector('[data-dm-pending]')) {
        host.querySelector('[data-dm-pending]').focus();
        return status('Примените введённые координаты или верните текущий контур.',true);
      }
      const label = name.value.trim();
      const names = new Set([...rows,...splits].map(r => normal(r.name)));
      const {whole,partial} = previewed;
      const cuts = partial.map(({row},i) => ({
        id:'part-'+crypto.randomUUID(),parent:row.id,polygon:shape,
        name:partial.length === 1 ? label : (label.slice(0,65)+' · '+(i+1)+' · '+row.name).slice(0,120).trim(),
      }));
      if (!label || cuts.some(c => names.has(normal(c.name)))) {
        name.setCustomValidity('Задайте новой части отдельное название.');
        name.reportValidity();
        return;
      }
      if (onApply(cuts,whole,route.value)) dlg.close();
    };
  };
})();
