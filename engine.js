// Reservoir operation engine (zones, guide curve, prioritised rules, routing) used by HEC-ResSim Web Runner.
// Written from scratch after the concepts in the HEC-ResSim User's Manual; it is not HEC-ResSim.
// Like HEC-ResSim, flows are instantaneous values at times[i] and storage changes by the mean of the flows at both ends of a step.
(function (root) {
  'use strict';
  const HOUR = 3600000;
  // vol: volume of one storage unit in flow-units·seconds; evap: depth units per length unit
  const UNITS = {
    SI: { len: 'm', q: 'm³/s', stor: 'MCM', area: 'km²', evap: 'mm', vol: 1e6, evapDiv: 1000 },
    EN: { len: 'ft', q: 'cfs', stor: 'ac-ft', area: 'acre', evap: 'in', vol: 43560, evapDiv: 12 },
  };
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  class ModelError extends Error { constructor(code, ...args) { super([code, ...args].join(' ')); this.code = code; this.args = args; } }

  // linear interpolation in [[x, ..., y]] by column; clamped below, clamped or extended above
  function lerp(tab, x, cx, cy, extend) {
    const n = tab.length;
    if (!n) return 0;
    if (n === 1 || x <= tab[0][cx]) return tab[0][cy];
    let i = 1;
    if (x >= tab[n - 1][cx]) { if (!extend) return tab[n - 1][cy]; i = n - 1; } else { let a = 0, b = n - 1; while (b - a > 1) { const m = (a + b) >> 1; if (tab[m][cx] <= x) a = m; else b = m; } i = b; }
    const p = tab[i - 1], q = tab[i], d = q[cx] - p[cx];
    return d > 0 ? p[cy] + (x - p[cx]) / d * (q[cy] - p[cy]) : q[cy];
  }
  // conic interpolation between rows [elev, area, storage]; scaled so that it meets the table at both ends
  const cone = (p, q, t) => { const a = Math.sqrt(p[1]), b = Math.sqrt(q[1]), c = a + (b - a) * t, v = (x, h) => h * (p[1] + x * x + a * x) / 3, w = v(b, 1); return p[2] + (q[2] - p[2]) * (w > 0 ? v(c, t) / w : t); };
  const row = (tab, x, c) => { let a = 0, b = tab.length - 1; while (b - a > 1) { const m = (a + b) >> 1; if (tab[m][c] <= x) a = m; else b = m; } return a; };
  const conicStor = (tab, e) => { const i = row(tab, e, 0); return cone(tab[i], tab[i + 1], (e - tab[i][0]) / (tab[i + 1][0] - tab[i][0])); };
  const conicElev = (tab, s) => { const i = row(tab, s, 2), p = tab[i], q = tab[i + 1]; let a = 0, b = 1; for (let k = 0; k < 45; k++) { const m = (a + b) / 2; if (cone(p, q, m) < s) a = m; else b = m; } return p[0] + (q[0] - p[0]) * (a + b) / 2; };
  // seasonal table [["MM-DD", value]] repeated every year, linear between dates; a value holds at 24:00 of its date, as in HEC-ResSim
  const CUM = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const mdDay = (s) => { const m = /^(\d{1,2})-(\d{1,2})$/.exec(String(s).trim()); return m && m[1] >= 1 && m[1] <= 12 && m[2] >= 1 && m[2] <= 31 ? CUM[m[1] - 1] + +m[2] : NaN; };
  const yearDay = (t) => { const d = new Date(t), m = d.getUTCMonth(), day = m === 1 ? Math.min(d.getUTCDate(), 28) : d.getUTCDate(); return CUM[m] + day - 1 + (d.getUTCHours() + d.getUTCMinutes() / 60) / 24; };
  function seasonal(tab, t) {
    if (tab.length === 1) return tab[0][1];
    const p = tab.map(([d, v]) => [mdDay(d), v]).sort((a, b) => a[0] - b[0]), x = yearDay(t), last = p[p.length - 1];
    return lerp([[last[0] - 365, last[1]], ...p, [p[0][0] + 365, p[0][1]]], x, 0, 1);
  }
  const DAYS = [31, 28.25, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

  // values of a regular series { start, interval (min), values, inst } at times; NaN = no data. values[k] belongs to
  // start + (k+1)·interval. Instantaneous data no finer than the step are interpolated, anything else is averaged over the step.
  function resample(s, times, dtH) {
    if (s.inst && s.interval >= dtH * 60 - 1e-9) return Float64Array.from(times, t => {
      const x = (t - s.start) / (s.interval * 60000) - 1, i = Math.floor(x + 1e-9), f = x - i;
      if (i < -1 || i >= s.values.length) return NaN;
      if (i < 0) return s.values[0];
      return f < 1e-6 ? s.values[i] : s.values[i] + f * ((i + 1 < s.values.length ? s.values[i + 1] : NaN) - s.values[i]);
    });
    const step = s.interval * 60000, out = new Float64Array(times.length);
    for (let i = 0; i < times.length; i++) {
      const b = times[i], a = b - dtH * HOUR; let sum = 0, w = 0;
      for (let k = Math.max(0, Math.floor((a - s.start) / step)); k < s.values.length && s.start + k * step < b; k++) {
        const ov = Math.min(b, s.start + (k + 1) * step) - Math.max(a, s.start + k * step), v = s.values[k];
        if (ov > 0 && !Number.isNaN(v)) { sum += v * ov; w += ov; }
      }
      out[i] = w > 0 ? sum / w : NaN;
    }
    return out;
  }

  // channel routing, one step at a time; starts in steady state with the first flow given
  function router(down, dtH) {
    const m = down && down.method || 'null';
    if (m === 'lag') {
      const k = Math.max(0, down.lag || 0) / dtH, i = Math.floor(k), f = k - i, h = [];
      return (q) => { h.push(q); const n = h.length - 1, at = (j) => h[Math.max(0, n - j)]; return at(i) * (1 - f) + at(i + 1) * f; };
    }
    if (m === 'muskingum') {
      const n = Math.max(1, Math.round(down.n || 1)), K = (down.K || 0) / n, X = down.X || 0;
      if (!(K > 0)) return (q) => q;
      const D = 2 * K * (1 - X) + dtH, c0 = (dtH - 2 * K * X) / D, c1 = (dtH + 2 * K * X) / D, c2 = (2 * K * (1 - X) - dtH) / D;
      let st = null;
      return (q) => { if (!st) st = Array.from({ length: n }, () => [q, q]); for (const s of st) { const o = c0 * q + c1 * s[0] + c2 * s[1]; s[0] = q; s[1] = o; q = o; } return q; };
    }
    if (m === 'coef') { const c = down.coef && down.coef.length ? down.coef : [1], h = []; return (q) => { h.push(q); const n = h.length - 1; return c.reduce((a, v, j) => a + v * h[Math.max(0, n - j)], 0); }; }
    return (q) => q;
  }

  function order(nodes) {
    const by = new Map(nodes.map(n => [n.id, n])), state = new Map(), out = [];
    const visit = (n) => {
      if (state.get(n.id) === 2) return;
      if (state.get(n.id) === 1) throw new ModelError('cycle', n.name);
      state.set(n.id, 1);
      for (const u of nodes) if (u.down && u.down.to === n.id) visit(u);
      state.set(n.id, 2); out.push(n);
    };
    for (const n of nodes) { if (n.down && n.down.to && !by.has(n.down.to)) throw new ModelError('noNode', n.name, n.down.to); visit(n); }
    return out;
  }

  const rising = (tab, c, strict) => tab.every((r, i) => num(r[c]) && (!i || (strict ? r[c] > tab[i - 1][c] : r[c] >= tab[i - 1][c])));
  function validate(model) {
    if (!model || !Array.isArray(model.nodes) || !model.nodes.length) throw new ModelError('noModel');
    if (!UNITS[model.units]) throw new ModelError('units', model.units);
    const ids = new Set();
    for (const n of model.nodes) {
      if (n.id == null || ids.has(n.id)) throw new ModelError('dupId', n.id);
      ids.add(n.id);
      if (n.type !== 'reservoir') continue;
      if (!Array.isArray(n.pool) || n.pool.length < 2 || !rising(n.pool, 0, true) || !rising(n.pool, 2, true) || !n.pool.every(r => num(r[1]) && r[1] >= 0)) throw new ModelError('pool', n.name);
      for (const o of n.outlets || []) if (!o.table.length || !rising(o.table, 0, true) || !rising(o.table, 1, false) || o.table[0][1] < 0) throw new ModelError('outlet', n.name, o.name);
      if (!(n.opsets || []).length) throw new ModelError('noOps', n.name);
      for (const s of n.opsets) {
        if (!s.zones.length || !s.zones.some(z => z.name === s.guide)) throw new ModelError('guide', n.name, s.name);
        for (const z of s.zones) {
          if (!z.levels.length || z.levels.some(l => Number.isNaN(mdDay(l[0])) || !num(l[1]))) throw new ModelError('zone', n.name, z.name);
          for (const r of z.rules || []) if (!s.rules.some(x => x.name === r)) throw new ModelError('noRule', n.name, r);
        }
        for (const r of s.rules) {
          const down = /^down/.test(r.type), tab = r.by && r.by !== 'const' && !down;
          if (tab ? !(r.table || []).length || r.table.some(x => !num(x[1]) || (r.by === 'date' ? Number.isNaN(mdDay(x[0])) : !num(x[0]))) || (r.by !== 'date' && !rising(r.table, 0, true)) : !num(r.value)) throw new ModelError('rule', n.name, r.name);
          if (down && !model.nodes.some(x => x.id === r.at)) throw new ModelError('noNode', r.name, r.at);
        }
      }
    }
  }

  /* run(model, { alternative, series, start, end (ms), dt (hours), scale }) → { times, dtH, nodes: { id: result }, warnings } */
  function run(model, o) {
    validate(model);
    const U = UNITS[model.units], alt = o.alternative || {}, dtH = o.dt, dtS = dtH * 3600, warnings = [];
    const warn = (code, ...args) => warnings.push({ code, args });
    const nL = o.lookback && o.lookback < o.start ? Math.round((o.start - o.lookback) / (dtH * HOUR)) : 0, t0 = o.start - nL * dtH * HOUR;
    const n = Math.round((o.end - o.start) / (dtH * HOUR)) + nL; // steps 0 … nL−1 are the lookback period
    if (!(n > nL)) throw new ModelError('window');
    if (n > 200000) throw new ModelError('tooLong', n);
    const times = Array.from({ length: n }, (_, i) => t0 + (i + 1) * dtH * HOUR);
    const month = times.map(t => new Date(t - 1).getUTCMonth());
    const nodes = order(model.nodes), by = new Map(nodes.map(x => [x.id, x])), up = new Map(nodes.map(x => [x.id, nodes.filter(u => u.down && u.down.to === x.id).map(u => u.id)]));
    const scale = o.scale == null ? 1 : o.scale;

    // local inflow and diversion demand of every node
    const local = {}, local0 = {}, demand = {};
    const pick = (name, at) => { const x = name && (o.series || {})[name]; return x ? resample(x, at, dtH) : null; };
    for (const nd of nodes) {
      const f = (alt.inflows || {})[nd.id] || nd.inflow, s = f && f.series ? (o.series || {})[f.series] : null;
      if (f && f.series && !s) warn('noSeries', nd.name, f.series);
      if (s) {
        const q0 = resample(s, [t0, ...times], dtH), q = q0.slice(1), k = (f.factor == null ? 1 : f.factor) * scale; let miss = 0;
        local[nd.id] = q.map(v => { if (Number.isNaN(v)) { miss++; return 0; } return v * k; });
        local0[nd.id] = Number.isNaN(q0[0]) ? local[nd.id][0] : q0[0] * k;
        if (miss) warn('gaps', nd.name, f.series, miss, n);
      } else { local[nd.id] = new Float64Array(n); local0[nd.id] = 0; }
      demand[nd.id] = nd.type !== 'reservoir' && nd.divert && nd.divert.monthly ? Float64Array.from(month, m => nd.divert.monthly[m] || 0) : null;
      const d = nd.down;
      if (d && d.to && d.method === 'muskingum') { const K = d.K / Math.max(1, d.n || 1); if (dtH < 2 * K * (d.X || 0) || dtH > 2 * K * (1 - (d.X || 0))) warn('muskingum', nd.name, d.K, d.n || 1, d.X || 0, dtH); }
    }

    // passes the whole network; release(nd, i, q) is the outflow of a reservoir
    function linear(release, div) {
      const rt = new Map(nodes.map(x => [x.id, router(x.down, dtH)])), out = {}, link = {};
      for (const x of nodes) { out[x.id] = new Float64Array(n); link[x.id] = new Float64Array(n); }
      for (let i = 0; i < n; i++) for (const x of nodes) {
        let q = local[x.id][i]; for (const u of up.get(x.id)) q += link[u][i];
        if (x.type === 'reservoir') q = release(q); else if (demand[x.id]) q = div(q, demand[x.id][i]);
        out[x.id][i] = q; link[x.id][i] = rt.get(x.id)(q);
      }
      return out;
    }
    const unreg = linear(q => q, (q, d) => q - Math.min(d, Math.max(0, q)));

    // ---------- reservoirs ----------
    const R = {}, res = {};
    const reservoirs = nodes.filter(x => x.type === 'reservoir');
    for (const nd of reservoirs) {
      const setName = (alt.ops || {})[nd.id], set = nd.opsets.find(s => s.name === setName) || nd.opsets[0];
      if (setName && set.name !== setName) warn('noOpset', nd.name, setName);
      const gi = set.zones.findIndex(z => z.name === set.guide), inactive = set.zones.findIndex(z => z.inactive);
      const lev = set.zones.map(z => Float64Array.from(times, t => seasonal(z.levels, t)));
      for (let k = 1; k < lev.length; k++) if (lev[k].some((v, i) => v > lev[k - 1][i] + 1e-9)) warn('zoneOrder', nd.name, set.zones[k].name, set.zones[k - 1].name);
      const conic = nd.conic && nd.pool, S = (e) => e <= nd.pool[0][0] ? nd.pool[0][2] : conic && e < conic[conic.length - 1][0] ? conicStor(conic, e) : lerp(nd.pool, e, 0, 2, true), E = (s) => conic && s > conic[0][2] && s < conic[conic.length - 1][2] ? conicElev(conic, s) : lerp(nd.pool, s, 2, 0, true), A = (e) => lerp(nd.pool, e, 0, 1);
      const cap = (kind) => { const l = (nd.outlets || []).filter(x => (x.kind === 'uncontrolled') === kind); return (e) => { let q = 0; for (const x of l) q += e < x.table[0][0] ? 0 : lerp(x.table, e, 0, 1); return q; }; };
      const lim = (k) => { const l = (nd.outlets || []).filter(x => x.kind !== 'uncontrolled'); return l.length && l.every(x => num(x[k])) ? l.reduce((a, x) => a + x[k], 0) * dtH : Infinity; }; // rate limits of the gates, per step
      let e0 = (alt.start || {})[nd.id]; const eL = pick((alt.lookbackElev || {})[nd.id], [t0, ...times]), qL = pick((alt.lookbackRelease || {})[nd.id], [t0, ...times]);
      if (nL && eL && num(eL[0])) e0 = eL[0];
      if (!num(e0)) e0 = seasonal(set.zones[gi].levels, t0);
      const floor = nd.pool[0][0], top = nd.pool[nd.pool.length - 1][0];
      if (e0 < floor || e0 > top) warn('startElev', nd.name, e0);
      e0 = Math.min(top, Math.max(floor, e0));
      R[nd.id] = { nd, set, gi, inactive, lev, S, E, A, capU: cap(true), capC: cap(false), s0: S(e0), s: S(e0), prev: num((alt.startRelease || {})[nd.id]) ? alt.startRelease[nd.id] : null, over: 0, eL, qL, prevC: null, up: lim('rateUp'), down: lim('rateDown') };
      const arr = () => new Float64Array(n);
      res[nd.id] = { type: 'reservoir', inflow: arr(), outflow: arr(), spill: arr(), elev: arr(), stor: arr(), loss: arr(), guide: lev[gi], levels: lev, zone: new Int16Array(n), reason: new Array(n), target: arr(), outlets: (nd.outlets || []).map(x => ({ name: x.name, kind: x.kind, q: arr() })), opset: set, unreg: unreg[nd.id], startElev: e0, local: local[nd.id] };
    }
    for (const nd of nodes) if (nd.type !== 'reservoir') res[nd.id] = { type: 'junction', outflow: new Float64Array(n), total: new Float64Array(n), local: local[nd.id], demand: demand[nd.id], diverted: demand[nd.id] ? new Float64Array(n) : null, unreg: unreg[nd.id] };

    // ---------- downstream control: flow at the control point = local part + unit response * releases ----------
    const needs = reservoirs.some(nd => R[nd.id].set.rules.some(r => /^down/.test(r.type)));
    const noRel = needs ? linear(() => 0, (q, d) => q - d) : null;
    const resp = {}; // resp[control][reservoir] = { h, H }
    const response = (from, to) => {
      const path = []; let x = from;
      while (x && x.id !== to) { path.push(x); x = x.down && by.get(x.down.to); if (x && x.id !== to && x.type === 'reservoir') return null; }
      if (!x || from.id === to) return null;
      const rt = path.map(p => router(p.down, dtH)), h = [], H = []; let sum = 0;
      rt.forEach(f => f(0));
      for (let k = 0; k < Math.max(400, Math.ceil(1200 / dtH)) && sum < 0.995; k++) { let q = k ? 0 : 1; for (const f of rt) q = f(q); h.push(q); sum += q; H.push(sum); }
      return { h, H, travel: h.reduce((a, v, k) => a + v * k, 0) / sum };
    };
    for (const nd of reservoirs) {
      const used = new Set(R[nd.id].set.zones.flatMap(z => z.rules || []));
      for (const r of R[nd.id].set.rules) if (/^down/.test(r.type)) {
        resp[r.at] = resp[r.at] || Object.fromEntries(reservoirs.map(x => [x.id, response(x, r.at)]).filter(x => x[1]));
        if (!resp[r.at][nd.id] && used.has(r.name)) warn('notDown', nd.name, r.name, by.get(r.at).name);
      }
    }
    // flow expected at the control point k steps ahead without this reservoir;
    // the other reservoirs are taken to hold the last release already decided
    const ahead = (at, me, i, k) => {
      let q = noRel[at][Math.min(n - 1, i + k)];
      for (const id in resp[at]) {
        if (id === me) continue;
        const { h } = resp[at][id], out = res[id].outflow, last = R[id].done === i ? i : i - 1;
        if (last >= 0) for (let j = 0; j < h.length; j++) q += h[j] * out[Math.max(0, Math.min(last, i + k - j))];
      }
      return q;
    };
    const rate = (r, st) => r.by !== 'release' ? r.value : r.step ? r.table[Math.max(0, r.table.filter(x => x[0] <= st.prev + 1e-6).length - 1)][1] : lerp(r.table, st.prev, 0, 1); // change per hour
    function ruleLimit(r, st, i, inflow, elev) {
      const at = () => !r.by || r.by === 'const' ? r.value : r.by === 'date' ? seasonal(r.table, times[i]) : lerp(r.table, r.by === 'elev' ? elev : inflow, 0, 1);
      if (r.type === 'max') return [0, at()];
      if (r.type === 'min') return [at(), Infinity];
      if (r.type === 'spec') { const v = at(); return [v, v]; }
      if (r.type === 'incr') return [0, st.prev + rate(r, st) * dtH];
      if (r.type === 'decr') return [Math.max(0, st.prev - rate(r, st) * dtH), Infinity];
      const u = (resp[r.at] || {})[st.nd.id];
      if (!u) return null;
      // The release is set from the flow expected one mean travel time ahead, which is how HEC-ResSim's releases come out:
      // the flow at the control point then keeps the limit as long as the local flow changes steadily.
      const max = r.type === 'downmax', k = Math.floor(u.travel + 1e-6), w = u.travel - k < 1e-6 ? 0 : u.travel - k;
      const free = (j) => ahead(r.at, st.nd.id, i, Math.min(j, n - 1 - i));
      let q = r.value - (w ? free(k) * (1 - w) + free(k + 1) * w : free(k));
      q = Math.max(0, q);
      return max ? [0, q] : [q, Infinity];
    }

    // inflow of a reservoir at the start, taking what comes from upstream as steady
    const start0 = (nd) => local0[nd.id] + up.get(nd.id).reduce((a, u) => a + (link[u] || 0), 0);
    const link = {};
    function operate(nd, i, inflow) {
      const st = R[nd.id], out = res[nd.id]; if (st.prevIn == null) { st.prevIn = i === 0 ? start0(nd) : inflow; if (st.prev == null) st.prev = st.qL && num(st.qL[0]) ? st.qL[0] : st.prevIn; st.in0 = st.prevIn; st.out0 = st.prev; }
      const I0 = st.prevIn, O0 = st.prev;
      if (i < nL) { // lookback: release and level are given
        const q = st.qL && num(st.qL[i + 1]) ? st.qL[i + 1] : st.prev, e = st.eL && num(st.eL[i + 1]) ? st.eL[i + 1] : st.E(st.s);
        st.s = st.s0 = st.S(e); st.prev = st.out0 = q; st.prevIn = st.in0 = inflow; st.done = i; out.outflow[i] = q; out.inflow[i] = inflow; out.elev[i] = e; return q;
      }
      const s0 = st.s, e0 = st.E(s0), eps = 1e-6;
      let z = 0; for (let k = 1; k < st.lev.length; k++) if (e0 <= st.lev[k][i] + eps) z = k;
      const zone = st.set.zones[z];
      const evap = nd.evap && nd.evap[month[i]] ? st.A(e0) * (nd.evap[month[i]] / U.evapDiv) / (DAYS[month[i]] * 86400) * U.vol : 0;
      const floor = nd.pool[0][2];
      const loss = Math.max(0, Math.min(evap + (nd.seepage || 0), (I0 + inflow - O0) / 2 + (s0 - floor) / dtS));
      // rules: from the highest priority down, each one can only narrow the range left by those above it
      let lo = 0, hi = Infinity, loBy = null, hiBy = null;
      for (const name of zone.rules || []) {
        const l = ruleLimit(st.set.rules.find(r => r.name === name), st, i, inflow, e0);
        if (!l) continue;
        const a = Math.min(Math.max(l[0], lo), hi), b = Math.max(Math.min(l[1], hi), lo);
        if (a > lo) { lo = a; loBy = name; }
        if (b < hi) { hi = b; hiBy = name; }
      }
      // Release that brings the pool to storage s when the release then settles at the inflow; with a limit on the rate of
      // decrease it is reduced so that the release can still be ramped down in time. Found from HEC-ResSim's own results.
      const reach = (s, d) => {
        const x = (s0 - s) / dtS + (I0 - O0) / 2 - loss;
        if (!(x > d)) return Math.max(0, inflow + x);
        let k = 1; while (k < 5000 && x > d * k * (k + 1) / 2) k++;
        return Math.max(0, inflow + x / k + d * (k - 1) / 2);
      };
      const ramp = (zone.rules || []).map(n => st.set.rules.find(r => r.name === n)).filter(r => r.type === 'decr').reduce((m, r) => Math.min(m, rate(r, st) * dtH), st.down);
      let T = reach(st.S(st.lev[st.gi][Math.min(n - 1, i + 1)]), ramp > 0 ? ramp : Infinity), why = T > 0 ? 'guide' : 'store';
      if (T < lo) { T = lo; why = 'rule:' + loBy; } else if (T > hi) { T = hi; why = 'rule:' + hiBy; }
      if (st.inactive >= 0) { const m = reach(st.S(st.lev[st.inactive][i]), Infinity); if (T > m + eps) { T = m; why = 'inactive'; } }
      // storage at the end of the step; outlet capacity follows the pool level at that time
      const before = s0 + ((I0 + inflow - O0) / 2 - loss) * dtS;
      const pc = st.prevC == null ? O0 : st.prevC;
      const flows = (s) => { const e = st.E(s), u = st.capU(e), c = Math.min(Math.max(T - u, pc - st.down, 0), pc + st.up, st.capC(e)); return [u, c, e]; };
      const f = (s) => { const [u, c] = flows(s); return before - (u + c) / 2 * dtS - s; };
      let a = floor, b = Math.max(floor, before), s1, q;
      if (f(a) <= 0) { s1 = a; const [u, c, e] = flows(a), m = Math.max(0, 2 * (before - a) / dtS), uu = Math.min(u, m); q = [uu, Math.min(c, m - uu), e]; if (q[0] + q[1] < T - eps) why = 'empty'; } else {
        for (let k = 0; k < 80 && b - a > 1e-12 * Math.max(1, b); k++) { const m = (a + b) / 2; if (f(m) > 0) a = m; else b = m; }
        s1 = (a + b) / 2; q = flows(s1); s1 = before - (q[0] + q[1]) / 2 * dtS;
        const tot = q[0] + q[1], tol = 1e-4 * Math.max(1, T);
        if (tot > T + tol) why = 'spill'; else if (tot < T - tol) why = 'capacity';
      }
      const Q = q[0] + q[1], e1 = st.E(s1);
      let left = q[1];
      for (const x of out.outlets) { const d = nd.outlets[out.outlets.indexOf(x)], c = q[2] < d.table[0][0] ? 0 : lerp(d.table, q[2], 0, 1); if (x.kind === 'uncontrolled') x.q[i] = Math.min(c, q[0]); else { x.q[i] = Math.min(c, left); left -= x.q[i]; } }
      if (e1 > nd.pool[nd.pool.length - 1][0] + eps) st.over++;
      out.inflow[i] = inflow; out.outflow[i] = Q; out.spill[i] = q[0]; out.elev[i] = e1; out.stor[i] = s1 / U.vol; out.loss[i] = loss; out.zone[i] = z; out.reason[i] = why; out.target[i] = T;
      st.s = s1; st.prevC = q[1]; st.prev = Q; st.prevIn = inflow; st.done = i;
      return Q;
    }
    // storages are kept in flow-units·seconds inside the engine
    for (const id in R) { const st = R[id], S = st.S, E = st.E; st.S = (e) => S(e) * U.vol; st.E = (v) => E(v / U.vol); st.s0 *= U.vol; st.s *= U.vol; const nd = st.nd; st.nd = Object.assign({}, nd, { pool: nd.pool.map(r => [r[0], r[1], r[2] * U.vol]) }); }

    const rt = new Map(nodes.map(x => [x.id, router(x.down, dtH)]));
    for (let i = 0; i < n; i++) for (const x of nodes) {
      let q = local[x.id][i]; for (const u of up.get(x.id)) q += link[u];
      if (x.type === 'reservoir') q = operate(R[x.id].nd, i, q);
      else { const r = res[x.id]; r.total[i] = q; if (r.demand) { const d = Math.min(r.demand[i], Math.max(0, q)); r.diverted[i] = d; q -= d; } r.outflow[i] = q; }
      link[x.id] = rt.get(x.id)(q);
    }

    if (nL) { // drop the lookback period
      times.splice(0, nL);
      for (const id in res) { const r = res[id]; for (const k in r) if (r[k] && r[k].length === n && typeof r[k] !== 'string') r[k] = r[k].slice(nL); if (r.levels) { r.levels = r.levels.map(l => l.slice(nL)); for (const x of r.outlets) x.q = x.q.slice(nL); r.startElev = R[id].E(R[id].s0); } }
    }
    const N = n - nL;

    // ---------- statistics ----------
    const peak = (a, sign = 1) => { let k = 0; for (let i = 1; i < a.length; i++) if (sign * a[i] > sign * a[k]) k = i; return { v: a[k], t: times[k], i: k }; };
    const vol = (a, a0) => { let s = ((a0 == null ? a[0] : a0) - a[N - 1]) / 2; for (const v of a) s += v; return s * dtS / U.vol; };
    const sum = (a) => { let s = 0; for (const v of a) s += v; return s * dtS / U.vol; };
    for (const nd of nodes) {
      const r = res[nd.id], s = r.stats = { peakOut: peak(r.outflow), peakUnreg: peak(r.unreg), volOut: vol(r.outflow, nd.type === 'reservoir' ? R[nd.id].out0 : null) };
      if (nd.type === 'reservoir') {
        const st = R[nd.id];
        Object.assign(s, { peakIn: peak(r.inflow), maxElev: peak(r.elev), minElev: peak(r.elev, -1), endElev: r.elev[N - 1], volIn: vol(r.inflow, st.in0), volSpill: vol(r.spill), volLoss: sum(r.loss), maxStor: peak(r.stor).v, endStor: r.stor[N - 1], startStor: st.s0 / U.vol });
        s.balance = s.startStor + s.volIn - s.volOut - s.volLoss - s.endStor;
        let h = 0; for (let i = 0; i < N; i++) if (r.elev[i] > r.guide[i] + 0.005) h += dtH;
        s.aboveGuide = h;
        if (st.over) warn('overTable', nd.name, s.maxElev.v, nd.pool[nd.pool.length - 1][0]);
        if (s.maxElev.v > Math.max(...r.levels[0])) warn('overTop', nd.name, s.maxElev.v, r.opset.zones[0].name);
      } else {
        if (r.demand) { s.demand = vol(r.demand); s.diverted = vol(r.diverted); }
        if (num(nd.limit)) { let h = 0, hu = 0; for (let i = 0; i < N; i++) { if (r.outflow[i] > nd.limit * 1.01) h += dtH; if (r.unreg[i] > nd.limit * 1.01) hu += dtH; } s.overLimit = h; s.overLimitUnreg = hu; }
      }
    }
    return { times, dtH, nodes: res, order: nodes.map(x => x.id), warnings, units: U };
  }

  // agreement with a reference series given at the same times (NaN = no data)
  function fit(sim, ref) {
    let n = 0, se = 0, mx = 0, bias = 0, mean = 0;
    for (let i = 0; i < sim.length; i++) if (!Number.isNaN(ref[i])) { n++; mean += ref[i]; }
    if (!n) return null;
    mean /= n; let v = 0;
    for (let i = 0; i < sim.length; i++) if (!Number.isNaN(ref[i])) { const d = sim[i] - ref[i]; se += d * d; bias += d; mx = Math.max(mx, Math.abs(d)); v += (ref[i] - mean) ** 2; }
    return { n, rmse: Math.sqrt(se / n), bias: bias / n, max: mx, nse: v > 0 ? 1 - se / v : NaN };
  }

  // ---------- time-series CSV: first column date-time (end of period), one column per series ----------
  function parseTime(s) {
    let m = /^\s*(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ]+(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?\s*$/.exec(s), y, mo, d;
    if (m) [y, mo, d] = [+m[1], +m[2], +m[3]]; else { m = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::\d{2})?)?\s*$/.exec(s); if (!m) return NaN; [y, mo, d] = [+m[3], +m[2], +m[1]]; }
    if (y > 2400) y -= 543; // Buddhist era
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return NaN;
    return Date.UTC(y, mo - 1, d, +(m[4] || 0), +(m[5] || 0));
  }
  function parseCsv(text) {
    const lines = text.replace(/^\ufeff/, '').split(/\r?\n/).filter(l => l.trim() && !/^\s*#/.test(l));
    if (lines.length < 3) throw new ModelError('csvEmpty');
    const sep = lines[0].includes('\t') ? '\t' : lines[0].includes(';') ? ';' : ',';
    const cells = (l) => { const out = []; let c = '', q = false; for (let i = 0; i < l.length; i++) { const ch = l[i]; if (q) { if (ch === '"') { if (l[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += ch; } else if (ch === '"') q = true; else if (ch === sep) { out.push(c); c = ''; } else c += ch; } out.push(c); return out.map(x => x.trim()); };
    const head = cells(lines[0]), rows = lines.slice(1).map((l, i) => { const c = cells(l), t = parseTime(c[0]); if (Number.isNaN(t)) throw new ModelError('csvTime', i + 2, c[0]); return [t, c]; });
    if (head.length < 2) throw new ModelError('csvEmpty');
    const step = rows[1][0] - rows[0][0];
    if (!(step > 0)) throw new ModelError('csvStep', 3);
    rows.forEach((r, i) => { if (r[0] !== rows[0][0] + i * step) throw new ModelError('csvStep', i + 2); });
    const out = {};
    head.slice(1).forEach((h, k) => { if (h) out[h] = { start: rows[0][0] - step, interval: step / 60000, values: Float64Array.from(rows, r => { const v = r[1][k + 1]; return v == null || v === '' ? NaN : +v.replace(/,/g, ''); }) }; });
    return out;
  }
  const p2 = (v) => String(v).padStart(2, '0');
  const iso = (t) => { const d = new Date(t); return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`; };
  const csvCell = (v) => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);

  // several series on one time base → CSV text
  function seriesCsv(series, names, start, end, dt) {
    const n = Math.round((end - start) / (dt * HOUR)), times = Array.from({ length: n + 1 }, (_, i) => start + i * dt * HOUR), cols = names.map(k => resample(series[k], times, dt));
    return ['time,' + names.map(csvCell).join(','), ...times.map((t, i) => iso(t) + ',' + cols.map(c => Number.isNaN(c[i]) ? '' : +c[i].toFixed(4)).join(','))].join('\n') + '\n';
  }

  const api = { seriesCsv, UNITS, ModelError, run, validate, fit, resample, seasonal, mdDay, router, parseCsv, parseTime, iso, csvCell, lerp };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.MiniResSim = api;
})(typeof window !== 'undefined' ? window : globalThis);
