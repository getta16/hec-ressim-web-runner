(function () {
  'use strict';
  const R = window.MiniResSim, D = window.MiniDss, F = window.ResSimFiles;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const store = { get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (_) {} } };
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const T = R.parseTime;

  // ---------- language, theme ----------
  const I18N = window.RESSIM_I18N;
  let LANG = store.get('ressim-lang') === 'en' ? 'en' : 'th';
  const t = (k, ...a) => { const v = I18N[LANG][k] ?? k; return typeof v === 'function' ? v(...a) : v; };
  function applyStatic() {
    document.documentElement.lang = LANG;
    const each = (attr, fn) => document.querySelectorAll(`[${attr}]`).forEach(el => fn(el, t(el.getAttribute(attr))));
    each('data-i18n', (e, v) => { e.textContent = v; }); each('data-i18n-html', (e, v) => { e.innerHTML = v; }); each('data-i18n-title', (e, v) => { e.title = v; });
    each('data-i18n-ph', (e, v) => { e.placeholder = v; }); each('data-i18n-aria', (e, v) => { e.setAttribute('aria-label', v); });
    $('lang-th').setAttribute('aria-pressed', LANG === 'th'); $('lang-en').setAttribute('aria-pressed', LANG === 'en');
  }
  function setLang(l) { LANG = l; store.set('ressim-lang', l); applyStatic(); renderProjects(); renderAll(); }
  $('lang-th').addEventListener('click', () => setLang('th')); $('lang-en').addEventListener('click', () => setLang('en'));
  const isDark = () => { const d = document.documentElement.dataset.theme; return d ? d === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches; };
  const syncTheme = () => $('theme').setAttribute('aria-checked', isDark());
  $('theme').addEventListener('click', () => { const n = isDark() ? 'light' : 'dark'; document.documentElement.dataset.theme = n; store.set('ressim-theme', n); syncTheme(); });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncTheme); syncTheme();

  // ---------- formatting ----------
  const fx = (v, d = 2) => Number.isFinite(v) ? v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—';
  const fq = (v) => !Number.isFinite(v) ? '—' : Math.abs(v) >= 1000 ? fx(v, 0) : Math.abs(v) >= 10 ? fx(v, 1) : fx(v, 2);
  const p2 = (v) => String(v).padStart(2, '0');
  const fDay = (ms) => { const d = new Date(ms); return `${p2(d.getUTCDate())}/${p2(d.getUTCMonth() + 1)}`; };
  const fTime = (ms) => { const d = new Date(ms); return `${fDay(ms)}/${d.getUTCFullYear()} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`; };
  const U = () => R.UNITS[M.units];

  // ---------- state ----------
  let M = null, M0 = null;        // model being edited, model as loaded
  let SER = {};                   // time series by name
  let alt = 0, scale = 100, sel = null, OUT = null, ALL = [], status = 'idle', runInfo = null, curFile = 'model', editing = false;
  const A = () => M.alternatives[alt], node = (id) => M.nodes.find(n => n.id === id), cur = () => node(sel) || M.nodes[0];
  const setOf = (n, a = A()) => n.opsets.find(s => s.name === (a.ops || {})[n.id]) || n.opsets[0];
  const reservoirs = () => M.nodes.filter(n => n.type === 'reservoir');
  const errText = (e) => e.code && I18N[LANG].E[e.code] ? I18N[LANG].E[e.code](...e.args) : e.message;
  const showError = (m) => { $('err').hidden = !m; if (m) $('err').innerHTML = `<span>✕</span><span><b>${esc(t('errTitle'))}</b> ${esc(m)}</span>`; };
  const showInfo = (h) => { $('info').hidden = !h; if (h) $('info').innerHTML = `<span>ⓘ</span><div>${h}</div>`; };

  // ---------- projects ----------
  const SAMPLES = window.RESSIM_SAMPLES || [];
  let MINE = null; // uploaded or new project, kept while a sample is open
  function renderProjects(c) {
    const el = $('sel-proj'); c = c || el.value || (SAMPLES[0] && SAMPLES[0].id);
    el.innerHTML = SAMPLES.map(s => `<option value="${esc(s.id)}">${esc(s.label)}</option>`).join('') + (MINE ? `<option value="__mine">${esc(MINE.up ? t('uploaded', MINE.model.name) : MINE.model.name)}</option>` : '') + `<option value="__new">${esc(t('newProj'))}</option>`;
    el.value = c;
  }
  function fill(m) { // optional parts that the editor relies on
    m.units = m.units || 'SI'; m.window = Object.assign({ start: '', end: '', dt: 1 }, m.window); if (!Array.isArray(m.alternatives) || !m.alternatives.length) m.alternatives = [{ name: 'Alternative 1' }];
    for (const a of m.alternatives) { a.ops = a.ops || {}; a.start = a.start || {}; }
    for (const n of m.nodes || []) { n.x = +n.x || 0; n.y = +n.y || 0; n.name = String(n.name || n.id); if (n.type === 'reservoir') { if (!n.evap) n.evap = new Array(12).fill(0); n.outlets = n.outlets || []; for (const s of n.opsets || []) { s.rules = s.rules || []; for (const z of s.zones) z.rules = z.rules || []; } } }
    return m;
  }
  function open(model, series) {
    fill(model); R.validate(model);
    if (model.inst) for (const k in series) series[k].inst = true;
    M = clone(model); M0 = clone(model); SER = series; alt = 0; scale = 100; OUT = null; ALL = []; status = 'idle'; NV.k = 0; CV = null;
    const r = reservoirs()[0]; sel = (r || M.nodes[0]).id;
    if (!T(M.window.start) || !T(M.window.end)) fitWindow();
    renderAll();
  }
  function openSample(id) {
    showError(''); showInfo('');
    try {
      if (id === '__new') { MINE = { model: blank(), series: {} }; renderProjects('__mine'); open(MINE.model, MINE.series); setEditing(true); return; }
      setEditing(false);
      if (id === '__mine') { open(MINE.model, MINE.series); return; }
      const s = SAMPLES.find(x => x.id === id), j = Object.keys(s.files).find(f => /json$/.test(f)), c = Object.keys(s.files).find(f => /csv$/.test(f));
      open(JSON.parse(s.files[j]), R.parseCsv(s.files[c]));
      if (M.importNotes && M.importNotes.length) showNotes(M);
    } catch (e) { showError(errText(e)); }
  }
  const showNotes = (m, up) => showInfo((up ? `<b>${esc(t('impOk', m.name))}</b> ` : '') + (m.importNotes.length ? `${esc(t('impNotes'))}<ul>${m.importNotes.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''));
  $('sel-proj').addEventListener('change', (e) => { keepMine(); openSample(e.target.value); });
  let openId = null;
  function keepMine() { if (openId === '__mine' && MINE && M) { MINE.model = clone(M); MINE.series = SER; } }
  function newReservoir(id, name, x, y) {
    return { id, name, type: 'reservoir', x, y, inflow: { series: null }, pool: [[100, 0, 0], [110, 4, 15], [120, 10, 85], [130, 18, 225]], evap: new Array(12).fill(0), seepage: 0,
      outlets: [{ name: 'Outlet', kind: 'controlled', table: [[100, 0], [102, 30], [110, 70], [120, 100], [130, 120]] }, { name: 'Spillway', kind: 'uncontrolled', table: [[126, 0], [127, 80], [128, 230], [130, 650]] }],
      opsets: [{ name: 'Operation 1', guide: 'Conservation', zones: [{ name: 'Flood Control', levels: [['01-01', 126]], rules: ['Max release', 'Min release'] }, { name: 'Conservation', levels: [['01-01', 120]], rules: ['Max release', 'Min release'] }, { name: 'Inactive', levels: [['01-01', 104]], rules: [], inactive: true }], rules: [{ name: 'Max release', type: 'max', by: 'const', value: 80 }, { name: 'Min release', type: 'min', by: 'const', value: 2 }] }], down: null };
  }
  function blank() {
    const r = newReservoir('n1', LANG === 'th' ? 'อ่างเก็บน้ำ 1' : 'Reservoir 1', 120, 60); r.down = { to: 'n2', method: 'lag', lag: 3 };
    const y = new Date().getFullYear();
    return { format: 'ressim-web/1', name: t('myNew'), units: 'SI', window: { start: `${y}-09-01 00:00`, end: `${y}-09-11 00:00`, dt: 1 }, nodes: [r, { id: 'n2', name: LANG === 'th' ? 'จุดท้ายน้ำ' : 'Downstream', type: 'junction', x: 120, y: 260, inflow: { series: null }, limit: 100, down: null }], alternatives: [{ name: 'Alternative 1', ops: {}, start: { n1: 118 } }] };
  }

  // ---------- uploads ----------
  const KEEP = /\.(json|csv|txt|dss|rsys|ralt|fits|simperiod|dbf|dbt)$/i;
  async function loadFiles(list) {
    showError(''); showInfo('');
    try {
      const files = [];
      for (const f of list) if (KEEP.test(f.name)) files.push({ path: f.webkitRelativePath || f.relPath || f.name, name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
      if (!files.length) throw new Error(t('noUse'));
      if (files.some(f => /\.rsys$/i.test(f.name))) {
        const got = F.readWatershed(files, D); if (!got.length) throw new Error(t('noUse'));
        const p = got[0]; for (const g of got.slice(1)) p.model.importNotes.push(`network “${g.model.name}”`);
        keepMine(); MINE = { model: p.model, series: p.series, up: true }; setEditing(false); open(p.model, p.series); renderProjects('__mine'); openId = '__mine'; showNotes(p.model, true); return;
      }
      const text = (f) => new TextDecoder().decode(f.bytes);
      const models = files.filter(f => /\.json$/i.test(f.name)).map(f => { try { return JSON.parse(text(f)); } catch (_) { return null; } }).filter(j => j && Array.isArray(j.nodes));
      const series = {};
      for (const f of files) {
        if (/\.(csv|txt)$/i.test(f.name)) { const s = R.parseCsv(text(f)); for (const k in s) series[k] = s[k]; }
        else if (/\.dss$/i.test(f.name)) addDss(f, series, models[0] || M);
      }
      if (models.length) { const m = models[0]; fill(m); R.validate(m); keepMine(); MINE = { model: m, series, up: true }; setEditing(false); open(m, series); renderProjects('__mine'); openId = '__mine'; return; }
      const n = Object.keys(series).length; if (!n) throw new Error(t('noUse'));
      Object.assign(SER, series); const hit = autoMatch(series); markChanged(); renderAll(); showInfo(esc(t('loaded', n, hit.join(', '))));
    } catch (e) { showError(errText(e)); }
  }
  // flows, levels and storages of a DSS file, converted to the units of the model
  function addDss(f, out, m) {
    const si = !m || m.units === 'SI';
    for (const c of D.catalog(D.read(f.bytes))) {
      if (!/flow|elev|stage/i.test(c.parts.C) || /cum|zone|limit|setting|decision/i.test(c.parts.C)) continue;
      const s = c.get(); if (!s || !s.values || !s.values.length) continue;
      const u = (s.units || '').toUpperCase(), k = /CFS/.test(u) ? (si ? 0.0283168466 : 1) : /CMS|M3\/S/.test(u) ? (si ? 1 : 35.3146667) : /^F(T|EET)/.test(u) ? (si ? 0.3048 : 1) : /^M(ET|$)/.test(u) ? (si ? 1 : 3.2808399) : 1;
      let name = [c.parts.B, c.parts.C, c.parts.F].filter(Boolean).join(' · '); for (let i = 2; out[name]; i++) name = name.replace(/( \(\d+\))?$/, ` (${i})`);
      out[name] = { start: s.start, interval: s.interval, values: k === 1 ? s.values : s.values.map(v => v * k), inst: /^INST/i.test(c.dataType || ''), dss: c.parts };
    }
  }
  // points whose name equals the DSS B part or the CSV column get the series when they have none
  function autoMatch(series) {
    const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9\u0e00-\u0e7f]/g, ''), hit = [];
    const a = A(); a.ref = a.ref || {};
    for (const n of M.nodes) {
      const up = M.nodes.some(x => x.down && x.down.to === n.id), me = norm(n.name);
      for (const k in series) {
        const p = series[k].dss, b = norm(p ? p.B.replace(/-pool$/i, '') : k), c = p ? p.C.toUpperCase() : 'FLOW';
        if (b !== me) continue;
        const ref = a.ref[n.id] = a.ref[n.id] || {}, noIn = !(n.inflow && SER[n.inflow.series]);
        if (/^ELEV|^STAGE/.test(c)) { if (n.type === 'reservoir' && !ref.elev) { ref.elev = k; hit.push(`${n.name} (${t('ref')})`); } }
        else if (noIn && (n.type === 'reservoir' ? /^FLOW-(IN|COMBINE)$/.test(c) || !p : /^FLOW-LOCAL$/i.test(c) || (!up && c === 'FLOW'))) { n.inflow = Object.assign({}, n.inflow, { series: k }); hit.push(n.name); }
        else if (p && /^FLOW(-OUT)?$/.test(c) && !ref.flow && (n.type === 'reservoir' || up)) { ref.flow = k; hit.push(`${n.name} (${t('ref')})`); }
      }
      if (a.ref[n.id] && !Object.keys(a.ref[n.id]).length) delete a.ref[n.id];
    }
    return hit;
  }
  $('up-files').addEventListener('click', () => $('in-files').click()); $('up-folder').addEventListener('click', () => $('in-folder').click());
  for (const id of ['in-files', 'in-folder']) $(id).addEventListener('change', (e) => { const l = [...e.target.files]; e.target.value = ''; if (l.length) loadFiles(l); });
  async function entriesToFiles(entries) {
    const out = [];
    const walk = async (en) => {
      if (!en) return;
      if (en.isFile) { const f = await new Promise((a, b) => en.file(a, b)); f.relPath = en.fullPath.replace(/^\//, ''); out.push(f); }
      else if (en.isDirectory) { const rd = en.createReader(); let b; do { b = await new Promise((a, c) => rd.readEntries(a, c)); for (const c of b) await walk(c); } while (b.length); }
    };
    for (const en of entries) await walk(en);
    return out;
  }
  ['dragenter', 'dragover'].forEach(ev => document.addEventListener(ev, (e) => { e.preventDefault(); $('drop').classList.add('over'); }));
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('drop').classList.remove('over'); });
  document.addEventListener('drop', async (e) => {
    e.preventDefault(); $('drop').classList.remove('over');
    const it = [...(e.dataTransfer.items || [])], en = it.length && it[0].webkitGetAsEntry ? it.map(x => x.webkitGetAsEntry()) : null, plain = [...e.dataTransfer.files];
    try { const l = en && en.some(Boolean) ? await entriesToFiles(en) : plain; if (l.length) loadFiles(l); } catch (x) { showError(x.message); }
  });

  // ---------- run ----------
  function runOne(a) { const w = M.window, lb = w.lookback && T(w.lookback); return R.run(M, { alternative: a, series: SER, start: T(w.start), end: T(w.end), lookback: lb || undefined, dt: w.dt, scale: scale / 100 }); }
  function run() {
    const t0 = performance.now();
    try {
      const o = runOne(A()); ALL = M.alternatives.map((a, i) => { if (i === alt) return o; try { return runOne(a); } catch (_) { return null; } });
      OUT = o; status = 'ok'; runInfo = [o.times.length, Math.max(1, Math.round(performance.now() - t0))]; showError('');
    } catch (e) { OUT = null; ALL = []; status = 'err'; showError(errText(e)); }
    renderResults();
  }
  // nothing is computed until Run is pressed: switching alternative shows its result from the last run, if there is one
  function showAlt() { OUT = ALL[alt] || null; if (status !== 'pending') { status = OUT ? 'ok' : 'idle'; showError(''); } renderAll(); }
  function markChanged() { if (status !== 'err' || OUT) status = 'pending'; else status = 'pending'; renderStatus(); }
  function renderStatus() {
    const s = { idle: ['', t('stIdle')], ok: ['ok', runInfo ? t('stOk', ...runInfo) : ''], pending: ['pend', t('stPend')], err: ['bad', t('stErr')] }[status];
    $('runlog').innerHTML = `<span class="${s[0]}">${esc(s[1])}</span>`; $('run').classList.toggle('attn', status === 'pending' || status === 'idle'); $('kpis').classList.toggle('stale', status === 'pending');
  }
  $('run').addEventListener('click', run);
  $('reset').addEventListener('click', () => { M = clone(M0); alt = Math.min(alt, M.alternatives.length - 1); scale = 100; if (!node(sel)) sel = M.nodes[0].id; NV.k = 0; OUT = null; ALL = []; status = 'idle'; showError(''); renderAll(); });

  // ---------- editing: every input carries the path of its value ----------
  const get = (o, path) => path.split('/').reduce((x, k) => x == null ? undefined : x[k], o);
  function put(o, path, v) { const k = path.split('/'), last = k.pop(); let x = o; for (const i of k) { if (x[i] == null) x[i] = {}; x = x[i]; } if (v === undefined) delete x[last]; else x[last] = v; }
  const changed = (path) => JSON.stringify(get(M, path) ?? null) !== JSON.stringify(get(M0, path) ?? null) ? ' changed' : '';
  const show = (v) => typeof v === 'number' ? String(+v.toPrecision(8)) : v ?? '';
  const inp = (path, kind = 'num', label = '', extra = '') => `<input data-p="${esc(path)}" data-k="${kind}" class="${changed(path).trim()}${kind === 'text' ? ' wide' : ''}" value="${esc(show(get(M, path)))}"${label ? ` aria-label="${esc(label)}"` : ''}${kind === 'num' || kind === 'opt' ? ' inputmode="decimal"' : ''} ${extra}>`;
  const opts = (l, c) => l.map(([v, s]) => `<option value="${esc(v)}"${String(v) === String(c ?? '') ? ' selected' : ''}>${esc(s)}</option>`).join('');
  const pick = (path, l, label, kind = 'pick') => `<select data-p="${esc(path)}" data-k="${kind}" class="${changed(path).trim()}" aria-label="${esc(label)}">${opts(l, get(M, path))}</select>`;
  const btn = (act, args, text, title, dis) => `<button type="button" class="icb" data-act="${act}" data-a="${esc(JSON.stringify(args))}" title="${esc(title || '')}" aria-label="${esc(title || text)}"${dis ? ' disabled' : ''}>${text}</button>`;
  const tbtn = (act, args, text) => `<button type="button" class="btn ghost sm" data-act="${act}" data-a="${esc(JSON.stringify(args))}">${esc(text)}</button>`;
  const rowsEd = (path, heads, kinds) => { const l = get(M, path) || []; return `<table><thead><tr>${heads.map(h => `<th>${esc(h)}</th>`).join('')}<th></th></tr></thead><tbody>${l.map((r, i) => `<tr>${kinds.map((k, j) => `<td>${inp(`${path}/${i}/${j}`, k, heads[j])}</td>`).join('')}<td>${btn('delrow', [path, i], '×', t('del'), l.length < 2)}</td></tr>`).join('')}</tbody></table><div>${tbtn('addrow', [path], t('addRow'))}</div>`; };
  const seriesOpts = (c) => { const l = Object.keys(SER); if (c && !SER[c]) l.unshift(c); return [['', t('noSeries')], ...l.map(k => [k, k])]; };

  document.addEventListener('change', (e) => {
    const el = e.target.closest('[data-p]'); if (!el) return;
    const path = el.dataset.p, kind = el.dataset.k; let v = el.type === 'checkbox' ? el.checked || undefined : el.value.trim();
    const bad = (m) => { el.setAttribute('aria-invalid', 'true'); el.title = m; };
    if (kind === 'num' || kind === 'opt') { if (v === '' && kind === 'opt') v = undefined; else { v = v.replace(/,/g, ''); if (v === '' || !Number.isFinite(+v)) return bad(t('badNum')); v = +v; } }
    if (kind === 'md') { if (Number.isNaN(R.mdDay(v))) return bad(t('badDate')); }
    if (kind === 'pick' && v === '') v = undefined;
    if (kind === 'series' && v === '') v = null;
    const old = get(M, path);
    if (/\/name$/.test(path)) { if (!v) return bad(t('dupName')); if (!rename(path, old, v)) return bad(t('dupName')); } else if (kind === 'rtype') setRuleType(path, v); else if (kind === 'rby') setRuleBy(path, v); else if (kind === 'down') { const b = path.replace(/\/to$/, ''); if (!v) put(M, b, null); else put(M, b, Object.assign({ method: 'null' }, get(M, b), { to: v })); } else if (kind === 'method') Object.assign(get(M, path.replace(/\/method$/, '')), { method: v }, v === 'muskingum' ? { K: 3, X: 0.2, n: 1 } : v === 'lag' ? { lag: 3 } : {}); else put(M, path, v);
    markChanged(); renderEditors(); if (/nodes\/\d+\/(name|down|limit)/.test(path)) renderNet();
  });
  // names are references: zones point at rules, alternatives at operation sets
  function rename(path, old, v) {
    const k = path.split('/'); k.pop(); const i = +k.pop(), list = get(M, k.join('/'));
    if (Array.isArray(list) && !(k.length === 1 && k[0] === 'nodes') && list.some((x, j) => j !== i && x.name === v)) return false;
    const n = M.nodes[+k[1]];
    if (k[k.length - 1] === 'rules') for (const z of n.opsets[+k[3]].zones) z.rules = z.rules.map(r => r === old ? v : r);
    if (k[k.length - 1] === 'zones' && n.opsets[+k[3]].guide === old) n.opsets[+k[3]].guide = v;
    if (k[k.length - 1] === 'opsets') for (const a of M.alternatives) if (a.ops[n.id] === old) a.ops[n.id] = v;
    put(M, path, v); return true;
  }
  const firstDown = (n) => { const d = n.down && node(n.down.to); return d ? d.id : (M.nodes.find(x => x.id !== n.id) || n).id; };
  function setRuleType(path, v) { const b = path.replace(/\/type$/, ''), r = get(M, b), n = M.nodes[+b.split('/')[1]]; r.type = v; if (/^down/.test(v)) { r.at = r.at || firstDown(n); delete r.by; delete r.table; } else delete r.at; if (/^(incr|decr)$/.test(v) && r.by && r.by !== 'release') { delete r.by; delete r.table; } if (!/^(incr|decr)$/.test(v) && r.by === 'release') { delete r.by; delete r.table; delete r.step; } if (!r.table && !Number.isFinite(r.value)) r.value = 10; }
  function setRuleBy(path, v) { const b = path.replace(/\/by$/, ''), r = get(M, b), n = M.nodes[+b.split('/')[1]], x = Number.isFinite(r.value) ? r.value : r.table[0][1]; r.by = v; if (v === 'const') { r.value = x; delete r.table; delete r.step; } else { delete r.value; const p = n.pool; r.table = v === 'date' ? [['01-01', x], ['07-01', x]] : v === 'elev' ? [[p[0][0], x], [p[p.length - 1][0], x]] : [[0, x], [1000, x]]; } }

  const uniq = (list, b) => { let n = b; for (let i = 2; list.some(x => x.name === n); i++) n = `${b} ${i}`; return n; };
  const ACT = {
    addrow(p) { const l = get(M, p), a = l[l.length - 1], b = l[l.length - 2]; l.push(a.map((v, i) => typeof v === 'string' ? '12-31' : b && i === 0 && v !== b[i] ? +(2 * v - b[i]).toFixed(4) : i && typeof a[0] === 'number' && b ? +(2 * v - b[i]).toFixed(4) : i ? v : v + 1)); },
    delrow(p, i) { get(M, p).splice(i, 1); },
    move(p, i, d) { const l = get(M, p); [l[i], l[i + d]] = [l[i + d], l[i]]; },
    delzone(s, i) { const o = get(M, s), z = o.zones.splice(i, 1)[0]; if (o.guide === z.name) o.guide = o.zones[Math.min(i, o.zones.length - 1)].name; },
    addzone(s) { const o = get(M, s), n = M.nodes[+s.split('/')[1]], t0 = o.zones[0].levels[0][1], top = n.pool[n.pool.length - 1][0]; o.zones.unshift({ name: uniq(o.zones, 'Zone'), levels: [['01-01', +Math.max(t0, (t0 + top) / 2).toFixed(2)]], rules: [...o.zones[0].rules] }); },
    addrule(s) { const o = get(M, s); o.rules.push({ name: uniq(o.rules, 'Rule'), type: 'max', by: 'const', value: 100 }); },
    delrule(s, i) { const o = get(M, s), r = o.rules.splice(i, 1)[0]; for (const z of o.zones) z.rules = z.rules.filter(x => x !== r.name); },
    addoutlet(p) { const n = get(M, p), a = n.pool[0][0], b = n.pool[n.pool.length - 1][0]; n.outlets.push({ name: uniq(n.outlets, 'Outlet'), kind: 'controlled', table: [[a, 0], [b, 100]] }); },
    deloutlet(p, i) { get(M, p).outlets.splice(i, 1); },
    dupset(p) { const n = get(M, p), s = clone(setOf(n)); s.name = uniq(n.opsets, s.name); n.opsets.push(s); A().ops[n.id] = s.name; },
    delset(p) { const n = get(M, p), s = setOf(n); if (n.opsets.length < 2) return; n.opsets = n.opsets.filter(x => x !== s); for (const a of M.alternatives) if (a.ops[n.id] === s.name) delete a.ops[n.id]; },
    adddiv(p) { get(M, p).divert = { name: 'Diversion', monthly: new Array(12).fill(1) }; },
    deldiv(p) { delete get(M, p).divert; },
  };
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (!b) return; ACT[b.dataset.act](...JSON.parse(b.dataset.a)); markChanged(); renderEditors(); });
  document.addEventListener('change', (e) => { const s = e.target.closest('[data-addrule]'); if (!s || !s.value) return; get(M, s.dataset.addrule).push(s.value); markChanged(); renderEditors(); });

  // ---------- setup ----------
  const DTS = [0.25, 0.5, 1, 2, 3, 6, 12, 24];
  function renderSetup() {
    const w = M.window; $('s-hint').textContent = [M.name, M.note].filter(Boolean).join(' · ');
    $('sel-alt').innerHTML = opts(M.alternatives.map((a, i) => [i, a.name]), alt);
    $('c-start').value = String(w.start).replace(' ', 'T'); $('c-end').value = String(w.end).replace(' ', 'T');
    $('c-dt').innerHTML = opts([...new Set([...DTS, w.dt])].sort((a, b) => a - b).map(h => [h, h < 1 ? `${h * 60} min` : h === 24 ? '1 day' : `${h} h`]), w.dt);
    $('q-scale').value = scale; $('q-scale').classList.toggle('changed', scale !== 100);
    for (const [id, k] of [['c-start', 'start'], ['c-end', 'end'], ['c-dt', 'dt']]) $(id).classList.toggle('changed', w[k] !== M0.window[k]);
    const n = Math.round((T(w.end) - T(w.start)) / (w.dt * 3600000)); $('c-info').textContent = t('cInfo', n > 0 ? fx(n, 0) : '—', `${U().len}, ${U().q}`, w.lookback);
    $('alt-del').disabled = M.alternatives.length < 2;
    const a = A(), ap = `alternatives/${alt}`;
    $('alt-res').innerHTML = reservoirs().length ? `<table><thead><tr><th>${esc(t('res'))}</th><th>${esc(t('opset'))}</th><th>${esc(t('startElev'))} (${U().len})</th><th>${esc(t('startRel'))} (${U().q})</th></tr></thead><tbody>${reservoirs().map(r => `<tr><td>${esc(r.name)}</td><td><select data-p="${ap}/ops/${esc(r.id)}" data-k="pick" class="${changed(`${ap}/ops/${r.id}`).trim()}" aria-label="${esc(t('opset'))}">${opts(r.opsets.map(s => [s.name, s.name]), setOf(r).name)}</select></td><td>${M.window.lookback && (a.lookbackElev || {})[r.id] ? `<span class="hint">${esc(t('fromLook'))}</span>` : inp(`${ap}/start/${r.id}`, 'opt', t('startElev'), `placeholder="${esc(t('onGuide'))}"`)}</td><td>${M.window.lookback && (a.lookbackRelease || {})[r.id] ? `<span class="hint">${esc(t('fromLook'))}</span>` : inp(`${ap}/startRelease/${r.id}`, 'opt', t('startRel'), `placeholder="${esc(t('eqIn'))}"`)}</td></tr>`).join('')}</tbody></table>` : '';
    const list = M.nodes.filter(x => x.inflow || x.type === 'reservoir');
    $('inflows').innerHTML = `<table><thead><tr><th>${esc(t('node'))}</th><th>${esc(t('seriesL'))}</th><th>${esc(t('factor'))}</th><th>${esc(t('peak'))} (${U().q})</th></tr></thead><tbody>${list.map(x => { const own = (a.inflows || {})[x.id], p = own ? `${ap}/inflows/${x.id}` : `nodes/${M.nodes.indexOf(x)}/inflow`, f = own || x.inflow || {}, s = SER[f.series]; let m = NaN; if (s) for (const v of s.values) if (!(v <= m) && !Number.isNaN(v)) m = v; return `<tr><td>${esc(x.name)}</td><td>${`<select data-p="${esc(p)}/series" data-k="series" class="${changed(p + '/series').trim()}" aria-label="${esc(x.name)}">${opts(seriesOpts(f.series), f.series)}</select>`}</td><td>${inp(p + '/factor', 'opt', t('factor'), 'placeholder="1"')}</td><td class="num">${s ? fq(m * (f.factor ?? 1) * scale / 100) : '—'}</td></tr>`; }).join('')}</tbody></table>`;
    $('filelist').innerHTML = Object.keys(SER).slice(0, 14).map(k => `<span class="chip mono">${esc(k)}</span>`).join('') + (Object.keys(SER).length > 14 ? `<span class="chip">+${Object.keys(SER).length - 14}</span>` : '');
  }
  $('sel-alt').addEventListener('change', (e) => { alt = +e.target.value; CV = null; showAlt(); });
  $('c-start').addEventListener('change', (e) => { if (!e.target.value) return; M.window.start = e.target.value.replace('T', ' ').slice(0, 16); if (M.window.lookback && T(M.window.lookback) >= T(M.window.start)) delete M.window.lookback; markChanged(); renderSetup(); });
  $('c-end').addEventListener('change', (e) => { if (!e.target.value) return; M.window.end = e.target.value.replace('T', ' ').slice(0, 16); markChanged(); renderSetup(); });
  $('c-dt').addEventListener('change', (e) => { M.window.dt = +e.target.value; markChanged(); renderSetup(); });
  $('q-scale').addEventListener('change', (e) => { const v = +e.target.value; if (!(v >= 0) || e.target.value.trim() === '') { e.target.setAttribute('aria-invalid', 'true'); return; } e.target.removeAttribute('aria-invalid'); scale = v; markChanged(); renderSetup(); });
  function fitWindow() {
    const used = M.nodes.map(n => ((A().inflows || {})[n.id] || n.inflow || {}).series).filter(k => SER[k]).map(k => SER[k]); if (!used.length) return;
    const a = Math.max(...used.map(s => s.start)), b = Math.min(...used.map(s => s.start + s.interval * 60000 * s.values.length)); if (b <= a) return;
    M.window.start = R.iso(a); M.window.end = R.iso(b); delete M.window.lookback; const h = Math.max(...used.map(s => s.interval)) / 60; M.window.dt = DTS.filter(x => x <= Math.max(h, 0.25)).pop();
  }
  $('c-fit').addEventListener('click', () => { fitWindow(); CV = null; markChanged(); renderSetup(); });
  $('alt-dup').addEventListener('click', () => { const a = clone(A()); a.name = uniq(M.alternatives, a.name); delete a.ref; M.alternatives.push(a); alt = M.alternatives.length - 1; showAlt(); });
  $('alt-del').addEventListener('click', () => { if (M.alternatives.length < 2) return; M.alternatives.splice(alt, 1); ALL.splice(alt, 1); alt = Math.max(0, alt - 1); showAlt(); });

  // ---------- KPIs ----------
  function renderKpis() {
    if (!OUT) { $('kpis').innerHTML = `<div class="empty">${esc(t('noRun'))}</div>`; return; }
    const u = U(), card = (k, v, un, s) => `<div class="kpi"><span class="eyebrow">${esc(k)}</span><span class="v">${v}<small>${un}</small></span>${s.filter(Boolean).map(x => `<span class="s">${x}</span>`).join('')}</div>`, h = [];
    for (const n of reservoirs().slice(0, 4)) { const s = OUT.nodes[n.id].stats, full = n.pool[n.pool.length - 1][2]; h.push(card(`${n.name} · ${t('kEl')}`, fx(s.maxElev.v), u.len, [`${fTime(s.maxElev.t)} · ${esc(t('kOf', fx(s.maxStor / full * 100, 0)))}`, `${esc(t('inflow'))} ${fq(s.peakIn.v)} → ${esc(t('outflow'))} ${fq(s.peakOut.v)} ${u.q}`])); }
    const ctl = M.nodes.filter(n => n.type !== 'reservoir' && (Number.isFinite(n.limit) || !n.down || n.divert)).slice(0, 4);
    for (const n of ctl) { const s = OUT.nodes[n.id].stats, c = s.peakUnreg.v > 0 ? (1 - s.peakOut.v / s.peakUnreg.v) * 100 : 0; h.push(card(`${n.name} · ${t('kPk')}`, fq(s.peakOut.v), u.q, [`<span class="${c >= 0 ? 'down' : 'up'}">${esc(t('kCut', fx(c, 0)))}</span> · ${esc(t('kUn', fq(s.peakUnreg.v)))}`, Number.isFinite(n.limit) && `<span class="${s.overLimit ? 'up' : ''}">${esc(t('kOver', fx(s.overLimit, 0), fx(s.overLimitUnreg, 0)))}</span>`, s.demand > 0 && `${esc(t('kSup'))} ${fx(s.diverted / s.demand * 100, 1)}%`])); }
    $('kpis').innerHTML = h.join('');
  }

  // ---------- network ----------
  const NV = { x: 0, y: 0, k: 0 }, net = $('net'); let NW = 400, NH = 340;
  const px = (n) => [(n.x - NV.x) * NV.k, (n.y - NV.y) * NV.k];
  function fitNet() { const X = M.nodes.map(n => n.x), Y = M.nodes.map(n => n.y), x0 = Math.min(...X), x1 = Math.max(...X), y0 = Math.min(...Y), y1 = Math.max(...Y), mx = 70, mt = 60, mb = 56; NV.k = Math.min(3, Math.max(0.05, Math.min((NW - 2 * mx) / Math.max(1, x1 - x0), (NH - mt - mb) / Math.max(1, y1 - y0)))); NV.x = (x0 + x1) / 2 - NW / 2 / NV.k; NV.y = (y0 + y1) / 2 - ((NH + mt - mb) / 2) / NV.k; NV.k0 = NV.k; }
  function renderNet() {
    const b = $('net-box').getBoundingClientRect(); if (b.width) { NW = b.width; NH = b.height; } if (!NV.k) fitNet();
    const q = (id) => OUT && OUT.nodes[id] && OUT.nodes[id].stats.peakOut.v, mx = Math.max(1, ...M.nodes.map(n => q(n.id) || 0)); let h = '';
    for (const n of M.nodes) { const d = n.down && node(n.down.to); if (!d) continue; const [x1, y1] = px(n), [x2, y2] = px(d), w = 2 + 5 * Math.sqrt((q(n.id) || 0) / mx), L = Math.hypot(x2 - x1, y2 - y1) || 1, ux = (x2 - x1) / L, uy = (y2 - y1) / L, cx = (x1 + x2) / 2, cy = (y1 + y2) / 2, s = 5 + w / 2; h += `<line class="link" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" style="stroke-width:${w.toFixed(1)}"/>`; if (L > 44) h += `<path class="arrow" d="M${cx + ux * s},${cy + uy * s}L${cx - ux * s - uy * s},${cy - uy * s + ux * s}L${cx - ux * s + uy * s},${cy - uy * s - ux * s}z"/>`; }
    const boxes = [];
    M.nodes.forEach((n, i) => {
      const [x, y] = px(n), o = OUT && OUT.nodes[n.id], st = o && o.stats, over = st && st.overLimit > 0; let g;
      if (n.type === 'reservoir') { const f = st ? Math.max(0.04, Math.min(1, st.maxStor / n.pool[n.pool.length - 1][2])) : 0, r = 15, yb = 11, top = yb - 24 * f, hw = r * f; g = `<path class="shape" d="M-${r},-13H${r}L0,11z"/>${f ? `<path class="fill" d="M${-hw},${top}H${hw}L0,${yb}z"/>` : ''}`; } else g = '<circle class="shape" r="8"/>';
      // label on the side with fewer overlaps
      const w = Math.max(n.name.length * 7, 40), cand = [[14, 4, 'start'], [-14, 4, 'end'], [0, -20, 'middle'], [0, 24, 'middle'], [10, -16, 'start'], [-10, -16, 'end'], [10, 22, 'start'], [-10, 22, 'end']].map(([dx, dy, an]) => { const l = x + dx - (an === 'end' ? w : an === 'middle' ? w / 2 : 0); const bx = [l, y + dy - 11, l + w, y + dy + 15]; let hit = false, c = (bx[0] < 4 || bx[2] > NW - (bx[1] < 130 ? 42 : 4) ? 3 : 0) + (bx[1] < 2 || bx[3] > NH ? 3 : 0); for (const p of boxes) if (bx[0] < p[2] && bx[2] > p[0] && bx[1] < p[3] && bx[3] > p[1]) { c += 5; hit = true; } for (const m of M.nodes) if (m !== n) { const [a, d] = px(m); if (a > bx[0] - 8 && a < bx[2] + 8 && d > bx[1] - 8 && d < bx[3] + 8) c += 2; } return { dx, dy, an, bx, c, hit }; }).sort((a, b) => a.c - b.c)[0];
      const name = !cand.hit || n.id === sel; if (name) boxes.push(cand.bx); // a label that would cover another is left out; zoom in or point to see it
      h += `<g class="node${n.id === sel ? ' sel' : ''}${over ? ' over' : ''}" data-i="${i}" tabindex="0" role="button" aria-label="${esc(n.name)}" transform="translate(${x.toFixed(1)},${y.toFixed(1)})">${g}<circle r="18" fill="transparent"/><title>${esc(n.name)}${st ? ` · ${fq(st.peakOut.v)} ${U().q}` : ''}</title>${!name ? '' : `<text class="lbl" x="${cand.dx}" y="${cand.dy}" text-anchor="${cand.an}">${esc(n.name)}</text>`}${st && name ? `<text class="pk" x="${cand.dx}" y="${cand.dy + 13}" text-anchor="${cand.an}">${fq(st.peakOut.v)}</text>` : ''}</g>`;
    });
    const act = document.activeElement, fi = act && act.closest && act.closest('#net .node') ? act.closest('.node').dataset.i : null;
    net.innerHTML = h; if (fi != null) { const f = net.querySelector(`.node[data-i="${fi}"]`); if (f) f.focus({ preventScroll: true }); }
    net.classList.toggle('edit', editing); $('z-lvl').textContent = `${Math.round(NV.k / (NV.k0 || NV.k) * 100)}%`;
    $('net-legend').innerHTML = `<span>▽ ${esc(t('reservoir'))} (${esc(t('legFill'))})</span><span>○ ${esc(t('junction'))}</span><span>${esc(t('pOut'))} (${U().q})</span>${M.nodes.some(n => Number.isFinite(n.limit)) ? `<span><span class="swatch" style="border:2px solid var(--bad);border-radius:99px"></span>${esc(t('legOver'))}</span>` : ''}`;
    $('net-hint').textContent = t($('net-panel').classList.contains('as-list') ? 'listHint' : editing ? 'netEditHint' : 'netHint');
  }
  function zoomNet(f, x = NW / 2, y = NH / 2) { const k = Math.min(40 * NV.k0, Math.max(0.3 * NV.k0, NV.k * f)); NV.x += x / NV.k - x / k; NV.y += y / NV.k - y / k; NV.k = k; renderNet(); }
  $('net-box').addEventListener('wheel', (e) => { if ($('net-panel').classList.contains('as-list')) return; e.preventDefault(); const b = net.getBoundingClientRect(); zoomNet(Math.exp(-e.deltaY * 0.0015), e.clientX - b.left, e.clientY - b.top); }, { passive: false });
  let nd = null;
  net.addEventListener('pointerdown', (e) => { if (e.button) return; const g = e.target.closest('.node'); nd = { x: e.clientX, y: e.clientY, i: g ? +g.dataset.i : -1, moved: false }; net.setPointerCapture(e.pointerId); });
  net.addEventListener('pointermove', (e) => { if (!nd) return; const dx = e.clientX - nd.x, dy = e.clientY - nd.y; if (!nd.moved && Math.hypot(dx, dy) < 4) return; nd.moved = true; nd.x = e.clientX; nd.y = e.clientY; if (editing && nd.i >= 0) { const n = M.nodes[nd.i]; n.x += dx / NV.k; n.y += dy / NV.k; } else { NV.x -= dx / NV.k; NV.y -= dy / NV.k; net.classList.add('drag'); } renderNet(); });
  net.addEventListener('pointerup', () => { if (nd && !nd.moved && nd.i >= 0) select(M.nodes[nd.i].id); if (nd && nd.moved && editing && nd.i >= 0) { const n = M.nodes[nd.i]; n.x = Math.round(n.x); n.y = Math.round(n.y); renderFile(); } nd = null; net.classList.remove('drag'); });
  net.addEventListener('pointercancel', () => { nd = null; net.classList.remove('drag'); });
  net.addEventListener('keydown', (e) => { const g = e.target.closest('.node'); if (g && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); select(M.nodes[+g.dataset.i].id); } });
  $('z-in').addEventListener('click', () => zoomNet(1.4)); $('z-out').addEventListener('click', () => zoomNet(1 / 1.4)); $('z-all').addEventListener('click', () => { fitNet(); renderNet(); });
  $('z-fit').addEventListener('click', () => { const on = $('main').classList.toggle('net-big'); $('z-fit').setAttribute('aria-pressed', on); $('z-fit').title = t(on ? 'zShrink' : 'zFit'); NV.k = 0; renderNet(); renderChart(); });
  function setEditing(on) { editing = on; $('net-edit').setAttribute('aria-checked', on); $('net-tools').hidden = !on; if (on && $('net-panel').classList.contains('as-list')) setList(false); if (M) renderNet(); }
  $('net-edit').addEventListener('click', () => setEditing(!editing));
  const newId = () => { let i = 1; while (node('n' + i)) i++; return 'n' + i; };
  function addNode(type) {
    const id = newId(), c = cur(), x = Math.round(c.x + 70 / NV.k), y = Math.round(c.y - 50 / NV.k), name = uniq(M.nodes, t(type) + ' ' + (M.nodes.filter(n => n.type === type).length + 1));
    const to = c.type === 'junction' ? c.id : c.down && c.down.to, n = type === 'reservoir' ? newReservoir(id, name, x, y) : { id, name, type, x, y, inflow: { series: null }, down: null };
    if (to) n.down = { to, method: 'null' };
    M.nodes.push(n); if (type === 'reservoir') for (const a of M.alternatives) a.start[id] = 118; NV.k = 0; sel = id; markChanged(); renderAll();
  }
  $('add-res').addEventListener('click', () => addNode('reservoir')); $('add-jn').addEventListener('click', () => addNode('junction'));
  $('del-node').addEventListener('click', () => {
    if (M.nodes.length < 2) { showError(t('needOne')); return; }
    const c = cur(); M.nodes = M.nodes.filter(n => n !== c);
    for (const n of M.nodes) { if (n.down && n.down.to === c.id) n.down = c.down && c.down.to !== n.id ? Object.assign({}, n.down, { to: c.down.to }) : null; for (const s of n.opsets || []) for (const r of s.rules.filter(r => r.at === c.id)) { s.rules = s.rules.filter(x => x !== r); for (const z of s.zones) z.rules = z.rules.filter(x => x !== r.name); } }
    for (const a of M.alternatives) for (const k of ['ops', 'start', 'startRelease', 'ref', 'inflows', 'lookbackElev', 'lookbackRelease']) if (a[k]) delete a[k][c.id];
    OUT = null; ALL = []; sel = M.nodes[0].id; markChanged(); renderAll();
  });

  // list view
  function setList(on) { $('net-panel').classList.toggle('as-list', on); $('net-list').hidden = !on; $('net-mode').setAttribute('aria-checked', on); if (M) { renderNet(); renderList(); } }
  $('net-mode').addEventListener('click', () => { const on = !$('net-panel').classList.contains('as-list'); if (on) setEditing(false); setList(on); });
  function renderList() {
    if ($('net-list').hidden) return; const q = $('nl-q').value.trim().toLowerCase(), k = $('nl-kind').value;
    $('nl-kind').innerHTML = opts([['', t('listAll')], ['reservoir', t('reservoir')], ['junction', t('junction')]], k); $('nl-search').classList.toggle('on', !!k);
    const l = M.nodes.filter(n => (!q || n.name.toLowerCase().includes(q)) && (!k || n.type === k));
    const spark = (a) => { const m = Math.max(1e-9, ...a), s = Math.max(1, Math.floor(a.length / 92)); let d = ''; for (let i = 0; i < a.length; i += s) d += `${d ? 'L' : 'M'}${(i / a.length * 92).toFixed(1)},${(19 - a[i] / m * 18).toFixed(1)}`; return `<svg viewBox="0 0 92 20" aria-hidden="true"><path class="a" d="${d}L92,20L0,20z"/><path d="${d}"/></svg>`; };
    $('nl').innerHTML = l.map(n => { const o = OUT && OUT.nodes[n.id]; return `<div class="nl-row${n.id === sel ? ' sel' : ''}" role="option" aria-selected="${n.id === sel}" data-id="${esc(n.id)}"><span class="n">${esc(n.name)}</span><span class="k">${esc(t(n.type))}</span>${o ? `<span class="p">${fq(o.stats.peakOut.v)}<small>${U().q}</small></span>${spark(o.outflow)}` : ''}</div>`; }).join('') || `<div class="nl-empty">${esc(t('listNone'))}</div>`;
    $('nl-count').textContent = t('listCount', l.length, M.nodes.length);
  }
  $('nl-q').addEventListener('input', renderList); $('nl-kind').addEventListener('change', renderList);
  $('nl').addEventListener('click', (e) => { const r = e.target.closest('.nl-row'); if (r) select(r.dataset.id); });
  $('nl').addEventListener('keydown', (e) => { if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return; e.preventDefault(); const l = [...$('nl').querySelectorAll('.nl-row')], i = l.findIndex(r => r.dataset.id === sel), n = l[Math.max(0, Math.min(l.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]; if (n) { select(n.dataset.id); const s = $('nl').querySelector('.sel'); if (s) s.scrollIntoView({ block: 'nearest' }); } });
  function select(id) { if (id === sel) return; sel = id; renderNet(); renderList(); renderChart(); renderOps(); renderParams(); renderDecision(); renderTable(); renderFile(); }

  // ---------- chart ----------
  const svg = $('chart'); let CV = null, CG = null; // visible time range, geometry
  const ticks = (a, b, n) => { const s = (b - a) / n || 1, p = 10 ** Math.floor(Math.log10(s)), m = s / p, st = (m > 5 ? 10 : m > 2 ? 5 : m > 1 ? 2 : 1) * p, out = []; for (let v = Math.ceil(a / st - 1e-9) * st; v <= b + st * 1e-9; v += st) out.push(+v.toFixed(10)); return out; };
  function refs(n) { const r = (A().ref || {})[n.id] || {}, out = {}; for (const k of ['flow', 'elev']) if (r[k] && SER[r[k]] && OUT) { const v = R.resample(SER[r[k]], OUT.times, OUT.dtH); if (v.some(x => !Number.isNaN(x))) out[k] = v; } return out; }
  function whyText(r) { const w = I18N[LANG].reason; return r.startsWith('rule:') ? w.rule + r.slice(5) : w[r] || r; }
  function renderChart() {
    const n = cur(), res = n.type === 'reservoir', o = OUT && OUT.nodes[n.id], u = U();
    $('el-kind').textContent = t(n.type); $('el-name').textContent = n.name; $('chart-empty').hidden = !!o; svg.style.display = o ? '' : 'none'; $('tip').hidden = true;
    if (!o) { $('chart-empty').textContent = t('noRun'); $('legend').innerHTML = ''; $('el-chips').innerHTML = ''; $('fit').hidden = true; $('c-reset').hidden = true; CG = null; return; }
    const s = o.stats, rf = refs(n), TT = OUT.times, N = TT.length;
    $('el-chips').innerHTML = (res ? [`${t('opset')}: ${o.opset.name}`, `${t('stor')} ${fq(s.startStor)} → ${fq(s.endStor)} ${u.stor}`] : [Number.isFinite(n.limit) ? `${t('limit')} ${fq(n.limit)} ${u.q}` : null]).filter(Boolean).map(c => `<span class="chip">${esc(c)}</span>`).join('');
    const t0 = TT[0], t1 = TT[N - 1]; if (!CV || CV.a < t0 || CV.b > t1 || CV.b <= CV.a) CV = { a: t0, b: t1 };
    const W = Math.max(320, $('chart-box').clientWidth), ml = 56, mr = 12, he = res ? 220 : 0, hf = res ? 190 : 330, y0 = 22, gap = res ? 34 : 0, H = y0 + he + gap + hf + 30;
    const X = (v) => ml + (v - CV.a) / (CV.b - CV.a) * (W - ml - mr), step = OUT.dtH * 3600000;
    const i0 = Math.max(0, Math.floor((CV.a - t0) / step)), i1 = Math.min(N - 1, Math.ceil((CV.b - t0) / step));
    const range = (as) => { let a = Infinity, b = -Infinity; for (const l of as) for (let i = i0; i <= i1; i++) { const v = l[i]; if (v < a) a = v; if (v > b) b = v; } return [a, b]; };
    const path = (a, Y) => { const k = Math.max(1, Math.floor((i1 - i0) / (W * 1.5))); let d = '', on = false; for (let i = i0; i <= i1; i += k) { let v = a[i]; if (k > 1) { let lo = v, hi = v; for (let j = i; j < Math.min(i + k, i1 + 1); j++) { if (a[j] < lo) lo = a[j]; if (a[j] > hi) hi = a[j]; } if (Number.isNaN(v)) { on = false; continue; } d += `${on ? 'L' : 'M'}${X(TT[i]).toFixed(1)},${Y(lo).toFixed(1)}L${X(TT[i]).toFixed(1)},${Y(hi).toFixed(1)}`; on = true; continue; } if (Number.isNaN(v)) { on = false; continue; } d += `${on ? 'L' : 'M'}${X(TT[i]).toFixed(1)},${Y(v).toFixed(1)}`; on = true; } return d; };
    const span = CV.b - CV.a, DAY = 86400000, xs = []; // time ticks
    const steps = [1, 3, 6, 12, 24, 48, 120, 240, 720].map(h => h * 3600000), st = steps.find(q => span / q <= W / 85) || 1440 * 3600000;
    if (span > 120 * DAY) { const d = new Date(CV.a); let y = d.getUTCFullYear(), m = d.getUTCMonth(); const every = Math.max(1, Math.ceil(span / (30.4 * DAY) / (W / 60))); for (let v = Date.UTC(y, m, 1); v <= CV.b; m += every, v = Date.UTC(y, m, 1)) if (v >= CV.a) xs.push([v, `${t('mon')[new Date(v).getUTCMonth()]} ${String(new Date(v).getUTCFullYear()).slice(2)}`]); } else for (let v = Math.ceil(CV.a / st) * st; v <= CV.b; v += st) xs.push([v, v % DAY ? `${p2(new Date(v).getUTCHours())}:00` : fDay(v)]);
    const axis = (ya, yb, Y, nt, title, last, bottom) => { const tv = ticks(ya, yb, nt), dd = Math.max(0, Math.min(3, -Math.floor(Math.log10((tv[1] - tv[0]) || 1) + 1e-9))); return `<g class="axis">${tv.map(v => `<line class="g" x1="${ml}" x2="${W - mr}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}"/><text x="${ml - 6}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end">${fx(v, dd)}</text>`).join('')}${xs.map(([v]) => `<line class="g" x1="${X(v).toFixed(1)}" x2="${X(v).toFixed(1)}" y1="${Y(yb).toFixed(1)}" y2="${bottom}"/>`).join('')}<line class="base" x1="${ml}" x2="${W - mr}" y1="${bottom}" y2="${bottom}"/>${last ? xs.map(([v, l]) => `<text x="${X(v).toFixed(1)}" y="${bottom + 17}" text-anchor="middle">${esc(l)}</text>`).join('') : ''}</g><text class="ptitle" x="${ml}" y="${(Y(yb) - 8).toFixed(1)}">${esc(title)}</text>`; };
    let h = `<defs><clipPath id="cp1"><rect x="${ml}" y="${y0}" width="${W - ml - mr}" height="${Math.max(1, he)}"/></clipPath><clipPath id="cp2"><rect x="${ml}" y="${y0 + he + gap}" width="${W - ml - mr}" height="${hf}"/></clipPath></defs>`;
    if (res) {
      let [a, b] = range([o.elev, o.guide, ...(rf.elev ? [rf.elev] : [])]); const z = o.levels.map(l => range([l])[1]); const above = z.filter(v => v > b).sort((p, q) => p - q)[0]; if (above != null && above - b < (b - a) * 1.2 + 1) b = above; const pad = Math.max(0.1, (b - a) * 0.08); a -= pad; b += pad;
      const bot = y0 + he, Y = (v) => bot - (v - a) / (b - a) * he; h += '<g clip-path="url(#cp1)">';
      const last = o.levels.length;
      o.levels.forEach((l, k) => { const lower = o.levels[k + 1]; h += `<path class="zone" style="fill:var(--z${k % 5})" d="${path(l, Y)}L${X(TT[i1]).toFixed(1)},${lower ? Y(lower[i1]).toFixed(1) : bot + 5}${lower ? path(lower, Y).replace(/^M/, 'L').split('L').filter(Boolean).reverse().map(p => 'L' + p).join('') : `L${X(TT[i0]).toFixed(1)},${bot + 5}`}z"/>`; });
      h += '</g>' + axis(a, b, Y, 5, `${t('elev')} (${u.len})`, false, bot) + '<g clip-path="url(#cp1)">';
      const used = []; o.levels.forEach((l, k) => { const y = Y(l[i1]) + 13; if (y < y0 + 8 || y > bot - 2 || used.some(q => Math.abs(q - y) < 12)) return; used.push(y); h += `<text class="zlbl" x="${W - mr - 5}" y="${y.toFixed(1)}" text-anchor="end">${esc(o.opset.zones[k].name)}</text>`; });
      h += `<path class="line guide" d="${path(o.guide, Y)}"/><path class="line elev" d="${path(o.elev, Y)}"/>${rf.elev ? `<path class="line ref" d="${path(rf.elev, Y)}"/>` : ''}</g>`;
    }
    const spill = res && o.spill.some((v, i) => v > 0), lines = res ? [['in', o.inflow], ...(spill ? [['spill', o.spill]] : []), ['out', o.outflow]] : [['unreg', o.unreg], ...(n.inflow && M.nodes.some(x => x.down && x.down.to === n.id) ? [['local', o.local]] : []), ...(o.diverted ? [['div', o.diverted]] : []), ['out', o.outflow]];
    if (rf.flow) lines.push(['ref', rf.flow]);
    let top = range(lines.map(l => l[1]))[1]; if (!res && Number.isFinite(n.limit) && n.limit < top * 1.6) top = Math.max(top, n.limit); top = top > 0 ? top * 1.06 : 1;
    const fb = y0 + he + gap + hf, YF = (v) => fb - v / top * hf; h += axis(0, top, YF, 5, `${t('flow')} (${u.q})`, true, fb) + '<g clip-path="url(#cp2)">' + lines.map(([c, a]) => `<path class="line ${c}" d="${path(a, YF)}"/>`).join('') + (!res && Number.isFinite(n.limit) ? `<line class="line limit" x1="${ml}" x2="${W - mr}" y1="${YF(n.limit)}" y2="${YF(n.limit)}"/>` : '') + '</g>';
    h += `<line class="hair" id="hair" y1="${y0}" y2="${fb}" visibility="hidden"/>`;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.innerHTML = h; CG = { ml, mr, W, n, o, rf, res, lines };
    $('c-reset').hidden = CV.a === t0 && CV.b === t1;
    const key = { in: ['inflow', '--s-in'], out: [res ? 'outflow' : 'flow', '--s-ws'], spill: ['spill', '--s-div'], unreg: ['unreg', '--s-in', 'dash'], local: ['local', '--s-base'], div: ['divert', '--s-div'], ref: ['ref', '--s-ref', 'dot'] };
    const lk = ([k, c, d]) => `<span><span class="lkey ${d || ''}" style="border-color:var(${c})"></span>${esc(t(k))}</span>`;
    $('legend').innerHTML = (res ? lk(['elev', '--s-ws']) + lk(['guide', '--s-guide', 'dash']) : '') + lines.map(([c]) => lk(key[c])).join('') + (!res && Number.isFinite(n.limit) ? lk(['limit', '--s-limit', 'dash']) : '') + (rf.elev && !rf.flow ? lk(key.ref) : '');
    const cards = []; for (const k of ['elev', 'flow']) if (rf[k]) { const f = R.fit(k === 'elev' ? o.elev : o.outflow, rf[k]); if (!f) continue; const un = k === 'elev' ? u.len : u.q, d = k === 'elev' ? 3 : 2; cards.push([`${t('fitOf')[k]} · ${t('maxd')}`, fx(f.max, d), un], [`${t('fitOf')[k]} · RMSE`, fx(f.rmse, d), un], [`${t('fitOf')[k]} · ${t('bias')}`, fx(f.bias, d), un], [`${t('fitOf')[k]} · NSE`, Number.isFinite(f.nse) ? fx(f.nse, 4) : '—', '']); }
    $('fit').hidden = !cards.length; if (cards.length) { const r = A().ref[n.id]; $('fit').innerHTML = `<div class="fit-head"><h3>${esc(t('fitTitle'))}</h3><span class="hint">${esc([r.elev, r.flow].filter(Boolean).join(' · '))}</span></div><div class="fit-grid">${cards.map(c => `<div><span class="k">${esc(c[0])}</span><span class="v">${c[1]}<small>${c[2]}</small></span></div>`).join('')}</div>`; }
  }
  const atX = (e) => { const b = svg.getBoundingClientRect(), x = (e.clientX - b.left) * CG.W / b.width; return CV.a + (x - CG.ml) / (CG.W - CG.ml - CG.mr) * (CV.b - CV.a); };
  function setView(a, b) { const t0 = OUT.times[0], t1 = OUT.times[OUT.times.length - 1], w = Math.min(t1 - t0, Math.max(b - a, Math.min(t1 - t0, OUT.dtH * 3600000 * 6))); a = Math.max(t0, Math.min(t1 - w, a)); CV = { a, b: a + w }; renderChart(); }
  svg.addEventListener('wheel', (e) => { if (!CG) return; e.preventDefault(); const c = atX(e), f = Math.exp(e.deltaY * 0.0015); setView(c - (c - CV.a) * f, c + (CV.b - c) * f); }, { passive: false });
  let cd = null;
  svg.addEventListener('pointerdown', (e) => { if (CG && !e.button) { cd = { x: e.clientX, a: CV.a, b: CV.b }; svg.setPointerCapture(e.pointerId); } });
  svg.addEventListener('pointerup', () => { cd = null; $('chart-box').classList.remove('drag'); }); svg.addEventListener('pointercancel', () => { cd = null; $('chart-box').classList.remove('drag'); });
  svg.addEventListener('pointermove', (e) => {
    if (!CG) return;
    if (cd) { const w = svg.getBoundingClientRect().width * (1 - (CG.ml + CG.mr) / CG.W), d = (cd.x - e.clientX) / w * (cd.b - cd.a); if (Math.abs(cd.x - e.clientX) > 3) { $('chart-box').classList.add('drag'); setView(cd.a + d, cd.b + d); } return; }
    const i = Math.max(0, Math.min(OUT.times.length - 1, Math.round((atX(e) - OUT.times[0]) / (OUT.dtH * 3600000)))), { o, res, n, rf, lines } = CG, u = U(), x = CG.ml + (OUT.times[i] - CV.a) / (CV.b - CV.a) * (CG.W - CG.ml - CG.mr), hair = $('hair');
    hair.setAttribute('x1', x); hair.setAttribute('x2', x); hair.setAttribute('visibility', x >= CG.ml - 1 && x <= CG.W - CG.mr + 1 ? 'visible' : 'hidden');
    const r = (k, v) => `<div class="r"><span>${esc(k)}</span><b>${v}</b></div>`, nm = { in: 'inflow', out: res ? 'outflow' : 'flow', spill: 'spill', unreg: 'unreg', local: 'local', div: 'divert', ref: 'ref' };
    $('tip').innerHTML = `<div class="t">${fTime(OUT.times[i])}</div>` + (res ? r(t('elev'), `${fx(o.elev[i])} ${u.len}`) + (rf.elev && !Number.isNaN(rf.elev[i]) ? r(`${t('ref')} (${t('elev')})`, `${fx(rf.elev[i])} ${u.len}`) : '') + r(t('guide'), fx(o.guide[i])) + r(t('stor'), `${fq(o.stor[i])} ${u.stor}`) : '') + lines.map(([c, a]) => r(t(nm[c]), `${fq(a[i])} ${u.q}`)).join('') + (res ? `<div class="why">${esc(o.opset.zones[o.zone[i]].name)} · ${esc(whyText(o.reason[i]))}</div>` : '');
    $('tip').hidden = false; const b = $('chart-box').getBoundingClientRect(), tw = $('tip').offsetWidth, sx = x * b.width / CG.W; $('tip').style.left = `${sx + tw + 18 > b.width ? Math.max(0, sx - tw - 12) : sx + 12}px`; $('tip').style.top = `${Math.max(0, Math.min(b.height - $('tip').offsetHeight, e.clientY - b.top - 30))}px`;
  });
  svg.addEventListener('pointerleave', () => { if (cd) return; $('tip').hidden = true; const h = $('hair'); if (h) h.setAttribute('visibility', 'hidden'); });
  $('c-reset').addEventListener('click', () => { CV = null; renderChart(); });

  // ---------- operations editor ----------
  function renderOps() {
    const n = cur(), res = n.type === 'reservoir'; $('ops-panel').hidden = !res; if (!res) return;
    const ni = M.nodes.indexOf(n), set = setOf(n), si = n.opsets.indexOf(set), sp = `nodes/${ni}/opsets/${si}`, u = U(); $('o-title').textContent = t('opsTitle', n.name, set.name);
    const z = set.zones.map((zo, i) => { const zp = `${sp}/zones/${i}`; return `<div class="card"><div class="card-head"><span class="zkey" style="background:var(--z${i % 5})"></span>${inp(zp + '/name', 'text', t('name'))}${btn('move', [sp + '/zones', i, -1], '↑', t('upT'), !i)}${btn('move', [sp + '/zones', i, 1], '↓', t('downT'), i === set.zones.length - 1)}${btn('delzone', [sp, i], '×', t('del'), set.zones.length < 2)}</div>
      ${rowsEd(zp + '/levels', [t('date'), `${t('topOf')} (${u.len})`], ['md', 'num'])}
      <ol class="prio">${zo.rules.map((r, k) => `<li><b>${k + 1}</b><span>${esc(r)}</span>${btn('move', [zp + '/rules', k, -1], '↑', t('upT'), !k)}${btn('move', [zp + '/rules', k, 1], '↓', t('downT'), k === zo.rules.length - 1)}${btn('delrow', [zp + '/rules', k], '×', t('del'))}</li>`).join('') || `<li class="hint">${esc(t('noRules'))}</li>`}</ol>
      ${set.rules.some(r => !zo.rules.includes(r.name)) ? `<select data-addrule="${zp}/rules" aria-label="${esc(t('pickRule'))}">${opts([['', t('pickRule')], ...set.rules.filter(r => !zo.rules.includes(r.name)).map(r => [r.name, r.name])], '')}</select>` : ''}
      <div class="inline"><label><input type="checkbox" data-p="${zp}/inactive" data-k="bool"${zo.inactive ? ' checked' : ''}> ${esc(t('inactive'))}</label></div></div>`; }).join('');
    const rl = set.rules.map((r, i) => { const rp = `${sp}/rules/${i}`, down = /^down/.test(r.type), rate = /^(incr|decr)$/.test(r.type), by = r.by || 'const', hd = { date: t('date'), elev: `${t('elev')} (${u.len})`, inflow: `${t('inflow')} (${u.q})`, release: `${t('outflow')} (${u.q})` }[by];
      return `<div class="card"><div class="card-head">${inp(rp + '/name', 'text', t('name'))}${btn('delrule', [sp, i], '×', t('del'))}</div><div class="inline">${pick(rp + '/type', Object.entries(t('rtypes')), t('rules'), 'rtype')}${down ? pick(rp + '/at', M.nodes.filter(x => x !== n).map(x => [x.id, x.name]), t('node')) : `<select data-p="${rp}/by" data-k="rby" aria-label="${esc(t('value'))}">${opts((rate ? ['const', 'release'] : ['const', 'date', 'elev', 'inflow']).map(k => [k, t('by')[k]]), by)}</select>`}${by === 'const' || down ? `<label>${inp(rp + '/value', 'num', t('value'))} ${u.q}${rate ? '/h' : ''}</label>` : ''}</div>${by !== 'const' && !down ? rowsEd(rp + '/table', [hd, `${t('value')} (${u.q}${rate ? '/h' : ''})`], [by === 'date' ? 'md' : 'num', 'num']) : ''}</div>`; }).join('');
    $('ops').innerHTML = `<div class="block"><div class="inline"><label>${esc(t('opsetName'))} ${inp(sp + '/name', 'text')}</label><label>${esc(t('guideIs'))} ${pick(sp + '/guide', set.zones.map(x => [x.name, x.name]), t('guide'))}</label>${tbtn('dupset', [`nodes/${ni}`], t('dupSet'))}${n.opsets.length > 1 ? tbtn('delset', [`nodes/${ni}`], t('del')) : ''}</div></div>
      <div class="block"><div class="inline"><h3>${esc(t('zones'))}</h3>${tbtn('addzone', [sp], t('addZone'))}</div><div class="cols">${z}</div></div>
      <div class="block"><div class="inline"><h3>${esc(t('rules'))}</h3>${tbtn('addrule', [sp], t('addRule'))}</div><div class="cols">${rl}</div></div>`;
  }

  // ---------- properties ----------
  function renderParams() {
    const n = cur(), i = M.nodes.indexOf(n), p = `nodes/${i}`, u = U(), d = n.down, sh = (k, html) => `<div class="field"><label>${esc(k)}</label>${html}</div>`, mon = (path) => `<div class="months">${t('mon').map((m, k) => `<label>${esc(m)}${inp(`${path}/${k}`, 'num', m)}</label>`).join('')}</div>`;
    $('p-title').textContent = t('paramsOf', n.name);
    let h = `<div class="block"><h3>${esc(t('general'))}</h3><div class="setup">${sh(t('name'), inp(p + '/name', 'text', t('name')).replace(' wide', ''))}${sh(t('downTo'), `<select data-p="${p}/down/to" data-k="down" aria-label="${esc(t('downTo'))}">${opts([['', t('none')], ...M.nodes.filter(x => x !== n).map(x => [x.id, x.name])], d && d.to)}</select>`)}${d && d.to ? sh(t('routing'), `<select data-p="${p}/down/method" data-k="method" aria-label="${esc(t('routing'))}">${opts(Object.entries(t('rmeth')).filter(([k]) => k !== 'coef' || d.method === 'coef'), d.method)}</select>`) + (d.method === 'lag' ? sh(t('lagH'), inp(p + '/down/lag', 'num', t('lagH'))) : d.method === 'muskingum' ? sh(t('kH'), inp(p + '/down/K', 'num', 'K')) + sh('X', inp(p + '/down/X', 'num', 'X')) + sh(t('sub'), inp(p + '/down/n', 'num', t('sub'))) : '') : ''}${n.type !== 'reservoir' ? sh(`${t('limitL')} (${u.q})`, inp(p + '/limit', 'opt', t('limitL'))) : sh(`${t('seep')} (${u.q})`, inp(p + '/seepage', 'opt', t('seep')))}</div></div>`;
    if (n.type === 'reservoir') {
      h += `<div class="cols"><div class="block"><h3>${esc(t('poolT'))}</h3><div class="scroll">${rowsEd(p + '/pool', [`${t('elev')} (${u.len})`, `${t('area')} (${u.area})`, `${t('stor')} (${u.stor})`], ['num', 'num', 'num'])}</div></div><div class="block"><div class="inline"><h3>${esc(t('outletsT'))}</h3>${tbtn('addoutlet', [p], t('addOutlet'))}</div><div class="scroll outs">${n.outlets.map((o, k) => `<div class="card"><div class="card-head">${inp(`${p}/outlets/${k}/name`, 'text', t('name'))}${btn('deloutlet', [p, k], '×', t('del'))}</div><div class="inline">${pick(`${p}/outlets/${k}/kind`, Object.entries(t('kinds')), t('kind'))}</div>${rowsEd(`${p}/outlets/${k}/table`, [`${t('elev')} (${u.len})`, `${t('capacity')} (${u.q})`], ['num', 'num'])}</div>`).join('')}</div></div></div>`;
      h += `<div class="block"><h3>${esc(t('evapT', u.evap))}</h3>${mon(p + '/evap')}</div>`;
    } else h += `<div class="block"><div class="inline"><h3>${esc(t('divT', u.q))}</h3>${n.divert ? tbtn('deldiv', [p], t('del')) : tbtn('adddiv', [p], t('addDiv'))}</div>${n.divert ? mon(p + '/divert/monthly') : ''}</div>`;
    const rp = `alternatives/${alt}/ref/${n.id}`, rs = (k) => `<select data-p="${esc(rp)}/${k}" data-k="pick" aria-label="${esc(t('ref'))}">${opts(seriesOpts(get(M, `${rp}/${k}`)), get(M, `${rp}/${k}`))}</select>`;
    h += `<div class="block"><h3>${esc(t('refT'))}</h3><div class="inline"><label>${esc(t('fitOf').flow)} ${rs('flow')}</label>${n.type === 'reservoir' ? `<label>${esc(t('fitOf').elev)} ${rs('elev')}</label>` : ''}</div></div>`;
    $('params').innerHTML = h;
  }

  // ---------- tables ----------
  function segments(o) { const out = []; for (let i = 0; i < o.reason.length; i++) { const l = out[out.length - 1]; if (l && l.z === o.zone[i] && l.r === o.reason[i]) { l.b = i; } else out.push({ a: i, b: i, z: o.zone[i], r: o.reason[i] }); } return out; }
  function renderDecision() {
    const n = cur(), o = OUT && OUT.nodes[n.id]; $('dec-panel').hidden = !o || n.type !== 'reservoir'; if ($('dec-panel').hidden) return;
    const u = U(), mm = (a, s, f) => { let lo = Infinity, hi = -Infinity; for (let i = s.a; i <= s.b; i++) { lo = Math.min(lo, a[i]); hi = Math.max(hi, a[i]); } return f(lo) === f(hi) ? f(lo) : `${f(lo)} – ${f(hi)}`; }, e2 = (v) => fx(v);
    $('d-title').textContent = t('decTitle', n.name);
    $('decision').innerHTML = `<thead><tr><th>${esc(t('from'))}</th><th>${esc(t('to'))}</th><th>${esc(t('zoneL'))}</th><th>${esc(t('why'))}</th><th>${esc(t('hrs'))}</th><th>${esc(t('inflow'))} (${u.q})</th><th>${esc(t('outflow'))} (${u.q})</th><th>${esc(t('elev'))} (${u.len})</th></tr></thead><tbody>${segments(o).map(s => `<tr tabindex="0" data-a="${s.a}" data-b="${s.b}"><td>${fTime(OUT.times[s.a])}</td><td>${fTime(OUT.times[s.b])}</td><td><span class="zkey" style="display:inline-block;background:var(--z${s.z % 5})"></span> ${esc(o.opset.zones[s.z].name)}</td><td>${esc(whyText(s.r))}</td><td>${fx((s.b - s.a + 1) * OUT.dtH, OUT.dtH < 1 ? 2 : 0)}</td><td>${mm(o.inflow, s, fq)}</td><td>${mm(o.outflow, s, fq)}</td><td>${mm(o.elev, s, e2)}</td></tr>`).join('')}</tbody>`;
  }
  const rowAct = (id, fn) => { $(id).addEventListener('click', (e) => { const r = e.target.closest('tbody tr'); if (r) fn(r); }); $(id).addEventListener('keydown', (e) => { const r = e.target.closest('tbody tr'); if (r && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); fn(r); } }); };
  rowAct('decision', (r) => { const a = OUT.times[+r.dataset.a], b = OUT.times[+r.dataset.b], p = Math.max((b - a) * 0.25, OUT.dtH * 3600000 * 4); setView(a - p, b + p); $('chart-box').scrollIntoView({ block: 'center', behavior: 'smooth' }); });
  function sumRows() {
    const u = U(), head = [t('node'), t('kind'), `${t('pIn')} (${u.q})`, `${t('pOut')} (${u.q})`, t('at'), `${t('pUn')} (${u.q})`, `${t('cut')} (%)`, `${t('hiE')} (${u.len})`, `${t('loE')} (${u.len})`, `${t('endE')} (${u.len})`, `${t('vIn')} (${u.stor})`, `${t('vOut')} (${u.stor})`, t('overH')];
    return { head, rows: OUT.order.map(id => { const n = node(id), s = OUT.nodes[id].stats; return { id, c: [n.name, t(n.type), s.peakIn ? s.peakIn.v : null, s.peakOut.v, fTime(s.peakOut.t), s.peakUnreg.v, s.peakUnreg.v > 0 ? (1 - s.peakOut.v / s.peakUnreg.v) * 100 : null, s.maxElev ? s.maxElev.v : null, s.minElev ? s.minElev.v : null, s.endElev ?? null, s.volIn ?? null, s.volOut, s.overLimit ?? null] }; }) };
  }
  function renderTable() {
    if (!OUT) { $('summary').innerHTML = `<tbody><tr><td>${esc(t('noRun'))}</td></tr></tbody>`; return; }
    const { head, rows } = sumRows(), f = [null, null, fq, fq, null, fq, (v) => fx(v, 0), fx, fx, fx, fq, fq, (v) => fx(v, 0)];
    $('summary').innerHTML = `<thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr tabindex="0" data-id="${esc(r.id)}" class="${r.id === sel ? 'sel' : ''}">${r.c.map((v, i) => `<td${i === 12 && v > 0 ? ' class="err-hi"' : ''}>${v == null ? '—' : f[i] ? f[i](v, 2) : esc(v)}</td>`).join('')}</tr>`).join('')}</tbody>`;
  }
  rowAct('summary', (r) => { if (r.dataset.id) select(r.dataset.id); });
  function cmpRows() {
    const u = U(), rs = reservoirs(), cs = M.nodes.filter(n => n.type !== 'reservoir' && (Number.isFinite(n.limit) || !n.down));
    return { head: ['Alternative', '', ...rs.flatMap(n => [`${n.name} · ${t('cmpMax')} (${u.len})`, `${n.name} · ${t('pOut')} (${u.q})`]), ...cs.map(n => `${n.name} · ${t('cmpPk')} (${u.q})`)], rows: M.alternatives.map((a, i) => { const o = ALL[i]; return [a.name, rs.map(n => setOf(n, a).name).filter((v, k, l) => l.indexOf(v) === k).join(', '), ...rs.flatMap(n => o ? [o.nodes[n.id].stats.maxElev.v, o.nodes[n.id].stats.peakOut.v] : [null, null]), ...cs.map(n => o ? o.nodes[n.id].stats.peakOut.v : null)]; }), rs: rs.length };
  }
  function renderCompare() {
    $('cmp-panel').hidden = !OUT || M.alternatives.length < 2; if ($('cmp-panel').hidden) return; const { head, rows, rs } = cmpRows();
    $('compare').innerHTML = `<thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r, i) => `<tr tabindex="0" data-i="${i}" class="${i === alt ? 'sel' : ''}">${r.map((v, k) => `<td>${v == null ? '—' : k < 2 ? esc(v) : k < 2 + 2 * rs && !(k % 2) ? fx(v) : fq(v)}</td>`).join('')}</tr>`).join('')}</tbody>`;
  }
  rowAct('compare', (r) => { const i = +r.dataset.i; if (i === alt) return; alt = i; showAlt(); });
  function renderWarns() { const w = OUT ? OUT.warnings : []; $('w-panel').hidden = !w.length; $('warns').innerHTML = w.map(x => `<li>${esc((I18N[LANG].W[x.code] || ((...a) => `${x.code} ${a.join(' ')}`))(...x.args))}</li>`).join(''); }

  // ---------- files and export ----------
  function saveAs(name, data, type) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data], { type })); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); }
  const slug = (s) => String(s).trim().replace(/[\\/:*?"<>|\s]+/g, '_') || 'model';
  function usedSeries() { const u = new Set(); for (const n of M.nodes) if (n.inflow && n.inflow.series) u.add(n.inflow.series); for (const a of M.alternatives) { Object.values(a.inflows || {}).forEach(x => u.add(x.series)); for (const k of ['lookbackElev', 'lookbackRelease']) Object.values(a[k] || {}).forEach(x => u.add(x)); Object.values(a.ref || {}).forEach(r => Object.values(r).forEach(x => u.add(x))); } return [...u].filter(k => SER[k]); }
  function resultRows(id) {
    const n = node(id), o = OUT.nodes[id], u = U(), c = n.type === 'reservoir' ? [[`Inflow (${u.q})`, o.inflow], [`Release (${u.q})`, o.outflow], [`Spill (${u.q})`, o.spill], ...o.outlets.map(x => [`${x.name} (${u.q})`, x.q]), [`Elevation (${u.len})`, o.elev], [`Storage (${u.stor})`, o.stor], [`Guide curve (${u.len})`, o.guide], ['Zone', { at: (i) => o.opset.zones[o.zone[i]].name }], ['Decided by', { at: (i) => whyText(o.reason[i]) }]] : [[`Flow (${u.q})`, o.outflow], [`Without reservoirs (${u.q})`, o.unreg], [`Local inflow (${u.q})`, o.local], ...(o.diverted ? [[`Diverted (${u.q})`, o.diverted], [`Demand (${u.q})`, o.demand]] : [])];
    return { head: ['Time', ...c.map(x => x[0])], row: (i) => [R.iso(OUT.times[i]), ...c.map(x => { const v = Array.isArray(x[1]) || ArrayBuffer.isView(x[1]) ? x[1][i] : x[1].at(i); return typeof v === 'number' ? +v.toFixed(4) : v; })], n: OUT.times.length };
  }
  function fileText(k) {
    if (k === 'model') return JSON.stringify(M, (key, v) => key === 'inst' ? undefined : v, 1).replace(/\[\s+((?:"[^"\n]*"|-?[\d.e+-]+)(?:,\s+(?:"[^"\n]*"|-?[\d.e+-]+))*)\s+\]/g, (m, a) => `[${a.replace(/\s*\n\s*/g, ' ')}]`).replace(/^\{/, '{\n "inst": true,');
    if (k === 'series') { const u = usedSeries(); if (!u.length) return ''; const w = M.window, a = T(w.lookback || w.start); return R.seriesCsv(SER, u, a, T(w.end), w.dt); }
    if (!OUT) return ''; const r = resultRows(sel); return [r.head, ...Array.from({ length: r.n }, (_, i) => r.row(i))].map(l => l.map(R.csvCell).join(',')).join('\n') + '\n';
  }
  const fileName = (k) => k === 'model' ? `${slug(M.name)}.json` : k === 'series' ? `${slug(M.name)}_series.csv` : `${slug(M.name)}_${slug(A().name)}_${slug(cur().name)}.csv`;
  function renderFile() {
    const ks = ['model', 'series', 'result'], dirty = JSON.stringify(M) !== JSON.stringify(M0);
    $('tabs').innerHTML = ks.map(k => `<button class="tab" role="tab" aria-selected="${k === curFile}" data-k="${k}">${esc(fileName(k))}${k === 'model' && dirty ? '<span class="dot"></span>' : ''}</button>`).join('');
    $('file-desc').textContent = t({ model: 'fModel', series: 'fSeries', result: 'fResult' }[curFile]); let x = ''; try { x = fileText(curFile); } catch (e) { x = errText(e); } const l = x.split('\n'), cap = 400; $('file').textContent = l.length > cap ? l.slice(0, cap).join('\n') + '\n' + t('cutText', cap) : x;
  }
  $('tabs').addEventListener('click', (e) => { const b = e.target.closest('.tab'); if (b) { curFile = b.dataset.k; renderFile(); } });
  $('copy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(fileText(curFile)); $('copy').textContent = t('copied'); setTimeout(() => { $('copy').textContent = t('copy'); }, 1500); } catch (e) { showError(e.message); } });
  $('download').addEventListener('click', () => saveAs(fileName(curFile), (curFile === 'model' ? '' : '\ufeff') + fileText(curFile), curFile === 'model' ? 'application/json' : 'text/csv'));
  $('t-csv').addEventListener('click', () => { if (!OUT) return; const { head, rows } = sumRows(); saveAs(`${slug(M.name)}_${slug(A().name)}_summary.csv`, '\ufeff' + [head, ...rows.map(r => r.c.map(v => v == null ? '' : typeof v === 'number' ? +v.toFixed(4) : v))].map(l => l.map(R.csvCell).join(',')).join('\n') + '\n', 'text/csv'); });
  $('t-xlsx').addEventListener('click', () => {
    if (!OUT) return; const H = (l) => l.map(v => ({ v, s: 'head' })), num = (v) => typeof v === 'number' ? { v, s: 'n2' } : v, { head, rows } = sumRows(), c = cmpRows();
    const sheets = [{ name: 'Summary', rows: [[{ v: `${M.name} · ${A().name}`, s: 'title' }], [t('repBy')], [`${M.window.start} – ${M.window.end}`], [], H(head), ...rows.map(r => r.c.map(num))], widths: [26, 14, ...new Array(11).fill(15)], freeze: 5 }, { name: 'Alternatives', rows: [H(c.head), ...c.rows.map(r => r.map(num))], widths: [24, 24, ...new Array(c.head.length).fill(18)], freeze: 1 }];
    for (const id of OUT.order) { const r = resultRows(id); sheets.push({ name: node(id).name, rows: [H(r.head), ...Array.from({ length: r.n }, (_, i) => r.row(i).map(num))], widths: [18, ...new Array(r.head.length).fill(15)], freeze: 1 }); }
    saveAs(`${slug(M.name)}_${slug(A().name)}.xlsx`, window.MiniXlsx.build(sheets), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  });

  // ---------- render ----------
  function renderEditors() { renderSetup(); renderOps(); renderParams(); renderFile(); }
  function renderResults() { renderStatus(); renderKpis(); renderNet(); renderList(); renderChart(); renderDecision(); renderTable(); renderCompare(); renderWarns(); renderFile(); }
  function renderAll() { if (!M) return; renderEditors(); renderResults(); }
  let rz = 0; new ResizeObserver(() => { cancelAnimationFrame(rz); rz = requestAnimationFrame(() => { if (M) { const b = $('net-box').getBoundingClientRect(); if (Math.abs(b.width - NW) > 1 || Math.abs(b.height - NH) > 1) NV.k = 0; renderNet(); renderChart(); } }); }).observe($('main'));
  applyStatic(); renderProjects(); openSample($('sel-proj').value);
  $('sel-proj').addEventListener('change', () => { openId = $('sel-proj').value === '__new' ? '__mine' : $('sel-proj').value; });
  window.__ressim = { get model() { return M; }, get out() { return OUT; }, loadFiles };
})();
