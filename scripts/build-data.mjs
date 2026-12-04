// raw/ と work/ のデータからゲーム用データ(public/data/*.json)を生成する。
// 使い方: python3 scripts/build_regions.py && (mapshaper手順: scripts/build-all.sh 参照) && node scripts/build-data.mjs
// 値の種類(kind): actual=公表実績値, forecast=予測値, derived=実績値からの算出値, estimate=ゲーム用推定値(実在データではない), game=ゲーム内パラメーター
import fs from 'node:fs';
import * as topojson from 'topojson-client';

const R = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const W = (p, o) => fs.writeFileSync(p, JSON.stringify(o));
const BUILD_DATE = new Date().toISOString().slice(0, 10);
const manifest = R('raw/manifest.json');

const topo = R('public/data/regions.topo.json');
const obj = topo.objects[Object.keys(topo.objects)[0]];
const geoms = obj.geometries;
const a0 = Object.fromEntries(R('raw/ne/admin0.geojson').features.map(f => [f.properties.ADM0_A3, f.properties]));
const mled = R('raw/countries.json');
const mledBy3 = Object.fromEntries(mled.map(c => [c.cca3, c]));
const places = R('raw/ne/places.geojson').features.map(f => f.properties);

// ---------- 統計値の読み込み ----------
const series = {}; // key -> iso3 -> [{year,value}]
const seriesMeta = {};
for (const dir of ['wb', 'imf']) {
  if (!fs.existsSync(`raw/${dir}`)) continue;
  for (const fn of fs.readdirSync(`raw/${dir}`)) {
    const d = R(`raw/${dir}/${fn}`);
    // IMF は World Bank より優先度を下げる（WBに無い場合のみ使う）が、予測値は別扱い
    const key = dir === 'imf' ? d.key + '@imf' : d.key;
    seriesMeta[key] = { source: d.source, code: d.code, label: d.label, unit: d.unit, url: d.url };
    for (const r of d.rows) (series[key] ??= {})[r.iso3] ??= [], series[key][r.iso3].push(r);
  }
}
const CUR_YEAR = new Date().getFullYear();
function latest(key, iso3, { maxYear = CUR_YEAR - 1 } = {}) {
  const rows = (series[key]?.[iso3] || []).filter(r => r.year <= maxYear && Number.isFinite(r.value)).sort((a, b) => b.year - a.year);
  return rows[0];
}
const energy = {}; // iso3 -> latest row with values
{
  const lines = fs.readFileSync('raw/owid/energy.csv', 'utf8').trim().split(/\r?\n/);
  const head = lines[0].split(',');
  const idx = Object.fromEntries(head.map((h, i) => [h, i]));
  const cols = ['oil_production', 'gas_production', 'coal_production', 'electricity_generation', 'primary_energy_consumption', 'low_carbon_consumption'];
  for (const l of lines.slice(1)) {
    const c = l.split(',');
    const iso = c[idx.iso_code]; if (!/^[A-Z]{3}$/.test(iso)) continue;
    const y = +c[idx.year];
    for (const k of cols) {
      const v = c[idx[k]]; if (v === '' || v == null) continue;
      const e = (energy[iso] ??= {});
      if (!e[k] || e[k].year < y) e[k] = { value: +v, year: y };
    }
  }
}

// ---------- 勢力（プレイ可能な国家・地域） ----------
const ISO_FIX = { KOS: 'XKX', SDS: 'SSD', PSX: 'PSE', SAH: 'ESH' };
const factionIds = [...new Set(geoms.map(g => g.properties.fac).filter(Boolean))].sort();
const isoOf = id => ISO_FIX[id] || (a0[id]?.ISO_A3_EH && a0[id].ISO_A3_EH !== '-99' ? a0[id].ISO_A3_EH : id);

const INCOME = { '1. High income: OECD': 1, '2. High income: nonOECD': 2, '3. Upper middle income': 3, '4. Lower middle income': 4, '5. Low income': 5 };
// 所得階層別の代表値（欠損補完に使うゲーム用推定値。実在データとして扱わない）
const EST = {
  growth: [0, 1.8, 2.8, 3.2, 4.5, 4.5], unemployment: [0, 5.5, 5, 7, 6.5, 6], debtPct: [0, 80, 40, 55, 55, 50],
  revenuePct: [0, 37, 30, 25, 18, 14], expensePct: [0, 40, 31, 28, 21, 17], tradePct: [0, 30, 45, 25, 22, 20], reservesPct: [0, 15, 30, 20, 15, 12],
  agriPct: [0, 1.5, 2, 7, 16, 26], indPct: [0, 24, 40, 32, 27, 22], milexPct: [0, 1.9, 2.5, 1.8, 1.7, 1.6],
  popGrowth: [0, 0.4, 1.5, 0.6, 1.5, 2.6], birthRate: [0, 9, 14, 13, 22, 33], deathRate: [0, 10, 5, 8, 7, 8],
  lifeExp: [0, 81, 77, 74, 69, 63], urban: [0, 80, 85, 66, 45, 35], tertiary: [0, 75, 50, 50, 25, 10], laborPct: [0, 50, 55, 48, 42, 42],
};
const LABELS = {
  gdp: ['名目GDP', 'US$'], growth: ['実質GDP成長率', '%'], gdpPpp: ['購買力平価GDP', '国際$'], gdpPc: ['一人当たりGDP', 'US$'], inflation: ['インフレ率', '%'],
  unemployment: ['失業率', '%'], debtPct: ['政府債務(GDP比)', '%'], revenuePct: ['歳入(GDP比)', '%'], expensePct: ['歳出(GDP比)', '%'], exports: ['輸出額', 'US$'], imports: ['輸入額', 'US$'],
  reserves: ['外貨準備高', 'US$'], agriPct: ['農業(GDP比)', '%'], indPct: ['工業(GDP比)', '%'], manufPct: ['製造業(GDP比)', '%'], servPct: ['サービス業(GDP比)', '%'],
  pop: ['総人口', '人'], labor: ['労働人口', '人'], popGrowth: ['人口増加率', '%'], birthRate: ['出生率', '‰'], deathRate: ['死亡率', '‰'], lifeExp: ['平均寿命', '年'],
  urban: ['都市化率', '%'], tertiary: ['高等教育就学率', '%'], area: ['国土面積', 'km²'], milex: ['軍事予算', 'US$'], milexPct: ['国防費(GDP比)', '%'], armedForces: ['軍関係人員', '人'],
  oil: ['石油生産', 'TWh'], gas: ['天然ガス生産', 'TWh'], coal: ['石炭生産', 'TWh'], electricity: ['発電量', 'TWh'], energySelf: ['エネルギー自給率', '%'],
  ironOre: ['鉄鉱石(ゲーム資源量)', 'pt'], agriOutput: ['農産物生産額', 'US$'], industryOutput: ['工業生産額', 'US$'], manufOutput: ['製造業規模', 'US$'],
  militaryPower: ['軍事力評価', 'pt'], tanks: ['戦車等(ゲーム内)', '両'], aircraft: ['航空機(ゲーム内)', '機'], ships: ['艦艇(ゲーム内)', '隻'], tech: ['軍事技術水準(ゲーム内)', '/100'],
  revenue: ['国家歳入', 'US$'], expense: ['国家歳出', 'US$'], debt: ['国家債務', 'US$'],
};
const SRC_NE = 'Natural Earth Admin 0 (POP_EST/GDP_MD; 出典はWorld Bank等)';
function stat(v, kind, year, src, note) { return { v: Number.isFinite(v) ? +(+v).toPrecision(6) : null, k: kind, y: year ?? null, s: src ?? null, n: note ?? null }; }

const NAME_FIX = { TWN: '台湾' };
const countries = {};
for (const id of factionIds) {
  const p = a0[id] || {};
  const iso = isoOf(id);
  const m = mledBy3[iso] || mledBy3[id];
  const inc = INCOME[p.INCOME_GRP] || 4;
  const S = {};
  const fromSeries = (key, scale = 1) => {
    const r = latest(key, iso);
    if (r) return stat(r.value * scale, 'actual', r.year, seriesMeta[key].source + ' ' + seriesMeta[key].code);
    const ri = latest(key + '@imf', iso, { maxYear: CUR_YEAR - 1 });
    if (ri) return stat(ri.value * scale, 'actual', ri.year, seriesMeta[key + '@imf'].source + ' ' + seriesMeta[key + '@imf'].code);
    return null;
  };
  const est = (key, v, note) => stat(v, 'estimate', null, 'ゲーム用推定値', note);
  const incNote = `欠損のため所得階層(${p.INCOME_GRP || '不明'})別の代表値を使用`;

  S.pop = fromSeries('pop') || (p.POP_EST ? stat(p.POP_EST, 'actual', p.POP_YEAR, SRC_NE) : m?.population ? stat(m.population, 'actual', null, 'mledoze/countries') : est('pop', 1000, '不明'));
  S.gdp = fromSeries('gdp') || (p.GDP_MD ? stat(p.GDP_MD * 1e6, 'actual', p.GDP_YEAR, SRC_NE) : est('gdp', S.pop.v * 5000, '一人当たり5,000ドルと仮定'));
  S.gdpPc = fromSeries('gdpPc') || stat(S.gdp.v / S.pop.v, 'derived', S.gdp.y, '名目GDP÷総人口');
  // 成長率: 実質成長率が無ければ、名目ドル建てGDPの過去5年平均変化率を参考に推定
  S.growth = fromSeries('growth');
  if (!S.growth) {
    const rows = (series.gdp?.[iso] || []).filter(r => r.year <= CUR_YEAR - 1).sort((a, b) => a.year - b.year);
    const last = rows.at(-1), base = rows.find(r => r.year === (last?.year ?? 0) - 5);
    S.growth = last && base && base.value > 0
      ? est('growth', Math.max(-3, Math.min(8, (Math.pow(last.value / base.value, 1 / 5) - 1) * 100 * 0.5 + EST.growth[inc] * 0.5)), `実質成長率未取得。名目ドル建てGDPの${base.year}-${last.year}年平均変化率と所得階層代表値の平均`)
      : est('growth', EST.growth[inc], incNote);
  }
  S.inflation = fromSeries('inflation') || est('inflation', 4, '欠損のため4%と仮定');
  S.gdpPpp = fromSeries('gdpPpp') || est('gdpPpp', S.gdp.v * [0, 1, 1.3, 1.9, 2.8, 3.0][inc], '名目GDP×所得階層別の購買力補正係数');
  for (const k of ['unemployment', 'debtPct', 'revenuePct', 'expensePct', 'agriPct', 'indPct', 'popGrowth', 'birthRate', 'deathRate', 'lifeExp', 'urban', 'tertiary', 'milexPct'])
    S[k] = fromSeries(k) || est(k, EST[k][inc], incNote);
  S.manufPct = fromSeries('manufPct') || est('manufPct', S.indPct.v * 0.55, '工業比率×0.55');
  S.servPct = fromSeries('servPct') || stat(Math.max(10, 100 - S.agriPct.v - S.indPct.v), S.agriPct.k === 'actual' && S.indPct.k === 'actual' ? 'derived' : 'estimate', null, '100−農業−工業');
  S.exports = fromSeries('exports') || est('exports', S.gdp.v * EST.tradePct[inc] / 100, incNote);
  S.imports = fromSeries('imports') || est('imports', S.gdp.v * EST.tradePct[inc] / 100, incNote);
  S.reserves = fromSeries('reserves') || est('reserves', S.gdp.v * EST.reservesPct[inc] / 100, incNote);
  S.labor = fromSeries('labor') || est('labor', S.pop.v * EST.laborPct[inc] / 100, incNote);
  S.area = fromSeries('area') || (m?.area > 0 ? stat(m.area, 'actual', null, 'mledoze/countries (ODbL)') : null);
  S.milex = fromSeries('milex') || est('milex', S.gdp.v * S.milexPct.v / 100, S.milexPct.k === 'actual' ? '国防費GDP比×名目GDP' : 'SIPRIデータ未取得。名目GDP×推定国防費比率');
  S.armedForces = fromSeries('armedForces') || est('armedForces', Math.max(500, Math.min(S.pop.v * [0, 0.004, 0.008, 0.005, 0.0035, 0.003][inc], S.milex.v * 0.55 / Math.max(15000, S.gdpPc.v * 2))), '軍事予算と人口からの推定');
  const derivedKind = (...xs) => xs.every(x => x.k === 'actual' || x.k === 'derived') ? 'derived' : 'estimate';
  S.revenue = stat(S.gdp.v * S.revenuePct.v / 100, derivedKind(S.gdp, S.revenuePct), null, '名目GDP×歳入GDP比');
  S.expense = stat(S.gdp.v * S.expensePct.v / 100, derivedKind(S.gdp, S.expensePct), null, '名目GDP×歳出GDP比');
  S.debt = stat(S.gdp.v * S.debtPct.v / 100, derivedKind(S.gdp, S.debtPct), null, '名目GDP×債務GDP比');
  // 資源・エネルギー（OWID energy-data: Energy Institute / Ember / EIA, CC BY 4.0）
  const e = energy[iso] || {};
  const owid = (k, label) => e[k] ? stat(e[k].value, 'actual', e[k].year, 'Our World in Data energy-data ' + k) : null;
  S.oil = owid('oil_production') || est('oil', 0, 'データなし（生産なしとみなす）');
  S.gas = owid('gas_production') || est('gas', 0, 'データなし（生産なしとみなす）');
  S.coal = owid('coal_production') || est('coal', 0, 'データなし（生産なしとみなす）');
  S.electricity = owid('electricity_generation') || est('electricity', S.pop.v * [0, 8, 9, 3.5, 1, 0.2][inc] / 1000, '人口×所得階層別の一人当たり発電量(MWh)');
  if (e.primary_energy_consumption?.value > 0) {
    const prod = (e.oil_production?.value || 0) + (e.gas_production?.value || 0) + (e.coal_production?.value || 0) + (e.low_carbon_consumption?.value || 0);
    S.energySelf = stat(Math.min(999, prod / e.primary_energy_consumption.value * 100), 'derived', e.primary_energy_consumption.year, '(石油+ガス+石炭生産+低炭素エネルギー)÷一次エネルギー消費 (OWID)');
  } else S.energySelf = est('energySelf', S.oil.v + S.gas.v + S.coal.v > 0 ? 100 : 30, 'データなし');
  S.agriOutput = stat(S.gdp.v * S.agriPct.v / 100, derivedKind(S.gdp, S.agriPct), null, '名目GDP×農業比率');
  S.industryOutput = stat(S.gdp.v * S.indPct.v / 100, derivedKind(S.gdp, S.indPct), null, '名目GDP×工業比率');
  S.manufOutput = stat(S.gdp.v * S.manufPct.v / 100, derivedKind(S.gdp, S.manufPct), null, '名目GDP×製造業比率');
  // 鉄鉱石: 公開生産統計を未取得のため、国土面積に基づくゲーム用資源量
  S.ironOre = est('ironOre', Math.round(Math.sqrt(S.area?.v || 1000) / 10), '鉄鉱石の生産統計は未取得。国土面積からのゲーム用資源量');
  // ---- ゲーム内軍事パラメーター（抽象値。現実の軍事力を表すものではない）----
  const tech = Math.max(10, Math.min(95, Math.round(Math.log10(Math.max(300, S.gdpPc.v)) * 22 - 40)));
  const power = Math.sqrt(S.milex.v / 1e6) * (0.5 + tech / 100) + Math.sqrt(S.armedForces.v) * 0.6;
  S.tech = stat(tech, 'game', null, 'ゲーム内パラメーター', '一人当たりGDPから算出');
  S.militaryPower = stat(Math.round(power), 'game', null, 'ゲーム内パラメーター', '軍事予算・人員・技術水準から算出');
  S.tanks = stat(Math.round(S.milex.v / 1e6 * 0.8 * (1.3 - tech / 100)), 'game', null, 'ゲーム内パラメーター', '軍事予算から配分');
  S.aircraft = stat(Math.round(S.milex.v / 1e6 * 0.25 * (tech / 100)), 'game', null, 'ゲーム内パラメーター', '軍事予算から配分');
  S.ships = stat(Math.round(S.milex.v / 1e6 * 0.03 * (m?.landlocked ? 0.05 : 1)), 'game', null, 'ゲーム内パラメーター', '軍事予算から配分(内陸国は河川艇のみ)');

  // 首都
  const capP = places.find(q => (q.ADM0_A3 === id || q.ADM0_A3 === iso) && q.FEATURECLA === 'Admin-0 capital') || places.find(q => (q.ADM0_A3 === id || q.ADM0_A3 === iso) && q.ADM0CAP === 1);
  // 首都が Natural Earth で特定できない場合: mledoze の首都名と一致する都市 → 同名が無ければ最大都市（主要都市として表示）
  const inUnit = places.filter(q => q.ADM0_A3 === id || q.ADM0_A3 === iso).sort((a, b) => b.POP_MAX - a.POP_MAX);
  const capName = m?.capital?.[0];
  const capQ = capP || inUnit.find(q => capName && (q.NAME === capName || q.NAMEASCII === capName));
  const capital = capQ ? { name: capQ.NAME_JA || capQ.NAME, en: capQ.NAME, lat: capQ.LATITUDE, lon: capQ.LONGITUDE }
    : inUnit[0] ? { name: inUnit[0].NAME_JA || inUnit[0].NAME, en: inUnit[0].NAME, lat: inUnit[0].LATITUDE, lon: inUnit[0].LONGITUDE, note: '首都データなし。最大都市を表示' } : null;
  const iso2 = (p.ISO_A2_EH && p.ISO_A2_EH !== '-99' ? p.ISO_A2_EH : id === 'KOS' ? 'XK' : '').toLowerCase();
  countries[id] = {
    id, iso3: iso, iso2, name: NAME_FIX[id] || p.NAME_JA || m?.translations?.jpn?.common || p.NAME, en: p.NAME, formal: p.FORMAL_EN || p.NAME_LONG,
    type: p.TYPE, sovereign: p.SOVEREIGNT, unMember: !!m?.unMember, continent: p.CONTINENT, subregion: p.SUBREGION, income: p.INCOME_GRP,
    landlocked: !!m?.landlocked, borders: (m?.borders || []), capital, flag: iso2 && fs.existsSync(`raw/flags/${iso2}.svg`) ? `flags/${iso2}.svg` : null,
    mapcolor: p.MAPCOLOR9 || 1, label: p.LABEL_X != null ? [p.LABEL_X, p.LABEL_Y] : null,
    note: p.TYPE === 'Disputed' || p.TYPE === 'Indeterminate' || p.NOTE_ADM0 ? 'ゲーム上の操作可能な勢力です。政治的・法的地位についての立場を示すものではありません。' : null,
    stats: S,
  };
}

// ---------- 地域データ ----------
const N = geoms.length;
const nb = topojson.neighbors(geoms);
const arcUse = new Map();
const walk = (a, f) => Array.isArray(a) ? a.forEach(x => walk(x, f)) : f(a);
geoms.forEach((g, i) => walk(g.arcs, a => { const k = a < 0 ? ~a : a; arcUse.set(k, (arcUse.get(k) || 0) + 1); }));
const coastal = geoms.map(g => { let c = false; walk(g.arcs, a => { if (arcUse.get(a < 0 ? ~a : a) === 1) c = true; }); return c; });
const P = geoms.map(g => g.properties);
const hav = (a, b) => { const r = Math.PI / 180, dl = (b.ly - a.ly) * r, dn = (b.lx - a.lx) * r; const h = Math.sin(dl / 2) ** 2 + Math.cos(a.ly * r) * Math.cos(b.ly * r) * Math.sin(dn / 2) ** 2; return 12742 * Math.asin(Math.sqrt(h)); };
const sea = Array.from({ length: N }, () => new Set());
for (let i = 0; i < N; i++) {
  if (!coastal[i]) continue;
  const land = new Set(nb[i]);
  const cand = [];
  for (let j = 0; j < N; j++) {
    if (j === i || !coastal[j] || land.has(j)) continue;
    const d = hav(P[i], P[j]);
    if (d < 220 + 0.55 * (Math.sqrt(P[i].area) + Math.sqrt(P[j].area))) cand.push([d, j]);
  }
  cand.sort((a, b) => a[0] - b[0]).slice(0, 4).forEach(([, j]) => { sea[i].add(j); sea[j].add(i); });
}
// 人口・GDP の地域配分（国家合計を都市人口・面積ウェイトで配分した推定値）
const byUnit = {};
P.forEach((p, i) => (byUnit[p.adm0] ??= []).push(i));
const pop = new Float64Array(N), gdp = new Float64Array(N);
for (const [unit, idx] of Object.entries(byUnit)) {
  const fac = P[idx[0]].fac;
  const own = fac === unit && countries[fac];
  const unitPop = own ? countries[fac].stats.pop.v : (a0[unit]?.POP_EST || 0);
  const unitGdp = own ? countries[fac].stats.gdp.v : (a0[unit]?.GDP_MD || 0) * 1e6;
  // 面積の平方根を使い、人口希薄な広大地域に人口が過大配分されないようにする
  const A = idx.reduce((s, i) => s + Math.sqrt(P[i].area), 0) || 1, U = idx.reduce((s, i) => s + P[i].upop, 0);
  for (const i of idx) {
    const a = Math.sqrt(P[i].area) / A, u = U > 0 ? P[i].upop / U : a;
    pop[i] = unitPop * (0.2 * a + 0.8 * u);
    gdp[i] = unitGdp * (0.1 * a + 0.9 * u);
  }
}
const regions = P.map((p, i) => {
  const c = countries[p.fac];
  const urbanShare = pop[i] > 0 ? Math.min(1, p.upop / pop[i]) : 0;
  const tech = c ? c.stats.tech.v : 20;
  return {
    id: `${p.adm0}-${String(i).padStart(4, '0')}`, name: p.name, en: p.en, owner: p.fac || null, unit: p.adm0,
    area: Math.round(p.area), pop: Math.round(pop[i]), gdp: Math.round(gdp[i]),
    infra: Math.round(Math.min(100, tech * 0.7 + urbanShare * 30)), industry: Math.round(Math.min(100, tech * 0.5 + urbanShare * 50)),
    nb: nb[i], sea: [...sea[i]], coast: coastal[i] ? 1 : 0, lx: p.lx, ly: p.ly,
  };
});
// 勢力の面積は地域の合計で補完
for (const c of Object.values(countries)) {
  if (!c.stats.area) c.stats.area = stat(regions.filter(r => r.owner === c.id).reduce((s, r) => s + r.area, 0), 'derived', null, 'Natural Earth ポリゴン面積の合計');
}

// 外交: 実在する集団防衛条約（加盟国は公開情報。ゲーム開始時の同盟として使用）
const pacts = [
  { id: 'NATO', name: '北大西洋条約機構(NATO)', members: ['USA', 'CAN', 'GBR', 'FRA', 'DEU', 'ITA', 'ESP', 'PRT', 'NLD', 'BEL', 'LUX', 'DNK', 'NOR', 'ISL', 'TUR', 'GRC', 'POL', 'CZE', 'SVK', 'HUN', 'ROU', 'BGR', 'EST', 'LVA', 'LTU', 'SVN', 'HRV', 'ALB', 'MNE', 'MKD', 'FIN', 'SWE'] },
  { id: 'CSTO', name: '集団安全保障条約機構(CSTO)', members: ['RUS', 'BLR', 'KAZ', 'KGZ', 'TJK', 'ARM'] },
  { id: 'US-JPN', name: '日米安全保障条約', members: ['USA', 'JPN'] },
  { id: 'US-KOR', name: '米韓相互防衛条約', members: ['USA', 'KOR'] },
  { id: 'ANZUS', name: 'ANZUS条約', members: ['USA', 'AUS', 'NZL'] },
  { id: 'US-PHL', name: '米比相互防衛条約', members: ['USA', 'PHL'] },
  { id: 'CHN-PRK', name: '中朝友好協力相互援助条約', members: ['CHN', 'PRK'] },
].map(p => ({ ...p, members: p.members.filter(m => countries[m]), kind: 'actual', source: '各条約の公開加盟国情報' }));
// 自治領・属領は宗主国と同盟扱い
for (const c of Object.values(countries)) {
  const sov = Object.values(countries).find(x => x.en === c.sovereign && x.id !== c.id && ['Sovereign country', 'Country'].includes(x.type));
  if (sov && !['Sovereign country', 'Disputed', 'Indeterminate'].includes(c.type)) { c.overlord = sov.id; pacts.push({ id: `${sov.id}-${c.id}`, name: `${sov.name}・${c.name}`, members: [sov.id, c.id], kind: 'game', source: '宗主国と属領の関係(Natural Earth SOVEREIGNT)' }); }
}

// 主要都市
const cities = places.filter(q => q.FEATURECLA?.startsWith('Admin-0 capital') || q.POP_MAX >= 2000000 || (q.SCALERANK <= 2 && q.POP_MAX > 500000))
  .map(q => ({ n: q.NAME_JA || q.NAME, en: q.NAME, c: q.ADM0_A3, lat: +q.LATITUDE.toFixed(3), lon: +q.LONGITUDE.toFixed(3), pop: q.POP_MAX, cap: q.FEATURECLA?.startsWith('Admin-0 capital') ? 1 : 0, r: q.SCALERANK }));

fs.mkdirSync('public/data', { recursive: true });
// 国旗は1ファイルにまとめる（ファイル数削減。表示時に blob URL 化）
W('public/data/flags.json', Object.fromEntries(Object.values(countries).filter(c => c.flag).map(c => [c.id, fs.readFileSync(`raw/${c.flag}`, 'utf8')])));
const version = `${BUILD_DATE}`;
W('public/data/countries.json', { version, countries });
W('public/data/version.json', { version: version + '-' + Date.now().toString(36) });
W('public/data/regions.json', { version, regions });
W('public/data/cities.json', cities);
W('public/data/pacts.json', pacts);
W('public/data/sources.json', {
  version, builtAt: new Date().toISOString(), fetchedAt: manifest.fetchedAt, labels: LABELS, sources: manifest.sources,
  kinds: { actual: '実績値（公表統計）', forecast: '予測値', derived: '実績値からの算出値', estimate: 'ゲーム用推定値（実在データではない）', game: 'ゲーム内パラメーター（抽象値）' },
  regionNote: '地域の人口・GDPは、国全体の実績値を Natural Earth の都市人口（8割）と面積の平方根（2割）で配分したゲーム用推定値です。',
});

// ---------- 検証 ----------
const comp = new Int32Array(N).fill(-1); let nc = 0;
for (let s = 0; s < N; s++) { if (comp[s] >= 0) continue; const st = [s]; comp[s] = nc; while (st.length) { const x = st.pop(); for (const y of [...regions[x].nb, ...regions[x].sea]) if (comp[y] < 0) { comp[y] = nc; st.push(y); } } nc++; }
const un = mled.filter(c => c.unMember).map(c => c.cca3).filter(x => !Object.values(countries).some(c => c.iso3 === x || c.id === x));
const kinds = {}; for (const c of Object.values(countries)) for (const s of Object.values(c.stats)) kinds[s.k] = (kinds[s.k] || 0) + 1;
console.log({ factions: factionIds.length, regions: N, landSeaComponents: nc, unMissing: un, statKinds: kinds, cities: cities.length, unclaimed: regions.filter(r => !r.owner).length });
