/* 画面・操作。ゲームロジックは Web Worker(sim.worker.js) 側で動き、ここは表示と入力だけを扱う。 */
{
  'use strict';
  const $ = s => document.querySelector(s);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const G = { mode: 'political', phase: 'select', nations: [], wars: [], pacts: [], events: [], occ: new Map(), speed: 0, panel: null, hist: null, warHist: new Map() };
  const KIND = { actual: '実績', derived: '算出', estimate: '推定', game: 'ゲーム', forecast: '予測' };
  const PAL = ['#c9b98f', '#a9c08f', '#d7a97e', '#93b0c6', '#c7a3b8', '#b9c99a', '#dcc67a', '#a9a7cc', '#9ec4b0'];
  const CAT = { me: '#5b8def', ally: '#1ec98f', enemy: '#f04a5d', neutral: '#8792a2', none: '#4d5766' };
  const THEME = { bg: '#080c14', ocean: '#0f1c2e', grat: 'rgba(140,170,220,.07)', admin: 'rgba(25,30,35,.28)', coast: 'rgba(6,14,26,.8)', border: 'rgba(20,20,22,.9)', ctrl: '#1b1b1b', prewar: 'rgba(255,255,255,.85)', front: '#f0d48f', frontGlow: 'rgba(240,74,93,.55)', label: '#1c1a16', halo: 'rgba(245,240,228,.85)', city: '#2a2a2a', cityText: '#1c1a16', capital: '#b8202a', hl: '#ffffff', sel: '#f0d48f', font: "'Manrope','Zen Kaku Gothic New','Noto Sans JP',sans-serif" };
  const MODES = [
    ['political', '政治'], ['war', '戦況'], ['economy', '経済'], ['gdp', 'GDP'], ['population', '人口'], ['diplomacy', '外交関係'], ['alliance', '同盟'],
    ['resources', '資源'], ['industry', '産業'], ['trade', '貿易'], ['stability', '安定度'], ['tech', '技術力'], ['compare', '開戦前との比較'],
  ];
  const light = () => G.light;

  // ---------- 数値表示 ----------
  const money = v => { if (!Number.isFinite(v)) return '—'; const a = Math.abs(v), s = v < 0 ? '−' : ''; return a >= 1e12 ? `${s}${(a / 1e12).toFixed(2)}兆ドル` : a >= 1e8 ? `${s}${(a / 1e8).toFixed(a >= 1e10 ? 0 : 1)}億ドル` : a >= 1e4 ? `${s}${(a / 1e4).toFixed(0)}万ドル` : `${s}${Math.round(a)}ドル`; };
  const people = v => { if (!Number.isFinite(v)) return '—'; return v >= 1e8 ? `${(v / 1e8).toFixed(2)}億人` : v >= 1e4 ? `${(v / 1e4).toFixed(v >= 1e6 ? 0 : 1)}万人` : `${Math.round(v).toLocaleString()}人`; };
  const num = (v, d = 0) => Number.isFinite(v) ? v.toLocaleString('ja-JP', { maximumFractionDigits: d, minimumFractionDigits: d }) : '—';
  const area = v => Number.isFinite(v) ? `${Math.round(v).toLocaleString()} km²` : '—';
  const pct = (v, d = 1) => Number.isFinite(v) ? `${v.toFixed(d)}%` : '—';
  const FMT = { 'US$': money, '国際$': money, '人': people, 'km²': area, '%': v => pct(v), '‰': v => `${num(v, 1)}‰`, '年': v => `${num(v, 1)}年`, 'TWh': v => `${num(v, 1)} TWh`, 'pt': v => num(v), '両': v => `${num(v)}両`, '機': v => `${num(v)}機`, '隻': v => `${num(v)}隻`, '/100': v => num(v) };

  // ---------- データ読み込み（IndexedDB キャッシュ付き） ----------
  const idb = (() => {
    let dbp = null;
    const open = () => dbp || (dbp = new Promise((res, rej) => { try { const r = indexedDB.open('sekai-seifuku', 1); r.onupgradeneeded = () => { r.result.createObjectStore('cache'); r.result.createObjectStore('saves'); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); } catch (e) { rej(e); } }));
    const tx = async (store, mode, f) => { const db = await open(); return new Promise((res, rej) => { const t = db.transaction(store, mode); const q = f(t.objectStore(store)); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); }); };
    return { get: (s, k) => tx(s, 'readonly', o => o.get(k)).catch(() => null), put: (s, k, v) => tx(s, 'readwrite', o => o.put(v, k)).catch(() => null), keys: s => tx(s, 'readonly', o => o.getAllKeys()).catch(() => []) };
  })();
  let loaded = 0;
  async function fetchJson(url, version) {
    const key = `${url}@${version}`;
    const cached = version ? await idb.get('cache', key) : null;
    if (cached) { loaded += 1; progress(); return cached; }
    try {
      const r = await fetch(url); if (!r.ok) throw new Error(r.status);
      const reader = r.body.getReader(), chunks = []; let n = 0;
      for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); n += value.length; G.bytes = (G.bytes || 0) + value.length; progress(); }
      const txt = new TextDecoder().decode(await new Blob(chunks).arrayBuffer());
      const j = JSON.parse(txt); if (version) idb.put('cache', key, j);
      loaded += 1; progress(); return j;
    } catch (e) {
      // ネットワーク障害時は版が違っても手元のキャッシュを使う
      const keys = await idb.keys('cache'); const alt = keys.filter(k => String(k).startsWith(url + '@')).pop();
      if (alt) return idb.get('cache', alt);
      throw e;
    }
  }
  function progress() { const p = Math.min(100, 5 + loaded / 8 * 95); $('#ldbar').style.width = p + '%'; $('#ldbytes').textContent = G.bytes ? `${(G.bytes / 1e6).toFixed(1)} MB 受信` : ''; }

  async function boot() {
    G.light = innerWidth < 700 || (navigator.hardwareConcurrency || 8) <= 4;
    const ver = (await fetch('data/version.json').then(r => r.json()).catch(() => null))?.version || null;
    const [topo, cj, rj, cities, pacts, sources, flags] = await Promise.all([
      fetchJson('data/regions.topo.json', ver), fetchJson('data/countries.json', ver), fetchJson('data/regions.json', ver), fetchJson('data/cities.json', ver), fetchJson('data/pacts.json', ver), fetchJson('data/sources.json', ver), fetchJson('data/flags.json', ver).catch(() => ({}))]);
    for (const c of Object.values(cj.countries)) c.flag = flags[c.id] ? URL.createObjectURL(new Blob([flags[c.id]], { type: 'image/svg+xml' })) : null;
    // 開始時は同盟なし。同盟はゲーム内で結んだものだけ（pacts.json の実在の条約は使わない）
    G.data = { version: cj.version, countries: cj.countries, regions: rj.regions, pacts: [] };
    G.sources = sources; G.cities = cities; G.topo = topo;
    G.ids = Object.keys(cj.countries).sort(); G.fidx = Object.fromEntries(G.ids.map((id, i) => [id, i]));
    const N = rj.regions.length;
    G.view = { ctrl: new Int16Array(N), owner: new Int16Array(N), origin: new Int16Array(N) };
    rj.regions.forEach((r, i) => { const o = r.owner ? G.fidx[r.owner] : -1; G.view.ctrl[i] = G.view.owner[i] = G.view.origin[i] = o; });
    G.nations = G.ids.map((id, k) => staticNation(k));
    G.pacts = [];
    setupMap();
    setupUI();
    $('#loading').remove();
    const auto = await idb.get('saves', 'auto');
    if (auto) { $('#contBtn').style.display = ''; $('#contBtn').onclick = () => loadSave(auto); }
  }
  function staticNation(k) {
    const c = G.data.countries[G.ids[k]], s = c.stats;
    return { k, alive: true, gdp: s.gdp.v, pop: s.pop.v, area: s.area?.v || 0, troops: s.armedForces.v, tech: s.tech.v, stability: 70, regions: 0, start: null, power: s.militaryPower.v };
  }

  // ---------- 地図 ----------
  function nationColor(n) { if (n < 0) return '#6b7378'; const c = G.data.countries[G.ids[n]]; const base = PAL[(c.mapcolor - 1) % 9]; return shade(base, ((hash(c.id) % 7) - 3) * 0.035); }
  function hash(s) { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) | 0; return Math.abs(h); }
  function shade(hex, f) { const n = parseInt(hex.slice(1), 16); let r = n >> 16, g = (n >> 8) & 255, b = n & 255; const t = f < 0 ? 0 : 255, p = Math.abs(f); r = Math.round((t - r) * p + r); g = Math.round((t - g) * p + g); b = Math.round((t - b) * p + b); return `rgb(${r},${g},${b})`; }
  function mix(a, b, t) { const pa = toRgb(a), pb = toRgb(b); return `rgb(${pa.map((v, i) => Math.round(v + (pb[i] - v) * t)).join(',')})`; }
  function toRgb(c) { if (c[0] === '#') { const n = parseInt(c.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; } return c.match(/\d+/g).slice(0, 3).map(Number); }
  const RAMP = ['#1f3a4d', '#2d6a72', '#4a9a7a', '#a8c46a', '#f0d35a', '#f29a3e', '#e0533a'];
  function ramp(t) { t = Math.max(0, Math.min(1, t)); const x = t * (RAMP.length - 1), i = Math.floor(x), f = x - i; return i >= RAMP.length - 1 ? RAMP.at(-1) : mix(RAMP[i], RAMP[i + 1], f); }
  const DIV = t => t < 0 ? mix('#9aa3a8', '#d9483b', Math.min(1, -t)) : mix('#9aa3a8', '#3fa66a', Math.min(1, t));
  const logT = (v, lo, hi) => (Math.log10(Math.max(v, 1e-9)) - lo) / (hi - lo);

  function category(n) {
    const p = G.player; if (n < 0) return 'none';
    if (p < 0) return 'neutral';
    if (n === p) return 'me';
    if (G.warPairs.has(p * 1000 + n)) return 'enemy';
    if (G.pacts.some(x => x.members.includes(p) && x.members.includes(n)) || G.coSide.has(n)) return 'ally';
    return 'neutral';
  }
  function colorOf(i) {
    const v = G.histView || G.view, c = v.ctrl[i], o = v.owner[i], m = G.mode;
    const R = G.data.regions[i];
    const N = G.nations[c] || {};
    switch (m) {
      case 'political': return c === o ? { fill: nationColor(o) } : { fill: nationColor(o), hatch: shade(nationColor(c), -0.35) };
      case 'war': { const cc = CAT[category(c)]; return c === o ? { fill: cc } : { fill: mix(cc, '#ffffff', 0.32), hatch: shade(cc, -0.15) }; }
      case 'compare': { const org = v.origin?.[i] ?? G.view.origin[i]; if (c === org) return { fill: '#5d676c' }; if (c === G.player) return { fill: CAT.me }; if (org === G.player) return { fill: CAT.enemy }; return { fill: '#d7a13c' }; }
      case 'economy': { const pc = (G.regionGdp(i)) / Math.max(1, R.pop); return { fill: ramp(logT(pc, 2.6, 5.1)) }; }
      case 'gdp': return { fill: c < 0 ? '#555' : ramp(logT(N.gdp, 8.5, 13.4)) };
      case 'population': return { fill: ramp(logT(R.pop / Math.max(1, R.area), -0.5, 3.3)) };
      case 'diplomacy': { if (c < 0) return { fill: '#555' }; if (c === G.player) return { fill: CAT.me }; const rel = G.player >= 0 ? (G.nations[c].relP ?? 0) : 0; return { fill: DIV(rel / 100) }; }
      case 'alliance': { if (c < 0) return { fill: '#555' }; const pk = G.pacts.find(p => p.members.length > 1 && p.members.includes(c)); return { fill: !pk ? '#7d878c' : ['#3d7be0', '#d9483b', '#e0a23a', '#3fa66a', '#9a6ad6', '#2fb3b3', '#d66aa6', '#8fbf3f', '#e07a5f', '#5fb0e0'][hash(pk.id) % 10] }; }
      case 'resources': { if (c < 0) return { fill: '#555' }; const s = G.data.countries[G.ids[c]].stats; const e = (s.oil.v || 0) + (s.gas.v || 0) + (s.coal.v || 0); return { fill: e <= 0 ? '#4b555b' : ramp(logT(e, 0, 4.2)) }; }
      case 'industry': return { fill: ramp((R.industry ?? 40) / 100) };
      case 'trade': { if (c < 0) return { fill: '#555' }; const s = G.data.countries[G.ids[c]].stats; return { fill: ramp((s.exports.v / Math.max(1, s.gdp.v)) / 1.0) }; }
      case 'stability': return { fill: ramp(1 - (G.stab?.[i] ?? N.stability ?? 70) / 100) };
      case 'tech': return { fill: c < 0 ? '#555' : ramp(((N.tech ?? 40) - 15) / 80) };
    }
    return { fill: nationColor(o) };
  }
  const LEGEND = {
    political: () => `国家ごとの色（法的な領有）。<span class="sw" style="background:repeating-linear-gradient(45deg,#c9b98f 0 3px,#555 3px 6px)"></span>斜線＝占領中`,
    war: () => `<span class="sw" style="background:${CAT.me}"></span>自国 <span class="sw" style="background:${CAT.enemy}"></span>敵国 <span class="sw" style="background:${CAT.ally}"></span>同盟・味方 <span class="sw" style="background:${CAT.neutral}"></span>中立<br><span class="sw" style="background:repeating-linear-gradient(45deg,#fff8 0 3px,${CAT.me} 3px 6px)"></span>占領地（占領側の色）　<span style="color:#ffdf6e">━</span> 戦線　<span>┅</span> 開戦前の国境　点滅＝戦闘中`,
    compare: () => `ゲーム開始時との比較: <span class="sw" style="background:${CAT.me}"></span>自国が獲得 <span class="sw" style="background:${CAT.enemy}"></span>自国が喪失 <span class="sw" style="background:#d7a13c"></span>他国間で変化 <span class="sw" style="background:#5d676c"></span>変化なし`,
    diplomacy: () => `自国との関係: <span class="sw" style="background:#d9483b"></span>敵対 ← <span class="sw" style="background:#9aa3a8"></span>中立 → <span class="sw" style="background:#3fa66a"></span>友好`,
    alliance: () => `同じ色＝同じ同盟。灰色＝同盟なし。開始時はすべての国が同盟なしで、時間とともに AI 同士も同盟を結びます`,
  };
  const RAMPLBL = { economy: ['一人当たり地域GDP 低', '高'], gdp: ['国家GDP 小', '大'], population: ['人口密度 低', '高'], resources: ['化石燃料生産 少', '多（灰＝なし）'], industry: ['産業規模 小', '大'], trade: ['輸出/GDP 低', '高'], stability: ['安定', '不安定'], tech: ['技術力 低', '高'] };
  function legend() {
    const f = LEGEND[G.mode];
    const html = f ? f() : `<div class="lbl"><span>${RAMPLBL[G.mode][0]}</span><span>${RAMPLBL[G.mode][1]}</span></div><div class="grad" style="background:linear-gradient(90deg,${RAMP.join(',')})"></div>`;
    $('#legend').innerHTML = (G.histView ? `<b class="warn">${esc(G.histDate)} 時点の地図</b><br>` : '') + html + (G.mode !== 'political' && G.mode !== 'war' && G.mode !== 'compare' ? '' : '');
  }

  function setupMap() {
    G.warPairs = new Set(); G.coSide = new Set();
    G.regionGdp = i => G.data.regions[i].gdp;
    G.map = new WorldMap($('#map'), {
      topo: G.topo, regions: G.data.regions, ids: G.ids, countries: Object.fromEntries(G.ids.map(id => [id, G.data.countries[id]])), cities: G.cities,
      colorOf, light, mode: () => G.mode, theme: () => THEME, reduced: () => matchMedia('(prefers-reduced-motion: reduce)').matches,
      atWar: (a, b) => G.warPairs.has(a * 1000 + b), hiUrl: 'data/regions_hi.topo.json', loadJson: u => fetchJson(u, G.data.version),
      areaOf: () => { const o = {}; const v = G.histView || G.view; for (let i = 0; i < v.ctrl.length; i++) { const c = v.ctrl[i]; if (c >= 0) o[G.ids[c]] = (o[G.ids[c]] || 0) + G.data.regions[i].area; } return o; },
      onClick: i => clickRegion(i), onHover: i => hover(i),
    });
    G.map.setState(G.view);
    G.map.loop();
  }
  function hover(i) {
    if (i < 0) { $('#map').title = ''; return; }
    const r = G.data.regions[i], v = G.histView || G.view, c = v.ctrl[i], o = v.owner[i];
    const occ = G.occ.get(i);
    $('#map').title = `${r.name}（${o >= 0 ? G.data.countries[G.ids[o]].name : '無主地'}）${c !== o ? '／占領: ' + (c >= 0 ? G.data.countries[G.ids[c]].name : '') : ''}${occ ? `／占領進捗 ${occ[0].toFixed(0)}%` : ''}`;
  }

  // ---------- UI ----------
  const ico = n => `<svg aria-hidden="true"><use href="#i-${n}"/></svg>`;
  const kpi = (l, v, d = '') => `<div class="kpi"><div class="label">${l}</div><div class="value">${v}</div>${d ? `<div class="delta">${d}</div>` : ''}</div>`;
  function setMode(k) {
    G.mode = k;
    $('#modes').querySelectorAll('button').forEach(x => { const on = x.dataset.m === k; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); if (on) x.scrollIntoView({ block: 'nearest', inline: 'center' }); });
    legend(); G.map.redraw();
  }
  function setupUI() {
    G.aggr = 1;
    $('#modes').innerHTML = MODES.map(([k, l]) => `<button data-m="${k}" class="${k === G.mode ? 'on' : ''}" aria-pressed="${k === G.mode}">${l}</button>`).join('');
    $('#modes').onclick = e => { const b = e.target.closest('button'); if (b) setMode(b.dataset.m); };
    $('#speed').onclick = e => { const b = e.target.closest('button'); if (!b || G.phase !== 'play') return; setSpeed(+b.dataset.s); };
    $('#zin').onclick = () => G.map.zoomBy(1.6); $('#zout').onclick = () => G.map.zoomBy(1 / 1.6); $('#zfit').onclick = () => { G.map.fit(); G.map.redraw(); };
    $('#importBtn').onclick = importDialog;
    $('#aggr').onclick = e => { const b = e.target.closest('button'); if (!b) return; G.aggr = +b.dataset.v; $('#aggr').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); };
    $('#log').onclick = () => { if (G.phase === 'play') showNews(); };
    document.querySelectorAll('[data-nav]').forEach(b => b.onclick = () => nav(b.dataset.nav));
    const q = $('#q'), sres = $('#sres');
    let act = 0, list = [];
    const show = () => {
      const t = q.value.trim().toLowerCase();
      if (!t) { sres.style.display = 'none'; return; }
      const score = id => { const c = G.data.countries[id], n = c.name.toLowerCase(), e = c.en.toLowerCase(); return n === t || e === t || id.toLowerCase() === t ? 0 : n.startsWith(t) || e.startsWith(t) ? 1 + n.length / 100 : n.includes(t) || e.includes(t) ? 2 + n.length / 100 : (c.capital?.name || '').includes(t) ? 3 : 9; };
      list = G.ids.map(id => [id, score(id)]).filter(x => x[1] < 9).sort((a, b) => a[1] - b[1]).map(x => x[0]).slice(0, 12);
      act = 0;
      sres.innerHTML = list.length ? list.map((id, i) => { const c = G.data.countries[id]; return `<button data-id="${esc(id)}" class="${i === 0 ? 'act' : ''}">${c.flag ? `<img class="flag sm" src="${esc(c.flag)}" alt="">` : ''}<span>${esc(c.name)} <span class="muted">${esc(c.en)}</span></span></button>`; }).join('') : '<div class="empty">見つかりません</div>';
      sres.style.display = 'block';
    };
    q.oninput = show;
    q.onkeydown = e => { if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && list.length) { act = (act + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length; sres.querySelectorAll('button').forEach((b, i) => b.classList.toggle('act', i === act)); e.preventDefault(); } if (e.key === 'Enter' && list[act]) pick(list[act]); if (e.key === 'Escape') { sres.style.display = 'none'; q.blur(); $('#app').classList.remove('search-open'); } };
    sres.onclick = e => { const b = e.target.closest('button'); if (b) pick(b.dataset.id); };
    const pick = id => { sres.style.display = 'none'; q.value = ''; q.blur(); $('#app').classList.remove('search-open'); gotoCountry(G.fidx[id]); };
    addEventListener('keydown', e => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || $('#dlg').open) return;
      if (e.key === ' ' && G.phase === 'play') { setSpeed(G.speed ? 0 : 1); e.preventDefault(); }
      if (e.key === 'Escape' && $('#panel').classList.contains('open')) closePanel();
      if (e.key === '/') { $('#app').classList.add('search-open'); q.focus(); e.preventDefault(); }
    });
    updateLight(); legend(); hud();
  }
  function gotoCountry(k) {
    const c = G.data.countries[G.ids[k]], cap = c.capital;
    if (cap) G.map.focus(cap.lon, cap.lat, Math.max(G.map.k, Math.min(20, 1400 / Math.sqrt(c.stats.area?.v || 1e4))));
    showCountry(k);
  }
  function updateLight() { $('#lightLbl').textContent = `軽量表示: ${G.light ? 'オン' : 'オフ'}`; }
  function markNav(key) { document.querySelectorAll('[data-nav]').forEach(b => b.classList.toggle('on', b.dataset.nav === key)); }
  function nav(a) {
    const app = $('#app');
    if (a !== 'search') app.classList.remove('search-open');
    if (a === 'map') closePanel();
    else if (a === 'search') { const on = G.phase === 'select' || app.classList.toggle('search-open'); if (on) $('#q').focus(); else $('#sres').style.display = 'none'; }
    else if (a === 'menu') menu();
    else if (a === 'gov') showGov();
    else if (a === 'wars') showWars();
    else if (a === 'news') showNews();
    else if (a === 'tl') timeline();
    else if (a === 'sum') summary(false);
    else if (a === 'save') saveNow();
    else if (a === 'export') exportDialog();
    else if (a === 'import') importDialog();
    else if (a === 'light') { G.light = !G.light; G.map.resize(); updateLight(); toast(`軽量表示を${G.light ? 'オン' : 'オフ'}にしました`); }
    else if (a === 'src') showSources();
  }
  function enterPlay() {
    G.phase = 'play'; $('#intro')?.remove();
    $('#app').classList.remove('phase-select', 'search-open'); $('#app').classList.add('phase-play');
    document.querySelectorAll('[data-play], #speed button').forEach(b => (b.disabled = false));
  }
  function setSpeed(v) { G.speed = v; post({ t: 'speed', v }); $('#speed').querySelectorAll('button').forEach(b => { const on = +b.dataset.s === v; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }); }

  function openPanel(title, body, flag, o = {}) {
    const p = $('#panel');
    p.innerHTML = `<div class="hd">${flag ? `<img class="flag" src="${esc(flag)}" alt="">` : ''}<div class="ttl"><h2>${title}</h2>${o.sub ? `<div class="sub">${o.sub}</div>` : ''}</div><button class="x icon-btn" aria-label="閉じる">${ico('x')}</button></div><div class="bd">${body}</div>`;
    p.classList.add('open'); p.querySelector('.x').onclick = closePanel; p.scrollTop = 0; $('#intro')?.classList.add('min');
    markNav(o.nav || 'map');
  }
  function closePanel() { $('#panel').classList.remove('open'); G.panel = null; G.map.selected = -1; G.map.hl.clear(); G.map.quick(); $('#intro')?.classList.remove('min'); markNav('map'); }

  function clickRegion(i) {
    if (i < 0) { closePanel(); return; }
    const v = G.histView || G.view;
    G.map.selected = i;
    const c = v.ctrl[i];
    if (G.phase === 'select') { if (v.owner[i] >= 0) showCountry(v.owner[i], i); return; }
    showRegion(i);
  }

  // ---------- 国家情報（開始前の選択画面と、プレイ中の他国情報で共用） ----------
  function statRow(c, key) {
    const s = c.stats[key]; if (!s) return '';
    const [label, unit] = G.sources.labels[key] || [key, ''];
    const f = FMT[unit] || (v => num(v, 2));
    const src = [s.s, s.y ? `${s.y}年` : '', s.n].filter(Boolean).join('・');
    return `<tr><td>${esc(label)}<span class="k ${s.k}">${KIND[s.k]}</span><span class="src">${esc(src)}</span></td><td class="n">${esc(f(s.v))}</td></tr>`;
  }
  function difficulty(k) {
    const g = G.data.countries[G.ids[k]].stats.gdp.v;
    const rank = G.ids.map(id => G.data.countries[id].stats.gdp.v).filter(x => x > g).length + 1;
    return rank <= 10 ? ['易しい', rank] : rank <= 40 ? ['普通', rank] : rank <= 100 ? ['難しい', rank] : ['とても難しい', rank];
  }
  function strengths(c) {
    const s = c.stats, S = [], W = [];
    const pc = s.gdp.v / s.pop.v;
    if (s.gdp.v > 1e12) S.push('巨大な経済規模'); if (pc > 30000) S.push('高い生産性と技術基盤'); if (s.pop.v > 1e8) S.push('豊富な人的資源');
    if ((s.energySelf?.v ?? 0) >= 100) S.push('エネルギー自給'); if ((s.oil.v + s.gas.v) > 500) S.push('石油・ガス資源'); if ((s.area?.v || 0) > 1.5e6) S.push('広大な国土（戦略的縦深）');
    if (!c.borders.length && !c.landlocked) S.push('海に囲まれ侵攻されにくい'); if (G.pacts.some(p => p.members.length > 1 && p.members.includes(G.fidx[c.id]))) S.push('同盟国の後ろ盾');
    if (s.pop.v < 1e6) W.push('人口が少なく兵力に限りがある'); if (c.landlocked) W.push('内陸国で海軍を持てない'); if ((s.energySelf?.v ?? 100) < 40) W.push('エネルギーを輸入に依存');
    if (s.debtPct.v > 100) W.push('重い政府債務'); if (c.borders.length >= 7) W.push('多くの国と国境を接する'); if (pc < 2000) W.push('低い所得水準と技術力'); if (s.gdp.v < 2e10) W.push('経済規模が小さい（成長余地は大きい）');
    return [S.slice(0, 5), W.slice(0, 5)];
  }
  function industries(c) {
    const s = c.stats, list = [['サービス業', s.servPct.v], ['工業', s.indPct.v], ['製造業', s.manufPct.v], ['農林水産業', s.agriPct.v]].sort((a, b) => b[1] - a[1]);
    return list.map(([n, v]) => `${n} ${pct(v, 0)}`).join('、') + (s.agriPct.k === 'estimate' ? '（推定）' : '');
  }
  function resources(c) {
    const s = c.stats, r = [];
    for (const [k, n] of [['oil', '石油'], ['gas', '天然ガス'], ['coal', '石炭']]) if (s[k].v > 0) r.push(`${n} ${num(s[k].v, 0)} TWh`);
    r.push(`農産物 ${money(s.agriOutput.v)}`); r.push(`鉄鉱石 ${s.ironOre.v}pt（推定）`);
    return r.join('、');
  }
  function showCountry(k, region) {
    const id = G.ids[k], c = G.data.countries[id], n = G.nations[k], s = c.stats;
    const [S, W] = strengths(c), [diff, rank] = difficulty(k);
    const pacts = G.pacts.filter(p => p.members.length > 1 && p.members.includes(k));
    const nbs = c.borders.map(b => G.ids.find(x => G.data.countries[x].iso3 === b)).filter(Boolean);
    G.map.hl = new Set(); (G.histView || G.view).ctrl.forEach((cc, i) => { if (cc === k) G.map.hl.add(i); });
    G.map.quick();
    const groups = [
      ['経済', ['gdp', 'growth', 'gdpPpp', 'gdpPc', 'inflation', 'unemployment', 'debt', 'debtPct', 'revenue', 'expense', 'exports', 'imports', 'reserves', 'agriPct', 'indPct', 'manufPct', 'servPct']],
      ['人口・社会', ['pop', 'labor', 'popGrowth', 'birthRate', 'deathRate', 'lifeExp', 'urban', 'tertiary', 'area']],
      ['軍事（予算は公表値、他はゲーム用の抽象値）', ['milex', 'milexPct', 'armedForces', 'militaryPower', 'tanks', 'aircraft', 'ships', 'tech']],
      ['資源・産業', ['oil', 'gas', 'coal', 'electricity', 'energySelf', 'agriOutput', 'industryOutput', 'manufOutput', 'ironOre']],
    ];
    const playing = G.phase === 'play';
    let actions = '';
    if (!playing) actions = `<div class="row"><button class="pri lg block" id="startBtn">${esc(c.name)}で開始</button></div>`;
    else if (k !== G.player && n.alive) actions = diplomacyActions(k);
    else if (k === G.player) actions = `<div class="row"><button class="pri block" id="govBtn">政府・予算を開く</button></div>`;
    const dcls = { '易しい': 'pos', '普通': 'gold' }[diff] || 'neg';
    const tags = [typeJa(c), c.unMember && '国連加盟国', c.landlocked && '内陸国'].filter(Boolean).map(t => `<span class="tag">${esc(t)}</span>`).join('') + `<span class="tag ${dcls}">難易度 ${diff}</span>` + (playing && !n.alive ? '<span class="tag neg">消滅</span>' : '');
    const kpis = playing
      ? kpi('GDP（実効）', money(n.gdp)) + kpi('人口（実効支配下）', people(n.pop)) + kpi('兵力', num(n.troops)) + kpi('支配面積', area(n.area)) + kpi('安定度 / 戦争疲労', `${num(n.stability)} / ${num(n.exhaustion)}`) + (G.player >= 0 && k !== G.player ? kpi('自国との関係', `<span class="${n.relP > 20 ? 'pos' : n.relP < -20 ? 'neg' : ''}">${num(n.relP)}</span>`) : kpi('軍事力評価', `${num(s.militaryPower.v)}pt`))
      : kpi('名目GDP', money(s.gdp.v), `世界${rank}位`) + kpi('人口', people(s.pop.v)) + kpi('軍事力評価', `${num(s.militaryPower.v)}pt`, `兵力 ${num(s.armedForces.v)}`) + kpi('面積', area(s.area?.v));
    const ind = [['サービス業', s.servPct.v, '#5b8def'], ['工業', s.indPct.v, '#d1a954'], ['農林水産業', s.agriPct.v, '#1ec98f']].filter(x => x[1] > 0);
    const indSum = ind.reduce((a, x) => a + x[1], 0) || 1;
    const res = [];
    for (const [key, name] of [['oil', '石油'], ['gas', '天然ガス'], ['coal', '石炭']]) if (s[key].v > 0) res.push(`${name} ${num(s[key].v, 0)} TWh`);
    res.push(`農産物 ${money(s.agriOutput.v)}`); res.push(`鉄鉱石 ${s.ironOre.v}pt（推定）`);
    G.openGrp ||= new Set();
    const body = `
      ${c.note ? `<p class="warn">${esc(c.note)}</p>` : ''}
      <div class="tags">${tags}</div>
      <div class="kpis">${kpis}</div>
      ${actions}
      <h3>強み・弱み</h3>
      <ul class="sw-list">${S.map(x => `<li><span class="tag pos">＋</span>${esc(x)}</li>`).join('')}${W.map(x => `<li><span class="tag neg">－</span>${esc(x)}</li>`).join('') || ''}${!S.length && !W.length ? '<li class="muted">特筆すべき点はありません</li>' : ''}</ul>
      <h3>産業構成${s.agriPct.k === 'estimate' ? '<span class="k estimate">推定</span>' : ''}</h3>
      <div class="alloc">${ind.map(([, v, col]) => `<i style="width:${(v / indSum * 100).toFixed(1)}%;background:${col}"></i>`).join('')}</div>
      <div class="alloc-leg">${ind.map(([nm, v, col]) => `<span><i style="background:${col}"></i>${nm}<b>${pct(v, 0)}</b></span>`).join('')}<span>うち製造業<b>${pct(s.manufPct.v, 0)}</b></span></div>
      <h3>主要資源</h3><div class="chips">${res.map(x => `<span class="chip">${esc(x)}</span>`).join('')}</div>
      <h3>外交関係</h3>
      <div class="chips">${pacts.length ? pacts.map(p => `<span class="chip">${esc(p.name)}</span>`).join('') : '<span class="muted">同盟なし（関係50以上の国に同盟を提案できます）</span>'}</div>
      <p class="note" style="margin:12px 0 6px">首都 ${esc(c.capital?.name || '—')}${c.capital?.note ? `（${esc(c.capital.note)}）` : ''}　隣国${nbs.length ? '' : ': なし（島国または飛び地）'}</p>
      ${nbs.length ? `<div class="chips">${nbs.map(x => `<button class="chip nb" data-k="${G.fidx[x]}">${G.data.countries[x].flag ? `<img class="flag sm" src="${esc(G.data.countries[x].flag)}" alt="">` : ''}${esc(G.data.countries[x].name)}</button>`).join('')}</div>` : ''}
      <h3>統計の詳細</h3>
      ${groups.map(([t, keys], gi) => { const rows = keys.map(key => statRow(c, key)).filter(Boolean); return `<details class="grp" data-g="${gi}"${G.openGrp.has(gi) ? ' open' : ''}><summary>${t}<span class="cnt">${rows.length}項目</span></summary><table>${rows.join('')}</table></details>`; }).join('')}
      <p class="note" style="margin-top:14px">「実績」は公表統計、「算出」は実績値からの計算、「推定」は欠損を補うゲーム用推定値（実在データではありません）、「ゲーム」は抽象的なゲーム内パラメーターです。データ取得日 ${esc(G.sources.fetchedAt.slice(0, 10))}。<a href="#" id="srcLink">出典と利用条件</a></p>`;
    openPanel(esc(c.name), body, c.flag, { sub: esc(c.en), nav: playing && k === G.player ? 'gov' : 'map' });
    G.panel = { type: 'country', k };
    $('#startBtn') && ($('#startBtn').onclick = () => startGame(k));
    $('#govBtn') && ($('#govBtn').onclick = showGov);
    $('#srcLink').onclick = e => { e.preventDefault(); showSources(); };
    document.querySelectorAll('#panel details.grp').forEach(d => d.ontoggle = () => { d.open ? G.openGrp.add(+d.dataset.g) : G.openGrp.delete(+d.dataset.g); });
    document.querySelectorAll('#panel .nb').forEach(b => b.onclick = () => gotoCountry(+b.dataset.k));
    bindDiplomacy(k);
  }
  const typeJa = c => ({ 'Sovereign country': '主権国家', Country: '国家', Dependency: '属領・自治領', Disputed: '係争地域', Indeterminate: '地位未確定地域', Lease: '租借地' }[c.type] || c.type);

  // ---------- 外交 ----------
  function diplomacyActions(k) {
    const p = G.player, war = G.wars.find(w => !w.end && ((w.A.includes(p) && w.D.includes(k)) || (w.D.includes(p) && w.A.includes(k))));
    const allied = G.pacts.filter(x => x.members.includes(p) && x.members.includes(k));
    if (war) return `<div class="row"><button id="dWar" data-w="${war.id}">戦況を見る</button><button id="dPeace" data-w="${war.id}">講和を提案</button></div>`;
    return `<div class="row"><button id="dImp">関係改善（国庫を使用）</button>${allied.length ? allied.map(a => `<button class="dLeave" data-p="${esc(a.id)}">${esc(a.name)}から離脱</button>`).join('') : '<button id="dAlly">同盟を提案</button>'}<button class="danger" id="dDecl">宣戦布告</button></div>`;
  }
  function bindDiplomacy(k) {
    const on = (s, f) => { const e = $(s); if (e) e.onclick = f; };
    on('#dImp', async () => { const ok = await cmd('improve', k); toast(ok ? '関係が改善しました' : '国庫が不足しています', ok ? 'pos' : 'neg'); showCountry(k); });
    on('#dAlly', async () => { const ok = await cmd('ally', k); toast(ok ? '同盟が成立しました' : '関係が十分でないため拒否されました（関係50以上が必要）'); showCountry(k); });
    document.querySelectorAll('.dLeave').forEach(b => b.onclick = async () => { await cmd('leave', b.dataset.p); toast('同盟から離脱しました'); showCountry(k); });
    on('#dDecl', () => confirmDlg(`${G.data.countries[G.ids[k]].name}に宣戦布告しますか？`, '相手国の防衛同盟国も参戦します。宣戦布告しただけでは領土は変わらず、戦闘の結果に応じて地域ごとに支配が動きます。', async () => { const id = await cmd('declareWar', G.player, k); setSpeed(Math.max(1, G.speed)); if (id) setTimeout(() => showWar(id), 50); }));
    on('#dWar', () => showWar(+$('#dWar').dataset.w));
    on('#dPeace', () => peaceDlg(+$('#dPeace').dataset.w));
  }
  function peaceDlg(warId) {
    const w = G.wars.find(x => x.id === warId);
    const d = $('#dlg');
    d.innerHTML = `<h3>講和の条件</h3><p class="muted">講和条約で割譲された地域だけが正式な領土になります。条約で割譲されない占領地は元の領有国へ返還されます。</p>
      <div class="row" style="flex-direction:column"><button data-t="annex">占領地の割譲を要求（自陣営が占領中の地域を併合）</button><button data-t="white">白紙講和（占領地を互いに返還）</button><button data-t="concede">譲歩して講和（相手が占領中の自国領を割譲）</button><button data-t="">取り消し</button></div><p id="pmsg" class="warn"></p>`;
    d.showModal();
    d.onclick = async e => { const b = e.target.closest('button'); if (!b) return; if (!b.dataset.t) { d.close(); return; } const r = await cmd('peace', warId, null, b.dataset.t); if (r.ok) { d.close(); toast('講和が成立しました', 'pos'); showWar(warId); } else $('#pmsg').textContent = r.msg || '拒否されました'; };
  }
  function confirmDlg(title, text, ok) {
    const d = $('#dlg');
    d.innerHTML = `<h3>${esc(title)}</h3><p>${esc(text)}</p><div class="row"><button id="cOk" class="danger">実行</button><button id="cNo">やめる</button></div>`;
    d.showModal(); $('#cOk').onclick = () => { d.close(); ok(); }; $('#cNo').onclick = () => d.close(); d.onclick = null;
  }
  function toast(t, kind = '', sub = '') {
    const el = document.createElement('div'); el.className = 'toast ' + kind;
    el.innerHTML = `${esc(t)}${sub ? `<div class="s">${esc(sub)}</div>` : ''}`;
    const box = $('#toasts'); box.appendChild(el); while (box.children.length > 3) box.firstChild.remove();
    setTimeout(() => el.remove(), 4500);
  }

  // ---------- 地域情報 ----------
  async function showRegion(i) {
    const R = G.data.regions[i], v = G.histView || G.view;
    const d = G.histView ? null : await cmd('region', i);
    const c = v.ctrl[i], o = v.owner[i], org = v.origin?.[i] ?? G.view.origin[i];
    const nm = n => n >= 0 ? esc(G.data.countries[G.ids[n]].name) : '無主地';
    const occ = G.occ.get(i);
    const war = d && (d.battle || (occ && occ[0] > 0)) ? '戦闘中' : (c !== o ? '占領下' : '平時');
    const body = `<table>
      <tr><td>地域ID</td><td class="n">${esc(R.id)}</td></tr>
      <tr><td>元の所属国家（開始時）</td><td class="n">${nm(org)}</td></tr>
      <tr><td>現在の領有国家（法的）</td><td class="n">${nm(o)}</td></tr>
      <tr><td>現在の支配国家（実効）</td><td class="n">${nm(c)}</td></tr>
      <tr><td>戦闘状態</td><td class="n">${war}</td></tr>
      <tr><td>占領進捗率</td><td class="n">${occ ? `${occ[0].toFixed(0)}%（${nm(occ[1])}）` : '0%'}</td></tr>
      <tr><td>人口<span class="k estimate">推定配分</span></td><td class="n">${people(d ? d.pop : R.pop)}</td></tr>
      <tr><td>地域GDP（潜在）<span class="k estimate">推定配分</span></td><td class="n">${money(d ? d.gdp : R.gdp)}</td></tr>
      ${d ? `<tr><td>経済効率（安定・被害・統合度）</td><td class="n">${pct(d.eff * 100, 0)}</td></tr>` : ''}
      <tr><td>面積</td><td class="n">${area(R.area)}</td></tr>
      <tr><td>インフラ水準<span class="k game">ゲーム</span></td><td class="n">${num(d ? d.infra : R.infra)}</td></tr>
      <tr><td>産業規模<span class="k game">ゲーム</span></td><td class="n">${num(d ? d.ind : R.industry)}</td></tr>
      ${d ? `<tr><td>地域安定度</td><td class="n">${num(d.stab)}</td></tr><tr><td>戦争被害</td><td class="n">${pct(d.dmg * 100, 0)}</td></tr><tr><td>統合度（併合地）</td><td class="n">${pct(d.integ * 100, 0)}</td></tr>` : ''}
      <tr><td>隣接地域</td><td>${R.nb.slice(0, 12).map(j => esc(G.data.regions[j].name)).join('、')}${R.sea.length ? `<span class="src">海路: ${R.sea.map(j => esc(G.data.regions[j].name)).join('、')}</span>` : ''}</td></tr></table>
      <p class="muted">${esc(G.sources.regionNote)}</p>
      <div class="row">${o >= 0 ? `<button id="rC">${nm(o)}の情報</button>` : ''}${c >= 0 && c !== o ? `<button id="rC2">${nm(c)}の情報</button>` : ''}</div>`;
    openPanel(esc(R.name), body, o >= 0 ? G.data.countries[G.ids[o]].flag : null, { sub: nm(o) });
    G.panel = { type: 'region', i };
    $('#rC') && ($('#rC').onclick = () => showCountry(o)); $('#rC2') && ($('#rC2').onclick = () => showCountry(c));
  }

  // ---------- 政府（自国の政策） ----------
  function showGov() {
    const n = G.nations[G.player], c = G.data.countries[G.ids[G.player]];
    const st = n.start || {};
    const ch = (a, b) => b ? `<span class="${a >= b ? 'pos' : 'neg'}">${a >= b ? '+' : '−'}${Math.abs((a / b - 1) * 100).toFixed(1)}%</span> 開始時比` : '';
    const body = `<div class="kpis">
      ${kpi('GDP（実効）', money(n.gdp), ch(n.gdp, st.gdp))}${kpi('実質成長率（ゲーム内）', `<span class="${n.growthEff >= 0 ? 'pos' : 'neg'}">${n.growthEff >= 0 ? '+' : '−'}${pct(Math.abs(n.growthEff), 2)}</span>`)}
      ${kpi('人口（実効支配下）', people(n.pop), ch(n.pop, st.pop))}${kpi('支配面積', area(n.area), ch(n.area, st.area))}
      ${kpi('国庫', `<span class="${n.treasury < 0 ? 'neg' : ''}">${money(n.treasury)}</span>`, `政府債務 ${money(n.debt)}`)}${kpi('歳入（年率）', money(n.revenue), `歳出 ${money(n.expense)}`)}</div>
      <table>
      <tr><td>国防費 / インフラ維持費</td><td class="n">${money(n.milBudget)} / ${money(n.upkeep)}</td></tr>
      <tr><td>兵力 / 戦車 / 航空機 / 艦艇</td><td class="n">${num(n.troops)} / ${num(n.tanks)} / ${num(n.aircraft)} / ${num(n.ships)}</td></tr>
      <tr><td>技術力 / 安定度 / 戦争疲労</td><td class="n">${num(n.tech, 1)} / ${num(n.stability)} / ${num(n.exhaustion)}</td></tr></table>
      <h3>予算方針</h3>
      ${slider('taxPct', '税収（GDP比）', n.taxPct, 5, 60, 0.5)}${slider('milPct', '国防費（GDP比）', n.milPct, 0.1, 25, 0.1)}${slider('investPct', '開発投資（GDP比）', n.investPct, 0, 12, 0.1)}
      <h3>投資配分</h3>${slider('econ', '経済・産業', n.invest.econ * 100, 0, 100, 1)}${slider('tech', '技術開発', n.invest.tech * 100, 0, 100, 1)}${slider('infra', 'インフラ・復興', n.invest.infra * 100, 0, 100, 1)}
      <p class="note">小国でも、投資と安定を保てば成長率が上がり続けます（成長の上限はありません）。後発国ほど追い上げ成長のボーナスが大きくなります。税率を上げすぎると安定度が下がります。</p>
      <h3>軍事行動</h3>
      <div class="row"><button id="mob">緊急動員（人口の1%）</button><button id="callA">同盟国に参戦要請</button></div>
      <div class="row"><button id="govStats" class="ghost">${esc(c.name)}の統計を見る</button></div>`;
    openPanel(`${esc(c.name)} 政府`, body, c.flag, { sub: '政府・予算', nav: 'gov' });
    G.panel = { type: 'gov' };
    $('#govStats').onclick = () => showCountry(G.player);
    document.querySelectorAll('#panel input[type=range]').forEach(inp => inp.oninput = () => {
      inp.previousElementSibling.querySelector('b').textContent = (+inp.value).toFixed(inp.step < 1 ? 1 : 0) + (['econ', 'tech', 'infra'].includes(inp.dataset.k) ? '' : '%');
    });
    document.querySelectorAll('#panel input[type=range]').forEach(inp => inp.onchange = () => {
      const g = k => +$(`#panel input[data-k=${k}]`).value;
      const s = g('econ') + g('tech') + g('infra') || 1;
      cmd('policy', { taxPct: g('taxPct'), milPct: g('milPct'), investPct: g('investPct'), invest: { econ: g('econ') / s, tech: g('tech') / s, infra: g('infra') / s } });
    });
    $('#mob').onclick = async () => { const m = await cmd('mobilize', n.pop * 0.01); toast(m > 0 ? `${num(m)}人を動員しました` : '国庫が不足しているか、動員の上限です'); };
    $('#callA').onclick = async () => { const ws = G.wars.filter(w => !w.end && (w.A.includes(G.player) || w.D.includes(G.player))); let j = []; for (const w of ws) j = j.concat(await cmd('callAllies', w.id)); toast(j.length ? `${j.map(x => G.data.countries[G.ids[x]].name).join('、')} が参戦` : '参戦する同盟国はありませんでした'); };
  }
  const slider = (k, label, v, min, max, step) => `<div class="lbl"><span>${label}</span><b>${(+v).toFixed(step < 1 ? 1 : 0)}${['econ', 'tech', 'infra'].includes(k) ? '' : '%'}</b></div><input type="range" data-k="${k}" min="${min}" max="${max}" step="${step}" value="${v}">`;

  // ---------- 戦況画面 ----------
  async function showWar(id) {
    const full = await cmd('war', id); if (!full) return;
    G.warHist.set(id, full.hist);
    renderWar(full);
  }
  function renderWar(w) {
    const nm = k => esc(G.data.countries[G.ids[k]].name);
    const p = G.player, pSide = w.A.includes(p) ? 'A' : w.D.includes(p) ? 'D' : 'A';
    const S = pSide, O = S === 'A' ? 'D' : 'A';
    const sideSum = (side, f) => w[side].reduce((s, k) => s + (w.stats[k] ? f(w.stats[k]) : 0), 0);
    const hist = G.warHist.get(w.id) || [];
    const last = hist.at(-1) || [];
    const days = (w.endDay ?? G.day) - w.startDay;
    const val = (k, side) => side === 'A' ? k : 1 - k;
    const barRow = (label, v) => `<div class="lbl"><span>${label}</span><span>${(val(v, S) * 100).toFixed(0)} : ${(100 - val(v, S) * 100).toFixed(0)}</span></div><div class="bar"><i style="width:${(val(v, S) * 100).toFixed(1)}%"></i><span><b>自陣営</b><b>相手陣営</b></span></div>`;
    const recent = (side, idx) => hist.slice(-30).reduce((s, h) => s + (h[idx] || 0), 0);
    const occOf = s => w.occ?.[s] || { occCount: 0, occArea: 0, lostShare: 0 };
    const legalArea = side => w[side].reduce((s, k) => s + (G.nations[k].legalArea || 0), 0);
    const tbl = (label, f, fmt = v => num(v)) => `<tr><td>${label}</td><td class="n">${fmt(f(S))}</td><td class="n">${fmt(f(O))}</td></tr>`;
    const body = `
      <p><b>開戦日</b> ${esc(w.start)}　<b>経過日数</b> ${days}日 ${w.end ? `<br><b class="warn">終結 ${esc(w.end)}：${esc(w.result.reason)}・${w.result.terms === 'annex' ? `${w.result.ceded}地域が割譲` : '白紙講和'}</b>` : ''}</p>
      <p><b>自陣営</b> ${w[S].map(nm).join('、')}<br><b>相手陣営</b> ${w[O].map(nm).join('、')}</p>
      ${barRow('総合戦況（優勢度）', w.ema)}${barRow('陸軍', w.land)}${barRow('海軍', w.naval)}${barRow('空軍', w.air)}
      <div class="lbl"><span>降伏進捗率（自陣営盟主）</span><span>${pct(w.surrender[S], 0)}</span></div><div class="meter"><i style="width:${w.surrender[S]}%"></i></div>
      <div class="lbl"><span>降伏進捗率（相手陣営盟主）</span><span>${pct(w.surrender[O], 0)}</span></div><div class="meter"><i style="width:${w.surrender[O]}%;background:var(--red)"></i></div>
      <p class="muted">優勢度＝直近の戦闘力比、占領率＝領土の支配状況、降伏進捗＝占領・疲労・首都陥落から算出。それぞれ別の指標です。</p>
      <table><tr><th></th><th class="n">自陣営</th><th class="n">相手陣営</th></tr>
      ${tbl('占領地域数', s => occOf(s).occCount)}
      ${tbl('占領面積', s => occOf(s).occArea, area)}
      ${tbl('領土変動率（相手領の占領率）', s => { const o = s === 'A' ? 'D' : 'A'; return occOf(s).occArea / Math.max(1, legalArea(o)) * 100; }, v => pct(v))}
      ${tbl('戦争継続能力', s => 100 - w.surrender[s], v => pct(v, 0))}
      ${tbl('戦争疲労度（盟主）', s => G.nations[s === 'A' ? w.leadA : w.leadD].exhaustion, v => num(v))}
      ${tbl('投入兵力（累計）', s => sideSum(s, x => x.committed))}
      ${tbl('現在の残存兵力', s => sideSum(s, x => x.remaining ?? x.committed))}
      ${tbl('戦死者（累計）', s => sideSum(s, x => x.kia))}
      ${tbl('負傷者（累計）', s => sideSum(s, x => x.wia))}
      ${tbl('捕虜（累計）', s => sideSum(s, x => x.pow))}
      ${tbl('人的損害（直近30日）', s => recent(s, s === 'A' ? 7 : 8))}
      ${tbl('装備損失: 戦車', s => sideSum(s, x => x.tanks))}
      ${tbl('装備損失: 航空機', s => sideSum(s, x => x.aircraft))}
      ${tbl('装備損失: 艦艇', s => sideSum(s, x => x.ships), v => num(v, 1))}
      ${tbl('民間人被害（累計）', s => sideSum(s, x => x.civ))}
      ${tbl('経済的損失（累計）', s => sideSum(s, x => x.econ), money)}
      </table>
      <p class="muted">累計値は戦争開始からの合計、直近30日は日別記録の合計です（同じ損害を二重に数えません）。残存兵力＝投入兵力−戦死−負傷−捕虜。</p>
      <h3>戦況の推移（優勢度・陸・海・空）</h3><div class="fig"><canvas id="ch1"></canvas></div>
      <h3>占領地域数</h3><div class="fig"><canvas id="ch2"></canvas></div>
      <h3>日別の人的損害</h3><div class="fig"><canvas id="ch3"></canvas></div>
      <h3>残存兵力</h3><div class="fig"><canvas id="ch4"></canvas></div>
      ${!w.end && (w.A.includes(p) || w.D.includes(p)) ? `<div class="row"><button id="wPeace">講和を提案</button><button id="wAllies">同盟国に参戦要請</button></div>` : ''}`;
    openPanel(esc(w.name), body, null, { sub: `${esc(w.start)} 開戦・${days}日経過`, nav: 'wars' });
    G.panel = { type: 'war', id: w.id };
    const flip = v => S === 'A' ? v : 1 - v;
    const A = S === 'A';
    chart($('#ch1'), hist, [[h => flip(h[1]), '#d1a954', '総合'], [h => flip(h[2]), '#5b8def', '陸'], [h => flip(h[3]), '#2fb3b3', '海'], [h => flip(h[4]), '#c9c9c9', '空']], { min: 0, max: 1, mid: 0.5 });
    chart($('#ch2'), hist, [[h => h[A ? 5 : 6], CAT.me, '自陣営'], [h => h[A ? 6 : 5], CAT.enemy, '相手陣営']]);
    chart($('#ch3'), hist, [[h => h[A ? 7 : 8], CAT.me, '自陣営'], [h => h[A ? 8 : 7], CAT.enemy, '相手陣営']]);
    chart($('#ch4'), hist, [[h => h[A ? 9 : 10], CAT.me, '自陣営'], [h => h[A ? 10 : 9], CAT.enemy, '相手陣営']]);
    $('#wPeace') && ($('#wPeace').onclick = () => peaceDlg(w.id));
    $('#wAllies') && ($('#wAllies').onclick = async () => { const j = await cmd('callAllies', w.id); toast(j.length ? `${j.map(x => G.data.countries[G.ids[x]].name).join('、')} が参戦` : '参戦する同盟国はありませんでした'); });
    // 参戦国の領域を強調
    G.map.hl = new Set(); G.view.ctrl.forEach((c, i) => { if (w.A.includes(c) || w.D.includes(c)) G.map.hl.add(i); }); G.map.quick();
  }
  function chart(cv, hist, series, opt = {}) {
    if (!cv) return;
    const draw = () => {
      const W = cv.clientWidth, H = cv.clientHeight, d = devicePixelRatio || 1; cv.width = W * d; cv.height = H * d;
      const c = cv.getContext('2d'); c.scale(d, d); c.clearRect(0, 0, W, H);
      if (hist.length < 2) { c.fillStyle = '#8a9ab2'; c.font = '12px sans-serif'; c.fillText('データ収集中…', 8, 20); return; }
      const xs = hist.map(h => h[0]); const x0 = xs[0], x1 = xs.at(-1);
      let lo = opt.min ?? Infinity, hi = opt.max ?? -Infinity;
      if (opt.min == null) for (const [f] of series) for (const h of hist) { const v = f(h); if (v < lo) lo = v; if (v > hi) hi = v; }
      if (opt.min == null) { lo = Math.min(0, lo); hi = hi <= lo ? lo + 1 : hi * 1.08; }
      const L = 44, R = 8, T = 8, B = 20;
      const X = x => L + (x - x0) / Math.max(1, x1 - x0) * (W - L - R), Y = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
      c.strokeStyle = '#1f2a3a'; c.fillStyle = '#8a9ab2'; c.font = '10.5px sans-serif'; c.lineWidth = 1;
      for (let i = 0; i <= 3; i++) { const v = lo + (hi - lo) * i / 3; c.beginPath(); c.moveTo(L, Y(v)); c.lineTo(W - R, Y(v)); c.stroke(); c.fillText(opt.max === 1 ? `${Math.round(v * 100)}` : short(v), 2, Y(v) + 3); }
      if (opt.mid != null) { c.setLineDash([3, 3]); c.strokeStyle = '#d1a95488'; c.beginPath(); c.moveTo(L, Y(opt.mid)); c.lineTo(W - R, Y(opt.mid)); c.stroke(); c.setLineDash([]); }
      c.fillText(`${x1 - x0}日`, W - 40, H - 5); c.fillText('開戦', L, H - 5);
      let lx = L;
      for (const [f, col, name] of series) {
        c.strokeStyle = col; c.lineWidth = 1.8; c.beginPath(); hist.forEach((h, i) => { const x = X(h[0]), y = Y(f(h)); i ? c.lineTo(x, y) : c.moveTo(x, y); }); c.stroke();
        c.fillStyle = col; c.fillRect(lx + 60, H - 13, 10, 3); c.fillStyle = '#c8d2d8'; c.fillText(name, lx + 73, H - 9); lx += 60;
      }
    };
    draw(); new ResizeObserver(draw).observe(cv);
  }
  const short = v => Math.abs(v) >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : Math.abs(v) >= 1e3 ? (v / 1e3).toFixed(0) + 'k' : v.toFixed(0);

  // ---------- ゲーム開始・Worker ----------
  let worker = null, reqId = 0; const pending = new Map();
  function makeWorker() {
    try { const w = new Worker('js/sim.worker.js'); w.onerror = e => { console.warn('worker error', e); }; return w; }
    catch (e) {
      // Worker が使えない環境ではメインスレッドで同じ処理を動かす
      console.warn('Worker unavailable, running in main thread', e);
      const fake = { onmessage: null };
      const s = document.createElement('script'); s.src = 'js/sim.js'; document.head.appendChild(s);
      const ready = new Promise(r => (s.onload = r)).then(() => fetch('js/sim.worker.js')).then(r => r.text()).then(src => new Function('postMessage', 'importScripts', `let onmessage;${src};return onmessage;`)(m => fake.onmessage && fake.onmessage({ data: m }), () => {}));
      fake.postMessage = m => ready.then(h => setTimeout(() => h({ data: m }), 0));
      return fake;
    }
  }
  function post(m) { worker && worker.postMessage(m); }
  function cmd(name, ...args) { return new Promise((res, rej) => { const id = ++reqId; pending.set(id, { res, rej }); post({ t: 'cmd', name, args, id }); }); }
  function startWorker() {
    worker = makeWorker();
    worker.onmessage = e => onMsg(e.data);
  }
  function geoLite() { return G.data.regions.map(r => ({ nb: r.nb, sea: r.sea, coast: r.coast, lx: r.lx, ly: r.ly, area: r.area, name: r.name })); }
  function startGame(k) {
    G.player = k;
    enterPlay();
    startWorker();
    post({ t: 'init', regions: geoLite(), data: G.data, opt: { player: G.ids[k], aiAggression: G.aggr ?? 1, seed: (Date.now() & 0x7fffffff) } });
    closePanel();
    setSpeed(0);
    toast(`${G.data.countries[G.ids[k]].name}で開始しました`, 'gold', '右上の 1× かスペースキーで時間を進めます');
  }
  function loadSave(text) {
    enterPlay();
    if (!worker) startWorker();
    post({ t: 'load', regions: geoLite(), save: text });
    closePanel(); setSpeed(0);
  }
  function onMsg(m) {
    if (m.t === 'res') { pending.get(m.id)?.res(m.res); pending.delete(m.id); return; }
    if (m.t === 'error') { console.error(m.msg); pending.get(m.id)?.rej(m.msg); pending.delete(m.id); toast('エラー: ' + m.msg.split('\n')[0], 'neg'); return; }
    G.day = m.day; G.date = m.date; G.player = m.player;
    G.nations = m.nations; G.pacts = m.pacts;
    G.wars = m.t === 'full' ? m.wars : mergeWars(m.wars);
    for (const w of m.wars) { const h = G.warHist.get(w.id) || []; if (m.t === 'full') G.warHist.set(w.id, w.hist); else { if (w.hist.length && (!h.length || h.at(-1)[0] < w.hist[0][0])) h.push(w.hist[0]); G.warHist.set(w.id, h); } }
    G.warPairs = new Set(); G.coSide = new Set();
    for (const w of G.wars) if (!w.end) { for (const a of w.A) for (const d of w.D) { G.warPairs.add(a * 1000 + d); G.warPairs.add(d * 1000 + a); } for (const s of [w.A, w.D]) if (s.includes(G.player)) s.forEach(x => G.coSide.add(x)); }
    G.occ = new Map(m.occ.map(([i, v, by]) => [i, [v, by]]));
    G.map.battle = new Set(m.battle);
    const changedIdx = [];
    if (m.t === 'full') { G.view.ctrl.set(m.ctrl); G.view.owner.set(m.owner); G.view.origin.set(m.origin); G.map.setState(G.view); }
    else {
      for (const [i, c, o] of m.changed) { const before = colorOf(i).fill; G.view.ctrl[i] = c; G.view.owner[i] = o; G.map.anim.set(i, { from: before, t0: performance.now() }); changedIdx.push(i); }
      const warsChanged = (G._wsig || '') !== (G._wsig = [...G.warPairs].join());
      if (changedIdx.length || warsChanged) { G.map.updateMeshes(); if (warsChanged || G.mode !== 'war' && G.mode !== 'political' && G.mode !== 'compare') G.map.redraw(); else G.map.redrawRegions(changedIdx); }
      else if (G.day % 15 === 0 && !['war', 'political', 'compare'].includes(G.mode)) G.map.redraw(); // 統計系の表示モードは定期的に更新
    }
    for (const e of m.events) { const mine = involvesPlayer(e); if (!e.quiet || mine) G.lastEvent = e; if (m.t === 'tick' && ((mine && ['war', 'join', 'peace'].includes(e.type)) || e.type === 'fall' || e.type === 'independence')) toast(e.text, e.type === 'peace' ? 'pos' : e.type === 'independence' ? 'gold' : 'neg', e.date);
      else if (m.t === 'tick' && e.type === 'alliance' && e.members && nearPlayer(e.members)) toast(e.text, 'gold', `${e.date}・周辺国の同盟`); }
    if (G.lastEvent) $('#log').textContent = `${G.lastEvent.date} ${G.lastEvent.text}`;
    $('#date').textContent = $('#date2').textContent = m.date;
    hud(); warChips();
    if (m.t === 'tick' && m.events.some(e => e.type === 'war' && involvesPlayer(e)) && G.mode === 'political') setMode('war');
    if (G.panel?.type === 'country' && G.day % 10 === 0) { const keep = $('#panel').scrollTop; showCountry(G.panel.k); $('#panel').scrollTop = keep; }
    if (G.panel?.type === 'gov' && G.day % 10 === 0 && !document.querySelector('#panel input:active')) { const keep = $('#panel').scrollTop; showGov(); $('#panel').scrollTop = keep; }
    if (G.panel?.type === 'war' && G.day % 2 === 0) { const w = G.wars.find(x => x.id === G.panel.id); if (w) { const keep = $('#panel').scrollTop; renderWar(w); $('#panel').scrollTop = keep; } }
    if (G.day % 60 === 0 && G.day > 0) autosave();
    if (G.player >= 0 && !G.nations[G.player].alive && !G.gameOver) { G.gameOver = true; setSpeed(0); summary(true); }
  }
  const nearPlayer = ms => { const rel = G.nations[G.player]?.relOf || {}; return ms.some(k => k !== G.player && k in rel); };
  const involvesPlayer = e => { const w = G.wars.find(x => x.id === e.war); return w && (w.A.includes(G.player) || w.D.includes(G.player)); };
  function mergeWars(ws) { return ws.map(w => ({ ...w })); }
  function hud() {
    const playing = G.phase === 'play' && G.player >= 0 && G.nations[G.player]?.gdp;
    if (!playing) {
      $('#tbTotal').innerHTML = `<div><div class="label">${G.phase === 'play' ? '読み込み中' : '国家を選択'}</div><div class="value">${G.ids.length}<span style="font-size:12px;color:var(--sub);font-family:var(--sans)"> の国家・地域</span></div></div>`;
      $('#hud').innerHTML = ''; G._tbSig = null; return;
    }
    const n = G.nations[G.player], c = G.data.countries[G.ids[G.player]];
    const rank = G.nations.filter(x => x.alive && x.gdp > n.gdp).length + 1;
    const wars = G.wars.filter(w => !w.end && (w.A.includes(G.player) || w.D.includes(G.player))).length;
    const sig = `${G.player}|${rank}`;
    if (G._tbSig !== sig) {
      G._tbSig = sig;
      $('#tbTotal').innerHTML = `<button class="tb-nation" id="hudGov" aria-label="政府・予算を開く" title="政府・予算を開く">${c.flag ? `<img class="flag" src="${esc(c.flag)}" alt="">` : ico('flag')}</button><div><div class="label"><span>${esc(c.name)}</span><span class="rank-chip">GDP ${rank}位</span></div><div class="value" id="tbGdp"></div></div>`;
      $('#hudGov').onclick = showGov;
    }
    $('#tbGdp').textContent = money(n.gdp);
    const st = (l, v, cls = '', opt = '') => `<div class="tb-stat ${opt}"><span class="label">${l}</span><span class="value ${cls}">${v}</span></div>`;
    $('#hud').innerHTML = st('人口', people(n.pop)) + st('兵力', num(n.troops)) + st('国庫', money(n.treasury), n.treasury < 0 ? 'neg' : '') + st('安定度', num(n.stability), n.stability < 40 ? 'neg' : '') + st('交戦中', wars ? `${wars}件` : 'なし', wars ? 'neg' : 'muted') + st('支配面積', area(n.area), '', 'opt') + st('戦争疲労', num(n.exhaustion), '', 'opt');
  }
  function warChips() {
    const act = G.wars.filter(w => !w.end);
    const sig = act.map(w => w.id + ':' + Math.round(w.ema * 20)).join();
    if (sig === G._chips) return; G._chips = sig;
    const mine = act.filter(w => w.A.includes(G.player) || w.D.includes(G.player)).length;
    document.querySelectorAll('[data-warbadge]').forEach(b => (b.textContent = mine || ''));
    $('#wars').innerHTML = act.slice(-8).map(w => `<button data-w="${w.id}" title="${esc(w.name)}">${ico('war')}${esc(w.name.length > 14 ? w.name.slice(0, 13) + '…' : w.name)}</button>`).join('');
    $('#wars').onclick = e => { const b = e.target.closest('button'); if (b) showWar(+b.dataset.w); };
    if (G.panel?.type === 'wars') showWars();
  }
  function showWars() {
    const p = G.player, mineOf = w => w.A.includes(p) || w.D.includes(p);
    const act = G.wars.filter(w => !w.end).sort((a, b) => mineOf(b) - mineOf(a));
    const item = w => {
      const mine = mineOf(w), v = w.A.includes(p) || !mine ? w.ema : 1 - w.ema;
      return `<button class="list-item" data-w="${w.id}"><div class="t"><span>${esc(w.name)}</span>${mine ? '<span class="tag neg">交戦中</span>' : ''}</div><div class="s">${G.day - w.startDay}日経過・${w.A.length + w.D.length}か国${mine ? `・優勢度 ${(v * 100).toFixed(0)} : ${(100 - v * 100).toFixed(0)}` : ''}</div><div class="bar"><i style="width:${(v * 100).toFixed(1)}%"></i></div></button>`;
    };
    const keep = G.panel?.type === 'wars' ? $('#panel').scrollTop : 0;
    openPanel('戦況', act.length ? `<p class="note">青＝自陣営、赤＝相手陣営の優勢度です（自国が関わらない戦争は青＝攻撃側）。タップで詳細を開きます。</p><div class="list">${act.map(item).join('')}</div>` : '<div class="empty">現在、世界に戦争はありません。<br>他国の情報から宣戦布告できます。</div>', null, { sub: `進行中 ${act.length}件`, nav: 'wars' });
    G.panel = { type: 'wars' }; $('#panel').scrollTop = keep;
    $('#panel .list') && ($('#panel .list').onclick = e => { const b = e.target.closest('button'); if (b) showWar(+b.dataset.w); });
  }
  async function showNews() {
    const h = await cmd('history');
    const ev = h.events.filter(e => !e.quiet || involvesPlayer(e)).slice(-150).reverse();
    const cls = { war: 'neg', join: 'neg', fall: 'neg', peace: 'pos', independence: 'gold', alliance: 'blue', 'alliance-end': '' };
    const lab = { war: '開戦', join: '参戦', fall: '消滅', peace: '講和', independence: '独立', capture: '占領', retake: '奪還', alliance: '同盟', 'alliance-end': '離脱' };
    openPanel('出来事', ev.length ? `<ul class="news">${ev.map(e => `<li><time>${esc(e.date)}</time><span>${lab[e.type] ? `<span class="tag ${cls[e.type] || ''}" style="margin-right:6px">${lab[e.type]}</span>` : ''}${esc(e.text)}</span></li>`).join('')}</ul>` : '<div class="empty">まだ大きな出来事はありません。</div>', null, { sub: '新しい順・最大150件', nav: 'news' });
    G.panel = { type: 'news' };
  }

  // ---------- 歴史・年表 ----------
  async function timeline() {
    setSpeed(0);
    G.hist = await cmd('history');
    const tl = $('#tl');
    tl.innerHTML = `<div class="lbl"><b id="tlDate">${esc(G.date)}</b><span><button id="tlNow" style="min-height:32px">現在に戻る</button> <button id="tlSum" style="min-height:32px">記録・総括</button></span></div>
      <input type="range" id="tlR" min="0" max="${G.day}" value="${G.day}" step="1" aria-label="年表"><div id="tlEv" class="muted" style="font-size:12px;max-height:72px;overflow:auto"></div>`;
    tl.classList.add('open');
    const upd = () => {
      const d = +$('#tlR').value;
      if (d >= G.day) { G.histView = null; } else { const st = stateAt(d); G.histView = { ctrl: st.ctrl, owner: st.owner, origin: G.view.origin }; }
      G.histDate = dateOf(d); $('#tlDate').textContent = G.histDate;
      const ev = G.hist.events.filter(e => e.day <= d && !e.quiet).slice(-6).reverse();
      $('#tlEv').innerHTML = ev.map(e => `${esc(e.date)} ${esc(e.text)}`).join('<br>') || 'この時点までの主な出来事はありません';
      G.map.setState(G.histView || G.view); legend();
    };
    $('#tlR').oninput = upd;
    $('#tlNow').onclick = () => { G.histView = null; tl.classList.remove('open'); G.map.setState(G.view); legend(); };
    $('#tlSum').onclick = () => summary(false);
    upd();
  }
  function stateAt(day) {
    const N = G.view.ctrl.length, ctrl = new Int16Array(N), owner = new Int16Array(N);
    for (const s of G.hist.snaps) { if (s.day > day) break; for (const [i, c, o] of s.diff) { ctrl[i] = c; owner[i] = o; } }
    return { ctrl, owner };
  }
  const dateOf = d => new Date(Date.parse(G.hist?.snaps[0]?.date || G.date) + d * 864e5).toISOString().slice(0, 10);
  async function summary(over) {
    const h = G.hist || await cmd('history');
    const n = G.nations[G.player], c = G.data.countries[G.ids[G.player]], st = n.start || {};
    const first = h.ranks[0], lastR = h.ranks.at(-1);
    const nm = k => esc(G.data.countries[G.ids[k]].name);
    const mine = h.wars.filter(w => w.A.includes(G.player) || w.D.includes(G.player));
    const res = w => !w.end ? '継続中' : !w.result?.winner ? '白紙講和' : (w[w.result.winner].includes(G.player) ? '勝利' : '敗北');
    const born = h.events.filter(e => e.type === 'independence'), fallen = h.events.filter(e => e.type === 'fall');
    const body = `${over ? '<p class="warn">あなたの国家は消滅しました。</p>' : ''}
      <p>${esc(h.ranks[0]?.date)} から ${esc(G.date)} まで（${G.day}日）の記録</p>
      <h3>${esc(c.name)}の歩み</h3><table>
      <tr><th></th><th class="n">開始時</th><th class="n">現在</th></tr>
      <tr><td>GDP</td><td class="n">${money(st.gdp)}</td><td class="n">${money(n.gdp)}</td></tr>
      <tr><td>人口</td><td class="n">${people(st.pop)}</td><td class="n">${people(n.pop)}</td></tr>
      <tr><td>支配面積</td><td class="n">${area(st.area)}</td><td class="n">${area(n.area)}</td></tr>
      <tr><td>兵力</td><td class="n">${num(st.troops)}</td><td class="n">${num(n.troops)}</td></tr></table>
      <h3>歴代の戦争</h3><table>${h.wars.slice().reverse().slice(0, 30).map(w => `<tr><td>${esc(w.name)}<span class="src">${esc(w.start)}〜${esc(w.end || '')}</span></td><td class="n">${mine.includes(w) ? res(w) : (w.end ? (w.result?.terms === 'annex' ? `${w.result.ceded}地域割譲` : '白紙講和') : '継続中')}</td></tr>`).join('') || '<tr><td class="muted">まだ戦争はありません</td></tr>'}</table>
      <h3>世界の変化</h3><table>
      <tr><td>存続する国家数</td><td class="n">${first?.nations ?? '—'} → ${lastR?.nations ?? '—'}</td></tr>
      <tr><td>世界GDP</td><td class="n">${money(first?.worldGdp)} → ${money(lastR?.worldGdp)}</td></tr>
      <tr><td>世界人口</td><td class="n">${people(first?.worldPop)} → ${people(lastR?.worldPop)}</td></tr>
      <tr><td>累計戦死者</td><td class="n">${num(lastR?.kia)}</td></tr>
      <tr><td>消滅した国家</td><td>${fallen.map(e => esc(e.text.replace(' が消滅した', ''))).join('、') || 'なし'}</td></tr>
      <tr><td>独立・新国家</td><td>${born.map(e => esc(e.text)).join('、') || 'なし'}</td></tr></table>
      <h3>GDPランキング（開始時 → 最新）</h3><table>${(first?.gdp || []).map(([k, v], i) => `<tr><td>${i + 1}. ${nm(k)} <span class="muted">${num(v)}0億ドル</span></td><td>${lastR?.gdp[i] ? `${nm(lastR.gdp[i][0])} <span class="muted">${num(lastR.gdp[i][1])}0億ドル</span>` : ''}</td></tr>`).join('')}</table>
      <p class="muted">ランキングは30日ごとに記録しています。</p>`;
    openPanel('世界の歴史', body, null, { sub: '記録・総括', nav: 'sum' });
    G.panel = { type: 'summary' };
  }

  // ---------- セーブ ----------
  async function autosave() { const t = await cmd('save'); await idb.put('saves', 'auto', t); }
  async function saveNow() { const t = await cmd('save'); const ok = await idb.put('saves', 'auto', t); ok === null ? toast('このブラウザでは保存できません', 'neg', '「書き出す」をご利用ください') : toast('保存しました', 'pos', `${G.date} の状態`); }
  async function exportDialog() {
    const t = await cmd('save'), d = $('#dlg');
    d.innerHTML = `<h3>セーブデータを書き出す</h3><p class="muted">全文をコピーして保存してください（${(t.length / 1e6).toFixed(1)}MB）。</p><textarea readonly>${esc(t.slice(0, 2000))}…</textarea><div class="row"><button id="cp" class="pri">コピー</button><button id="cpNo">閉じる</button></div><p id="mmsg"></p>`;
    d.showModal(); d.onclick = null;
    $('#cpNo').onclick = () => d.close();
    $('#cp').onclick = async () => { try { await navigator.clipboard.writeText(t); $('#mmsg').textContent = 'コピーしました'; } catch { $('#mmsg').textContent = 'コピーできませんでした'; } };
  }
  function menu() {
    const d = $('#dlg'), b = (a, i, l) => `<button data-a="${a}">${ico(i)}${l}</button>`;
    d.innerHTML = `<h3>メニュー</h3><div class="menu-list">
      ${G.phase === 'play' ? b('news', 'news', '出来事') + b('tl', 'time', '年表（過去の世界地図）') + b('sum', 'book', '記録・総括') + '<hr>' + b('save', 'save', 'セーブ（このブラウザに保存）') + b('export', 'out', 'セーブデータを書き出す') : ''}
      ${b('import', 'in', 'セーブデータを読み込む')}<hr>${b('light', 'bolt', `軽量表示: ${G.light ? 'オン' : 'オフ'}（タップで切替）`)}${b('src', 'db', 'データ出典と利用条件')}${b('close', 'x', '閉じる')}</div>`;
    d.showModal();
    d.onclick = e => { const a = e.target.closest('button')?.dataset.a; if (!a) { if (e.target === d) d.close(); return; } d.close(); if (a !== 'close') nav(a); };
  }
  function importDialog() {
    const d = $('#dlg');
    d.innerHTML = `<h3>セーブデータを読み込む</h3><p class="muted">書き出したテキストを貼り付けるか、ファイルを選んでください。セーブには開始時の統計がそのまま含まれるため、統計データの更新で内容が変わることはありません。</p><textarea id="imp"></textarea><input type="file" id="impf" accept=".json,.txt,application/json,text/plain"><div class="row"><button id="impOk" class="pri">読み込む</button><button id="impNo">閉じる</button></div><p id="mmsg" class="warn"></p>`;
    d.showModal(); d.onclick = null;
    $('#impf').onchange = async e => { const f = e.target.files[0]; if (f) $('#imp').value = await f.text(); };
    $('#impOk').onclick = () => { const t = $('#imp').value.trim(); try { const o = JSON.parse(t); if (!o.r || !o.nations) throw 0; d.close(); loadSave(t); } catch { $('#mmsg').textContent = 'セーブデータとして読み込めませんでした'; } };
    $('#impNo').onclick = () => d.close();
  }
  function showSources() {
    const s = G.sources;
    const body = `<p>データ取得: ${esc(s.fetchedAt)}／ゲームデータ生成: ${esc(s.builtAt)}</p>
      <table>${s.sources.map(x => `<tr><td>${esc(x.name)}<span class="src">${esc(x.license || '')}${x.note ? '・' + esc(x.note) : ''}</span></td><td class="n">${x.ok ? '<span class="pos">取得済</span>' : '<span class="neg">未取得</span>'}</td></tr>`).join('')}</table>
      <h3>値の種類</h3><p>${Object.entries(s.kinds).map(([k, v]) => `<span class="k ${k}">${KIND[k]}</span> ${esc(v)}`).join('<br>')}</p>
      <h3>利用条件の要点</h3><p class="muted">World Bank WDI: CC BY 4.0（出典表示で再配布可）。Natural Earth: パブリックドメイン。Our World in Data: CC BY 4.0。mledoze/countries: ODbL 1.0。国旗 lipis/flag-icons: MIT。IMF WEO: 出典明記で利用可（データベース全体の再販不可）。SIPRI: 出典明記で利用可、データベースの再配布は不可のため自動取得していません。</p>
      <p class="muted">ゲーム内の軍事力・装備数・戦闘結果は抽象的なゲーム用数値で、現実の軍事作戦を予測するものではありません。</p>`;
    openPanel('データ出典と利用条件', body, null, { nav: 'src' });
  }

  boot().catch(e => { console.error(e); $('#ldmsg').textContent = '読み込みに失敗しました: ' + e.message; });
}
