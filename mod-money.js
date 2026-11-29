// Dinero: presupuesto mensual por categorías, recibos fijos, cuenta común y parte personal cifrada.
// - Lo de Split (gastos compartidos) cuenta en el presupuesto de su categoría, lo pague quien lo pague.
// - Lo que se paga desde la cuenta común es un «movimiento» (txn): no crea deuda entre vosotros.
// - Recibos (bill): cada mes se apuntan solos (importe fijo) o piden confirmar el importe (variable).
//   Desde la cuenta común → movimiento «bill-<id>-<mes>»; pagado por una persona → gasto de Split «rec-<id>-<mes>».
// - Aportaciones fijas a la común: movimiento de entrada «ctb-<persona>-<mes>»; también sueltas.
// - Personal: cada persona tiene la suya, cifrada en el móvil con un PIN (AES-GCM) antes de sincronizar.
(function () {
  'use strict';
  const App = window.App, S = App.S, L = App.L;
  const esc = App.esc, euros = App.euros;
  const r2 = x => Math.round((x || 0) * 100) / 100;
  const addMonths = (m, n) => { const d = new Date(m + '-15T12:00:00'); d.setMonth(d.getMonth() + n); return d.toISOString().slice(0, 7); };
  const monthName = m => App.fmtMonth(m);
  const shortMonth = m => new Date(m + '-15T12:00:00').toLocaleDateString('es-ES', { month: 'short' }).replace('.', '');
  const dayOf = (m, d) => `${m}-${String(Math.min(28, Math.max(1, d || 1))).padStart(2, '0')}`;
  const daysInMonth = m => new Date(+m.slice(0, 4), +m.slice(5, 7), 0).getDate();

  // ---------- Datos ----------
  const CFG_ID = 'moneycfg';
  const cfg = () => Object.assign({ budget: {}, gbudget: {}, skipGroups: [], contrib: {}, contribDay: 1, contribFrom: null, startBalance: 0, startDate: null }, S.get(CFG_ID) || {});
  const putCfg = patch => S.put('moneycfg', Object.assign({ id: CFG_ID }, cfg(), patch));
  const txns = () => S.list('txn');
  const bills = () => S.list('bill').sort((a, b) => (a.day || 1) - (b.day || 1) || a.name.localeCompare(b.name, 'es'));
  const COMMON = 'common';
  const catOf = id => App.category(id) || { emoji: '📦', name: 'Sin categoría' };
  const expEur = e => L.expenseShares(e).total / 100;

  // Todo lo gastado en un mes, de las dos fuentes, por categoría.
  function monthMoves(m) {
    const skip = new Set(cfg().skipGroups || []);
    const out = [];
    // toCommon: gasto de Split que en realidad fue meter dinero en la común (ya cuenta allí, no se suma dos veces).
    App.expenses().filter(e => App.monthOf(e.date) === m && !skip.has(e.group) && !e.toCommon).forEach(e => out.push({ src: 'split', id: e.id, date: e.date, amount: expEur(e), category: e.category, desc: e.description, who: e.paidBy, ref: e }));
    txns().filter(t => t.type === 'out' && !t.transfer && App.monthOf(t.date) === m).forEach(t => out.push({ src: 'common', id: t.id, date: t.date, amount: t.amount, category: t.category, desc: t.description, who: COMMON, ref: t }));
    return out.sort((a, b) => b.date.localeCompare(a.date));
  }
  function spentByCat(m) {
    const out = {};
    monthMoves(m).forEach(x => { out[x.category] = r2((out[x.category] || 0) + x.amount); });
    return out;
  }

  // ---------- Recibos ----------
  // Frecuencia: cada cuántos meses se paga (1 mensual, 2 bimestral…). El mes de inicio marca el ritmo.
  const FREQS = [[1, 'Cada mes'], [2, 'Cada 2 meses'], [3, 'Cada 3 meses (trimestral)'], [4, 'Cada 4 meses'], [6, 'Cada 6 meses (semestral)'], [12, 'Cada año']];
  const everyOf = b => Math.max(1, +b.every || 1);
  const freqText = b => everyOf(b) === 1 ? '' : (FREQS.find(f => f[0] === everyOf(b)) || [0, `Cada ${everyOf(b)} meses`])[1].replace(/ \(.*\)/, '');
  const monthsBetween = (a, b) => (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5, 7) - +a.slice(5, 7));
  // ¿Toca pagar este recibo en el mes m?
  const dueIn = (b, m) => { if (!b.from) return true; const d = monthsBetween(b.from, m); return d >= 0 && d % everyOf(b) === 0; };
  // Lo que supone al mes de media (para el presupuesto y los totales).
  const monthlyOf = b => r2((b.variable ? lastAmount(b) : b.amount || 0) / everyOf(b));
  const nextDue = (b, from) => { for (let m = from, k = 0; k < 24; m = addMonths(m, 1), k++) if (dueIn(b, m)) return m; return null; };
  // Próximo mes con cargo aún sin apuntar.
  const upcoming = b => { const m = nextDue(b, App.monthOf(App.today())); return m && billStatus(b, m).st === 'done' ? nextDue(b, addMonths(m, 1)) : m; };
  const billRecId = (b, m) => b.account === COMMON ? `bill-${b.id}-${m}` : `rec-${b.id}-${m}`;
  // Último importe real de un recibo (para proponerlo en los variables).
  function lastAmount(b) {
    let best = null;
    txns().filter(t => t.bill === b.id).forEach(t => { if (!best || t.date > best.date) best = { date: t.date, amount: t.amount }; });
    App.expenses().filter(e => e.recurring === b.id).forEach(e => { if (!best || e.date > best.date) best = { date: e.date, amount: expEur(e) }; });
    return best ? best.amount : b.amount || 0;
  }
  // Estado de un recibo en un mes: done (apuntado), skip, due (toca y falta el importe), soon (aún no ha llegado el día).
  // Apuntes de un recibo cuya fecha cae en el mes m (txn de la común o gasto de Split).
  // El mes «del recibo» de un apunte: el que dice su id (bill-<recibo>-2026-11…), aunque lo cobraran el 29 del mes anterior.
  const periodOf = r => { const x = /-(\d{4}-\d{2})(?:-[a-z0-9]+)?$/.exec(r.id || ''); return x ? x[1] : App.monthOf(r.date); };
  const recordsOf = (b, m) => (b.account === COMMON ? txns().filter(t => t.bill === b.id) : App.expenses().filter(e => e.recurring === b.id))
    .filter(r => !m || periodOf(r) === m).sort((a, c) => a.date.localeCompare(c.date));
  // Recibos apuntados más de una vez en el mismo mes (lo normal es que sea un duplicado).
  function billDups(m) {
    return bills().map(b => ({ b, recs: recordsOf(b, m) })).filter(x => x.recs.length > 1);
  }
  function dupAlert(m) {
    const d = billDups(m);
    return d.map(({ b, recs }) => `<div class="alert" style="margin-bottom:10px"><div class="emoji">⚠️</div><div class="grow"><b>${esc(b.name)} está apuntado ${recs.length} veces en ${esc(monthName(m).split(' ')[0].toLowerCase())}</b>
      <div class="muted">Seguramente sobra uno. Quita el que no sea:</div>
      ${recs.map(r => `<div class="row" style="margin-top:6px"><span class="grow">${esc(App.fmtDate(r.date))} · ${euros(r.currency ? expEur(r) : r.amount)}</span><button class="small" data-dupdel="${r.id}">Quitar este</button></div>`).join('')}</div></div>`).join('');
  }
  function bindDups(root) {
    root.querySelectorAll('[data-dupdel]').forEach(el => el.onclick = () => {
      const r = S.get(el.dataset.dupdel); if (!r) return;
      App.removeWithUndo(r.bill ? 'txn' : 'expense', r, 'Apunte repetido quitado');
    });
  }
  function billStatus(b, m) {
    const id = billRecId(b, m), date = dayOf(m, b.day), today = App.today();
    const rec = recordsOf(b, m)[0];
    if (rec) return { st: 'done', date: rec.date, amount: rec.currency ? expEur(rec) : rec.amount, rec };
    // Saltado a mano, o apuntado y luego borrado (el id queda marcado como borrado).
    if ((b.skipped || []).includes(m) || (S.has(id) && !S.get(id))) return { st: 'skip', date, amount: 0 };
    return { st: date <= today ? 'due' : 'soon', date, amount: b.variable ? lastAmount(b) : b.amount };
  }
  function makeRecord(b, m, amount) {
    const date = dayOf(m, b.day);
    let rid = billRecId(b, m);
    if (S.get(rid)) rid += '-' + App.uid();
    if (b.account === COMMON) return { kind: 'txn', data: { id: rid, date, amount: r2(amount), type: 'out', category: b.category, description: b.name, bill: b.id, createdAt: Date.now() } };
    const split = {}; App.people().forEach(p => { split[p.id] = true; });
    return { kind: 'expense', data: { id: rid, description: b.name, amount: r2(amount), currency: 'EUR', rate: 1, paidBy: b.account, date,
      group: b.group || (S.get('g-casa') ? 'g-casa' : (App.groups()[0] || {}).id), category: b.category, mode: 'equal', split, createdAt: Date.now(), recurring: b.id } };
  }
  const EXTRA_CATS = [['c-tabaco', '🚬', 'Tabaco'], ['c-efectivo', '💵', 'Efectivo (cajero)'], ['c-impuestos', '🏛️', 'Impuestos y multas']];
  const INC_CATS = [['i-nomina', '💼', 'Nómina'], ['i-aportacion', '💰', 'Aportación a la común'], ['i-devolucion', '↩️', 'Devoluciones y reembolsos'], ['i-bizum', '📲', 'Bizum recibido'],
    ['i-ventas', '🏷️', 'Ventas'], ['i-intereses', '📈', 'Intereses y rendimientos'], ['i-extra', '🎁', 'Regalos y extras'], ['i-otros', '📥', 'Otros ingresos']];
  function ensureCats() {
    const miss = EXTRA_CATS.filter(c => !S.has(c[0])).map((c, i) => ({ kind: 'category', data: { id: c[0], emoji: c[1], name: c[2], group: null, order: 40 + i } }))
      .concat(INC_CATS.filter(c => !S.has(c[0])).map(c => ({ kind: 'category', data: { id: c[0], emoji: c[1], name: c[2], group: null, inc: true, order: INC_CATS.indexOf(c) } })));
    if (miss.length) S.putMany(miss);
  }
  const incCatOk = id => id && S.get(id) && S.get(id).inc ? id : null;
  // Apunta solo lo fijo que ya ha llegado (y las aportaciones). Ids fijos: aunque lo hagan los dos móviles, sale uno.
  function runAuto() {
    const today = App.today(), cur = App.monthOf(today), changes = [];
    ensureCats();
    changes.push(...repairBills());
    bills().forEach(b => {
      if (b.active === false || b.variable) return;
      for (let m = b.from || cur, k = 0; m <= cur && k < 25; m = addMonths(m, 1), k++) {
        if (!dueIn(b, m) || dayOf(m, b.day) > today || S.has(billRecId(b, m)) || recordsOf(b, m).length || (b.skipped || []).includes(m)) continue;
        changes.push(makeRecord(b, m, b.amount));
      }
    });
    const c = cfg();
    if (c.contribFrom) Object.entries(c.contrib || {}).forEach(([pid, amt]) => {
      if (!(amt > 0) || !S.get(pid)) return;
      for (let m = c.contribFrom, k = 0; m <= cur && k < 13; m = addMonths(m, 1), k++) {
        const id = `ctb-${pid}-${m}`, date = dayOf(m, c.contribDay);
        if (date > today || S.has(id)) continue;
        changes.push({ kind: 'txn', data: { id, date, amount: r2(amt), type: 'in', person: pid, category: 'i-aportacion', description: 'Aportación mensual', contrib: true, createdAt: Date.now() } });
      }
    });
    // Los «Gastos fijos» de antes pasan a ser recibos (mismos ids de gasto: no se duplica nada).
    const old = App.settings().recurring || [];
    if (old.length) {
      old.forEach(r => changes.push({ kind: 'bill', data: { id: r.id, name: r.description, emoji: catOf(r.category).emoji, category: r.category, group: r.group, amount: r.amount,
        variable: false, day: r.day || 1, account: r.paidBy, active: r.active !== false, from: r.lastMonth ? addMonths(r.lastMonth, 1) : cur } }));
      changes.push({ kind: 'settings', data: Object.assign({}, S.get('settings') || App.D.settings, { recurring: [] }) });
    }
    if (changes.length) {
      S.putMany(changes);
      const n = changes.filter(x => x.kind !== 'bill' && x.kind !== 'settings').length;
      if (n) App.toast(`🔁 Apuntado${n === 1 ? '' : 's'} ${n} recibo${n === 1 ? '' : 's'} o aportaci${n === 1 ? 'ón' : 'ones'} del mes`);
    }
  }
  // Arreglos de datos: (a) apuntes cuyo recibo se borró y se volvió a crear con el mismo nombre → se pasan al
  // nuevo (y ese mes deja de estar «saltado»); (b) los apuntes de este mes llevan el nombre y la categoría actuales del recibo.
  function repairBills() {
    const out = [], live = bills(), cur = App.monthOf(App.today()), billPatch = {};
    const key = b => norm(b.name) + '|' + b.account;
    txns().filter(t => t.bill && !S.get(t.bill)).forEach(t => {
      const nb = live.find(b => b.account === COMMON && norm(b.name) === norm(t.description));
      if (!nb) return;
      const m = periodOf(t), bp = billPatch[nb.id] = billPatch[nb.id] || Object.assign({}, nb);
      // Si el nuevo ya tiene su propio apunte ese mes, el viejo sobra (sería doble).
      if (recordsOf(nb, m).some(x => x.id !== t.id && S.get(x.bill))) return;
      out.push({ kind: 'txn', data: Object.assign({}, t, { bill: nb.id }) });
      bp.skipped = (bp.skipped || []).filter(x => x !== m);
    });
    Object.values(billPatch).forEach(b => { if (JSON.stringify(b.skipped || []) !== JSON.stringify(S.get(b.id).skipped || [])) out.push({ kind: 'bill', data: b }); });
    live.forEach(b => recordsOf(b, cur).forEach(r => {
      if (b.account !== COMMON || (r.description === b.name && r.category === b.category)) return;
      out.push({ kind: 'txn', data: Object.assign({}, r, { description: b.name, category: b.category }) });
    }));
    void key;
    // Recibos de la común que cobran en la cuenta de una persona (b.via): el gasto va con una aportación
    // de esa persona por lo mismo («via-<id del gasto>»). Se mantienen a la par solos (crear, editar, borrar).
    const want = {};
    txns().filter(t => t.type === 'out' && (t.bill || t.viaPerson)).forEach(t => {
      const b = t.bill && S.get(t.bill), who = t.viaPerson || (b && b.via);
      if (!who || !S.get(who)) return;
      want['via-' + t.id] = { id: 'via-' + t.id, date: t.date, amount: t.amount, type: 'in', person: who, description: `Paga ${b ? b.name : t.description || 'un gasto'} desde su cuenta`, category: 'i-aportacion', viaOf: t.id, createdAt: t.createdAt || Date.now() };
    });
    Object.values(want).forEach(w => {
      const cur = S.get(w.id);
      if (!cur || cur.amount !== w.amount || cur.date !== w.date || cur.person !== w.person || cur.description !== w.description) out.push({ kind: 'txn', data: Object.assign({}, cur || {}, w) });
    });
    txns().filter(t => t.viaOf && !want[t.id]).forEach(t => out.push({ kind: 'txn', data: t, deleted: true }));
    return out;
  }
  let autoT = null;
  S.onChange(() => {
    clearTimeout(autoT);
    autoT = setTimeout(() => { if (App.started && S.lastSync() && S.me()) runAuto(); }, 1800);
  });
  // «Repetir cada mes» desde un gasto de Split: ahora es un recibo.
  App.addRecurringFromExpense = exp => {
    const day = Math.min(28, +exp.date.slice(8));
    S.put('bill', { id: App.uid(), name: exp.description, emoji: catOf(exp.category).emoji, category: exp.category, group: exp.group, amount: exp.amount,
      variable: false, day, account: exp.paidBy, active: true, from: addMonths(App.monthOf(exp.date), 1), order: Date.now() });
    App.toast(`🔁 Recibo creado: se apuntará solo el día ${day} de cada mes`);
  };

  // ---------- Cuenta común ----------
  function commonBalance(upTo) {
    const c = cfg(); if (!c.startDate) return null;
    const end = upTo || App.today();
    return r2(txns().filter(t => t.date >= c.startDate && t.date <= end).reduce((a, t) => a + (t.type === 'in' ? t.amount : -t.amount), c.startBalance || 0));
  }
  // Lo que falta por entrar y salir de la común este mes (aportaciones fijas y recibos aún no apuntados).
  function commonPending(m) {
    const c = cfg(), today = App.today();
    let inc = 0, out = 0; const items = [];
    if (c.contribFrom && m >= c.contribFrom) Object.entries(c.contrib || {}).forEach(([pid, amt]) => {
      if (amt > 0 && S.get(pid) && !S.has(`ctb-${pid}-${m}`)) { inc += amt; items.push({ type: 'in', pid, amount: amt, date: dayOf(m, c.contribDay) }); }
    });
    bills().filter(b => b.active !== false && b.account === COMMON && dueIn(b, m)).forEach(b => {
      const st = billStatus(b, m);
      if (st.st === 'due' || st.st === 'soon') { out += st.amount || 0; items.push({ type: 'out', bill: b, amount: st.amount || 0, date: st.date, st: st.st }); }
    });
    return { inc: r2(inc), out: r2(out), items, today };
  }

  // ---------- Vista: Presupuesto ----------
  let bMonth = App.monthOf(App.today()), bYear = App.today().slice(0, 4);
  function monthNav(m, id) {
    return `<div class="weeknav"><button class="icon" data-mn="${id}|-1" aria-label="Mes anterior">‹</button><div class="grow center"><b>${esc(monthName(m))}</b>
      ${m === App.monthOf(App.today()) ? '<div class="muted">Este mes</div>' : `<div class="muted tap" data-mn="${id}|0">Volver a este mes</div>`}</div><button class="icon" data-mn="${id}|1" aria-label="Mes siguiente">›</button></div>`;
  }
  function bindMonthNav(root, set) {
    root.querySelectorAll('[data-mn]').forEach(b => b.onclick = () => { const [, d] = b.dataset.mn.split('|'); set(+d); App.render(); });
  }
  function bar(spent, pend, budget) {
    const tot = Math.max(budget, spent + pend, 0.01);
    const cls = budget && spent > budget ? 'over' : budget && spent + pend > budget * 0.9 ? 'warn' : '';
    return `<div class="bbar ${cls}"><span style="width:${Math.min(100, spent / tot * 100)}%"></span><i style="width:${Math.min(100, pend / tot * 100)}%"></i>${budget && budget < tot ? `<b style="left:${budget / tot * 100}%"></b>` : ''}</div>`;
  }
  // Recibos que faltan por apuntar este mes, por categoría.
  function pendingByCat(m) {
    const out = {};
    bills().filter(b => b.active !== false && dueIn(b, m)).forEach(b => {
      if (m < App.monthOf(App.today())) return;
      const st = billStatus(b, m);
      if (st.st === 'due' || st.st === 'soon') out[b.category] = r2((out[b.category] || 0) + (st.amount || 0));
    });
    return out;
  }
  function budgetTotals(m) {
    const c = cfg(), spent = spentByCat(m), pend = pendingByCat(m);
    const cats = Object.keys(c.budget).filter(k => c.budget[k] > 0);
    const budget = r2(cats.reduce((a, k) => a + c.budget[k], 0));
    const spentT = r2(Object.values(spent).reduce((a, x) => a + x, 0)), pendT = r2(Object.values(pend).reduce((a, x) => a + x, 0));
    return { c, spent, pend, cats, budget, spentT, pendT };
  }
  function renderMonth() {
    const view = App.view, m = bMonth, t = budgetTotals(m), today = App.today();
    const isCur = m === App.monthOf(today), left = r2(t.budget - t.spentT - t.pendT);
    const dl = isCur ? daysInMonth(m) - +today.slice(8) + 1 : 0;
    let h = monthNav(m, 'b');
    if (!t.cats.length) {
      h += `<div class="card"><div class="row"><div class="emoji" style="font-size:30px">📊</div><div class="grow"><b>Aún no hay presupuesto</b>
        <div class="muted">Pon cuánto queréis gastar al mes en cada categoría. La app lo propone con lo gastado los últimos meses y los recibos.</div></div></div>
        <button class="primary block" id="editB" style="margin-top:10px">✏️ Crear presupuesto</button></div>`;
    } else {
      h += `<div class="card hero" style="text-align:left"><div class="row"><div class="grow"><div class="muted">Gastado</div><div class="big" style="font-size:28px">${euros(t.spentT)}</div>
          <div class="muted">de ${euros(t.budget)} previstos</div></div>
          <div style="text-align:right"><div class="muted">${left >= 0 ? 'Queda' : 'Te pasas'}</div><div class="big ${left >= 0 ? 'pos' : 'neg'}" style="font-size:22px">${euros(Math.abs(left))}</div>
          ${isCur && left > 0 ? `<div class="muted">${euros(left / dl)}/día · ${dl} día${dl === 1 ? '' : 's'}</div>` : ''}</div></div>
        ${bar(t.spentT, t.pendT, t.budget)}
        ${t.pendT ? `<div class="muted" style="margin-top:6px">▨ ${euros(t.pendT)} de recibos aún por pasar este mes</div>` : ''}</div>`;
      const gmv = monthMoves(m).map(x => Object.assign({ type: 'out' }, x));
      h += `<div class="card"><b>Por supercategoría</b>${groupRows(gmv, `m:${m}|`, t.c.gbudget || {})}</div>`;
      h += `<div class="card list">${t.cats.sort((a, b) => ((t.spent[b] || 0) + (t.pend[b] || 0)) / t.c.budget[b] - ((t.spent[a] || 0) + (t.pend[a] || 0)) / t.c.budget[a]).map(k => {
        const c = catOf(k), sp = t.spent[k] || 0, pd = t.pend[k] || 0, bd = t.c.budget[k], pct = Math.round(sp / bd * 100);
        return `<div class="item tap" data-bc="${k}"><div class="emoji">${esc(c.emoji)}</div><div class="grow"><div class="row"><span class="grow ellipsis">${esc(c.name)}</span>
          <span class="${sp > bd ? 'neg' : ''}"><b>${euros(sp)}</b> <span class="muted">/ ${euros(bd)}</span></span></div>${bar(sp, pd, bd)}
          <div class="muted" style="font-size:12px;margin-top:3px">${sp > bd ? `Te pasas ${euros(sp - bd)}` : `${pct}% · quedan ${euros(bd - sp)}`}${pd ? ` · ${euros(pd)} de recibos por pasar` : ''}</div></div></div>`;
      }).join('')}</div>`;
      const extra = Object.keys(t.spent).filter(k => !(t.c.budget[k] > 0));
      if (extra.length) h += `<h2>Sin presupuesto</h2><div class="card list">${extra.sort((a, b) => t.spent[b] - t.spent[a]).map(k => `<div class="item tap" data-bc="${k}"><div class="emoji">${esc(catOf(k).emoji)}</div>
        <div class="grow ellipsis">${esc(catOf(k).name)}</div><b>${euros(t.spent[k])}</b></div>`).join('')}</div>`;
      h += `<button class="block ghost small" id="editB">✏️ Editar presupuesto</button>`;
    }
    const mv = monthMoves(m), sSplit = r2(mv.filter(x => x.src === 'split').reduce((a, x) => a + x.amount, 0)), sCom = r2(mv.filter(x => x.src === 'common').reduce((a, x) => a + x.amount, 0));
    if (mv.length) h += `<div class="muted center" style="margin:8px 0">💶 Split ${euros(sSplit)} · 🏦 Cuenta común ${euros(sCom)}${(t.c.skipGroups || []).length ? ` · sin contar ${t.c.skipGroups.map(g => (App.group(g) || {}).name).filter(Boolean).join(', ')}` : ''}</div>`;
    view.innerHTML = h;
    bindMonthNav(view, d => { bMonth = d ? addMonths(bMonth, d) : App.monthOf(App.today()); });
    view.querySelectorAll('#editB').forEach(b => b.onclick = openBudgetEditor);
    view.querySelectorAll('[data-go]').forEach(el => el.onclick = () => drill('home', el.dataset.go));
    view.querySelectorAll('[data-bc]').forEach(el => el.onclick = () => openCatDetail(el.dataset.bc, m));
    App.fabAction = () => openNewMove();
  }
  function openCatDetail(cat, m) {
    const c = catOf(cat), mv = monthMoves(m).filter(x => x.category === cat), bd = cfg().budget[cat] || 0;
    const sp = r2(mv.reduce((a, x) => a + x.amount, 0));
    const hist = [-3, -2, -1].map(k => { const mm = addMonths(m, k); return { m: mm, v: spentByCat(mm)[cat] || 0 }; });
    const sh = App.sheet(`<div class="row"><div class="emoji" style="font-size:30px">${esc(c.emoji)}</div><div class="grow"><h3 style="margin:0">${esc(c.name)}</h3>
        <div class="muted">${esc(monthName(m))}: ${euros(sp)}${bd ? ` de ${euros(bd)}` : ''}</div></div></div>
      <div class="muted" style="margin-top:8px">Meses anteriores: ${hist.map(x => `${shortMonth(x.m)} ${euros(x.v)}`).join(' · ')}</div>
      <label>Presupuesto al mes (€)</label><div class="row"><input id="amt" type="text" inputmode="decimal" autocomplete="off" value="${bd || ''}" placeholder="Sin presupuesto" class="grow"><button class="primary" id="save">Guardar</button></div>
      <div class="section-label">Movimientos</div><div class="list tight">${mv.map(x => `<div class="item tap" data-mv="${x.src}|${x.id}"><div class="emoji">${x.src === 'common' ? '🏦' : '💶'}</div>
        <div class="grow"><div class="ellipsis">${esc(x.desc || c.name)}</div><div class="muted">${esc(App.fmtDate(x.date))} · ${x.src === 'common' ? 'Cuenta común' : 'Pagó ' + esc((App.person(x.who) || {}).name || '')}</div></div><b>${euros(x.amount)}</b></div>`).join('') || '<div class="muted" style="padding:8px">Nada este mes.</div>'}</div>
      <div class="actions"><button id="allmv">Ver todo con filtros →</button><button id="cancel">Cerrar</button></div>`);
    sh.querySelector('#cancel').onclick = App.closeSheet;
    sh.querySelector('#allmv').onclick = () => { App.closeSheet(); drill('home', `m:${m}|c:${cat}`); };
    sh.querySelector('#save').onclick = () => {
      const v = App.num(sh.querySelector('#amt').value) || 0;
      const b = Object.assign({}, cfg().budget); if (v > 0) b[cat] = r2(v); else delete b[cat];
      putCfg({ budget: b }); App.closeSheet(); App.toast('Presupuesto guardado');
    };
    sh.querySelectorAll('[data-mv]').forEach(el => el.onclick = () => {
      const [src, id] = el.dataset.mv.split('|'), it = S.get(id); if (!it) return;
      App.closeSheet();
      setTimeout(() => src === 'common' ? openTxn(it) : App.modules.split.openExpense(it), 200);
    });
  }
  // Propuesta: media de los 3 meses anteriores completos (redondeada a 5 €) o el recibo, lo que sea mayor.
  function suggestBudget() {
    const m0 = App.monthOf(App.today()), sum = {};
    [-3, -2, -1].forEach(k => { const sp = spentByCat(addMonths(m0, k)); Object.entries(sp).forEach(([c, v]) => { sum[c] = (sum[c] || 0) + v; }); });
    const out = {};
    Object.entries(sum).forEach(([c, v]) => { const a = Math.ceil(v / 3 / 5) * 5; if (a >= 5) out[c] = a; });
    const bsum = {};
    bills().filter(b => b.active !== false).forEach(b => { bsum[b.category] = r2((bsum[b.category] || 0) + monthlyOf(b)); });
    Object.entries(bsum).forEach(([c, v]) => { if (v > 0) out[c] = Math.max(out[c] || 0, Math.ceil(v)); });
    return out;
  }
  function openBudgetEditor() {
    const c = cfg(), vals = Object.assign({}, c.budget), skip = new Set(c.skipGroups || []);
    const cats = App.categories();
    const sh = App.sheet(`<h3>✏️ Presupuesto mensual</h3><div class="muted">Cuánto queréis gastar al mes en cada categoría (vacío = sin presupuesto).</div>
      <button class="block small" id="sug" style="margin-top:8px">✨ Proponer con los últimos 3 meses y los recibos</button>
      <label>Qué gastos de Split cuentan</label><div class="chips">${App.groups().map(g => `<button data-sg="${g.id}" class="${skip.has(g.id) ? '' : 'on'}">${esc(g.emoji)} ${esc(g.name)}</button>`).join('')}</div>
      <div class="muted" style="font-size:12px;margin-top:4px">Por ejemplo, quita Viajes si no queréis que cuente en el presupuesto de casa. La cuenta común cuenta siempre.</div>
      <label>Por supercategoría (opcional)</label><div class="list tight">${supers().map(g => `<div class="item"><div class="emoji">${esc(g.emoji)}</div><div class="grow ellipsis">${esc(g.name)}</div>
        <input data-gbv="${g.id}" type="text" inputmode="decimal" autocomplete="off" style="width:96px;text-align:right" placeholder="—" value="${(c.gbudget || {})[g.id] > 0 ? c.gbudget[g.id] : ''}"></div>`).join('')}</div>
      <label>Por categoría</label>
      <div class="list tight" id="bl" style="margin-top:10px"></div><div class="muted center" id="btot" style="margin:8px 0"></div>
      <div class="actions"><button id="cancel">Cancelar</button><button class="primary" id="ok">Guardar</button></div>`);
    const $ = s => sh.querySelector(s);
    const draw = () => {
      $('#bl').innerHTML = cats.map(k => `<div class="item"><div class="emoji">${esc(k.emoji)}</div><div class="grow ellipsis">${esc(k.name)}</div>
        <input data-bv="${k.id}" type="text" inputmode="decimal" autocomplete="off" style="width:96px;text-align:right" placeholder="—" value="${vals[k.id] > 0 ? vals[k.id] : ''}"></div>`).join('');
      sh.querySelectorAll('[data-bv]').forEach(i => i.oninput = () => { vals[i.dataset.bv] = App.num(i.value) || 0; tot(); });
      tot();
    };
    const tot = () => { $('#btot').textContent = `Total al mes: ${euros(Object.values(vals).reduce((a, x) => a + (x > 0 ? x : 0), 0))}`; };
    sh.querySelectorAll('[data-sg]').forEach(b => b.onclick = () => { const g = b.dataset.sg; if (skip.has(g)) skip.delete(g); else skip.add(g); b.classList.toggle('on', !skip.has(g)); });
    $('#sug').onclick = () => { const s = suggestBudget(); Object.keys(s).forEach(k => { if (!(vals[k] > 0)) vals[k] = s[k]; }); draw(); App.toast(Object.keys(s).length ? 'Propuesta puesta en los huecos vacíos: retócala' : 'Aún no hay gastos de meses anteriores'); };
    $('#cancel').onclick = App.closeSheet;
    $('#ok').onclick = () => {
      const b = {}; Object.entries(vals).forEach(([k, v]) => { if (v > 0) b[k] = r2(v); });
      const gb = {}; sh.querySelectorAll('[data-gbv]').forEach(i => { const v = App.num(i.value); if (v > 0) gb[i.dataset.gbv] = r2(v); });
      putCfg({ budget: b, gbudget: gb, skipGroups: [...skip] }); App.closeSheet(); App.toast('Presupuesto guardado');
    };
    draw();
  }

  // ---------- Vista: Recibos ----------
  const accName = (a, b) => a === COMMON ? (b && b.via && App.person(b.via) ? `🏦 Común · lo cobran a ${App.person(b.via).name}` : '🏦 Cuenta común') : '👤 ' + ((App.person(a) || {}).name || '¿?');
  function renderBills() {
    const view = App.view, m = bMonth, list = bills();
    let h = monthNav(m, 'b');
    if (!list.length) {
      h += `<div class="card"><div class="row"><div class="emoji" style="font-size:30px">🧾</div><div class="grow"><b>Recibos fijos</b>
        <div class="muted">Alquiler, comunidad, luz, agua, internet, seguros… Se apuntan solos cada mes (o te piden el importe si varía).</div></div></div>
        <button class="primary block" id="addBill" style="margin-top:10px">＋ Añadir recibo</button>
        <button class="block" id="quickBills">⚡ Añadir los típicos de casa</button></div>`;
    } else {
      const rows = list.filter(b => b.active !== false && dueIn(b, m)).map(b => ({ b, s: billStatus(b, m) }));
      const tot = r2(rows.reduce((a, x) => a + (x.s.st === 'skip' ? 0 : x.s.amount || 0), 0));
      const due = rows.filter(x => x.s.st === 'due');
      h += dupAlert(m);
      h += `<div class="card"><div class="hhead"><span class="grow">🗓️ ${esc(monthName(m))}</span><b>${euros(tot)}</b></div>
        ${due.length ? `<div class="alert"><div class="emoji">⏳</div><div class="grow"><b>${due.length} por confirmar</b><div class="muted">Pon el importe real cuando llegue el recibo</div></div></div>` : ''}
        <div class="list tight">${rows.map(({ b, s }) => `<div class="item tap" data-bs="${b.id}"><div class="daynum">${App.monthOf(s.date) === m ? +s.date.slice(8) : b.day}</div><div class="emoji">${esc(b.emoji || catOf(b.category).emoji)}</div>
          <div class="grow"><div class="ellipsis">${esc(b.name)}</div><div class="muted ellipsis">${s.st === 'done' && App.monthOf(s.date) !== m ? `cobrado el ${esc(App.fmtDate(s.date))} · ` : ''}${accName(b.account, b)}${freqText(b) ? ' · ' + freqText(b).toLowerCase() : ''}${b.variable ? ' · variable' : ''}</div></div>
          <div style="text-align:right"><b>${s.st === 'skip' ? '—' : (s.st !== 'done' && b.variable ? '≈ ' : '') + euros(s.amount || 0)}</b>
          <div>${s.st === 'done' ? '<span class="pill pos">✓ apuntado</span>' : s.st === 'skip' ? '<span class="pill zero">saltado</span>' : s.st === 'due' ? '<span class="pill neg">confirmar</span>' : '<span class="pill zero">pendiente</span>'}</div></div></div>`).join('') || '<div class="muted" style="padding:8px">Ningún recibo este mes.</div>'}</div></div>`;
      const off = list.filter(b => b.active === false);
      if (off.length) h += `<h2>Pausados</h2><div class="card list">${off.map(b => `<div class="item tap" data-be="${b.id}"><div class="emoji">${esc(b.emoji || '🧾')}</div><div class="grow">${esc(b.name)}</div><span class="muted">${euros(b.amount || 0)}</span></div>`).join('')}</div>`;
      const fixedC = r2(list.filter(b => b.active !== false && b.account === COMMON).reduce((a, b) => a + monthlyOf(b), 0));
      h += `<div class="muted center" style="margin:8px 0">Recibos de la cuenta común: ≈ ${euros(fixedC)} al mes de media</div>`;
      const on = list.filter(b => b.active !== false);
      h += `<h2>Todos los recibos</h2><div class="card list">${on.map(b => `<div class="item tap" data-be="${b.id}"><div class="emoji">${esc(b.emoji || catOf(b.category).emoji)}</div>
        <div class="grow"><div class="ellipsis">${esc(b.name)}</div><div class="muted ellipsis">${freqText(b) ? freqText(b) + ' · ' : ''}Día ${b.day} · ${accName(b.account, b)}${b.variable ? ' · variable' : ''}${everyOf(b) > 1 && upcoming(b) ? ' · próximo ' + esc(shortMonth(upcoming(b))) : ''}</div></div>
        <span>${b.variable ? '≈ ' : ''}${euros(b.variable ? lastAmount(b) : b.amount || 0)}</span><span class="muted">✏️</span></div>`).join('')}</div>
        <div class="btnrow"><button id="addBill">＋ Añadir recibo</button><button id="quickBills">⚡ Varios a la vez</button></div>`;
    }
    view.innerHTML = h;
    bindMonthNav(view, d => { bMonth = d ? addMonths(bMonth, d) : App.monthOf(App.today()); });
    if (view.querySelector('#addBill')) view.querySelector('#addBill').onclick = () => openBill(null);
    if (view.querySelector('#quickBills')) view.querySelector('#quickBills').onclick = openQuickBills;
    view.querySelectorAll('[data-bs]').forEach(el => el.onclick = () => openBillMonth(S.get(el.dataset.bs), m));
    bindDups(view);
    view.querySelectorAll('[data-be]').forEach(el => el.onclick = () => openBill(S.get(el.dataset.be)));
    App.fabAction = () => openBill(null);
  }
  // Varios recibos de golpe: los típicos de casa (editables) y los que añadas. Todo se puede cambiar antes de crear.
  function openQuickBills() {
    const T = [['c-alquiler', '🔑', 'Alquiler', false, 1], ['c-comunidad', '🏢', 'Comunidad', false, 5], ['c-luz', '💡', 'Luz', true, 10], ['c-agua', '💧', 'Agua', true, 15, 2],
      ['c-gas', '🔥', 'Gas', true, 12], ['c-internet', '📶', 'Internet y móvil', false, 3], ['c-seguros', '🛡️', 'Seguro del hogar', false, 1]];
    const have = new Set(bills().map(x => x.category + '|' + x.name.toLowerCase()));
    const rows = T.filter(x => S.get(x[0]) && !have.has(x[0] + '|' + x[2].toLowerCase()))
      .map(x => ({ on: true, category: x[0], name: x[2], variable: x[3], day: x[4], every: x[5] || 1, amount: '' }));
    let account = COMMON;
    const ps = App.people();
    const sh = App.sheet(`<h3>⚡ Añadir recibos</h3><div class="muted">Pon el importe, el día y cada cuánto se paga (en los variables, el importe es orientativo). Quita los que no tengáis. Los que no son mensuales empiezan a contar este mes: luego puedes cambiar el primer mes en cada uno.</div>
      <label>Se pagan desde</label><div class="seg" id="qacc"><button data-acc="${COMMON}">🏦 Común</button>${ps.map(p => `<button data-acc="${p.id}">${esc(p.name)}</button>`).join('')}</div>
      <div id="qrows" style="margin-top:8px"></div>
      <button class="block small ghost" id="qadd">＋ Añadir otro recibo</button>
      <div class="actions"><button id="cancel">Cancelar</button><button class="primary" id="ok">Crear</button></div>`);
    const $ = x => sh.querySelector(x);
    const catSel = (r, i) => `<select data-qc="${i}" style="margin-top:6px">${App.categories().map(c => `<option value="${c.id}" ${c.id === r.category ? 'selected' : ''}>${esc(c.emoji)} ${esc(c.name)}</option>`).join('')}</select>`;
    const draw = () => {
      sh.querySelectorAll('[data-acc]').forEach(x => x.classList.toggle('on', x.dataset.acc === account));
      $('#qrows').innerHTML = rows.map((r, i) => `<div class="qbrow${r.on ? '' : ' off'}">
        <div class="row"><input type="checkbox" data-qon="${i}" ${r.on ? 'checked' : ''}><span class="emoji">${esc(catOf(r.category).emoji)}</span>
          <input data-qn="${i}" value="${esc(r.name)}" placeholder="Nombre del recibo" maxlength="50" autocomplete="off" class="grow"></div>
        ${r.custom ? catSel(r, i) : ''}
        <div class="row" style="margin-top:6px"><input data-qa="${i}" type="text" inputmode="decimal" autocomplete="off" value="${esc(r.amount)}" placeholder="${r.variable ? '≈ € (opcional)' : '€ al mes'}" class="grow">
          <input data-qd="${i}" type="text" inputmode="numeric" autocomplete="off" value="${r.day}" style="width:64px;text-align:center" placeholder="Día">
          <button class="small" data-qv="${i}">${r.variable ? '〰️ Variable' : '📌 Fijo'}</button></div>
        <select data-qf="${i}" style="margin-top:6px">${FREQS.map(f => `<option value="${f[0]}" ${f[0] === (r.every || 1) ? 'selected' : ''}>${f[1]}</option>`).join('')}</select></div>`).join('') || '<div class="muted" style="padding:8px">Ya tenéis los típicos: añade otro abajo.</div>';
      sh.querySelectorAll('[data-qon]').forEach(x => x.onchange = () => { rows[+x.dataset.qon].on = x.checked; x.closest('.qbrow').classList.toggle('off', !x.checked); });
      sh.querySelectorAll('[data-qn]').forEach(x => x.oninput = () => { rows[+x.dataset.qn].name = x.value; });
      sh.querySelectorAll('[data-qa]').forEach(x => x.oninput = () => { rows[+x.dataset.qa].amount = x.value; });
      sh.querySelectorAll('[data-qd]').forEach(x => x.oninput = () => { rows[+x.dataset.qd].day = x.value; });
      sh.querySelectorAll('[data-qc]').forEach(x => x.onchange = () => { rows[+x.dataset.qc].category = x.value; draw(); });
      sh.querySelectorAll('[data-qf]').forEach(x => x.onchange = () => { rows[+x.dataset.qf].every = +x.value; });
      sh.querySelectorAll('[data-qv]').forEach(x => x.onclick = () => { const r = rows[+x.dataset.qv]; r.variable = !r.variable; draw(); });
    };
    sh.querySelectorAll('[data-acc]').forEach(x => x.onclick = () => { account = x.dataset.acc; draw(); });
    $('#qadd').onclick = () => {
      rows.push({ on: true, custom: true, category: S.get('c-otros') ? 'c-otros' : (App.categories()[0] || {}).id, name: '', variable: false, day: 1, every: 1, amount: '' });
      draw();
      const ins = sh.querySelectorAll('[data-qn]'); if (ins.length) ins[ins.length - 1].focus();
    };
    $('#cancel').onclick = App.closeSheet;
    $('#ok').onclick = () => {
      const sel = rows.filter(r => r.on);
      if (!sel.length) { App.toast('No hay ningún recibo marcado'); return; }
      for (const r of sel) {
        const amt = App.num(r.amount) || 0, day = Math.round(App.num(r.day));
        if (!r.name.trim()) { App.toast('Falta el nombre de un recibo'); return; }
        if (!r.variable && !(amt > 0)) { App.toast(`Pon el importe de «${r.name}» o márcalo como variable`); return; }
        if (!(day >= 1 && day <= 28)) { App.toast(`El día de «${r.name}» tiene que ser del 1 al 28`); return; }
        r._amt = amt; r._day = day;
      }
      const cur = App.monthOf(App.today()), now = Date.now();
      S.putMany(sel.map((r, i) => ({ kind: 'bill', data: { id: 'bill' + App.uid(), name: r.name.trim(), emoji: catOf(r.category).emoji, category: r.category, amount: r2(r._amt),
        variable: r.variable, day: r._day, every: r.every || 1, account, active: true, from: cur, order: now + i } })));
      App.closeSheet(); App.toast(`🧾 ${sel.length} recibo${sel.length === 1 ? '' : 's'} creado${sel.length === 1 ? '' : 's'}`);
    };
    draw();
  }
  // Un recibo en un mes concreto: confirmar importe, saltar o deshacer.
  function openBillMonth(b, m) {
    if (!b) return;
    const s = billStatus(b, m);
    const sh = App.sheet(`<div class="row"><div class="emoji" style="font-size:30px">${esc(b.emoji || catOf(b.category).emoji)}</div><div class="grow"><h3 style="margin:0">${esc(b.name)}</h3>
        <div class="muted">${esc(monthName(m))} · día ${+s.date.slice(8)} · ${accName(b.account, b)}</div></div></div>
      ${s.st === 'done' ? `<div class="alert ok" style="margin-top:12px"><div class="emoji">✅</div><div class="grow"><b>Apuntado: ${euros(s.amount)}</b><div class="muted">${b.account === COMMON ? 'En la cuenta común' : 'Como gasto de Split'}</div></div></div>
          <div class="btnrow"><button id="open">✏️ Ver o cambiar</button><button id="undo">↩️ Quitar</button></div>`
        : s.st === 'skip' ? `<div class="note">Este mes no se paga.</div><button class="block" id="unskip">↩️ Volver a ponerlo</button>`
        : `<label>Importe de este mes (€)</label><input id="amt" type="text" inputmode="decimal" autocomplete="off" class="amount-input" value="${s.amount ? String(r2(s.amount)).replace('.', ',') : ''}">
          <div class="btnrow" style="margin-top:10px"><button class="primary" id="ok">✓ Apuntar</button><button id="skip">⏭️ Este mes no</button></div>`}
      <div class="actions"><button id="edit">⚙️ Editar recibo</button><button id="cancel">Cerrar</button></div>`);
    const $ = x => sh.querySelector(x);
    $('#cancel').onclick = App.closeSheet;
    $('#edit').onclick = () => { App.closeSheet(); setTimeout(() => openBill(S.get(b.id)), 200); };
    if ($('#ok')) $('#ok').onclick = () => {
      const v = App.num($('#amt').value);
      if (!(v > 0)) { App.toast('Pon el importe'); return; }
      const rec = makeRecord(b, m, v);
      S.putMany([rec]);
      if (!b.variable && Math.abs(v - (b.amount || 0)) > 0.004) S.put('bill', Object.assign({}, S.get(b.id) || b, { amount: r2(v) }));
      App.closeSheet(); App.toast(`✓ ${b.name}: ${euros(v)} apuntado`);
    };
    if ($('#skip')) $('#skip').onclick = () => { S.put('bill', Object.assign({}, b, { skipped: [...new Set((b.skipped || []).concat(m))] })); App.closeSheet(); App.toast('Este mes no se apunta'); };
    if ($('#unskip')) $('#unskip').onclick = () => {
      const id = billRecId(b, m);
      S.put('bill', Object.assign({}, b, { skipped: (b.skipped || []).filter(x => x !== m) }));
      if (S.has(id) && !S.get(id)) App.toast('Ya se apuntó y se borró: apúntalo de nuevo con «＋»'); else App.toast('Vuelve a estar pendiente');
      App.closeSheet();
    };
    if ($('#open')) $('#open').onclick = () => { App.closeSheet(); setTimeout(() => b.account === COMMON ? openTxn(s.rec) : App.modules.split.openExpense(s.rec), 200); };
    if ($('#undo')) $('#undo').onclick = () => {
      // Se quita el apunte y se marca el mes como saltado (si no, los fijos se volverían a apuntar solos).
      const kind = b.account === COMMON ? 'txn' : 'expense', rec = s.rec;
      S.remove(kind, rec); S.put('bill', Object.assign({}, b, { skipped: [...new Set((b.skipped || []).concat(m))] }));
      App.closeSheet(); App.toast('Quitado de este mes', { undo: () => { S.put(kind, rec); S.put('bill', b); } });
    };
  }
  function openBill(b) {
    const isNew = !b, ps = App.people();
    b = b ? Object.assign({}, b) : { id: 'bill' + App.uid(), name: '', emoji: '🧾', category: 'c-alquiler', amount: '', variable: false, day: 1, account: COMMON, active: true, from: App.monthOf(App.today()), order: Date.now() };
    const months = Array.from({ length: 15 }, (_, k) => addMonths(App.monthOf(App.today()), k - 11));
    if (b.from && !months.includes(b.from)) months.unshift(b.from);
    const sh = App.sheet(`<h3>${isNew ? 'Nuevo recibo' : 'Recibo'}</h3>
      <label>Nombre</label><input id="nm" value="${esc(b.name)}" maxlength="50" autocomplete="off" placeholder="Ej: Alquiler">
      <label>Categoría</label><select id="cat">${App.categories().map(c => `<option value="${c.id}" ${c.id === b.category ? 'selected' : ''}>${esc(c.emoji)} ${esc(c.name)}</option>`).join('')}</select>
      <label>Importe</label><div class="seg"><button data-var="0" class="${b.variable ? '' : 'on'}">Fijo</button><button data-var="1" class="${b.variable ? 'on' : ''}">Variable (luz, agua…)</button></div>
      <div class="row" style="margin-top:8px"><div class="grow"><input id="amt" type="text" inputmode="decimal" autocomplete="off" value="${b.amount ? String(b.amount).replace('.', ',') : ''}" placeholder="€ al mes"></div>
        <div style="width:110px"><input id="day" type="text" inputmode="numeric" autocomplete="off" value="${b.day}" placeholder="Día"></div></div>
      <div class="muted" id="varHint" style="font-size:12px;margin-top:4px"></div>
      <label>Se paga desde</label><div class="seg"><button data-acc="${COMMON}">🏦 Común</button>${ps.map(p => `<button data-acc="${p.id}">${esc(p.name)}</button>`).join('')}</div>
      <div class="muted" style="font-size:12px;margin-top:4px" id="accHint"></div>
      <div id="viaBox"><label>¿Lo cobran de la cuenta de alguien?</label><div class="seg"><button data-via="">No, de la común</button>${ps.map(p => `<button data-via="${p.id}">De ${esc(p.name)}</button>`).join('')}</div>
        <div class="muted" style="font-size:12px;margin-top:4px" id="viaHint"></div></div>
      <label>Cada cuánto se paga</label><select id="every">${FREQS.map(f => `<option value="${f[0]}" ${f[0] === everyOf(b) ? 'selected' : ''}>${f[1]}</option>`).join('')}</select>
      <label id="fromLbl">Empieza</label><select id="from">${months.map(m => `<option value="${m}" ${m === b.from ? 'selected' : ''}>${esc(monthName(m))}</option>`).join('')}</select>
      <label class="row check-line"><input type="checkbox" id="act" ${b.active !== false ? 'checked' : ''}> Activo</label>
      <div class="actions">${isNew ? '' : '<button class="danger" id="del">Eliminar</button>'}<button id="cancel">Cancelar</button><button class="primary" id="ok">Guardar</button></div>`);
    const $ = x => sh.querySelector(x);
    const refresh = () => {
      sh.querySelectorAll('[data-var]').forEach(x => x.classList.toggle('on', !!+x.dataset.var === !!b.variable));
      sh.querySelectorAll('[data-acc]').forEach(x => x.classList.toggle('on', x.dataset.acc === b.account));
      $('#varHint').textContent = b.variable ? 'Importe orientativo: cada mes te pedirá el real (se propone el del mes anterior).' : 'Se apunta solo ese día de cada mes.';
      const ev = +$('#every').value || 1;
      $('#fromLbl').textContent = ev > 1 ? 'Un mes en que se paga (marca el ritmo)' : 'Empieza';
      sh.querySelectorAll('[data-via]').forEach(x => x.classList.toggle('on', x.dataset.via === (b.via || '')));
      $('#viaBox').style.display = b.account === COMMON ? '' : 'none';
      $('#viaHint').textContent = b.via ? `Cuenta como gasto de la casa y, a la vez, como aportación de ${(App.person(b.via) || {}).name} a la común por lo mismo: no cambia el saldo de la común ni crea deuda.` : '';
      $('#accHint').textContent = b.account === COMMON ? 'Sale de la cuenta común: cuenta en el presupuesto, no crea deuda entre vosotros.' : 'Lo paga esa persona: se crea el gasto en Split a medias.';
    };
    sh.querySelectorAll('[data-var]').forEach(x => x.onclick = () => { b.variable = !!+x.dataset.var; refresh(); });
    sh.querySelectorAll('[data-acc]').forEach(x => x.onclick = () => { b.account = x.dataset.acc; if (b.account !== COMMON) b.via = null; refresh(); });
    sh.querySelectorAll('[data-via]').forEach(x => x.onclick = () => { b.via = x.dataset.via || null; refresh(); });
    $('#every').onchange = refresh;
    $('#cancel').onclick = App.closeSheet;
    $('#ok').onclick = () => {
      const amt = App.num($('#amt').value) || 0, day = Math.round(App.num($('#day').value));
      if (!$('#nm').value.trim()) { App.toast('Ponle un nombre'); return; }
      if (!b.variable && !(amt > 0)) { App.toast('Pon el importe'); return; }
      if (!(day >= 1 && day <= 28)) { App.toast('El día tiene que ser del 1 al 28'); return; }
      Object.assign(b, { name: $('#nm').value.trim(), category: $('#cat').value, emoji: catOf($('#cat').value).emoji, amount: r2(amt), day, every: +$('#every').value || 1, from: $('#from').value, active: $('#act').checked });
      const changes = [{ kind: 'bill', data: b }], cur = App.monthOf(App.today());
      let upd = 0;
      const prevDay = (S.get(b.id) || {}).day;
      if (!isNew) recordsOf(S.get(b.id) || b, cur).forEach(r => {
        const patch = { description: b.name, category: b.category };
        if (prevDay !== b.day) patch.date = dayOf(cur, b.day);
        if (!b.variable) patch.amount = b.amount;
        changes.push({ kind: b.account === COMMON || r.bill ? 'txn' : 'expense', data: Object.assign({}, r, patch) }); upd++;
      });
      // Si además tenía una aportación fija, seguramente era para compensar esto: se ofrece quitarla.
      const c = cfg(), fixedV = b.via && (c.contrib || {})[b.via];
      if (fixedV > 0 && (!(S.get(b.id) || {}).via)) {
        App.ask(`${(App.person(b.via) || {}).name} tiene además una aportación fija de ${euros(fixedV)} al mes. Con «${b.name}» ya cuenta como aportación suya. ¿Quitar la aportación fija?`, { ok: 'Quitar', cancel: 'Dejarla' })
          .then(yes => { if (yes) { const ct = Object.assign({}, cfg().contrib); delete ct[b.via]; putCfg({ contrib: ct }); App.toast('Aportación fija quitada'); } });
      }
      S.putMany(changes); App.closeSheet(); App.toast(upd ? 'Recibo guardado · también el apunte de este mes' : 'Recibo guardado');
    };
    if ($('#del')) $('#del').onclick = async () => {
      const cur = App.monthOf(App.today()), live = S.get(b.id) || b;
      const recs = recordsOf(live).filter(r => periodOf(r) >= cur), kind = live.account === COMMON ? 'txn' : 'expense';
      if (!await App.confirmDelete(`¿Eliminar «${b.name}»?${recs.length ? ` También se quita${recs.length === 1 ? '' : 'n'} ${recs.length === 1 ? 'su apunte' : 'sus ' + recs.length + ' apuntes'} de este mes (${euros(recs.reduce((a, r) => a + (r.currency ? expEur(r) : r.amount), 0))}).` : ''} Lo de meses anteriores se queda.`)) return;
      App.closeSheet();
      S.putMany([{ kind: 'bill', data: live, deleted: true }].concat(recs.map(r => ({ kind, data: r, deleted: true }))));
      App.toast('Recibo eliminado', { undo: () => S.putMany([{ kind: 'bill', data: live }].concat(recs.map(r => ({ kind, data: r })))) });
    };
    refresh();
  }

  // ---------- Vista: Año ----------
  function renderYear() {
    const view = App.view, y = bYear, c = cfg();
    const budget = r2(Object.values(c.budget).reduce((a, x) => a + (x > 0 ? x : 0), 0));
    const months = Array.from({ length: 12 }, (_, i) => `${y}-${String(i + 1).padStart(2, '0')}`);
    const data = months.map(m => { const sp = spentByCat(m); return { m, sp, tot: r2(Object.values(sp).reduce((a, x) => a + x, 0)) }; });
    const max = Math.max(budget, ...data.map(d => d.tot), 1), yearTot = r2(data.reduce((a, d) => a + d.tot, 0));
    const byCat = {}; data.forEach(d => Object.entries(d.sp).forEach(([k, v]) => { byCat[k] = r2((byCat[k] || 0) + v); }));
    const fixed = new Set(bills().map(b => b.category));
    const fixedT = r2(Object.entries(byCat).filter(([k]) => fixed.has(k)).reduce((a, [, v]) => a + v, 0));
    const withData = data.filter(d => d.tot > 0).length || 1;
    let h = `<div class="weeknav"><button class="icon" data-yn="-1">‹</button><div class="grow center"><b>${y}</b><div class="muted">${euros(yearTot)} · media ${euros(yearTot / withData)}/mes</div></div><button class="icon" data-yn="1">›</button></div>
      <div class="card"><div class="ychart">${data.map(d => `<div class="ycol tap" data-ym="${d.m}"><div class="ybar"><span class="${budget && d.tot > budget ? 'over' : ''}" style="height:${d.tot / max * 100}%"></span>${budget ? `<b style="bottom:${budget / max * 100}%"></b>` : ''}</div><em>${shortMonth(d.m)[0].toUpperCase()}</em></div>`).join('')}</div>
        ${budget ? `<div class="muted center" style="font-size:12px">— presupuesto ${euros(budget)}/mes</div>` : ''}</div>
      <h2>En qué se va</h2><div class="card list">${Object.keys(byCat).sort((a, b) => byCat[b] - byCat[a]).map(k => `<div class="item tap" data-go="y:${y}|c:${k}"><div class="emoji">${esc(catOf(k).emoji)}</div>
        <div class="grow"><div class="row"><span class="grow ellipsis">${esc(catOf(k).name)}${fixed.has(k) ? ' <span class="pill zero">recibo</span>' : ''}</span><b>${euros(byCat[k])}</b></div>
        <div class="bar"><span style="width:${byCat[k] / (yearTot || 1) * 100}%"></span></div></div></div>`).join('') || '<div class="muted" style="padding:8px">Nada este año.</div>'}</div>
      ${yearTot ? `<div class="muted center" style="margin:8px 0">Fijo (recibos) ${euros(fixedT)} · variable ${euros(yearTot - fixedT)}</div>` : ''}
      <button class="block" id="csv">⬇️ Exportar ${y} (CSV para Excel)</button>`;
    view.innerHTML = h;
    view.querySelectorAll('[data-yn]').forEach(b => b.onclick = () => { bYear = String(+bYear + +b.dataset.yn); App.render(); });
    view.querySelectorAll('[data-ym]').forEach(b => b.onclick = () => { bMonth = b.dataset.ym; App.go('budget', 'month'); });
    view.querySelector('#csv').onclick = () => exportCsv(y);
    view.querySelectorAll('[data-go]').forEach(el => el.onclick = () => drill('home', el.dataset.go));
    App.fabAction = () => openNewMove();
  }
  function exportCsv(y) {
    const q = v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const rows = [['Fecha', 'Origen', 'Categoría', 'Descripción', 'Pagado por', 'Importe (€)']];
    for (let i = 1; i <= 12; i++) monthMoves(`${y}-${String(i).padStart(2, '0')}`).slice().reverse().forEach(x =>
      rows.push([x.date, x.src === 'common' ? 'Cuenta común' : 'Split', catOf(x.category).name, x.desc || '', x.who === COMMON ? 'Cuenta común' : (App.person(x.who) || {}).name || '', String(x.amount).replace('.', ',')]));
    txns().filter(t => t.type === 'in' && t.date.slice(0, 4) === y).forEach(t => rows.push([t.date, 'Cuenta común', 'Aportación', t.description || '', (App.person(t.person) || {}).name || '', String(-t.amount).replace('.', ',')]));
    const blob = new Blob(['﻿' + rows.map(r => r.map(q).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `cuentas-${y}.csv`; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // ---------- Gráficas ----------
  // Dos series fijas en todas las gráficas: entradas = azul, gastos = naranja (paleta validada, orden fijo).
  const VZ = { inc: 'var(--vzi)', out: 'var(--vzo)', one: 'var(--vzi)', grid: 'var(--line)', ink: 'var(--muted)' };
  const kfmt = v => Math.abs(v) >= 1000 ? (v / 1000).toLocaleString('es-ES', { maximumFractionDigits: 1 }) + 'k' : String(Math.round(v));
  const niceMax = v => { if (v <= 0) return 10; const p = Math.pow(10, Math.floor(Math.log10(v))), n = v / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p; };
  // Barras agrupadas por mes. series: [{ name, color, values[] }]. Cada barra lleva data-tip (se muestra al tocar).
  function barsSvg(labels, series, tips, gos) {
    const W = 340, H = 170, L = 30, B = 20, T = 8, w = W - L - 4, h = H - B - T;
    const max = niceMax(Math.max(1, ...series.flatMap(s => s.values.map(v => Math.max(0, v)))));
    const gw = w / labels.length, bw = Math.max(3, Math.min(18, (gw - 6) / series.length - 2));
    let g = '';
    [0, 0.5, 1].forEach(f => { const y = T + h - f * h; g += `<line x1="${L}" x2="${W - 4}" y1="${y}" y2="${y}" style="stroke:${VZ.grid}" stroke-width="1"/><text x="${L - 4}" y="${y + 3}" text-anchor="end">${kfmt(max * f)}</text>`; });
    labels.forEach((lb, i) => {
      const cx = L + gw * i + gw / 2, x0 = cx - (series.length * (bw + 2) - 2) / 2;
      series.forEach((s, k) => {
        const v = Math.max(0, s.values[i] || 0), bh = v / max * h, x = x0 + k * (bw + 2), y = T + h - bh;
        if (bh > 0) g += `<path d="M${x},${T + h}V${y + Math.min(4, bh)}q0,-${Math.min(4, bh)} ${Math.min(4, bh)},-${Math.min(4, bh)}h${bw - 2 * Math.min(4, bh)}q${Math.min(4, bh)},0 ${Math.min(4, bh)},${Math.min(4, bh)}V${T + h}z" style="fill:${s.color}"/>`;
      });
      g += `<rect x="${L + gw * i}" y="${T}" width="${gw}" height="${h + B}" fill="transparent" data-tip="${esc(tips[i])}"${gos && gos[i] ? ` data-go="${esc(gos[i])}"` : ''} class="vzhit"/>`;
      g += `<text x="${cx}" y="${H - 5}" text-anchor="middle">${esc(lb)}</text>`;
    });
    return `<svg viewBox="0 0 ${W} ${H}" class="vz" role="img">${g}</svg>`;
  }
  // Línea (saldo de la común por días).
  function lineSvg(pts, tipOf, goOf) {
    const W = 340, H = 150, L = 34, B = 20, T = 8, w = W - L - 6, h = H - B - T;
    if (pts.length < 2) return '<div class="muted" style="padding:8px">Aún no hay datos suficientes.</div>';
    const ys = pts.map(p => p.y), lo = Math.min(0, ...ys), hi = niceMax(Math.max(...ys, 1));
    const X = i => L + i / (pts.length - 1) * w, Y = v => T + h - (v - lo) / (hi - lo || 1) * h;
    let g = '';
    [lo, (lo + hi) / 2, hi].forEach(v => { g += `<line x1="${L}" x2="${W - 6}" y1="${Y(v)}" y2="${Y(v)}" style="stroke:${VZ.grid}"/><text x="${L - 4}" y="${Y(v) + 3}" text-anchor="end">${kfmt(v)}</text>`; });
    if (lo < 0) g += `<line x1="${L}" x2="${W - 6}" y1="${Y(0)}" y2="${Y(0)}" style="stroke:${VZ.ink}" stroke-dasharray="3 3"/>`;
    g += `<path d="${pts.map((p, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ',' + Y(p.y).toFixed(1)).join('')}" fill="none" style="stroke:${VZ.one}" stroke-width="2" stroke-linejoin="round"/>`;
    const step = Math.max(1, Math.ceil(pts.length / 5));
    pts.forEach((p, i) => { if (i % step === 0 || i === pts.length - 1) g += `<text x="${X(i)}" y="${H - 5}" text-anchor="${i === pts.length - 1 ? 'end' : i === 0 ? 'start' : 'middle'}">${esc(+p.x.slice(8) + ' ' + shortMonth(p.x.slice(0, 7)))}</text>`; });
    const last = pts[pts.length - 1];
    g += `<circle cx="${X(pts.length - 1)}" cy="${Y(last.y)}" r="4" style="fill:${VZ.one};stroke:var(--card)" stroke-width="2"/>`;
    const sw = w / pts.length;
    pts.forEach((p, i) => { g += `<rect x="${X(i) - sw / 2}" y="${T}" width="${sw}" height="${h}" fill="transparent" class="vzhit" data-tip="${esc(tipOf(p))}"${goOf ? ` data-go="${esc(goOf(p))}"` : ''} data-cx="${X(i)}"/>`; });
    g += `<line class="vzcross" x1="0" x2="0" y1="${T}" y2="${T + h}" style="stroke:${VZ.ink};display:none" stroke-width="1"/>`;
    return `<svg viewBox="0 0 ${W} ${H}" class="vz" role="img">${g}</svg>`;
  }
  // Supercategoría de un movimiento: en Split, el grupo elegido al apuntar; si no, el de su categoría.
  const gOf = x => x.grp !== undefined ? x.grp : (x.src === 'split' ? ((x.raw || x.ref || {}).group || null) : ((S.get(x.category) || {}).group || null));
  const GCOLS = ['var(--vzi)', 'var(--vzo)', 'var(--vz3)', 'var(--vz4)', 'var(--vz5)', 'var(--vz6)'];
  const supers = () => App.groups().filter(g => !g.archived || g.archived === 'false');
  const gColor = id => { if (!id) return 'var(--muted)'; const i = App.groups().findIndex(g => g.id === id); return GCOLS[i % GCOLS.length] || 'var(--muted)'; };
  const gInfo = id => id ? (S.get(id) ? { emoji: S.get(id).emoji, name: S.get(id).name } : { emoji: '📦', name: '¿?' }) : { emoji: '📦', name: 'Otros' };
  function stackSvg(labels, series, tips, gos) {
    const W = 340, H = 170, L = 30, B = 20, T = 8, w = W - L - 4, h = H - B - T;
    const tots = labels.map((_, i) => series.reduce((a, s) => a + Math.max(0, s.values[i] || 0), 0));
    const max = niceMax(Math.max(1, ...tots)), gw = w / labels.length, bw = Math.max(6, Math.min(26, gw - 8));
    let g = '';
    [0, 0.5, 1].forEach(f => { const y = T + h - f * h; g += `<line x1="${L}" x2="${W - 4}" y1="${y}" y2="${y}" style="stroke:var(--line)" stroke-width="1"/><text x="${L - 4}" y="${y + 3}" text-anchor="end">${kfmt(max * f)}</text>`; });
    labels.forEach((lb, i) => {
      const x = L + gw * i + (gw - bw) / 2; let y = T + h;
      series.forEach(s => { const v = Math.max(0, s.values[i] || 0), bh = v / max * h; if (bh <= 0) return; y -= bh; g += `<rect x="${x}" y="${y}" width="${bw}" height="${Math.max(0.5, bh - 2)}" rx="2" style="fill:${s.color}"/>`; });
      g += `<rect x="${L + gw * i}" y="${T}" width="${gw}" height="${h + B}" fill="transparent" class="vzhit" data-tip="${esc(tips[i])}"${gos && gos[i] ? ` data-go="${esc(gos[i])}"` : ''}/>`;
      g += `<text x="${L + gw * i + gw / 2}" y="${H - 5}" text-anchor="middle">${esc(lb)}</text>`;
    });
    return `<svg viewBox="0 0 ${W} ${H}" class="vz" role="img">${g}</svg>`;
  }
  // Barra repartida por supercategoría + filas (gastado / presupuesto) que llevan a su lista.
  function groupRows(list, goPrefix, budgets) {
    const by = {}; list.filter(x => x.type === 'out').forEach(x => { const k = gOf(x) || '__none'; by[k] = r2((by[k] || 0) + x.amount); });
    const keys = supers().map(g => g.id).filter(k => by[k] || (budgets || {})[k] > 0).concat(by.__none ? ['__none'] : []);
    const tot = r2(keys.reduce((a, k) => a + Math.max(0, by[k] || 0), 0));
    if (!keys.length) return '';
    return `<div class="stack">${keys.filter(k => by[k] > 0).map(k => `<i style="flex:${by[k]};background:${gColor(k === '__none' ? null : k)}"></i>`).join('')}</div>
      ${keys.map(k => { const gi = gInfo(k === '__none' ? null : k), sp = by[k] || 0, bd = (budgets || {})[k] || 0;
        return `<div class="tap" data-go="${goPrefix}g:${k}" style="padding:5px 0"><div class="row" style="font-size:14px"><span class="sw" style="background:${gColor(k === '__none' ? null : k)}"></span><span class="grow">${esc(gi.emoji)} ${esc(gi.name)}</span>
          <b class="${bd && sp > bd ? 'neg' : ''}">${euros(sp)}</b>${bd ? ` <span class="muted">/ ${euros(bd)}</span>` : ` <span class="muted" style="width:3em;text-align:right">${Math.round(sp / (tot || 1) * 100)}%</span>`}</div>${bd ? bar(sp, 0, bd) : ''}</div>`; }).join('')}`;
  }
  const legend = items => `<div class="vzleg">${items.map(([n, c]) => `<span><i style="background:${c}"></i>${esc(n)}</span>`).join('')}</div>`;
  // Tocar (o pasar el ratón) sobre una barra/punto muestra su dato debajo de la gráfica.
  function bindTips(root, onGo) {
    root.querySelectorAll('.vzbox').forEach(box => {
      const tip = box.querySelector('.vztip'), cross = box.querySelector('.vzcross'), def = tip ? tip.innerHTML : '';
      const show = el => {
        box.querySelectorAll('.vzhit.on').forEach(x => x.classList.remove('on')); el.classList.add('on');
        if (tip) tip.innerHTML = esc(el.dataset.tip) + (el.dataset.go && onGo ? ' <span class="golink">Ver →</span>' : '');
        if (cross && el.dataset.cx) { cross.setAttribute('x1', el.dataset.cx); cross.setAttribute('x2', el.dataset.cx); cross.style.display = 'inline'; }
      };
      const hitAt = (x, y) => { const el = document.elementFromPoint(x, y); return el && el.classList && el.classList.contains('vzhit') && box.contains(el) ? el : null; };
      let st = null;
      box.querySelectorAll('svg').forEach(svg => {
        svg.addEventListener('pointerdown', e => { st = { x: e.clientX, y: e.clientY, moved: false }; const el = hitAt(e.clientX, e.clientY); if (el) show(el); });
        svg.addEventListener('pointermove', e => { if (st && Math.hypot(e.clientX - st.x, e.clientY - st.y) > 8) st.moved = true; const el = hitAt(e.clientX, e.clientY); if (el) show(el); });
        svg.addEventListener('pointerup', e => { const el = hitAt(e.clientX, e.clientY); if (st && !st.moved && el && el.dataset.go && onGo) onGo(el.dataset.go); st = null; });
        svg.addEventListener('pointercancel', () => { st = null; });
      });
      if (tip) tip.addEventListener('click', () => { const on = box.querySelector('.vzhit.on'); if (on && on.dataset.go && onGo) onGo(on.dataset.go); });
      box.addEventListener('pointerleave', ev => { if (ev.pointerType === 'mouse' && tip) { tip.innerHTML = def; if (cross) cross.style.display = 'none'; box.querySelectorAll('.vzhit.on').forEach(x => x.classList.remove('on')); } });
    });
    if (onGo) root.querySelectorAll('[data-go]:not(.vzhit)').forEach(el => el.onclick = () => onGo(el.dataset.go));
  }
  function renderCharts() {
    const view = App.view, scope = 'home', F = fState(scope), all = scopeMovs(scope), R = fRange(F, all), list = fApply(all, F, R), ps = App.people(), lbl = R.ms.map(shortMonth), c = cfg();
    const sumM = (mm, f) => r2(list.filter(x => App.monthOf(x.date) === mm && f(x)).reduce((a, x) => a + x.amount, 0));
    const out = R.ms.map(mm => sumM(mm, x => x.type === 'out')), inc = R.ms.map(mm => sumM(mm, x => x.type === 'in'));
    const totOut = r2(out.reduce((a, x) => a + x, 0)), totIn = r2(inc.reduce((a, x) => a + x, 0)), withData = out.filter(x => x > 0).length || 1;
    let h = filterBar(scope);
    h += `<div class="card"><div class="row" style="text-align:center"><div class="grow tap" data-go="dir:out"><div class="muted">Gastado</div><b style="font-size:18px">${euros(totOut)}</b></div>
      <div class="grow"><div class="muted">Media al mes</div><b style="font-size:18px">${euros(totOut / withData)}</b></div>
      <div class="grow tap" data-go="dir:in"><div class="muted">Entró en la común</div><b style="font-size:18px">${euros(totIn)}</b></div></div></div>`;
    h += analysisHtml(list, R.ms, { inName: 'Entradas', outName: 'Gastos', budget: c.budget || {}, gbudget: c.gbudget || {}, balTitle: 'Saldo de la cuenta común', balPts: commonBalPts(R.from).filter(p => p.x <= R.to) });
    const outC = R.ms.map(mm => sumM(mm, x => x.type === 'out' && x.src === 'common')), outS = R.ms.map(mm => sumM(mm, x => x.src === 'split'));
    h += `<div class="card vzbox"><b>Desde dónde se paga</b>${legend([['Cuenta común', VZ.inc], ['Split (lo paga uno)', VZ.out]])}
      ${barsSvg(lbl, [{ name: 'Común', color: VZ.inc, values: outC }, { name: 'Split', color: VZ.out, values: outS }], R.ms.map((m, i) => `${monthName(m)}: ${euros(outC[i])} desde la común · ${euros(outS[i])} en Split`), R.ms.map(m => `m:${m}|dir:out`))}
      <div class="vztip muted">Pasa el dedo para ver cada mes · toca para ver sus gastos</div></div>`;
    const per = ps.map(p => R.ms.map(mm => sumM(mm, x => x.type === 'in' && x.who === p.id)));
    if (per.some(v => v.some(x => x))) h += `<div class="card vzbox"><b>Quién mete dinero en la común</b>${legend(ps.map((p, i) => [p.name, i ? VZ.out : VZ.inc]))}
      ${barsSvg(lbl, ps.map((p, i) => ({ name: p.name, color: i ? VZ.out : VZ.inc, values: per[i] })), R.ms.map((m, i) => `${monthName(m)}: ` + ps.map((p, k) => `${p.name} ${euros(per[k][i])}`).join(' · ')), R.ms.map(m => `m:${m}|dir:in`))}
      <div class="vztip muted">Incluye lo que se paga desde la cuenta de cada uno (el alquiler)</div></div>`;
    h += `<details class="card"><summary><b>Ver los números</b></summary><table class="vztab"><tr><th>Mes</th><th>Entradas</th><th>Gastos</th><th>Diferencia</th></tr>
      ${R.ms.map((m, i) => `<tr class="tap" data-go="m:${m}"><td>${esc(monthName(m))}</td><td>${euros(inc[i])}</td><td>${euros(out[i])}</td><td class="${inc[i] - out[i] < 0 ? 'neg' : 'pos'}">${euros(inc[i] - out[i])}</td></tr>`).join('')}</table></details>`;
    view.innerHTML = h;
    bindFilterBar(view, scope);
    bindTips(view, go => drill(scope, go));
    App.fabAction = () => openNewMove();
  }

  App.modules.budget = { render: sub => (sub === 'bills' ? renderBills() : sub === 'year' ? renderYear() : sub === 'charts' ? renderCharts() : sub === 'moves' ? renderHomeMoves() : renderMonth()) };
  function renderHomeMoves() { App.view.innerHTML = movesTab('home'); bindMoves(App.view, 'home'); App.fabAction = () => openNewMove(); }

  // ---------- Análisis compartido (personal y cuenta común) ----------
  // all: [{ id, date, amount, type: 'in'|'out'|'home', category, desc, bal?, bo? }]
  const anaPct = (a, b) => b ? Math.round(a / b * 100) : 0;
  const title = k => k.toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase());
  function anaTools(all) {
    const inMonth = mm => all.filter(x => App.monthOf(x.date) === mm);
    const sumOut = list => r2(list.filter(x => x.type === 'out').reduce((a, x) => a + x.amount, 0));
    const sumIn = list => r2(list.filter(x => x.type === 'in').reduce((a, x) => a + x.amount, 0));
    const catsOf = list => { const o = {}; list.filter(x => x.type === 'out').forEach(x => { o[x.category] = r2((o[x.category] || 0) + x.amount); }); return o; };
    return { inMonth, sumOut, sumIn, catsOf };
  }
  function hbarsHtml(rows, max) {
    return `<div class="hbars">${rows.map(r => `<div class="hbar${r.go ? ' tap' : ''}"${r.go ? ` data-go="${esc(r.go)}"` : ''}><span class="hl">${esc(r.label)}</span><span class="ht"><i style="width:${Math.max(1, r.v / (max || 1) * 100)}%"></i></span><b>${euros(r.v)}</b><em>${esc(r.note || '')}</em></div>`).join('')}</div>`;
  }
  // Ritmo del mes (acumulado día a día vs mes anterior y media) y categorías del mes vs media.
  function pulseHtml(all, m, W) {
    const { inMonth, sumOut, catsOf } = anaTools(all), movs = inMonth(m);
    const BIG = W.big || 500, bigs = movs.filter(x => x.type === 'out' && x.amount > BIG);
    const days = daysInMonth(m), today = App.today(), isCur = m === App.monthOf(today), upto = isCur ? +today.slice(8) : days;
    const cum = mm => { const d = {}; inMonth(mm).filter(x => x.type === 'out' && x.amount <= BIG).forEach(x => { const k = +x.date.slice(8); d[k] = (d[k] || 0) + x.amount; }); let s = 0; return Array.from({ length: 31 }, (_, i) => (s = r2(s + (d[i + 1] || 0)))); };
    const prev = addMonths(m, -1), cNow = cum(m), cPrev = cum(prev);
    const past = [1, 2, 3].map(k => addMonths(m, -k)).filter(mm => inMonth(mm).length);
    const cAvg = Array.from({ length: 31 }, (_, i) => past.length ? r2(past.reduce((a, mm) => a + cum(mm)[i], 0) / past.length) : null);
    let h = '';
    if (cNow[days - 1] || cPrev[30] || past.length) {
      const avgEnd = past.length ? r2(past.reduce((a, mm) => a + sumOut(inMonth(mm).filter(x => x.amount <= BIG)), 0) / past.length) : 0;
      const proj = isCur && past.length ? r2(cNow[upto - 1] + Math.max(0, avgEnd - cAvg[upto - 1])) : null;
      const ser = [{ color: 'var(--vzi)', values: cNow.slice(0, days).map((v, i) => i < upto ? v : null) }, { color: 'var(--vzo)', values: cPrev.slice(0, days) }];
      if (past.length) ser.push({ color: 'var(--muted)', dash: true, values: cAvg.slice(0, days) });
      h += `<div class="card vzbox"><b>Ritmo del mes</b><div class="muted" style="font-size:12px">Gasto del día a día acumulado (sin pagos de más de ${BIG} €${bigs.length ? `: este mes ${bigs.length}, ${euros(sumOut(bigs))}` : ''})</div>${legend([['Este mes', 'var(--vzi)'], ['Mes anterior', 'var(--vzo)']].concat(past.length ? [['Media', 'var(--muted)']] : []))}
        ${mlineSvg(days, ser, Array.from({ length: days }, (_, i) => `Día ${i + 1}: ${i < upto ? `iba en ${euros(cNow[i])}` : 'aún no'} · mes anterior ${euros(cPrev[i])}${past.length ? ` · media ${euros(cAvg[i])}` : ''}`), Array.from({ length: days }, () => `m:${m}|dir:out`))}
        <div class="vztip muted">${proj != null ? `Al ritmo de la media, el mes acabará en unos <b>${euros(proj)}</b> (media: ${euros(avgEnd)})` : `Mes anterior: ${euros(cPrev[30])}`}</div></div>`;
    }
    if (movs.some(x => x.type === 'out')) h += `<div class="card"><b>Por supercategoría</b>${groupRows(movs, `m:${m}|`, W.gbudget)}</div>`;
    const bc = catsOf(movs), avgC = {};
    past.forEach(mm => Object.entries(catsOf(inMonth(mm))).forEach(([k, v]) => { avgC[k] = (avgC[k] || 0) + v / past.length; }));
    const top = Object.keys(bc).filter(k => bc[k] > 0).sort((a, b) => bc[b] - bc[a]).slice(0, 6);
    if (top.length) h += `<div class="card"><b>${esc(W.title || 'En qué se va este mes')}</b>${hbarsHtml(top.map(k => ({ k, go: `m:${m}|c:${k}`, label: `${catOf(k).emoji} ${catOf(k).name}`, v: bc[k],
      note: avgC[k] ? (bc[k] > avgC[k] * 1.1 ? `↑${anaPct(bc[k] - avgC[k], avgC[k])}%` : bc[k] < avgC[k] * 0.9 ? `↓${anaPct(avgC[k] - bc[k], avgC[k])}%` : '≈') : 'nuevo' })), bc[top[0]])}
      <div class="muted" style="font-size:12px;margin-top:4px">↑↓ comparado con la media de los ${past.length || 0} meses anteriores</div></div>`;
    return h;
  }
  // Gráficas del periodo: entradas/salidas, saldo, categorías (con evolución), días, comercios, fijos y gasto pequeño.
  // W: { inName, outName, sel, attr, budget, balPts }
  function analysisHtml(all, ms, W) {
    const { inMonth, sumOut, sumIn, catsOf } = anaTools(all), cur = App.monthOf(App.today()), lbl = ms.map(shortMonth);
    const pin = ms.map(mm => sumIn(inMonth(mm))), pout = ms.map(mm => sumOut(inMonth(mm)));
    const per = all.filter(x => x.date >= ms[0] + '-01');
    const okPct = (a, b) => b && Math.abs(anaPct(a, b)) <= 200;
    let h = `<div class="card vzbox"><b>${esc(W.inName)} y ${esc(W.outName.toLowerCase())}</b>${legend([[W.inName, VZ.inc], [W.outName, VZ.out]])}
      ${barsSvg(lbl, [{ name: W.inName, color: VZ.inc, values: pin }, { name: W.outName, color: VZ.out, values: pout }], ms.map((mm, i) => `${monthName(mm)}: ${W.inName.toLowerCase()} ${euros(pin[i])} · ${W.outName.toLowerCase()} ${euros(pout[i])} · ${pin[i] - pout[i] >= 0 ? 'sobran' : 'faltan'} ${euros(Math.abs(pin[i] - pout[i]))}${okPct(pin[i] - pout[i], pin[i]) ? ` (${anaPct(pin[i] - pout[i], pin[i])}%)` : ''}`), ms.map(mm => 'm:' + mm))}
      <div class="vztip muted">Pasa el dedo para ver cada mes · toca para ver sus movimientos</div>
      <div class="savrow">${ms.map((mm, i) => { const s = r2(pin[i] - pout[i]); return `<div class="tap" data-go="m:${mm}"><em>${esc(lbl[i])}</em><b class="${s < 0 ? 'neg' : 'pos'}">${kfmt(s)}</b><span>${okPct(s, pin[i]) ? anaPct(s, pin[i]) + '%' : '—'}</span></div>`; }).join('')}</div>
      <div class="muted" style="font-size:12px">${esc(W.saveText || 'Lo que sobra (o falta) cada mes, en € y % de lo que entra')}</div></div>`;
    // Supercategorías
    const outs = per.filter(x => x.type === 'out');
    if (outs.length) {
      const gk = supers().map(g => g.id).filter(id => outs.some(x => gOf(x) === id)).concat(outs.some(x => !gOf(x)) ? ['__none'] : []);
      const ser = gk.map(k => ({ name: gInfo(k === '__none' ? null : k).name, color: gColor(k === '__none' ? null : k), values: ms.map(mm => r2(outs.filter(x => (gOf(x) || '__none') === k && App.monthOf(x.date) === mm).reduce((a, x) => a + x.amount, 0))) }));
      h += `<div class="card vzbox"><b>Por supercategoría</b><div class="muted" style="font-size:12px">Toca una para ver sus gastos</div>${groupRows(outs, '', W.gbudget ? Object.fromEntries(Object.entries(W.gbudget).map(([k, v]) => [k, v * ms.length])) : null)}
        ${ms.length > 1 ? `${legend(ser.map(x => [x.name, x.color]))}${stackSvg(lbl, ser, ms.map((mm, i) => `${monthName(mm)}: ` + ser.map(x => `${x.name} ${euros(x.values[i])}`).join(' · ')), ms.map(mm => 'm:' + mm))}
        <div class="vztip muted">Pasa el dedo para ver cada mes · toca para ver sus gastos</div>` : ''}</div>`;
    }
    // Saldo
    const pts = W.balPts || [];
    if (pts.length > 1) {
      const lo = pts.reduce((a, p) => !a || p.y < a.y ? p : a, null), hi = pts.reduce((a, p) => !a || p.y > a.y ? p : a, null);
      h += `<div class="card vzbox"><b>${esc(W.balTitle || 'Saldo')}</b>${lineSvg(pts, p => `${App.fmtDate(p.x)}: ${euros(p.y)}`, p => 'm:' + p.x.slice(0, 7))}
        <div class="vztip muted">Último: ${euros(pts[pts.length - 1].y)} · más bajo ${euros(lo.y)} (${esc(App.fmtDate(lo.x))}) · más alto ${euros(hi.y)}</div></div>`;
    } else if (W.balEmpty) h += `<div class="card"><b>${esc(W.balTitle || 'Saldo')}</b><div class="muted">${esc(W.balEmpty)}</div></div>`;
    // Por categoría, con su evolución
    const bc = catsOf(per), cats = Object.keys(bc).filter(k => bc[k] > 0).sort((a, b) => bc[b] - bc[a]), totP = r2(Object.values(bc).reduce((a, x) => a + Math.max(0, x), 0));
    h += `<div class="card"><b>Por categoría</b><div class="muted" style="font-size:12px">Toca una para ver sus movimientos y su evolución</div>
      ${hbarsHtml(cats.slice(0, 12).map(k => ({ k, go: 'c:' + k, label: `${catOf(k).emoji} ${catOf(k).name}`, v: bc[k], note: anaPct(bc[k], totP) + '%' })), bc[cats[0]])}
      ${cats.length > 12 ? `<div class="muted" style="font-size:12px;margin-top:4px">y ${cats.length - 12} categorías más (en Movimientos → Filtros)</div>` : ''}</div>`;
    // Entradas por categoría
    const bi = {}; per.filter(x => x.type === 'in').forEach(x => { const k = x.category || '__none'; bi[k] = r2((bi[k] || 0) + x.amount); });
    const icats = Object.keys(bi).sort((a, b) => bi[b] - bi[a]), totI = r2(Object.values(bi).reduce((a, x) => a + x, 0));
    if (icats.length) h += `<div class="card"><b>${esc(W.inName)} por tipo</b><div class="muted" style="font-size:12px">Toca uno para ver sus movimientos</div>
      ${hbarsHtml(icats.map(k => ({ k, go: k === '__none' ? 'dir:in' : `c:${k}|dir:in`, label: k === '__none' ? '❓ Sin tipo' : `${catOf(k).emoji} ${catOf(k).name}`, v: bi[k], note: anaPct(bi[k], totI) + '%' })), bi[icats[0]])}</div>`;
    // Día de la semana
    const wd = [0, 0, 0, 0, 0, 0, 0], wn = ['L', 'M', 'X', 'J', 'V', 'S', 'D'], wl = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
    per.filter(x => x.type === 'out' && x.amount <= 500).forEach(x => { wd[(new Date(x.date + 'T12:00:00').getDay() + 6) % 7] += x.amount; });
    const weeks = Math.max(1, Math.round((Date.parse(App.today()) - Date.parse(per.reduce((a, x) => x.date < a ? x.date : a, App.today()))) / 6048e5));
    const wavg = wd.map(v => r2(v / weeks)), wmax = wavg.indexOf(Math.max(...wavg));
    h += `<div class="card vzbox"><b>Qué días se gasta más</b><div class="muted" style="font-size:12px">Media por día de la semana, sin pagos de más de 500 €</div>${barsSvg(wn, [{ name: 'Gasto', color: VZ.inc, values: wavg }], wl.map((d, i) => `Los ${d}, de media ${euros(wavg[i])}`), wl.map((d, i) => `w:${i}|dir:out`))}
      <div class="vztip muted">El día que más: ${wl[wmax]} (${euros(wavg[wmax])} de media)</div></div>`;
    // Comercios
    const shops = {}; per.filter(x => x.type === 'out' && x.amount > 0).forEach(x => { const k = merchantKey(x.desc) || (x.desc || '').toUpperCase().slice(0, 20) || '—'; const s = shops[k] = shops[k] || { k, v: 0, n: 0, cat: x.category }; s.v = r2(s.v + x.amount); s.n++; });
    const topS = Object.values(shops).sort((a, b) => b.v - a.v).slice(0, 10);
    if (topS.length) h += `<div class="card"><b>Dónde más se gasta</b>${hbarsHtml(topS.map(s => ({ k: s.k, go: 'k:' + s.k, label: `${catOf(s.cat).emoji} ${title(s.k)}`, v: s.v, note: `${s.n}×` })), topS[0].v)}
      <div class="muted" style="font-size:12px;margin-top:4px">× = número de pagos</div></div>`;
    // Lo que se repite cada mes
    const last3 = [1, 2, 3].map(k => addMonths(cur, -k)), rec = {};
    all.filter(x => x.type === 'out' && x.amount > 0 && last3.includes(App.monthOf(x.date))).forEach(x => { const k = merchantKey(x.desc); if (!k) return; (rec[k] = rec[k] || []).push(x); });
    const fixed = Object.entries(rec).map(([k, l]) => { const mset = new Set(l.map(x => App.monthOf(x.date))), avg = l.reduce((a, x) => a + x.amount, 0) / l.length, spread = Math.max(...l.map(x => Math.abs(x.amount - avg))) / (avg || 1);
      return mset.size >= 2 && l.length <= mset.size + 1 && spread < 0.2 ? { k, v: r2(l.reduce((a, x) => a + x.amount, 0) / mset.size), cat: l[0].category } : null; }).filter(Boolean).sort((a, b) => b.v - a.v);
    const fixT = r2(fixed.reduce((a, f) => a + f.v, 0)), avgOut = r2(last3.reduce((a, mm) => a + sumOut(inMonth(mm)), 0) / 3);
    if (fixed.length) h += `<div class="card"><div class="row"><b class="grow">Lo que se repite cada mes</b><b>${euros(fixT)}</b></div>
      <div class="muted" style="font-size:12px">Recibos y suscripciones detectados (mismo sitio y precio parecido varios meses)${avgOut ? ` · ${anaPct(fixT, avgOut)}% del gasto` : ''}</div>
      ${hbarsHtml(fixed.slice(0, 12).map(f => ({ k: f.k, go: 'k:' + f.k, label: `${catOf(f.cat).emoji} ${title(f.k)}`, v: f.v, note: '/mes' })), fixed[0].v)}</div>`;
    // Gasto pequeño
    const small = per.filter(x => x.type === 'out' && x.amount > 0 && x.amount < 10), smallT = r2(small.reduce((a, x) => a + x.amount, 0));
    if (small.length) {
      const sc = {}; small.forEach(x => { sc[x.category] = r2((sc[x.category] || 0) + x.amount); });
      const nM = ms.filter(mm => inMonth(mm).length).length || 1;
      h += `<div class="card"><div class="row"><b class="grow">Gasto pequeño (menos de 10 €)</b><b>${euros(smallT / nM)}/mes</b></div>
        <div class="muted" style="font-size:12px">${small.length} pagos en ${nM} mes${nM === 1 ? '' : 'es'} · media ${euros(smallT / small.length)} cada uno · ${anaPct(smallT, totP)}% del gasto</div>
        ${hbarsHtml(Object.keys(sc).sort((a, b) => sc[b] - sc[a]).slice(0, 5).map(k => ({ k, go: `c:${k}|max:10`, label: `${catOf(k).emoji} ${catOf(k).name}`, v: r2(sc[k] / nM), note: '/mes' })), Math.max(...Object.values(sc)) / nM)}</div>`;
    }
    return h;
  }
  // ---------- Filtros y detalle (casa, común y personal) ----------
  // Un estado de filtros por ámbito, compartido entre Gráficas y Movimientos.
  // period: 'm' (un mes) | '3' | '6' | '12' | 'y' (este año) | 'all' | 'custom'
  const FX = {};
  const fNew = () => ({ period: '6', month: App.monthOf(App.today()), from: '', to: '', cat: '', grp: '', dir: '', who: '', src: '', min: '', max: '', q: '', k: '', wd: '' });
  const fState = scope => FX[scope] || (FX[scope] = fNew());
  const SCOPE_MOD = { home: 'budget', common: 'common', personal: 'personal', split: 'split' };
  const WD = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
  // Movimientos normalizados de cada ámbito.
  function scopeMovs(scope) {
    if (scope === 'split') return App.expenses().map(e => ({ id: e.id, date: e.date, amount: expEur(e), type: 'out', category: e.category, grp: e.group || null, desc: e.description || '', who: e.paidBy, src: 'split', raw: e }))
      .concat(App.payments().map(pm => ({ id: pm.id, date: pm.date, amount: pm.currency && pm.currency !== 'EUR' ? r2(pm.amount / ((App.rates() || {})[pm.currency] || 1)) : pm.amount, type: 'move', dir: 'in', category: null, grp: null,
        desc: `${(App.person(pm.from) || {}).name} pagó a ${(App.person(pm.to) || {}).name}${pm.note ? ' · ' + pm.note : ''}`, who: pm.from, src: 'pay', raw: pm })));
    if (scope === 'personal') return pMovs().map(x => ({ id: x.id, date: x.date, amount: x.amount, type: x.type, dir: x.dir, category: x.category, grp: (S.get(x.category) || {}).group || null, desc: x.desc || '', who: S.me(), src: 'personal', raw: x }));
    const com = txns().map(t => ({ id: t.id, date: t.date, amount: t.amount, type: t.transfer ? 'move' : t.type, dir: t.type, category: t.category, grp: (S.get(t.category) || {}).group || null, desc: t.description || '', who: t.type === 'in' ? t.person || '' : '', src: 'common', raw: t }));
    if (scope === 'common') return com;
    const skip = new Set(cfg().skipGroups || []);
    return com.concat(App.expenses().filter(e => !skip.has(e.group) && !e.toCommon).map(e => ({ id: e.id, date: e.date, amount: expEur(e), type: 'out', category: e.category, grp: e.group || null, desc: e.description || '', who: e.paidBy, src: 'split', raw: e })));
  }
  // Fechas y meses (para las gráficas) del periodo elegido.
  function fRange(F, list) {
    const today = App.today(), cur = App.monthOf(today);
    const first = list.reduce((a, x) => !a || x.date < a ? x.date : a, null) || today;
    let from, to = today;
    if (F.period === 'm') { from = F.month + '-01'; to = F.month + '-' + String(daysInMonth(F.month)).padStart(2, '0'); }
    else if (F.period === 'y') from = today.slice(0, 4) + '-01-01';
    else if (F.period === 'all') from = first.slice(0, 8) + '01';
    else if (F.period === 'custom') { from = F.from || first; to = F.to || today; }
    else from = addMonths(cur, 1 - (+F.period || 6)) + '-01';
    const ms = []; for (let mm = App.monthOf(from), k = 0; mm <= App.monthOf(to) && k < 120; mm = addMonths(mm, 1), k++) ms.push(mm);
    return { from, to, ms: ms.length ? ms : [cur] };
  }
  const wdOf = d => (new Date(d + 'T12:00:00').getDay() + 6) % 7;
  function fApply(list, F, R, opts) {
    const o = opts || {}, q = norm(F.q), min = App.num(F.min), max = App.num(F.max);
    return list.filter(x => x.date >= R.from && x.date <= R.to
      && (o.noCat || !F.cat || x.category === F.cat)
      && (!F.grp || (F.grp === '__none' ? !gOf(x) : gOf(x) === F.grp))
      && (!F.dir || (F.dir === 'out' ? x.type === 'out' : F.dir === 'in' ? x.type === 'in' : x.type === 'move'))
      && (!F.who || x.who === F.who) && (!F.src || x.src === F.src)
      && (!(min > 0) || Math.abs(x.amount) >= min) && (!(max > 0) || Math.abs(x.amount) <= max)
      && (!F.k || merchantKey(x.desc) === F.k) && (F.wd === '' || wdOf(x.date) === +F.wd)
      && (!q || norm(x.desc + ' ' + catOf(x.category).name).includes(q)));
  }
  const fActive = F => [F.grp && ['grp', `${gInfo(F.grp === '__none' ? null : F.grp).emoji} ${gInfo(F.grp === '__none' ? null : F.grp).name}`], F.cat && ['cat', `${catOf(F.cat).emoji} ${catOf(F.cat).name}`], F.dir && ['dir', F.dir === 'out' ? 'Solo gastos' : F.dir === 'in' ? 'Solo entradas' : '🔁 Movimientos entre cuentas'],
    F.who && ['who', (App.person(F.who) || {}).name || '¿?'], F.src && ['src', F.src === 'common' ? '🏦 Común' : '💶 Split'],
    F.min && ['min', `≥ ${F.min} €`], F.max && ['max', `≤ ${F.max} €`], F.q && ['q', `«${F.q}»`], F.k && ['k', `🏪 ${title(F.k)}`], F.wd !== '' && ['wd', `Los ${WD[+F.wd]}`]].filter(Boolean);
  function filterBar(scope) {
    const F = fState(scope), act = fActive(F);
    const per = [['m', 'Mes'], ['3', '3 m'], ['6', '6 m'], ['12', '12 m'], ['y', 'Año'], ['all', 'Todo'], ['custom', '📅']];
    return `<div class="fbar"><div class="chips">${per.map(([k, t]) => `<button data-fp="${k}" class="${F.period === k ? 'on' : ''}">${t}</button>`).join('')}</div>
      ${F.period === 'm' ? `<div class="row fmonth"><button class="icon" data-fm="-1">‹</button><b class="grow center">${esc(monthName(F.month))}</b><button class="icon" data-fm="1">›</button></div>` : ''}
      ${F.period === 'custom' ? `<div class="row" style="gap:8px"><input type="date" id="ffrom" value="${esc(F.from)}"><input type="date" id="fto" value="${esc(F.to)}"></div>` : ''}
      <div class="chips fchips"><button id="fmore">⚙️ Filtros${act.length ? ` (${act.length})` : ''}</button>${act.map(([k, t]) => `<button class="on" data-fx="${k}">${esc(t)} ✕</button>`).join('')}</div></div>`;
  }
  function bindFilterBar(root, scope) {
    const F = fState(scope);
    root.querySelectorAll('[data-fp]').forEach(b => b.onclick = () => { F.period = b.dataset.fp; App.render(); });
    root.querySelectorAll('[data-fm]').forEach(b => b.onclick = () => { F.month = addMonths(F.month, +b.dataset.fm); App.render(); });
    const ff = root.querySelector('#ffrom'), ft = root.querySelector('#fto');
    if (ff) ff.onchange = () => { F.from = ff.value; App.render(); };
    if (ft) ft.onchange = () => { F.to = ft.value; App.render(); };
    root.querySelectorAll('[data-fx]').forEach(b => b.onclick = () => { F[b.dataset.fx] = ''; App.render(); });
    const more = root.querySelector('#fmore'); if (more) more.onclick = () => openFilters(scope);
  }
  function openFilters(scope) {
    const F = fState(scope), list = scopeMovs(scope), ps = App.people();
    const used = [...new Set(list.filter(x => x.type === 'out' || x.type === 'in').map(x => x.category).filter(Boolean))].sort((a, b) => (!!(S.get(a) || {}).inc - !!(S.get(b) || {}).inc) || catOf(a).name.localeCompare(catOf(b).name, 'es'));
    const seg = (key, opts) => `<div class="seg">${opts.map(([v, t]) => `<button data-fs="${key}|${v}" class="${(F[key] || '') === v ? 'on' : ''}">${t}</button>`).join('')}</div>`;
    const sh = App.sheet(`<h3>⚙️ Filtros</h3>
      <label>Supercategoría</label>${seg('grp', [['', 'Todas']].concat(supers().map(g => [g.id, `${esc(g.emoji)} ${esc(g.name)}`])).concat([['__none', '📦 Otros']]))}
      <label>Categoría</label><select id="fcat"><option value="">Todas</option>${used.map(k => `<option value="${k}" ${F.cat === k ? 'selected' : ''}>${(S.get(k) || {}).inc ? '⬆ ' : ''}${esc(catOf(k).emoji)} ${esc(catOf(k).name)}</option>`).join('')}</select>
      <label>Tipo</label>${scope === 'split' ? seg('dir', [['', 'Todo'], ['out', 'Gastos'], ['move', '💸 Pagos entre vosotros']]) : seg('dir', [['', 'Todo'], ['out', 'Gastos'], ['in', 'Entradas'], ['move', '🔁 Entre cuentas']])}
      ${scope !== 'personal' ? `<label>${scope === 'home' ? 'Quién pagó / aportó' : scope === 'split' ? 'Quién pagó' : 'Quién aportó'}</label>${seg('who', [['', 'Todos']].concat(ps.map(p => [p.id, esc(p.name)])))}` : ''}
      ${scope === 'home' ? `<label>Origen</label>${seg('src', [['', 'Todo'], ['common', '🏦 Común'], ['split', '💶 Split']])}` : ''}
      <label>Importe (€)</label><div class="row" style="gap:8px"><input id="fmin" inputmode="decimal" placeholder="Mínimo" value="${esc(F.min)}"><input id="fmax" inputmode="decimal" placeholder="Máximo" value="${esc(F.max)}"></div>
      <label>Buscar (comercio, texto…)</label><input id="fq" value="${esc(F.q)}" placeholder="Ej: Mercadona" autocomplete="off">
      <div class="actions"><button id="fclear">Quitar todos</button><button class="primary" id="fok">Aplicar</button></div>`);
    sh.querySelectorAll('[data-fs]').forEach(b => b.onclick = () => { const [k, v] = b.dataset.fs.split('|'); F[k] = v; sh.querySelectorAll(`[data-fs^="${k}|"]`).forEach(x => x.classList.toggle('on', x === b)); });
    sh.querySelector('#fclear').onclick = () => { Object.assign(F, { grp: '', cat: '', dir: '', who: '', src: '', min: '', max: '', q: '', k: '', wd: '' }); App.closeSheet(); App.render(); };
    sh.querySelector('#fok').onclick = () => { Object.assign(F, { cat: sh.querySelector('#fcat').value, min: sh.querySelector('#fmin').value.trim(), max: sh.querySelector('#fmax').value.trim(), q: sh.querySelector('#fq').value.trim() }); App.closeSheet(); App.render(); };
  }
  // Ir de una gráfica a la lista: «m:2026-10|c:c-super|k:MERCADONA|w:4|max:10»
  function drill(scope, go) {
    const sp = String(go || '').match(/(?:^|\|)S:(\w+)/); if (sp) scope = sp[1];
    const F = fState(scope);
    String(go || '').split('|').forEach(part => {
      const i = part.indexOf(':'), k = part.slice(0, i), v = part.slice(i + 1);
      if (k === 'm') { F.period = 'm'; F.month = v; } else if (k === 'c') F.cat = v; else if (k === 'g') F.grp = v; else if (k === 'k') F.k = v; else if (k === 'w') F.wd = v;
      else if (k === 'y') { F.period = 'custom'; F.from = v + '-01-01'; F.to = v + '-12-31'; }
      else if (k === 'max') F.max = v; else if (k === 'dir') F.dir = v; else if (k === 'who') F.who = v; else if (k === 'src') F.src = v;
    });
    App.go(SCOPE_MOD[scope], 'moves'); window.scrollTo(0, 0);
  }
  // Abrir el movimiento en su editor.
  function openMov(x) {
    if (!x) return;
    if (x.src === 'personal') return openPMov(pMovs().find(y => y.id === x.id));
    if (x.src === 'split') return App.modules.split.openExpense(S.get(x.id));
    if (x.src === 'pay') return App.modules.split.openPayment(S.get(x.id));
    const t = S.get(x.id); if (t && t.viaOf && S.get(t.viaOf)) { App.toast('Va unida a su recibo: cambia el recibo o su gasto'); return openTxn(S.get(t.viaOf)); }
    openTxn(t);
  }
  function movRow(x) {
    const mv = x.type === 'move', isIn = x.type === 'in' || (mv && x.dir === 'in'), home = x.type === 'home' || mv;
    const cat = x.src === 'pay' ? { emoji: '💸', name: 'Pago entre vosotros' } : mv ? { emoji: '🔁', name: 'Movimiento entre cuentas' } : isIn ? (incCatOk(x.category) ? catOf(x.category) : { emoji: '💰', name: x.src === 'personal' ? 'Ingreso' : 'Entrada' }) : x.type === 'home' ? { emoji: '🏠', name: 'De la casa' } : catOf(x.category);
    const who = x.who && x.src !== 'personal' ? (App.person(x.who) || {}).name : '';
    const meta = [App.fmtDate(x.date), cat.name, x.src === 'split' ? `💶 pagó ${who}` : x.src === 'common' ? (isIn && who ? `🏦 ${who}` : '🏦 común') : '', home ? 'no cuenta' : ''].filter(Boolean).join(' · ');
    return `<div class="item tap" data-mov="${x.src}|${x.id}"${home ? ' style="opacity:.6"' : ''}><div class="emoji">${esc(cat.emoji)}</div><div class="grow"><div class="ellipsis">${esc(x.desc || cat.name)}</div><div class="muted ellipsis">${esc(meta)}</div></div>
      <b class="${isIn || x.amount < 0 ? 'pos' : ''}">${home ? '' : isIn || x.amount < 0 ? '+' : '−'}${euros(Math.abs(x.amount))}</b></div>`;
  }
  let movLimit = 200;
  // Pestaña Movimientos con filtros: resumen, evolución (si hay categoría o comercio) y lista por meses.
  function movesTab(scope) {
    const F = fState(scope), all = scopeMovs(scope), R = fRange(F, all), list = fApply(all, F, R).sort((a, b) => b.date.localeCompare(a.date));
    const outT = r2(list.filter(x => x.type === 'out').reduce((a, x) => a + x.amount, 0)), inT = r2(list.filter(x => x.type === 'in').reduce((a, x) => a + x.amount, 0));
    let h = filterBar(scope);
    h += `<div class="card"><div class="row" style="text-align:center"><div class="grow"><div class="muted">Movimientos</div><b>${list.length}</b></div><div class="grow"><div class="muted">Gastos</div><b>${euros(outT)}</b></div><div class="grow"><div class="muted">Entradas</div><b class="pos">${euros(inT)}</b></div></div>
      ${list.length && outT ? `<div class="muted center" style="font-size:12px;margin-top:4px">Media ${euros(outT / Math.max(1, list.filter(x => x.type === 'out').length))} por gasto · ${euros(outT / R.ms.length)} al mes</div>` : ''}</div>`;
    if ((F.cat || F.k) && R.ms.length > 1) {
      const v = R.ms.map(mm => r2(list.filter(x => x.type === 'out' && App.monthOf(x.date) === mm).reduce((a, x) => a + x.amount, 0)));
      h += `<div class="card vzbox"><b>Evolución${F.cat ? ': ' + esc(catOf(F.cat).name) : ''}${F.k ? ' · ' + esc(title(F.k)) : ''}</b>
        ${barsSvg(R.ms.map(shortMonth), [{ name: 'Gasto', color: VZ.out, values: v }], R.ms.map((mm, i) => `${monthName(mm)}: ${euros(v[i])} · toca para ver solo ese mes`), R.ms.map(mm => 'm:' + mm))}
        <div class="vztip muted">Media ${euros(v.reduce((a, x) => a + x, 0) / (v.filter(x => x).length || 1))} al mes · pasa el dedo para ver cada mes</div></div>`;
    }
    const byM = {}; list.slice(0, movLimit).forEach(x => { (byM[App.monthOf(x.date)] = byM[App.monthOf(x.date)] || []).push(x); });
    h += Object.keys(byM).map(mm => { const l = byM[mm], o = r2(l.filter(x => x.type === 'out').reduce((a, x) => a + x.amount, 0));
      return `<div class="row mhead"><b class="grow">${esc(monthName(mm))}</b><span class="muted">${l.length} · ${euros(o)}</span></div><div class="card list">${l.map(movRow).join('')}</div>`; }).join('') || '<div class="card empty">Nada con estos filtros.</div>';
    if (list.length > movLimit) h += `<button class="block" id="movMore">Ver más (${list.length - movLimit})</button>`;
    return h;
  }
  function bindMoves(root, scope) {
    bindFilterBar(root, scope);
    const all = scopeMovs(scope);
    root.querySelectorAll('[data-mov]').forEach(el => el.onclick = () => { const [src, id] = el.dataset.mov.split('|'); openMov(all.find(x => x.src === src && x.id === id)); });
    const more = root.querySelector('#movMore'); if (more) more.onclick = () => { movLimit += 300; App.render(); };
    bindTips(root, go => drill(scope, go));
  }
  // Saldo de la común día a día desde `from`.
  function commonBalPts(from) {
    const c = cfg(); if (!c.startDate) return [];
    from = [from, c.startDate].sort()[1];
    const today = App.today(), pts = [], byDay = {};
    let bal = commonBalance(App.addDays(from, -1)) || 0;
    txns().filter(t => t.date >= from && t.date <= today).forEach(t => { byDay[t.date] = r2((byDay[t.date] || 0) + (t.type === 'in' ? t.amount : -t.amount)); });
    for (let d = from, k = 0; d <= today && k < 400; d = App.addDays(d, 1), k++) { bal = r2(bal + (byDay[d] || 0)); pts.push({ x: d, y: bal }); }
    return pts;
  }
  // Saldo de tu cuenta desde el extracto (saldo tras cada movimiento importado).
  function personalBalPts(all, from) {
    const withBal = all.filter(x => x.bal != null).sort((a, b) => a.date.localeCompare(b.date) || (b.bo || 0) - (a.bo || 0));
    if (withBal.length < 2) return [];
    const byDay = {}; withBal.forEach(x => { byDay[x.date] = x.bal; });
    from = [from, withBal[0].date].sort()[1];
    const pts = []; let last = null;
    Object.keys(byDay).filter(d => d < from).forEach(d => { last = byDay[d]; });
    for (let d = from, k = 0; d <= App.today() && k < 400; d = App.addDays(d, 1), k++) { if (byDay[d] != null) last = byDay[d]; if (last != null) pts.push({ x: d, y: last }); }
    return pts;
  }
  const commonMovs = () => txns().map(t => ({ id: t.id, date: t.date, amount: t.amount, type: t.transfer ? 'move' : t.type, dir: t.type, category: t.category, grp: (S.get(t.category) || {}).group || null, desc: t.description || '', person: t.person, ref: t }));

  // ---------- Vista: Cuenta común ----------
  let cMonth = App.monthOf(App.today());
  let cRange = 6, cCat = null, cQuery = '', cFilter = '';
  function renderCommon(sub) {
    const view = App.view, c = cfg(), m = cMonth, ps = App.people(), tab = sub || 'summary';
    App.fabAction = () => openTxn(null);
    if (!c.startDate) {
      view.innerHTML = `<div class="card"><div class="row"><div class="emoji" style="font-size:30px">🏦</div><div class="grow"><b>Cuenta común</b>
        <div class="muted">Lo que pagáis desde la cuenta de los dos (alquiler, recibos, súper…) y lo que mete cada uno. No cambia quién debe a quién en Split.</div></div></div>
        <button class="primary block" id="setup" style="margin-top:10px">Configurar</button></div>`;
      view.querySelector('#setup').onclick = openCommonSetup;
      return;
    }
    const bal = commonBalance(), pend = commonPending(App.monthOf(App.today()));
    const isCur = m === App.monthOf(App.today());
    const list = txns().filter(t => App.monthOf(t.date) === m).sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || 0) - (a.createdAt || 0));
    const inM = r2(list.filter(t => t.type === 'in' && !t.transfer).reduce((a, t) => a + t.amount, 0)), outM = r2(list.filter(t => t.type === 'out' && !t.transfer).reduce((a, t) => a + t.amount, 0));
    const fore = r2(bal + pend.inc - pend.out);
    let h = `<div class="card hero"><div class="muted">Saldo de la cuenta común</div><div class="big ${bal < 0 ? 'neg' : ''}">${euros(bal)}</div>
      <div class="muted">Previsto a fin de mes: <b class="${fore < 0 ? 'neg' : ''}">${euros(fore)}</b>${pend.out || pend.inc ? ` (${pend.inc ? '+' + euros(pend.inc) + ' aportaciones' : ''}${pend.inc && pend.out ? ', ' : ''}${pend.out ? '−' + euros(pend.out) + ' recibos' : ''})` : ''}</div>
      ${txns().some(t => t.date < c.startDate) ? `<div class="muted tap" id="sinceBtn" style="font-size:12px;margin-top:6px">Contando desde el ${esc(App.fmtDate(c.startDate))} con ${euros(c.startBalance || 0)}: lo anterior no suma al saldo · <u>cambiar</u></div>` : ''}
      ${fore < 0 ? '<div class="alert" style="margin-top:8px;text-align:left"><div class="emoji">⚠️</div><div class="grow"><b>No llega a fin de mes</b><div class="muted">Haría falta una aportación extra</div></div></div>' : ''}</div>`;
    // Aportaciones de este mes por persona
    if (isCur) {
      h += `<div class="card"><div class="hhead"><span class="grow">💰 Aportaciones de ${esc(monthName(m).split(' ')[0].toLowerCase())}</span><button class="small ghost" id="cfgBtn">⚙️</button></div>
        ${ps.map(p => {
          const fixed = (c.contrib || {})[p.id] || 0, got = r2(list.filter(t => t.type === 'in' && !t.transfer && t.person === p.id).reduce((a, t) => a + t.amount, 0));
          const done = S.has(`ctb-${p.id}-${m}`);
          return `<div class="row tap" data-go="m:${m}|dir:in|who:${p.id}" style="padding:6px 0">${App.avatar(p, 1)}<span class="grow"><b>${esc(p.name)}</b><div class="muted">${fixed ? `Fija ${euros(fixed)} el día ${c.contribDay}${done ? ' ✓' : ' · pendiente'}` : 'Sin aportación fija'}</div></span><b>${euros(got)}</b></div>`;
        }).join('')}
        <button class="small block" id="addIn" style="margin-top:6px">＋ Aportación suelta</button></div>`;
      const pb = pend.items.filter(x => x.type === 'out');
      if (pb.length) h += `<div class="card"><div class="hhead"><span class="grow">🧾 Recibos por pasar</span><span class="muted">${euros(pend.out)}</span></div>
        ${pb.map(x => `<div class="item tap" data-pb="${x.bill.id}"><div class="daynum">${+x.date.slice(8)}</div><div class="emoji">${esc(x.bill.emoji || '🧾')}</div><div class="grow">${esc(x.bill.name)}${x.st === 'due' ? ' <span class="pill neg">confirmar</span>' : ''}</div><span>${x.bill.variable ? '≈ ' : ''}${euros(x.amount)}</span></div>`).join('')}</div>`;
    }
    h += isCur ? dupAlert(m) : '';
    const cAll = commonMovs();
    if (tab === 'summary') {
      h += monthNav(m, 'c');
      h += `<div class="card"><div class="row" style="text-align:center"><div class="grow"><div class="muted">Entradas</div><b class="pos">${euros(inM)}</b></div><div class="grow"><div class="muted">Salidas</div><b>${euros(outM)}</b></div>
        <div class="grow"><div class="muted">${inM - outM >= 0 ? 'Sobra' : 'Falta'}</div><b class="${inM - outM < 0 ? 'neg' : 'pos'}">${euros(Math.abs(inM - outM))}</b></div></div></div>`;
      h += pulseHtml(cAll, m, { title: 'En qué se va este mes', gbudget: c.gbudget || {} });
      h += `<div class="btnrow" style="margin:4px 0 8px"><button class="small" id="impC">⬆️ Importar extracto</button><button class="small" id="expC">⬇️ Exportar CSV</button></div>`;
    }
    if (tab === 'charts') {
      const F = fState('common'), R = fRange(F, cAll), fl = fApply(cAll, F, R), ms = R.ms, lbl = ms.map(shortMonth);
      h = filterBar('common');
      h += analysisHtml(fl, ms, { inName: 'Entradas', outName: 'Salidas', budget: c.budget || {}, balTitle: 'Saldo de la cuenta común', balPts: commonBalPts(R.from).filter(p => p.x <= R.to) });
      const per = ps.map(p => ms.map(mm => r2(fl.filter(t => t.type === 'in' && t.person === p.id && App.monthOf(t.date) === mm).reduce((a, t) => a + t.amount, 0))));
      const other = ms.map(mm => r2(fl.filter(t => t.type === 'in' && !t.person && App.monthOf(t.date) === mm).reduce((a, t) => a + t.amount, 0)));
      if (per.some(v => v.some(x => x))) h += `<div class="card vzbox"><b>Quién mete dinero</b>${legend(ps.map((p, i) => [p.name, i ? VZ.out : VZ.inc]).concat(other.some(x => x) ? [['Otros ingresos', 'var(--vz3)']] : []))}
        ${barsSvg(lbl, ps.map((p, i) => ({ name: p.name, color: i ? VZ.out : VZ.inc, values: per[i] })).concat(other.some(x => x) ? [{ name: 'Otros', color: 'var(--vz3)', values: other }] : []), ms.map((mm, i) => `${monthName(mm)}: ` + ps.map((p, k) => `${p.name} ${euros(per[k][i])}`).join(' · ') + (other[i] ? ` · otros ${euros(other[i])}` : '')), ms.map(mm => `m:${mm}|dir:in`))}
        <div class="vztip muted">Incluye lo que se paga desde la cuenta de cada uno (el alquiler)</div></div>`;
    }
    if (tab === 'moves') {
      h = movesTab('common');
      h += `<div class="btnrow" style="margin:10px 0"><button class="small" id="impC">⬆️ Importar extracto</button><button class="small" id="expC">⬇️ Exportar CSV</button></div>`;
    }
    if (false) h += list.length ? `<div class="card list">${list.map(t => {
      const cat = t.type === 'in' ? { emoji: '💰', name: 'Aportación' } : catOf(t.category);
      return `<div class="item tap" data-tx="${t.id}"><div class="emoji">${esc(cat.emoji)}</div><div class="grow"><div class="ellipsis">${esc(t.description || cat.name)}</div>
        <div class="muted ellipsis">${esc(App.fmtDate(t.date))}${t.type === 'in' && t.person ? ' · ' + esc((App.person(t.person) || {}).name || '') : ' · ' + esc(cat.name)}${t.bill ? ' · 🧾' : ''}${t.purchase ? ' · 🛒' : ''}${t.viaOf ? ' · 💳 automática' : ''}</div></div>
        <b class="${t.type === 'in' ? 'pos' : ''}">${t.type === 'in' ? '+' : '−'}${euros(t.amount)}</b></div>`;
    }).join('')}</div>` : '<div class="card empty">Sin movimientos este mes.</div>';
    view.innerHTML = h;
    if (tab === 'moves') bindMoves(view, 'common'); else { bindFilterBar(view, 'common'); bindTips(view, go => drill('common', go)); }
    bindMonthNav(view, d => { cMonth = d ? addMonths(cMonth, d) : App.monthOf(App.today()); });
    if (view.querySelector('#cfgBtn')) view.querySelector('#cfgBtn').onclick = openCommonSetup;
    if (view.querySelector('#sinceBtn')) view.querySelector('#sinceBtn').onclick = openCommonSetup;
    bindDups(view);
    if (view.querySelector('#impC')) view.querySelector('#impC').onclick = () => openImport('common');
    if (view.querySelector('#expC')) view.querySelector('#expC').onclick = () => exportMoves('common');
    if (view.querySelector('#addIn')) view.querySelector('#addIn').onclick = () => openTxn(null, 'in');
    view.querySelectorAll('[data-tx]').forEach(el => el.onclick = () => { const t = S.get(el.dataset.tx); if (t && t.viaOf && S.get(t.viaOf)) { App.toast('Va unida a su recibo: cambia el recibo o su gasto'); openTxn(S.get(t.viaOf)); } else openTxn(t); });
    view.querySelectorAll('[data-pb]').forEach(el => el.onclick = () => openBillMonth(S.get(el.dataset.pb), App.monthOf(App.today())));
  }
  // Primer día del primer mes con movimientos o aportaciones (para proponer desde cuándo contar).
  const firstMoveDay = () => { const d = txns().map(t => t.date).sort()[0]; return (d ? App.monthOf(d) : App.monthOf(App.today())) + '-01'; };
  function openCommonSetup() {
    const c = cfg(), ps = App.people(), cur = App.monthOf(App.today());
    const sh = App.sheet(`<h3>🏦 Cuenta común</h3>
      <label>Empezar a contar el saldo el día</label><input id="sd" type="date" value="${esc(c.startDate || firstMoveDay())}">
      <label>Saldo que había ese día, antes de sus movimientos (€)</label><input id="sb" type="text" inputmode="decimal" autocomplete="off" class="amount-input" value="${String(c.startBalance || 0).replace('.', ',')}" placeholder="0">
      <div class="note" id="balHint" style="margin-top:6px"></div>
      <div class="row" style="margin-top:6px"><span class="grow muted" style="font-size:13px">…o pon lo que dice hoy el banco y se calcula solo</span><input id="today" type="text" inputmode="decimal" autocomplete="off" style="width:110px;text-align:right" placeholder="€ hoy"></div>
      <div class="muted" style="font-size:12px;margin-top:4px">Al importar el CSV del banco se ajusta solo.</div>
      <label>Aportación fija al mes</label>${ps.map(p => `<div class="row" style="margin-top:6px">${App.avatar(p, 1)}<span class="grow">${esc(p.name)}</span><input data-ct="${p.id}" type="text" inputmode="decimal" autocomplete="off" style="width:110px;text-align:right" value="${(c.contrib || {})[p.id] || ''}" placeholder="0 €"></div>`).join('')}
      <div class="row" style="margin-top:8px"><span class="grow">Día de la aportación</span><input id="cday" type="text" inputmode="numeric" autocomplete="off" style="width:70px;text-align:right" value="${c.contribDay || 1}"></div>
      <label>Las aportaciones fijas empiezan</label><select id="cfrom">${[0, 1].map(k => addMonths(cur, k)).map(m => `<option value="${m}" ${m === (c.contribFrom || cur) ? 'selected' : ''}>${esc(monthName(m))}</option>`).join('')}</select>
      <div class="muted" style="font-size:12px;margin-top:4px">Se apuntan solas ese día. Si un mes alguien mete otra cantidad, edítala o añade una aportación suelta.</div>
      <div class="actions"><button id="cancel">Cancelar</button><button class="primary" id="ok">Guardar</button></div>`);
    const $ = x => sh.querySelector(x);
    // Saldo de hoy con el día y el saldo de partida elegidos.
    const balWith = (sd, sb) => r2(txns().filter(t => t.date >= sd && t.date <= App.today()).reduce((a, t) => a + (t.type === 'in' ? t.amount : -t.amount), sb));
    const hint = () => {
      const sd = $('#sd').value || App.today(), n = txns().filter(t => t.date >= sd && t.date <= App.today()).length;
      $('#balHint').innerHTML = `Saldo hoy: <b>${euros(balWith(sd, App.num($('#sb').value) || 0))}</b> · cuenta ${n} movimiento${n === 1 ? '' : 's'} desde el ${esc(App.fmtDate(sd))}`;
    };
    $('#sd').oninput = hint; $('#sb').oninput = hint; hint();
    $('#today').oninput = () => {
      if ($('#today').value.trim() === '') return;
      const want = App.num($('#today').value) || 0, sd = $('#sd').value || App.today();
      $('#sb').value = String(r2(want - balWith(sd, 0))).replace('.', ','); hint();
    };
    $('#cancel').onclick = App.closeSheet;
    $('#ok').onclick = () => {
      const contrib = {}; sh.querySelectorAll('[data-ct]').forEach(i => { const v = App.num(i.value); if (v > 0) contrib[i.dataset.ct] = r2(v); });
      const day = Math.round(App.num($('#cday').value) || 1);
      if (!(day >= 1 && day <= 28)) { App.toast('El día tiene que ser del 1 al 28'); return; }
      const patch = { contrib, contribDay: day, contribFrom: $('#cfrom').value };
      Object.assign(patch, { startDate: $('#sd').value || App.today(), startBalance: r2(App.num($('#sb').value) || 0) });
      putCfg(patch); App.closeSheet(); App.toast('Cuenta común guardada');
    };
  }
  // Movimiento de la cuenta común: gasto, aportación o ingreso.
  function openTxn(t, type) {
    const isNew = !t, ps = App.people();
    let moreCats = false;
    t = t ? Object.assign({}, t) : { id: 'tx' + App.uid(), date: App.today(), amount: '', type: type || 'out', category: '', description: '', person: S.me(), createdAt: Date.now() };
    const sh = App.sheet(`<h3>${isNew ? 'Nuevo movimiento' : 'Movimiento'} · 🏦 Común</h3>
      <div class="seg"><button data-ty="out">Gasto</button><button data-ty="in">Aportación / ingreso</button></div>
      <label>Importe (€)</label><input id="amt" type="text" inputmode="decimal" autocomplete="off" class="amount-input" value="${t.amount ? String(t.amount).replace('.', ',') : ''}" placeholder="0">
      <label>Descripción</label><input id="desc" value="${esc(t.description || '')}" maxlength="60" autocomplete="off" placeholder="Ej: Comunidad">
      <div id="outBox"><label>Categoría</label><div class="chips" id="cats"></div></div>
      <div id="inBox"><label>Quién mete el dinero</label><div class="seg">${ps.map(p => `<button data-pp="${p.id}">${esc(p.name)}</button>`).join('')}<button data-pp="">Otro (devolución…)</button></div>
        <label>Tipo de entrada</label><div class="chips" id="icats"></div></div>
      <label>Fecha</label><input id="date" type="date" value="${esc(t.date)}">
      <label class="row check-line"><input type="checkbox" id="mv" ${t.transfer ? 'checked' : ''}> 🔁 Movimiento entre cuentas</label>
      <div class="muted" style="font-size:12px;margin-top:-4px">No cuenta como gasto ni como aportación (sí en el saldo). Para traspasos, reembolsos que se compensan, etc.</div>
      ${t.bill ? '<div class="note">🧾 Viene de un recibo fijo.</div>' : ''}${t.contrib ? '<div class="note">💰 Aportación mensual fija: puedes cambiar el importe de este mes.</div>' : ''}
      <div class="actions">${isNew ? '' : '<button class="danger" id="del">Eliminar</button>'}<button id="cancel">Cancelar</button><button class="primary" id="ok">Guardar</button></div>`);
    const $ = x => sh.querySelector(x);
    const draw = () => {
      sh.querySelectorAll('[data-ty]').forEach(b => b.classList.toggle('on', b.dataset.ty === t.type));
      sh.querySelectorAll('[data-pp]').forEach(b => b.classList.toggle('on', b.dataset.pp === (t.person || '')));
      $('#outBox').style.display = t.type === 'out' ? '' : 'none'; $('#inBox').style.display = t.type === 'in' ? '' : 'none';
      $('#cats').innerHTML = t.type === 'out' ? App.catChips(t.category, { collapse: true, open: moreCats }) : '';
      $('#icats').innerHTML = t.type === 'in' ? App.catChips(t.category, { list: App.incCategories() }) : '';
      sh.querySelectorAll('[data-cat]').forEach(b => b.onclick = () => { t.category = b.dataset.cat; draw(); });
      sh.querySelectorAll('[data-morecats]').forEach(b => b.onclick = () => { moreCats = true; draw(); });
    };
    sh.querySelectorAll('[data-ty]').forEach(b => b.onclick = () => { if (t.type !== b.dataset.ty) t.category = ''; t.type = b.dataset.ty; draw(); });
    sh.querySelectorAll('[data-pp]').forEach(b => b.onclick = () => { t.person = b.dataset.pp || null; if (t.person && !t.category) t.category = incCatOk('i-aportacion') || ''; draw(); });
    $('#cancel').onclick = App.closeSheet;
    $('#ok').onclick = () => {
      const v = App.num($('#amt').value);
      if (!(v > 0)) { App.toast('Pon el importe'); return; }
      const mv = $('#mv').checked;
      if (t.type === 'out' && !t.category && !mv) { App.toast('Elige una categoría'); return; }
      Object.assign(t, { amount: r2(v), description: $('#desc').value.trim(), date: $('#date').value || App.today() });
      if (t.type === 'in' && !t.category) delete t.category;
      if (mv) t.transfer = true; else delete t.transfer;
      S.put('txn', t); App.closeSheet(); App.toast(mv ? '🔁 Guardado como movimiento entre cuentas' : t.type === 'in' ? 'Aportación guardada' : 'Gasto de la cuenta común guardado');
    };
    if ($('#del')) $('#del').onclick = async () => {
      if (!await App.confirmDelete('¿Eliminar este movimiento?')) return;
      const cur = S.get(t.id);
      // Si era un recibo o una aportación automática, se marca para que no vuelva a apuntarse sola.
      if (cur && cur.bill) { const b = S.get(cur.bill); if (b) S.put('bill', Object.assign({}, b, { skipped: [...new Set((b.skipped || []).concat(App.monthOf(cur.date)))] })); }
      App.closeSheet(); App.removeWithUndo('txn', cur, 'Movimiento eliminado');
    };
    draw();
  }
  // Desde Presupuesto: elegir si es de Split o de la común.
  function openNewMove() {
    const sh = App.sheet(`<h3>Nuevo gasto</h3><div class="list">
      <div class="item tap" id="nmSplit"><div class="emoji">💶</div><div class="grow"><b>Lo ha pagado uno de los dos</b><div class="muted">Gasto de Split: se reparte y cuenta en el saldo</div></div></div>
      <div class="item tap" id="nmCommon"><div class="emoji">🏦</div><div class="grow"><b>Desde la cuenta común</b><div class="muted">No crea deuda entre vosotros</div></div></div></div>
      <div class="actions"><button id="cancel">Cancelar</button></div>`);
    sh.querySelector('#cancel').onclick = App.closeSheet;
    sh.querySelector('#nmSplit').onclick = () => { App.closeSheet(); setTimeout(() => App.modules.split.openExpense(), 200); };
    sh.querySelector('#nmCommon').onclick = () => { App.closeSheet(); setTimeout(() => openTxn(null), 200); };
  }
  App.modules.common = { render: renderCommon };

  // ---------- Personal (cifrado) ----------
  const te = new TextEncoder(), td = new TextDecoder();
  const b64 = buf => { const a = new Uint8Array(buf); let s = ''; for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]); return btoa(s); };
  const unb64 = s => Uint8Array.from(atob(s), ch => ch.charCodeAt(0));
  const ITER = 210000;
  async function deriveKey(pin, salt, iter) {
    const base = await crypto.subtle.importKey('raw', te.encode(pin), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter || ITER, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function seal(key, obj) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify(obj)));
    return { iv: b64(iv), ct: b64(ct) };
  }
  async function unseal(key, it) {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(it.iv) }, key, unb64(it.ct));
    return JSON.parse(td.decode(pt));
  }
  const V = { key: null, pid: null, cache: {}, busy: false, lockT: null };
  const metaId = pid => `vm-${pid}`;
  const myVault = pid => S.list('vault').filter(v => v.owner === pid && v.id !== metaId(pid));
  function lock() { bioTried = false; V.key = null; V.pid = null; V.cache = {}; if (App.nav.mod === 'personal') App.render(); }
  // Se bloquea solo al dejar la app en segundo plano más de 3 minutos.
  document.addEventListener('visibilitychange', () => {
    clearTimeout(V.lockT);
    if (document.hidden && V.key) V.lockT = setTimeout(lock, 3 * 60 * 1000);
  });
  async function refreshVault() {
    if (!V.key || V.busy) return;
    V.busy = true;
    let changed = false;
    try {
      const items = myVault(V.pid), seen = new Set();
      for (const it of items) {
        seen.add(it.id);
        if (V.cache[it.id] && V.cache[it.id].iv === it.iv) continue;
        try { V.cache[it.id] = { iv: it.iv, data: await unseal(V.key, it) }; changed = true; } catch (e) { console.warn('No se puede leer', it.id); }
      }
      Object.keys(V.cache).forEach(id => { if (!seen.has(id)) { delete V.cache[id]; changed = true; } });
    } finally { V.busy = false; }
    if (changed && App.nav.mod === 'personal') App.render();
  }
  S.onChange(() => { if (V.key) refreshVault(); });
  async function vaultPut(id, obj) {
    const sealed = await seal(V.key, obj);
    V.cache[id] = { iv: sealed.iv, data: obj };
    S.put('vault', Object.assign({ id, owner: V.pid }, sealed));
  }
  const pMovs = () => Object.entries(V.cache).filter(([, v]) => v.data.t === 'mov').map(([id, v]) => Object.assign({ id }, v.data, v.data.move ? { type: 'move', dir: v.data.type } : {}));
  const pCfg = () => (V.cache[`vc-${V.pid}`] || { data: { t: 'cfg', budget: {} } }).data;

  // Abrir con huella (WebAuthn). Modo «prf»: la huella da un secreto que descifra el PIN guardado en este móvil
  // (sin la huella no se puede leer). Modo «gate» (móviles sin PRF): la clave queda en el móvil y la huella abre la puerta.
  // Solo en este móvil (localStorage + IndexedDB): no se sincroniza nada.
  const PRF_SALT = te.encode('split-carlis-personal-prf-v1');
  const bioId = pid => 'sc-bio-' + pid;
  const bioGet = pid => { try { return JSON.parse(localStorage.getItem(bioId(pid)) || 'null'); } catch (e) { return null; } };
  const bioDel = pid => { try { localStorage.removeItem(bioId(pid)); } catch (e) { /* nada */ } idb('delete', bioId(pid)).catch(() => {}); };
  function idb(op, k, v) {
    return new Promise((ok, ko) => {
      const rq = indexedDB.open('sc-bio', 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore('k');
      rq.onerror = () => ko(rq.error);
      rq.onsuccess = () => {
        const tx = rq.result.transaction('k', op === 'get' ? 'readonly' : 'readwrite'), st = tx.objectStore('k');
        const r = op === 'get' ? st.get(k) : op === 'put' ? st.put(v, k) : st.delete(k);
        r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error);
      };
    });
  }
  const bioCan = async () => { try { return !!(window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); } catch (e) { return false; } };
  async function bioAssert(credId, prf) {
    const a = await navigator.credentials.get({ publicKey: { challenge: crypto.getRandomValues(new Uint8Array(32)), allowCredentials: [{ type: 'public-key', id: unb64(credId), transports: ['internal'] }],
      userVerification: 'required', timeout: 60000, extensions: prf ? { prf: { eval: { first: PRF_SALT } } } : undefined } });
    const r = a.getClientExtensionResults() || {};
    return r.prf && r.prf.results && r.prf.results.first;
  }
  async function bioEnroll(pin) {
    const me = S.me(), p = App.person(me) || { name: 'Yo' };
    const cred = await navigator.credentials.create({ publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)), rp: { name: 'Split Carlis' },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: `${p.name} · personal`, displayName: `${p.name} · parte personal` },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
      timeout: 60000, extensions: { prf: { eval: { first: PRF_SALT } } } } });
    const credId = b64(cred.rawId), ext = cred.getClientExtensionResults() || {};
    let out = ext.prf && ext.prf.results && ext.prf.results.first, mode = 'prf', wrap;
    if (!out && ext.prf && ext.prf.enabled) { try { out = await bioAssert(credId, true); } catch (e) { out = null; } }
    if (out) wrap = await crypto.subtle.importKey('raw', out, 'AES-GCM', false, ['encrypt', 'decrypt']);
    else { mode = 'gate'; wrap = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']); await idb('put', bioId(me), wrap); }
    localStorage.setItem(bioId(me), JSON.stringify({ mode, credId, sealed: await seal(wrap, { pin }) }));
    return mode;
  }
  async function bioPin(pid) {
    const bio = bioGet(pid); if (!bio) return null;
    let wrap;
    if (bio.mode === 'prf') { const out = await bioAssert(bio.credId, true); if (!out) throw new Error('sin prf'); wrap = await crypto.subtle.importKey('raw', out, 'AES-GCM', false, ['encrypt', 'decrypt']); }
    else { await bioAssert(bio.credId, false); wrap = await idb('get', bioId(pid)); if (!wrap) throw new Error('sin clave'); }
    return (await unseal(wrap, bio.sealed)).pin;
  }
  async function openWithPin(pin) {
    const me = S.me(), meta = S.get(metaId(me));
    const key = await deriveKey(pin, unb64(meta.salt), meta.iter);
    await unseal(key, meta.check);
    V.key = key; V.pid = me; V.cache = {};
    await refreshVault(); App.render();
  }
  function bioSetup() {
    const me = S.me(), on = bioGet(me);
    if (on) {
      App.ask('¿Dejar de abrir con huella en este móvil? Seguirás pudiendo abrir con el PIN.', { ok: 'Desactivar', cancel: 'Dejarla' }).then(y => { if (y) { bioDel(me); App.toast('Huella desactivada'); App.render(); } });
      return;
    }
    const sh = App.sheet(`<h3>👆 Abrir con huella</h3><div class="muted">Escribe tu PIN una vez para guardarlo protegido con la huella de este móvil.</div>
      <input id="bp" type="password" inputmode="numeric" autocomplete="off" placeholder="PIN" style="text-align:center;font-size:20px;letter-spacing:6px;margin-top:10px">
      <div class="actions"><button id="cancel">Cancelar</button><button class="primary" id="ok">Activar</button></div>`);
    sh.querySelector('#cancel').onclick = App.closeSheet;
    sh.querySelector('#ok').onclick = async () => {
      const pin = sh.querySelector('#bp').value.trim(), meta = S.get(metaId(me));
      try { await unseal(await deriveKey(pin, unb64(meta.salt), meta.iter), meta.check); } catch (e) { App.toast('PIN incorrecto'); return; }
      App.closeSheet();
      try {
        const mode = await bioEnroll(pin);
        App.toast(mode === 'prf' ? '👆 Huella activada' : '👆 Huella activada (tu móvil no admite el modo más seguro: la clave queda guardada en el móvil)', { ms: 6000 });
        App.render();
      } catch (e) { App.toast('No se pudo activar la huella' + (e && e.name === 'NotAllowedError' ? ' (cancelado)' : '')); }
    };
  }

  let pMonth = App.monthOf(App.today());
  let bioTried = false;
  function renderPersonal(sub) {
    const view = App.view, me = S.me();
    if (!window.crypto || !crypto.subtle) { view.innerHTML = '<div class="card">Este navegador no permite cifrar. Abre la app desde su dirección https.</div>'; return; }
    if (V.key && V.pid !== me) lock();
    const meta = S.get(metaId(me));
    if (!V.key) {
      view.innerHTML = `<div class="card hero"><div style="font-size:40px">🔒</div><b>Tu parte personal</b>
        <div class="muted" style="margin:6px 0 12px">${meta ? 'Escribe tu PIN para abrirla.' : 'Solo la ves tú: se cifra en el móvil con un PIN antes de guardarse. Ni la otra persona ni el servidor pueden leerla.'}</div>
        <input id="pin" type="password" inputmode="numeric" autocomplete="off" placeholder="${meta ? 'PIN' : 'Elige un PIN (mín. 4 cifras)'}" style="text-align:center;font-size:20px;letter-spacing:6px">
        ${meta ? '' : '<input id="pin2" type="password" inputmode="numeric" autocomplete="off" placeholder="Repite el PIN" style="text-align:center;font-size:20px;letter-spacing:6px;margin-top:8px">'}
        <button class="primary block" id="unlock" style="margin-top:12px">${meta ? '🔓 Abrir' : '🔐 Crear mi parte personal'}</button>
        ${meta && bioGet(me) ? '<button class="block" id="bioBtn" style="margin-top:8px">👆 Abrir con huella</button>' : ''}
        ${meta ? '<button class="small ghost block" id="forgot" style="margin-top:8px">He olvidado el PIN</button>' : '<div class="muted" style="font-size:12px;margin-top:8px">⚠️ Si olvidas el PIN no se puede recuperar.</div>'}</div>`;
      const go = async () => {
        const pin = view.querySelector('#pin').value.trim();
        if (pin.length < 4) { App.toast('El PIN tiene que tener al menos 4 caracteres'); return; }
        const btn = view.querySelector('#unlock'); btn.disabled = true; btn.textContent = '⏳ Un momento…';
        try {
          if (!meta) {
            if (pin !== view.querySelector('#pin2').value.trim()) { App.toast('Los PIN no coinciden'); btn.disabled = false; btn.textContent = '🔐 Crear mi parte personal'; return; }
            const salt = crypto.getRandomValues(new Uint8Array(16)), key = await deriveKey(pin, salt, ITER);
            S.put('vault', { id: metaId(me), owner: me, salt: b64(salt), iter: ITER, check: await seal(key, { ok: 1 }) });
            V.key = key; V.pid = me; V.cache = {};
            App.toast('🔐 Parte personal creada');
            await refreshVault(); App.render();
          } else await openWithPin(pin);
        } catch (e) { App.toast('PIN incorrecto'); btn.disabled = false; btn.textContent = '🔓 Abrir'; }
      };
      view.querySelector('#unlock').onclick = go;
      const bioGo = async () => {
        try { const pin = await bioPin(me); if (pin) await openWithPin(pin); }
        catch (e) {
          if (e && e.name === 'NotAllowedError') return;
          // El PIN guardado ya no vale (se cambió) o la huella dejó de estar: se quita y se usa el PIN.
          if (e && e.name === 'OperationError') { bioDel(me); App.toast('La huella guardada ya no sirve: abre con el PIN y vuelve a activarla'); App.render(); }
          else App.toast('No se pudo abrir con huella: usa el PIN');
        }
      };
      if (view.querySelector('#bioBtn')) {
        view.querySelector('#bioBtn').onclick = bioGo;
        if (!bioTried) { bioTried = true; setTimeout(bioGo, 300); }
      }
      view.querySelector('#pin').onkeydown = ev => { if (ev.key === 'Enter' && meta) go(); };
      if (view.querySelector('#forgot')) view.querySelector('#forgot').onclick = async () => {
        if (!await App.confirmDelete('Sin el PIN no se puede leer nada. ¿Borrar tu parte personal y empezar de cero? (No afecta a nada compartido.)')) return;
        S.putMany(S.list('vault').filter(v => v.owner === me).map(v => ({ kind: 'vault', data: v, deleted: true })));
        App.toast('Parte personal borrada'); App.render();
      };
      return;
    }
    const all = pMovs(), tab = sub || 'summary';
    const m = pMonth, movs = all.filter(x => App.monthOf(x.date) === m).sort((a, b) => b.date.localeCompare(a.date));
    const sumOut = list => r2(list.filter(x => x.type === 'out').reduce((a, x) => a + x.amount, 0));
    const sumIn = list => r2(list.filter(x => x.type === 'in').reduce((a, x) => a + x.amount, 0));
    const inMonth = mm => all.filter(x => App.monthOf(x.date) === mm);
    const inc = sumIn(movs), out = sumOut(movs);
    const linkedExp = new Set(all.map(x => x.exp).filter(Boolean));
    const owedOf = x => { const e = x.exp && S.get(x.exp); return e ? r2((L.expenseShares(e).total - (L.expenseShares(e).shares[me] || 0)) / 100) : 0; };
    // Lo que pones para la casa: tu parte de Split (sin lo ya contado aquí ni lo que fue meter dinero en la común) y tus aportaciones.
    const shareOf = mm => r2(App.expenses().filter(e => App.monthOf(e.date) === mm && !linkedExp.has(e.id) && !e.toCommon).reduce((a, e) => a + ((L.expenseShares(e).shares[me] || 0) / 100), 0));
    const contribOf = mm => r2(txns().filter(t => t.type === 'in' && !t.transfer && t.person === me && App.monthOf(t.date) === mm).reduce((a, t) => a + t.amount, 0));
    const catsOf = list => { const o = {}; list.filter(x => x.type === 'out').forEach(x => { o[x.category] = r2((o[x.category] || 0) + x.amount); }); return o; };
    const pct = (a, b) => b ? Math.round(a / b * 100) : 0;
    const hbars = (rows, max, sel, attr) => `<div class="hbars">${rows.map(r => `<div class="hbar${attr ? ' tap' : ''}${sel && sel === r.k ? ' on' : ''}"${attr ? ` ${attr}="${esc(r.k)}"` : ''}><span class="hl">${esc(r.label)}</span><span class="ht"><i style="width:${Math.max(1, r.v / (max || 1) * 100)}%"></i></span><b>${euros(r.v)}</b><em>${esc(r.note || '')}</em></div>`).join('')}</div>`;
    const empty = !all.length;
    let h = `<div class="row" style="justify-content:space-between;margin:4px 0"><span class="muted">🔓 Solo tú lo ves</span><button class="small ghost" id="lock">🔒 Bloquear</button></div>`;
    if (empty) h += `<div class="card"><b>Aún no hay movimientos</b><div class="muted">Importa el extracto de tu cuenta (Excel o CSV de ING) o apunta gastos con ＋. Con eso se llenan el resumen y las gráficas.</div>
      <button class="primary block" id="impP0" style="margin-top:10px">⬆️ Importar extracto del banco</button></div>`;

    if (tab === 'summary') {
      h += monthNav(m, 'p');
      const save = r2(inc - out), rate = pct(save, inc), owedT = r2(movs.filter(x => x.type === 'out').reduce((a, x) => a + owedOf(x), 0));
      h += `<div class="card"><div class="row" style="text-align:center"><div class="grow tap" data-go="m:${m}|dir:in"><div class="muted">Ingresos</div><b class="pos">${euros(inc)}</b></div><div class="grow tap" data-go="m:${m}|dir:out"><div class="muted">Gastos</div><b>${euros(out)}</b></div>
          <div class="grow"><div class="muted">Ahorro</div><b class="${save < 0 ? 'neg' : 'pos'}">${euros(save)}</b>${inc && Math.abs(rate) <= 100 ? `<div class="muted" style="font-size:12px">${rate}% de lo que entra</div>` : ''}</div></div>
        ${owedT ? `<div style="margin-top:8px;font-size:13px">💶 De tus gastos, <b>${euros(owedT)}</b> los adelantaste en Split y te los deben (recuperables)</div>` : ''}</div>`;
      // Tu gasto total = personal + tu parte de Split + lo que pones en la común
      const share = shareOf(m), contrib = contribOf(m), tot = r2(out + share + contrib);
      if (tot > 0) {
        const parts = [['Personal', out, 'var(--vzi)'], ['Tu parte de Split', share, 'var(--vzo)'], ['Lo que pones en la común', contrib, 'var(--vz3)']];
        const pgo = [`m:${m}|dir:out`, `S:home|m:${m}|who:${me}|src:split`, `S:common|m:${m}|dir:in|who:${me}`];
        h += `<div class="card"><div class="row"><b class="grow">Tu gasto total</b><b>${euros(tot)}</b></div><div class="muted" style="font-size:12px">Lo que te cuesta vivir este mes: lo tuyo + lo de la casa${inc && pct(tot, inc) <= 200 ? ` · ${pct(tot, inc)}% de tus ingresos` : ''}</div>
          <div class="stack">${parts.filter(p => p[1] > 0).map(p => `<i style="flex:${p[1]};background:${p[2]}" title="${esc(p[0])}"></i>`).join('')}</div>
          ${parts.map((p, pi) => `<div class="row tap" data-go="${pgo[pi]}" style="font-size:13px;padding:3px 0"><span class="sw" style="background:${p[2]}"></span><span class="grow">${p[0]}</span><b>${euros(p[1])}</b><span class="muted" style="width:3em;text-align:right">${pct(p[1], tot)}%</span></div>`).join('')}</div>`;
      }
      h += pulseHtml(all, m, { title: 'En qué se te va este mes', gbudget: pCfg().gbudget || {} });
      const homeT = r2(movs.filter(x => x.type === 'home').reduce((a, x) => a + x.amount, 0));
      if (homeT) h += `<div class="muted center" style="margin:6px 0">🏠 ${euros(homeT)} salieron de tu cuenta para la casa (cuentan en «lo que pones en la común»)</div>`;
      h += `<div class="btnrow" style="margin-top:10px"><button class="small ghost" id="chPin">🔑 Cambiar PIN</button><button class="small ghost" id="bioSet" style="display:none">${bioGet(me) ? '👆 Huella activada ✓' : '👆 Abrir con huella'}</button></div>`;
    }

    if (tab === 'charts' && !empty) {
      const F = fState('personal'), sm = all.map(x => ({ id: x.id, date: x.date, amount: x.amount, type: x.type, category: x.category, grp: (S.get(x.category) || {}).group || null, desc: x.desc || '', who: me, src: 'personal', bal: x.bal, bo: x.bo }));
      const R = fRange(F, sm), fl = fApply(sm, F, R), ms = R.ms, lbl = ms.map(shortMonth);
      const pin = ms.map(mm => sumIn(fl.filter(x => App.monthOf(x.date) === mm))), pout = ms.map(mm => sumOut(fl.filter(x => App.monthOf(x.date) === mm)));
      h += filterBar('personal');
      h += analysisHtml(fl, ms, { inName: 'Ingresos', outName: 'Gastos', saveText: 'Ahorro de cada mes (€ y % de lo que entra)', budget: pCfg().budget || {}, gbudget: pCfg().gbudget || {},
        balTitle: 'Saldo de tu cuenta', balPts: personalBalPts(all, R.from).filter(p => p.x <= R.to), balEmpty: 'Se verá cuando importes el extracto del banco (trae el saldo de cada día).' });
      // 7) Tu gasto total por mes
      const tP = pout, tS = ms.map(shareOf), tC = ms.map(contribOf);
      h += `<div class="card vzbox"><b>Tu gasto total por mes</b>${legend([['Personal', 'var(--vzi)'], ['Tu parte de Split', 'var(--vzo)'], ['En la común', 'var(--vz3)']])}
        ${barsSvg(lbl, [{ name: 'Personal', color: 'var(--vzi)', values: tP }, { name: 'Split', color: 'var(--vzo)', values: tS }, { name: 'Común', color: 'var(--vz3)', values: tC }], ms.map((mm, i) => `${monthName(mm)}: personal ${euros(tP[i])} · Split ${euros(tS[i])} · común ${euros(tC[i])} · total ${euros(tP[i] + tS[i] + tC[i])}${pin[i] && pct(tP[i] + tS[i] + tC[i], pin[i]) <= 200 ? ` (${pct(tP[i] + tS[i] + tC[i], pin[i])}% de tus ingresos)` : ''}`), ms.map(mm => 'm:' + mm))}
        <div class="vztip muted">Pasa el dedo para ver cada mes</div></div>`;
    }

    if (tab === 'moves') {
      h += movesTab('personal');
      h += `<div class="btnrow" style="margin-top:10px"><button class="small" id="impP">⬆️ Importar extracto</button><button class="small" id="expP">⬇️ Exportar CSV</button></div>`;
    }

    if (tab === 'budget') {
      h += monthNav(m, 'p');
      const pb = pCfg().budget || {}, bc = catsOf(movs), past = [1, 2, 3].map(k => addMonths(m, -k)).filter(mm => inMonth(mm).length), avgC = {};
      past.forEach(mm => Object.entries(catsOf(inMonth(mm))).forEach(([k, v]) => { avgC[k] = r2((avgC[k] || 0) + v / past.length); }));
      const cats = [...new Set(Object.keys(pb).filter(k => pb[k] > 0).concat(Object.keys(bc)))].sort((a, b) => (bc[b] || 0) - (bc[a] || 0));
      const budT = r2(Object.values(pb).reduce((a, x) => a + (x > 0 ? x : 0), 0)), spentB = r2(Object.keys(pb).filter(k => pb[k] > 0).reduce((a, k) => a + (bc[k] || 0), 0));
      h += `<div class="card"><b>Por supercategoría</b>${groupRows(movs.map(x => Object.assign({}, x, { grp: (S.get(x.category) || {}).group || null })), `m:${m}|`, pCfg().gbudget || {}) || '<div class="muted">Sin gastos este mes.</div>'}</div>`;
      if (budT) h += `<div class="card"><div class="row"><b class="grow">Presupuesto del mes</b><b>${euros(spentB)} <span class="muted">/ ${euros(budT)}</span></b></div>${bar(spentB, 0, budT)}
        <div class="muted" style="font-size:12px;margin-top:4px">${budT - spentB >= 0 ? `Te quedan ${euros(budT - spentB)}` : `Te pasas ${euros(spentB - budT)}`} en las categorías con presupuesto</div></div>`;
      h += cats.length ? `<div class="card list">${cats.map(k => { const sp = bc[k] || 0, bd = pb[k] || 0; return `<div class="item tap" data-pbc="${k}"><div class="emoji">${esc(catOf(k).emoji)}</div><div class="grow">
        <div class="row"><span class="grow ellipsis">${esc(catOf(k).name)}</span><span><b>${euros(sp)}</b>${bd ? ` <span class="muted">/ ${euros(bd)}</span>` : ''}</span></div>${bd ? bar(sp, 0, bd) : ''}
        ${avgC[k] ? `<div class="muted" style="font-size:12px">Tu media: ${euros(avgC[k])}/mes</div>` : ''}</div></div>`; }).join('')}</div>` : '<div class="card empty">Sin gastos este mes.</div>';
      h += `<button class="block" id="pBud">✏️ Editar mi presupuesto</button>`;
    }

    view.innerHTML = h;
    bindMonthNav(view, d => { pMonth = d ? addMonths(pMonth, d) : App.monthOf(App.today()); });
    view.querySelector('#lock').onclick = lock;
    if (tab === 'moves') bindMoves(view, 'personal'); else { bindTips(view, go => drill('personal', go)); bindFilterBar(view, 'personal'); }
    const on = (sel, fn) => { const el = view.querySelector(sel); if (el) el.onclick = fn; };
    on('#pBud', openPBudget); on('#chPin', changePin);
    on('#impP', () => openImport('personal')); on('#impP0', () => openImport('personal')); on('#expP', () => exportMoves('personal'));
    if (view.querySelector('#bioSet')) bioCan().then(ok => { const b = view.querySelector('#bioSet'); if (ok && b) { b.style.display = ''; b.onclick = bioSetup; } });
    view.querySelectorAll('[data-pm]').forEach(el => el.onclick = () => openPMov(all.find(x => x.id === el.dataset.pm)));
    view.querySelectorAll('[data-pbc]').forEach(el => el.onclick = openPBudget);
    if (tab === 'budget') view.querySelectorAll('[data-go]').forEach(el => el.onclick = () => drill('personal', el.dataset.go));
    App.fabAction = () => openPMov(null);
  }
  let pRange = 6, pCat = null, pQuery = '', pFilter = '';
  // Varias líneas sobre los días del mes (null = sin dato). Para el ritmo del mes.
  function mlineSvg(n, series, tips, gos) {
    const W = 340, H = 160, L = 34, B = 20, T = 8, w = W - L - 6, h = H - B - T;
    const max = niceMax(Math.max(1, ...series.flatMap(s => s.values.filter(v => v != null))));
    const X = i => L + i / Math.max(1, n - 1) * w, Y = v => T + h - v / max * h;
    let g = '';
    [0, 0.5, 1].forEach(f => { g += `<line x1="${L}" x2="${W - 6}" y1="${Y(max * f)}" y2="${Y(max * f)}" style="stroke:var(--line)"/><text x="${L - 4}" y="${Y(max * f) + 3}" text-anchor="end">${kfmt(max * f)}</text>`; });
    series.slice().reverse().forEach(s => {
      const d = s.values.map((v, i) => v == null ? '' : `${i && s.values[i - 1] != null ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join('');
      g += `<path d="${d}" fill="none" style="stroke:${s.color}" stroke-width="2" stroke-linejoin="round"${s.dash ? ' stroke-dasharray="4 3"' : ''}/>`;
    });
    [1, 8, 15, 22, n].forEach(dd => { g += `<text x="${X(dd - 1)}" y="${H - 5}" text-anchor="${dd === 1 ? 'start' : dd === n ? 'end' : 'middle'}">${dd}</text>`; });
    const sw = w / n;
    for (let i = 0; i < n; i++) g += `<rect x="${X(i) - sw / 2}" y="${T}" width="${sw}" height="${h}" fill="transparent" class="vzhit" data-tip="${esc(tips[i])}"${gos && gos[i] ? ` data-go="${esc(gos[i])}"` : ''} data-cx="${X(i)}"/>`;
    g += `<line class="vzcross" x1="0" x2="0" y1="${T}" y2="${T + h}" style="stroke:var(--muted);display:none" stroke-width="1"/>`;
    return `<svg viewBox="0 0 ${W} ${H}" class="vz" role="img">${g}</svg>`;
  }
  // Gasto personal. «A medias» crea el gasto en Split pagado por ti (aquí cuenta entero, como dinero que te deben);
  // «De la casa» lo apunta en la común como gasto de la casa y aportación tuya (aquí no suma).
  function openPMov(x) {
    const isNew = !x, me = S.me(), others = App.people().filter(p => p.id !== me);
    let moreCats = false;
    x = x ? Object.assign({}, x) : { id: 'v' + App.uid(), t: 'mov', date: App.today(), amount: '', type: 'out', category: '', desc: '' };
    let isMove = x.type === 'move';
    if (isMove) { x.type = x.dir || 'out'; delete x.dir; }
    const prev = Object.assign({}, x);
    let mode = x.type === 'home' ? 'home' : x.exp ? 'split' : 'mine';
    const sh = App.sheet(`<h3>${isNew ? 'Nuevo' : 'Editar'} · 🔒 Personal</h3>
      <div class="seg"><button data-ty="out">Gasto</button><button data-ty="in">Ingreso</button></div>
      <label>Importe (€)</label><input id="amt" type="text" inputmode="decimal" autocomplete="off" class="amount-input" value="${x.amount ? String(x.amount).replace('.', ',') : ''}" placeholder="0">
      <label>Descripción</label><input id="desc" value="${esc(x.desc || '')}" maxlength="60" autocomplete="off" placeholder="Ej: Gimnasio">
      <div id="cb"><label>Categoría</label><div class="chips" id="cats"></div>
        <label>¿De quién es el gasto?</label><div class="seg"><button data-md="mine">👤 Solo mío</button><button data-md="split">💶 A medias</button><button data-md="home">🏠 De la casa</button></div>
        <div class="note" id="mdHint" style="margin-top:6px"></div></div>
      <div id="ib"><label>Tipo de ingreso</label><div class="chips" id="icats"></div></div>
      <label>Fecha</label><input id="date" type="date" value="${esc(x.date)}">
      <label class="row check-line"><input type="checkbox" id="mv" ${isMove ? 'checked' : ''}> 🔁 Movimiento entre cuentas</label>
      <div class="muted" style="font-size:12px;margin-top:-4px">No cuenta como gasto ni como ingreso. Para traspasos entre tus cuentas, etc.</div>
      <div class="actions">${isNew ? '' : '<button class="danger" id="del">Eliminar</button>'}<button id="cancel">Cancelar</button><button class="primary" id="ok">Guardar</button></div>`);
    const $ = q => sh.querySelector(q);
    const isOut = () => x.type !== 'in';
    const draw = () => {
      sh.querySelectorAll('[data-ty]').forEach(b => b.classList.toggle('on', b.dataset.ty === (isOut() ? 'out' : 'in')));
      sh.querySelectorAll('[data-md]').forEach(b => b.classList.toggle('on', b.dataset.md === mode));
      $('#cb').style.display = isOut() ? '' : 'none'; $('#ib').style.display = isOut() ? 'none' : '';
      $('#icats').innerHTML = isOut() ? '' : App.catChips(x.category, { list: App.incCategories() });
      $('#desc').placeholder = isOut() ? 'Ej: Gimnasio' : 'Ej: Nómina';
      const v = App.num($('#amt').value) || 0, half = others.length ? r2(v * others.length / (others.length + 1)) : 0;
      $('#mdHint').innerHTML = mode === 'split'
        ? `Se apunta en Split pagado por ti y a partes iguales: ${others.map(p => esc(p.name)).join(' y ')} te debe${others.length > 1 ? 'n' : ''} <b>${euros(half)}</b>. Aquí cuenta entero, marcado como dinero que te deben.`
        : mode === 'home'
          ? 'Se apunta en la cuenta común como gasto de la casa (sale en Presupuesto) y como aportación tuya por lo mismo: no crea deuda. Aquí no suma.'
          : 'Solo cuenta en tu parte personal. Nadie más lo ve.';
      const extra = {}; pMovs().forEach(y => { if (y.type === 'out' && y.category) extra[y.category] = (extra[y.category] || 0) + 1; });
      $('#cats').innerHTML = isOut() ? App.catChips(x.category, { collapse: true, open: moreCats, extra }) : '';
      sh.querySelectorAll('[data-cat]').forEach(b => b.onclick = () => { x.category = b.dataset.cat; draw(); });
      sh.querySelectorAll('[data-morecats]').forEach(b => b.onclick = () => { moreCats = true; draw(); });
    };
    sh.querySelectorAll('[data-ty]').forEach(b => b.onclick = () => { const nt = b.dataset.ty === 'in' ? 'in' : (mode === 'home' ? 'home' : 'out'); if ((nt === 'in') !== (x.type === 'in')) x.category = ''; x.type = nt; draw(); });
    sh.querySelectorAll('[data-md]').forEach(b => b.onclick = () => { mode = b.dataset.md; x.type = mode === 'home' ? 'home' : 'out'; draw(); });
    $('#amt').oninput = draw;
    $('#cancel').onclick = App.closeSheet;
    $('#ok').onclick = async () => {
      const v = App.num($('#amt').value);
      if (!(v > 0) && !(prev.amount < 0 && v < 0)) { App.toast('Pon el importe'); return; }
      isMove = $('#mv').checked;
      if (isOut() && !x.category && !isMove) { App.toast('Elige una categoría'); return; }
      if (isMove) mode = 'mine';
      Object.assign(x, { amount: r2(v), desc: $('#desc').value.trim(), date: $('#date').value || App.today() });
      if (!isOut()) { if (!incCatOk(x.category)) x.category = null; mode = 'mine'; }
      const changes = [], desc = x.desc || catOf(x.category).name;
      // Split: crear o actualizar el gasto compartido; quitarlo si ya no es a medias.
      if (mode === 'split') {
        const cur = x.exp && S.get(x.exp), split = {}; App.people().forEach(p => { split[p.id] = true; });
        const e = Object.assign({ id: 'e' + App.uid(), currency: 'EUR', rate: 1, mode: 'equal', split, createdAt: Date.now(),
          group: S.get('g-casa') ? 'g-casa' : (App.groups()[0] || {}).id }, cur || {}, { description: desc, amount: r2(v), paidBy: me, date: x.date, category: x.category });
        changes.push({ kind: 'expense', data: e }); x.exp = e.id;
      } else if (x.exp) { const cur = S.get(x.exp); if (cur) changes.push({ kind: 'expense', data: cur, deleted: true }); delete x.exp; }
      // De la casa: gasto en la común «pagado desde la cuenta de» esta persona (su aportación gemela se crea sola).
      const wantTxn = mode === 'home' && (x.txn || !x.src);
      if (wantTxn) {
        const cur = x.txn && S.get(x.txn);
        const t = Object.assign({ id: 'tx' + App.uid(), type: 'out', createdAt: Date.now() }, cur || {}, { date: x.date, amount: r2(v), category: x.category, description: desc, viaPerson: me });
        changes.push({ kind: 'txn', data: t }); x.txn = t.id;
      } else if (mode !== 'home' && x.txn) { const cur = S.get(x.txn); if (cur) changes.push({ kind: 'txn', data: cur, deleted: true }); delete x.txn; }
      x.type = !isOut() ? 'in' : mode === 'home' ? 'home' : 'out';
      if (isMove) x.move = true; else delete x.move;
      const id = x.id, data = Object.assign({}, x); delete data.id;
      App.closeSheet();
      if (changes.length) S.putMany(changes);
      await vaultPut(id, data);
      App.toast(mode === 'split' ? '💶 Guardado y apuntado en Split' : mode === 'home' && wantTxn ? '🏠 Guardado y apuntado en la común' : 'Guardado (cifrado)');
      void prev;
    };
    if ($('#del')) $('#del').onclick = async () => {
      const it = S.get(x.id), linked = [];
      if (x.exp && S.get(x.exp)) linked.push({ kind: 'expense', data: S.get(x.exp) });
      if (x.txn && S.get(x.txn)) linked.push({ kind: 'txn', data: S.get(x.txn) });
      if (linked.length && !await App.confirmDelete(`¿Eliminar? También se quita ${x.exp ? 'el gasto de Split' : 'el gasto de la cuenta común'}.`)) return;
      App.closeSheet();
      if (!it) return;
      delete V.cache[x.id];
      S.putMany([{ kind: 'vault', data: it, deleted: true }].concat(linked.map(l => Object.assign({ deleted: true }, l))));
      App.toast('Eliminado', { undo: () => { S.putMany([{ kind: 'vault', data: it }].concat(linked)); refreshVault(); } });
    };
    draw();
  }
  function openPBudget() {
    const vals = Object.assign({}, pCfg().budget || {}), gv = pCfg().gbudget || {};
    const sh = App.sheet(`<h3>✏️ Mi presupuesto</h3><div class="muted">Cuánto quieres gastar al mes. Solo lo ves tú.</div>
      <label>Por supercategoría (opcional)</label><div class="list tight">${supers().map(g => `<div class="item"><div class="emoji">${esc(g.emoji)}</div><div class="grow ellipsis">${esc(g.name)}</div>
        <input data-gbv="${g.id}" type="text" inputmode="decimal" autocomplete="off" style="width:96px;text-align:right" placeholder="—" value="${gv[g.id] > 0 ? gv[g.id] : ''}"></div>`).join('')}</div>
      <label>Por categoría</label><div class="list tight" style="margin-top:8px">${App.categories().map(k => `<div class="item"><div class="emoji">${esc(k.emoji)}</div><div class="grow ellipsis">${esc(k.name)}</div>
        <input data-bv="${k.id}" type="text" inputmode="decimal" autocomplete="off" style="width:96px;text-align:right" placeholder="—" value="${vals[k.id] > 0 ? vals[k.id] : ''}"></div>`).join('')}</div>
      <div class="actions"><button id="cancel">Cancelar</button><button class="primary" id="ok">Guardar</button></div>`);
    sh.querySelector('#cancel').onclick = App.closeSheet;
    sh.querySelector('#ok').onclick = async () => {
      const b = {}; sh.querySelectorAll('[data-bv]').forEach(i => { const v = App.num(i.value); if (v > 0) b[i.dataset.bv] = r2(v); });
      const gb = {}; sh.querySelectorAll('[data-gbv]').forEach(i => { const v = App.num(i.value); if (v > 0) gb[i.dataset.gbv] = r2(v); });
      App.closeSheet(); await vaultPut(`vc-${V.pid}`, Object.assign({}, pCfg(), { t: 'cfg', budget: b, gbudget: gb })); App.toast('Guardado (cifrado)');
    };
  }
  function changePin() {
    const sh = App.sheet(`<h3>🔑 Cambiar PIN</h3>
      <input id="p1" type="password" inputmode="numeric" autocomplete="off" placeholder="PIN nuevo" style="text-align:center;font-size:20px;letter-spacing:6px">
      <input id="p2" type="password" inputmode="numeric" autocomplete="off" placeholder="Repite el PIN nuevo" style="text-align:center;font-size:20px;letter-spacing:6px;margin-top:8px">
      <div class="actions"><button id="cancel">Cancelar</button><button class="primary" id="ok">Cambiar</button></div>`);
    sh.querySelector('#cancel').onclick = App.closeSheet;
    sh.querySelector('#ok').onclick = async () => {
      const p1 = sh.querySelector('#p1').value.trim();
      if (p1.length < 4) { App.toast('Mínimo 4 caracteres'); return; }
      if (p1 !== sh.querySelector('#p2').value.trim()) { App.toast('No coinciden'); return; }
      App.closeSheet(); App.toast('⏳ Volviendo a cifrar…');
      await refreshVault();
      const salt = crypto.getRandomValues(new Uint8Array(16)), key = await deriveKey(p1, salt, ITER), changes = [];
      for (const [id, v] of Object.entries(V.cache)) changes.push({ kind: 'vault', data: Object.assign({ id, owner: V.pid }, await seal(key, v.data)) });
      changes.push({ kind: 'vault', data: { id: metaId(V.pid), owner: V.pid, salt: b64(salt), iter: ITER, check: await seal(key, { ok: 1 }) } });
      V.key = key; V.cache = {};
      S.putMany(changes); await refreshVault();
      if (bioGet(V.pid)) { bioDel(V.pid); App.toast('🔑 PIN cambiado · vuelve a activar la huella', { ms: 5000 }); App.render(); } else App.toast('🔑 PIN cambiado');
    };
  }
  App.modules.personal = { render: renderPersonal };

  // ---------- Para Split, Compra e Inicio ----------
  // Gasto pagado desde la cuenta común (formulario de Split o «Terminar compra»).
  App.addCommonExpense = ({ id, date, amount, category, description, purchase }) => {
    const t = { id: id || 'tx' + App.uid(), date: date || App.today(), amount: r2(amount), type: 'out', category, description: description || '', createdAt: Date.now() };
    if (purchase) t.purchase = purchase;
    S.put('txn', t);
    return t;
  };
  function homeCard() {
    const m = App.monthOf(App.today()), t = budgetTotals(m), c = cfg(), today = App.today();
    const soon = bills().filter(b => b.active !== false && dueIn(b, m)).map(b => ({ b, s: billStatus(b, m) }))
      .filter(x => x.s.st === 'due' || (x.s.st === 'soon' && x.s.date <= App.addDays(today, 7)));
    if (!t.cats.length && !c.startDate && !soon.length) return '';
    const left = r2(t.budget - t.spentT - t.pendT);
    const over = t.cats.filter(k => (t.spent[k] || 0) > t.c.budget[k]);
    let h = `<div class="card"><div class="hhead hcard" data-go="budget/month"><span class="grow">💰 ${esc(monthName(m).split(' ')[0])}</span><span class="go">Presupuesto ›</span></div>`;
    if (t.cats.length) h += `<div><b>${euros(t.spentT)}</b> <span class="muted">de ${euros(t.budget)} · ${left >= 0 ? 'quedan ' + euros(left) : '<span class="neg">te pasas ' + euros(-left) + '</span>'}</span></div>${bar(t.spentT, t.pendT, t.budget)}`;
    if (over.length) h += `<div class="muted" style="margin-top:6px">⚠️ Pasado: ${over.slice(0, 3).map(k => esc(catOf(k).name)).join(', ')}</div>`;
    if (c.startDate) h += `<div class="row tap" data-go="common" style="margin-top:8px"><span class="grow">🏦 Cuenta común</span><b>${euros(commonBalance())}</b></div>`;
    soon.slice(0, 3).forEach(x => { h += `<div class="alert tap" data-hb="${x.b.id}" style="margin-top:8px"><div class="emoji">${esc(x.b.emoji || '🧾')}</div><div class="grow"><b>${esc(x.b.name)}</b>
      <div class="muted">${x.s.st === 'due' ? 'Confirma el importe' : 'Día ' + (+x.s.date.slice(8))} · ${x.b.variable ? '≈ ' : ''}${euros(x.s.amount || 0)}</div></div>${x.s.st === 'due' ? '<button class="small primary">Confirmar</button>' : ''}</div>`; });
    return h + `</div>`;
  }
  function bindHome(root) {
    root.querySelectorAll('[data-hb]').forEach(el => el.onclick = ev => { ev.stopPropagation(); openBillMonth(S.get(el.dataset.hb), App.monthOf(App.today())); });
  }

  // ---------- Importar / exportar CSV del banco (ING) ----------
  // Lee el CSV de movimientos de ING (u otro parecido: fecha, descripción, importe…), no duplica lo ya
  // importado (id fijo según fecha, importe, descripción y saldo), propone categoría y deja revisar antes de guardar.
  // Clasificación: 1) reglas aprendidas al corregir, 2) palabras clave de comercios, 3) categoría que trae ING.
  const norm = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
  function splitCsvLine(line, sep) {
    const out = []; let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
      else if (ch === '"') q = true;
      else if (ch === sep) { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out.map(x => x.trim());
  }
  const parseAmount = v => {
    let t = String(v || '').replace(/[€\s ]/g, '').replace('−', '-');
    if (!t) return NaN;
    if (t.includes(',') && t.includes('.')) t = t.lastIndexOf(',') > t.lastIndexOf('.') ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
    else if (t.includes(',')) t = t.replace(',', '.');
    return parseFloat(t);
  };
  const parseDate = v => {
    const t = String(v || '').trim();
    let m = t.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/);
    if (m) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
    m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
  };
  function parseBankCsv(text) {
    const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter(l => l.trim());
    // La cabecera es la primera línea que tiene «importe» y alguna «fecha/valor».
    let hi = -1, sep = ';';
    for (let i = 0; i < Math.min(lines.length, 40); i++) {
      const n = norm(lines[i]);
      if (n.includes('IMPORTE') && /FECHA|VALOR|F\. ?VALOR/.test(n)) { hi = i; break; }
    }
    if (hi < 0) throw new Error('No encuentro la cabecera (columnas Fecha e Importe). ¿Es el CSV de movimientos?');
    const hl = lines[hi];
    sep = [';', ',', '\t'].map(s => [s, hl.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
    const head = splitCsvLine(hl, sep).map(norm);
    const col = re => head.findIndex(h => re.test(h));
    const c = { date: col(/F\.? ?VALOR|FECHA/), cat: col(/^CATEGORIA/), sub: col(/SUBCATEG/), desc: col(/DESCRIP|CONCEPTO/), com: col(/COMENTARIO/), amt: col(/IMPORTE/), bal: col(/SALDO/) };
    if (c.date < 0 || c.amt < 0) throw new Error('Faltan las columnas de fecha o importe');
    const rows = [];
    for (let i = hi + 1; i < lines.length; i++) {
      const f = splitCsvLine(lines[i], sep);
      const date = parseDate(f[c.date]), amount = parseAmount(f[c.amt]);
      if (!date || !isFinite(amount) || !amount) continue;
      rows.push({ date, amount: r2(amount), desc: c.desc >= 0 ? f[c.desc] : '', ingCat: [c.cat >= 0 ? f[c.cat] : '', c.sub >= 0 ? f[c.sub] : ''].filter(Boolean).join(' / '),
        comment: c.com >= 0 ? f[c.com] : '', balance: c.bal >= 0 ? parseAmount(f[c.bal]) : null });
    }
    // Mismo movimiento repetido en el día (dos cafés iguales): se numeran para que no se tomen por duplicados.
    const seen = {};
    rows.forEach(r => { const k = r.date + '|' + r.amount + '|' + norm(r.desc); seen[k] = (seen[k] || 0) + 1; r.n = seen[k]; });
    return rows;
  }
  function hashStr(s) { let h1 = 0x811c9dc5, h2 = 0; for (let i = 0; i < s.length; i++) { h1 = Math.imul(h1 ^ s.charCodeAt(i), 16777619); h2 = (h2 * 31 + s.charCodeAt(i)) | 0; } return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36); }
  const rowId = (acc, r) => (acc === 'personal' ? 'ving' : 'ing') + hashStr([acc, r.date, r.amount, norm(r.desc), r.n].join('|'));

  // Comercio «limpio» para aprender reglas: sin «COMPRA EN», números de tarjeta, fechas…
  function merchantKey(desc) {
    let t = norm(desc).replace(/^(COMPRA|PAGO|PAGO MOVIL|PAGO CON TARJETA|TRANSFERENCIA|RECIBO|BIZUM|ADEUDO|CARGO)( (ENVIADO|RECIBIDO|EMITIDA|RECIBIDA|EN|A|DE)\b)*\s*/g, '')
      .replace(/\b(TARJ\.?|TARJETA)\b.*$/, '').replace(/\d{4,}/g, ' ').replace(/[^A-Z0-9Ñ ]/g, ' ').replace(/\s+/g, ' ').trim();
    return t.split(' ').filter(w => w.length > 1).slice(0, 3).join(' ');
  }
  const KW = [
    [/UBER \*?EATS|GLOVO|JUST EAT|DELIVEROO/, 'c-restaurantes'],
    [/FINQUES/, 'c-alquiler'],
    [/\bTUIO\b/, 'c-seguros'], [/AIGUES DE|AGUAS DE BARCELONA/, 'c-agua'], [/ESCANDINAVA DE ELECTRICIDAD/, 'c-luz'],
    [/ESTANCO|TABAC|EXPENDIDURIA|EXPENDEDURIA/, 'c-tabaco'],
    [/REINTEGRO|CAJERO/, 'c-efectivo'],
    [/TAXDOWN|AJUNT|AYUNTAMIENTO|AGENCIA TRIBUTARIA|\bAEAT\b|HACIENDA|\bDGT\b/, 'c-impuestos'],
    [/SCOOT ALLIANCE|MOTOCAT|AUTO VILARDELL|PLENERGY|COOLTRA/, 'c-coche'],
    [/TRIP\.COM/, 'c-alojamiento'],
    [/BICING|T MOBILITAT|\bTMB\b|\bTFL\b/, 'c-transporte'],
    [/MUY MUCHO/, 'c-muebles'],
    [/SQ \*NUDES|HI CREAM|HELADER/, 'c-cafe'],
    [/XARCUTERIA|XACUTERIA/, 'c-restaurantes'],
    [/GOOGLE PLAY/, 'c-suscripciones'],
    [/MAGORIA|ARANHA/, 'c-deporte'],
    [/VETERINAR|CLINICA VET|MON ANIMAL/, 'c-monchi'],
    [/MERCADONA|LIDL|CARREFOUR|\bDIA\b|ALCAMPO|ALDI|EROSKI|AHORRAMAS|HIPERCOR|EL CORTE INGLES SUPER|SUPERCOR|CONSUM|BONPREU|CAPRABO|SIMPLY|SUPERMERC|FRUTER|CARNICER|PANADER|MAS Y MAS/, 'c-super'],
    [/IBERDROLA|ENDESA|NATURGY|HOLALUZ|OCTOPUS|REPSOL LUZ|TOTALENERGIES|CURENERGIA|LUCERA|PODO/, 'c-luz'],
    [/CANAL DE ISABEL|CANAL ISABEL|AQUALIA|AGUAS DE|EMASESA|AGBAR|EMAYA/, 'c-agua'],
    [/NEDGIA|MADRILENA RED DE GAS|GAS NATURAL|BUTANO/, 'c-gas'],
    [/MOVISTAR|TELEFONICA|VODAFONE|ORANGE|\bDIGI\b|PEPEPHONE|LOWI|\bO2\b|JAZZTEL|MASMOVIL|YOIGO|SIMYO|FINETWORK/, 'c-internet'],
    [/COMUNIDAD (DE )?PROP|CDAD PROP|ADMINISTRACION DE FINCAS/, 'c-comunidad'],
    [/ALQUILER|ARRENDAM|RENTA VIVIENDA/, 'c-alquiler'],
    [/MAPFRE|\bAXA\b|MUTUA|LINEA DIRECTA|ALLIANZ|GENERALI|SANTALUCIA|OCASO|REALE|ZURICH|SEGURO/, 'c-seguros'],
    [/NETFLIX|SPOTIFY|HBO|\bMAX\b|DISNEY|PRIME VIDEO|AMAZON PRIME|APPLE\.COM|ICLOUD|GOOGLE ONE|YOUTUBE|DAZN|FILMIN|AUDIBLE/, 'c-suscripciones'],
    [/REPSOL|CEPSA|\bBP\b|GALP|SHELL|PLENOIL|BALLENOIL|PETRONOR|GASOLINER|ESTACION DE SERVICIO|E\.S\. /, 'c-coche'],
    [/PARKING|APARCAM|EMPARK|TELPARK|AUTOPISTA|PEAJE|VIA T|SER MADRID|EASYPARK/, 'c-parking'],
    [/FARMACIA|PARAFARM|CLINICA|DENTAL|HOSPITAL(?!ET)|OPTICA|FISIO/, 'c-salud'],
    [/RENFE|METRO DE|\bEMT\b|CABIFY|UBER|\bBOLT\b|FREENOW|\bALSA\b|AVLO|OUIGO|IRYO|CONSORCIO TRANSPORTES|TAXI/, 'c-transporte'],
    [/IBERIA|RYANAIR|VUELING|EASYJET|AIR EUROPA|VOLOTEA|TRANSAVIA|LUFTHANSA/, 'c-vuelos'],
    [/BOOKING|AIRBNB|HOTEL|HOSTAL|EXPEDIA|NH HOT|MELIA/, 'c-alojamiento'],
    [/KIWOKO|TIENDANIMAL|ZOOPLUS|VETERINAR|MASCOT|ANIMAL/, 'c-monchi'],
    [/IKEA|LEROY|MAISONS DU MONDE|ZARA HOME|KAVE HOME|CONFORAMA|JYSK/, 'c-muebles'],
    [/BRICO|FERRETER|BAUHAUS|FONTANER|ELECTRICISTA|CERRAJER/, 'c-reparaciones'],
    [/DRUGSTORE|DROGUER|PRIMOR|DRUNI|CLAREL|LIMPIEZA/, 'c-limpieza'],
    [/PELUQUER|BARBER|ESTETICA|SEPHORA|DOUGLAS/, 'c-cuidado'],
    [/ZARA\b|PRIMARK|H&M|HM |MANGO|PULL|BERSHKA|DECATHLON|UNIQLO|NIKE|ADIDAS|SPRINGFIELD|CORTEFIEL|VINTED/, 'c-ropa'],
    [/GIMNASIO|\bGYM\b|BASIC FIT|ALTAFIT|MCFIT|FITNESS|PADEL|DEPORT/, 'c-deporte'],
    [/CINE|YELMO|CINESA|KINEPOLIS|TEATRO|TICKETMASTER|ENTRADAS|FEVER/, 'c-cine'],
    [/STARBUCKS|CAFETER|COFFEE|\bCAFE\b/, 'c-cafe'],
    [/BAR |CERVECER|TABERNA|PUB |COPAS/, 'c-bares'],
    [/RESTAUR|BURGER|MCDONALD|TELEPIZZA|DOMINO|GLOVO|JUST EAT|UBER EATS|DELIVEROO|PIZZ|SUSHI|KEBAB|VIPS|GOIKO|FOSTER|TAPAS|ASADOR|MESON/, 'c-restaurantes'],
    [/AMAZON|AMZN|ALIEXPRESS|EL CORTE INGLES|FNAC|MEDIA ?MARKT|PCCOMPONENTES/, 'c-otros']
  ];
  const KW_IN = [[/NOMINA|SALARIO/, 'i-nomina'], [/BIZUM RECIBIDO/, 'i-bizum'], [/DEVOLUCION|ABONO|REEMBOLSO|REINTEGRO DE|RETROCESION/, 'i-devolucion'],
    [/INTERES|DIVIDENDO|RENDIMIENTO|REMUNERACION|CASHBACK/, 'i-intereses'], [/WALLAPOP|VINTED|MILANUNCIOS/, 'i-ventas']];
  const INGMAP_IN = [[/NOMINA|PENSION/, 'i-nomina'], [/BIZUM/, 'i-bizum'], [/INTERES|RENDIMIENTO|INVERSION/, 'i-intereses'], [/DEVOLUCION|REEMBOLSO/, 'i-devolucion']];
  // Categorías de ING → las vuestras (por si no hay palabra clave).
  const INGMAP = [
    [/BILLETES/, 'c-vuelos'], [/ESTANCO|TABACO/, 'c-tabaco'], [/CAJERO/, 'c-efectivo'], [/IMPUESTO|TASA|MULTA/, 'c-impuestos'], [/CARSHARING/, 'c-transporte'],
    [/SUPERMERCADO|ALIMENTACION/, 'c-super'], [/LUZ|ELECTRICIDAD/, 'c-luz'], [/AGUA/, 'c-agua'], [/\bGAS\b/, 'c-gas'],
    [/TELEFONO|INTERNET|MOVIL|TELECOMUNIC/, 'c-internet'], [/ALQUILER|HIPOTECA/, 'c-alquiler'], [/COMUNIDAD/, 'c-comunidad'], [/SEGURO/, 'c-seguros'],
    [/RESTAURANTE|COMIDA FUERA/, 'c-restaurantes'], [/CAFETERIA/, 'c-cafe'], [/BAR/, 'c-bares'], [/COMBUSTIBLE|GASOLINA|CARBURANTE/, 'c-coche'], [/PARKING|PEAJE/, 'c-parking'],
    [/VEHICULO|MOTOR/, 'c-coche'], [/TRANSPORTE|TAXI/, 'c-transporte'], [/VIAJE|VUELO/, 'c-vuelos'], [/HOTEL|ALOJAMIENTO/, 'c-alojamiento'],
    [/SALUD|FARMACIA|MEDIC|OPTICA|DENTIST/, 'c-salud'], [/ROPA|CALZADO|MODA/, 'c-ropa'], [/DEPORTE|GIMNASIO/, 'c-deporte'], [/CINE|ESPECTACULO|OCIO/, 'c-cine'],
    [/SUSCRIP|TV|STREAMING|MUSICA/, 'c-suscripciones'], [/MASCOTA/, 'c-monchi'], [/MUEBLE|DECORACION/, 'c-muebles'], [/REPARACION|MANTENIMIENTO|BRICOLAJE/, 'c-reparaciones'],
    [/HOGAR|LIMPIEZA|DROGUERIA/, 'c-limpieza'], [/BELLEZA|PELUQUERIA|CUIDADO/, 'c-cuidado'], [/REGALO/, 'c-regalos']
  ];
  // Si la categoría no existe con ese id (p. ej. una creada a mano), se busca por el nombre.
  const NAME_HINT = { 'c-cafe': /CAFE/, 'c-super': /SUPER/, 'c-coche': /COCHE|GASOLINA/, 'c-monchi': /MONCHI|GATA|MASCOTA/ };
  const catOk = id => { if (!id) return null; if (S.get(id)) return id; const re = NAME_HINT[id]; const c = re && App.categories().find(x => re.test(norm(x.name))); return c ? c.id : null; };
  // Saldo final del extracto: el del movimiento más reciente (ING lista del más nuevo al más antiguo).
  function lastBalance(rows) {
    const withB = rows.filter(r => r.balance != null); if (!withB.length) return null;
    const maxD = withB.reduce((a, r) => r.date > a ? r.date : a, ''), cand = withB.filter(r => r.date === maxD);
    const desc = rows[0].date >= rows[rows.length - 1].date;
    return desc ? cand[0] : cand[cand.length - 1];
  }
  // rules: [{ k: «comercio limpio», cat, type: 'in'|'out', person }]
  function classify(r, acc, rules) {
    const d = norm(r.desc + ' ' + (r.comment || '')), key = merchantKey(r.desc), ic = norm(r.ingCat);
    // En la personal, una devolución es un gasto en negativo (resta en su categoría), no un ingreso.
    const refund = acc === 'personal' && r.amount > 0 && /DEVOLUCION|ABONO COMPRA/.test(d);
    const type = r.amount > 0 && !refund ? 'in' : 'out', extra = refund ? { refund: true } : {};
    const rule = (rules || []).find(x => x.k && (x.k === key || d.includes(x.k)) && (x.type || type) === type);
    if (rule) return Object.assign({ type, category: /^__(home|move)$/.test(rule.cat) ? rule.cat : type === 'out' ? catOk(rule.cat) : incCatOk(rule.cat), person: rule.person || null, how: 'regla' }, extra);
    // Traspasos entre tus propias cuentas: ni ingreso ni gasto (salen desmarcados).
    if (acc === 'personal' && (/TRASPASO ENTRE CUENTAS|MOVIMIENTOS EXCLUIDOS/.test(ic) || /^TRASPASO (RECIBIDO|INTERNO|EMITIDO)/.test(d)))
      return { type, category: '__move', person: '__move', how: 'traspaso entre tus cuentas' };
    if (type === 'in') {
      if (acc === 'common') {
        const p = App.people().find(pp => d.includes(norm(pp.name))); if (p) return { type, person: p.id, category: incCatOk('i-aportacion'), how: 'persona' };
        const fx = Object.entries(cfg().contrib || {}).find(([, v]) => Math.abs(v - r.amount) < 0.011);
        if (fx) return { type, person: fx[0], category: incCatOk('i-aportacion'), how: 'importe de su aportación fija' };
      }
      for (const [re, cat] of KW_IN) if (re.test(d) && incCatOk(cat)) return { type, person: null, category: cat, how: 'concepto' };
      for (const [re, cat] of INGMAP_IN) if (re.test(ic) && incCatOk(cat)) return { type, person: null, category: cat, how: 'ING' };
      return { type, person: null, category: null, how: '' };
    }
    for (const [re, cat] of KW) if (re.test(d) && catOk(cat)) return Object.assign({ type, category: cat, how: 'comercio' }, extra);
    if (ic) for (const part of ic.split(' / ').reverse().concat(ic)) for (const [re, cat] of INGMAP) if (re.test(part) && catOk(cat)) return Object.assign({ type, category: cat, how: 'ING' }, extra);
    return Object.assign({ type, category: null, how: '' }, extra);
  }

  // Excel de ING (.xls/.xlsx): se pasa a CSV en el propio móvil con SheetJS (se descarga solo la primera vez que hace falta).
  let xlsxP = null;
  const loadXlsx = () => xlsxP || (xlsxP = new Promise((ok, ko) => {
    if (window.XLSX) return ok(window.XLSX);
    const sc = document.createElement('script');
    sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
    sc.onload = () => ok(window.XLSX); sc.onerror = () => { xlsxP = null; ko(new Error('Para leer Excel hace falta internet la primera vez')); };
    document.head.appendChild(sc);
  }));
  async function fileText(f) {
    const buf = new Uint8Array(await f.arrayBuffer());
    const isXls = /\.xlsx?$/i.test(f.name) || (buf[0] === 0xD0 && buf[1] === 0xCF) || (buf[0] === 0x50 && buf[1] === 0x4B);
    if (!isXls) return null;
    const X = await loadXlsx();
    const wb = X.read(buf, { type: 'array', cellDates: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const pad = n => String(n).padStart(2, '0');
    const cell = v => v instanceof Date ? (d => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`)(new Date(v.getTime() + 12 * 3600000))
      : typeof v === 'number' ? String(v) : String(v == null ? '' : v);
    return X.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' })
      .map(r => r.map(v => { const t = cell(v); return /[;"\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; }).join(';')).join('\n');
  }
  // acc: 'common' | 'personal'
  function openImport(acc) {
    if (acc === 'personal' && !V.key) { App.toast('Abre primero tu parte personal'); return; }
    ensureCats();
    const sh = App.sheet(`<h3>⬆️ Importar movimientos · ${acc === 'common' ? '🏦 Común' : '🔒 Personal'}</h3>
      <div class="muted">En la web de ING: la cuenta → Movimientos → descargar (vale el Excel tal cual o CSV). Lo ya importado no se repite.</div>
      <input type="file" id="file" accept=".csv,.xls,.xlsx,text/csv,text/plain,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" style="display:none">
      <button class="primary block" id="pick" style="margin-top:10px">📄 Elegir el archivo (Excel o CSV)</button>
      <div id="imp"></div>`);
    const $ = x => sh.querySelector(x);
    $('#pick').onclick = () => $('#file').click();
    $('#file').onchange = async ev => {
      const f = ev.target.files[0]; if (!f) return;
      let text;
      try { text = await fileText(f); } catch (e) { App.toast(e.message || 'No se puede leer el archivo'); return; }
      if (text == null) text = await f.text();
      if (text.includes('�')) { try { text = new TextDecoder('windows-1252').decode(await f.arrayBuffer()); } catch (e) { /* sigue con UTF-8 */ } }
      let rows;
      try { rows = parseBankCsv(text); } catch (e) { App.toast(e.message); return; }
      if (!rows.length) { App.toast('No hay movimientos en el archivo'); return; }
      review(sh, acc, rows);
    };
  }
  function review(sh, acc, rows) {
    const $ = x => sh.querySelector(x);
    const c = cfg(), rules = acc === 'common' ? (c.rules || []) : ((pCfg().rules) || []);
    const banked = new Set(txns().map(t => t.bank).filter(Boolean));
    const existing = acc === 'common' ? id => S.has(id) || banked.has(id) : id => !!V.cache[id] || S.has(id);
    const dates = rows.map(r => r.date).sort();
    // Por defecto, desde que empezasteis a usar la app (primer gasto de Split), si el extracto es más antiguo.
    const appStart = App.expenses().reduce((m, e) => !m || e.date < m ? e.date : m, null);
    const def = appStart ? appStart.slice(0, 8) + '01' : dates[0];
    let from = c.importFrom || (def > dates[0] ? def : dates[0]), to = dates[dates.length - 1];
    if (from > to) from = dates[0];
    const near = (a, b, days) => Math.abs(Date.parse(a) - Date.parse(b)) <= days * 86400000;
    const me = S.me(), myIn = txns().filter(t => t.type === 'in' && t.person === me);
    // ¿Es dinero de la casa? Un recibo de la común que te cobran a ti, o una aportación tuya a la común.
    const homeWhy = r => {
      if (acc !== 'personal' || r.amount >= 0) return '';
      if (/DEVOLUCION/.test(norm(r.desc))) return '';
      const a = Math.abs(r.amount), m = App.monthOf(r.date);
      const b = bills().find(x => x.via === me && [m, addMonths(m, -1), addMonths(m, 1)].some(mm => near(r.date, dayOf(mm, x.day), 12))
        && (Math.abs((x.amount || 0) - a) < 0.011 || txns().some(t => t.bill === x.id && Math.abs(t.amount - a) < 0.011 && near(t.date, r.date, 6))));
      if (b) return `recibo «${b.name}» de la común`;
      const t = myIn.find(t => Math.abs(t.amount - a) < 0.011 && near(t.date, r.date, 6));
      if (t) return 'tu aportación a la común';
      const fixed = (cfg().contrib || {})[me];
      if (fixed && Math.abs(fixed - a) < 0.011 && /TRANSF|TRASPASO|BIZUM/.test(norm(r.desc))) return 'tu aportación a la común';
      return '';
    };
    const items = rows.map((r, bo) => {
      const id = rowId(acc, r), cl = classify(r, acc, rules), why = homeWhy(r);
      if (why) Object.assign(cl, { category: '__home', how: why });
      if (why) cl.skip = false;
      return Object.assign({ id, bo, on: !cl.skip, dup: existing(id), cl0: Object.assign({}, cl) }, r, cl);
    });
    // Cuadre con la app: cada movimiento del banco se empareja con su apunte de la app (mismo importe y fecha
    // cercana; los recibos también con importe distinto si es su misma categoría). Lo emparejado no se duplica:
    // se corrige el apunte (fecha e importe del banco). Lo de la app que no aparece en el banco se avisa.
    const appTx = acc === 'common' ? txns().filter(t => t.source !== 'ing' && !t.viaOf && !t.bank && !t.viaPerson && !(t.bill && (S.get(t.bill) || {}).via)) : [];
    const used = new Set();
    // Emparejado global: primero las parejas más claras (misma categoría y fechas más cercanas), sin repetir ninguna.
    const pair = (cands, ok, after) => {
      const pairs = [];
      cands.forEach(it => appTx.forEach(t => {
        if (t.type !== it.type || !ok(it, t)) return;
        const dd = Math.abs(Date.parse(t.date) - Date.parse(it.date)) / 86400000;
        pairs.push({ it, t, sc: dd + (it.type === 'out' && it.category && t.category && it.category !== t.category ? 30 : 0) });
      }));
      pairs.sort((x, y) => x.sc - y.sc).forEach(({ it, t }) => { if (it.match || used.has(t.id)) return; used.add(t.id); it.match = t.id; after(it, t); });
    };
    if (acc === 'common') {
      const live = items.filter(it => !it.dup);
      pair(live, (it, t) => Math.abs(t.amount - Math.abs(it.amount)) < 0.011 && (t.contrib ? periodOf(t) === App.monthOf(it.date) : near(t.date, it.date, t.bill ? 12 : 5))
        && (it.type === 'out' || !t.person || !it.person || t.person === it.person), (it, t) => {
        it.how = 'ya estaba en la app';
        if (it.type === 'out') it.category = t.category || it.category; else if (t.person) it.person = t.person;
      });
      pair(live.filter(it => !it.match && it.type === 'out'), (it, t) => t.bill && t.category === it.category && near(t.date, it.date, 6) && Math.abs(t.amount - Math.abs(it.amount)) <= Math.max(2, Math.abs(it.amount) * 0.3),
        (it, t) => { it.diff = t.amount; it.how = `recibo «${t.description}» de la app`; });
    }
    const dates0 = items.map(it => it.date).sort();
    const notInBank = () => appTx.filter(t => !used.has(t.id) && t.date >= from && t.date <= (to < dates0[dates0.length - 1] ? to : dates0[dates0.length - 1]));
    // Posibles duplicados con Split (gasto de la común ya apuntado en Split): mismo importe ±3 días.
    if (acc === 'common') items.forEach(it => {
      if (it.type !== 'out' || it.dup || it.match) return;
      const e = App.expenses().find(x => Math.abs(expEur(x) - Math.abs(it.amount)) < 0.01 && Math.abs(Date.parse(x.date) - Date.parse(it.date)) <= 3 * 86400000);
      if (e) { it.splitDup = e.id; it.splitAct = 'ask'; }
    });
    // Fila más antigua dentro del periodo (ING va del más nuevo al más antiguo: la última del archivo en esa fecha).
    const startRow = () => { const inR = rows.filter(r => r.date >= from && r.date <= to && r.balance != null); if (!inR.length) return null; const d0 = inR.reduce((a, r) => r.date < a ? r.date : a, inR[0].date); const same = inR.filter(r => r.date === d0); return same[same.length - 1]; };
    // Saldo que tendrá la app: saldo antes del periodo + lo marcado (nuevo o enlazado) + lo de la app que no viene del banco (las aportaciones gemelas se anulan con su gasto).
    const projected = () => {
      const sr = startRow(); if (!sr) return 0;
      const base = r2(sr.balance - sr.amount), d0 = sr.date;
      const sel = items.filter(it => (it.dup || it.match || (it.on && it.splitAct !== 'skip')) && it.date >= d0 && it.date <= to);
      const other = txns().filter(t => t.date >= d0 && t.date <= to && !used.has(t.id) && t.source !== 'ing' && !t.bank);
      return r2(base + sel.reduce((a, it) => a + it.amount, 0) + other.reduce((a, t) => a + (t.type === 'in' ? t.amount : -t.amount), 0));
    };
    let filter = 'todo';
    const opts = cats => `<option value="">❓ Sin categoría</option>` + cats.map(k => `<option value="${k.id}">${esc(k.emoji)} ${esc(k.name)}</option>`).join('');
    const incOpts = opts(App.incCategories()) + `<option value="__move">🔁 Movimiento entre cuentas (no cuenta)</option>`;
    const catOpts = opts(App.categories()) + `<option value="__move">🔁 Movimiento entre cuentas (no cuenta)</option>` + (acc === 'personal' ? `<option value="__home">🏠 De la casa (no cuenta en lo personal)</option>` : '');
    const draw = () => {
      const vis = items.filter(it => !it.dup && it.date >= from && it.date <= to);
      const old = items.filter(it => it.dup).length;
      const todo = vis.filter(it => it.type === 'out' && !it.category || it.splitAct === 'ask');
      const shown = filter === 'todo' ? vis : filter === 'dudas' ? todo : vis.filter(it => it.type === filter);
      const sel = vis.filter(it => it.on && it.splitAct !== 'skip');
      const sum = r2(sel.reduce((a, it) => a + it.amount, 0));
      $('#imp').innerHTML = `<div class="row" style="gap:8px;margin-top:10px"><div class="grow"><label>Desde</label><input type="date" id="from" value="${from}"></div><div class="grow"><label>Hasta</label><input type="date" id="to" value="${to}"></div></div>
        <div class="muted" style="margin:8px 0">${vis.length} movimientos nuevos${old ? ` · ${old} ya importados (se saltan)` : ''} · ${sel.length} marcados (${sum >= 0 ? '+' : ''}${euros(sum)})</div>
        <div class="chips">${[['todo', 'Todos'], ['dudas', `❓ Por revisar (${todo.length})`], ['out', 'Gastos'], ['in', 'Entradas']].map(([k, t]) => `<button data-flt="${k}" class="${filter === k ? 'on' : ''}">${t}</button>`).join('')}</div>
        ${acc === 'common' && startRow() ? `<label class="row check-line"><input type="checkbox" id="useBal" checked> Que el saldo de la común salga del banco: desde el ${esc(App.fmtDate(startRow().date))} con ${euros(r2(startRow().balance - startRow().amount))}</label>` : ''}
        ${acc === 'common' && notInBank().length ? `<div class="alert" style="margin:8px 0"><div class="emoji">⚠️</div><div class="grow"><b>En la app pero no en el banco (${notInBank().length})</b>
          <div class="muted">Puede que aún no se haya cobrado, o que sobre (repetido o mal apuntado). Quita lo que sobre:</div>
          ${notInBank().map(t => `<div class="row" style="margin-top:6px"><span class="grow ellipsis">${esc(App.fmtDate(t.date))} · ${esc(t.description || catOf(t.category).name)} · ${t.type === 'in' ? '+' : '−'}${euros(t.amount)}</span><button class="small" data-nib="${t.id}">Quitar</button></div>`).join('')}</div></div>` : ''}
        ${acc === 'common' && startRow() ? `<div class="muted" style="margin:6px 0;font-size:13px">Con lo marcado, el saldo de la app quedará en <b>${euros(projected())}</b> · banco: <b>${euros(lastBalance(rows).balance)}</b>${Math.abs(projected() - lastBalance(rows).balance) < 0.011 ? ' ✅ cuadra' : ' ⚠️ no cuadra (algo desmarcado o de más)'}</div>` : ''}
        <div class="list tight">${shown.map(it => {
          const i = items.indexOf(it);
          return `<div class="improw${it.on ? '' : ' off'}"><div class="row"><input type="checkbox" data-ion="${i}" ${it.on ? 'checked' : ''}>
            <div class="grow" style="min-width:0"><div class="ellipsis"><b>${esc(it.desc || '(sin concepto)')}</b></div><div class="muted ellipsis" style="font-size:12px">${esc(App.fmtDate(it.date))}${it.ingCat ? ' · ING: ' + esc(it.ingCat) : ''}${it.how ? ' · por ' + it.how : ''}</div></div>
            <b class="${it.amount > 0 ? 'pos' : ''}">${it.amount > 0 ? '+' : ''}${euros(it.amount)}</b></div>
            ${it.type === 'out' ? `<select data-icat="${i}" class="${it.category ? '' : 'need'}">${catOpts}</select>`
              : acc === 'common' ? `<div class="seg" style="margin-top:6px">${App.people().map(p => `<button data-iper="${i}|${p.id}" class="${it.person === p.id ? 'on' : ''}">💰 ${esc(p.name)}</button>`).join('')}<button data-iper="${i}|" class="${!it.person ? 'on' : ''}">Otro ingreso</button></div><select data-icat="${i}">${incOpts}</select>`
              : `<select data-icat="${i}">${incOpts}</select>
                 <input data-idesc="${i}" value="${esc(it.note || '')}" placeholder="Nota (opcional, p. ej. Nómina)" style="margin-top:6px">`}
            ${it.match && it.diff != null ? `<div class="note" style="margin:6px 0 0">⚠️ En la app ponía ${euros(it.diff)} y el banco cobró ${euros(Math.abs(it.amount))}: se corrige el apunte${S.get((S.get(it.match) || {}).bill) && !S.get(S.get(it.match).bill).variable ? ' y el recibo fijo pasa a ' + euros(Math.abs(it.amount)) : ''}.</div>` : it.match ? `<div class="muted" style="font-size:12px;margin-top:4px">🔗 Ya estaba en la app: se enlaza con el banco (fecha e importe del banco), no se duplica</div>` : ''}
            ${it.splitDup ? `<div class="note" style="margin:6px 0 0">⚠️ Parece ya apuntado en Split: «${esc((S.get(it.splitDup) || {}).description || '')}» ${esc(App.fmtDate((S.get(it.splitDup) || {}).date || it.date))}
              <div class="seg" style="margin-top:6px"><button data-isd="${i}|move" class="${it.splitAct === 'move' ? 'on' : ''}">Pasar a la común</button><button data-isd="${i}|both" class="${it.splitAct === 'both' ? 'on' : ''}">Dejar los dos</button><button data-isd="${i}|skip" class="${it.splitAct === 'skip' ? 'on' : ''}">No importar</button></div></div>` : ''}
          </div>`;
        }).join('') || '<div class="muted" style="padding:10px">Nada que mostrar con este filtro.</div>'}</div>
        <div class="actions"><button id="cancel">Cancelar</button><button class="primary" id="go">Importar ${sel.length}</button></div>`;
      $('#imp').querySelectorAll('[data-icat]').forEach(s => { s.value = items[+s.dataset.icat].category || ''; s.onchange = () => { const it = items[+s.dataset.icat]; it.category = s.value || null; it.how = 'tú'; if (it.type === 'out') s.classList.toggle('need', !s.value); }; });
      $('#imp').querySelectorAll('[data-ion]').forEach(x => x.onchange = () => { items[+x.dataset.ion].on = x.checked; draw(); });
      $('#imp').querySelectorAll('[data-iper]').forEach(b => b.onclick = () => { const [i, p] = b.dataset.iper.split('|'), it = items[+i]; it.person = p || null; it.how = 'tú'; if (p && !it.category) it.category = incCatOk('i-aportacion'); draw(); });
      $('#imp').querySelectorAll('[data-imv]').forEach(b => b.onclick = () => { const [i, v] = b.dataset.imv.split('|'); items[+i].category = v || null; items[+i].how = 'tú'; draw(); });
      $('#imp').querySelectorAll('[data-idesc]').forEach(x => x.oninput = () => { items[+x.dataset.idesc].note = x.value; });
      $('#imp').querySelectorAll('[data-isd]').forEach(b => b.onclick = () => { const [i, a] = b.dataset.isd.split('|'); items[+i].splitAct = a; draw(); });
      $('#imp').querySelectorAll('[data-flt]').forEach(b => b.onclick = () => { filter = b.dataset.flt; draw(); });
      $('#imp').querySelectorAll('[data-nib]').forEach(b => b.onclick = () => { const t = S.get(b.dataset.nib); if (t) { S.remove('txn', t); const k = appTx.indexOf(t); if (k >= 0) appTx.splice(k, 1); App.toast('Quitado'); draw(); } });
      $('#from').onchange = () => { from = $('#from').value || dates[0]; draw(); };
      $('#to').onchange = () => { to = $('#to').value || dates[dates.length - 1]; draw(); };
      $('#cancel').onclick = App.closeSheet;
      $('#go').onclick = () => save(acc, items.filter(it => !it.dup && it.on && it.splitAct !== 'skip' && it.date >= from && it.date <= to), rows, from, $('#useBal') && $('#useBal').checked, items, startRow());
    };
    draw();
  }
  async function save(acc, list, rows, from, useBal, all, sr) {
    if (!list.length) { App.toast('No hay nada marcado'); return; }
    if (list.some(it => it.splitAct === 'ask')) { App.toast('Decide qué hacer con los posibles duplicados de Split (⚠️)'); return; }
    // Reglas aprendidas: lo que has corregido tú (comercio → categoría o persona).
    const learned = [];
    all.filter(it => it.how === 'tú').forEach(it => {
      const k = merchantKey(it.desc); if (!k || k.length < 3) return;
      // Conceptos genéricos (traspasos, transferencias, bizums…) no sirven como regla: cada uno es distinto.
      if (/^(TRASPASO|TRANSFERENCIA|INTERNACIONAL|BIZUM|INGRESO|DEVOLUCION|REINTEGRO|INTERNO|RECIBO PAYPAL|PAYPAL)/.test(k) || /^(TRASPASO|TRANSFERENCIA|BIZUM|INGRESO|DEVOLUCION)/.test(norm(it.desc))) return;
      if (it.type === 'out' && it.category && it.category !== it.cl0.category) learned.push({ k, cat: it.category, type: 'out' });
      if (it.type === 'in' && ((acc === 'common' && it.person !== it.cl0.person) || it.category !== it.cl0.category)) learned.push({ k, person: acc === 'common' ? it.person : undefined, cat: it.category || undefined, type: 'in' });
    });
    const merge = (old, add) => { const m = {}; (old || []).concat(add).forEach(r => { m[r.type + '|' + r.k] = r; }); return Object.values(m).slice(-500); };
    if (acc === 'common') {
      const changes = [], c = cfg();
      list.forEach(it => {
        // Ya estaba en la app: se corrige y se enlaza con su fila del banco.
        if (it.match && S.get(it.match)) {
          const cur = S.get(it.match), amt = r2(Math.abs(it.amount));
          const upd = Object.assign({}, cur, { date: it.date, amount: amt, bank: it.id });
          if (it.type === 'out' && it.category) upd.category = it.category; if (it.type === 'in' && it.person) upd.person = it.person;
          changes.push({ kind: 'txn', data: upd });
          const b = cur.bill && S.get(cur.bill);
          if (b && !b.variable && Math.abs((b.amount || 0) - amt) > 0.004) changes.push({ kind: 'bill', data: Object.assign({}, b, { amount: amt }) });
          return;
        }
        const t = { id: it.id, date: it.date, amount: r2(Math.abs(it.amount)), type: it.type, description: it.desc, source: 'ing', createdAt: Date.now() };
        const mv = it.category === '__move' || it.person === '__move';
        if (mv) t.transfer = true;
        else if (it.type === 'out') t.category = it.category || (S.get('c-otros') ? 'c-otros' : null);
        else { if (it.person) t.person = it.person; if (it.category) t.category = it.category; }
        changes.push({ kind: 'txn', data: t });
        // Aportación real de alguien: sustituye a la fija de ese mes (para no contarla dos veces).
        if (it.type === 'in' && it.person && it.person !== '__move') {
          const cid = `ctb-${it.person}-${App.monthOf(it.date)}`, cur = S.get(cid);
          if (!all.some(x => x.match === cid)) changes.push({ kind: 'txn', data: cur || { id: cid, date: it.date, amount: 0, type: 'in', person: it.person, contrib: true }, deleted: true });
        }
        if (it.splitAct === 'move' && S.get(it.splitDup)) changes.push({ kind: 'expense', data: S.get(it.splitDup), deleted: true });
      });
      const patch = { rules: merge(c.rules, learned), importFrom: c.importFrom || from };
      if (useBal && sr) { patch.startDate = sr.date; patch.startBalance = r2(sr.balance - sr.amount); }
      changes.push({ kind: 'moneycfg', data: Object.assign({ id: CFG_ID }, c, patch) });
      S.putMany(changes);
    } else {
      App.toast('⏳ Cifrando…');
      for (const it of list) {
        const home = it.type === 'out' && it.category === '__home', mv = it.category === '__move';
        await vaultPut(it.id, { t: 'mov', date: it.date, amount: r2(Math.abs(it.amount)) * (it.refund ? -1 : 1), type: home ? 'home' : it.type, move: mv || undefined, category: mv || home ? null : it.type === 'out' ? (it.category || 'c-otros') : (it.category || null), desc: it.note || it.desc, src: 'ing', bal: it.balance != null && isFinite(it.balance) ? it.balance : undefined, bo: it.bo });
      }
      const pc = pCfg();
      await vaultPut(`vc-${V.pid}`, Object.assign({}, pc, { t: 'cfg', rules: merge(pc.rules, learned) }));
    }
    App.closeSheet();
    App.toast(`✅ ${list.length} movimiento${list.length === 1 ? '' : 's'} importado${list.length === 1 ? '' : 's'}${learned.length ? ` · ${learned.length} regla${learned.length === 1 ? '' : 's'} aprendida${learned.length === 1 ? '' : 's'}` : ''}`);
  }
  // Exportar con columnas como las de ING (se abre bien en Excel).
  function exportMoves(acc) {
    const q = v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const fmt = d => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
    const list = acc === 'common' ? txns().map(t => ({ date: t.date, cat: t.transfer ? 'Movimiento entre cuentas' : t.type === 'in' ? 'Aportación' + (t.person ? ' ' + ((App.person(t.person) || {}).name || '') : '') : catOf(t.category).name, desc: t.description, amount: t.type === 'in' ? t.amount : -t.amount }))
      : pMovs().map(x => ({ date: x.date, cat: x.type === 'in' ? 'Ingreso' : x.type === 'home' ? 'De la casa (cuenta común)' : catOf(x.category).name, desc: x.desc, amount: x.type === 'in' ? x.amount : -x.amount }));
    const rows = [['F. VALOR', 'CATEGORÍA', 'DESCRIPCIÓN', 'IMPORTE (€)']].concat(list.sort((a, b) => b.date.localeCompare(a.date)).map(x => [fmt(x.date), x.cat, x.desc || '', String(r2(x.amount)).replace('.', ',')]));
    const blob = new Blob(['﻿' + rows.map(r => r.map(q).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${acc === 'common' ? 'cuenta-comun' : 'personal'}-${App.today()}.csv`; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  // Para pruebas y para afinar reglas con los extractos reales.
  // importText: abre la revisión con un texto CSV (para pruebas).
  App.bankCsv = { parseBankCsv, classify, merchantKey, rowId, importText: (acc, text) => { openImport(acc); const sh = document.querySelector('.sheet:last-of-type') || document.querySelector('.sheet'); review(sh, acc, parseBankCsv(text)); } };

  App.explore = { movesTab, bindMoves, filterBar, bindFilterBar, fState, fRange, fApply, scopeMovs, drill, groupRows, hbarsHtml, barsSvg, stackSvg, legend, bindTips, gInfo, gColor, supers, gOf };
  App.cuentas = { homeCard, bindHome, runAuto, openTxn, openBill, openBillMonth, commonBalance, spentByCat, cfg, putCfg, openBudgetEditor, openCommonSetup, openImport };
})();
