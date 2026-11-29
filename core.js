// Núcleo compartido: utilidades, datos, navegación entre módulos, entrada y catálogo.
(function () {
  'use strict';
  const L = window.Logic, S = window.Store, D = window.DEFAULTS, C = window.CATALOG, SL = window.ShopLogic;
  const App = window.App = { L, S, D, C, SL, modules: {} };

  // ---------- Datos ----------
  const byOrder = (a, b) => (a.order || 0) - (b.order || 0) || (a.name || '').localeCompare(b.name || '');
  App.byOrder = byOrder;
  App.people = () => S.list('person').sort((a, b) => a.name.localeCompare(b.name));
  App.groups = () => S.list('group').sort(byOrder);
  // Categorías de gasto (las de ingreso llevan inc: true y van aparte).
  App.categories = () => S.list('category').filter(c => !c.inc).sort(byOrder);
  App.incCategories = () => S.list('category').filter(c => c.inc).sort(byOrder);
  // Cuántas veces se ha usado cada categoría los últimos 4 meses (gastos de Split y de la cuenta común).
  let usageV = -1, usage = {};
  App.catUsage = extra => {
    if (S.version() !== usageV) {
      usageV = S.version(); usage = {};
      const since = App.addDays(App.today(), -120);
      S.list('expense').forEach(e => { if (e.category && e.date >= since) usage[e.category] = (usage[e.category] || 0) + 1; });
      S.list('txn').forEach(t => { if (t.type === 'out' && t.category && t.date >= since) usage[t.category] = (usage[t.category] || 0) + 1; });
    }
    if (!extra) return usage;
    const u = Object.assign({}, usage); Object.entries(extra).forEach(([k, v]) => { u[k] = (u[k] || 0) + v; }); return u;
  };
  // Botones de categoría: arriba las más usadas (hasta 6) y después el resto en el orden de Ajustes.
  // collapse: el resto se esconde tras «Ver todas» (salvo la elegida).
  App.catChips = (sel, opts) => {
    opts = opts || {};
    const list = opts.list || App.categories(), u = App.catUsage(opts.extra);
    const top = list.filter(c => u[c.id]).sort((a, b) => u[b.id] - u[a.id] || byOrder(a, b)).slice(0, 6);
    const rest = list.filter(c => !top.includes(c));
    const chip = c => `<button data-cat="${c.id}" class="${c.id === sel ? 'on' : ''}">${App.esc(c.emoji)} ${App.esc(c.name)}</button>`;
    if (!top.length || !opts.collapse || opts.open) return top.map(chip).join('') + rest.map(chip).join('');
    return top.map(chip).join('') + rest.filter(c => c.id === sel).map(chip).join('') + `<button data-morecats>Ver todas (${rest.length})…</button>`;
  };
  App.expenses = () => S.list('expense');
  App.payments = () => S.list('payment');
  App.settings = () => Object.assign({}, D.settings, S.get('settings') || {});
  App.rates = () => Object.assign({}, D.settings.rates, App.settings().rates);
  App.person = id => S.get(id) || { id, name: '¿?', color: '#999' };
  App.group = id => S.get(id) || { id, name: 'Sin grupo', emoji: '❔' };
  App.category = id => S.get(id) || { id, name: 'Sin categoría', emoji: '📦' };
  App.splitState = () => ({ people: App.people(), expenses: App.expenses(), payments: App.payments() });

  App.stores = () => S.list('store').sort(byOrder);
  App.compareStores = () => App.stores().filter(s => s.compare !== false);
  App.products = () => S.list('product').sort((a, b) => a.name.localeCompare(b.name, 'es'));
  App.productsById = () => { const m = {}; App.products().forEach(p => { m[p.id] = p; }); return m; };
  App.recipes = () => S.list('recipe').sort((a, b) => a.name.localeCompare(b.name, 'es'));
  App.recipesById = () => { const m = {}; App.recipes().forEach(r => { m[r.id] = r; }); return m; };
  App.meals = () => S.list('meal');
  App.shopItems = () => S.list('shopitem');
  App.purchases = () => S.list('purchase').sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));
  // Secciones del súper (editables). Los productos guardan la «key» de su sección (p. ej. 'fruta').
  App.sections = () => {
    const l = S.list('section').sort(byOrder);
    return l.length ? l.map(x => Object.assign({}, x, { id: x.key })) : C.SECTIONS;
  };
  App.section = key => { const l = App.sections(); return l.find(s => s.id === key) || l.find(s => s.id === 'otros') || l[l.length - 1]; };
  App.shopTemplates = () => S.list('shoptpl').sort(byOrder);
  App.menuTemplates = () => S.list('menutpl').sort(byOrder);

  // Despensa: un registro «stock» por producto que se controla (lo comprado entra solo).
  App.stockId = pid => 'stk-' + pid;
  App.stocks = () => S.list('stock');
  App.stockCtx = () => ({ purchases: App.purchases(), meals: App.meals(), recipesById: App.recipesById(), now: Date.now() });
  // { pid: {qty, perDay, daysLeft, stock} } de todo lo que hay en la despensa.
  App.pantry = (ctx) => {
    ctx = ctx || App.stockCtx();
    const out = {};
    App.stocks().forEach(st => { const p = S.get(st.product); if (p) out[st.product] = Object.assign(SL.stockLevel(st, p, ctx), { stock: st }); });
    return out;
  };
  // Ajuste a mano: fija lo que hay ahora (desde aquí se vuelve a calcular).
  App.setStock = (pid, qty) => S.put('stock', { id: App.stockId(pid), product: pid, qty: Math.max(0, Math.round((+qty || 0) * 100) / 100), at: Date.now() });
  App.mealDef = id => C.MEALS.find(m => m.id === id) || { id, emoji: '🍴', name: id };
  App.enabledMeals = () => { const on = App.settings().meals || C.MEALS.map(m => m.id); return C.MEALS.filter(m => on.includes(m.id)); };
  App.defaultServings = () => App.settings().servings || 2;
  App.habitualStore = () => { const st = App.stores(); return st.find(s => s.id === App.settings().habitualStore) || st[0] || null; };
  // Súper en el que estás comprando (por móvil).
  App.currentStore = () => {
    let id = null; try { id = localStorage.getItem('splitcarlis.store'); } catch (e) {}
    return (id && S.get(id)) || App.habitualStore();
  };
  App.setCurrentStore = id => { try { localStorage.setItem('splitcarlis.store', id); } catch (e) {} };

  App.uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  App.today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
  App.monthOf = d => (d || '').slice(0, 7);
  App.addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
  App.mondayOf = iso => { const d = new Date(iso + 'T12:00:00'); const wd = (d.getDay() + 6) % 7; d.setDate(d.getDate() - wd); return d.toISOString().slice(0, 10); };

  // ---------- Formato ----------
  const eurFmt = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' });
  App.eur = cents => eurFmt.format(cents / 100);
  App.euros = x => eurFmt.format(x || 0);
  App.money = (amount, cur) => {
    try {
      return new Intl.NumberFormat('es-ES', { style: 'currency', currency: cur || 'EUR', currencyDisplay: 'narrowSymbol',
        maximumFractionDigits: L.decimalsOf(cur), minimumFractionDigits: L.decimalsOf(cur) }).format(amount);
    } catch (e) { return amount + ' ' + cur; }
  };
  App.esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const esc = App.esc;
  App.initials = n => (n || '?').trim().split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase() || '?';
  App.avatar = (p, sm) => `<div class="avatar${sm ? ' sm' : ''}" style="background:${esc(p.color)}">${esc(App.initials(p.name))}</div>`;
  App.fmtDate = d => new Date(d + 'T12:00:00').toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short', year: d.slice(0, 4) === App.today().slice(0, 4) ? undefined : 'numeric' });
  App.fmtMonth = m => { const s = new Date(m + '-15T12:00:00').toLocaleDateString('es-ES', { month: 'long', year: 'numeric' }); return s[0].toUpperCase() + s.slice(1); };
  App.balPill = c => c > 0 ? `<span class="pill pos">le deben ${App.eur(c)}</span>`
    : c < 0 ? `<span class="pill neg">debe ${App.eur(-c)}</span>` : `<span class="pill zero">en paz</span>`;
  App.storeDot = s => `<span class="sdot" style="background:${esc(s.color || '#999')}"></span>`;
  App.srcBadge = src => src === 'estimado' ? '<span class="badge est" title="Precio orientativo">est.</span>'
    : src === 'web' ? '<span class="badge web">web</span>' : src === 'ticket' ? '<span class="badge real">ticket</span>' : '<span class="badge real">real</span>';
  // ---------- Nutrición ----------
  // IR = ingesta de referencia diaria de un adulto (etiquetado UE).
  const RI = { kcal: 2000, p: 50, hc: 260, g: 70, fib: 25, sal: 6 };
  const NUT_ROWS = [['kcal', 'Energía', 'kcal'], ['p', 'Proteínas', 'g'], ['hc', 'Hidratos', 'g'], ['g', 'Grasas', 'g'], ['fib', 'Fibra', 'g'], ['sal', 'Sal', 'g']];
  App.fmtN = (v, k) => (v || 0).toLocaleString('es-ES', { maximumFractionDigits: k === 'kcal' ? 0 : (v || 0) < 10 ? 1 : 0 });
  App.kcal = n => `${App.fmtN(n.kcal, 'kcal')} kcal`;
  // Cuadrícula con energía, macros, fibra y sal, el % de la IR y el reparto de calorías.
  App.nutGrid = function (n, opts) {
    opts = opts || {};
    const pk = n.p * 4, hk = n.hc * 4, gk = n.g * 9, tk = pk + hk + gk;
    const bar = tk > 0 ? `<div class="macrobar"><span style="width:${pk / tk * 100}%;background:var(--m-p)"></span><span style="width:${hk / tk * 100}%;background:var(--m-hc)"></span><span style="width:${gk / tk * 100}%;background:var(--m-g)"></span></div>
      <div class="macroleg"><span><i style="background:var(--m-p)"></i>Proteínas ${Math.round(pk / tk * 100)}%</span><span><i style="background:var(--m-hc)"></i>Hidratos ${Math.round(hk / tk * 100)}%</span><span><i style="background:var(--m-g)"></i>Grasas ${Math.round(gk / tk * 100)}%</span></div>` : '';
    return `<div class="nutgrid">${NUT_ROWS.map(([k, lbl, u]) => `<div><b>${App.fmtN(n[k], k)}<small> ${u}</small></b><span>${lbl}</span>${opts.noRI ? '' : `<em>${Math.round((n[k] || 0) / RI[k] * 100)}% IR</em>`}</div>`).join('')}</div>${opts.noBar ? '' : bar}`;
  };
  // Lee números escritos a la española o a la inglesa: "0,89", "0.89", "1.234,56", "3 €".
  App.num = v => {
    let s = String(v == null ? '' : v).trim().replace(/[€\s]/g, '');
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    const n = parseFloat(s);
    return isFinite(n) ? n : NaN;
  };

  // ---------- Avisos, diálogos y hojas ----------
  App.toast = function (msg, opts) {
    opts = opts || {};
    document.querySelectorAll('.toast').forEach(t => t.remove());
    const t = document.createElement('div');
    t.className = 'toast';
    t.innerHTML = `<span>${esc(msg)}</span>${opts.undo ? '<button class="toast-undo">Deshacer</button>' : ''}`;
    document.body.appendChild(t);
    if (opts.undo) t.querySelector('.toast-undo').onclick = () => { t.remove(); opts.undo(); };
    setTimeout(() => t.remove(), opts.ms || (opts.undo ? 5000 : 2400));
  };
  // Diálogo propio (confirm/alert del navegador fallan en apps instaladas).
  App.ask = function (msg, opts) {
    opts = Object.assign({ ok: 'Aceptar', cancel: 'Cancelar', danger: false }, opts);
    return new Promise(resolve => {
      const root = document.createElement('div');
      root.className = 'overlay dialog';
      root.innerHTML = `<div class="dlg" role="alertdialog"><div>${esc(msg).replace(/\n/g, '<br>')}</div>
        <div class="actions">${opts.cancel ? `<button data-no>${esc(opts.cancel)}</button>` : ''}
        <button data-yes class="${opts.danger ? 'danger-solid' : 'primary'}">${esc(opts.ok)}</button></div></div>`;
      document.body.appendChild(root);
      // Es una entrada del historial: el gesto atrás lo cierra como «Cancelar».
      const done = (v, fromPop) => {
        if (!root.isConnected) return;
        root.remove(); openDialog = null;
        if (!fromPop) navBack();
        resolve(v);
      };
      openDialog = { cancel: () => done(false, true) };
      navPush(navState());
      root.querySelector('[data-yes]').onclick = () => done(true);
      const no = root.querySelector('[data-no]');
      if (no) no.onclick = () => done(false);
      root.addEventListener('click', ev => { if (ev.target === root) done(false); });
    });
  };
  App.confirmDelete = msg => App.ask(msg, { ok: 'Eliminar', danger: true });
  App.notify = msg => App.ask(msg, { cancel: null });

  // Hojas apilables (p. ej. elegir producto encima del formulario de receta).
  const sheets = [];
  // Cada hoja abierta es una entrada del historial, así el gesto atrás la cierra.
  App.sheet = function (html, opts) {
    opts = opts || {};
    if (!opts.stack) App.closeAllSheets();
    const ov = document.createElement('div');
    ov.className = 'overlay';
    ov.style.zIndex = 20 + sheets.length * 2;
    ov.innerHTML = `<div class="sheet" role="dialog"><div class="grabber"></div>${html}</div>`;
    ov.addEventListener('click', ev => { if (ev.target === ov) App.closeSheet(); });
    document.body.appendChild(ov);
    document.body.style.overflow = 'hidden';
    sheets.push(ov);
    navPush(navState());
    return ov.querySelector('.sheet');
  };
  function closeTop(fromPop) {
    const ov = sheets.pop();
    if (!ov) return;
    ov.remove();
    if (!sheets.length) document.body.style.overflow = '';
    if (!fromPop) navBack();
  }
  // Ojo: se usa directamente como onclick, así que no admite parámetros.
  App.closeSheet = function () { closeTop(false); };
  App.closeAllSheets = function () { while (sheets.length) closeTop(false); };

  // Elimina un dato con opción de deshacer.
  App.removeWithUndo = function (kind, data, msg) {
    S.remove(kind, data);
    App.toast(msg || 'Eliminado', { undo: () => S.put(kind, data) });
  };

  // ---------- Navegación ----------
  const MODS = [
    { id: 'home', icon: '🏠', name: 'Inicio', title: 'Inicio', subs: [] },
    { id: 'budget', icon: '📊', name: 'Presupuesto', title: 'Presupuesto', group: 'money', subs: [['month', 'Mes'], ['charts', 'Gráficas'], ['moves', 'Movim.'], ['bills', 'Recibos'], ['year', 'Año']] },
    { id: 'common', icon: '🏦', name: 'Común', title: 'Cuenta común', group: 'money', subs: [['summary', 'Resumen'], ['charts', 'Gráficas'], ['moves', 'Movimientos']] },
    { id: 'split', icon: '💶', name: 'Split', title: 'Gastos compartidos', group: 'money', subs: [['balance', 'Saldo'], ['moves', 'Movimientos'], ['stats', 'Resumen']] },
    { id: 'personal', icon: '🔒', name: 'Personal', title: 'Personal', group: 'money', subs: [['summary', 'Resumen'], ['charts', 'Gráficas'], ['moves', 'Movimientos'], ['budget', 'Presupuesto']] },
    { id: 'menu', icon: '📅', name: 'Menú', title: 'Menú', group: 'food', subs: [] },
    { id: 'recipes', icon: '🍳', name: 'Recetas', title: 'Recetas', group: 'food', subs: [] },
    { id: 'shop', icon: '🛒', name: 'Compra', title: 'Compra', group: 'food', subs: [['list', 'Lista'], ['pantry', 'Despensa'], ['prices', 'Productos'], ['analysis', 'Análisis']] },
    { id: 'chores', icon: '🧹', name: 'Tareas', title: 'Tareas', subs: [['week', 'Semana'], ['list', 'Tareas'], ['rank', 'Ranking']] },
    // Ajustes no va en la barra: se abre con el ⚙️ de la cabecera.
    { id: 'settings', icon: '⚙️', name: 'Ajustes', title: 'Ajustes', subs: [], hidden: true }
  ];
  // La barra de abajo agrupa módulos: Dinero (presupuesto, cuenta común, Split, personal) y Comida (menú, recetas, compra).
  const GROUPS = [
    { id: 'home', icon: '🏠', name: 'Inicio' },
    { id: 'money', icon: '💶', name: 'Dinero' },
    { id: 'food', icon: '🍽️', name: 'Comida' },
    { id: 'chores', icon: '🧹', name: 'Tareas' }
  ];
  const groupOf = mod => mod.group || mod.id;
  const groupMods = g => MODS.filter(m => !m.hidden && groupOf(m) === g);
  // La app siempre se abre en Inicio; de cada módulo se recuerda la última pestaña.
  const nav = (() => { try { return JSON.parse(localStorage.getItem('splitcarlis.nav')) || {}; } catch (e) { return {}; } })();
  App.nav = { mod: 'home', sub: Object.assign({ split: 'balance', shop: 'list' }, nav.sub || {}, { settings: 'hub' }), last: Object.assign({ money: 'split', food: 'menu' }, nav.last || {}) };
  const saveNav = () => { try { localStorage.setItem('splitcarlis.nav', JSON.stringify(App.nav)); } catch (e) {} };

  // ---------- Atrás (gesto o botón del móvil) ----------
  // Cada pantalla, pestaña, hoja y diálogo es una entrada del historial. Atrás cierra lo que esté
  // abierto o vuelve a la pantalla anterior, hasta Inicio; desde Inicio sale de la app.
  // Los «atrás» que hace la propia app (al cerrar con un botón) se agrupan en un history.go(-n)
  // y las entradas nuevas esperan a que termine, porque el navegador los procesa de forma asíncrona.
  let openDialog = null;
  let backN = 0, awaitingPop = false, flushT = null;
  const pendingPush = [];
  function navState() {
    return { sc: 1, mod: App.nav.mod, sub: App.nav.sub[App.nav.mod] || null, sheets: sheets.length, dialog: !!openDialog };
  }
  function navPush(st) { if (backN || awaitingPop || flushT) { pendingPush.push(st); scheduleNav(); } else history.pushState(st, ''); }
  function navBack() { if (pendingPush.length) { pendingPush.pop(); return; } backN++; scheduleNav(); }
  function scheduleNav() { if (!flushT && !awaitingPop) flushT = setTimeout(flushNav, 0); }
  function flushNav() {
    flushT = null;
    if (awaitingPop) return;
    if (backN) { const n = backN; backN = 0; awaitingPop = true; history.go(-n); return; }
    while (pendingPush.length) history.pushState(pendingPush.shift(), '');
  }
  // Guarda el scroll de la pantalla actual en su entrada, para recuperarlo al volver.
  function rememberScroll() {
    if (backN || awaitingPop || flushT || pendingPush.length) return;
    try { history.replaceState(Object.assign({}, history.state, { y: window.scrollY }), ''); } catch (e) {}
  }
  App.go = function (mod, sub) {
    const same = App.nav.mod === mod && (!sub || App.nav.sub[mod] === sub);
    if (same) { App.render(); window.scrollTo(0, 0); return; }
    rememberScroll();
    App.nav.mod = mod;
    if (sub) App.nav.sub[mod] = sub;
    saveNav();
    navPush(navState());
    App.render(); window.scrollTo(0, 0);
  };
  history.replaceState({ sc: 1, mod: 'home', sub: null, sheets: 0, guard: true }, '');
  window.addEventListener('popstate', ev => {
    const st = ev.state || {};
    if (awaitingPop) { awaitingPop = false; flushNav(); return; }
    // Atrás del usuario: primero se cierra el diálogo o las hojas que hubiera.
    if (openDialog && !st.dialog) { openDialog.cancel(); return; }
    const keep = st.sheets || 0;
    if (sheets.length > keep) { while (sheets.length > keep) closeTop(true); }
    if (!st.sc) return;
    const mod = st.mod || 'home';
    const changed = mod !== App.nav.mod || (st.sub && st.sub !== App.nav.sub[mod]);
    if (changed) {
      App.nav.mod = mod;
      if (st.sub) App.nav.sub[mod] = st.sub;
      saveNav(); App.render();
      window.scrollTo(0, st.y || 0);
    }
  });

  const view = App.view = document.getElementById('view');
  const navEl = document.getElementById('nav');
  navEl.innerHTML = GROUPS.map(g => `<button data-grp="${g.id}"><span class="ic">${g.icon}</span>${g.name}</button>`).join('');
  navEl.querySelectorAll('[data-grp]').forEach(b => b.addEventListener('click', () => {
    const g = b.dataset.grp, mods = groupMods(g), last = App.nav.last[g];
    App.go(mods.some(m => m.id === last) ? last : mods[0].id);
  }));
  document.getElementById('setBtn').addEventListener('click', () => App.go('settings', 'hub'));
  document.getElementById('syncBtn').addEventListener('click', () => { S.syncNow(); App.toast('Sincronizando…'); });
  const fab = document.getElementById('fab');
  fab.addEventListener('click', () => { if (App.fabAction) App.fabAction(); });

  function renderHeader() {
    const st = S.status(), pend = S.pending();
    const dot = document.getElementById('syncDot'), txt = document.getElementById('syncTxt');
    let cls = '', t = '';
    if (S.persistError && S.persistError()) { cls = 'err'; t = 'No se guarda en el móvil'; }
    else if (st === 'syncing') { cls = 'warn'; t = 'Sincronizando'; }
    else if (st === 'bad_secret') { cls = 'err'; t = 'Código no válido'; }
    else if (st === 'offline') { cls = 'warn'; t = pend ? `Sin conexión · ${pend}` : 'Sin conexión'; }
    else if (st === 'error') { cls = 'err'; t = pend ? `Error · ${pend}` : 'Error'; }
    else if (pend) { cls = 'warn'; t = `${pend} pendiente${pend > 1 ? 's' : ''}`; }
    else if (st === 'ok') { cls = 'ok'; t = 'Al día'; }
    else { t = '…'; }
    dot.className = 'dot ' + cls; txt.textContent = t;
    const mod = MODS.find(m => m.id === App.nav.mod) || MODS[0];
    document.getElementById('title').textContent = mod.group ? (GROUPS.find(g => g.id === mod.group) || mod).name : mod.title;
    const me = S.me() && App.person(S.me());
    document.getElementById('subtitle').textContent = me ? 'Hola, ' + me.name : 'Split Carlis';
  }
  App.renderHeader = renderHeader;

  function renderSubtabs(mod) {
    const el = document.getElementById('subtabs');
    const sibs = groupMods(groupOf(mod));
    if (!mod.subs.length && sibs.length < 2) { el.innerHTML = ''; el.hidden = true; return; }
    el.hidden = false;
    const cur = App.nav.sub[mod.id];
    el.innerHTML = (sibs.length > 1 ? `<div class="modtabs">${sibs.map(m => `<button data-gm="${m.id}" class="${m.id === mod.id ? 'on' : ''}"><span>${m.icon}</span>${m.name}</button>`).join('')}</div>` : '')
      + (mod.subs.length ? `<div class="seg">${mod.subs.map(([id, name]) => `<button data-sub="${id}" class="${id === cur ? 'on' : ''}">${name}</button>`).join('')}</div>` : '');
    el.querySelectorAll('[data-gm]').forEach(b => b.onclick = () => App.go(b.dataset.gm));
    el.querySelectorAll('[data-sub]').forEach(b => b.onclick = () => App.go(mod.id, b.dataset.sub));
  }

  let lastVersion = -1;
  S.onChange(() => {
    renderHeader();
    if (S.version() !== lastVersion) App.render();
  });

  // Si una pantalla falla, se muestra el error con un botón para recargar
  // (en lugar de que la app parezca no hacer nada).
  // Si al redibujar (p. ej. llega una sincronización) estabas escribiendo en un campo de la pantalla,
  // se mantiene el texto, el cursor y el teclado abierto.
  App.render = function () {
    if (!App.started) return; // hasta que estén cargados todos los módulos (App.start)
    const ae = document.activeElement;
    let keep = null;
    if (ae && view.contains(ae) && /^(INPUT|TEXTAREA)$/.test(ae.tagName)) {
      // El campo se reconoce por su id o, si no tiene, por su primer atributo data-*.
      const da = [...ae.attributes].find(a => a.name.startsWith('data-'));
      const sel = ae.id ? '#' + CSS.escape(ae.id) : da ? `[${da.name}="${CSS.escape(da.value)}"]` : null;
      if (sel) keep = { sel, v: ae.value, s: ae.selectionStart, e: ae.selectionEnd };
    }
    try { renderInner(); } catch (e) { showFailure(e); }
    if (keep) {
      const n = view.querySelector(keep.sel);
      if (n && n !== ae && view.contains(n)) {
        if (n.value !== keep.v) { n.value = keep.v; n.dispatchEvent(new Event('input')); }
        n.focus({ preventScroll: true });
        try { n.setSelectionRange(keep.s, keep.e); } catch (x) { /* algunos tipos no lo admiten */ }
      }
    }
  };

  // ---------- Teclado del móvil ----------
  // Con el teclado abierto: las hojas se colocan encima de él (no detrás), la barra de abajo se esconde
  // y el campo en el que escribes se lleva a la vista, con los resultados de búsqueda justo debajo.
  const root = document.documentElement, vv = window.visualViewport;
  function syncViewport() {
    if (!vv) return;
    const kb = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
    root.style.setProperty('--kb', kb + 'px');
    root.style.setProperty('--vvh', Math.round(vv.height) + 'px');
    const hdr = document.querySelector('header'), sub = document.getElementById('subtabs');
    root.style.setProperty('--hdr', ((hdr ? hdr.offsetHeight : 60) + (sub && !sub.hidden ? sub.offsetHeight : 0) + 8) + 'px');
  }
  if (vv) { vv.addEventListener('resize', () => { syncViewport(); revealFocused(); }); vv.addEventListener('scroll', syncViewport); }
  syncViewport();
  const isTextField = el => el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !/^(checkbox|radio|range|button|submit|file|color)$/.test(el.type)));
  function revealFocused() {
    const el = document.activeElement;
    if (!isTextField(el)) return;
    const visible = vv ? vv.height : window.innerHeight;
    const r = el.getBoundingClientRect();
    if (el.closest('.sheet')) {
      // Dentro de una hoja: que el campo (y lo que tiene debajo) quede a la vista.
      if (el.classList.contains('search')) return; // los buscadores de hoja ya van fijos arriba
      if (r.bottom > visible - 12 || r.top < 0) el.scrollIntoView({ block: 'center' });
    } else if (el.classList.contains('search')) {
      // Buscadores de pantalla: el campo arriba, para ver los resultados debajo.
      el.scrollIntoView({ block: 'start' });
    } else if (r.bottom > visible - 12) el.scrollIntoView({ block: 'center' });
  }
  document.addEventListener('focusin', ev => {
    if (!isTextField(ev.target)) return;
    document.body.classList.add('typing');
    syncViewport();
    setTimeout(revealFocused, 350); // tras abrirse el teclado
  });
  document.addEventListener('focusout', () => {
    setTimeout(() => { if (!isTextField(document.activeElement)) document.body.classList.remove('typing'); }, 120);
  });
  function showFailure(e) {
    console.error(e);
    document.body.classList.remove('noapp');
    view.innerHTML = `<div class="card"><b>⚠️ Algo ha fallado al abrir esta sección.</b>
      <div class="muted" style="margin-top:6px">Suele arreglarse recargando la app. Si se repite, avisa con este mensaje:</div>
      <div class="note" style="word-break:break-word">${esc(e && (e.stack || e.message) || e).slice(0, 400)}</div>
      <button class="primary block" id="hardReload">🔄 Recargar la app</button></div>`;
    view.querySelector('#hardReload').onclick = App.hardReload;
  }
  // Recarga borrando la caché de la app (los datos no se tocan).
  App.hardReload = async function () {
    try {
      if (window.caches) for (const k of await caches.keys()) await caches.delete(k);
      if (navigator.serviceWorker) for (const r of await navigator.serviceWorker.getRegistrations()) await r.update();
    } catch (e) { console.warn(e); }
    location.reload();
  };
  // Cualquier error inesperado se enseña (antes podía fallar un botón sin que se notara).
  const reportError = err => {
    console.error(err);
    if (!view.innerHTML.trim()) return showFailure(err);
    App.toast('⚠️ Algo ha fallado: ' + ((err && err.message) || err));
  };
  window.addEventListener('error', ev => reportError(ev.error || ev.message));
  window.addEventListener('unhandledrejection', ev => reportError(ev.reason));
  // Ejecuta una acción de guardar y, si falla, lo dice claramente.
  App.safely = function (what, fn) {
    try { return fn(); } catch (e) {
      console.error(e);
      App.notify(`No se ha podido ${what}.
${(e && e.message) || e}

Prueba Ajustes → Forzar actualización de la app y vuelve a intentarlo.`);
    }
  };

  function renderInner() {
    lastVersion = S.version();
    if (!S.loggedIn()) { document.body.classList.add('noapp'); return renderLogin(); }
    ensureSeed();
    if (!S.me() || !S.get(S.me())) { document.body.classList.add('noapp'); return renderWhoAmI(); }
    document.body.classList.remove('noapp');
    const mod = MODS.find(m => m.id === App.nav.mod) || MODS[0];
    if (mod.subs.length && !mod.subs.some(s => s[0] === App.nav.sub[mod.id])) App.nav.sub[mod.id] = mod.subs[0][0];
    renderHeader();
    renderSubtabs(mod);
    navEl.querySelectorAll('[data-grp]').forEach(b => b.classList.toggle('active', b.dataset.grp === groupOf(mod)));
    if (mod.group && App.nav.last[mod.group] !== mod.id) { App.nav.last[mod.group] = mod.id; saveNav(); }
    document.body.classList.toggle('on-settings', mod.id === 'settings');
    App.fabAction = null;
    // Conserva la posición de scroll al refrescar por sincronización.
    const y = window.scrollY;
    App.modules[mod.id].render(App.nav.sub[mod.id]);
    window.scrollTo(0, y);
    fab.hidden = !App.fabAction;
    if (S.status() === 'bad_secret') {
      view.insertAdjacentHTML('afterbegin', `<div class="banner">El código de casa ya no es válido. Ve a Ajustes → Cerrar sesión y vuelve a entrar con el código correcto.</div>`);
    }
  };

  // ---------- Datos iniciales ----------
  // v1: personas, grupos y categorías. v2: súpers, productos y recetas.
  // Solo tras haber descargado lo que hay en la nube, para no pisar datos existentes.
  function ensureSeed() {
    if (!S.lastSync()) return;
    const changes = [];
    if (!S.has('p-carlos') && !S.list('person').length) {
      D.people.forEach(p => changes.push({ kind: 'person', data: p }));
      D.groups.forEach(g => changes.push({ kind: 'group', data: g }));
      D.categories.forEach(c => changes.push({ kind: 'category', data: c }));
    }
    const st = App.settings();
    if ((st.catalogVersion || 1) < C.VERSION) {
      C.STORES.forEach(s => { if (!S.has(s.id)) changes.push({ kind: 'store', data: s }); });
      C.PRODUCTS.forEach(p => {
        const cur = S.get(p.id);
        if (!S.has(p.id)) changes.push({ kind: 'product', data: p });
        // v3: marca como esenciales los productos que ya existían (sin tocar los que hayáis decidido).
        else if (cur) {
          const patch = {};
          if (p.essential && cur.essential === undefined) Object.assign(patch, { essential: true, every: p.every, essentialQty: p.essentialQty });
          // v4: información nutricional (solo si el producto aún no tiene y sigue con la misma unidad).
          if (p.nut && !cur.nut && cur.unit === p.unit) patch.nut = p.nut;
          if (Object.keys(patch).length) changes.push({ kind: 'product', data: Object.assign({}, cur, patch) });
        }
      });
      C.RECIPES.forEach(r => { if (!S.has(r.id)) changes.push({ kind: 'recipe', data: r }); });
      // v6: tareas del hogar y premios de ejemplo (editables).
      if ((st.catalogVersion || 1) < 6 && App.choreSeed && !S.list('chore').length) App.choreSeed().forEach(x => changes.push(x));
      if ((st.catalogVersion || 1) < 5) {
        if (!S.list('section').length) C.SECTIONS.forEach((x, i) => changes.push({ kind: 'section', data: { id: 'sec-' + x.id, key: x.id, emoji: x.emoji, name: x.name, order: i } }));
        if (!S.list('shoptpl').length) C.SHOP_TEMPLATES.forEach((t, i) => changes.push({ kind: 'shoptpl', data: { id: 'tpl-s-' + t.id, emoji: t.emoji, name: t.name, items: t.items, order: i } }));
        if (!S.list('menutpl').length) C.MENU_TEMPLATES.forEach((t, i) => changes.push({ kind: 'menutpl', data: { id: 'tpl-m-' + t.id, emoji: t.emoji, name: t.name, plan: t.plan, order: i } }));
      }
      changes.push({ kind: 'settings', data: Object.assign({}, S.get('settings') || D.settings, {
        catalogVersion: C.VERSION, habitualStore: st.habitualStore || 's-mercadona',
        meals: st.meals || C.MEALS.map(m => m.id), servings: st.servings || 2, pairThreshold: st.pairThreshold || 3
      }) });
    } else if (!S.has('settings')) changes.push({ kind: 'settings', data: D.settings });
    S.putMany(changes); // avisa una vez; el render que provoca ya ve todo creado
  }

  // ---------- Entrada con código ----------
  async function renderLogin() {
    document.getElementById('subtabs').hidden = true;
    view.innerHTML = `<div class="login"><img src="cats-wide.jpg?v=5" alt="Monchi y Hierba"><h1>Split Carlis</h1>
      <div class="muted">Gastos, menú y compra de casa · con Monchi y Hierba 🐱🐈‍⬛</div><div class="card" id="loginCard"><div class="muted">Conectando…</div></div></div>`;
    const card = view.querySelector('#loginCard');
    let serverState;
    try { serverState = await S.serverStatus(); } catch (e) {
      card.innerHTML = `<div>No hay conexión. La primera vez necesitas internet para entrar.</div>
        <button class="primary block" id="retry" style="margin-top:12px">Reintentar</button>`;
      card.querySelector('#retry').onclick = renderLogin;
      return;
    }
    const creating = serverState === 'new';
    card.innerHTML = creating
      ? `<b>Crea el código de casa</b><div class="muted" style="margin-top:4px">Es la contraseña que compartiréis Amparo y tú. Mínimo 6 caracteres. Apúntala: sin ella no se puede entrar.</div>
         <label>Código</label><input id="c1" type="password" autocomplete="new-password">
         <label>Repite el código</label><input id="c2" type="password" autocomplete="new-password">
         <button class="primary block" id="go" style="margin-top:14px">Crear y entrar</button>`
      : `<b>Introduce el código de casa</b><div class="muted" style="margin-top:4px">El mismo en los dos móviles.</div>
         <label>Código</label><input id="c1" type="password" autocomplete="current-password">
         <button class="primary block" id="go" style="margin-top:14px">Entrar</button>`;
    const go = card.querySelector('#go');
    const label = creating ? 'Crear y entrar' : 'Entrar';
    const submit = async () => {
      const c1 = card.querySelector('#c1').value;
      if (creating) {
        if (c1.length < 6) { App.toast('Mínimo 6 caracteres'); return; }
        if (c1 !== card.querySelector('#c2').value) { App.toast('Los códigos no coinciden'); return; }
      } else if (!c1) return;
      go.disabled = true; go.textContent = 'Comprobando…';
      try {
        const r = await S.login(c1, creating);
        if (r === 'created') { App.render(); App.notify('Código creado. Dáselo a Amparo para que entre desde su móvil.'); }
        else if (r === 'ok') App.render();
        else if (r === 'not_configured') renderLogin();
        else { App.toast(r === 'too_short' ? 'Mínimo 6 caracteres' : 'Código incorrecto'); go.disabled = false; go.textContent = label; }
      } catch (e) {
        App.toast(/too_many/.test(e.message) ? 'Demasiados intentos. Espera 10 minutos.' : 'Sin conexión. Inténtalo de nuevo.');
        go.disabled = false; go.textContent = label;
      }
    };
    go.onclick = submit;
    card.querySelectorAll('input').forEach(i => i.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); }));
  }

  function renderWhoAmI() {
    document.getElementById('subtabs').hidden = true;
    const ps = App.people();
    view.innerHTML = `<div class="login"><img src="cats-wide.jpg?v=5" alt="Monchi y Hierba"><h1>¿Quién eres?</h1>
      <div class="muted">Así la app sabe quién paga por defecto en este móvil.</div>
      <div class="card list">${ps.length ? ps.map(p => `<div class="item tap" data-me="${p.id}">${App.avatar(p)}<div class="grow"><b>${esc(p.name)}</b></div>›</div>`).join('')
        : '<div class="muted">Cargando…</div>'}</div></div>`;
    view.querySelectorAll('[data-me]').forEach(el => el.onclick = () => { S.setMe(el.dataset.me); App.render(); });
  }

  // ---------- Exportar ----------
  App.shareOrDownload = async function (filename, text, mime) {
    const blob = new Blob([text], { type: mime });
    try {
      const file = new File([blob], filename, { type: mime });
      if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: filename }); return; }
    } catch (err) { if (err && err.name === 'AbortError') return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };

  // Enlaces directos (p. ej. desde un aviso): #chores, #chores/rank…
  function goHash(h) {
    const [m, s] = (h || '').replace(/^#/, '').split('/');
    if (m && MODS.some(x => x.id === m)) App.go(m, s || null);
  }
  App.start = function () {
    App.started = true;
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
      navigator.serviceWorker.addEventListener('message', ev => { if (ev.data && ev.data.go) goHash(ev.data.go); });
    }
    App.render();
    if (location.hash) { goHash(location.hash); try { history.replaceState(history.state, '', location.pathname + location.search); } catch (e) {} }
  };
})();
