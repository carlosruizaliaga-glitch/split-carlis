// Módulo Ajustes: lista de apartados con su subpágina (como en Betting), incluida la apariencia.
(function () {
  'use strict';
  const App = window.App, S = App.S, L = App.L, C = App.C;
  const esc = App.esc;
  const COLORS = ['#3b5bdb', '#c2255c', '#d9822b', '#2e8b57', '#1f7a8c', '#7048e8', '#c9a227', '#e03131', '#5c5f66', '#8d6e63'];
  const putSettings = patch => S.put('settings', Object.assign({}, S.get('settings') || App.D.settings, patch));

  const TITLES = { people: 'Personas', groups: 'Supercategorías y categorías', money: 'Monedas', stores: 'Supermercados', menu: 'Menú y raciones',
    look: 'Apariencia', sync: 'Sincronización y sesión', data: 'Copias y datos', rules: 'Reglas del banco' };
  const THEME_NAMES = { auto: 'Automático', light: 'Claro', dark: 'Oscuro' };
  const SIZE_NAMES = { s: 'Pequeña', m: 'Normal', l: 'Grande' };

  function render(sub) {
    // Apartados de otros módulos (secciones, plantillas, esenciales: mod-edit.js).
    const T = Object.assign({}, TITLES, App.settingsTitles || {}), P = Object.assign({}, PAGES, App.settingsPages || {});
    sub = T[sub] ? sub : 'hub';
    const view = App.view;
    view.innerHTML = sub === 'hub' ? hubHtml() : `<div class="subhead"><button class="icon" id="sback" aria-label="Volver a Ajustes">‹</button><b>${T[sub]}</b></div>` + P[sub].html();
    const $ = s => view.querySelector(s);
    const on = (sel, fn) => { const el = $(sel); if (el) el.onclick = fn; };
    on('#sback', () => history.back());
    view.querySelectorAll('[data-sub]').forEach(b => b.onclick = () => App.go('settings', b.dataset.sub));
    view.querySelectorAll('[data-me]').forEach(b => b.onclick = () => { S.setMe(b.dataset.me); App.render(); });
    view.querySelectorAll('[data-link]').forEach(b => b.onclick = () => { const [m, s] = b.dataset.link.split('/'); App.go(m, s); });
    if (sub !== 'hub') P[sub].bind(view, $, on); else bindHub(view);
  }

  function hubHtml() {
    const ps = App.people(), me = S.me(), look = window.Look.get();
    const habitual = App.habitualStore();
    const acc = window.Look.ACCENTS.find(a => a[0] === look.accent) || window.Look.ACCENTS[0];
    const stt = S.status(), pend = S.pending();
    const syncTxt = pend ? `${pend} cambios sin subir` : stt === 'offline' ? 'Sin conexión' : stt === 'error' ? 'Error al sincronizar' : 'Al día';
    const K = App.cuentas, c = K ? K.cfg() : {}, eu = v => App.euros(v || 0);
    const nb = Object.values(c.budget || {}).filter(v => v > 0).length, gb = Object.values(c.gbudget || {}).filter(v => v > 0).length;
    const ctb = ps.map(p => (c.contrib || {})[p.id] ? `${esc(p.name)} ${eu(c.contrib[p.id])}` : '').filter(Boolean).join(' · ');
    const incs = App.incCategories().length, supers = App.groups().filter(g => !g.archived).length;
    // [tipo, clave, icono, título, subtítulo, palabras para buscar]
    const row = (attr, ic, title, subtitle, kw) => `<button class="mrow" ${attr} data-kw="${esc((title + ' ' + subtitle + ' ' + (kw || '')).toLowerCase())}"><span class="mic">${ic}</span><span class="grow"><b>${title}</b><em>${subtitle}</em></span><span class="chev">›</span></button>`;
    const item = (key, ic, title, subtitle, kw) => row(`data-sub="${key}"`, ic, title, subtitle, kw);
    const link = (to, ic, title, subtitle, kw) => row(`data-link="${to}"`, ic, title, subtitle, kw);
    const act = (id, ic, title, subtitle, kw) => row(`data-act="${id}"`, ic, title, subtitle, kw);
    const sec = (title, rows) => `<div class="hsec"><h2>${title}</h2><div class="mlist">${rows.join('')}</div></div>`;
    return `<input id="hubQ" type="search" placeholder="🔍 Buscar un ajuste…" autocomplete="off" style="margin:4px 0 2px">
      <div class="hsec"><h2>En este móvil eres</h2><div class="seg">${ps.map(p => `<button data-me="${p.id}" class="${p.id === me ? 'on' : ''}">${esc(p.name)}</button>`).join('')}</div></div>
      ${sec('Personas y gastos', [
        item('people', '👥', 'Personas', ps.map(p => esc(p.name)).join(' y '), 'nombre color avatar'),
        item('groups', '🗂️', 'Supercategorías y categorías', `${supers} supercategorías · ${App.categories().length} de gastos · ${incs} de ingresos`, 'grupos viajes casa ocio ingresos nómina'),
        item('money', '💱', 'Monedas', `${Object.keys(App.rates()).length} monedas con su cambio a euros`, 'divisa tipo de cambio libras dólares'),
      ])}
      ${K ? sec('Casa y cuenta común', [
        act('budget', '🎯', 'Presupuesto de casa', nb || gb ? `${nb} categorías${gb ? ` · ${gb} supercategorías` : ''} con límite al mes` : 'Sin presupuesto · cuánto gastar al mes', 'límite mensual'),
        act('common', '🏦', 'Cuenta común', `${c.startDate ? `Desde el ${esc(App.fmtDate(c.startDate))}` : 'Saldo inicial'}${ctb ? ' · ' + ctb : ' · aportaciones'}`, 'saldo aportación día banco'),
        link('budget/bills', '🧾', 'Recibos fijos', `${S.list('bill').length} recibos · alquiler, luz, agua…`, 'gastos fijos mensuales'),
        item('rules', '🧠', 'Reglas del banco', `${(c.rules || []).length} comercios aprendidos al importar`, 'importar extracto ing categoría automática'),
        act('import', '📥', 'Importar extracto del banco', 'Excel o CSV de la cuenta común', 'ing xls csv'),
      ]) : ''}
      ${sec('Mi parte personal', [
        link('personal/summary', '🔒', 'Personal', 'Solo tú la ves · PIN, huella, presupuesto e importación', 'pin huella privado cifrado'),
      ])}
      ${sec('Comida y compra', [
        item('menu', '🍽️', 'Menú y raciones', `${App.enabledMeals().length} comidas al día · ${App.defaultServings()} personas`, 'comidas cena desayuno'),
        item('stores', '🛒', 'Supermercados', `${App.stores().length} súpers${habitual ? ' · habitual ' + esc(habitual.name) : ''}`, 'tiendas mercadona'),
        link('shop/prices', '🥫', 'Productos', `${App.products().length} productos · precios, envase y nutrición`),
        link('shop/pantry', '🏠', 'Despensa', `${App.stocks().length} productos en casa`),
        item('essentials', '🧂', 'Esenciales', `${App.products().filter(p => p.essential).length} productos · cada cuánto se reponen`),
        item('sections', '🏷️', 'Secciones del súper', `${App.sections().length} secciones · orden de la lista`),
        item('shoptpl', '📋', 'Plantillas de la lista', `${App.shopTemplates().length} plantillas`),
        item('menutpl', '📅', 'Plantillas del menú', `${App.menuTemplates().length} plantillas de semana`),
      ])}
      ${sec('La app', [
        item('look', '🎨', 'Apariencia', `${THEME_NAMES[look.theme] || 'Automático'} · ${esc(acc[1])} · letra ${(SIZE_NAMES[look.size] || 'Normal').toLowerCase()}`, 'tema oscuro claro color letra'),
        item('services', '🔌', 'Servicios y ubicación', App.settings().location ? `📍 ${esc(App.settings().location.name)} · tiempo, luz, festivos, gasolineras…` : 'Ciudad para el tiempo, festivos y gasolineras', 'tiempo luz festivos gasolina'),
        item('reminders', '🔔', 'Recordatorios', App.auto && App.auto.remCfg().on ? `Activados · a partir de las ${App.auto.remCfg().hour}:00` : 'Avisos de tareas pendientes y resumen semanal', 'notificaciones avisos'),
        item('sync', '🔄', 'Sincronización y sesión', `${syncTxt} · actualizar la app y cerrar sesión`, 'nube actualizar'),
        item('data', '💾', 'Copias y datos', 'Copia semanal en el móvil · exportar, Excel e importar', 'backup copia de seguridad restaurar csv json'),
      ])}
      <div class="card empty" id="hubNone" style="display:none">Ningún ajuste coincide.</div>
      <div class="muted center" style="margin-top:18px">Split Carlis · con la supervisión de Monchi y Hierba 🐱🐈‍⬛</div>`;
  }
  function bindHub(view) {
    const K = App.cuentas;
    view.querySelectorAll('[data-act]').forEach(b => b.onclick = () => {
      const a = b.dataset.act;
      if (a === 'budget') K.openBudgetEditor(); else if (a === 'common') K.openCommonSetup(); else if (a === 'import') K.openImport('common');
    });
    const q = view.querySelector('#hubQ');
    const norm = t => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    q.oninput = () => {
      const w = norm(q.value.trim()).split(/\s+/).filter(Boolean); let any = 0;
      view.querySelectorAll('.hsec').forEach(sc => {
        let n = 0;
        sc.querySelectorAll('.mrow').forEach(r => { const ok = w.every(x => norm(r.dataset.kw).includes(x)); r.style.display = ok ? '' : 'none'; n += ok; });
        const hasRows = sc.querySelector('.mrow');
        sc.style.display = !w.length || (hasRows && n) ? '' : 'none'; any += hasRows ? n : 0;
      });
      view.querySelector('#hubNone').style.display = w.length && !any ? '' : 'none';
    };
  }

  const PAGES = {
    look: {
      html() {
        const l = window.Look.get();
        return `<h2>Tema</h2><div class="card"><div class="seg">${Object.entries(THEME_NAMES).map(([k, t]) => `<button data-theme="${k}" class="${l.theme === k ? 'on' : ''}">${t}</button>`).join('')}</div>
          <div class="muted" style="margin-top:8px">Automático sigue el modo claro u oscuro del móvil.</div></div>
          <h2>Color principal</h2><div class="card"><div class="palg">${window.Look.ACCENTS.map(([k, n, lc, dc]) => `<button data-accent="${k}" class="${l.accent === k ? 'on' : ''}"><span class="sw split" style="--l:${lc};--d:${dc}"></span>${esc(n)}</button>`).join('')}</div>
          <div class="muted" style="margin-top:8px">Cada color tiene su versión para el modo claro y el oscuro.</div></div>
          <h2>Fondo</h2><div class="card"><div class="palg">${window.Look.BASES.map(([k, n, lc, dc]) => `<button data-base="${k}" class="${l.base === k ? 'on' : ''}"><span class="sw split" style="--l:${lc[0]};--d:${dc[0]}"></span>${esc(n)}</button>`).join('')}</div>
          <div class="muted" style="margin-top:8px">«Negro» es negro puro en modo oscuro (gasta menos batería en pantallas OLED).</div></div>
          <h2>Tamaño de letra</h2><div class="card"><div class="seg">${Object.entries(SIZE_NAMES).map(([k, t]) => `<button data-size="${k}" class="${l.size === k ? 'on' : ''}">${t}</button>`).join('')}</div></div>
          <h2>Vista previa</h2><div class="preview"><div class="card" style="margin:0"><div class="row"><div class="emoji">🍲</div><div class="grow"><b>Alubias con verduras</b><div class="muted">Comida · 2 personas</div></div><span class="pill pos">en paz</span></div>
            <div class="bar"><span style="width:60%"></span></div><div class="btnrow"><button class="primary">📅 Al menú</button><button>🛒 A la lista</button></div></div></div>
          <button class="ghost block small" id="lookReset" style="margin-top:12px">Volver a la apariencia original</button>
          <div class="muted center" style="margin-top:8px">La apariencia se guarda en este móvil: Amparo puede elegir la suya.</div>`;
      },
      bind(view, $, on) {
        const set = patch => { window.Look.set(patch); App.render(); };
        view.querySelectorAll('[data-theme]').forEach(b => b.onclick = () => set({ theme: b.dataset.theme }));
        view.querySelectorAll('[data-accent]').forEach(b => b.onclick = () => set({ accent: b.dataset.accent }));
        view.querySelectorAll('[data-base]').forEach(b => b.onclick = () => set({ base: b.dataset.base }));
        view.querySelectorAll('[data-size]').forEach(b => b.onclick = () => set({ size: b.dataset.size }));
        on('#lookReset', () => set({ theme: 'auto', accent: 'naranja', base: 'calido', size: 'm' }));
      }
    },
    people: {
      html: () => `<div class="card list">${App.people().map(p => `<div class="item tap" data-person="${p.id}">${App.avatar(p)}<div class="grow"><b>${esc(p.name)}</b>${p.id === S.me() ? '<div class="muted">En este móvil</div>' : ''}</div>›</div>`).join('')}</div>
        <button class="block small ghost" id="addPerson">＋ Añadir persona</button>`,
      bind(view, $, on) {
        view.querySelectorAll('[data-person]').forEach(el => el.onclick = () => openPersonForm(S.get(el.dataset.person)));
        on('#addPerson', () => openPersonForm());
      }
    },
    groups: {
      html: () => {
        const cats = App.categories(), use = App.catUsage(), gs = App.groups();
        const cRow = c => {
          const sib = cats.filter(x => (x.group || '') === (c.group || '')), j = sib.indexOf(c);
          return `<div class="item"><div class="emoji">${esc(c.emoji)}</div><div class="grow tap" data-cat="${c.id}">${esc(c.name)}${use[c.id] ? `<div class="muted">${use[c.id]} uso${use[c.id] === 1 ? '' : 's'}</div>` : ''}</div>
            <button class="qbtn" data-cmv="${c.id}|-1" ${j === 0 ? 'disabled' : ''} aria-label="Subir">↑</button><button class="qbtn" data-cmv="${c.id}|1" ${j === sib.length - 1 ? 'disabled' : ''} aria-label="Bajar">↓</button></div>`;
        };
        const block = (g, list) => `<div class="card list"><div class="item${g ? ' tap" data-group="' + g.id : ''}" style="border-bottom:1px solid var(--line)"><div class="emoji">${g ? esc(g.emoji) : '📦'}</div>
            <div class="grow"><b>${g ? esc(g.name) : 'Sin supercategoría'}</b>${g && g.archived ? ' <span class="muted">(archivada)</span>' : ''}<div class="muted">${list.length} categoría${list.length === 1 ? '' : 's'}${g ? ' · toca para editar' : ' · cuentan en «Otros»'}</div></div>${g ? '›' : ''}</div>
          ${list.map(cRow).join('') || '<div class="muted" style="padding:8px">Sin categorías: al editar una categoría elige esta supercategoría.</div>'}</div>`;
        const none = cats.filter(c => !c.group || !S.get(c.group));
        return `<div class="muted" style="margin:4px 4px 0">Cada categoría va dentro de una supercategoría (Casa, Ocio, Viajes…). Se usan en Split, en la cuenta común y en tu parte personal: gráficas, filtros y presupuesto.</div>
          ${gs.map(g => block(g, cats.filter(c => c.group === g.id))).join('')}${none.length ? block(null, none) : ''}
          <div class="btnrow"><button class="small ghost" id="addGroup">＋ Supercategoría</button><button class="small ghost" id="addCat">＋ Categoría</button></div>
          <button class="block small" id="sortCats">📊 Ordenar por uso (las más usadas arriba)</button>
          <h2>Categorías de ingresos</h2><div class="muted" style="margin:0 4px 6px">Para clasificar lo que entra (nómina, devoluciones, aportaciones…).</div>
          <div class="card list">${App.incCategories().map(c => `<div class="item tap" data-icat="${c.id}"><div class="emoji">${esc(c.emoji)}</div><div class="grow">${esc(c.name)}</div>›</div>`).join('') || '<div class="muted" style="padding:8px">Se crean al abrir Dinero.</div>'}</div>
          <button class="block small ghost" id="addICat">＋ Añadir categoría de ingresos</button>`;
      },
      bind(view, $, on) {
        view.querySelectorAll('[data-group]').forEach(el => el.onclick = () => openGroupForm(S.get(el.dataset.group)));
        on('#addGroup', () => openGroupForm());
        view.querySelectorAll('[data-cat]').forEach(el => el.onclick = () => openCategoryForm(S.get(el.dataset.cat)));
        on('#addCat', () => openCategoryForm());
        view.querySelectorAll('[data-icat]').forEach(el => el.onclick = () => openCategoryForm(S.get(el.dataset.icat), true));
        on('#addICat', () => openCategoryForm(null, true));
        const cats = App.categories();
        const saveOrder = arr => S.putMany(arr.map((c, k) => ({ kind: 'category', data: Object.assign({}, c, { order: k }) })));
        // Sube o baja dentro de su supercategoría (cambia el sitio con la vecina del mismo grupo).
        view.querySelectorAll('[data-cmv]').forEach(b => b.onclick = () => {
          const [id, d] = b.dataset.cmv.split('|'), arr = cats.slice(), i = arr.findIndex(c => c.id === id), g = arr[i].group || '';
          let j = i + +d; while (j >= 0 && j < arr.length && (arr[j].group || '') !== g) j += +d;
          if (j < 0 || j >= arr.length) return;
          [arr[i], arr[j]] = [arr[j], arr[i]]; saveOrder(arr);
        });
        on('#sortCats', () => {
          // Uso de todo el historial (no solo los últimos meses).
          const n = {}; S.list('expense').forEach(e => { n[e.category] = (n[e.category] || 0) + 1; }); S.list('txn').forEach(t => { if (t.category) n[t.category] = (n[t.category] || 0) + 1; });
          const old = cats.slice();
          saveOrder(cats.slice().sort((a, b) => (n[b.id] || 0) - (n[a.id] || 0) || App.byOrder(a, b)));
          App.toast('Categorías ordenadas por uso', { undo: () => saveOrder(old) });
        });
      }
    },
    rules: {
      html() {
        const K = App.cuentas, rules = K ? (K.cfg().rules || []) : [];
        const ord = rules.map((r, i) => [r, i]).sort((a, b) => (a[0].k || "").localeCompare(b[0].k || ""));
        return `<div class="muted" style="margin:4px 4px 0">Al importar el extracto de la cuenta común, la app recuerda la categoría que eliges para cada comercio y la pone sola la próxima vez. Aquí puedes cambiarlas o borrarlas.</div>
          ${rules.length ? `<input id="rq" type="search" placeholder="🔍 Buscar comercio…" autocomplete="off" style="margin-top:8px">` : ''}
          <div class="card list" id="rlist">${ord.map(([r, i]) => {
            const cat = r.cat === '__move' ? { emoji: '🔁', name: 'Movimiento entre cuentas' } : App.category(r.cat), who = r.person ? App.person(r.person) : null;
            return `<div class="item tap" data-rule="${i}" data-rk="${esc((r.k || "").toLowerCase())}"><div class="emoji">${esc(cat.emoji)}</div><div class="grow"><b class="ellipsis" style="display:block">${esc(r.k)}</b>
              <div class="muted">${r.type === 'in' ? 'Entrada' : 'Gasto'} · ${esc(cat.name)}${who ? ' · ' + esc(who.name) : ''}</div></div>›</div>`;
          }).join('') || '<div class="muted" style="padding:8px">Aún no hay reglas: se aprenden al importar.</div>'}</div>
          <div class="muted" style="margin:0 4px">Las reglas de tu parte personal no salen aquí: se guardan cifradas con tu PIN.</div>`;
      },
      bind(view, $, on) {
        const K = App.cuentas;
        if ($('#rq')) $('#rq').oninput = () => { const q = $('#rq').value.trim().toLowerCase(); view.querySelectorAll('[data-rule]').forEach(el => el.style.display = el.dataset.rk.includes(q) ? '' : 'none'); };
        view.querySelectorAll('[data-rule]').forEach(el => el.onclick = () => {
          const rules = (K.cfg().rules || []).slice(), i = +el.dataset.rule, r = Object.assign({}, rules[i]);
          const opts = (r.type === 'in' ? App.incCategories() : App.categories()).map(c => `<option value="${c.id}" ${c.id === r.cat ? 'selected' : ''}>${esc(c.emoji)} ${esc(c.name)}</option>`).join('');
          const m = App.sheet(`<h3>🧠 ${esc(r.k)}</h3><div class="muted">${r.type === 'in' ? 'Entrada' : 'Gasto'} al importar</div>
            <label>Categoría</label><select id="rc"><option value="__move" ${r.cat === '__move' ? 'selected' : ''}>🔁 Movimiento entre cuentas</option>${opts}</select>
            <label>Persona</label><select id="rp"><option value="">—</option>${App.people().map(p => `<option value="${p.id}" ${p.id === r.person ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
            <div class="actions"><button class="danger" id="del">Borrar</button><button id="cancel">Cancelar</button><button class="primary" id="ok">Guardar</button></div>`);
          m.querySelector('#cancel').onclick = App.closeSheet;
          m.querySelector('#ok').onclick = () => { rules[i] = Object.assign(r, { cat: m.querySelector('#rc').value, person: m.querySelector('#rp').value || undefined }); K.putCfg({ rules }); App.closeSheet(); App.toast('Regla guardada'); };
          m.querySelector('#del').onclick = () => { const old = K.cfg().rules || []; rules.splice(i, 1); K.putCfg({ rules }); App.closeSheet(); App.toast('Regla borrada', { undo: () => K.putCfg({ rules: old }) }); };
        });
      }
    },
    money: {
      html() {
        const r = App.rates();
        return `<div class="card"><div class="muted" style="margin-bottom:10px">Unidades de cada moneda por 1 €. Se usan para pasar a euros los gastos de los viajes.</div>
          <div class="rates">${Object.keys(r).sort().map(c => `<label class="row"><span style="width:44px">${c}</span><input data-rate="${c}" type="text" inputmode="decimal" autocomplete="off" value="${r[c]}"></label>`).join('')}</div>
          <div class="row" style="margin-top:10px"><input id="newCur" placeholder="Otra (código, p. ej. AUD)" maxlength="3" style="text-transform:uppercase"><button class="small" id="addCur">Añadir</button></div>
          <button class="primary block" id="saveRates" style="margin-top:10px">Guardar tipos de cambio</button></div>`;
      },
      bind(view, $, on) {
        on('#addCur', () => {
          const c = $('#newCur').value.trim().toUpperCase();
          if (!/^[A-Z]{3}$/.test(c)) { App.toast('Escribe un código de 3 letras'); return; }
          try { new Intl.NumberFormat('es-ES', { style: 'currency', currency: c }); } catch (e) { App.toast('Moneda no reconocida'); return; }
          putSettings({ rates: Object.assign({}, App.rates(), { [c]: App.rates()[c] || 1 }) });
          App.toast('Añadida ' + c + '. Ajusta su tipo de cambio.');
        });
        on('#saveRates', () => {
          const nr = {};
          for (const inp of view.querySelectorAll('[data-rate]')) {
            const v = App.num(inp.value);
            if (!(v > 0)) { App.toast('Tipo no válido en ' + inp.dataset.rate); return; }
            nr[inp.dataset.rate] = v;
          }
          putSettings({ rates: nr }); App.toast('Tipos de cambio guardados');
        });
      }
    },
    stores: {
      html() {
        const habitual = App.habitualStore(), st = App.settings();
        return `<div class="card list tight">${App.stores().map(s => `<div class="item tap" data-store="${s.id}">${App.storeDot(s)}<div class="grow">${esc(s.name)}
            ${habitual && s.id === habitual.id ? '<span class="pill pos">habitual</span>' : ''}${s.compare === false ? ' <span class="pill zero">no compara</span>' : ''}</div>›</div>`).join('')}</div>
          <button class="block small ghost" id="addStore">＋ Añadir súper</button>
          <div class="card"><label style="margin-top:0">Recomendar ir a dos súpers si se ahorra al menos (€)</label>
            <input id="thr" type="text" inputmode="decimal" autocomplete="off" value="${st.pairThreshold || 3}"></div>`;
      },
      bind(view, $, on) {
        view.querySelectorAll('[data-store]').forEach(el => el.onclick = () => openStoreForm(S.get(el.dataset.store)));
        on('#addStore', () => openStoreForm());
        $('#thr').onchange = () => { const v = App.num($('#thr').value); if (v >= 0) { putSettings({ pairThreshold: v }); App.toast('Guardado'); } else App.toast('Número no válido'); };
      }
    },
    menu: {
      html() {
        const enabledMeals = App.settings().meals || C.MEALS.map(m => m.id);
        return `<div class="card"><label style="margin-top:0">Comidas que planificáis</label>
          <div class="chips">${C.MEALS.map(m => `<button data-meal="${m.id}" class="${enabledMeals.includes(m.id) ? 'on' : ''}">${m.emoji} ${m.name}</button>`).join('')}</div>
          <label>Personas que comen por defecto</label>
          <div class="row"><button class="qbtn" id="servMinus">−</button><b class="qval">${App.defaultServings()}</b><button class="qbtn" id="servPlus">+</button></div>
          <div class="muted" style="margin-top:8px">Se usa al poner comidas en el menú y al pasar recetas a la lista. Se puede cambiar en cada comida.</div></div>`;
      },
      bind(view, $, on) {
        const enabledMeals = App.settings().meals || C.MEALS.map(m => m.id);
        view.querySelectorAll('[data-meal]').forEach(b => b.onclick = () => {
          const id = b.dataset.meal;
          const next = enabledMeals.includes(id) ? enabledMeals.filter(x => x !== id) : C.MEALS.map(m => m.id).filter(x => enabledMeals.includes(x) || x === id);
          if (!next.length) { App.toast('Deja al menos una comida'); return; }
          putSettings({ meals: next });
        });
        on('#servMinus', () => putSettings({ servings: Math.max(1, App.defaultServings() - 1) }));
        on('#servPlus', () => putSettings({ servings: Math.min(12, App.defaultServings() + 1) }));
      }
    },
    sync: {
      html() {
        const last = S.lastSync() ? new Date(S.lastSync()).toLocaleString('es-ES') : 'nunca';
        return `<div class="card"><div>Última sincronización: <b>${esc(last)}</b></div>
          <div class="muted">Cambios pendientes de subir: ${S.pending()}</div>
          <button class="block" id="syncNow" style="margin-top:10px">🔄 Sincronizar ahora</button></div>
          <h2>Actualizar</h2><div class="card"><div class="muted">Si algo no responde o no ves lo último, fuerza la actualización. No se borra ningún dato.</div>
          <button class="block" id="hardReload" style="margin-top:10px">⬇️ Forzar actualización de la app</button></div>
          <h2>Sesión</h2><div class="card"><div class="muted">Para entrar otra vez necesitarás el código de casa.</div>
          <button class="block danger" id="logout" style="margin-top:10px">Cerrar sesión en este móvil</button></div>`;
      },
      bind(view, $, on) {
        on('#syncNow', () => { S.syncNow(); App.toast('Sincronizando…'); });
        on('#hardReload', App.hardReload);
        on('#logout', async () => {
          const pend = S.pending();
          const msg = pend ? `Hay ${pend} cambio(s) sin subir a la nube que se perderán.\n¿Cerrar sesión igualmente?` : '¿Cerrar sesión en este móvil? Los datos siguen en la nube; para volver a entrar necesitarás el código.';
          if (!await App.ask(msg, { ok: 'Cerrar sesión', danger: true })) return;
          S.logout(); App.render();
        });
      }
    },
    data: {
      html: () => `<div class="card"><div class="muted">Los datos están en la nube y en cada móvil. Además, cada semana se guarda sola una copia en este móvil.</div>
        <button class="block" data-sub="backups" style="margin-top:10px">🗂️ Copias automáticas de este móvil ›</button></div>
        <h2>Exportar e importar</h2><div class="card">
        <button class="block" id="exp">📤 Exportar copia (JSON)</button>
        <button class="block" id="csv" style="margin-top:8px">📊 Exportar gastos a CSV (Excel)</button>
        <button class="block" id="imp" style="margin-top:8px">📥 Importar copia</button>
        <input type="file" id="file" accept="application/json,.json" style="display:none"></div>`,
      bind(view, $, on) {
        on('#exp', exportBackup);
        on('#csv', exportCsv);
        on('#imp', () => $('#file').click());
        $('#file').onchange = ev => importBackup(ev.target.files[0]);
      }
    }
  };

  function personInUse(id) {
    return App.expenses().some(e => e.paidBy === id || (e.split && e.split[id])) || App.payments().some(p => p.from === id || p.to === id);
  }

  function colorPicker(m, current, onPick) {
    m.querySelectorAll('[data-c]').forEach(b => b.onclick = () => {
      onPick(b.dataset.c); m.querySelectorAll('[data-c]').forEach(x => x.classList.toggle('on', x === b));
    });
    return `<div class="colors">${COLORS.map(c => `<button data-c="${c}" style="background:${c}" class="${c === current ? 'on' : ''}"></button>`).join('')}</div>`;
  }

  function openStoreForm(s) {
    const isNew = !s;
    s = s ? Object.assign({}, s) : { id: 's-' + App.uid(), name: '', color: COLORS[App.stores().length % COLORS.length], factor: 1, order: App.stores().length, compare: true };
    const isHabitual = App.settings().habitualStore === s.id;
    let color = s.color;
    const m = App.sheet(`<h3>${isNew ? 'Nuevo súper' : 'Editar súper'}</h3>
      <label>Nombre</label><input id="nm" value="${esc(s.name)}" maxlength="30" autocomplete="off">
      <label>Color</label><div id="colors"></div>
      <label>Nivel de precios estimado</label>
      <div class="row"><input id="factor" type="range" min="0.80" max="1.25" step="0.01" value="${s.factor || 1}" class="grow"><b id="fval" style="width:64px;text-align:right"></b></div>
      <div class="muted">Se usa solo para productos sin precio real en este súper (100% = como Mercadona).</div>
      <label class="row check-line"><input type="checkbox" id="cmp" ${s.compare !== false ? 'checked' : ''}> Incluir en las comparaciones</label>
      <label class="row check-line"><input type="checkbox" id="hab" ${isHabitual ? 'checked' : ''}> Es nuestro súper habitual</label>
      <div class="actions">${isNew ? '' : '<button class="danger" id="del">Eliminar</button>'}<button id="cancel">Cancelar</button><button class="primary" id="ok">Guardar</button></div>`);
    const $ = x => m.querySelector(x);
    $('#colors').innerHTML = colorPicker(m, color, c => { color = c; });
    colorPicker(m, color, c => { color = c; });
    const fv = () => { $('#fval').textContent = Math.round(App.num($('#factor').value) * 100) + '%'; };
    $('#factor').oninput = fv; fv();
    $('#cancel').onclick = App.closeSheet;
    $('#ok').onclick = () => {
      const name = $('#nm').value.trim();
      if (!name) { App.toast('Escribe un nombre'); return; }
      S.put('store', Object.assign(s, { name, color, factor: App.num($('#factor').value) || 1, compare: $('#cmp').checked }));
      if ($('#hab').checked && !isHabitual) putSettings({ habitualStore: s.id });
      App.closeSheet();
    };
    const del = $('#del');
    if (del) del.onclick = async () => {
      if (isHabitual) { App.notify('Es vuestro súper habitual. Marca otro como habitual antes de eliminarlo.'); return; }
      if (!await App.confirmDelete(`¿Eliminar ${s.name}? Sus precios apuntados dejarán de usarse.`)) return;
      App.closeSheet(); App.removeWithUndo('store', s, 'Súper eliminado');
    };
  }

  function openPersonForm(p) {
    const isNew = !p;
    p = p ? Object.assign({}, p) : { id: 'p-' + App.uid(), name: '', color: COLORS[App.people().length % COLORS.length] };
    let color = p.color;
    const m = App.sheet(`<h3>${isNew ? 'Nueva persona' : 'Editar persona'}</h3>
      <label>Nombre</label><input id="nm" value="${esc(p.name)}" maxlength="30" autocomplete="off">
      <label>Color</label><div id="colors"></div>
      <div class="actions">${isNew ? '' : '<button class="danger" id="del">Eliminar</button>'}<button id="cancel">Cancelar</button><button class="primary" id="ok">Guardar</button></div>`);
    m.querySelector('#colors').innerHTML = colorPicker(m, color, c => { color = c; });
    colorPicker(m, color, c => { color = c; });
    m.querySelector('#cancel').onclick = App.closeSheet;
    m.querySelector('#ok').onclick = () => {
      const name = m.querySelector('#nm').value.trim();
      if (!name) { App.toast('Escribe un nombre'); return; }
      S.put('person', Object.assign(p, { name, color })); App.closeSheet();
    };
    const del = m.querySelector('#del');
    if (del) del.onclick = async () => {
      if (personInUse(p.id)) { App.notify('No se puede eliminar: aparece en gastos o pagos.'); return; }
      if (p.id === S.me()) { App.notify('No puedes eliminarte a ti mismo en este móvil.'); return; }
      if (!await App.confirmDelete('¿Eliminar a ' + p.name + '?')) return;
      App.closeSheet(); App.removeWithUndo('person', p, 'Persona eliminada');
    };
  }

  function openGroupForm(g) {
    const isNew = !g;
    g = g ? Object.assign({}, g) : { id: 'g-' + App.uid(), name: '', emoji: '🧳', order: App.groups().length + 1 };
    const m = App.sheet(`<h3>${isNew ? 'Nueva supercategoría' : 'Editar supercategoría'}</h3>
      <div class="muted">Agrupa categorías (Casa, Ocio…) o un viaje concreto, p. ej. «Viaje Japón 2026», para ver lo que cuesta.</div>
      <div class="row"><div style="width:80px"><label>Emoji</label><input id="em" value="${esc(g.emoji)}" maxlength="8" class="center"></div>
      <div class="grow"><label>Nombre</label><input id="nm" value="${esc(g.name)}" maxlength="30" autocomplete="off"></div></div>
      ${isNew ? '' : `<label class="row check-line"><input type="checkbox" id="arch" ${g.archived ? 'checked' : ''}> Archivada (no aparece al añadir gastos)</label>`}
      <div class="actions">${isNew ? '' : '<button class="danger" id="del">Eliminar</button>'}<button id="cancel">Cancelar</button><button class="primary" id="ok">Guardar</button></div>`);
    m.querySelector('#cancel').onclick = App.closeSheet;
    m.querySelector('#ok').onclick = () => {
      const name = m.querySelector('#nm').value.trim();
      if (!name) { App.toast('Escribe un nombre'); return; }
      const arch = m.querySelector('#arch');
      S.put('group', Object.assign(g, { name, emoji: m.querySelector('#em').value.trim() || '🧳', archived: arch ? arch.checked : false }));
      App.closeSheet();
    };
    const del = m.querySelector('#del');
    if (del) del.onclick = async () => {
      if (App.expenses().some(e => e.group === g.id)) { App.notify('Tiene gastos. Puedes archivarla en lugar de eliminarla.'); return; }
      if (!await App.confirmDelete('¿Eliminar la supercategoría ' + g.name + '? Sus categorías quedarán sin supercategoría.')) return;
      App.closeSheet(); App.removeWithUndo('group', g, 'Supercategoría eliminada');
    };
  }

  function openCategoryForm(c, inc) {
    const isNew = !c;
    c = c ? Object.assign({}, c) : Object.assign({ id: (inc ? 'i-' : 'c-') + App.uid(), name: '', emoji: inc ? '💰' : '🏷️', group: null, order: (inc ? App.incCategories() : App.categories()).length + 1 }, inc ? { inc: true } : {});
    inc = !!c.inc;
    const m = App.sheet(`<h3>${isNew ? 'Nueva categoría' : 'Editar categoría'}</h3>
      <div class="row"><div style="width:80px"><label>Emoji</label><input id="em" value="${esc(c.emoji)}" maxlength="8" class="center"></div>
      <div class="grow"><label>Nombre</label><input id="nm" value="${esc(c.name)}" maxlength="30" autocomplete="off"></div></div>
      <div style="${inc ? 'display:none' : ''}"><label>Supercategoría (grupo)</label><select id="gr"><option value="">Sin supercategoría</option>
        ${App.groups().map(g => `<option value="${g.id}" ${g.id === c.group ? 'selected' : ''}>${esc(g.emoji)} ${esc(g.name)}</option>`).join('')}</select></div>
      <div class="actions">${isNew ? '' : '<button class="danger" id="del">Eliminar</button>'}<button id="cancel">Cancelar</button><button class="primary" id="ok">Guardar</button></div>`);
    m.querySelector('#cancel').onclick = App.closeSheet;
    m.querySelector('#ok').onclick = () => {
      const name = m.querySelector('#nm').value.trim();
      if (!name) { App.toast('Escribe un nombre'); return; }
      S.put('category', Object.assign(c, { name, emoji: m.querySelector('#em').value.trim() || '🏷️', group: m.querySelector('#gr').value || null }));
      App.closeSheet();
    };
    const del = m.querySelector('#del');
    if (del) del.onclick = async () => {
      const n = App.expenses().filter(e => e.category === c.id).length + S.list('txn').filter(t => t.category === c.id).length;
      if (!await App.confirmDelete(n ? `Hay ${n} movimiento(s) con esta categoría; quedarán como "Sin categoría". ¿Eliminar ${c.name}?` : `¿Eliminar la categoría ${c.name}?`)) return;
      App.closeSheet(); App.removeWithUndo('category', c, 'Categoría eliminada');
    };
  }

  // ---------- Exportar / importar ----------
  function exportBackup() {
    App.shareOrDownload(`split-carlis-${App.today()}.json`, JSON.stringify({ app: 'split-carlis', version: 2, items: S.exportAll() }), 'application/json');
  }
  function importBackup(file) {
    if (!file) return;
    const r = new FileReader();
    r.onload = async () => {
      try {
        const data = JSON.parse(r.result);
        if (data.app !== 'split-carlis' || !Array.isArray(data.items)) throw new Error('No es una copia de Split Carlis');
        const n = data.items.filter(i => i.kind === 'expense' && !i.deleted).length;
        if (!await App.ask(`¿Importar la copia (${n} gastos)? Se combinará con los datos actuales y se subirá a la nube.`, { ok: 'Importar' })) return;
        S.importAll(data.items); App.toast('Copia importada');
      } catch (e) { App.notify('No se pudo importar: ' + e.message); }
    };
    r.readAsText(file);
  }
  function exportCsv() {
    const ps = App.people();
    const q = v => '"' + String(v).replace(/"/g, '""') + '"';
    const num = c => (c / 100).toFixed(2).replace('.', ',');
    const rows = [['Fecha', 'Tipo', 'Descripción', 'Grupo', 'Categoría', 'Importe', 'Moneda', 'Total €', 'Pagado por', ...ps.map(p => 'Parte ' + p.name + ' €')].map(q).join(';')];
    App.expenses().sort((a, b) => a.date.localeCompare(b.date)).forEach(e => {
      const { total, shares } = L.expenseShares(e);
      rows.push([e.date, 'Gasto', e.description, App.group(e.group).name, App.category(e.category).name, String(e.amount).replace('.', ','), e.currency, num(total), App.person(e.paidBy).name,
        ...ps.map(p => num(shares[p.id] || 0))].map(q).join(';'));
    });
    App.payments().sort((a, b) => a.date.localeCompare(b.date)).forEach(p => {
      rows.push([p.date, 'Pago', `${App.person(p.from).name} → ${App.person(p.to).name}${p.note ? ' (' + p.note + ')' : ''}`, '', '', String(p.amount).replace('.', ','), 'EUR',
        num(Math.round(p.amount * 100)), App.person(p.from).name, ...ps.map(() => '')].map(q).join(';'));
    });
    App.shareOrDownload('split-carlis.csv', '﻿' + rows.join('\r\n'), 'text/csv');
  }

  App.modules.settings = { render };
})();
