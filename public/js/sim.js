/* 世界征服シミュレーション: ゲームロジック本体（地図描画から独立。Web Worker と Node のテストで共用）
 * 戦闘・軍事の数値はすべてゲーム用の抽象パラメーターであり、現実の軍事作戦を予測するものではない。 */
(function (root) {
  'use strict';
  const SIM = {};
  const DAY_MS = 86400000;

  // ---- 乱数（セーブ可能な状態を持つ）----
  function rnd(S) {
    let t = (S.rng = (S.rng + 0x6D2B79F5) | 0);
    t = Math.imul(t ^ (t >>> 15), 1 | t);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const sv = (c, k, d = 0) => (c.stats[k] && Number.isFinite(c.stats[k].v) ? c.stats[k].v : d);

  // ---------------- 初期化 ----------------
  SIM.init = function (data, opt = {}) {
    const facIds = Object.keys(data.countries).sort();
    const fidx = Object.fromEntries(facIds.map((id, i) => [id, i]));
    const R = data.regions, N = R.length;
    const S = {
      v: 1, dataVersion: data.version, startDate: opt.startDate || data.version, day: 0, rng: opt.seed ?? 12345,
      player: opt.player != null ? fidx[opt.player] : -1, aiAggression: opt.aiAggression ?? 1,
      facIds, nations: [], wars: [], pacts: [], events: [], snaps: [], ranks: [], nextWarId: 1,
      r: {
        owner: new Int16Array(N), ctrl: new Int16Array(N), origin: new Int16Array(N), occ: new Float32Array(N), occBy: new Int16Array(N).fill(-1),
        stab: new Float32Array(N), dmg: new Float32Array(N), gdp: new Float64Array(N), pop: new Float64Array(N), infra: new Float32Array(N),
        ind: new Float32Array(N), held: new Int32Array(N), battle: new Uint8Array(N), integ: new Float32Array(N), lowStab: new Int32Array(N),
      },
    };
    for (let i = 0; i < N; i++) {
      const o = R[i].owner != null ? fidx[R[i].owner] : -1;
      S.r.owner[i] = S.r.ctrl[i] = S.r.origin[i] = o ?? -1;
      S.r.gdp[i] = R[i].gdp; S.r.pop[i] = R[i].pop; S.r.infra[i] = R[i].infra; S.r.ind[i] = R[i].industry;
      S.r.stab[i] = o >= 0 ? 75 : 50; S.r.integ[i] = 1;
    }
    for (const id of facIds) {
      const c = data.countries[id];
      const gdp = sv(c, 'gdp'), pop = sv(c, 'pop', 1);
      const n = {
        id, name: c.name, alive: true,
        growth: clamp(sv(c, 'growth', 2), -5, 9), popGrowth: clamp(sv(c, 'popGrowth', 1), -2, 4), inflation: sv(c, 'inflation', 3),
        taxPct: clamp(sv(c, 'revenuePct', 20), 5, 60), civilPct: clamp(sv(c, 'expensePct', 22) - sv(c, 'milexPct', 2), 3, 60),
        milPct: clamp(sv(c, 'milexPct', 2), 0.1, 30), investPct: 1.5, invest: { econ: 0.45, tech: 0.3, infra: 0.25 },
        debt: sv(c, 'debt', gdp * 0.5), treasury: sv(c, 'reserves', gdp * 0.1) * 0.25,
        tech: sv(c, 'tech', 40), stability: 70, exhaustion: 0,
        troops: Math.max(300, sv(c, 'armedForces', pop * 0.004)), tanks: sv(c, 'tanks', 0), aircraft: sv(c, 'aircraft', 0), ships: sv(c, 'ships', 0),
        ledger: { start: 0, recruited: 0, lost: 0, demob: 0 },
        rel: {}, aggr: 0, landlocked: !!c.landlocked, overlord: c.overlord ? fidx[c.overlord] : -1,
        capital: -1, gdp: gdp, pop: pop, area: 0, start: null,
      };
      n.ledger.start = n.troops;
      S.nations.push(n);
    }
    // 首都の地域
    for (let k = 0; k < facIds.length; k++) {
      const c = data.countries[facIds[k]], cap = c.capital;
      let best = -1, bd = 1e18;
      for (let i = 0; i < N; i++) if (S.r.owner[i] === k) {
        const d = cap ? (R[i].lx - cap.lon) ** 2 + (R[i].ly - cap.lat) ** 2 : -R[i].pop;
        if (d < bd) { bd = d; best = i; }
      }
      S.nations[k].capital = best;
    }
    for (const p of data.pacts) S.pacts.push({ id: p.id, name: p.name, members: p.members.map(m => fidx[m]).filter(x => x != null), kind: p.kind });
    // 初期関係: 同盟+60、隣国は乱数(-35〜+30)、同一地域+5
    for (const n of S.nations) n.aggr = rnd(S);
    const nbFac = neighborNations(S, data);
    for (let a = 0; a < facIds.length; a++) for (const b of nbFac[a]) if (a < b) { const v = Math.round(-35 + rnd(S) * 65); S.nations[a].rel[b] = v; S.nations[b].rel[a] = v; }
    for (const p of S.pacts) for (const a of p.members) for (const b of p.members) if (a !== b) S.nations[a].rel[b] = Math.max(S.nations[a].rel[b] ?? 0, 60);
    SIM.recompute(S);
    for (const n of S.nations) {
      n.start = { gdp: n.gdp, pop: n.pop, area: n.area, troops: n.troops };
      // 開始時の財政: 公表(または推定)の財政赤字幅を3割だけ残し、残りは民生支出で調整（初日から国庫が枯渇しないように）
      const g = Math.max(1, n.gdp), upkeep = n.area * n.infra * 2.0 / g * 100, interest = n.debt * 0.03 / g * 100;
      const deficit = Math.max(0, n.civilPct + n.milPct - n.taxPct) * 0.3;
      n.civilPct = clamp(n.taxPct + deficit - n.milPct - n.investPct - upkeep - interest, 2, 60);
    }
    snapshot(S, true);
    ranking(S);
    log(S, 'start', `ゲーム開始（データ版 ${data.version}）`);
    return S;
  };

  function neighborNations(S, data) {
    const out = S.facIds.map(() => new Set());
    data.regions.forEach((r, i) => {
      const a = S.r.owner[i]; if (a < 0) return;
      for (const j of r.nb.concat(r.sea)) { const b = S.r.owner[j]; if (b >= 0 && b !== a) out[a].add(b); }
    });
    return out;
  }

  // ---------------- 補助 ----------------
  SIM.adj = null; // [{nb, sea, coast, lx, ly}]
  SIM.setGeo = function (regions) { SIM.adj = regions.map(r => ({ nb: r.nb, sea: r.sea, coast: r.coast, lx: r.lx, ly: r.ly, area: r.area })); SIM.names = regions.map(r => r.name); SIM.regionName = j => SIM.names[j]; };
  const date = (S, d = S.day) => new Date(Date.parse(S.startDate) + d * DAY_MS).toISOString().slice(0, 10);
  SIM.date = date;
  function log(S, type, text, extra) { S.events.push({ day: S.day, date: date(S), type, text, ...extra }); if (S.events.length > 5000) S.events.splice(0, 1000); }
  SIM.allied = (S, a, b) => S.pacts.some(p => p.members.includes(a) && p.members.includes(b));
  SIM.sideOf = (w, n) => (w.A.includes(n) ? 'A' : w.D.includes(n) ? 'D' : null);
  SIM.atWar = function (S, a, b) {
    for (const w of S.wars) if (!w.end && ((w.A.includes(a) && w.D.includes(b)) || (w.D.includes(a) && w.A.includes(b)))) return w;
    return null;
  };

  // 地域の経済効率（占領直後は低く、安定・復興・行政能力・時間で上がる）
  function efficiency(S, i) {
    const r = S.r, c = r.ctrl[i]; if (c < 0) return 0;
    const n = S.nations[c];
    const dmg = 1 - r.dmg[i];
    const stab = 0.55 + 0.45 * r.stab[i] / 100;
    if (r.owner[i] !== c) { // 占領地: 法的には他国領
      const t = (S.day - r.held[i]) / 365;
      return dmg * stab * Math.min(0.6, 0.1 + t * (0.15 + n.tech / 400));
    }
    return dmg * stab * (0.35 + 0.65 * r.integ[i]);
  }
  SIM.efficiency = efficiency;

  // 国家集計（地域の重複計上を避けるため、各地域は実効支配国にのみ計上）
  SIM.recompute = function (S) {
    const r = S.r, N = r.ctrl.length;
    for (const n of S.nations) { n.gdp = 0; n.gdpPotential = 0; n.pop = 0; n.area = 0; n.regions = 0; n.occupied = 0; n.lost = 0; n.legalArea = 0; n.legalPop = 0; n.ind = 0; n.infra = 0; }
    for (let i = 0; i < N; i++) {
      const c = r.ctrl[i], o = r.owner[i], a = SIM.adj ? SIM.adj[i].area : 0;
      if (o >= 0) { const no = S.nations[o]; no.legalArea += a; no.legalPop += r.pop[i]; }
      if (c < 0) continue;
      const n = S.nations[c];
      const e = efficiency(S, i);
      n.gdp += r.gdp[i] * e; n.gdpPotential += r.gdp[i]; n.pop += r.pop[i]; n.area += a; n.regions++;
      n.ind += r.ind[i] * r.gdp[i] * e; n.infra += r.infra[i] * a;
      if (o !== c) n.occupied++;
      if (o >= 0 && o !== c) S.nations[o].lost++;
    }
    for (const n of S.nations) {
      n.ind = n.gdp > 0 ? n.ind / n.gdp : 0; n.infra = n.area > 0 ? n.infra / n.area : 0;
      if (n.alive && n.regions === 0 && n.legalArea === 0) { n.alive = false; log(S, 'fall', `${n.name} が消滅した`, { n: n.id }); }
    }
  };

  // ---------------- 1日進める ----------------
  SIM.step = function (S) {
    S.day++;
    const r = S.r, N = r.ctrl.length;
    r.battle.fill(0);
    const changed = new Set();
    economy(S);
    military(S);
    for (const w of S.wars) if (!w.end) fight(S, w, changed);
    for (const w of S.wars) if (!w.end) warStats(S, w);
    if (S.day % 7 === 0) for (const w of S.wars) if (!w.end) aiPeace(S, w);
    if (S.day % 30 === 0) { ai(S); revolts(S, changed); }
    SIM.recompute(S);
    if (S.day % 30 === 0) { snapshot(S); ranking(S); }
    return [...changed];
  };

  function economy(S) {
    const r = S.r, N = r.ctrl.length;
    const nationsAtWar = new Set();
    for (const w of S.wars) if (!w.end) [...w.A, ...w.D].forEach(x => nationsAtWar.add(x));
    for (let k = 0; k < S.nations.length; k++) {
      const n = S.nations[k]; if (!n.alive) continue;
      const gdpPc = n.gdp / Math.max(1, n.pop);
      // 成長率: 基礎成長 + 投資 + 後発国のキャッチアップ + 技術 − 戦争・債務・不安定（上限なし）
      const catchup = Math.max(0, 1 - gdpPc / 60000) * 1.2 * (n.stability / 100);
      const investBoost = n.investPct * n.invest.econ * 0.45;
      const debtDrag = Math.max(0, n.debt / Math.max(1, n.gdp) - 1.0) * 1.5;
      const warDrag = nationsAtWar.has(k) ? 1 + n.exhaustion / 40 : 0;
      n.growthEff = n.growth * 0.6 + catchup + investBoost + (n.tech - 50) / 100 - debtDrag - warDrag + (n.stability - 70) / 60;
      n.atWar = nationsAtWar.has(k);
      // 予算
      const g = n.gdp, d = 1 / 365;
      n.revenue = g * n.taxPct / 100;
      n.milBudget = g * n.milPct / 100 * (n.atWar ? 1.25 : 1);
      n.civil = g * n.civilPct / 100;
      n.investAmt = g * n.investPct / 100;
      n.upkeep = n.area * n.infra * 2.0; // インフラ維持費（領土が増えると増える）
      n.interest = n.debt * 0.03;
      n.expense = n.milBudget + n.civil + n.investAmt + n.upkeep + n.interest;
      n.treasury += (n.revenue - n.expense) * d;
      if (n.treasury < 0) { n.debt += -n.treasury; n.treasury = 0; }
      else if (n.treasury > g * 0.2) { const pay = Math.min(n.debt, (n.treasury - g * 0.2) * 0.5); n.debt -= pay; n.treasury -= pay; }
      // 技術: 投資で上昇。上限なし（逓減）
      n.tech += (n.investPct * n.invest.tech * 0.9 + 0.2) / 365 * (60 / (n.tech + 10));
      // 安定度: 税負担・戦争疲労・債務で変化
      const target = 80 - Math.max(0, n.taxPct - 30) * 0.8 - n.exhaustion * 0.4 - debtDrag * 5 + n.invest.infra * n.investPct * 2;
      n.stability += (clamp(target, 5, 95) - n.stability) * 0.01;
      if (!n.atWar) n.exhaustion = Math.max(0, n.exhaustion - 0.08);
    }
    for (let i = 0; i < N; i++) {
      const c = r.ctrl[i], o = r.owner[i];
      if (c < 0) continue;
      const n = S.nations[c];
      const own = o === c;
      r.gdp[i] *= 1 + (own ? n.growthEff : n.growthEff * 0.3 - 1) / 100 / 365;
      if (r.gdp[i] < 1e5) r.gdp[i] = 1e5;
      r.pop[i] *= 1 + n.popGrowth / 100 / 365;
      r.dmg[i] = Math.max(0, r.dmg[i] - (0.0008 + n.invest.infra * n.investPct * 0.0004) * (r.infra[i] / 60));
      const stTarget = own ? (r.origin[i] === c ? n.stability : n.stability * (0.4 + 0.6 * r.integ[i])) : 15 + Math.min(30, (S.day - r.held[i]) / 20);
      r.stab[i] += (stTarget - r.stab[i]) * 0.01;
      if (own && r.integ[i] < 1) r.integ[i] = Math.min(1, r.integ[i] + (0.4 + n.tech / 100) / 730 * (r.stab[i] / 60));
      r.infra[i] += (n.invest.infra * n.investPct * 0.004 - 0.0004) * (1 - r.infra[i] / 150);
      r.ind[i] += (n.invest.econ * n.investPct * 0.003) * (1 - r.ind[i] / 150);
    }
  }

  function military(S) {
    for (const n of S.nations) {
      if (!n.alive) continue;
      const gdpPc = n.gdp / Math.max(1, n.pop);
      const costPer = Math.max(15000, gdpPc * 2);
      const target = n.milBudget * 0.55 / costPer;
      const cap = n.pop * (n.atWar ? 0.06 : 0.02);
      const goal = Math.min(target, cap);
      if (n.troops < goal) { const add = Math.min(goal - n.troops, goal * (n.atWar ? 0.004 : 0.002)); n.troops += add; n.ledger.recruited += add; n.recruitToday = add; }
      else { const rem = Math.min(n.troops - goal, n.troops * 0.0008); n.troops -= rem; n.ledger.demob += rem; n.recruitToday = 0; }
      const eq = n.milBudget * 0.3 / 365, cost = 1 + n.tech / 50;
      n.tanks += eq * 0.4 / (5e6 * cost); n.aircraft += eq * 0.4 / (60e6 * cost);
      if (!n.landlocked) n.ships += eq * 0.2 / (500e6 * cost);
    }
  }

  // ---------------- 戦争 ----------------
  SIM.declareWar = function (S, a, d, opt = {}) {
    if (a === d || SIM.atWar(S, a, d) || !S.nations[a].alive || !S.nations[d].alive) return null;
    // 同盟関係は破棄される
    for (const p of S.pacts) if (p.members.includes(a) && p.members.includes(d)) p.members = p.members.filter(x => x !== a);
    const w = {
      id: S.nextWarId++, name: opt.name || `${S.nations[a].name}・${S.nations[d].name}戦争`, startDay: S.day, start: date(S), end: null,
      A: [a], D: [d], leadA: a, leadD: d, stats: {}, hist: [], ema: 0.5, land: 0.5, naval: 0.5, air: 0.5, surrender: { A: 0, D: 0 },
      startOwner: {}, result: null,
    };
    join(S, w, a, 'A'); join(S, w, d, 'D');
    S.wars.push(w);
    S.nations[a].rel[d] = S.nations[d].rel[a] = -100;
    log(S, 'war', `${S.nations[a].name} が ${S.nations[d].name} に宣戦布告`, { war: w.id });
    // 防衛同盟の自動参戦
    for (const p of S.pacts) if (p.members.includes(d)) for (const m of p.members) {
      if (m === a || m === d || w.A.includes(m) || w.D.includes(m) || SIM.allied(S, m, a) || !S.nations[m].alive) continue;
      join(S, w, m, 'D'); log(S, 'join', `${S.nations[m].name} が同盟に基づき ${S.nations[d].name} 側で参戦`, { war: w.id });
    }
    return w;
  };
  function join(S, w, n, side) {
    if (!w[side].includes(n)) w[side].push(n);
    w.stats[n] = w.stats[n] || { side, committed: 0, kia: 0, wia: 0, pow: 0, tanks: 0, aircraft: 0, ships: 0, civ: 0, econ: 0, regionsTaken: 0, gdp0: S.nations[n].gdp, joinDay: S.day, per: newPer() };
    w.stats[n].committed += S.nations[n].troops * 0.7;
    w.stats[n].deployed = S.nations[n].troops * 0.7;
  }
  function newPer() { return { kia: 0, wia: 0, pow: 0, tanks: 0, aircraft: 0, ships: 0, civ: 0 }; }
  SIM.joinWar = function (S, warId, n, side) {
    const w = S.wars.find(x => x.id === warId); if (!w || w.end) return false;
    const other = side === 'A' ? 'D' : 'A';
    if (w[other].includes(n) || w[side].includes(n)) return false;
    join(S, w, n, side);
    for (const e of w[other]) S.nations[n].rel[e] = S.nations[e].rel[n] = -100;
    log(S, 'join', `${S.nations[n].name} が ${S.nations[w[side === 'A' ? 'leadA' : 'leadD']].name} 側で参戦`, { war: w.id });
    return true;
  };

  function strengthOf(S, n, w, side) {
    const x = S.nations[n];
    const per = x.frontTroops || 0;
    const equip = 1 + Math.min(1.2, (x.tanks * 15 + x.aircraft * 60) / Math.max(1000, x.troops));
    const air = side === 'A' ? 0.8 + 0.4 * w.air : 1.2 - 0.4 * w.air;
    const supply = x.treasury > 0 ? 1 : 0.8;
    return per * (0.6 + x.tech / 100) * equip * air * supply * (1 - x.exhaustion / 250) * (0.7 + x.stability / 330);
  }

  function fight(S, w, changed) {
    const r = S.r, A = SIM.adj, N = r.ctrl.length;
    const side = new Int8Array(S.nations.length);
    for (const a of w.A) side[a] = 1; for (const d of w.D) side[d] = 2;
    // 前線地域の把握
    const front = new Map(); // nation -> count
    const targets = new Map(); // enemy region -> [ [attackerNation, linkFactor] ]
    const naval = { 1: w.naval, 2: 1 - w.naval };
    for (let i = 0; i < N; i++) {
      const c = r.ctrl[i]; if (c < 0 || !side[c]) continue;
      let isFront = false;
      const consider = (j, f) => {
        const cj = r.ctrl[j]; if (cj < 0 || !side[cj] || side[cj] === side[c]) return;
        isFront = true;
        let t = targets.get(j); if (!t) targets.set(j, (t = []));
        t.push([c, f, i]);
      };
      const sup = r.owner[i] === c ? 1 : 0.8; // 占領地から先へ進むほど補給が細る
      for (const j of A[i].nb) consider(j, sup);
      for (const j of A[i].sea) consider(j, sup * 0.35 * (0.3 + 1.4 * naval[side[c]]));
      if (isFront) front.set(c, (front.get(c) || 0) + 1);
    }
    // 陸続き・近海の接点がない勢力同士: 海軍力による遠征（島国・飛び地でも戦争が成立）
    for (const sd of [1, 2]) {
      const mine = sd === 1 ? w.A : w.D, theirs = sd === 1 ? w.D : w.A;
      for (const n of mine) {
        if (front.get(n) || !S.nations[n].alive || S.nations[n].landlocked) continue;
        const from = coastOf(S, n); if (from < 0) continue;
        let best = -1, bd = 1e18;
        for (let j = 0; j < N; j++) {
          const cj = r.ctrl[j]; if (cj < 0 || !theirs.includes(cj) || !A[j].coast) continue;
          const d = (A[j].lx - A[from].lx) ** 2 + (A[j].ly - A[from].ly) ** 2; if (d < bd) { bd = d; best = j; }
        }
        if (best >= 0) {
          let t = targets.get(best); if (!t) targets.set(best, (t = []));
          t.push([n, 0.25 * (0.2 + 1.6 * naval[sd]), from]); front.set(n, 1);
        }
      }
    }
    // 兵力の前線配分（複数戦争に参加している場合は前線数で按分）
    for (const [n, cnt] of front) {
      const x = S.nations[n];
      x.fronts = (x.fronts || 0);
      x.frontTroops = x.troops * 0.7 / Math.max(1, totalFronts(S, n, cnt, w));
    }
    let attSum = { 1: 0, 2: 0 };
    const dayLoss = {};
    const addLoss = (n, men, frac) => {
      const x = S.nations[n]; men = Math.min(men, x.troops * 0.02);
      const L = (dayLoss[n] ??= { men: 0, pow: 0, civ: 0 });
      L.men += men;
    };
    for (const [j, list] of targets) {
      const def = r.ctrl[j];
      const byNation = new Map();
      for (const [n, f] of list) byNation.set(n, (byNation.get(n) || 0) + f);
      let att = 0, top = -1, topV = 0;
      for (const [n, f] of byNation) { const v = strengthOf(S, n, w, side[n] === 1 ? 'A' : 'D') * Math.min(2.5, f); att += v; if (v > topV) { topV = v; top = n; } }
      const capital = S.nations[def].capital === j ? 0.35 : 0;
      const dmul = 1.25 + r.infra[j] / 250 + capital + (r.owner[j] === def ? 0.15 : 0);
      const dv = strengthOf(S, def, w, side[def] === 1 ? 'A' : 'D') * dmul;
      const ratio = Math.pow(att, 0.7) / Math.max(1e-9, Math.pow(att, 0.7) + Math.pow(dv, 0.7)); // 極端な戦力差を圧縮
      attSum[side[top]] += att; attSum[side[def]] += dv;
      // 占領進捗（優勢なら進み、劣勢なら押し戻される。拮抗時はほぼ動かない）
      const edge = ratio - 0.5;
      // 1日の進捗は最大でも約2.2%（地域の制圧には数週間〜数か月）。拮抗時(±6%)はほとんど動かない
      let delta = Math.abs(edge) < 0.06 ? edge * 1.2 : clamp(edge * 5, -2.2, 2.2);
      delta += (rnd(S) - 0.5) * 0.4;
      if (r.occBy[j] !== top && r.occ[j] > 0 && delta > 0) { r.occ[j] = Math.max(0, r.occ[j] - delta); }
      else { if (delta > 0) r.occBy[j] = top; r.occ[j] = clamp(r.occ[j] + delta, 0, 100); }
      r.battle[j] = 1;
      // 損害（双方の前線兵力と劣勢度から算出）
      const intensity = 0.0018 + 0.0012 * rnd(S);
      const defLoss = S.nations[def].frontTroops * intensity * (0.6 + ratio);
      addLoss(def, defLoss);
      for (const [n, f] of byNation) addLoss(n, (S.nations[n].frontTroops || 0) * intensity * (1.6 - ratio) * Math.min(1, f));
      const civ = r.pop[j] * 0.0000025 * (0.5 + ratio);
      (dayLoss[def] ??= { men: 0, pow: 0, civ: 0 }).civ += civ;
      r.dmg[j] = Math.min(0.6, r.dmg[j] + 0.0015 * ratio);
      if (r.occ[j] >= 100 && top >= 0) {
        // 支配権の移動（法的な領有国は変わらない）
        if (!(j in w.startOwner)) w.startOwner[j] = r.ctrl[j];
        const prev = r.ctrl[j];
        // 同じ陣営の国が領有する地域を解放した場合は、領有国に支配を戻す
        const liberate = r.owner[j] >= 0 && r.owner[j] !== top && side[r.owner[j]] === side[top] && S.nations[r.owner[j]].alive;
        const newCtrl = liberate ? r.owner[j] : top;
        r.ctrl[j] = newCtrl; r.occ[j] = 0; r.occBy[j] = -1; r.held[j] = S.day; r.stab[j] = Math.min(r.stab[j], 25); r.dmg[j] = Math.min(0.6, r.dmg[j] + 0.1);
        const caught = (S.nations[prev].frontTroops || 0) * 0.12;
        (dayLoss[prev] ??= { men: 0, pow: 0, civ: 0 }).pow += caught;
        w.stats[top] && w.stats[top].regionsTaken++;
        changed.add(j);
        const retook = r.owner[j] === newCtrl;
        log(S, retook ? 'retake' : 'capture', `${S.nations[top].name} が ${retook ? (liberate ? S.nations[newCtrl].name + 'の領土を解放' : '奪還') : '占領'}: ${SIM.regionName ? SIM.regionName(j) : j}`, { war: w.id, region: j, quiet: true });
      }
    }
    // 海空戦の消耗
    const pw = (list, k) => list.reduce((s, n) => s + S.nations[n][k] * (0.5 + S.nations[n].tech / 100), 0);
    const navA = pw(w.A, 'ships'), navD = pw(w.D, 'ships'), airA = pw(w.A, 'aircraft'), airD = pw(w.D, 'aircraft');
    w.naval = w.naval * 0.9 + 0.1 * (navA + navD > 0 ? navA / (navA + navD) : 0.5);
    w.air = w.air * 0.9 + 0.1 * (airA + airD > 0 ? airA / (airA + airD) : 0.5);
    w.land = w.land * 0.85 + 0.15 * (attSum[1] + attSum[2] > 0 ? attSum[1] / (attSum[1] + attSum[2]) : 0.5);
    // 損害の確定（累計と当日値を分けて記録。二重計上しない）
    for (const nKey of [...w.A, ...w.D]) {
      const n = +nKey, x = S.nations[n], st = w.stats[n]; if (!st) continue;
      const L = dayLoss[n] || { men: 0, pow: 0, civ: 0 };
      const sideK = side[n];
      const navR = sideK === 1 ? 1 - w.naval : w.naval, airR = sideK === 1 ? 1 - w.air : w.air;
      const engaged = front.get(n) ? 1 : 0;
      let men = Math.min(L.men, x.troops), pow = Math.min(L.pow, x.troops - men);
      if (pow < 0) pow = 0;
      const kia = men * 0.24, wia = men - kia;
      const tanks = Math.min(x.tanks, men / Math.max(1, x.troops) * x.tanks * 0.9);
      const aircraft = Math.min(x.aircraft, x.aircraft * 0.0015 * airR * engaged);
      const ships = Math.min(x.ships, x.ships * 0.0008 * navR * engaged);
      x.troops -= kia + wia + pow; x.tanks -= tanks; x.aircraft -= aircraft; x.ships -= ships;
      x.ledger.lost += kia + wia + pow;
      // 負傷者の一部は後日復帰（新規補充として計上）
      const ret = wia * 0.35; x.troops += ret; x.ledger.recruited += ret; st.committed += ret;
      // 期間内の補充兵（全戦争の前線数で按分して投入兵力に加算）
      if (x.recruitToday) st.committed += x.recruitToday * (front.get(n) ? 1 / Math.max(1, x.warCount || 1) : 0);
      const p = st.per;
      st.kia += kia; st.wia += wia; st.pow += pow; st.tanks += tanks; st.aircraft += aircraft; st.ships += ships; st.civ += L.civ;
      p.kia += kia; p.wia += wia; p.pow += pow; p.tanks += tanks; p.aircraft += aircraft; p.ships += ships; p.civ += L.civ;
      st.econ += Math.max(0, st.gdp0 * (1 + 0.0) - x.gdp) / 365 + x.milBudget * 0.25 / 365;
      st.lossesToday = kia + wia + pow;
      x.exhaustion = clamp(x.exhaustion + (kia + wia + pow) / Math.max(1, x.pop) * 2500 + 0.03 + x.lost / Math.max(1, x.regions + x.lost) * 0.25 + L.civ / Math.max(1, x.pop) * 5000, 0, 100);
      st.remaining = Math.max(0, st.committed - st.kia - st.wia - st.pow);
    }
  }
  function totalFronts(S, n, cnt, w) {
    let wars = 0; for (const x of S.wars) if (!x.end && (x.A.includes(n) || x.D.includes(n))) wars++;
    S.nations[n].warCount = wars;
    return cnt * Math.max(1, wars);
  }
  function coastOf(S, n) {
    const r = S.r, A = SIM.adj, cap = S.nations[n].capital;
    if (cap >= 0 && r.ctrl[cap] === n && A[cap].coast) return cap;
    for (let i = 0; i < r.ctrl.length; i++) if (r.ctrl[i] === n && A[i].coast) return i;
    return -1;
  }

  function warStats(S, w) {
    const r = S.r;
    const sides = { A: w.A, D: w.D };
    const out = {};
    for (const s of ['A', 'D']) {
      const other = s === 'A' ? 'D' : 'A';
      let occCount = 0, occArea = 0, lostPop = 0, legalPop = 0, capLost = 0;
      for (let i = 0; i < r.ctrl.length; i++) {
        const o = r.owner[i], c = r.ctrl[i];
        if (o >= 0 && sides[s].includes(o)) { legalPop += r.pop[i]; if (c >= 0 && sides[other].includes(c)) { lostPop += r.pop[i]; } }
        if (c >= 0 && sides[s].includes(c) && o >= 0 && sides[other].includes(o)) { occCount++; occArea += SIM.adj[i].area; }
      }
      for (const n of sides[s]) { const cap = S.nations[n].capital; if (cap >= 0 && sides[other].includes(r.ctrl[cap])) capLost++; }
      const lead = S.nations[s === 'A' ? w.leadA : w.leadD];
      const lostShare = legalPop > 0 ? lostPop / legalPop : 0;
      out[s] = { occCount, occArea, lostShare, capLost };
      const adv = s === 'A' ? 0.4 * w.ema + 0.6 * w.land : 1 - (0.4 * w.ema + 0.6 * w.land); // 戦況が優勢な側は降伏しにくい
      out[s].adv = adv;
      w.surrender[s] = clamp(100 * (lostShare * 1.1 + lead.exhaustion / 100 * 0.4 + (capLost ? 0.2 : 0)) * clamp(0.4 + (1 - adv) * 1.2, 0.4, 1.2), 0, 100);
    }
    w.occ = out;
    w.ema = w.ema * 0.93 + 0.07 * (0.6 * w.land + 0.2 * w.naval + 0.2 * w.air);
    const sum = side => side.reduce((s, n) => s + (w.stats[n]?.remaining || 0), 0);
    const per = side => side.reduce((a, n) => { const p = w.stats[n].per; a.kia += p.kia; a.wia += p.wia; a.pow += p.pow; a.civ += p.civ; return a; }, { kia: 0, wia: 0, pow: 0, civ: 0 });
    const pa = per(w.A), pd = per(w.D);
    w.hist.push([S.day, +w.ema.toFixed(4), +w.land.toFixed(3), +w.naval.toFixed(3), +w.air.toFixed(3), out.A.occCount, out.D.occCount, Math.round(pa.kia + pa.wia + pa.pow), Math.round(pd.kia + pd.wia + pd.pow), Math.round(sum(w.A)), Math.round(sum(w.D)), +w.surrender.A.toFixed(1), +w.surrender.D.toFixed(1)]);
    for (const n of [...w.A, ...w.D]) w.stats[n].per = newPer();
    // 全面降伏
    for (const s of ['A', 'D']) if (w.surrender[s] >= 100 && S.day - w.startDay >= 90 && out[s].adv < 0.45 && (out[s].lostShare >= 0.3 || out[s].capLost)) { SIM.peace(S, w.id, s === 'A' ? 'D' : 'A', 'annex', '降伏'); return; }
  }

  // 講和: winnerSide の陣営が占領中の敗戦側地域を正式に割譲（annex）/ 白紙講和（white）
  SIM.peace = function (S, warId, winnerSide, terms, reason = '講和') {
    const w = S.wars.find(x => x.id === warId); if (!w || w.end) return false;
    const r = S.r;
    const win = winnerSide ? w[winnerSide] : [], lose = winnerSide ? w[winnerSide === 'A' ? 'D' : 'A'] : [];
    const parts = new Set([...w.A, ...w.D]);
    let ceded = 0, cededArea = 0;
    for (let i = 0; i < r.ctrl.length; i++) {
      const o = r.owner[i], c = r.ctrl[i];
      if (o < 0 || c < 0 || o === c || !parts.has(o) || !parts.has(c)) continue;
      if (SIM.atWarOther(S, w, o, c)) continue; // 他の戦争でも交戦中なら維持
      if (terms === 'annex' && win.includes(c) && lose.includes(o)) {
        r.owner[i] = c; r.integ[i] = 0.05; r.held[i] = S.day; ceded++; cededArea += SIM.adj[i].area;
      } else { r.ctrl[i] = o; r.stab[i] = Math.min(r.stab[i], 50); }
      r.occ[i] = 0; r.occBy[i] = -1;
    }
    for (let i = 0; i < r.ctrl.length; i++) if (parts.has(r.ctrl[i]) && parts.has(r.owner[i])) { r.occ[i] = 0; r.occBy[i] = -1; }
    w.end = date(S); w.endDay = S.day;
    w.result = { winner: winnerSide, terms, ceded, cededArea: Math.round(cededArea), reason };
    for (const a of w.A) for (const d of w.D) { S.nations[a].rel[d] = S.nations[d].rel[a] = -40; }
    const wn = winnerSide ? S.nations[winnerSide === 'A' ? w.leadA : w.leadD].name : null;
    log(S, 'peace', terms === 'annex' ? `${w.name} 終結（${reason}）: ${wn} 陣営が ${ceded} 地域を併合` : `${w.name} 終結: 白紙講和`, { war: w.id });
    SIM.recompute(S);
    return true;
  };
  SIM.atWarOther = function (S, w, a, b) {
    for (const x of S.wars) if (x !== w && !x.end && ((x.A.includes(a) && x.D.includes(b)) || (x.D.includes(a) && x.A.includes(b)))) return true;
    return false;
  };
  // 講和提案に対するAIの判断
  SIM.evaluatePeace = function (S, warId, proposerSide, terms) {
    const w = S.wars.find(x => x.id === warId); if (!w || w.end) return false;
    const other = proposerSide === 'A' ? 'D' : 'A';
    const sur = w.surrender[other], mine = w.surrender[proposerSide];
    if (terms === 'white') return (sur > 25 && w.hist.length > 30) || (S.nations[w[other === 'A' ? 'leadA' : 'leadD']].exhaustion > 50) || mine < sur;
    if (terms === 'annex') { const share = (w.occ?.[other]?.lostShare || 0) * 100; return sur >= 35 + share * 0.6; }
    if (terms === 'concede') return true; // 提案側が占領地を譲る
    return false;
  };

  function aiPeace(S, w) {
    const leadA = w.leadA, leadD = w.leadD;
    if (leadA === S.player || leadD === S.player) return;
    const days = S.day - w.startDay;
    if (w.surrender.D > 70 && rnd(S) < 0.3) SIM.peace(S, w.id, 'A', 'annex', '講和条約');
    else if (w.surrender.A > 70 && rnd(S) < 0.3) SIM.peace(S, w.id, 'D', 'annex', '講和条約');
    else if (days > 240 && S.nations[leadA].exhaustion > 60 && S.nations[leadD].exhaustion > 60 && rnd(S) < 0.2) SIM.peace(S, w.id, null, 'white', '停戦');
  }

  // AI の外交（好戦度設定で頻度が変わる。0 で AI は戦争を始めない）
  function ai(S) {
    const r = S.r, A = SIM.adj;
    for (let k = 0; k < S.nations.length; k++) {
      const n = S.nations[k];
      if (!n.alive || k === S.player) continue;
      for (const b in n.rel) { const t = SIM.allied(S, k, +b) ? 60 : coSide(S, k, +b) ? 50 : 0; if (!SIM.atWar(S, k, +b)) n.rel[b] += (t - n.rel[b]) * 0.02; }
      if (S.aiAggression <= 0 || n.atWar) continue;
      if (rnd(S) > 0.0015 * S.aiAggression * (0.3 + n.aggr)) continue;
      let best = -1, bs = 0;
      for (const b in n.rel) {
        const t = +b, x = S.nations[t];
        if (!x.alive || n.rel[b] > -15 || SIM.allied(S, k, t) || x.overlord === k || n.overlord === t) continue;
        const ratio = power(S, k) / Math.max(1, power(S, t) + allyPower(S, t, k));
        if (ratio > 2.2 && ratio > bs) { bs = ratio; best = t; }
      }
      if (best >= 0) SIM.declareWar(S, k, best);
    }
    // 攻撃側の同盟国が参戦するか（関係が悪い場合のみ）
    for (const w of S.wars) if (!w.end && S.day - w.startDay < 60) for (const p of S.pacts) if (p.members.includes(w.leadA)) for (const m of p.members) {
      if (m === S.player || w.A.includes(m) || w.D.includes(m) || !S.nations[m].alive) continue;
      if ((S.nations[m].rel[w.leadD] ?? 0) < -30 && rnd(S) < 0.3) SIM.joinWar(S, w.id, m, 'A');
    }
    aiAlliances(S);
  }
  const coSide = (S, a, b) => S.wars.some(w => !w.end && ((w.A.includes(a) && w.A.includes(b)) || (w.D.includes(a) && w.D.includes(b))));

  // ---------- AI の同盟 ----------
  // 強く敵対的な国（脅威）を抱える国ほど同盟を求め、同じ脅威を抱える国や関係の良い国と組む。
  // 既存の同盟に空きがあれば加盟し、なければ新しい同盟を結ぶ。プレイヤーの国は AI からは誘わない。
  const PACT_MAX = 6, PACTS_PER_NATION = 1;
  const pactsOf = (S, k) => S.pacts.filter(p => p.members.length > 1 && p.members.includes(k));
  function threatOf(S, k) {
    const n = S.nations[k], pk = Math.max(1, power(S, k));
    let T = -1, tr = 0;
    for (const b in n.rel) {
      const t = +b, x = S.nations[t];
      if (t === k || !x?.alive || SIM.allied(S, k, t)) continue;
      if (!SIM.atWar(S, k, t) && n.rel[b] >= -10) continue;
      const r = (power(S, t) + allyPower(S, t, k)) / pk;
      if (r > tr) { tr = r; T = t; }
    }
    return [T, tr];
  }
  // a が同盟 p に入れるか（加盟国と敵対・交戦していない）
  const canJoin = (S, a, p) => p.members.length < PACT_MAX && !p.members.includes(a) && pactsOf(S, a).length < PACTS_PER_NATION
    && p.members.every(m => !SIM.atWar(S, a, m) && (S.nations[m].rel[a] ?? 0) >= 0 && (S.nations[a].rel[m] ?? 0) >= 0)
    && p.members.filter(m => (S.nations[a].rel[m] ?? -1) >= 10).length * 2 >= p.members.length;
  function formAlliance(S, k, b) {
    const N = S.nations, open = (x, y) => pactsOf(S, x).filter(p => p.kind === 'game' && !p.members.includes(S.player) && canJoin(S, y, p)).sort((p, q) => q.members.length - p.members.length)[0];
    let p = open(b, k), joiner = k;
    if (!p) { p = open(k, b); joiner = b; }
    if (p) {
      p.members.push(joiner);
      for (const m of p.members) if (m !== joiner) { N[m].rel[joiner] = Math.max(N[m].rel[joiner] ?? 0, 40); N[joiner].rel[m] = Math.max(N[joiner].rel[m] ?? 0, 40); }
      log(S, 'alliance', `${N[joiner].name} が ${p.name} に加盟`, { members: [...p.members] });
      return true;
    }
    if (pactsOf(S, k).length >= PACTS_PER_NATION || pactsOf(S, b).length >= PACTS_PER_NATION) return false;
    p = { id: `P${S.day}-${k}-${b}`, name: `${N[k].name}・${N[b].name}同盟`, members: [k, b], kind: 'game', since: date(S) };
    S.pacts.push(p);
    N[k].rel[b] = Math.max(N[k].rel[b] ?? 0, 40); N[b].rel[k] = Math.max(N[b].rel[k] ?? 0, 40);
    log(S, 'alliance', `${N[k].name} と ${N[b].name} が同盟を締結`, { members: [k, b] });
    return true;
  }
  function aiAlliances(S) {
    // 消滅した国を外し、1か国だけになった同盟は解消
    for (const p of S.pacts) p.members = p.members.filter(m => S.nations[m]?.alive);
    S.pacts = S.pacts.filter(p => p.members.length > 1);
    for (let k = 0; k < S.nations.length; k++) {
      const n = S.nations[k];
      if (!n.alive || k === S.player || n.overlord >= 0 || pactsOf(S, k).length >= PACTS_PER_NATION) continue;
      const [T, tr] = threatOf(S, k);
      const chance = T >= 0 ? 0.0012 + 0.008 * Math.min(1, Math.max(0, tr - 0.6)) : 0.0004;
      if (rnd(S) > chance) continue;
      // 候補: 自国の周辺国と、脅威の周辺国（敵の敵）
      const cand = new Set(Object.keys(n.rel).map(Number));
      if (T >= 0) for (const b in S.nations[T].rel) cand.add(+b);
      const mine = pactsOf(S, k), pk = Math.max(1, power(S, k));
      let best = -1, bs = 0;
      for (const b of cand) {
        const x = S.nations[b];
        if (b === k || b === T || b === S.player || !x?.alive || x.overlord >= 0 || SIM.allied(S, k, b) || SIM.atWar(S, k, b)) continue;
        if (T >= 0 && SIM.allied(S, b, T)) continue;
        if (pactsOf(S, b).some(p => p.members.some(m => SIM.atWar(S, k, m))) || mine.some(p => p.members.some(m => SIM.atWar(S, b, m)))) continue;
        const rk = n.rel[b] ?? 0, rb = x.rel[k] ?? 0;
        if (rk < 0 || rb < 0) continue;
        const shared = T >= 0 && (SIM.atWar(S, b, T) || (x.rel[T] ?? 0) < -10 || S.nations[T].rel[b] != null);
        const score = Math.min(rk, rb) + (shared ? 40 : 0) + 15 * Math.min(1, power(S, b) / pk);
        if (score >= 45 && score > bs) { bs = score; best = b; }
      }
      if (best >= 0) formAlliance(S, k, best);
    }
  }
  function power(S, k) { const n = S.nations[k]; return n.troops * (0.6 + n.tech / 100) * (1 + Math.min(1.2, (n.tanks * 15 + n.aircraft * 60) / Math.max(1000, n.troops))); }
  function allyPower(S, t, exclude) { let s = 0; for (const p of S.pacts) if (p.members.includes(t)) for (const m of p.members) if (m !== t && m !== exclude) s += power(S, m) * 0.5; return s; }
  SIM.power = power;

  // 併合地域の独立（元の国家が消滅し、不安定な状態が続くと独立運動が起こる）
  function revolts(S, changed) {
    const r = S.r, N = r.ctrl.length;
    const cand = new Map();
    for (let i = 0; i < N; i++) {
      const o = r.origin[i];
      if (o < 0 || r.owner[i] === o || r.ctrl[i] !== r.owner[i]) { r.lowStab[i] = 0; continue; }
      r.lowStab[i] = r.stab[i] < 22 ? r.lowStab[i] + 30 : 0;
      if (r.lowStab[i] >= 120 && !S.nations[o].alive) { let l = cand.get(o); if (!l) cand.set(o, (l = [])); l.push(i); }
    }
    for (const [o, list] of cand) {
      if (rnd(S) > 0.15) continue;
      const n = S.nations[o];
      const from = r.owner[list[0]];
      for (const i of list) { r.owner[i] = r.ctrl[i] = o; r.integ[i] = 1; r.stab[i] = 55; r.lowStab[i] = 0; changed.add(i); }
      n.alive = true; n.troops = n.pop * 0.003 + 1000; n.exhaustion = 0; n.treasury = 0; n.debt = 0;
      n.capital = list[0]; n.rel[from] = -60; S.nations[from].rel[o] = -60;
      log(S, 'independence', `${n.name} が ${S.nations[from].name} から独立`, { n: n.id });
    }
  }

  // ---------------- 履歴 ----------------
  function snapshot(S, full) {
    const r = S.r;
    const last = S._lastSnap;
    const diff = [];
    for (let i = 0; i < r.ctrl.length; i++) if (full || !last || last.ctrl[i] !== r.ctrl[i] || last.owner[i] !== r.owner[i]) diff.push([i, r.ctrl[i], r.owner[i]]);
    S.snaps.push({ day: S.day, date: date(S), full: !!full, diff });
    S._lastSnap = { ctrl: r.ctrl.slice(), owner: r.owner.slice() };
  }
  SIM.stateAt = function (S, day) {
    const N = S.r.ctrl.length, ctrl = new Int16Array(N), owner = new Int16Array(N);
    for (const s of S.snaps) { if (s.day > day) break; for (const [i, c, o] of s.diff) { ctrl[i] = c; owner[i] = o; } }
    return { ctrl, owner };
  };
  function ranking(S) {
    const alive = S.nations.map((n, k) => [k, n]).filter(([, n]) => n.alive);
    const top = (f) => alive.slice().sort((a, b) => f(b[1]) - f(a[1])).slice(0, 10).map(([k, n]) => [k, Math.round(f(n))]);
    let kia = 0; for (const w of S.wars) for (const st of Object.values(w.stats)) kia += st.kia;
    S.ranks.push({ day: S.day, date: date(S), gdp: top(n => n.gdp / 1e9), pop: top(n => n.pop / 1e6), area: top(n => n.area / 1000), worldGdp: alive.reduce((s, [, n]) => s + n.gdp, 0), worldPop: alive.reduce((s, [, n]) => s + n.pop, 0), kia: Math.round(kia), nations: alive.length, player: S.player >= 0 ? { gdp: S.nations[S.player].gdp, pop: S.nations[S.player].pop, area: S.nations[S.player].area } : null });
  }

  // ---------------- 外交操作 ----------------
  SIM.improveRelations = function (S, a, b) {
    const n = S.nations[a], cost = n.gdp * 0.0005;
    if (n.treasury < cost || SIM.atWar(S, a, b)) return false;
    n.treasury -= cost; n.rel[b] = clamp((n.rel[b] ?? 0) + 8, -100, 100); S.nations[b].rel[a] = clamp((S.nations[b].rel[a] ?? 0) + 8, -100, 100);
    return true;
  };
  SIM.proposeAlliance = function (S, a, b) {
    if (SIM.allied(S, a, b) || SIM.atWar(S, a, b)) return false;
    if ((S.nations[b].rel[a] ?? 0) < 50) return false;
    S.pacts.push({ id: `P${S.day}-${a}-${b}`, name: `${S.nations[a].name}・${S.nations[b].name}同盟`, members: [a, b], kind: 'game', since: date(S) });
    log(S, 'alliance', `${S.nations[a].name} と ${S.nations[b].name} が同盟を締結`);
    return true;
  };
  SIM.leaveAlliance = function (S, a, pactId) {
    const p = S.pacts.find(x => x.id === pactId); if (!p) return false;
    p.members = p.members.filter(x => x !== a);
    log(S, 'alliance-end', `${S.nations[a].name} が ${p.name} から離脱`);
    return true;
  };
  SIM.requestAllies = function (S, warId, n) {
    const w = S.wars.find(x => x.id === warId); if (!w || w.end) return [];
    const side = SIM.sideOf(w, n), other = side === 'A' ? 'D' : 'A', joined = [];
    for (const p of S.pacts) if (p.members.includes(n)) for (const m of p.members) {
      if (m === n || w.A.includes(m) || w.D.includes(m) || !S.nations[m].alive) continue;
      if (w[other].some(e => SIM.allied(S, m, e))) continue;
      if ((S.nations[m].rel[n] ?? 0) >= 40) { SIM.joinWar(S, w.id, m, side); joined.push(m); }
    }
    return joined;
  };

  // 緊急動員: 国庫を使って兵力を補充（参戦中の戦争の投入兵力に加算）
  SIM.mobilize = function (S, n, men, free = false) {
    const x = S.nations[n];
    const cost = men * Math.max(8000, x.gdp / Math.max(1, x.pop) * 1.6) * 0.5;
    men = Math.min(men, Math.max(0, x.pop * 0.08 - x.troops));
    if (men <= 0 || (!free && x.treasury < cost)) return 0;
    if (!free) x.treasury -= cost;
    x.troops += men; x.ledger.recruited += men;
    const wars = S.wars.filter(w => !w.end && (w.A.includes(n) || w.D.includes(n)));
    for (const w of wars) w.stats[n].committed += men / wars.length;
    x.stability -= 2;
    return men;
  };

  // ---------------- セーブ ----------------
  SIM.serialize = function (S) {
    const r = {};
    for (const k in S.r) r[k] = Array.from(S.r[k]);
    const { _lastSnap, ...rest } = S;
    return JSON.stringify({ ...rest, r, _lastSnap: _lastSnap ? { ctrl: Array.from(_lastSnap.ctrl), owner: Array.from(_lastSnap.owner) } : null });
  };
  SIM.deserialize = function (json) {
    const o = typeof json === 'string' ? JSON.parse(json) : json;
    const T = { owner: Int16Array, ctrl: Int16Array, origin: Int16Array, occ: Float32Array, occBy: Int16Array, stab: Float32Array, dmg: Float32Array, gdp: Float64Array, pop: Float64Array, infra: Float32Array, ind: Float32Array, held: Int32Array, battle: Uint8Array, integ: Float32Array, lowStab: Int32Array };
    for (const k in T) o.r[k] = T[k].from(o.r[k] || []);
    if (o._lastSnap) o._lastSnap = { ctrl: Int16Array.from(o._lastSnap.ctrl), owner: Int16Array.from(o._lastSnap.owner) };
    return o;
  };

  // 兵力の帳簿検証（テスト用）
  SIM.audit = function (S) {
    const issues = [];
    for (const n of S.nations) {
      const L = n.ledger, expect = L.start + L.recruited - L.lost - L.demob;
      if (Math.abs(expect - n.troops) > Math.max(1, n.troops * 1e-6)) issues.push(`${n.id}: troops ${n.troops} != ledger ${expect}`);
      if (n.troops < 0) issues.push(`${n.id}: negative troops`);
    }
    for (const w of S.wars) for (const [k, st] of Object.entries(w.stats)) {
      const rem = st.committed - st.kia - st.wia - st.pow;
      if (rem < -1) issues.push(`war ${w.id} ${S.nations[k].id}: losses exceed committed`);
      if (Math.abs(Math.max(0, rem) - (st.remaining ?? Math.max(0, rem))) > 1) issues.push(`war ${w.id} ${S.nations[k].id}: remaining mismatch`);
    }
    return issues;
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = SIM; else root.SIM = SIM;
})(typeof self !== 'undefined' ? self : this);
