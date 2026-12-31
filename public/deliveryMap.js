// Только по запросу администратора. API и редактор используют порядок GeoJSON [долгота, широта].
(function () {
  'use strict';
  const centers = {
    'Москва': [37.618, 55.751],
    'Санкт-Петербург': [30.316, 59.939],
    'Краснодар': [38.975, 45.035],
  };
  const instances = new WeakMap();
  let maps, attempt = 0;
  function getMaps(key) {
    if (maps) return maps;
    maps = new Promise((resolve, reject) => {
      // Свои имена для каждой попытки, чтобы запоздавший ответ не открыл другую карту.
      const onload = 'deliveryMapsReady' + ++attempt, onerror = 'deliveryMapsError' + attempt;
      const script = document.createElement('script');
      const timeout = setTimeout(fail, 15000);
      function cleanup() {
        clearTimeout(timeout);
        delete window[onload];
        delete window[onerror];
        script.onerror = null;
      }
      function fail() {
        cleanup();
        script.remove();
        reject(new Error('maps'));
      }
      window[onload] = api => {
        if (!api?.Map) return fail();
        cleanup();
        resolve(api);
      };
      window[onerror] = script.onerror = fail;
      script.async = true;
      script.referrerPolicy = 'strict-origin';
      script.src = 'https://api-maps.yandex.ru/2.1/?' + new URLSearchParams({
        apikey:key, lang:'ru_RU', coordorder:'longlat', onload, onerror,
      });
      document.head.append(script);
    }).catch(error => {
      maps = null;
      throw error;
    });
    return maps;
  }

  const isPoint = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)
    && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;
  const coordinates = p => isPoint(p) ? p.map(n => +n.toFixed(7)) : null;
  const equal = (p, q) => p[0] === q[0] && p[1] === q[1];
  const path = line => line.length < 3 ? line : [[...line, line[0]]];
  function distance([x, y], [a, b], [c, d]) {
    const dx = c-a, dy = d-b;
    const t = Math.max(0, Math.min(1, ((x-a)*dx+(y-b)*dy) / (dx*dx+dy*dy || 1)));
    return Math.hypot(x-a-t*dx, y-b-t*dy);
  }
  function points(data, limit) {
    if (data?.type === 'Feature') data = data.geometry;
    if (data?.type === 'Polygon') {
      if (!Array.isArray(data.coordinates) || data.coordinates.length !== 1)
        throw new Error('В полигоне должен быть один контур без отверстий.');
      data = data.coordinates[0];
    }
    if (!Array.isArray(data)) throw new Error('Используйте GeoJSON Polygon или список пар [долгота, широта].');
    if (data.length > limit + 1) throw new Error('В контуре может быть до ' + limit + ' точек.');
    if (!data.every(isPoint)) throw new Error('Проверьте координаты. Долгота от −180 до 180, широта от −90 до 90.');
    if (data.length > 1 && equal(data[0], data.at(-1))) data = data.slice(0, -1);
    if (data.length > limit) throw new Error('В контуре может быть до ' + limit + ' точек.');
    return data.map(p => p.slice());
  }

  function geometryError(ring) {
    const n = ring.length;
    if (n < 3) return 'Для контура нужны хотя бы три точки.';
    if (new Set(ring.map(p => p.join(','))).size < n) return 'В контуре есть одинаковые точки.';
    // Такой же допуск на коллинеарность, как при сохранении в src/delivery/config.js.
    const side = (a,b,c) => {
      const cross = (b[0]-a[0]) * (c[1]-a[1]) - (c[0]-a[0]) * (b[1]-a[1]);
      return Math.abs(cross) < 1e-12 ? 0 : Math.sign(cross);
    };
    const spans = (a,b,c,d) => Math.max(a,b) >= Math.min(c,d) && Math.max(c,d) >= Math.min(a,b);
    const edges = [];
    for (let i = 0; i < n; i++) {
      const a = ring[i], b = ring[(i+1)%n], next = ring[(i+2)%n];
      if (!side(a,b,next) && (b[0]-a[0])*(next[0]-b[0]) + (b[1]-a[1])*(next[1]-b[1]) <= 0)
        return 'Две стороны контура накладываются друг на друга.';
      edges.push({i, a, b, left:Math.min(a[0],b[0]), right:Math.max(a[0],b[0])});
    }
    edges.sort((a,b) => a.left - b.left);
    for (let i = 0; i < n; i++) {
      const {a,b,right} = edges[i];
      for (let j = i + 1; j < n && edges[j].left <= right; j++) {
        const gap = Math.abs(edges[i].i - edges[j].i);
        if (gap === 1 || gap === n-1) continue;
        const {a:c,b:d} = edges[j];
        if (spans(a[0],b[0],c[0],d[0]) && spans(a[1],b[1],c[1],d[1]) &&
          side(a,b,c)*side(a,b,d) <= 0 && side(c,d,a)*side(c,d,b) <= 0)
          return 'Стороны контура пересекаются. Переместите одну из точек.';
      }
    }
    return '';
  }

  // То же правило границы, что и в src/delivery/engine.js. Эта проверка касается только геометрии.
  function position(ring, [lon,lat]) {
    const eps = 1e-8;
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [x,y] = ring[j], [u,v] = ring[i];
      if (lon >= Math.min(x,u)-eps && lon <= Math.max(x,u)+eps &&
          lat >= Math.min(y,v)-eps && lat <= Math.max(y,v)+eps &&
          Math.abs((lon-x)*(v-y) - (lat-y)*(u-x)) <= eps * Math.hypot(u-x,v-y)) return 'на границе контура';
      if ((y > lat) !== (v > lat) && lon < x + (u-x)*(lat-y)/(v-y)) inside = !inside;
    }
    return inside ? 'внутри контура' : 'вне контура';
  }

  function message(el, text, good = false) {
    el.hidden = !text;
    el.className = 'dm-message ' + (good ? 'dm-ok' : 'dm-warn');
    el.textContent = text;
  }

  function create(element, options, editable) {
    instances.get(element)?.destroy();
    const district = editable && options.district;
    const limit = district ? 500 : 2500;
    const root = document.createElement('section');
    root.className = 'dm';
    root.innerHTML = `
      <div class="dm-toolbar">
        <b class="dm-count" aria-live="polite"></b>
        <button type="button" data-action="fit" disabled>Обзор</button>
        ${editable ? `<button type="button" data-action="edit" aria-pressed="false" hidden>Править границу</button>
        <button type="button" data-action="undo" disabled>Отменить шаг</button>
        <button type="button" data-action="clear" class="dm-danger">Очистить</button>
        <button type="button" data-action="delete" class="dm-danger" hidden></button>` : ''}
      </div>
      ${district ? '<div class="dm-hint">Фиолетовым показаны границы. Нажимайте на карту, чтобы обвести участок. Зелёным выделится то, что попадёт в новую часть.</div>' : ''}
      ${editable && !district ? '<div class="dm-hint dm-draw-hint">Нажмите на карту, чтобы добавить точку, или на сторону, чтобы разделить её. Точку можно перетащить или выбрать для удаления.</div>' : ''}
      <div class="dm-canvas${editable ? ' dm-edit' : ''}" aria-label="Карта зоны доставки"></div>
      <div role="status" data-info="tiles">Загружаем карту…</div>
      <div role="status" data-info="shape" hidden></div>
      <details class="dm-coords">
        <summary>Координаты и GeoJSON</summary>
        <div class="dm-hint">Порядок координат — долгота, широта. ${editable ? 'Вставьте GeoJSON Polygon или список пар [долгота, широта]. До ' + limit + ' точек, без отверстий.' : ''}</div>
        <textarea spellcheck="false" aria-label="Контур зоны в GeoJSON" maxlength="135000" ${editable ? '' : 'readonly'}></textarea>
        ${editable ? `<div class="dm-toolbar">
          <button type="button" class="dm-apply" data-action="apply">Проверить и применить</button>
          <button type="button" data-action="reset">Вернуть текущий контур</button>
        </div><div role="status" data-info="import" hidden></div>` : ''}
      </details>`;
    element.replaceChildren(root);
    const find = css => root.querySelector(css);
    const button = name => find('[data-action="' + name + '"]');
    const info = name => find('[data-info="' + name + '"]');
    const canvas = find('.dm-canvas'), editor = find('textarea');
    const point = !district && isPoint(options.point) ? options.point.slice() : null;
    const history = [];
    const center = centers[options.warehouse] || centers['Москва'];
    let map, mapsApi, vertexLayout, observer, shape, tileTimer, destroyed = false, didFit = false;
    let ring = [], selected = -1, editing = false;
    const handles = new Map();
    let highlighted = [], previewLayers = [];
    const detailed = () => !district && ring.length > 80;
    const hint = editable && find('.dm-draw-hint');
    const drawHint = hint && hint.textContent;

    function resetEditor() {
      editor.removeAttribute('data-dm-pending');
      editor.value = JSON.stringify(ring.length < 3 ? ring : {type:'Polygon', coordinates:[[...ring, ring[0]]]});
      if (editable) message(info('import'), '');
    }
    function fit() {
      if (!map || !canvas.clientWidth) return;
      didFit = true;
      if (district) {
        const [west,south,east,north] = district.box;
        return map.setBounds([[west,south],[east,north]], {
          zoomMargin:35, preciseZoom:true, checkZoomRange:false, duration:0,
        });
      }
      const all = point ? [...ring, point] : ring;
      if (!all.length) return map.setCenter(center, 10);
      if (all.length === 1) return map.setCenter(all[0], 15);
      if (map.local) return map.fit(all);
      const bounds = mapsApi.util.bounds, projection = map.options.get('projection');
      const view = bounds.getCenterAndZoom(bounds.fromPoints(all, projection), map.container.getSize(),
        projection, {margin:35});
      map.setCenter(view.center, Math.min(15, view.zoom));
    }

    function overlay(polygons, color, opacity, zIndex) {
      return polygons.map(poly => {
        const layer = new mapsApi.Polygon(poly, {}, {
          interactivityModel:'default#transparent', zIndex,
          strokeColor:color, strokeWidth:2, fillColor:color, fillOpacity:opacity,
        });
        map.geoObjects.add(layer);
        return layer;
      });
    }

    function preview(polygons = []) {
      if (!district || destroyed) return;
      highlighted = polygons;
      if (!map) return;
      if (map.local) return map.preview(polygons);
      for (const layer of previewLayers) map.geoObjects.remove(layer);
      previewLayers = overlay(polygons, '#00995d', 0.48, 2);
    }

    function select(index) {
      selected = index;
      if (map?.local) map.select(index);
      const del = button('delete');
      del.hidden = index < 0;
      del.textContent = 'Удалить точку №' + (index + 1);
      root.querySelectorAll('.dm-vertex').forEach(el => el.setAttribute('aria-pressed', String(+el.dataset.index === index)));
    }

    function vertex(p, index) {
      const title = 'Точка №' + (index + 1);
      const marker = new mapsApi.Placemark(p.slice(), {index, hintContent:title}, {
        draggable:true, iconLayout:vertexLayout, hasBalloon:false, cursor:'grab',
        iconShape:{type:'Circle', coordinates:[0,0], radius:13},
      });
      marker.events.add('click', event => {
        event.stopPropagation();
        select(selected === index ? -1 : index);
      });
      marker.events.add('drag', () => {
        if (!shape) return;
        const line = ring.slice();
        line[index] = marker.geometry.getCoordinates();
        shape.geometry.setCoordinates(path(line));
      });
      marker.events.add('dragend', () => {
        const updated = ring.slice();
        updated[index] = coordinates(marker.geometry.getCoordinates());
        if (!updated[index] || equal(updated[index], p)) render();
        else commit(updated);
      });
      map.geoObjects.add(marker);
      handles.set(index, marker);
    }

    // У ЦКАД больше двух тысяч вершин. В обзоре показываем только контур.
    // При редактировании создаём метки только для видимой части дороги.
    function showHandles() {
      if (!editable || !map) return;
      const large = detailed(), canEdit = !large || editing;
      const zoomIn = large && map.getZoom() < 13;
      button('edit').hidden = !large;
      button('edit').textContent = editing ? 'Завершить правку' : 'Править границу';
      button('edit').setAttribute('aria-pressed', String(editing));
      button('clear').hidden = !canEdit;
      canvas.classList.toggle('dm-edit', canEdit);
      if (hint) hint.textContent = !large ? drawHint : !editing
        ? 'Можно приближать и перемещать карту. Для изменения контура нажмите «Править границу».'
        : zoomIn ? 'Нажмите на нужный участок границы, чтобы приблизить его.'
        : 'Перетащите точку или нажмите на линию, чтобы добавить новую. Нажмите на точку для удаления.';
      if (map.local) return map.handles(canEdit && !zoomIn);
      const bounds = large && canEdit && !zoomIn && map.getBounds();
      const visible = ([lon,lat]) => !large || (bounds && lon >= bounds[0][0] &&
        lon <= bounds[1][0] && lat >= bounds[0][1] && lat <= bounds[1][1]);
      for (const [i,marker] of handles) {
        if (visible(ring[i])) continue;
        map.geoObjects.remove(marker);
        handles.delete(i);
        if (selected === i) select(-1);
      }
      if (large && !bounds) return;
      ring.forEach((p,i) => { if (!handles.has(i) && visible(p)) vertex(p,i); });
    }

    function render() {
      const problem = geometryError(ring);
      const hit = !problem && point && position(ring,point);
      find('.dm-count').textContent = 'Точки · ' + ring.length + (editable ? ' / ' + limit : '');
      const where = point ? 'Точка ' + point.join(', ') : '';
      if (hit) message(info('shape'), where + ' ' + hit + '.', hit === 'внутри контура');
      else if (point) message(info('shape'), where + '. ' + (ring.length ? problem : 'Контур зоны не задан.'));
      else message(info('shape'), ring.length ? problem : '');
      if (!editor.hasAttribute('data-dm-pending')) resetEditor();
      if (editable) {
        select(-1);
        button('clear').disabled = !ring.length;
        button('undo').disabled = !history.length;
      }
      if (!map) return;
      const color = problem && ring.length >= 3 ? '#c2410c' : '#1169ab';
      const dot = !hit ? '#1169ab' : hit === 'внутри контура' ? '#12764a' : '#c2410c';
      if (map.local) {
        map.shape(ring, color, dot);
        return showHandles();
      }
      if (district) {
        // Граница района не меняется при добавлении вершин.
        for (const marker of handles.values()) map.geoObjects.remove(marker);
        if (shape) map.geoObjects.remove(shape);
      } else map.geoObjects.removeAll();
      handles.clear();
      shape = null;
      if (ring.length > 1) {
        const Shape = ring.length >= 3 ? mapsApi.Polygon : mapsApi.Polyline;
        shape = new Shape(path(ring.map(p => p.slice())), {}, {
          interactivityModel:'default#transparent', strokeWidth:3, strokeColor:color,
          fillColor:color, fillOpacity:district ? 0.07 : 0.16,
          ...(district ? { zIndex:3 } : {}),
        });
        map.geoObjects.add(shape);
      }
      showHandles();
      if (point) map.geoObjects.add(new mapsApi.Placemark(point.slice(), {}, {
        preset:'islands#circleIcon', interactivityModel:'default#transparent',
        iconColor:dot,
      }));
    }

    function commit(next, undo = false) {
      if (!undo) {
        history.push(ring);
        if (history.length > 50) history.shift();
      }
      ring = next;
      preview();
      render();
      options.onChange?.(ring.map(p => p.slice()));
    }

    function addPoint(event) {
      if (detailed() && !editing) return;
      const p = coordinates(map.local ? event : event.get('coords'));
      if (p && detailed() && map.getZoom() < 13) return map.setCenter(p, 14);
      if (ring.length >= limit) return message(info('shape'), 'В контуре может быть до ' + limit + ' точек.');
      if (!p || ring.some(q => equal(q,p))) return;
      // Рядом со стороной вставляем точку между соседними вершинами, в остальных местах продолжаем контур.
      const projection = !map.local && map.options.get('projection'), zoom = map.getZoom();
      const pixel = map.local ? map.pixel : q => projection.toGlobalPixels(q, zoom);
      const pixels = ring.map(pixel), click = pixel(p);
      let index = -1, nearest = detailed() ? 14 : 9;
      for (let i = 0; i < pixels.length && pixels.length >= 3; i++) {
        const d = distance(click, pixels[i], pixels[(i+1)%pixels.length]);
        if (d < nearest) { index = i + 1; nearest = d; }
      }
      if (index === -1) {
        if (detailed()) return;
        index = ring.length;
      }
      commit([...ring.slice(0,index), p, ...ring.slice(index)]);
    }

    function setPolygon(data) {
      if (destroyed) return;
      try {
        ring = points(data ?? [], limit);
        preview();
        editing = false;
        resetEditor();
        history.length = 0;
        render();
        fit();
      } catch (error) {
        message(info('shape'), error.message);
        find('details').open = true;
      }
    }

    button('fit').onclick = fit;
    if (editable) {
      button('edit').onclick = () => { editing = !editing; showHandles(); };
      button('clear').onclick = () => {
        if (ring.length && window.confirm('Удалить все точки контура?')) commit([]);
      };
      button('delete').onclick = () => {
        if (selected >= 0) commit(ring.filter((_, i) => i !== selected));
      };
      button('undo').onclick = () => { if (history.length) commit(history.pop(), true); };
      button('reset').onclick = resetEditor;
      editor.oninput = () => {
        editor.setAttribute('data-dm-pending', '');
        message(info('import'), 'Текст изменён. Примените его, чтобы обновить контур.');
      };
      button('apply').onclick = () => {
        try {
          const data = points(JSON.parse(editor.value), limit);
          const error = geometryError(data);
          if (error) throw new Error(error);
          editor.removeAttribute('data-dm-pending');
          commit(data);
          fit();
          message(info('import'), 'Контур проверен и добавлен в черновик.', true);
        } catch (error) {
          message(info('import'), error instanceof SyntaxError ? 'Проверьте синтаксис JSON.' : error.message);
        }
      };
    }

    function waitForTiles() {
      if (tileTimer) return;
      tileTimer = setTimeout(() => {
        tileTimer = null;
        if (destroyed || !canvas.clientWidth) return;
        message(info('tiles'), 'Карта загрузилась не полностью. Контур и координаты можно проверить вручную.');
        find('details').open = true;
      }, 12000);
    }

    function tilesChanged(event) {
      const total = event.get('totalTileNumber');
      if (!total || event.get('readyTileNumber') !== total) return waitForTiles();
      clearTimeout(tileTimer);
      tileTimer = null;
      message(info('tiles'), '');
    }

    function start(api) {
      if (destroyed) return;
      mapsApi = api;
      // В API 2.1 границы −180° и +180° совпадают. Такое ограничение
      // переносит карту на линию перемены дат и принудительно увеличивает масштаб.
      map = new api.Map(canvas, {center, zoom:10, type:'yandex#map', controls:['zoomControl']}, {
        minZoom:2, maxZoom:19, vector:false,
        yandexMapDisablePoiInteractivity:true,
      });
      if (editable) {
        vertexLayout = api.templateLayoutFactory.createClass(
          '<div class="dm-vertex" role="button" tabindex="0" aria-pressed="false" ' +
          'data-index="{{ properties.index }}" aria-label="{{ properties.hintContent }}"></div>');
        canvas.addEventListener('keydown', event => {
          if (!event.target.classList.contains('dm-vertex') || !['Enter',' '].includes(event.key)) return;
          event.preventDefault();
          event.stopPropagation();
          const index = +event.target.dataset.index;
          select(selected === index ? -1 : index);
        });
        map.behaviors.disable('dblClickZoom');
        map.events.add('click', addPoint);
        map.events.add('boundschange', () => { if (editing && detailed()) showHandles(); });
      }
      map.layers.events.add('tileloadchange', tilesChanged);
      if (district) {
        overlay(district.polygons, '#783bc5', 0.17, 1);
        preview(highlighted);
      }
      waitForTiles();
      fit();
      render();
      button('fit').disabled = false;
      if (window.ResizeObserver) {
        observer = new ResizeObserver(() => {
          if (destroyed || !canvas.clientWidth) return;
          map.container.fitToViewport();
          if (!didFit) fit();
        });
        observer.observe(canvas);
      }
    }

    function stop() {
      observer?.disconnect();
      clearTimeout(tileTimer);
      handles.clear();
      map?.destroy();
      map = null;
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      stop();
      root.remove();
      instances.delete(element);
    }

    function fallback(reason) {
      if (destroyed) return;
      stop();
      canvas.hidden = true;
      button('fit').disabled = true;
      for (const node of root.querySelectorAll('.dm > .dm-hint')) node.hidden = true;
      find('details').open = true;
      message(info('tiles'), reason + ' Можно работать с координатами вручную.');
    }

    const api = editable ? {destroy, setPolygon, preview} : {destroy};
    instances.set(element, api);
    setPolygon(options.polygon);
    const key = document.getElementById('delivery-yandex-map')?.dataset.key?.trim();
    if (window.deliveryLocal) {
      map = window.deliveryLocal.viewport(canvas, {
        label:canvas.getAttribute('aria-label'), district, point,
        click:editable ? addPoint : null,
        select:index => select(selected === index ? -1 : index),
        move(index, value) {
          const updated = ring.slice();
          updated[index] = coordinates(value);
          if (updated[index] && !equal(updated[index],ring[index])) commit(updated);
          else render();
        },
        viewChanged() {
          if (!didFit) fit();
          if (editable && editing && detailed()) showHandles();
        },
      });
      button('fit').disabled = false;
      message(info('tiles'), '');
      fit();
      render();
    } else if (key) getMaps(key).then(start).catch(() => fallback('Не удалось загрузить Яндекс Карты. Проверьте соединение и настройки ключа для домена.'));
    else fallback('Для Яндекс Карт добавьте ключ JavaScript API в YANDEX_MAPS_KEY.');
    return api;
  }

  window.deliveryMap = {
    geometryError,
    load() {
      const key = document.getElementById('delivery-yandex-map')?.dataset.key?.trim();
      return key ? getMaps(key) : Promise.reject(new Error('key'));
    },
    mount: (element, options) => create(element, options, true),
    preview: (element, options) => create(element, options, false),
  };
})();
