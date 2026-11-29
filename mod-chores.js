// Módulo Tareas del hogar. Sin planificar: al «Empezar tareas» se eligen las del momento (la frecuencia sugiere
// lo que toca), quién las hace (las dos personas o una) y la app las reparte según los puntos de los últimos días
// y quién hizo cada una la última vez. Cocinar sale sola del menú y la compra se apunta al terminarla.
// Calendario con lo hecho, ranking, logros y premios.
(function () {
  'use strict';
  const App = window.App, S = App.S;
  const esc = App.esc;
  const DAY_NAMES = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
  const DAY_SHORT = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];
  const WEEK = 7 * 86400000;
  const fmtShort = d => new Date(d + 'T12:00:00').toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
  let week = App.mondayOf(App.today());
  let filterWho = '';           // '' = todos
  let rankPeriod = 'week', achWho = null;

  // ---------- Datos ----------
  const chores = () => S.list('chore').sort(App.byOrder);
  const occs = () => S.list('chorewk');
  const rewards = () => S.list('reward').sort(App.byOrder);
  const occId = (cid, date) => `ch-${cid}-${date}`;
  const cookOccId = mealId => `ch-cook-${mealId}`;
  const choreOf = o => S.get(o.chore) || { id: o.chore, emoji: '❔', name: 'Tarea borrada', weight: o.w || 1 };
  const doer = o => o.doneBy || o.who;
  // Tareas a dos (o más): «plus» = quién más tiene que hacerla; «doneWith» = quién más la hizo.
  const uniq = a => a.filter((v, i) => v && a.indexOf(v) === i);
  const team = o => uniq([o.who].concat(o.plus || []));
  const doers = o => uniq([doer(o)].concat(o.doneWith || []));
  const share = (o, l) => (o.w || 1) / Math.max(1, l.length); // a partes iguales
  const fpt = x => String(Math.round(x * 10) / 10).replace('.', ',');
  const names = ids => ids.map(id => App.person(id).name).join(' y ');
  const avs = ids => ids.length > 1 ? `<span class="avpair">${ids.map(id => App.avatar(App.person(id), 1)).join('')}</span>` : App.avatar(App.person(ids[0]), 1);
  // Al tocar la persona: A → B → … → todos juntos → A.
  const nextTeam = (cur, ids) => cur.length > 1 ? [ids[0]] : (() => { const i = ids.indexOf(cur[0]); return i === ids.length - 1 && ids.length > 1 ? ids.slice() : [ids[(i + 1) % ids.length]]; })();
  const weekDates = w => Array.from({ length: 7 }, (_, i) => App.addDays(w, i));
  const isPastWeek = w => App.addDays(w, 6) < App.today();

  // Parte de cada persona (como «porcentaje» en los gastos). Por defecto, a partes iguales.
  function shares() {
    const ps = App.people(), st = App.settings().choreShares || {}, out = {};
    let tot = 0;
    ps.forEach(p => { out[p.id] = st[p.id] > 0 ? +st[p.id] : 1; tot += out[p.id]; });
    ps.forEach(p => { out[p.id] /= tot || 1; });
    return out;
  }

  // ---------- Frecuencias ----------
  function freqText(c) {
    if (c.link === 'cook') return 'Cada comida del menú · ' + (c.cookMeals || ['comida', 'cena']).map(m => App.mealDef(m).name).join(', ');
    const f = c.freq || {}, day = DAY_NAMES[f.day != null ? f.day : 5].toLowerCase();
    if (f.type === 'daily') return 'Cada día';
    if (f.type === 'days') return (f.days || []).length ? (f.days || []).slice().sort().map(i => DAY_SHORT[i]).join(' · ') : 'Sin días';
    if (f.type === 'everyN') return `Cada ${f.n || 2} semanas · ${day}`;
    if (f.type === 'monthly') return `Cada mes · día ${f.monthDay || 1}`;
    return `Cada semana · ${day}`;
  }
  const freqGroup = c => c.link ? 5 : ({ daily: 0, days: 1, weekly: 2, everyN: 3, monthly: 4 })[(c.freq || {}).type] ?? 2;
  const GROUPS = ['Cada día', 'Varios días a la semana', 'Cada semana', 'Cada varias semanas', 'Cada mes', 'Del menú y la compra'];

  // ---------- Qué toca (sugerencias) ----------
  const intervalDays = c => {
    const f = c.freq || {};
    return f.type === 'daily' ? 1 : f.type === 'days' ? Math.max(1, Math.round(7 / Math.max(1, (f.days || []).length))) :
      f.type === 'everyN' ? 7 * (f.n || 2) : f.type === 'monthly' ? 30 : 7;
  };
  const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
  // { last, days, interval, due, never, ratio }
  function dueInfo(c) {
    const today = App.today();
    let last = null;
    occs().forEach(o => { if (o.chore === c.id && o.doneAt && (!last || o.date > last)) last = o.date; });
    const interval = intervalDays(c), days = last ? daysBetween(last, today) : null;
    return { last, days, interval, never: !last, due: !last || days >= interval, ratio: last ? days / interval : 1 };
  }
  const dueText = d => d.never ? 'aún no se ha hecho' : d.days === 0 ? 'hecha hoy' : d.days === 1 ? 'hecha ayer' : `hace ${d.days} días`;
  // Lo que toca y aún no está en la lista de hoy.
  App.choreDue = () => {
    const today = App.today(), inToday = new Set(occs().filter(o => o.date === today && !o.skip && !o.meal).map(o => o.chore));
    return chores().filter(c => !c.link && c.active !== false && !inToday.has(c.id)).map(c => ({ c, d: dueInfo(c) })).filter(x => x.d.due && !x.d.never)
      .sort((a, b) => b.d.ratio - a.d.ratio);
  };

  // Reparto del día: a quien lleve menos puntos en los últimos 14 días (según su parte), más lo que ya tenga hoy,
  // evitando que repita la tarea que hizo la última vez. Se puede retocar antes de empezar.
  // shuffle = true: reparto alternativo (para «Otro reparto»), con un poco de azar por tarea y persona.
  function assignDay(tasks, people, shuffle) {
    const sh = shares(), today = App.today(), since = App.addDays(today, -14), load = {}, last = {};
    people.forEach(p => { load[p] = 0; });
    occs().forEach(o => {
      if (o.doneAt && o.date >= since && o.date < today) { const d = doers(o); d.forEach(p => { if (load[p] != null) load[p] += share(o, d) * 0.5; }); } // historial: pesa la mitad
      if (o.date === today && !o.skip) { const t = team(o); t.forEach(p => { if (load[p] != null) load[p] += share(o, t); }); }
    });
    occs().filter(o => o.doneAt).sort((a, b) => a.date.localeCompare(b.date)).forEach(o => { last[o.chore] = doer(o); });
    const order = tasks.slice().sort((a, b) => (b.w - a.w) || a.chore.localeCompare(b.chore));
    if (shuffle) order.sort((a, b) => (b.w - a.w) || (Math.random() - 0.5)); // mismo peso: orden al azar
    return order.map(t => {
      const c = S.get(t.chore) || {};
      const cand = (c.people || []).filter(p => people.includes(p));
      const pool = cand.length ? cand : people;
      let best = pool[0], bestScore = Infinity;
      pool.forEach(p => {
        const share = sh[p] || 1 / people.length;
        let score = (load[p] + t.w) / share + (shuffle ? Math.random() * t.w * 1.5 / share : 0);
        if (last[t.chore] === p && pool.length > 1) score += t.w / share * 1.2;
        if (score < bestScore - 1e-9) { bestScore = score; best = p; }
      });
      load[best] += t.w; last[t.chore] = best;
      return Object.assign({}, t, { who: best });
    });
  }

  // ---------- Empezar tareas ----------
  function openStart() {
    const ps = App.people(), today = App.today(), mon = App.mondayOf(today);
    const todayList = occs().filter(o => o.date === today && !o.meal && !o.skip);
    const inToday = new Set(todayList.filter(o => !o.doneAt).map(o => o.chore));
    const list = chores().filter(c => c.active !== false).map(c => ({ c, d: dueInfo(c) }));
    const due = list.filter(x => !x.c.link && x.d.due && !x.d.never && !inToday.has(x.c.id)).sort((a, b) => b.d.ratio - a.d.ratio);
    const linked = list.filter(x => x.c.link && !inToday.has(x.c.id)).sort((a, b) => App.byOrder(a.c, b.c));
    const rest = list.filter(x => !x.c.link && !due.includes(x) && !inToday.has(x.c.id)).sort((a, b) => App.byOrder(a.c, b.c));
    const linkText = c => {
      if (c.link === 'shop') { const so = shopOccThisWeek(), n = App.shopItems().filter(i => !i.checked).length;
        return (so && so.doneAt ? 'ya hecha esta semana · ' : '') + `${n} en la lista · se marca sola al terminar la compra`; }
      const ms = App.meals().filter(m => m.date === today && m.recipe && (c.cookMeals || ['comida', 'cena']).includes(m.meal));
      return ms.length ? `en el menú de hoy: ${ms.map(m => App.mealDef(m.meal).name.toLowerCase()).join(', ')} (ya son tarea)` : 'hoy no hay nada en el menú';
    };
    const pick = {}; due.forEach(x => { pick[x.c.id] = true; });
    const who = {}; ps.forEach(p => { who[p.id] = true; });
    let step = 1, plan = [];
    const m = App.sheet('<div id="startBox"></div>');
    const box = m.querySelector('#startBox');
    const hint = c => (App.extras && App.extras.choreHint ? App.extras.choreHint(c) : '');
    const row = x => `<label class="item check"><input type="checkbox" data-sc="${x.c.id}" ${pick[x.c.id] ? 'checked' : ''}>
      <div class="emoji">${esc(x.c.emoji)}</div><div class="grow"><div class="ellipsis">${esc(x.c.name)}</div>
      <div class="muted ellipsis">${esc(x.c.link ? linkText(x.c) : dueText(x.d))}${hint(x.c) ? ' · ' + hint(x.c) : ''}</div></div><span class="ptspill">${x.c.weight || 1}</span></label>`;
    function draw1() {
      const sel = list.filter(x => pick[x.c.id]), pts = sel.reduce((a, x) => a + (x.c.weight || 1), 0);
      box.innerHTML = `<h3>▶️ Empezar tareas</h3>
        <label>¿Quién las va a hacer?</label><div class="chips">${ps.map(p => `<button data-who="${p.id}" class="${who[p.id] ? 'on' : ''}">${esc(p.name)}</button>`).join('')}</div>
        ${inToday.size ? `<div class="note">Hoy ya hay ${inToday.size} tarea${inToday.size === 1 ? '' : 's'} en marcha; aquí añades más.</div>` : ''}
        ${due.length ? `<div class="section-label">⭐ Tocan (según su frecuencia)</div><div class="list tight">${due.map(row).join('')}</div>` : ''}
        <div class="section-label">${due.length ? 'Otras' : 'Elige las de ahora'}</div><div class="list tight">${rest.map(row).join('')}</div>
        ${linked.length ? `<div class="section-label">🛒 Compra y cocina (a mano)</div><div class="list tight">${linked.map(row).join('')}</div>` : ''}
        <div class="totalbar"><div class="grow"><b>${sel.length} tarea${sel.length === 1 ? '' : 's'}</b><div class="muted">${pts} puntos</div></div>
          <button id="cancel">Cancelar</button><button class="primary" id="next" ${sel.length && Object.values(who).some(Boolean) ? '' : 'disabled'}>Repartir ›</button></div>`;
      box.querySelectorAll('[data-who]').forEach(b => b.onclick = () => { who[b.dataset.who] = !who[b.dataset.who]; draw1(); });
      box.querySelectorAll('[data-sc]').forEach(cb => cb.onchange = () => { pick[cb.dataset.sc] = cb.checked; draw1(); });
      box.querySelector('#cancel').onclick = App.closeSheet;
      box.querySelector('#next').onclick = () => {
        const people = ps.filter(p => who[p.id]).map(p => p.id);
        plan = assignDay(list.filter(x => pick[x.c.id]).map(x => ({ chore: x.c.id, w: x.c.weight || 1 })), people);
        step = 2; draw2();
      };
    }
    function draw2() {
      const people = ps.filter(p => who[p.id]), tot = {};
      people.forEach(p => { tot[p.id] = 0; }); plan.forEach(t => { const tm = uniq([t.who].concat(t.plus || [])); tm.forEach(id => { tot[id] = (tot[id] || 0) + t.w / tm.length; }); });
      box.innerHTML = `<h3>🤝 Reparto de ahora</h3>
        <div class="muted">${people.length > 1 ? 'Según los puntos de los últimos 14 días y quién hizo cada una la última vez. Toca una persona para cambiarla o ponerla a los dos (👥, puntos a medias).' : `Todo para ${esc(people[0].name)}.`}</div>
        <div class="row" style="gap:14px;margin:10px 0;flex-wrap:wrap">${people.map(p => `<span class="row" style="gap:6px">${App.avatar(p, 1)}<b>${fpt(tot[p.id])} pts</b></span>`).join('')}</div>
        <div class="list tight">${plan.map((t, i) => { const c = S.get(t.chore) || {}; return `<div class="item"><div class="emoji">${esc(c.emoji)}</div><div class="grow ellipsis">${esc(c.name)}</div>
          <span class="ptspill">+${t.w}</span><button class="avbtn" data-pw="${i}">${avs(uniq([t.who].concat(t.plus || [])))}</button></div>`; }).join('')}</div>
        <div class="actions"><button id="back">‹ Volver</button>${people.length > 1 ? '<button id="again">🔀 Otro reparto</button>' : ''}<button class="primary" id="go">✅ ¡A por ello!</button></div>`;
      box.querySelectorAll('[data-pw]').forEach(b => b.onclick = () => {
        const t = plan[+b.dataset.pw], nx = nextTeam(uniq([t.who].concat(t.plus || [])), people.map(p => p.id));
        t.who = nx[0]; t.plus = nx.slice(1); draw2();
      });
      box.querySelector('#back').onclick = () => { step = 1; draw1(); };
      // Otro reparto: mezcla de verdad. Se prueban muchos repartos al azar de estas tareas (respetando quién puede
      // hacer cada una) y se queda el más equilibrado en puntos que cambie más cosas respecto al actual.
      if (box.querySelector('#again')) box.querySelector('#again').onclick = () => {
        const ids = people.map(p => p.id);
        const gap = pl => { const tt = {}; ids.forEach(id => { tt[id] = 0; }); pl.forEach(t => { tt[t.who] += t.w; }); const v = Object.values(tt); return Math.max(...v) - Math.min(...v); };
        const changes = pl => pl.filter((t, i) => t.who !== plan[i].who || (plan[i].plus || []).length).length;
        let best = null, bestScore = Infinity;
        for (let k = 0; k < 200; k++) {
          const cand = plan.map(t => {
            const c = S.get(t.chore) || {}, ok = (c.people || []).filter(p => ids.includes(p)), pool = ok.length ? ok : ids;
            return Object.assign({}, t, { who: pool[Math.floor(Math.random() * pool.length)], plus: [] });
          });
          const ch = changes(cand);
          if (!ch) continue;
          const score = gap(cand) * 10 - ch + Math.random();
          if (score < bestScore) { bestScore = score; best = cand; }
        }
        if (!best) { App.toast('Con estas tareas y personas no hay otro reparto posible'); return; }
        plan = best; draw2();
      };
      box.querySelector('#go').onclick = () => {
        const busy = new Set(occs().filter(o => o.date === today && !o.meal && !o.skip && !o.doneAt).map(o => o.chore));
        const dup = plan.filter(t => busy.has(t.chore));
        if (dup.length) { plan = plan.filter(t => !busy.has(t.chore)); App.toast(`Ya estaba${dup.length === 1 ? '' : 'n'} en marcha: ${dup.map(t => (S.get(t.chore) || {}).name).join(', ')}`); if (!plan.length) { App.closeSheet(); return; } }
        S.putMany(plan.map(t => ({ kind: 'chorewk', data: { id: `ch-${t.chore}-${today}-${App.uid()}`, chore: t.chore, date: today, week: mon, w: t.w, who: t.who, plus: t.plus && t.plus.length ? t.plus : [], started: true, createdAt: Date.now() } })));
        App.closeSheet();
        App.toast(`▶️ ${plan.length} tarea${plan.length === 1 ? '' : 's'} en marcha. ¡Ánimo!`);
        if (App.nav.mod !== 'chores' && App.nav.mod !== 'home') App.go('chores', 'week');
      };
    }
    draw1();
  }

  // ---------- Generar y repartir la semana ----------
  // Lo que debería haber en la semana según las tareas activas y el menú.
  function wanted(monday) {
    const out = [], rById = App.recipesById(), end = App.addDays(monday, 6);
    chores().filter(c => c.active !== false && c.link === 'cook').forEach(c => {
      {
        const ms = c.cookMeals || ['comida', 'cena'];
        App.meals().forEach(m => {
          if (m.recipe && rById[m.recipe] && ms.includes(m.meal) && m.date >= monday && m.date <= end)
            out.push({ id: cookOccId(m.id), chore: c.id, date: m.date, meal: m.id, w: c.weight || 1 });
        });
      }
    });
    return out;
  }

  // Reparto: cada tarea va a quien menos puntos lleve (según su parte), penalizando que repita
  // la misma tarea que la última vez (rotación). Determinista: los dos móviles llegan al mismo reparto.
  function assign(monday, list, fixed) {
    const ps = App.people().map(p => p.id).sort(), sh = shares();
    const load = {}; ps.forEach(p => { load[p] = 0; });
    fixed.forEach(o => { if (load[o.who] != null) load[o.who] += o.w || 1; });
    const last = {};
    occs().filter(o => o.week < monday).sort((a, b) => a.date.localeCompare(b.date)).forEach(o => { last[o.chore] = doer(o); });
    fixed.slice().sort((a, b) => a.date.localeCompare(b.date)).forEach(o => { last[o.chore] = o.who; });
    return list.slice().sort((a, b) => a.date.localeCompare(b.date) || (b.w - a.w) || a.id.localeCompare(b.id)).map(o => {
      const c = S.get(o.chore) || {};
      const cand = (c.people || []).filter(p => load[p] != null);
      const pool = cand.length ? cand : ps;
      let best = null, bestScore = Infinity;
      pool.forEach(p => {
        const share = sh[p] || 1 / ps.length;
        let score = (load[p] + o.w) / share;
        if (last[o.chore] === p && pool.length > 1) score += o.w / share * 1.2;
        if (score < bestScore - 1e-9) { bestScore = score; best = p; }
      });
      load[best] += o.w; last[o.chore] = best;
      return Object.assign({}, o, { week: monday, who: best });
    });
  }

  // Crea lo que falta, quita lo que ya no toca (si no estaba hecho) y actualiza puntos y fechas del menú.
  function ensureWeek(monday) {
    if (!S.lastSync() || !App.people().length || !chores().length || isPastWeek(monday)) return;
    const want = wanted(monday), byId = {};
    want.forEach(o => { byId[o.id] = o; });
    const all = occs().filter(o => o.week === monday), changes = [];
    // Limpieza del sistema anterior: lo que se planificó solo y no se hizo desaparece (lo hecho se queda).
    all.forEach(o => { if (!o.meal && !o.started && !o.doneAt) changes.push({ kind: 'chorewk', data: o, deleted: true }); });
    const existing = all.filter(o => o.meal);
    existing.forEach(o => {
      const w = byId[o.id];
      if (!w) { if (!o.doneAt) changes.push({ kind: 'chorewk', data: o, deleted: true }); return; }
      const upd = {};
      if (!o.doneAt && o.w !== w.w) upd.w = w.w;
      if (o.meal && o.date !== w.date) upd.date = w.date;
      if (Object.keys(upd).length) changes.push({ kind: 'chorewk', data: Object.assign({}, o, upd) });
    });
    const have = new Set(existing.map(o => o.id));
    // Solo se crean tareas de hoy en adelante (no aparecen «atrasadas» de días que ya pasaron).
    const today = App.today();
    const missing = want.filter(o => !have.has(o.id) && o.date >= today);
    if (missing.length) assign(monday, missing, existing.filter(o => byId[o.id])).forEach(o => changes.push({ kind: 'chorewk', data: o }));
    if (changes.length) S.putMany(changes);
  }
  let ensureT = null;
  function cleanupOld() {
    const old = occs().filter(o => !o.meal && !o.started && !o.doneAt && isPastWeek(o.week));
    if (old.length) S.putMany(old.map(o => ({ kind: 'chorewk', data: o, deleted: true })));
    // Los puntos de una tarea mandan en toda la semana actual (hechas o no); las semanas pasadas no se tocan.
    const mon = App.mondayOf(App.today());
    const rew = occs().filter(o => o.week >= mon).map(o => { const c = S.get(o.chore); return c && (c.weight || 1) !== (o.w || 1) ? Object.assign({}, o, { w: c.weight || 1 }) : null; }).filter(Boolean);
    if (rew.length) S.putMany(rew.map(o => ({ kind: 'chorewk', data: o })));
    // Hechas y puestas «a los dos» después: la hicieron los dos (puntos a medias).
    const fix = occs().filter(o => o.doneAt && (o.plus || []).length && !(o.doneWith || []).length && doer(o) === o.who);
    if (fix.length) S.putMany(fix.map(o => ({ kind: 'chorewk', data: Object.assign({}, o, { doneWith: o.plus.slice() }) })));
  }
  function scheduleEnsure() {
    clearTimeout(ensureT);
    ensureT = setTimeout(() => {
      if (!App.started || !S.lastSync()) return;
      cleanupOld();
      const cur = App.mondayOf(App.today());
      ensureWeek(cur);
      if (week > cur) ensureWeek(week);
    }, 250);
  }
  S.onChange(scheduleEnsure);

  // ---------- Hacer / deshacer (y enlaces con Menú y Compra) ----------
  function setDone(o, done, by, withIds) {
    const cur = S.get(o.id) || o;
    const dw = withIds || (by && by !== cur.who ? [] : (cur.plus || []));
    const upd = Object.assign({}, cur, done ? { doneAt: Date.now(), doneBy: by || cur.who, doneWith: dw.filter(id => id !== (by || cur.who)), skip: false } : { doneAt: null, doneBy: null, doneWith: [] });
    const changes = [{ kind: 'chorewk', data: upd }];
    // Cocinar ↔ comida del menú: hecha en un sitio, hecha en el otro (y descuenta la despensa).
    if (cur.meal) { const m = S.get(cur.meal); if (m && !!m.doneAt !== done) changes.push({ kind: 'meal', data: Object.assign({}, m, { doneAt: done ? Date.now() : null, skip: false }) }); }
    S.putMany(changes);
    if (done) {
      const c = choreOf(cur), d = doers(upd);
      App.toast(d.length > 1 ? `✅ ${c.name}: +${fpt(share(upd, d))} pts para cada uno (${names(d)})` : `✅ ${c.name}: +${cur.w || 1} pts para ${App.person(d[0]).name}`, { undo: () => setDone(upd, false) });
    }
  }
  // Desde el menú: «Ya la hicimos» / deshacer.
  function mealDone(meal, done) {
    const o = S.get(cookOccId(meal.id));
    if (o && !!o.doneAt !== done) S.put('chorewk', Object.assign({}, o, done ? { doneAt: Date.now(), doneBy: o.who, doneWith: o.plus || [] } : { doneAt: null, doneBy: null, doneWith: [] }));
  }
  // Desde Compra: al terminar una compra, la de esta semana queda hecha por quien pagó.
  function shopDone(by, date) {
    const shop = chores().find(c => c.link === 'shop' && c.active !== false);
    if (!shop) return;
    const monday = App.mondayOf(date || App.today());
    const d0 = date || App.today();
    const pend = occs().filter(x => x.week === monday && x.chore === shop.id && !x.doneAt && !x.skip).sort((a, b) => (b.date === d0) - (a.date === d0));
    const o = pend[0];
    if (o) S.put('chorewk', Object.assign({}, o, { doneAt: Date.now(), doneBy: by, doneWith: team(o).includes(by) ? team(o).filter(x => x !== by) : [] }));
    else if (!occs().some(x => x.week === monday && x.chore === shop.id)) {
      const d = date || App.today();
      S.put('chorewk', { id: occId(shop.id, d), chore: shop.id, date: d, week: monday, w: shop.weight || 1, who: by, doneAt: Date.now(), doneBy: by });
    }
  }
  const cookOf = mealIdStr => S.get(cookOccId(mealIdStr));
  const shopOccThisWeek = () => { const shop = chores().find(c => c.link === 'shop'); const mon = App.mondayOf(App.today()); return shop && occs().find(o => o.week === mon && o.chore === shop.id); };
  // Quién debería hacer la compra si aún no se ha hecho esta semana (el mismo criterio del reparto).
  function shopSuggestion() {
    const shop = chores().find(c => c.link === 'shop' && c.active !== false);
    if (!shop || shopOccThisWeek()) return null;
    const t = assignDay([{ chore: shop.id, w: shop.weight || 1 }], App.people().map(p => p.id))[0];
    return { who: t.who, w: t.w, chore: shop };
  }

  // ---------- Vista: semana ----------
  function render(sub) {
    scheduleEnsure();
    if (sub === 'list') { App.fabAction = () => openChore(null); renderList(); }
    else if (sub === 'rank') renderRank();
    else { App.fabAction = () => openStart(); renderWeek(); }
  }

  function occRow(o, opts) {
    const c = choreOf(o), today = App.today(), tm = team(o), dn = o.doneAt ? doers(o) : null;
    let sub = '';
    if (o.meal) { const m = S.get(o.meal), r = m && S.get(m.recipe); sub = m ? `${App.mealDef(m.meal).emoji} ${esc(App.mealDef(m.meal).name)}${r ? ': ' + esc(r.name) : ''}` : ''; }
    else if (c.link === 'shop') { const n = App.shopItems().filter(i => !i.checked).length; sub = `🛒 ${n} producto${n === 1 ? '' : 's'} en la lista`; }
    if (opts && opts.showDay) sub = `${DAY_NAMES[(new Date(o.date + 'T12:00:00').getDay() + 6) % 7]}${sub ? ' · ' + sub : ''}`;
    if (dn && dn.length > 1) sub += `${sub ? ' · ' : ''}👥 ${esc(names(dn))} · ${fpt(share(o, dn))} pts c/u`;
    else if (dn && dn[0] !== o.who) sub += `${sub ? ' · ' : ''}la hizo ${esc(App.person(dn[0]).name)}`;
    else if (!dn && tm.length > 1) sub += `${sub ? ' · ' : ''}👥 ${esc(names(tm))}`;
    if (!o.doneAt && o.date === today && App.extras) { const hnt = App.extras.choreHint(c); if (hnt) sub += `${sub ? ' · ' : ''}${hnt}`; }
    const late = !o.doneAt && !o.skip && o.date < today && !o.meal;
    return `<div class="chrow${o.doneAt ? ' done' : ''}${o.skip ? ' skip' : ''}${late ? ' late' : ''}" data-row="${o.id}">
      <button class="chk${o.doneAt ? ' on' : ''}" data-cd="${o.id}" aria-label="Hecha">${o.doneAt ? '✓' : ''}</button>
      <div class="grow tap" data-co="${o.id}"><div class="ellipsis nm">${esc(c.emoji)} ${esc(c.name)}</div>${sub || late ? `<div class="muted ellipsis">${late ? 'sin hacer' + (sub ? ' · ' : '') : ''}${sub}</div>` : ''}</div>
      <span class="ptspill">+${(dn || tm).length > 1 ? fpt(share(o, dn || tm)) + '×' + (dn || tm).length : o.w || 1}</span>
      <button class="avbtn" data-cw="${o.id}" aria-label="Cambiar persona">${avs(dn || tm)}</button></div>`;
  }
  function bindRows(root) {
    root.querySelectorAll('.chrow[data-row]').forEach(row => {
      let x0 = null, y0 = 0, dx = 0, horiz = null;
      row.addEventListener('touchstart', ev => { const t = ev.touches[0]; x0 = t.clientX; y0 = t.clientY; dx = 0; horiz = null; }, { passive: true });
      row.addEventListener('touchmove', ev => {
        if (x0 == null) return;
        const t = ev.touches[0]; dx = t.clientX - x0;
        if (horiz == null && (Math.abs(dx) > 8 || Math.abs(t.clientY - y0) > 8)) horiz = Math.abs(dx) > Math.abs(t.clientY - y0);
        if (horiz && dx > 0) { row.style.transform = `translateX(${Math.min(dx, 120)}px)`; row.classList.toggle('swiping', dx > 80); }
      }, { passive: true });
      row.addEventListener('touchend', () => {
        if (horiz && dx > 80) { const o = S.get(row.dataset.row); if (o) setDone(o, !o.doneAt); }
        row.style.transform = ''; row.classList.remove('swiping'); x0 = null;
      });
    });
    root.querySelectorAll('[data-cd]').forEach(b => b.onclick = () => { const o = S.get(b.dataset.cd); if (o) setDone(o, !o.doneAt); });
    root.querySelectorAll('[data-co]').forEach(el => el.onclick = () => openOcc(S.get(el.dataset.co)));
    root.querySelectorAll('[data-cw]').forEach(b => b.onclick = () => {
      // Toque rápido en la persona: pasa a la siguiente.
      const o = S.get(b.dataset.cw); if (!o) return;
      const ids = App.people().map(p => p.id);
      if (o.doneAt) {
        const nx = nextTeam(doers(o), ids);
        S.put('chorewk', Object.assign({}, o, { doneBy: nx[0], doneWith: nx.slice(1) }));
        App.toast(`${choreOf(o).name}: la ${nx.length > 1 ? 'hicieron' : 'hizo'} ${names(nx)}`);
      } else {
        const nx = nextTeam(team(o), ids);
        S.put('chorewk', Object.assign({}, o, { who: nx[0], plus: nx.slice(1) }));
        App.toast(`${choreOf(o).name}: ahora le toca a ${names(nx)}`);
      }
    });
  }

  // Cálculos del ranking guardados mientras no cambien los datos (con meses de historial, recalcular cansa).
  const memo = { v: -1, c: {} };
  function memoize(key, fn) {
    const v = S.version();
    if (memo.v !== v) { memo.v = v; memo.c = {}; }
    return key in memo.c ? memo.c[key] : (memo.c[key] = fn());
  }

  // Puntos de la semana por persona: asignados, hechos.
  function weekScore(monday) { return memoize('ws' + monday, () => weekScoreRaw(monday)); }
  function weekScoreRaw(monday) {
    const out = {};
    App.people().forEach(p => { out[p.id] = { assigned: 0, done: 0, n: 0, nd: 0 }; });
    occs().filter(o => o.week === monday && !o.skip).forEach(o => {
      const t = team(o); t.forEach(p => { if (out[p]) { out[p].assigned += share(o, t); out[p].n++; } });
      if (o.doneAt) { const d = doers(o); d.forEach(p => { if (out[p]) { out[p].done += share(o, d); out[p].nd++; } }); }
    });
    return out;
  }

  function renderWeek() {
    const view = App.view, dates = weekDates(week), today = App.today();
    const isThis = week === App.mondayOf(today);
    const ps = App.people(), sc = weekScore(week);
    const list = occs().filter(o => o.week === week && (!filterWho || team(o).includes(filterWho) || (o.doneAt && doers(o).includes(filterWho))));
    const leader = ps.slice().sort((a, b) => sc[b.id].done - sc[a.id].done)[0];
    const tie = ps.length > 1 && sc[ps[0].id] && ps.every(p => sc[p.id].done === sc[leader.id].done);
    let todayCard = '';
    if (isThis) {
      const tl = occs().filter(o => o.date === today && !o.skip), done = tl.filter(o => o.doneAt).length;
      const dueN = App.choreDue().length;
      todayCard = `<div class="card today startcard"><div class="row"><div class="grow"><b>Hoy</b><div class="muted">${tl.length ? `${done} de ${tl.length} hechas` : 'Aún no habéis empezado'}${dueN ? ` · ${dueN} tocan según su frecuencia` : ''}</div></div>
        <button class="primary" id="start">${tl.some(o => !o.meal) ? '＋ Añadir' : '▶️ Empezar tareas'}</button></div>
        ${tl.length ? `<div class="bar"><span style="width:${done / tl.length * 100}%"></span></div>` : ''}</div>`;
    }
    let h = `<div class="weeknav"><button class="icon" id="prevW" aria-label="Semana anterior">‹</button>
      <div class="grow center"><b>${esc(fmtShort(dates[0]))} – ${esc(fmtShort(dates[6]))}</b><div class="muted">${isThis ? 'Esta semana' : week > today ? 'Próximamente' : 'Semana pasada'}</div></div>
      ${isThis ? '' : '<button class="small ghost" id="thisW">Hoy</button>'}<button class="icon" id="nextW" aria-label="Semana siguiente">›</button></div>
      ${todayCard}<div class="card">${ps.map(p => {
        const s = sc[p.id];
        return `<div class="scorerow tap" data-fw="${p.id}">${App.avatar(p)}<div class="grow"><div class="row"><b class="grow">${esc(p.name)}</b><span class="muted">${s.nd}/${s.n} tareas</span></div>
          <div class="bar"><span style="width:${s.assigned ? Math.min(100, s.done / s.assigned * 100) : 0}%;background:${esc(p.color)}"></span></div>
          <div class="muted">${fpt(s.done)} de ${fpt(s.assigned)} puntos</div></div></div>`;
      }).join('')}
        ${list.length || occs().some(o => o.week === week) ? `<div class="muted center" style="margin-top:6px">${!sc[leader.id].done ? '🏁 Aún nadie ha sumado puntos' : tie ? '🤝 Vais empatados' : `🏆 ${week < App.mondayOf(today) ? 'Ganó' : 'Va ganando'} <b>${esc(leader.name)}</b>`}</div>` : ''}
        <div class="chips" style="margin-top:10px"><button data-fw="" class="${!filterWho ? 'on' : ''}">Todos</button>${ps.map(p => `<button data-fw="${p.id}" class="${filterWho === p.id ? 'on' : ''}">${esc(p.name)}</button>`).join('')}</div>
        </div>`;
    if (!chores().length) h += `<div class="card empty">Aún no hay tareas. Pulsa <b>+</b> para crear la primera.</div>`;
    else if (!occs().some(o => o.week === week)) h += `<div class="card empty">${week > App.mondayOf(today) ? 'Las tareas no se planifican: el día que toque, pulsad «Empezar tareas». Aquí solo salen las comidas del menú.' : 'Esta semana no hay tareas registradas.'}</div>`;
    dates.forEach((d, i) => {
      const day = list.filter(o => o.date === d).sort((a, b) => (!!a.doneAt - !!b.doneAt) || (b.w - a.w) || choreOf(a).name.localeCompare(choreOf(b).name, 'es'));
      const all = occs().filter(o => o.week === week && o.date === d);
      if (!day.length && !all.length) return;
      h += `<div class="card day${d === today ? ' today' : ''}"><div class="dayhdr row"><span class="grow">${DAY_NAMES[i]} <span class="muted">${esc(fmtShort(d))}</span>${d === today ? ' <span class="pill pos">hoy</span>' : ''}</span>
        <span class="muted">${all.filter(o => o.doneAt).length}/${all.filter(o => !o.skip).length}</span></div>
        ${day.map(o => occRow(o)).join('') || '<div class="muted" style="padding:6px 0">Nada para esta persona.</div>'}</div>`;
    });
    view.innerHTML = h;
    const $ = s => view.querySelector(s);
    $('#prevW').onclick = () => { week = App.addDays(week, -7); App.render(); };
    $('#nextW').onclick = () => { week = App.addDays(week, 7); App.render(); };
    if ($('#thisW')) $('#thisW').onclick = () => { week = App.mondayOf(today); App.render(); };
    if ($('#start')) $('#start').onclick = openStart;
    view.querySelectorAll('[data-fw]').forEach(b => b.onclick = () => { filterWho = filterWho === b.dataset.fw ? '' : b.dataset.fw; App.render(); });
    bindRows(view);
  }

  // Ficha de una tarea concreta de la semana.
  function openOcc(o) {
    if (!o) return;
    const c = choreOf(o), ps = App.people(), dates = weekDates(o.week);
    const m = o.meal ? S.get(o.meal) : null, r = m && S.get(m.recipe);
    const sh = App.sheet(`<div class="row"><div class="emoji" style="font-size:32px">${esc(c.emoji)}</div><div class="grow"><h3 style="margin:0">${esc(c.name)}</h3>
        <div class="muted">${esc(freqText(c))} · ${o.w || 1} punto${(o.w || 1) === 1 ? '' : 's'}</div></div></div>
      ${r ? `<div class="alert ok tap" id="goRecipe" style="margin-top:12px"><div class="emoji">${esc(r.emoji)}</div><div class="grow"><b>${esc(r.name)}</b><div class="muted">${esc(App.mealDef(m.meal).name)} · ${m.servings || 2} personas</div></div><span class="muted">Ver receta ›</span></div>` : ''}
      ${c.link === 'shop' ? `<div class="alert ok tap" id="goShop" style="margin-top:12px"><div class="emoji">🛒</div><div class="grow"><b>Lista de la compra</b><div class="muted">Se marca sola al «Terminar compra»</div></div><span class="muted">Ir ›</span></div>` : ''}
      ${o.doneAt ? '' : `<label>Le toca a</label><div class="seg">${ps.map(p => `<button data-who="${p.id}" class="${team(o).length === 1 && p.id === o.who ? 'on' : ''}">${esc(p.name)}</button>`).join('')}${ps.length > 1 ? `<button data-who="*" class="${team(o).length > 1 ? 'on' : ''}">👥 ${ps.length > 2 ? 'Todos' : 'Los dos'}</button>` : ''}</div>`}
      ${o.meal ? '' : `<label>Tarea</label><select id="kind">${chores().slice().sort((a, b) => a.name.localeCompare(b.name, 'es')).map(x => `<option value="${x.id}" ${x.id === o.chore ? 'selected' : ''}>${esc(x.emoji)} ${esc(x.name)} · ${x.weight || 1} pts</option>`).join('')}</select>`}
      <label>Día</label><select id="day" ${o.meal ? 'disabled' : ''}>${dates.map((d, i) => `<option value="${d}" ${d === o.date ? 'selected' : ''}>${DAY_NAMES[i]} ${esc(fmtShort(d))}</option>`).join('')}</select>
      ${o.meal ? '<div class="muted" style="margin-top:4px">El día lo marca el menú.</div>' : ''}
      ${o.doneAt ? `<label>La hizo</label><div class="seg">${ps.map(p => `<button data-by="${p.id}" class="${doers(o).length === 1 && p.id === doer(o) ? 'on' : ''}">${esc(p.name)}</button>`).join('')}${ps.length > 1 ? `<button data-by="*" class="${doers(o).length > 1 ? 'on' : ''}">👥 Juntos</button>` : ''}</div>
        ${doers(o).length > 1 ? `<div class="muted" style="margin-top:4px">Puntos a medias: ${fpt(share(o, doers(o)))} para cada uno.</div>` : ''}` : ''}
      <div class="btnrow" style="margin-top:14px">${o.doneAt ? '<button id="undo">↩️ No está hecha</button>' : `<button class="primary" id="done">✓ Hecha${team(o).length > 1 ? ' (juntos)' : ''}</button><button id="doneOther">✓ La hizo otro/a</button>`}</div>
      ${!o.doneAt && ps.length > 1 && team(o).length === 1 ? '<button class="block" id="doneBoth" style="margin-top:8px">👥 La hicimos juntos (puntos a medias)</button>' : ''}
      <div class="actions"><button id="skip">${o.skip ? '↩️ Volver a ponerla' : '⏭️ Saltar esta vez'}</button><button id="edit">✏️ Editar tarea</button><button id="cancel">Cerrar</button></div>
      ${o.meal ? '<div class="muted center" style="margin-top:8px;font-size:12px">Viene del menú: para quitarla, cambia o quita la comida del menú.</div>' : '<button class="block danger" id="del" style="margin-top:8px">🗑️ Quitar de la lista</button>'}`);
    const $ = s => sh.querySelector(s);
    const upd = patch => S.put('chorewk', Object.assign({}, S.get(o.id) || o, patch));
    const allIds = ps.map(p => p.id);
    sh.querySelectorAll('[data-who]').forEach(b => b.onclick = () => {
      const cur = S.get(o.id) || o;
      upd(b.dataset.who === '*' ? { plus: allIds.filter(id => id !== cur.who) } : { who: b.dataset.who, plus: [] });
      sh.querySelectorAll('[data-who]').forEach(x => x.classList.toggle('on', x === b));
    });
    sh.querySelectorAll('[data-by]').forEach(b => b.onclick = () => {
      const cur = S.get(o.id) || o, d = doer(cur);
      upd(b.dataset.by === '*' ? { doneWith: allIds.filter(id => id !== d), plus: allIds.filter(id => id !== cur.who) } : { doneBy: b.dataset.by, doneWith: [], plus: [] });
      sh.querySelectorAll('[data-by]').forEach(x => x.classList.toggle('on', x === b));
    });
    if ($('#doneBoth')) $('#doneBoth').onclick = () => { App.closeSheet(); setDone(o, true, o.who, allIds.filter(id => id !== o.who)); };
    $('#day').onchange = () => upd({ date: $('#day').value });
    if ($('#kind')) $('#kind').onchange = () => {
      const nc = S.get($('#kind').value); if (!nc) return;
      upd({ chore: nc.id, w: nc.weight || 1 });
      App.closeSheet(); App.toast(`Cambiada por ${nc.name}`);
    };
    if ($('#del')) $('#del').onclick = () => {
      const cur = S.get(o.id) || o;
      App.closeSheet(); S.remove('chorewk', cur);
      App.toast(`🗑️ ${c.name}: quitada de la lista`, { undo: () => S.put('chorewk', cur) });
    };
    if ($('#done')) $('#done').onclick = () => { App.closeSheet(); setDone(o, true); };
    if ($('#doneOther')) $('#doneOther').onclick = () => { const other = ps.find(p => p.id !== o.who) || ps[0]; App.closeSheet(); setDone(o, true, other.id); };
    if ($('#undo')) $('#undo').onclick = () => { App.closeSheet(); setDone(o, false); };
    $('#skip').onclick = () => { App.closeSheet(); upd({ skip: !o.skip, doneAt: null, doneBy: null, doneWith: [] }); App.toast(o.skip ? 'Vuelve a estar en la semana' : 'Saltada esta vez (no cuenta)'); };
    $('#edit').onclick = () => openChore(S.get(o.chore));
    $('#cancel').onclick = App.closeSheet;
    if ($('#goRecipe')) $('#goRecipe').onclick = () => App.modules.menu.openRecipeCard(r, m.servings, [m.date, m.meal]);
    if ($('#goShop')) $('#goShop').onclick = () => { App.closeSheet(); App.go('shop', 'list'); };
  }

  // ---------- Vista: lista de tareas ----------
  function renderList() {
    const view = App.view, ps = App.people(), sh = shares(), cs = chores();
    let h = `<div class="card tap" id="shares"><div class="hhead"><span class="grow">⚖️ Reparto</span><span class="go">Editar ›</span></div>
      <div class="row" style="gap:12px;flex-wrap:wrap">${ps.map(p => `<span class="row" style="gap:6px">${App.avatar(p, 1)}<b>${Math.round(sh[p.id] * 100)}%</b></span>`).join('')}</div>
      <div class="muted" style="margin-top:6px">Cada semana se reparten los puntos según esto y rotando, para que nadie repita siempre lo mismo.</div></div>`;
    const groups = {};
    cs.forEach(c => { const g = freqGroup(c); (groups[g] = groups[g] || []).push(c); });
    Object.keys(groups).sort().forEach(g => {
      h += `<h2>${GROUPS[g]}</h2><div class="card list">${groups[g].map(c => {
        const who = (c.people || []).length ? (c.people || []).map(id => esc(App.person(id).name)).join(', ') : 'todos';
        return `<div class="item tap${c.active === false ? ' off' : ''}" data-ch="${c.id}"><div class="emoji">${esc(c.emoji)}</div>
          <div class="grow"><div class="ellipsis"><b>${esc(c.name)}</b></div><div class="muted ellipsis">${esc(freqText(c))} · ${who}${c.active === false ? ' · pausada' : ''}</div></div>
          <span class="ptspill">${c.weight || 1} pt${(c.weight || 1) === 1 ? '' : 's'}</span></div>`;
      }).join('')}</div>`;
    });
    view.innerHTML = h;
    view.querySelector('#shares').onclick = openShares;
    view.querySelectorAll('[data-ch]').forEach(el => el.onclick = () => openChore(S.get(el.dataset.ch)));
  }

  function openShares() {
    const ps = App.people(), sh = shares();
    const m = App.sheet(`<h3>⚖️ Reparto de tareas</h3><div class="muted">Qué parte de los puntos de la semana hace cada uno. Lo normal: a partes iguales.</div>
      ${ps.map(p => `<label>${esc(p.name)} (%)</label><input data-sh="${p.id}" type="text" inputmode="decimal" autocomplete="off" value="${Math.round(sh[p.id] * 100)}">`).join('')}
      <div class="actions"><button id="eq">A partes iguales</button><button class="primary" id="ok">Guardar</button></div>`);
    const put = v => { S.put('settings', Object.assign({}, S.get('settings') || App.D.settings, { choreShares: v })); App.closeSheet(); App.toast('Reparto guardado: se aplica a lo nuevo y al repartir de nuevo'); };
    m.querySelector('#eq').onclick = () => put({});
    m.querySelector('#ok').onclick = () => {
      const v = {};
      for (const inp of m.querySelectorAll('[data-sh]')) { const n = App.num(inp.value); if (!(n >= 0)) { App.toast('Número no válido'); return; } v[inp.dataset.sh] = n; }
      if (!Object.values(v).some(x => x > 0)) { App.toast('Alguien tiene que hacer algo 😅'); return; }
      put(v);
    };
  }

  // Crear / editar una tarea.
  function openChore(c) {
    const isNew = !c;
    c = c ? JSON.parse(JSON.stringify(c)) : { id: 'chore-' + App.uid(), emoji: '🧽', name: '', weight: 2, freq: { type: 'weekly', day: 5 }, people: [], active: true, order: chores().length };
    c.freq = c.freq || { type: 'weekly', day: 5 };
    const ps = App.people(), sys = !!c.link;
    const m = App.sheet(`<h3>${isNew ? 'Nueva tarea' : 'Editar tarea'}</h3>
      <div class="row"><div style="width:76px"><label>Emoji</label><input id="em" value="${esc(c.emoji)}" maxlength="8" class="center"></div>
        <div class="grow"><label>Nombre</label><input id="nm" value="${esc(c.name)}" maxlength="50" autocomplete="off" placeholder="Ej: Limpiar el baño"></div></div>
      <label>Esfuerzo (puntos)</label>
      <div class="row"><button class="qbtn" id="wDn">−</button><b class="qval" id="wVal"></b><button class="qbtn" id="wUp">+</button><span class="muted grow" id="wHint"></span></div>
      ${c.link === 'cook' ? `<label>Qué comidas del menú son tarea</label><div class="chips" id="cm"></div>`
        : c.link === 'shop' ? `<label>Día de la compra</label><select id="fday">${DAY_NAMES.map((d, i) => `<option value="${i}">${d}</option>`).join('')}</select>`
        : `<label>Cada cuánto toca <span class="muted">(para sugerirla al empezar)</span></label><div class="seg" id="ftype">${[['daily', 'Diaria'], ['days', 'Días'], ['weekly', 'Semanal'], ['everyN', 'Cada N sem.'], ['monthly', 'Mensual']].map(([k, t]) => `<button data-ft="${k}">${t}</button>`).join('')}</div>
          <div id="fdet"></div>`}
      <label>Quién puede hacerla</label><div class="chips" id="ppl"></div><div class="muted" style="margin-top:4px">Sin marcar a nadie = cualquiera.</div>
      ${c.link ? '' : `<label class="row check-line"><input type="checkbox" id="pow" ${(c.power != null ? c.power : /lavadora|lavavajillas|plancha|horno|secadora/i.test(c.name)) ? 'checked' : ''}> ⚡ Usa electrodoméstico: avisar de las horas baratas de luz</label>
      <label class="row check-line"><input type="checkbox" id="wx" ${(c.weather != null ? c.weather : /tender|terraza|balc|cristales|regar/i.test(c.name)) ? 'checked' : ''}> 🌦️ Depende del tiempo: avisar si llueve</label>`}
      <label class="row check-line"><input type="checkbox" id="act" ${c.active !== false ? 'checked' : ''}> Activa (si no, queda en pausa)</label>
      <div class="actions">${isNew || sys ? '' : '<button class="danger" id="del">Eliminar</button>'}<button id="cancel">Cancelar</button><button class="primary" id="ok">Guardar</button></div>`);
    const $ = s => m.querySelector(s);
    const HINT = ['', 'muy rápida', 'rápida', 'normal', 'normal', 'costosa', 'costosa', 'muy costosa', 'muy costosa', 'dura', 'durísima'];
    const drawW = () => { $('#wVal').textContent = c.weight; $('#wHint').textContent = HINT[c.weight] || ''; };
    $('#wDn').onclick = () => { c.weight = Math.max(1, c.weight - 1); drawW(); };
    $('#wUp').onclick = () => { c.weight = Math.min(10, c.weight + 1); drawW(); };
    function drawFreq() {
      if (!$('#ftype')) return;
      const f = c.freq;
      m.querySelectorAll('[data-ft]').forEach(b => b.classList.toggle('on', b.dataset.ft === f.type));
      const daySel = `<label>Día</label><select id="fday">${DAY_NAMES.map((d, i) => `<option value="${i}" ${i === (f.day != null ? f.day : 5) ? 'selected' : ''}>${d}</option>`).join('')}</select>`;
      $('#fdet').innerHTML = f.type === 'days' ? `<label>Qué días</label><div class="chips">${DAY_NAMES.map((d, i) => `<button data-fd="${i}" class="${(f.days || []).includes(i) ? 'on' : ''}">${d.slice(0, 3)}</button>`).join('')}</div>`
        : f.type === 'weekly' ? daySel
        : f.type === 'everyN' ? `<label>Cada cuántas semanas</label><div class="row"><button class="qbtn" id="nDn">−</button><b class="qval">${f.n || 2}</b><button class="qbtn" id="nUp">+</button><span class="muted grow">empezando esta semana</span></div>${daySel}`
        : f.type === 'monthly' ? `<label>Día del mes (1-28)</label><input id="mday" type="text" inputmode="numeric" autocomplete="off" value="${f.monthDay || 1}">`
        : '<div class="muted" style="margin-top:8px">Todos los días de la semana.</div>';
      m.querySelectorAll('[data-fd]').forEach(b => b.onclick = () => { const i = +b.dataset.fd; f.days = (f.days || []).includes(i) ? f.days.filter(x => x !== i) : (f.days || []).concat(i); drawFreq(); });
      if ($('#fday')) $('#fday').onchange = () => { f.day = +$('#fday').value; };
      if ($('#nDn')) { $('#nDn').onclick = () => { f.n = Math.max(2, (f.n || 2) - 1); drawFreq(); }; $('#nUp').onclick = () => { f.n = Math.min(8, (f.n || 2) + 1); drawFreq(); }; }
      if ($('#mday')) $('#mday').onchange = () => { f.monthDay = Math.min(28, Math.max(1, Math.round(App.num($('#mday').value)) || 1)); };
    }
    m.querySelectorAll('[data-ft]').forEach(b => b.onclick = () => {
      c.freq = Object.assign({}, c.freq, { type: b.dataset.ft });
      if (c.freq.type === 'days' && !(c.freq.days || []).length) c.freq.days = [0, 2, 4];
      if (c.freq.type === 'everyN') { c.freq.n = c.freq.n || 2; if (!c.freq.anchor) c.freq.anchor = App.mondayOf(App.today()); }
      drawFreq();
    });
    if (c.link === 'shop') { $('#fday').value = c.freq.day != null ? c.freq.day : 5; $('#fday').onchange = () => { c.freq = { type: 'weekly', day: +$('#fday').value }; }; }
    function drawCook() {
      if (!$('#cm')) return;
      const on = c.cookMeals || ['comida', 'cena'];
      $('#cm').innerHTML = App.C.MEALS.map(x => `<button data-cm="${x.id}" class="${on.includes(x.id) ? 'on' : ''}">${x.emoji} ${x.name}</button>`).join('');
      m.querySelectorAll('[data-cm]').forEach(b => b.onclick = () => { const id = b.dataset.cm; c.cookMeals = on.includes(id) ? on.filter(x => x !== id) : on.concat(id); drawCook(); });
    }
    function drawPeople() {
      $('#ppl').innerHTML = ps.map(p => `<button data-pp="${p.id}" class="${(c.people || []).includes(p.id) ? 'on' : ''}">${esc(p.name)}</button>`).join('');
      m.querySelectorAll('[data-pp]').forEach(b => b.onclick = () => { const id = b.dataset.pp; c.people = (c.people || []).includes(id) ? c.people.filter(x => x !== id) : (c.people || []).concat(id); drawPeople(); });
    }
    $('#cancel').onclick = App.closeSheet;
    $('#ok').onclick = () => {
      c.name = $('#nm').value.trim(); c.emoji = $('#em').value.trim() || '🧽';
      if (!c.name) { App.toast('Ponle un nombre'); $('#nm').focus(); return; }
      if ($('#mday')) c.freq.monthDay = Math.min(28, Math.max(1, Math.round(App.num($('#mday').value)) || 1));
      if (c.freq.type === 'days' && !(c.freq.days || []).length) { App.toast('Elige al menos un día'); return; }
      if (c.link === 'cook' && !(c.cookMeals || ['comida', 'cena']).length) { App.toast('Elige al menos una comida'); return; }
      c.active = $('#act').checked;
      if ($('#pow')) { c.power = $('#pow').checked; c.weather = $('#wx').checked; }
      const oldW = (S.get(c.id) || {}).weight;
      S.put('chore', c); App.closeSheet(); App.toast(oldW != null && oldW !== c.weight ? `Tarea guardada · ahora vale ${c.weight} pts (también esta semana)` : 'Tarea guardada');
    };
    const del = $('#del');
    if (del) del.onclick = async () => {
      if (!await App.confirmDelete(`¿Eliminar «${c.name}»? Lo ya hecho se queda en el ranking.`)) return;
      App.closeSheet(); App.removeWithUndo('chore', S.get(c.id), 'Tarea eliminada');
    };
    drawW(); drawFreq(); drawCook(); drawPeople();
    if (isNew) setTimeout(() => $('#nm').focus(), 80);
  }

  // ---------- Estadísticas, logros y premios ----------
  function periodFilter(period) {
    const today = App.today(), mon = App.mondayOf(today), month = App.monthOf(today);
    if (period === 'week') return o => o.week === mon;
    if (period === 'month') return o => App.monthOf(o.date) === month;
    return () => true;
  }
  function personStats(pid) { return memoize('ps' + pid, () => personStatsRaw(pid)); }
  function personStatsRaw(pid) {
    const all = occs(), mine = all.filter(o => o.doneAt && doers(o).includes(pid));
    const s = { count: mine.length, points: mine.reduce((a, o) => a + share(o, doers(o)), 0), cook: 0, shop: 0, cats: 0, helper: 0, early: 0, maxSame: 0, distinct: 0, streak: 0, perfect: 0, wins: 0 };
    const per = {};
    mine.forEach(o => {
      const c = choreOf(o);
      if (c.link === 'cook') s.cook++;
      if (c.link === 'shop') s.shop++;
      if (/monchi|hierba|arenero|gat/i.test(c.name)) s.cats++;
      if (!team(o).includes(pid)) s.helper++;
      if (new Date(o.doneAt).getHours() < 9) s.early++;
      per[o.chore] = (per[o.chore] || 0) + 1;
    });
    s.maxSame = Math.max(0, ...Object.values(per)); s.distinct = Object.keys(per).length;
    // Racha: días seguidos con alguna tarea hecha.
    const days = [...new Set(mine.map(o => { const d = new Date(o.doneAt); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); }))].sort();
    let run = 0, prev = null;
    days.forEach(d => { run = prev && App.addDays(prev, 1) === d ? run + 1 : 1; s.streak = Math.max(s.streak, run); prev = d; });
    // Semanas terminadas: perfectas (todo lo suyo hecho) y ganadas.
    const weeks = [...new Set(all.map(o => o.week))].filter(w => isPastWeek(w));
    weeks.forEach(w => {
      const wk = all.filter(o => o.week === w && !o.skip);
      const assigned = wk.filter(o => team(o).includes(pid));
      if (assigned.length && assigned.every(o => o.doneAt)) s.perfect++;
      if (weekWinner(w) === pid) s.wins++;
    });
    return s;
  }
  function weekWinner(w) {
    const sc = weekScore(w), ps = App.people().map(p => p.id).sort((a, b) => sc[b].done - sc[a].done);
    if (!ps.length || !sc[ps[0]].done) return null;
    return ps.length > 1 && sc[ps[0]].done === sc[ps[1]].done ? null : ps[0];
  }
  function monthWinner(month) {
    const pts = {};
    occs().filter(o => o.doneAt && App.monthOf(o.date) === month).forEach(o => { const d = doers(o); d.forEach(p => { pts[p] = (pts[p] || 0) + share(o, d); }); });
    const ps = Object.keys(pts).sort((a, b) => pts[b] - pts[a]);
    if (!ps.length || (ps.length > 1 && pts[ps[0]] === pts[ps[1]])) return null;
    return ps[0];
  }

  const ACH = [
    ['🌱', 'Primer paso', 'Haz tu primera tarea', 'count', 1], ['🧹', 'Manos a la obra', '10 tareas hechas', 'count', 10], ['🏅', 'Currante', '50 tareas hechas', 'count', 50],
    ['💪', 'Centenario', 'Llega a 100 puntos', 'points', 100], ['🚀', 'Leyenda del hogar', 'Llega a 500 puntos', 'points', 500], ['💎', 'Diamante', 'Llega a 1.000 puntos', 'points', 1000],
    ['🔥', 'En racha', '7 días seguidos haciendo algo', 'streak', 7], ['☄️', 'Imparable', '30 días seguidos', 'streak', 30],
    ['💯', 'Semana perfecta', 'Todo lo que empezaste en una semana, hecho', 'perfect', 1], ['✨', 'Triple perfección', '3 semanas perfectas', 'perfect', 3],
    ['🏆', 'Campeón/a', 'Gana una semana', 'wins', 1], ['👑', 'Realeza', 'Gana 5 semanas', 'wins', 5],
    ['👨‍🍳', 'Chef', 'Cocina 10 comidas del menú', 'cook', 10], ['⭐', 'MasterChef', 'Cocina 50 comidas', 'cook', 50],
    ['🛒', 'Rey/Reina del súper', 'Haz 5 compras semanales', 'shop', 5], ['🐱', 'Mayordomo de Monchi y Hierba', '20 tareas de las gatas', 'cats', 20],
    ['🤝', 'Buen compañero/a', '5 tareas que le tocaban al otro', 'helper', 5], ['🌅', 'Madrugador/a', '10 tareas antes de las 9:00', 'early', 10],
    ['🎯', 'Especialista', 'La misma tarea 25 veces', 'maxSame', 25], ['🧭', 'Todoterreno', '10 tareas distintas', 'distinct', 10]
  ];

  // Estado de los premios: quién se los ha ganado y si ya se han disfrutado.
  function rewardStatus(rw) {
    const today = App.today(), out = [];
    if (rw.rule === 'week') {
      const last = App.addDays(App.mondayOf(today), -7), win = weekWinner(last);
      if (win) out.push({ pid: win, key: 'w' + last, label: `Semana del ${fmtShort(last)}` });
      const lead = weekWinner(App.mondayOf(today));
      return { items: out, now: lead ? `ahora va ${App.person(lead).name}` : 'ahora: empate' };
    }
    if (rw.rule === 'month') {
      const d = new Date(today + 'T12:00:00'); d.setDate(1); d.setMonth(d.getMonth() - 1);
      const lm = d.toISOString().slice(0, 7), win = monthWinner(lm);
      if (win) out.push({ pid: win, key: 'm' + lm, label: App.fmtMonth(lm) });
      const lead = monthWinner(App.monthOf(today));
      return { items: out, now: lead ? `ahora va ${App.person(lead).name}` : 'ahora: empate' };
    }
    // Cada X puntos: se acumulan los que falten por disfrutar.
    const n = Math.max(1, rw.points || 100), claims = rw.claims || {};
    const now = App.people().map(p => {
      const pts = personStats(p.id).points, earned = Math.floor(pts / n), used = claims[p.id] || 0;
      for (let k = used; k < earned; k++) out.push({ pid: p.id, key: 'p' + p.id, label: `${earned * n} puntos` });
      return `${p.name} ${fpt(pts % n)}/${n}`;
    }).join(' · ');
    return { items: out, now: now };
  }
  function claim(rw, it) {
    const cur = S.get(rw.id) || rw, upd = Object.assign({}, cur);
    if (rw.rule === 'points') upd.claims = Object.assign({}, cur.claims || {}, { [it.pid]: ((cur.claims || {})[it.pid] || 0) + 1 });
    else upd.claimed = Object.assign({}, cur.claimed || {}, { [it.key]: true });
    S.put('reward', upd);
    App.toast(`🎉 ¡A disfrutar, ${App.person(it.pid).name}!`);
  }

  function renderRank() {
    const view = App.view, ps = App.people(), f = periodFilter(rankPeriod), me = S.me();
    const inP = occs().filter(f), today = App.today();
    const rows = ps.map(p => {
      const done = inP.filter(o => o.doneAt && doers(o).includes(p.id));
      return { p, pts: done.reduce((a, o) => a + share(o, doers(o)), 0), n: done.length, days: new Set(done.map(o => o.date)).size };
    }).sort((a, b) => b.pts - a.pts);
    const MEDAL = ['🥇', '🥈', '🥉'];
    achWho = achWho && S.get(achWho) ? achWho : me;
    let h = `<div class="seg">${[['week', 'Semana'], ['month', 'Mes'], ['all', 'Siempre']].map(([k, t]) => `<button data-rp="${k}" class="${rankPeriod === k ? 'on' : ''}">${t}</button>`).join('')}</div>
      <div class="card podium">${rows.map((r, i) => `<div class="podrow tap" data-ach="${r.p.id}"><span class="medal">${r.pts ? MEDAL[i] || '' : ''}</span>${App.avatar(r.p)}
        <div class="grow"><b>${esc(r.p.name)}</b><div class="muted">${r.n} tarea${r.n === 1 ? '' : 's'}${r.days ? ` · ${r.days} día${r.days === 1 ? '' : 's'} activo${r.days === 1 ? '' : 's'}` : ''}</div></div><div class="bigpts">${fpt(r.pts)}<small> pts</small></div></div>`).join('')}</div>`;
    // Premios
    h += `<h2>🎁 Premios</h2>`;
    const rws = rewards();
    h += rws.length ? `<div class="card list">${rws.map(rw => {
      const st = rewardStatus(rw), pend = st.items.filter(it => rw.rule === 'points' || !(rw.claimed || {})[it.key]);
      return `<div class="item tap" data-rw="${rw.id}"><div class="emoji">${esc(rw.emoji)}</div><div class="grow"><b>${esc(rw.name)}</b>
          <div class="muted">${rw.rule === 'week' ? 'Gana la semana' : rw.rule === 'month' ? 'Gana el mes' : `Cada ${rw.points} pts`} · ${esc(st.now)}</div></div></div>
        ${pend.map((it, k) => `<div class="alert"><div class="emoji">🏆</div><div class="grow"><b>${esc(App.person(it.pid).name)}</b> se lo ha ganado<div class="muted">${esc(it.label)}</div></div><button class="small primary" data-claim="${rw.id}|${k}">Disfrutado</button></div>`).join('')}`;
    }).join('')}</div>` : '<div class="card empty">Aún no hay premios.</div>';
    h += `<button class="block small ghost" id="addRw">＋ Añadir premio</button>`;
    // Logros
    const st = personStats(achWho), got = ACH.filter(a => st[a[3]] >= a[4]).length;
    h += `<h2>🏅 Logros · ${got}/${ACH.length}</h2><div class="seg">${ps.map(p => `<button data-aw="${p.id}" class="${p.id === achWho ? 'on' : ''}">${esc(p.name)}</button>`).join('')}</div>
      <div class="achgrid">${ACH.map(([e, n, d, k, goal]) => {
        const v = Math.min(st[k], goal), ok = st[k] >= goal;
        return `<div class="ach${ok ? ' ok' : ''}"><div class="ae">${e}</div><b>${esc(n)}</b><span>${esc(d)}</span>${ok ? '<em>¡Conseguido!</em>' : `<div class="bar"><span style="width:${v / goal * 100}%"></span></div><em>${v}/${goal}</em>`}</div>`;
      }).join('')}</div>`;
    // Por tarea
    const byChore = {};
    inP.filter(o => o.doneAt).forEach(o => { const b = byChore[o.chore] = byChore[o.chore] || {}; doers(o).forEach(p => { b[p] = (b[p] || 0) + 1; }); });
    const keys = Object.keys(byChore).sort((a, b) => Object.values(byChore[b]).reduce((x, y) => x + y, 0) - Object.values(byChore[a]).reduce((x, y) => x + y, 0));
    h += `<h2>📊 Por tarea</h2>` + (keys.length ? `<div class="card list">${keys.map(k => {
      const c = choreOf({ chore: k }), b = byChore[k], tot = Object.values(b).reduce((x, y) => x + y, 0);
      return `<div class="item tap" data-ch="${k}"><div class="emoji">${esc(c.emoji)}</div><div class="grow"><div class="ellipsis">${esc(c.name)}</div>
        <div class="stack">${ps.map(p => b[p.id] ? `<span style="width:${b[p.id] / tot * 100}%;background:${esc(p.color)}"></span>` : '').join('')}</div>
        <div class="muted">${ps.filter(p => b[p.id]).map(p => `${esc(p.name)} ${b[p.id]}`).join(' · ')}</div></div></div>`;
    }).join('')}</div>` : '<div class="card empty">Aún no hay tareas hechas en este periodo.</div>');
    view.innerHTML = h;
    view.querySelectorAll('[data-rp]').forEach(b => b.onclick = () => { rankPeriod = b.dataset.rp; App.render(); });
    view.querySelectorAll('[data-aw]').forEach(b => b.onclick = () => { achWho = b.dataset.aw; App.render(); });
    view.querySelectorAll('[data-ach]').forEach(el => el.onclick = () => { achWho = el.dataset.ach; App.render(); });
    view.querySelectorAll('[data-rw]').forEach(el => el.onclick = () => openReward(S.get(el.dataset.rw)));
    view.querySelectorAll('[data-ch]').forEach(el => el.onclick = () => { const c = S.get(el.dataset.ch); if (c) openChore(c); });
    view.querySelectorAll('[data-claim]').forEach(b => b.onclick = () => {
      const [id, k] = b.dataset.claim.split('|'), rw = S.get(id), st = rewardStatus(rw);
      const pend = st.items.filter(it => rw.rule === 'points' || !(rw.claimed || {})[it.key]);
      if (pend[+k]) claim(rw, pend[+k]);
    });
    view.querySelector('#addRw').onclick = () => openReward(null);
  }

  function openReward(rw) {
    const isNew = !rw;
    rw = rw ? Object.assign({}, rw) : { id: 'rw-' + App.uid(), emoji: '🎁', name: '', rule: 'week', points: 100, order: rewards().length };
    const m = App.sheet(`<h3>${isNew ? 'Nuevo premio' : 'Editar premio'}</h3>
      <div class="row"><div style="width:76px"><label>Emoji</label><input id="em" value="${esc(rw.emoji)}" maxlength="8" class="center"></div>
        <div class="grow"><label>Premio</label><input id="nm" value="${esc(rw.name)}" maxlength="60" autocomplete="off" placeholder="Ej: Elige la peli del finde"></div></div>
      <label>Se gana</label><div class="seg">${[['week', 'Ganar la semana'], ['month', 'Ganar el mes'], ['points', 'Cada X puntos']].map(([k, t]) => `<button data-rr="${k}" class="${rw.rule === k ? 'on' : ''}">${t}</button>`).join('')}</div>
      <div id="ptsRow" style="display:${rw.rule === 'points' ? '' : 'none'}"><label>Cada cuántos puntos</label><input id="pts" type="text" inputmode="numeric" autocomplete="off" value="${rw.points || 100}"></div>
      <div class="actions">${isNew ? '' : '<button class="danger" id="del">Eliminar</button>'}<button id="cancel">Cancelar</button><button class="primary" id="ok">Guardar</button></div>`);
    const $ = s => m.querySelector(s);
    m.querySelectorAll('[data-rr]').forEach(b => b.onclick = () => { rw.rule = b.dataset.rr; m.querySelectorAll('[data-rr]').forEach(x => x.classList.toggle('on', x === b)); $('#ptsRow').style.display = rw.rule === 'points' ? '' : 'none'; });
    $('#cancel').onclick = App.closeSheet;
    $('#ok').onclick = () => {
      rw.name = $('#nm').value.trim(); rw.emoji = $('#em').value.trim() || '🎁';
      if (!rw.name) { App.toast('¿Cuál es el premio?'); return; }
      if (rw.rule === 'points') { const n = Math.round(App.num($('#pts').value)); if (!(n > 0)) { App.toast('Puntos no válidos'); return; } rw.points = n; }
      S.put('reward', rw); App.closeSheet(); App.toast('Premio guardado');
    };
    if ($('#del')) $('#del').onclick = async () => { if (!await App.confirmDelete(`¿Eliminar el premio «${rw.name}»?`)) return; App.closeSheet(); App.removeWithUndo('reward', S.get(rw.id), 'Premio eliminado'); };
  }

  // ---------- Para Inicio, Menú y Compra ----------
  // Tarjeta de Inicio: lo de hoy (lo mío primero) y cómo va la semana.
  function homeCard() {
    const today = App.today(), me = S.me(), mon = App.mondayOf(today);
    const list = occs().filter(o => o.date === today && !o.skip).sort((a, b) => (!team(a).includes(me) - !team(b).includes(me)) || (!!a.doneAt - !!b.doneAt) || (b.w - a.w));
    const late = 0; // lo no hecho de otros días ya no se arrastra
    const sc = weekScore(mon), ps = App.people();
    if (!chores().length) return '';
    const minePending = list.filter(o => team(o).includes(me) && !o.doneAt);
    return `${lastWeekCard()}<div class="card"><div class="hhead"><span class="grow">🧹 Tareas de hoy</span><button class="small ghost" data-go="chores">Semana ›</button></div>
      ${list.map(o => occRow(o)).join('') || (() => {
        const due = App.choreDue().slice(0, 4);
        return due.length ? `<div class="muted" style="padding:6px 0">Tocan: ${due.map(x => esc(x.c.emoji + ' ' + x.c.name)).join(' · ')}</div>` : '<div class="muted" style="padding:6px 0">Nada pendiente según la frecuencia. 🎉</div>';
      })()}
      <button class="${list.some(o => !o.meal) ? '' : 'primary '}block" id="startHome" style="margin-top:8px">${list.some(o => !o.meal) ? '＋ Añadir tareas' : '▶️ Empezar tareas'}</button>
      ${minePending.length > 1 ? `<button class="small block" id="allMine">✓ Hechas todas las mías de hoy (${minePending.length})</button>` : ''}
      ${list.length ? '<div class="muted center" style="margin-top:6px;font-size:12px">Consejo: desliza una tarea a la derecha para marcarla</div>' : ''}
      ${late ? `<div class="alert" data-go="chores" style="margin-top:8px"><div class="emoji">⏰</div><div class="grow"><b>Tienes ${late} tarea${late === 1 ? '' : 's'} atrasada${late === 1 ? '' : 's'}</b><div class="muted">De días anteriores de esta semana</div></div></div>` : ''}
      <div class="row" style="margin-top:8px;gap:14px;flex-wrap:wrap">${ps.map(p => `<span class="row" style="gap:6px">${App.avatar(p, 1)}<span class="muted"><b>${fpt(sc[p.id].done)}</b>/${fpt(sc[p.id].assigned)} pts</span></span>`).join('')}</div></div>`;
  }

  // Resumen de una semana terminada (para Inicio y el aviso del lunes).
  function weekSummary(monday) {
    const sc = weekScore(monday), ps = App.people();
    if (!ps.some(p => sc[p.id].assigned)) return null;
    const win = weekWinner(monday), rw = rewards().find(r => r.rule === 'week');
    const pts = ps.map(p => `${p.name} ${fpt(sc[p.id].done)} pts`).join(' · ');
    return { week: monday, winner: win, text: win ? `Ganó ${App.person(win).name} (${pts})${rw ? ` → ${rw.emoji} ${rw.name}` : ''}` : `Empate (${pts})`, reward: rw };
  }
  // Tarjeta en Inicio de lunes a miércoles con la semana pasada (se puede cerrar).
  function lastWeekCard() {
    const today = App.today(), dow = (new Date(today + 'T12:00:00').getDay() + 6) % 7;
    if (dow > 2) return '';
    const last = App.addDays(App.mondayOf(today), -7), sum = weekSummary(last);
    let closed = null; try { closed = localStorage.getItem('splitcarlis.weekCard'); } catch (e) {}
    if (!sum || closed === last) return '';
    const ps = App.people(), sc = weekScore(last);
    return `<div class="card weekcard"><div class="hhead"><span class="grow">🏆 La semana pasada</span><button class="xbtn" id="closeWeek" aria-label="Cerrar">✕</button></div>
      <div class="row" style="gap:12px">${sum.winner ? `<div class="emoji" style="font-size:34px">🥇</div><div class="grow"><b>¡Ganó ${esc(App.person(sum.winner).name)}!</b>` : '<div class="emoji" style="font-size:34px">🤝</div><div class="grow"><b>¡Empate!</b>'}
        <div class="muted">${ps.map(p => `${esc(p.name)} ${fpt(sc[p.id].done)}/${fpt(sc[p.id].assigned)} pts`).join(' · ')}</div>
        ${sum.winner && sum.reward ? `<div style="margin-top:4px">${esc(sum.reward.emoji)} Premio: <b>${esc(sum.reward.name)}</b></div>` : ''}</div></div>
      <button class="small ghost block" data-go="chores/rank">Ver ranking y logros</button></div>`;
  }
  // Lo que necesita Inicio además de las filas.
  function bindHome(root) {
    bindRows(root);
    const all = root.querySelector('#allMine');
    if (all) all.onclick = () => {
      const me = S.me(), today = App.today();
      const list = occs().filter(o => o.date === today && team(o).includes(me) && !o.doneAt && !o.skip);
      S.putMany(list.map(o => ({ kind: 'chorewk', data: Object.assign({}, o, { doneAt: Date.now(), doneBy: o.who, doneWith: o.plus || [] }) }))
        .concat(list.filter(o => o.meal && S.get(o.meal)).map(o => ({ kind: 'meal', data: Object.assign({}, S.get(o.meal), { doneAt: Date.now(), skip: false }) }))));
      App.toast(`✅ ${list.length} tareas hechas: +${fpt(list.reduce((a, o) => a + share(o, team(o)), 0))} pts`, { undo: () => S.putMany(list.map(o => ({ kind: 'chorewk', data: o }))) });
    };
    const sh = root.querySelector('#startHome');
    if (sh) sh.onclick = openStart;
    const cw = root.querySelector('#closeWeek');
    if (cw) cw.onclick = () => { try { localStorage.setItem('splitcarlis.weekCard', App.addDays(App.mondayOf(App.today()), -7)); } catch (e) {} App.render(); };
  }

  App.modules.chores = { render, openOcc, openChore, openStart, homeCard, bindRows, bindHome, mealDone, shopDone, cookOf, shopOccThisWeek, shopSuggestion, ensureWeek, weekSummary };

  // Datos iniciales (los usa ensureSeed del núcleo).
  App.choreSeed = function () {
    const W = (day) => ({ type: 'weekly', day });
    const C = [
      ['chore-cook', '👨‍🍳', 'Cocinar', 3, null, { link: 'cook', cookMeals: ['comida', 'cena'] }],
      ['chore-shop', '🛒', 'Hacer la compra semanal', 4, W(5), { link: 'shop' }],
      ['chore-fregar', '🍽️', 'Fregar / lavavajillas', 1, { type: 'daily' }],
      ['chore-arenero', '🐱', 'Arenero de Monchi y Hierba', 1, { type: 'daily' }],
      ['chore-gatas', '🐟', 'Comida y agua de Monchi y Hierba', 1, { type: 'days', days: [0, 2, 4, 6] }],
      ['chore-basura', '🗑️', 'Sacar la basura y el reciclaje', 1, { type: 'days', days: [0, 2, 4] }],
      ['chore-lavadora', '🧺', 'Poner lavadora y tender', 2, { type: 'days', days: [1, 4] }],
      ['chore-doblar', '👕', 'Recoger y doblar la ropa', 2, W(6)],
      ['chore-aspirar', '🧹', 'Aspirar / barrer', 2, { type: 'days', days: [2, 5] }],
      ['chore-suelos', '🪣', 'Fregar los suelos', 3, W(5)],
      ['chore-bano', '🚽', 'Limpiar el baño', 4, W(5)],
      ['chore-cocina', '🧽', 'Limpiar la cocina a fondo', 3, W(6)],
      ['chore-polvo', '🪶', 'Quitar el polvo', 2, W(3)],
      ['chore-sabanas', '🛏️', 'Cambiar las sábanas', 2, { type: 'everyN', n: 2, day: 6 }],
      ['chore-plantas', '🪴', 'Regar las plantas', 1, W(2)],
      ['chore-nevera', '🧊', 'Limpiar la nevera', 3, { type: 'monthly', monthDay: 1 }],
      ['chore-cristales', '🪟', 'Limpiar cristales', 3, { type: 'monthly', monthDay: 15 }]
    ];
    const anchor = App.mondayOf(App.today());
    const out = C.map(([id, emoji, name, weight, freq, extra], i) => ({ kind: 'chore', data: Object.assign({ id, emoji, name, weight,
      freq: freq ? Object.assign({ anchor }, freq) : null, people: [], active: true, order: i }, extra || {}) }));
    [['rw-peli', '🎬', 'Elige la peli o serie del finde', 'week', 0], ['rw-cena', '🍽️', 'Cena fuera: elige sitio y paga el otro', 'month', 0],
      ['rw-libre', '🛋️', 'Un día libre de fregar', 'points', 100], ['rw-desayuno', '🥐', 'Desayuno en la cama', 'points', 250]]
      .forEach(([id, emoji, name, rule, points], i) => out.push({ kind: 'reward', data: { id, emoji, name, rule, points: points || 100, order: i } }));
    return out;
  };
})();
