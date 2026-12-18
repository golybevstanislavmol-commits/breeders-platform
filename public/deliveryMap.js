// Карта открывается только по запросу администратора. Координаты храним в порядке GeoJSON.
// Внешний сервер получает лишь запросы видимых тайлов. Адрес и контур обрабатываются здесь.
(function () {
  'use strict';
  const LIMIT = 500;
  const centers = {
    'Москва': [55.751, 37.618],
    'Санкт-Петербург': [59.939, 30.316],
    'Краснодар': [45.035, 38.975],
  };
  const instances = new WeakMap();
  let leaflet;
  function getLeaflet() {
    if (leaflet) return leaflet;
    const css = document.createElement('link'), js = document.createElement('script');
    css.rel = 'stylesheet';
    css.href = '/vendor/leaflet/leaflet.css';
    js.src = '/vendor/leaflet/leaflet.js';
    leaflet = Promise.all([css, js].map(el => new Promise((resolve, reject) => {
      el.onload = resolve;
      el.onerror = reject;
      document.head.append(el);
    }))).then(() => window.L).catch(error => {
      css.remove();
      js.remove();
      leaflet = null;
      throw error;
    });
    return leaflet;
  }

  const latLng = ([x, y]) => [y, x];
  const coordinates = ({lng, lat}) => [lng, lat].map(n => +n.toFixed(7));
  const isPoint = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)
    && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;
  const equal = (p, q) => p[0] === q[0] && p[1] === q[1];
  function points(data) {
    if (data?.type === 'Feature') data = data.geometry;
    if (data?.type === 'Polygon') {
      if (!Array.isArray(data.coordinates) || data.coordinates.length !== 1)
        throw new Error('В полигоне должен быть один контур без отверстий.');
      data = data.coordinates[0];
    }
    if (!Array.isArray(data)) throw new Error('Используйте GeoJSON Polygon или список пар [долгота, широта].');
    if (data.length > LIMIT + 1) throw new Error('В контуре может быть до 500 точек.');
    if (!data.every(isPoint)) throw new Error('Проверьте координаты. Долгота от −180 до 180, широта от −90 до 90.');
    if (data.length > 1 && equal(data[0], data.at(-1))) data = data.slice(0, -1);
    if (data.length > LIMIT) throw new Error('В контуре может быть до 500 точек.');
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
    for (let i = 0; i < n; i++) {
      const a = ring[i], b = ring[(i+1)%n], next = ring[(i+2)%n];
      if (!side(a,b,next) && (b[0]-a[0])*(next[0]-b[0]) + (b[1]-a[1])*(next[1]-b[1]) <= 0)
        return 'Две стороны контура накладываются друг на друга.';
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n-1) continue;
        const c = ring[j], d = ring[(j+1)%n];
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
    const root = document.createElement('section');
    root.className = 'dm';
    root.innerHTML = `
      <div class="dm-toolbar">
        <b class="dm-count" aria-live="polite"></b>
        <button type="button" data-action="fit" disabled>Обзор</button>
        ${editable ? `<button type="button" data-action="undo" disabled>Отменить шаг</button>
        <button type="button" data-action="clear" class="dm-danger">Очистить</button>
        <button type="button" data-action="delete" class="dm-danger" hidden></button>` : ''}
      </div>
      ${editable ? '<div class="dm-hint">Нажмите на карту, чтобы добавить точку, или на сторону, чтобы разделить её. Точку можно перетащить или выбрать для удаления.</div>' : ''}
      <div class="dm-canvas${editable ? ' dm-edit' : ''}" aria-label="Карта зоны доставки"></div>
      <div role="status" data-info="tiles">Загружаем карту…</div>
      <div role="status" data-info="shape" hidden></div>
      <details class="dm-coords">
        <summary>Координаты и GeoJSON</summary>
        <div class="dm-hint">Порядок координат — долгота, широта. ${editable ? 'Вставьте GeoJSON Polygon или список пар [долгота, широта]. До 500 точек, без отверстий.' : ''}</div>
        <textarea spellcheck="false" aria-label="Контур зоны в GeoJSON" maxlength="80000" ${editable ? '' : 'readonly'}></textarea>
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
    const point = isPoint(options.point) ? options.point.slice() : null;
    const history = [];
    let map, L, layers, observer, shape, destroyed = false, didFit = false;
    let ring = [], selected = -1;

    function resetEditor() {
      editor.removeAttribute('data-dm-pending');
      editor.value = JSON.stringify(ring.length < 3 ? ring : {type:'Polygon', coordinates:[[...ring, ring[0]]]});
      if (editable) message(info('import'), '');
    }
    function fit() {
      if (!map || !canvas.clientWidth) return;
      didFit = true;
      const all = (point ? [...ring, point] : ring).map(latLng);
      if (all.length) map.fitBounds(all, { padding:[35,35], maxZoom:15, animate:false });
      else map.setView(centers[options.warehouse] || centers['Москва'], 10);
    }

    function select(index) {
      selected = index;
      const del = button('delete');
      del.hidden = index < 0;
      del.textContent = 'Удалить точку №' + (index + 1);
      root.querySelectorAll('.dm-vertex').forEach(el => el.classList.toggle('dm-selected', +el.dataset.index === index));
    }

    function vertex(p, index) {
      const icon = L.divIcon({className:'dm-vertex', iconSize:[26,26]});
      const title = 'Точка №' + (index + 1);
      const marker = L.marker(latLng(p), {draggable:true, icon, title, riseOnHover:true}).addTo(layers);
      const el = marker.getElement();
      el.dataset.index = index;
      el.setAttribute('aria-label', title);
      marker.on('click', () => select(selected === index ? -1 : index));
      marker.on('drag', () => {
        if (!shape) return;
        const line = ring.map(latLng);
        line[index] = marker.getLatLng();
        shape.setLatLngs(line);
      });
      marker.on('dragend', () => {
        const updated = ring.slice();
        updated[index] = coordinates(marker.getLatLng());
        if (!isPoint(updated[index])) render();
        else commit(updated);
      });
      el.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(index); }
      });
    }

    function render() {
      const problem = geometryError(ring);
      const hit = !problem && point && position(ring,point);
      find('.dm-count').textContent = 'Точки · ' + ring.length + (editable ? ' / ' + LIMIT : '');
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
      layers.clearLayers();
      shape = null;
      if (ring.length > 1) {
        const path = ring.length >= 3 ? L.polygon : L.polyline;
        shape = path(ring.map(latLng), {
          interactive:false, smoothFactor:0, weight:3, color:problem && ring.length >= 3 ? '#c2410c' : '#1169ab', fillOpacity:0.16,
        }).addTo(layers);
      }
      if (editable) ring.forEach(vertex);
      if (point) L.circleMarker(latLng(point), {
        interactive:false, radius:8, color:'white', weight:3, fillOpacity:1,
        fillColor:!hit ? '#1169ab' : hit === 'внутри контура' ? '#12764a' : '#c2410c',
      }).addTo(layers);
    }

    function commit(next, undo = false) {
      if (!undo) {
        history.push(ring);
        if (history.length > 50) history.shift();
      }
      ring = next;
      render();
      options.onChange?.(ring.map(p => p.slice()));
    }

    function addPoint(event) {
      if (ring.length >= LIMIT) return message(info('shape'), 'В контуре может быть до 500 точек.');
      const p = coordinates(event.latlng);
      if (!isPoint(p) || ring.some(q => equal(q,p))) return;
      // Рядом со стороной вставляем точку между соседними вершинами, в остальных местах продолжаем контур.
      const pixels = ring.map(q => map.latLngToLayerPoint(latLng(q)));
      let index = ring.length, nearest = 9;
      for (let i = 0; i < pixels.length && pixels.length >= 3; i++) {
        const d = L.LineUtil.pointToSegmentDistance(event.layerPoint, pixels[i], pixels[(i+1)%pixels.length]);
        if (d < nearest) { index = i + 1; nearest = d; }
      }
      commit([...ring.slice(0,index), p, ...ring.slice(index)]);
    }

    function setPolygon(data) {
      if (destroyed) return;
      try {
        ring = points(data ?? []);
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
          const data = points(JSON.parse(editor.value));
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

    function start(lib) {
      if (destroyed) return;
      L = lib;
      map = L.map(canvas, {
        center:centers[options.warehouse] || centers['Москва'], zoom:10,
        minZoom:2, maxZoom:19, maxBounds:[[-85,-180],[85,180]], doubleClickZoom:!editable,
        zoomControl:false, zoomAnimation:false, markerZoomAnimation:false,
      });
      L.control.zoom({zoomInTitle:'Приблизить', zoomOutTitle:'Отдалить'}).addTo(map);
      layers = L.layerGroup().addTo(map);
      if (editable) map.on('click', addPoint);
      fit();
      render();
      button('fit').disabled = false;
      const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom:19, noWrap:true, referrerPolicy:'strict-origin', crossOrigin:'anonymous',
        attribution:'© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>',
      });
      let failed = false;
      tiles.on('loading', () => { failed = false; });
      tiles.on('tileerror', () => {
        if (destroyed || failed) return;
        failed = true;
        message(info('tiles'), 'Подложка загрузилась не полностью. Контур и координаты можно проверить без неё.');
        find('details').open = true;
      });
      tiles.on('load', () => { if (!failed) message(info('tiles'), ''); });
      tiles.addTo(map);
      if (window.ResizeObserver) {
        observer = new ResizeObserver(() => {
          if (destroyed || !canvas.clientWidth) return;
          map.invalidateSize();
          if (!didFit) fit();
        });
        observer.observe(canvas);
      }
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      observer?.disconnect();
      map?.remove();
      root.remove();
      instances.delete(element);
    }

    const api = editable ? {destroy, setPolygon} : {destroy};
    instances.set(element, api);
    setPolygon(options.polygon);
    getLeaflet().then(start).catch(() => {
      if (destroyed) return;
      canvas.hidden = true;
      button('fit').disabled = true;
      find('details').open = true;
      message(info('tiles'), 'Карта недоступна. Можно работать с координатами вручную.');
    });
    return api;
  }

  window.deliveryMap = {
    mount: (element, options) => create(element, options, true),
    preview: (element, options) => create(element, options, false),
  };
})();
