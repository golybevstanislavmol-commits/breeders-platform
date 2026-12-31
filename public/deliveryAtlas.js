(function () {
  'use strict';
  function contains(polygon, [x, y]) {
    let hit = false;
    for (const ring of polygon) {
      for (let i = 1; i < ring.length; i++) {
        const [ax,ay] = ring[i-1], [bx,by] = ring[i];
        if ((ay > y) !== (by > y) && x < (bx-ax)*(y-ay)/(by-ay)+ax) hit = !hit;
      }
    }
    return hit;
  }
  function bounds(rows) {
    const b = rows.map(r => r.box);
    const edge = (i,f) => f(...b.map(x => x[i]));
    return [[edge(0, Math.min),edge(1, Math.min)], [edge(2, Math.max),edge(3, Math.max)]];
  }

  window.deliveryAtlas = function (host, rows, choose, describe, warn) {
    let fitRows = rows, data, selected, active = new Map(), outlines = [];
    let api, map, objects, fallback, timer, observer, pendingDraw;
    const hint = document.getElementById('dc-hover');
    let parts = [];
    function hover(id) {
      hint.hidden = !id || !active.has(id);
      hint.textContent = hint.hidden ? '' : describe(active.get(id));
    }
    function style(id) {
      const row = active.get(id), picked = selected.has(id);
      return {
        fillColor:row.color, fillOpacity:picked ? 0.71 : 0.43,
        strokeColor:picked ? '#003b84' : row.stroke, strokeOpacity:0.94,
        strokeWidth:picked ? 3.5 : row.ring ? 2 : 1.15, zIndex:id === 'mk-mkad' ? 100 : picked ? 50 : 2,
      };
    }
    const local = window.deliveryLocal?.viewport(host, {
      hover, choose, style, label:'Карта районов доставки',
    });
    function fit(list) {
      if (list?.length) fitRows = list;
      const b = bounds(fitRows);
      if (local) return local.fit(b);
      if (map && host.clientWidth) {
        map.container.fitToViewport();
        map.setBounds(b, { zoomMargin:32, preciseZoom:true, checkZoomRange:false, duration:0 });
      } else if (fallback) {
        const [a,c] = b.map(project);
        const pad = Math.max(c[0]-a[0], a[1]-c[1])*0.035;
        fallback.setAttribute('viewBox',[a[0]-pad,c[1]-pad,c[0]-a[0]+2*pad,a[1]-c[1]+2*pad].join(' '));
      }
    }

    // Доступная при сбое API схема из того же набора границ, без второго поставщика карт.
    const project = ([lon,lat]) => [Math.round(lon*10000), Math.round(-lat*17000)];
    function scheme(error) {
      clearTimeout(timer);
      clearTimeout(pendingDraw);
      observer?.disconnect();
      map?.destroy();
      map = objects = null;
      host.replaceChildren();
      const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
      svg.setAttribute('width','100%');
      svg.setAttribute('height','100%');
      host.append(svg);
      fallback = svg;
      paths();
      warn(error?.message === 'key' ? 'Ключ Яндекс Карт не задан. Показана схема районов.' :
        'Яндекс Карты недоступны. На схеме можно выбирать районы. Для повтора обновите страницу.');
      draw();
      fit();
    }
    function paths() {
      const svg = fallback;
      svg.replaceChildren();
      for (const {key,poly} of parts) {
        const path = document.createElementNS(svg.namespaceURI,'path');
        path.setAttribute('d',poly.map(r => 'M'+r.map(p => project(p).join(',')).join('L')+'Z').join(''));
        path.setAttribute('fill-rule','evenodd');
        path.setAttribute('vector-effect','non-scaling-stroke');
        path.dataset.key = key;
        path.onclick = () => choose(key);
        path.onmouseenter = () => hover(key);
        path.onmouseleave = () => hover(null);
        svg.append(path);
      }
    }
    function drawFeatures() {
      pendingDraw = null;
      const features = parts.map(part => ({
        type:'Feature', id:part.id, properties:{},
        geometry:{ type:'Polygon',coordinates:part.poly }, options:style(part.key),
      }));
      if (features.length) objects.add({type:'FeatureCollection', features});
    }
    function draw() {
      hover(null);
      if (fallback) {
        for (const path of fallback.children) {
          const id = path.dataset.key;
          path.style.display = active.has(id) ? '' : 'none';
          if (!active.has(id)) continue;
          const s = style(id);
          path.setAttribute('fill',s.fillColor);
          path.setAttribute('fill-opacity',s.fillOpacity);
          path.setAttribute('stroke',s.strokeColor);
          path.setAttribute('stroke-width',s.strokeWidth);
        }
      }
      if (!objects) return;
      // При быстрой смене фильтров Яндекс ещё убирает предыдущие полигоны
      // во время смены масштаба. Добавляем только последний набор после паузы.
      clearTimeout(pendingDraw);
      objects.removeAll();
      pendingDraw = setTimeout(drawFeatures, 100);
      for (const line of outlines) map.geoObjects.remove(line);
      outlines = [];
      for (const zone of data.lines) {
        const line = new api.Polyline([...zone.polygon,zone.polygon[0]], {}, {
          strokeColor:zone.active ? '#105e90' : '#596579', strokeWidth:2.4,
          strokeStyle:zone.active ? 'solid' : 'shortdash', interactivityModel:'default#transparent',
        });
        outlines.push(line);
        map.geoObjects.add(line);
      }
    }
    function start(ym) {
      api = ym;
      map = new api.Map(host, {center:[37.61,55.75], zoom:6, type:'yandex#map', controls:['zoomControl']},
        {vector:false,minZoom:2,maxZoom:18,yandexMapDisablePoiInteractivity:true});
      objects = new api.ObjectManager({clusterize:false, geoObjectOpenBalloonOnClick:false,
        geoObjectHasBalloon:false, geoObjectHasHint:false, geoObjectCursor:'pointer', viewportMargin:80});
      // У вложенных полигонов Яндекс может вернуть внешнюю зону при клике
      // в её отверстие. Проверяем реальные координаты указателя по кольцам.
      const key = e => {
        const id = String(e.get('objectId')).split(':')[0];
        const point = e.get('coords');
        if (!point) return id;
        for (const zone of ['mk-mkad','mk-ckad']) {
          if (active.get(zone)?.polygons.some(p => contains(p, point))) return zone;
        }
        // Отделённый участок может целиком лежать внутри исходного района.
        // Клик сквозь отверстие должен выбрать внутреннюю часть, даже если
        // менеджер объектов Яндекса вернул внешний полигон.
        const row = active.get(id);
        if (row?.baseId && !row.polygons.some(p => contains(p, point))) {
          for (const other of active.values()) {
            if (other.baseId === row.baseId && other.polygons.some(p => contains(p, point))) return other.id;
          }
          return null;
        }
        return id;
      };
      objects.objects.events.add('click',e => choose(key(e)));
      objects.objects.events.add('mouseenter',e => hover(key(e)));
      objects.objects.events.add('mouseleave',() => hover(null));
      map.geoObjects.add(objects);
      timer = setTimeout(() => { if (host.clientWidth) scheme(); },15000);
      map.layers.events.add('tileloadchange',e => {
        if (e.get('readyTileNumber') > 0) clearTimeout(timer);
      });
      draw();
      fit();
      observer = new ResizeObserver(() => {
        if (map && host.clientWidth) map.container.fitToViewport();
      });
      observer.observe(host);
    }
    return {
      start() { if (local) return fit(); window.deliveryMap.load().then(start).catch(scheme); },
      fit,
      render(list, picked, lines) {
        if (local) {
          selected = picked;
          active = new Map(list.map(row => [row.id, row]));
          return local.coverage(list, lines);
        }
        parts = list.flatMap(r => r.polygons.map((poly,i) => ({ id:r.id + ':' + i, key:r.id, poly })));
        if (fallback) paths();
        selected = picked;
        data = { lines };
        active = new Map(list.map(row => [row.id, row]));
        draw();
      },
      mark(ids) {
        if (local) return local.refresh();
        if (!objects) return draw();
        if (pendingDraw) return;
        for (const part of parts) {
          if (ids.includes(part.key) && active.has(part.key)) objects.objects.setObjectOptions(part.id,style(part.key));
        }
      },
    };
  };
})();
