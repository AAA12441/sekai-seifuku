/* シミュレーション用 Web Worker: 時間の進行・戦闘計算を描画スレッドから分離する */
importScripts('sim.js');
let S = null, timer = null, speed = 0, sentEvents = 0;
const SPEEDS = [0, 600, 220, 70, 16];

function summary() {
  const p = S.player;
  return S.nations.map((n, k) => ({
    k, alive: n.alive, gdp: n.gdp, gdpPotential: n.gdpPotential, pop: n.pop, area: n.area, legalArea: n.legalArea, legalPop: n.legalPop, troops: n.troops, tech: n.tech, stability: n.stability,
    exhaustion: n.exhaustion, treasury: n.treasury, debt: n.debt, growthEff: n.growthEff, milPct: n.milPct, taxPct: n.taxPct, investPct: n.investPct, invest: n.invest,
    tanks: n.tanks, aircraft: n.aircraft, ships: n.ships, regions: n.regions, occupied: n.occupied, lost: n.lost, ind: n.ind, infra: n.infra, revenue: n.revenue, expense: n.expense,
    milBudget: n.milBudget, upkeep: n.upkeep, atWar: n.atWar, capital: n.capital, start: n.start, power: SIM.power(S, k),
    relP: p >= 0 ? (n.rel[p] ?? 0) : 0, relOf: k === p ? n.rel : undefined, ledger: k === p ? n.ledger : undefined,
  }));
}
function warsLite(full) {
  return S.wars.map(w => { const { hist, startOwner, ...rest } = w; return { ...rest, hist: full ? hist : hist.slice(-1), histLen: hist.length }; });
}
let lastCtrl = null, lastOwner = null;
function post(full, changedList) {
  const r = S.r, N = r.ctrl.length, changed = [];
  if (full || !lastCtrl) { lastCtrl = r.ctrl.slice(); lastOwner = r.owner.slice(); }
  else for (let i = 0; i < N; i++) if (lastCtrl[i] !== r.ctrl[i] || lastOwner[i] !== r.owner[i]) { changed.push([i, r.ctrl[i], r.owner[i]]); lastCtrl[i] = r.ctrl[i]; lastOwner[i] = r.owner[i]; }
  const battle = [], occ = [];
  for (let i = 0; i < N; i++) { if (r.battle[i]) battle.push(i); if (r.occ[i] > 0) occ.push([i, Math.round(r.occ[i] * 10) / 10, r.occBy[i]]); }
  const ev = S.events.slice(Math.max(0, sentEvents - (S.events.length > sentEvents ? 0 : 0)));
  const newEvents = S.events.length >= sentEvents ? S.events.slice(sentEvents) : S.events.slice(-50);
  sentEvents = S.events.length;
  postMessage({
    t: full ? 'full' : 'tick', day: S.day, date: SIM.date(S), player: S.player, speed,
    ctrl: full ? Array.from(r.ctrl) : null, owner: full ? Array.from(r.owner) : null, origin: full ? Array.from(r.origin) : null,
    changed, battle, occ, nations: summary(), wars: warsLite(full), pacts: S.pacts, events: full ? S.events.slice(-300) : newEvents,
  });
}
function tick() { const ch = SIM.step(S); post(false, ch); }
function setSpeed(v) { speed = v; clearInterval(timer); if (v > 0) timer = setInterval(tick, SPEEDS[v]); }

const CMDS = {
  declareWar: (a, d) => SIM.declareWar(S, a, d)?.id ?? null,
  peace: (warId, side, terms) => {
    const w = S.wars.find(x => x.id === warId); if (!w) return { ok: false };
    const mySide = SIM.sideOf(w, S.player);
    if (terms === 'annex' || terms === 'white') {
      if (!SIM.evaluatePeace(S, warId, mySide, terms)) return { ok: false, msg: '相手国は提案を拒否しました' };
      SIM.peace(S, warId, terms === 'annex' ? mySide : null, terms, '講和条約'); return { ok: true };
    }
    if (terms === 'concede') { SIM.peace(S, warId, mySide === 'A' ? 'D' : 'A', 'annex', '譲歩による講和'); return { ok: true }; }
    return { ok: false };
  },
  improve: (b) => SIM.improveRelations(S, S.player, b),
  ally: (b) => SIM.proposeAlliance(S, S.player, b),
  leave: (pid) => SIM.leaveAlliance(S, S.player, pid),
  callAllies: (warId) => SIM.requestAllies(S, warId, S.player),
  mobilize: (men) => SIM.mobilize(S, S.player, men),
  policy: (p) => { const n = S.nations[S.player]; Object.assign(n, p); return true; },
  region: (i) => {
    const r = S.r; return { i, ctrl: r.ctrl[i], owner: r.owner[i], origin: r.origin[i], occ: r.occ[i], occBy: r.occBy[i], stab: r.stab[i], dmg: r.dmg[i], gdp: r.gdp[i], pop: r.pop[i], infra: r.infra[i], ind: r.ind[i], held: r.held[i], integ: r.integ[i], eff: SIM.efficiency(S, i), battle: r.battle[i] };
  },
  war: (id) => { const w = S.wars.find(x => x.id === id); return w ? { ...w } : null; },
  history: () => ({ snaps: S.snaps, ranks: S.ranks, events: S.events, wars: S.wars.map(w => ({ id: w.id, name: w.name, start: w.start, end: w.end, result: w.result, A: w.A, D: w.D, kia: Object.values(w.stats).reduce((s, x) => s + x.kia, 0) })) }),
  save: () => SIM.serialize(S),
  aiAggression: (v) => { S.aiAggression = v; return true; },
};

onmessage = (e) => {
  const m = e.data;
  try {
    if (m.t === 'init') { SIM.setGeo(m.regions); S = SIM.init(m.data, m.opt); sentEvents = 0; post(true); }
    else if (m.t === 'load') { SIM.setGeo(m.regions); S = SIM.deserialize(m.save); sentEvents = Math.max(0, S.events.length - 300); post(true); }
    else if (m.t === 'speed') setSpeed(m.v);
    else if (m.t === 'step') { for (let i = 0; i < (m.n || 1); i++) SIM.step(S); post(false); }
    else if (m.t === 'cmd') { const res = CMDS[m.name](...(m.args || [])); postMessage({ t: 'res', id: m.id, res }); if (!['region', 'war', 'history', 'save'].includes(m.name)) { SIM.recompute(S); post(false); } }
  } catch (err) { postMessage({ t: 'error', id: m.id, msg: String(err && err.stack || err) }); }
};
