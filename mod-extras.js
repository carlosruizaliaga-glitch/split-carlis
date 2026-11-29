// Servicios externos gratuitos: precio de la luz (REE), tiempo y ciudades (Open-Meteo), festivos (Nager.Date),
// tipos de cambio (Frankfurter/BCE), gasolineras (Ministerio), productos por código de barras (Open Food Facts),
// precios de la comunidad (Open Prices), recetas (TheMealDB) y lectura de tickets (OCR.space).
// Todo se guarda en el móvil con caducidad: la app funciona igual sin conexión y no se abusa de los servicios.
(function () {
  'use strict';
  const App = window.App, S = App.S;
  const esc = App.esc;
  const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
  const H = 3600000;
  const putSettings = patch => S.put('settings', Object.assign({}, S.get('settings') || App.D.settings, patch));
  const loc = () => App.settings().location || null; // { name, lat, lon, region, province }
  const getJSON = async (url, opts) => { const r = await fetch(url, opts); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };

  // Caché: valor guardado + cuándo. get() es instantáneo (para pintar); refresh() lo actualiza si caducó.
  const C = {
    get: k => (lsGet('splitcarlis.x.' + k, null) || {}).v || null,
    fresh: (k, ttl) => { const c = lsGet('splitcarlis.x.' + k, null); return c && Date.now() - c.t < ttl; },
    set: (k, v) => lsSet('splitcarlis.x.' + k, { t: Date.now(), v })
  };
  let busy = false;
  async function refreshAll(force) {
    if (busy || !navigator.onLine) return;
    busy = true;
    let changed = false;
    const run = async (k, ttl, fn) => {
      if (!force && C.fresh(k, ttl)) return;
      try { const v = await fn(); if (v != null) { C.set(k, v); changed = true; } } catch (e) { console.warn('extras', k, e); }
    };
    const today = App.today(), l = loc();
    await Promise.all([
      run('luz-' + today, 6 * H, fetchLight),
      l ? run('tiempo-' + l.lat + ',' + l.lon, 3 * H, () => fetchWeather(l)) : null,
      run('festivos-' + today.slice(0, 4), 7 * 24 * H, () => getJSON(`https://date.nager.at/api/v3/PublicHolidays/${today.slice(0, 4)}/ES`)),
      run('cambio', 12 * H, fetchRates)
    ]);
    busy = false;
    if (changed && App.started) App.render();
  }

  // ---------- Luz (PVPC, Red Eléctrica) ----------
  async function fetchLight() {
    const d = App.today();
    const j = await getJSON(`https://apidatos.ree.es/es/datos/mercados/precios-mercados-tiempo-real?start_date=${d}T00:00&end_date=${d}T23:59&time_trunc=hour`);
    const pv = (j.included || []).find(x => /PVPC/i.test(x.attributes.title));
    if (!pv) return null;
    return pv.attributes.values.map(v => ({ h: new Date(v.datetime).getHours(), p: v.value / 1000 })); // €/kWh
  }
  // Mejor tramo de 2 horas seguidas desde ahora hasta medianoche.
  function light() {
    const v = C.get('luz-' + App.today());
    if (!v || !v.length) return null;
    const hNow = new Date().getHours(), now = v.find(x => x.h === hNow), avg = v.reduce((a, x) => a + x.p, 0) / v.length;
    let best = null;
    for (let i = 0; i < v.length - 1; i++) {
      if (v[i].h < hNow) continue;
      const p = (v[i].p + v[i + 1].p) / 2;
      if (!best || p < best.p) best = { from: v[i].h, to: v[i + 1].h + 1, p };
    }
    const min = v.reduce((a, x) => x.p < a.p ? x : a, v[0]), max = v.reduce((a, x) => x.p > a.p ? x : a, v[0]);
    return { now, avg, best, min, max, hours: v, cheapNow: now && now.p <= avg * 0.85 };
  }
  const eurKwh = p => p.toLocaleString('es-ES', { minimumFractionDigits: 3, maximumFractionDigits: 3 }) + ' €/kWh';

  // ---------- Tiempo (Open-Meteo) ----------
  async function fetchWeather(l) {
    const j = await getJSON(`https://api.open-meteo.com/v1/forecast?latitude=${l.lat}&longitude=${l.lon}&daily=weathercode,temperature_2m_max,temperature_2m_min,precipitation_probability_max&current=temperature_2m,weathercode&timezone=Europe%2FMadrid&forecast_days=7`);
    return { now: j.current, days: j.daily.time.map((t, i) => ({ date: t, code: j.daily.weathercode[i], max: j.daily.temperature_2m_max[i], min: j.daily.temperature_2m_min[i], rain: j.daily.precipitation_probability_max[i] })) };
  }
  const wxEmoji = c => c === 0 ? '☀️' : c <= 2 ? '🌤️' : c === 3 ? '☁️' : c <= 48 ? '🌫️' : c <= 67 ? '🌧️' : c <= 77 ? '❄️' : c <= 82 ? '🌦️' : '⛈️';
  function weather() { const l = loc(); return l ? C.get('tiempo-' + l.lat + ',' + l.lon) : null; }
  const wxDay = date => { const w = weather(); return w && w.days.find(d => d.date === date); };
  // Recetas de cuchara para el frío y fresquitas para el calor (para «Sugerir la semana»).
  const WARM = /sopa|crema|pur[eé]|lentejas|garbanzos|alubias|cocido|guiso|estofad|caldo|potaje/i;
  const COLD = /ensalada|gazpacho|salmorejo|fr[ií]a|poke|tartar/i;
  function weatherFit(r, date) {
    const d = wxDay(date); if (!d) return 1;
    if (d.max <= 14) return WARM.test(r.name) ? 1.8 : COLD.test(r.name) ? 0.5 : 1;
    if (d.max >= 27) return COLD.test(r.name) ? 1.8 : WARM.test(r.name) ? 0.5 : 1;
    return 1;
  }

  // ---------- Festivos (Nager.Date) ----------
  function holiday(date) {
    const list = C.get('festivos-' + date.slice(0, 4)); if (!list) return null;
    const reg = (loc() || {}).region;
    const h = list.find(x => x.date === date && (!x.counties || (reg && x.counties.includes(reg))));
    return h ? h.localName : null;
  }

  // ---------- Tipos de cambio (Frankfurter / BCE) ----------
  async function fetchRates() {
    const cur = Object.keys(App.rates()).filter(c => c !== 'EUR');
    const j = await getJSON(`https://api.frankfurter.dev/v1/latest?base=EUR&symbols=${cur.join(',')}`);
    // Se guardan en Ajustes (compartido) si cambian algo.
    const old = App.rates(), next = Object.assign({}, old);
    let diff = false;
    Object.entries(j.rates || {}).forEach(([k, v]) => { if (!old[k] || Math.abs(old[k] - v) / v > 0.002) { next[k] = +v.toFixed(4); diff = true; } });
    if (diff) putSettings({ rates: next, ratesDate: j.date });
    return j;
  }
  // Cambio de un día concreto (para gastos con fecha pasada).
  async function rateFor(cur, date) {
    if (!cur || cur === 'EUR') return 1;
    const k = 'fx-' + cur + '-' + date, c = C.get(k);
    if (c) return c;
    const j = await getJSON(`https://api.frankfurter.dev/v1/${date >= App.today() ? 'latest' : date}?base=EUR&symbols=${cur}`);
    const v = j.rates && j.rates[cur];
    if (v) C.set(k, v);
    return v || null;
  }

  // ---------- Avisos para las tareas ----------
  function choreHint(c) {
    const out = [];
    const power = c.power != null ? c.power : /lavadora|lavavajillas|plancha|horno|secadora/i.test(c.name);
    const wx = c.weather != null ? c.weather : /tender|terraza|balc|cristales|regar/i.test(c.name);
    if (power) { const l = light(); if (l && l.best) out.push(l.cheapNow ? '⚡ ahora la luz está barata' : `⚡ luz más barata ${l.best.from}–${l.best.to} h`); }
    if (wx) { const d = wxDay(App.today()); if (d) out.push(d.rain >= 50 ? `☔ hoy llueve (${d.rain}%)` : d.rain <= 20 ? `${wxEmoji(d.code)} buen día` : ''); }
    return out.filter(Boolean).join(' · ');
  }

  // ---------- Tarjeta de Inicio: tiempo, luz y festivos ----------
  function homeStrip() {
    const l = loc(), w = weather(), lt = light(), today = App.today(), tom = App.addDays(today, 1);
    const hToday = holiday(today), hTom = holiday(tom);
    const chips = [];
    if (w && w.now) { const d = w.days[0]; chips.push(`<span class="xchip" data-x="wx">${wxEmoji(w.now.weathercode)} ${Math.round(w.now.temperature_2m)}°${d ? ` <small>${Math.round(d.min)}–${Math.round(d.max)}° · ☔${d.rain}%</small>` : ''}</span>`); }
    if (lt && lt.now) chips.push(`<span class="xchip ${lt.cheapNow ? 'good' : lt.now.p > lt.avg * 1.15 ? 'bad' : ''}" data-x="luz">⚡ ${eurKwh(lt.now.p)}${lt.best ? ` <small>barata ${lt.best.from}–${lt.best.to} h</small>` : ''}</span>`);
    if (!l) chips.push(`<span class="xchip" data-x="loc">📍 Pon vuestra ciudad para ver el tiempo</span>`);
    let alert = '';
    if (hTom) alert = `<div class="alert" data-go="shop/list"><div class="emoji">🎉</div><div class="grow"><b>Mañana es festivo: ${esc(hTom)}</b><div class="muted">Los súper suelen cerrar. ¿Hacéis hoy la compra?</div></div></div>`;
    else if (hToday) alert = `<div class="alert ok"><div class="emoji">🎉</div><div class="grow"><b>Hoy es festivo: ${esc(hToday)}</b><div class="muted">Buen día para alguna tarea grande.</div></div></div>`;
    return chips.length || alert ? `<div class="xstrip">${chips.join('')}</div>${alert}` : '';
  }
  function bindStrip(root) {
    root.querySelectorAll('[data-x]').forEach(el => el.onclick = () => {
      const k = el.dataset.x;
      if (k === 'loc') App.go('settings', 'services');
      else if (k === 'luz') openLight();
      else if (k === 'wx') openWeather();
    });
  }
  function openLight() {
    const l = light(); if (!l) return;
    const max = Math.max(...l.hours.map(x => x.p)), hNow = new Date().getHours();
    App.sheet(`<h3>⚡ Precio de la luz hoy</h3><div class="muted">Tarifa regulada (PVPC), con impuestos aproximados no incluidos. Fuente: Red Eléctrica.</div>
      <div class="lightchart">${l.hours.map(x => `<div class="${x.h === hNow ? 'now' : ''} ${x.p <= l.avg * 0.85 ? 'cheap' : x.p >= l.avg * 1.15 ? 'dear' : ''}" style="height:${Math.max(6, x.p / max * 100)}%" title="${x.h} h: ${eurKwh(x.p)}"></div>`).join('')}</div>
      <div class="mlabels">${l.hours.map(x => `<div>${x.h % 3 === 0 ? x.h : ''}</div>`).join('')}</div>
      <div class="list tight" style="margin-top:10px">
        <div class="item"><div class="grow">Ahora (${hNow} h)</div><b>${l.now ? eurKwh(l.now.p) : '—'}</b></div>
        ${l.best ? `<div class="item"><div class="grow">Mejor tramo de 2 h desde ahora</div><b class="pos">${l.best.from}–${l.best.to} h</b></div>` : ''}
        <div class="item"><div class="grow">Más barata del día</div><b>${l.min.h} h · ${eurKwh(l.min.p)}</b></div>
        <div class="item"><div class="grow">Más cara del día</div><b class="neg">${l.max.h} h · ${eurKwh(l.max.p)}</b></div></div>
      <div class="muted" style="margin-top:8px">Solo cambia vuestra factura si tenéis la tarifa regulada (PVPC).</div>
      <div class="actions"><button class="primary" id="cl">Cerrar</button></div>`).querySelector('#cl').onclick = App.closeSheet;
  }
  function openWeather() {
    const w = weather(), l = loc(); if (!w) return;
    App.sheet(`<h3>${esc(l.name)}: el tiempo</h3><div class="list">${w.days.map(d => `<div class="item"><div class="emoji">${wxEmoji(d.code)}</div>
      <div class="grow">${esc(App.fmtDate(d.date))}${holiday(d.date) ? ` · 🎉 ${esc(holiday(d.date))}` : ''}</div><div class="amount">${Math.round(d.min)}–${Math.round(d.max)}°<div class="muted">☔ ${d.rain}%</div></div></div>`).join('')}</div>
      <div class="muted">Fuente: Open-Meteo.</div><div class="actions"><button class="primary" id="cl">Cerrar</button></div>`).querySelector('#cl').onclick = App.closeSheet;
  }

  // ---------- Gasolineras (Ministerio para la Transición Ecológica) ----------
  const norm = t => (t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const num = t => parseFloat(String(t || '').replace(',', '.'));
  function dist(a1, o1, a2, o2) { const R = 6371, r = x => x * Math.PI / 180, dA = r(a2 - a1), dO = r(o2 - o1); const h = Math.sin(dA / 2) ** 2 + Math.cos(r(a1)) * Math.cos(r(a2)) * Math.sin(dO / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); }
  const gasMem = {}; // en memoria: la lista de una provincia es grande
  async function openFuel() {
    const l = loc();
    if (!l) { App.notify('Primero pon vuestra ciudad en Ajustes → Servicios y ubicación.'); App.go('settings', 'services'); return; }
    let fuel = lsGet('splitcarlis.fuel', 'Precio Gasolina 95 E5'), radius = 10, data = null;
    const FUELS = [['Precio Gasolina 95 E5', 'Gasolina 95'], ['Precio Gasoleo A', 'Diésel'], ['Precio Gasolina 98 E5', 'Gasolina 98']];
    const m = App.sheet(`<h3>⛽ Gasolineras baratas</h3><div class="muted">Cerca de ${esc(l.name)}. Precios oficiales del Ministerio, actualizados cada media hora.</div>
      <div class="seg" style="margin-top:10px">${FUELS.map(([k, t]) => `<button data-f="${k}">${t}</button>`).join('')}</div>
      <div class="seg" style="margin-top:6px">${[5, 10, 25].map(r => `<button data-r="${r}">${r} km</button>`).join('')}</div>
      <div id="fl" class="list" style="margin-top:8px"><div class="muted">Cargando…</div></div>
      <div class="actions"><button class="primary" id="cl">Cerrar</button></div>`);
    const $ = s => m.querySelector(s);
    $('#cl').onclick = App.closeSheet;
    function draw() {
      m.querySelectorAll('[data-f]').forEach(b => b.classList.toggle('on', b.dataset.f === fuel));
      m.querySelectorAll('[data-r]').forEach(b => b.classList.toggle('on', +b.dataset.r === radius));
      if (!data) return;
      const rows = data.map(s => ({ s, p: num(s[fuel]), d: dist(l.lat, l.lon, num(s.Latitud), num(s['Longitud (WGS84)'])) }))
        .filter(x => x.p > 0 && x.d <= radius).sort((a, b) => a.p - b.p).slice(0, 12);
      const avg = rows.length ? rows.reduce((a, x) => a + x.p, 0) / rows.length : 0;
      $('#fl').innerHTML = rows.map((x, i) => `<a class="item tap" target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${num(x.s.Latitud)},${num(x.s['Longitud (WGS84)'])}">
        <div class="emoji">${i === 0 ? '🥇' : '⛽'}</div><div class="grow"><b>${esc(x.s['Rótulo'])}</b><div class="muted ellipsis">${esc(x.s['Dirección'])}, ${esc(x.s.Localidad)} · ${x.d.toFixed(1)} km</div></div>
        <div class="amount">${x.p.toFixed(3)} €<div class="muted">${i === 0 && avg ? `−${((avg - x.p) * 50).toFixed(2)} € el depósito` : ''}</div></div></a>`).join('') || '<div class="muted">No hay gasolineras con ese combustible tan cerca.</div>';
    }
    m.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { fuel = b.dataset.f; lsSet('splitcarlis.fuel', fuel); draw(); });
    m.querySelectorAll('[data-r]').forEach(b => b.onclick = () => { radius = +b.dataset.r; draw(); });
    draw();
    try {
      const k = 'gas-' + (l.province || ''), cached = gasMem[k] && Date.now() - gasMem[k].t < H && gasMem[k].v;
      if (cached) data = cached;
      else {
        let prov = l.province;
        if (!prov) {
          const ps = await getJSON('https://sedeaplicaciones.minetur.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/Listados/Provincias/');
          const hit = ps.find(p => norm(p.Provincia).includes(norm(l.admin2 || l.name)) || norm(l.admin2 || l.name).includes(norm(p.Provincia)));
          prov = hit && hit.IDPovincia;
          if (prov) putSettings({ location: Object.assign({}, l, { province: prov }) });
        }
        if (!prov) { $('#fl').innerHTML = '<div class="muted">No encuentro vuestra provincia. Revisa la ciudad en Ajustes.</div>'; return; }
        const j = await getJSON(`https://sedeaplicaciones.minetur.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestres/FiltroProvincia/${prov}`);
        data = (j.ListaEESSPrecio || []).map(s => ({ 'Rótulo': s['Rótulo'], 'Dirección': s['Dirección'], Localidad: s.Localidad, Latitud: s.Latitud, 'Longitud (WGS84)': s['Longitud (WGS84)'],
          'Precio Gasolina 95 E5': s['Precio Gasolina 95 E5'], 'Precio Gasoleo A': s['Precio Gasoleo A'], 'Precio Gasolina 98 E5': s['Precio Gasolina 98 E5'] }));
        gasMem['gas-' + prov] = { t: Date.now(), v: data };
      }
      draw();
    } catch (e) { $('#fl').innerHTML = '<div class="muted">No se han podido cargar los precios. Prueba más tarde.</div>'; }
  }

  // ---------- Códigos de barras (Open Food Facts) ----------
  const SECTION_RULES = [[/l[aá]cteo|dair|leche|yogur|queso|cheese|milk/i, 'lacteos'], [/fruta|verdura|vegetable|fruit/i, 'fruta'], [/carne|meat|pollo|chicken/i, 'carne'],
    [/pescado|fish|seafood/i, 'pescado'], [/pan|bread|boller/i, 'panaderia'], [/bebida|beverage|drink|agua|water|zumo|juice/i, 'bebidas'],
    [/congelad|frozen/i, 'congelados'], [/desayuno|breakfast|cereal|galleta|biscuit|cookie|spread|untable|cacao|cocoa|chocolate|jam|mermelada/i, 'desayuno'],
    [/limpieza|cleaning|detergent/i, 'limpieza'], [/higiene|hygiene|shampoo|champ|gel|dental|toothpaste/i, 'higiene'], [/aceite|oil|pasta|arroz|rice|legum|conserva|canned|salsa|sauce|spice|especia/i, 'despensa'], [/embutido|charcut|jam[oó]n|sausage/i, 'charcuteria']];
  function parseQty(q) {
    // «1 l», «500 g», «6 x 1 l», «1,5 kg», «33 cl»
    const t = norm(q).replace(',', '.');
    const m = t.match(/(?:(\d+)\s*x\s*)?(\d+(?:\.\d+)?)\s*(kg|g|gr|l|ml|cl)\b/);
    if (!m) return null;
    const n = +(m[1] || 1), v = +m[2], u = m[3];
    const base = u === 'kg' ? v * 1000 : u === 'l' ? v * 1000 : u === 'cl' ? v * 10 : v;
    return { unit: /l$|ml|cl/.test(u) ? 'ml' : 'g', pack: Math.round(base * n) };
  }
  async function lookupBarcode(code) {
    const j = await getJSON(`https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}?fields=product_name,product_name_es,brands,quantity,nutriments,categories,nutriscore_grade`);
    if (j.status !== 1 || !j.product) return null;
    const p = j.product, n = p.nutriments || {};
    const name = [(p.product_name_es || p.product_name || '').trim(), (p.brands || '').split(',')[0].trim()].filter(Boolean).join(' ');
    const q = parseQty(p.quantity || '');
    const sec = (SECTION_RULES.find(([re]) => re.test(p.categories || '')) || [0, 'otros'])[1];
    const nut = n['energy-kcal_100g'] != null ? { kcal: +n['energy-kcal_100g'] || 0, p: +n.proteins_100g || 0, hc: +n.carbohydrates_100g || 0, g: +n.fat_100g || 0, fib: +n.fiber_100g || 0, sal: +n.salt_100g || 0 } : null;
    const qty = (p.quantity || '').replace(/\s*(℮|\be)\s*$/i, '').trim(); // «400 g e» → «400 g»
    return { name: (name || 'Producto ' + code) + (qty ? ` (${qty})` : ''), barcode: code, section: sec, unit: q ? q.unit : 'ud', pack: q ? q.pack : 1, nut, nutriscore: p.nutriscore_grade };
  }
  // Escáner con la cámara (BarcodeDetector de Chrome); si no existe, se escribe el número.
  function openScanner(cb) {
    const can = 'BarcodeDetector' in window && navigator.mediaDevices;
    const m = App.sheet(`<h3>📷 Escanear código de barras</h3>
      ${can ? '<video id="cam" playsinline muted style="width:100%;border-radius:14px;background:#000;max-height:45vh"></video>' : '<div class="note">Este navegador no lee códigos con la cámara. Escribe el número de debajo de las barras.</div>'}
      <div class="row" style="margin-top:10px"><input id="code" type="text" inputmode="numeric" autocomplete="off" placeholder="o escribe el código (EAN)"><button class="small" id="useCode">Buscar</button></div>
      <div class="muted" id="st" style="margin-top:6px"></div>
      <div class="actions"><button id="cancel">Cerrar</button></div>`, { stack: true });
    const $ = s => m.querySelector(s);
    let stream = null, stop = false;
    const close = () => { stop = true; if (stream) stream.getTracks().forEach(t => t.stop()); };
    const overlay = m.closest('.overlay');
    const obs = new MutationObserver(() => { if (!overlay.isConnected) { close(); obs.disconnect(); } });
    obs.observe(document.body, { childList: true });
    $('#cancel').onclick = () => { close(); App.closeSheet(); };
    async function found(code) {
      close();
      $('#st').textContent = 'Buscando ' + code + '…';
      // ¿Ya lo tenéis en vuestros productos?
      const mine = App.products().find(p => p.barcode === code);
      if (mine) { App.closeSheet(); cb({ product: mine }); return; }
      try {
        const info = await lookupBarcode(code);
        App.closeSheet();
        cb(info ? { info } : { info: { name: '', barcode: code, section: 'otros', unit: 'ud', pack: 1 }, unknown: true });
      } catch (e) { $('#st').textContent = 'Sin conexión: no se ha podido buscar.'; }
    }
    $('#useCode').onclick = () => { const c = $('#code').value.replace(/\D/g, ''); if (c.length >= 8) found(c); else App.toast('El código tiene 8 o 13 números'); };
    if (can) {
      navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then(async st => {
        stream = st; const v = $('#cam'); v.srcObject = st; await v.play();
        const det = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] });
        $('#st').textContent = 'Apunta al código de barras…';
        const loop = async () => {
          if (stop) return;
          try { const r = await det.detect(v); if (r.length) { if (navigator.vibrate) navigator.vibrate(60); return found(r[0].rawValue); } } catch (e) {}
          setTimeout(loop, 250);
        };
        loop();
      }).catch(() => { $('#st').textContent = 'Sin permiso para la cámara: escribe el código.'; });
    }
  }
  // Escanear y quedarse con un producto (existente o nuevo con los datos de Open Food Facts).
  function scanProduct(cb) {
    openScanner(res => {
      if (res.product) { cb(res.product); return; }
      if (res.unknown) App.toast('No está en Open Food Facts: complétalo tú');
      App.modules.shop.openProduct(null, { prefill: res.info, onSaved: cb });
    });
  }

  // ---------- Precios de la comunidad (Open Prices) ----------
  async function communityPrices(code) {
    const j = await getJSON(`https://prices.openfoodfacts.org/api/v1/prices?product_code=${encodeURIComponent(code)}&size=8&order_by=-date`);
    return (j.items || []).map(x => ({ price: x.price, cur: x.currency, date: x.date, where: x.location && (x.location.osm_name || x.location.osm_address_city) }));
  }

  // ---------- Recetas del mundo (TheMealDB) ----------
  // Ingredientes en inglés → productos de vuestro catálogo (los más habituales).
  const EN = { 'chicken breast': 'p-pechuga', 'chicken thighs': 'p-muslos', chicken: 'p-muslos', 'minced beef': 'p-picada', beef: 'p-ternera', pork: 'p-lomo', 'pork chops': 'p-lomo',
    salmon: 'p-salmon', cod: 'p-bacalao', 'white fish': 'p-merluza', prawns: 'p-gambas', 'king prawns': 'p-gambas', tuna: 'p-atun', bacon: 'p-bacon', chorizo: 'p-chorizo', ham: 'p-york',
    egg: 'p-huevos', eggs: 'p-huevos', milk: 'p-leche', butter: 'p-mantequilla', 'double cream': 'p-nata', cream: 'p-nata', 'parmesan cheese': 'p-queso-rallado', parmesan: 'p-queso-rallado', cheese: 'p-queso-lonchas', mozzarella: 'p-mozzarella', yogurt: 'p-yogur',
    onion: 'p-cebolla', onions: 'p-cebolla', 'red onions': 'p-cebolla', garlic: 'p-ajo', 'garlic clove': 'p-ajo', potatoes: 'p-patata', potato: 'p-patata', tomatoes: 'p-tomate', tomato: 'p-tomate', 'chopped tomatoes': 'p-tomate-triturado',
    carrots: 'p-zanahoria', carrot: 'p-zanahoria', 'red pepper': 'p-pimiento-rojo', 'green pepper': 'p-pimiento-verde', courgette: 'p-calabacin', zucchini: 'p-calabacin', aubergine: 'p-berenjena', leek: 'p-puerro',
    cucumber: 'p-pepino', broccoli: 'p-brocoli', lettuce: 'p-lechuga', spinach: 'p-espinacas', mushrooms: 'p-champinon', parsley: 'p-perejil', avocado: 'p-aguacate', lemon: 'p-limon', lemons: 'p-limon', banana: 'p-platano', apple: 'p-manzana', orange: 'p-naranja',
    rice: 'p-arroz', 'paella rice': 'p-arroz', spaghetti: 'p-espaguetis', pasta: 'p-macarrones', penne: 'p-macarrones', macaroni: 'p-macarrones', lentils: 'p-lentejas', chickpeas: 'p-garbanzos', 'kidney beans': 'p-alubias',
    'olive oil': 'p-aove', oil: 'p-girasol', 'vegetable oil': 'p-girasol', salt: 'p-sal', sugar: 'p-azucar', flour: 'p-harina', 'plain flour': 'p-harina', 'chicken stock': 'p-caldo', stock: 'p-caldo', paprika: 'p-pimenton',
    'smoked paprika': 'p-pimenton', vinegar: 'p-vinagre', mayonnaise: 'p-mayonesa', 'soy sauce': 'p-soja', 'black pepper': 'p-pimienta', pepper: 'p-pimienta', oregano: 'p-oregano', cumin: 'p-comino', 'bay leaf': 'p-laurel', 'bay leaves': 'p-laurel', 'curry powder': 'p-curry',
    honey: 'p-miel', oats: 'p-avena', peas: 'p-guisantes', bread: 'p-pan-barra', 'tomato puree': 'p-tomate-frito', 'tomato sauce': 'p-tomate-frito' };
  // «200g», «2 tbs», «1 cup», «3»… → cantidad aproximada en la unidad del producto, para 4 personas.
  function measureToQty(meas, p) {
    const t = norm(meas).replace(',', '.'), n = parseFloat((t.match(/\d+(\.\d+)?/) || ['1'])[0]) * (/\b1\/2\b|½/.test(t) ? 0.5 : 1);
    if (p.unit === 'ud') return n || 1;
    if (/kg/.test(t)) return n * 1000;
    if (/\bg\b|g\b|gram/.test(t)) return n;
    if (/ml/.test(t)) return n;
    if (/\bl\b|litre|liter/.test(t)) return n * 1000;
    if (/tbs|tablespoon|tbsp/.test(t)) return n * 15;
    if (/tsp|teaspoon/.test(t)) return n * 5;
    if (/cup/.test(t)) return n * 200;
    if (/pinch|dash|to taste|sprinkl/.test(t)) return 1;
    return p.unit === 'g' ? n * 100 : n * 100; // «2 onions» → unidades de ~100 g
  }
  async function openDiscover() {
    let mode = 'spanish', q = '';
    const m = App.sheet(`<div class="sheethead"><h3>🌍 Descubrir recetas</h3>
      <div class="seg" style="margin-top:8px"><button data-dm="spanish">🇪🇸 Españolas</button><button data-dm="random">🎲 Sorpréndeme</button><button data-dm="search">🔍 Buscar</button></div>
      <div id="sq" style="display:none;margin-top:8px"><input id="dq" class="search" type="search" autocomplete="off" placeholder="En inglés: chicken, rice, soup…"></div></div>
      <div id="dres" class="discover"><div class="muted">Cargando…</div></div>
      <div class="muted" style="margin-top:8px">Recetas de TheMealDB (en inglés). Al importarlas se enlazan los ingredientes con vuestros productos.</div>
      <div class="actions"><button id="cancel">Cerrar</button></div>`);
    const $ = s => m.querySelector(s);
    $('#cancel').onclick = App.closeSheet;
    async function load() {
      m.querySelectorAll('[data-dm]').forEach(b => b.classList.toggle('on', b.dataset.dm === mode));
      $('#sq').style.display = mode === 'search' ? '' : 'none';
      $('#dres').innerHTML = '<div class="muted">Cargando…</div>';
      try {
        let meals = [];
        if (mode === 'spanish') meals = (await getJSON('https://www.themealdb.com/api/json/v1/1/filter.php?a=Spanish')).meals || [];
        else if (mode === 'random') { const rs = await Promise.all([1, 2, 3, 4, 5, 6].map(() => getJSON('https://www.themealdb.com/api/json/v1/1/random.php'))); meals = rs.map(r => r.meals[0]); }
        else if (q.trim()) meals = (await getJSON('https://www.themealdb.com/api/json/v1/1/search.php?s=' + encodeURIComponent(q.trim()))).meals || [];
        $('#dres').innerHTML = meals.map(x => `<button class="dcard" data-mid="${x.idMeal}"><img src="${esc(x.strMealThumb)}/preview" alt="" loading="lazy"><span>${esc(x.strMeal)}</span></button>`).join('')
          || `<div class="muted">${mode === 'search' && !q.trim() ? 'Escribe qué buscar.' : 'Sin resultados.'}</div>`;
        m.querySelectorAll('[data-mid]').forEach(b => b.onclick = () => openMeal(b.dataset.mid));
      } catch (e) { $('#dres').innerHTML = '<div class="muted">Sin conexión.</div>'; }
    }
    m.querySelectorAll('[data-dm]').forEach(b => b.onclick = () => { mode = b.dataset.dm; load(); });
    $('#dq').oninput = () => { q = $('#dq').value; clearTimeout($('#dq')._t); $('#dq')._t = setTimeout(load, 400); };
    load();
  }
  async function openMeal(id) {
    const x = ((await getJSON('https://www.themealdb.com/api/json/v1/1/lookup.php?i=' + id)).meals || [])[0];
    if (!x) return;
    const ings = [];
    for (let i = 1; i <= 20; i++) { const n = (x['strIngredient' + i] || '').trim(); if (n) ings.push({ n, meas: (x['strMeasure' + i] || '').trim() }); }
    const pById = App.productsById();
    const mapped = ings.map(g => { const pid = EN[g.n.toLowerCase()]; return Object.assign({}, g, { p: pid && pById[pid] }); });
    const m = App.sheet(`<img src="${esc(x.strMealThumb)}" alt="" style="width:100%;border-radius:14px;aspect-ratio:16/9;object-fit:cover">
      <h3 style="margin-top:10px">${esc(x.strMeal)}</h3><div class="muted">${esc(x.strArea || '')} · ${esc(x.strCategory || '')}</div>
      <label>Ingredientes (para unas 4 personas)</label><div class="list tight">${mapped.map(g => `<div class="item"><div class="grow">${esc(g.n)} <span class="muted">${esc(g.meas)}</span></div>
        <div class="muted">${g.p ? '→ ' + esc(g.p.name) : 'sin enlazar'}</div></div>`).join('')}</div>
      <label>Preparación</label><div class="note" style="white-space:pre-wrap;max-height:180px;overflow:auto">${esc(x.strInstructions || '')}</div>
      <div class="actions"><button id="back">‹ Volver</button><button class="primary" id="imp">＋ Importar a Recetas</button></div>`, { stack: true });
    m.querySelector('#back').onclick = App.closeSheet;
    m.querySelector('#imp').onclick = () => {
      const ingredients = [], seen = new Set();
      mapped.forEach(g => {
        if (!g.p || seen.has(g.p.id)) return;
        seen.add(g.p.id);
        let q = Math.round(measureToQty(g.meas, g.p) / 4 * 100) / 100 || 1;
        // Especias y condimentos (envases pequeños): como mucho una cucharadita por persona.
        if (g.p.unit !== 'ud' && (g.p.pack || 0) <= 100) q = Math.min(q, 3);
        ingredients.push({ product: g.p.id, qty: q });
      });
      const missing = mapped.filter(g => !g.p).map(g => `${g.n} (${g.meas})`);
      const notes = `${(x.strInstructions || '').slice(0, 1500)}${missing.length ? `\n\nIngredientes sin enlazar: ${missing.join(', ')}` : ''}\n\nOrigen: TheMealDB`;
      const r = { id: 'r-mdb-' + x.idMeal, emoji: '🍽️', name: x.strMeal, meals: ['comida', 'cena'], servings: 1, ingredients, notes, img: x.strMealThumb };
      S.put('recipe', r);
      App.closeAllSheets();
      App.toast(`Importada «${x.strMeal}». Revisa las cantidades.`);
      App.modules.menu.openRecipe(S.get(r.id));
    };
  }

  // ---------- Leer tickets (OCR.space) ----------
  const ocrKey = () => lsGet('splitcarlis.ocrkey', '') || 'helloworld';
  // Foto → JPEG de menos de 1 MB (límite del plan gratis).
  function shrink(file) {
    return new Promise((res, rej) => {
      const img = new Image();
      img.onload = () => {
        const sc = Math.min(1, 1600 / Math.max(img.width, img.height)), c = document.createElement('canvas');
        c.width = img.width * sc; c.height = img.height * sc;
        const g = c.getContext('2d'); g.filter = 'grayscale(1) contrast(1.2)'; g.drawImage(img, 0, 0, c.width, c.height);
        let q = 0.8, out = c.toDataURL('image/jpeg', q);
        while (out.length > 1300000 && q > 0.3) { q -= 0.15; out = c.toDataURL('image/jpeg', q); }
        res(out);
      };
      img.onerror = rej; img.src = URL.createObjectURL(file);
    });
  }
  // Devuelve { total, date, store, text }.
  async function readTicket(file) {
    const fd = new FormData();
    fd.append('base64Image', await shrink(file));
    fd.append('language', 'spa'); fd.append('OCREngine', '2'); fd.append('scale', 'true'); fd.append('isTable', 'true');
    const r = await fetch('https://api.ocr.space/parse/image', { method: 'POST', headers: { apikey: ocrKey() }, body: fd });
    const j = await r.json();
    if (j.IsErroredOnProcessing || !j.ParsedResults) throw new Error((j.ErrorMessage || ['No se ha podido leer'])[0]);
    const text = j.ParsedResults.map(x => x.ParsedText).join('\n');
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    // El OCR a veces confunde el 0 con Ø/O/o: «4,6Ø» → «4,60».
    const fix0 = l => l.replace(/(\d[.,]\d?)[ØøOo]/g, '$10').replace(/[ØøOo](?=[.,]\d)/g, '0');
    const money = l => (fix0(l).match(/\d{1,4}[.,]\d{2}(?!\d)/g) || []).map(v => parseFloat(v.replace(',', '.')));
    let total = null;
    lines.forEach((l, i) => {
      if (/total/i.test(l) && !/subtotal|total\s*iva|base/i.test(l)) {
        const v = money(l).concat(money(lines[i + 1] || ''));
        if (v.length) total = Math.max(total || 0, ...v);
      }
    });
    const dm = text.match(/(\d{2})[/.-](\d{2})[/.-](\d{2,4})/);
    const date = dm ? `${dm[3].length === 2 ? '20' + dm[3] : dm[3]}-${dm[2]}-${dm[1]}` : null;
    const store = App.stores().find(s => norm(text).includes(norm(s.name).split(/[ /]/)[0]));
    return { total, date: date && !isNaN(Date.parse(date)) ? date : null, store: store ? store.name : null, text };
  }
  App.lastTicketText = '';

  // ---------- Ajustes: servicios y ubicación ----------
  const REGIONS = [['', 'Sin especificar'], ['ES-AN', 'Andalucía'], ['ES-AR', 'Aragón'], ['ES-AS', 'Asturias'], ['ES-IB', 'Illes Balears'], ['ES-CN', 'Canarias'], ['ES-CB', 'Cantabria'],
    ['ES-CL', 'Castilla y León'], ['ES-CM', 'Castilla-La Mancha'], ['ES-CT', 'Cataluña'], ['ES-EX', 'Extremadura'], ['ES-GA', 'Galicia'], ['ES-MD', 'Madrid'], ['ES-MC', 'Murcia'],
    ['ES-NC', 'Navarra'], ['ES-PV', 'País Vasco'], ['ES-RI', 'La Rioja'], ['ES-VC', 'Comunitat Valenciana'], ['ES-CE', 'Ceuta'], ['ES-ML', 'Melilla']];
  const ADMIN1 = { 'andalucia': 'ES-AN', 'aragon': 'ES-AR', 'asturias': 'ES-AS', 'principado de asturias': 'ES-AS', 'islas baleares': 'ES-IB', 'illes balears': 'ES-IB', 'balearic islands': 'ES-IB', 'canarias': 'ES-CN', 'canary islands': 'ES-CN',
    'cantabria': 'ES-CB', 'castilla y leon': 'ES-CL', 'castile and leon': 'ES-CL', 'castilla-la mancha': 'ES-CM', 'castile-la mancha': 'ES-CM', 'cataluna': 'ES-CT', 'catalonia': 'ES-CT', 'catalunya': 'ES-CT', 'extremadura': 'ES-EX',
    'galicia': 'ES-GA', 'madrid': 'ES-MD', 'comunidad de madrid': 'ES-MD', 'murcia': 'ES-MC', 'region de murcia': 'ES-MC', 'navarra': 'ES-NC', 'pais vasco': 'ES-PV', 'basque country': 'ES-PV', 'euskadi': 'ES-PV',
    'la rioja': 'ES-RI', 'comunidad valenciana': 'ES-VC', 'valencia': 'ES-VC', 'comunitat valenciana': 'ES-VC', 'valencian community': 'ES-VC', 'ceuta': 'ES-CE', 'melilla': 'ES-ML' };
  const servicesPage = {
    html() {
      const l = loc() || {};
      return `<h2>📍 Vuestra ciudad</h2><div class="card">
          <div class="muted">${l.name ? `Ahora: <b>${esc(l.name)}</b>` : 'Para el tiempo, los festivos de vuestra comunidad y las gasolineras cercanas.'}</div>
          <div class="row" style="margin-top:8px"><input id="city" type="search" class="search" autocomplete="off" placeholder="Busca vuestra ciudad"><button class="small" id="findCity">Buscar</button></div>
          <div id="cities" class="list tight"></div>
          <label>Comunidad autónoma (festivos)</label><select id="region">${REGIONS.map(([k, n]) => `<option value="${k}" ${l.region === k ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
        <h2>🧾 Lectura de tickets</h2><div class="card"><div class="muted">Usa OCR.space. Sin clave se usa la de prueba (muy limitada). Con una clave gratis (se pide con un email en ocr.space) podéis leer 25.000 tickets al mes. La foto del ticket se envía a ese servicio.</div>
          <label>Clave de OCR.space (solo en este móvil)</label><input id="ocrk" type="text" autocomplete="off" value="${esc(lsGet('splitcarlis.ocrkey', ''))}" placeholder="opcional"></div>
        <h2>🔌 Servicios conectados</h2><div class="card list tight">
          ${[['⚡', 'Precio de la luz', 'Red Eléctrica (REE)'], ['🌦️', 'Tiempo y ciudades', 'Open-Meteo'], ['🎉', 'Festivos', 'Nager.Date'], ['💱', 'Tipos de cambio', 'Frankfurter / BCE'],
            ['⛽', 'Gasolineras', 'Ministerio para la Transición Ecológica'], ['📷', 'Productos por código', 'Open Food Facts'], ['🌍', 'Precios de la comunidad', 'Open Prices'],
            ['🍝', 'Recetas del mundo', 'TheMealDB'], ['🧾', 'Lectura de tickets', 'OCR.space']].map(([e, n, s]) => `<div class="item"><div class="emoji">${e}</div><div class="grow">${n}<div class="muted">${s}</div></div></div>`).join('')}</div>
        <button class="block small" id="refreshX">🔄 Actualizar datos ahora</button>`;
    },
    bind(view, $, on) {
      const find = async () => {
        const q = $('#city').value.trim(); if (!q) return;
        $('#cities').innerHTML = '<div class="muted">Buscando…</div>';
        try {
          const j = await getJSON(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=es&countryCode=ES`);
          const res = j.results || [];
          $('#cities').innerHTML = res.map((r, i) => `<div class="item tap" data-ci="${i}"><div class="grow"><b>${esc(r.name)}</b><div class="muted">${esc([r.admin2, r.admin1].filter(Boolean).join(', '))}</div></div>›</div>`).join('') || '<div class="muted">No la encuentro.</div>';
          view.querySelectorAll('[data-ci]').forEach(el => el.onclick = () => {
            const r = res[+el.dataset.ci];
            putSettings({ location: { name: r.name, lat: +r.latitude.toFixed(3), lon: +r.longitude.toFixed(3), admin2: r.admin2 || '', region: ADMIN1[norm(r.admin1 || '')] || (loc() || {}).region || '' } });
            App.toast(`📍 ${r.name}`); setTimeout(() => refreshAll(true), 300);
          });
        } catch (e) { $('#cities').innerHTML = '<div class="muted">Sin conexión.</div>'; }
      };
      on('#findCity', find);
      $('#city').onkeydown = ev => { if (ev.key === 'Enter') find(); };
      $('#region').onchange = () => putSettings({ location: Object.assign({}, loc() || { name: '' }, { region: $('#region').value }) });
      $('#ocrk').onchange = () => { lsSet('splitcarlis.ocrkey', $('#ocrk').value.trim()); App.toast('Clave guardada en este móvil'); };
      on('#refreshX', () => { refreshAll(true); App.toast('Actualizando…'); });
    }
  };
  App.settingsTitles = Object.assign(App.settingsTitles || {}, { services: 'Servicios y ubicación' });
  App.settingsPages = Object.assign(App.settingsPages || {}, { services: servicesPage });

  // Arranque y refresco cada hora (y al volver a la app).
  let started = false;
  S.onChange(() => { if (!started && App.started && S.lastSync()) { started = true; refreshAll(false); } });
  setInterval(() => refreshAll(false), H);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshAll(false); });
  window.addEventListener('online', () => refreshAll(false));

  App.extras = { refreshAll, light, weather, wxDay, wxEmoji, weatherFit, holiday, rateFor, choreHint, homeStrip, bindStrip, openFuel, openLight,
    openScanner, scanProduct, lookupBarcode, communityPrices, openDiscover, readTicket };
})();
