// ゲームロジックの自動テスト（node scripts/test-sim.mjs）
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const SIM = require('../public/js/sim.js');
const R = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const data = { version: R('public/data/countries.json').version, countries: R('public/data/countries.json').countries, regions: R('public/data/regions.json').regions, pacts: R('public/data/pacts.json') };
SIM.setGeo(data.regions);
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m); } else { fail++; console.log('  ✗', m); } };
const idx = (S, id) => S.facIds.indexOf(id);
const run = (S, d) => { for (let i = 0; i < d; i++) SIM.step(S); };
const ctrlCount = (S, n) => S.r.ctrl.reduce((s, c) => s + (c === n), 0);
const ownCount = (S, n) => S.r.owner.reduce((s, c) => s + (c === n), 0);

console.log('1. 小国・島国・内陸国・都市国家で開始できる');
for (const id of ['USA', 'CHN', 'TUV', 'VAT', 'MCO', 'SGP', 'NRU', 'BOL', 'MNG', 'LSO', 'ISL', 'FJI', 'TWN', 'KOS', 'PSX']) {
  const S = SIM.init(data, { player: id, aiAggression: 0 });
  const k = idx(S, id);
  run(S, 30);
  ok(k >= 0 && S.nations[k].alive && S.nations[k].gdp > 0 && ownCount(S, k) > 0, `${id} ${data.countries[id].name}: 地域${ownCount(S, k)} GDP ${(S.nations[k].gdp / 1e9).toFixed(2)}B 30日進行OK`);
}
const un = JSON.parse(fs.readFileSync('raw/countries.json', 'utf8')).filter(c => c.unMember).map(c => c.cca3);
const covered = un.filter(x => Object.values(data.countries).some(c => c.iso3 === x || c.id === x));
ok(covered.length === un.length, `国連加盟国 ${covered.length}/${un.length} がプレイ可能`);

console.log('2. 実在統計の反映');
{
  const jp = data.countries.JPN.stats, us = data.countries.USA.stats;
  ok(jp.gdp.k === 'actual' && jp.gdp.y >= 2023 && jp.gdp.v > 3e12 && jp.gdp.v < 6e12, `日本GDP ${jp.gdp.v} (${jp.gdp.y}, ${jp.gdp.s})`);
  ok(us.pop.k === 'actual' && us.pop.v > 3.2e8, `米国人口 ${us.pop.v} (${us.pop.y})`);
  const S = SIM.init(data, { aiAggression: 0 });
  const k = idx(S, 'JPN');
  ok(Math.abs(S.nations[k].gdpPotential - jp.gdp.v) / jp.gdp.v < 0.01, `地域GDP合計=国家GDP (${(S.nations[k].gdpPotential / 1e9).toFixed(0)}B)`);
  const wp = S.nations.reduce((s, n) => s + n.pop, 0);
  ok(wp > 7.5e9 && wp < 8.6e9, `世界人口の合計 ${(wp / 1e9).toFixed(2)}十億（重複計上なし）`);
}

console.log('3. 戦況に応じた支配権の変化・逆転・複数戦争');
{
  const S = SIM.init(data, { player: 'RUS', aiAggression: 0 });
  const ru = idx(S, 'RUS'), mn = idx(S, 'MNG'), kz = idx(S, 'KAZ');
  // ロシア対モンゴル（大きな戦力差）
  const w = SIM.declareWar(S, ru, mn);
  ok(ctrlCount(S, mn) === ownCount(S, mn), '宣戦布告直後は支配地域が変わらない（国全体の色は変わらない）');
  run(S, 100);
  const lost40 = ownCount(S, mn) - ctrlCount(S, mn);
  ok(lost40 > 0 && ctrlCount(S, mn) > 0, `100日後: モンゴルの喪失 ${lost40}/${ownCount(S, mn)} 地域（段階的に変化）`);
  ok(ownCount(S, ru) === S.r.owner.filter((o, i) => o === ru).length && S.r.owner.every((o, i) => o === SIM.stateAt(S, 0).owner[i]), '戦争中は法的な領有国が変わらない（実効支配のみ変化）');
  // 逆転: ロシアの兵力を大きく削り、モンゴルを強化
  // 同盟国（中国）の参戦で戦況を逆転させる
  const cn = idx(S, 'CHN');
  SIM.joinWar(S, w.id, cn, 'D');
  const occBefore = ownCount(S, mn) - ctrlCount(S, mn);
  const emaBefore = w.ema, aBefore = w.occ.A.occCount, dBefore = w.occ.D.occCount;
  run(S, 150);
  ok(w.ema < emaBefore && w.occ.D.occCount > dBefore, `同盟国の参戦で戦況が変化（優勢度 ${(emaBefore * 100).toFixed(0)}→${(w.ema * 100).toFixed(0)}、防衛側の占領地 ${dBefore}→${w.occ.D.occCount}、攻撃側 ${aBefore}→${w.occ.A.occCount}）`);
  console.log('    戦争状態:', w.end ? '終結 ' + JSON.stringify(w.result) : '継続中', '降伏進捗', JSON.stringify(w.surrender));
  const occAfter = ownCount(S, mn) - ctrlCount(S, mn);
  // 劣勢側への大規模増援で前線が押し戻される
  SIM.mobilize(S, mn, S.nations[mn].pop * 0.07, true); S.nations[mn].tech += 40;
  SIM.mobilize(S, cn, 3e6, true);
  const occMid = ownCount(S, mn) - ctrlCount(S, mn);
  run(S, 200);
  const occEnd = ownCount(S, mn) - ctrlCount(S, mn);
  ok(occEnd < occMid || w.end, `劣勢から優勢に転じると戦線が戻る（モンゴルの被占領地 ${occMid} → ${occEnd}${w.end ? '、' + w.result.reason : ''}）`);
  ok(S.events.some(e => e.type === 'retake'), '奪還イベントが記録される');
  // 複数戦争の同時処理
  const w2 = SIM.declareWar(S, kz, idx(S, 'UZB'));
  const w3 = SIM.declareWar(S, idx(S, 'IND'), idx(S, 'PAK'));
  run(S, 30);
  for (const x of S.wars) console.log('    ', x.name, x.end ? '終結 ' + x.result.reason : '継続中');
  ok(S.wars.filter(x => x.hist.length >= 30).length >= 3 && w2.hist.length >= 30 && w3.hist.length >= 30, `同時進行した戦争 ${S.wars.filter(x => x.hist.length >= 30).length} 件`);
  ok(S.r.battle.some(b => b), '戦闘中の地域がある');
  const issues = SIM.audit(S);
  ok(issues.length === 0, `戦死者数と残存兵力の整合 ${issues.slice(0, 3).join('; ')}`);
  const st = w.stats[ru];
  ok(Math.abs(st.remaining - Math.max(0, st.committed - st.kia - st.wia - st.pow)) < 1, `残存=投入−(戦死+負傷+捕虜) (${Math.round(st.committed)}−${Math.round(st.kia + st.wia + st.pow)}=${Math.round(st.remaining)})`);
  const periodSum = w.hist.reduce((s, h) => s + h[7], 0), cum = w.A.reduce((s, n) => s + w.stats[n].kia + w.stats[n].wia + w.stats[n].pow, 0);
  ok(Math.abs(periodSum - cum) <= w.hist.length, `累計損害(${Math.round(cum)})=期間別損害の合計(${periodSum})（二重計上なし）`);
}

console.log('4. 講和による正式な国境変更と経済への反映');
{
  const S = SIM.init(data, { player: 'CHN', aiAggression: 0 });
  const cn = idx(S, 'CHN'), np = idx(S, 'NPL');
  const legalBefore = S.nations[cn].legalPop, npLegal = S.nations[np].legalPop;
  const w = SIM.declareWar(S, cn, np);
  for (let d = 0; d < 300 && !w.end; d++) { SIM.step(S); if (S.r.ctrl.some((c, i) => c === cn && S.r.owner[i] === np) && d > 60) break; }
  const occ = [];
  for (let i = 0; i < S.r.ctrl.length; i++) if (S.r.owner[i] === np && S.r.ctrl[i] === cn || S.r.origin[i] === np && S.r.owner[i] === cn) occ.push(i);
    const ended = w.end != null;
  if (!ended) SIM.peace(S, w.id, 'A', 'annex');
  ok(occ.length > 0, `中国がネパールの ${occ.length} 地域を占領 (${ended ? '降伏により終結' : '講和'})`);
  ok(occ.every(i => S.r.owner[i] === cn), '講和後は占領地の領有国が変更される');
  ok(S.nations[cn].legalPop > legalBefore && S.nations[np].legalPop < npLegal, `領土変更が人口に反映 (ネパール法的人口 ${(npLegal/1e6).toFixed(1)}M → ${(S.nations[np].legalPop/1e6).toFixed(1)}M)`);
  const worldPop = S.nations.reduce((s, n) => s + n.pop, 0), worldLegal = S.nations.reduce((s, n) => s + n.legalPop, 0);
  ok(Math.abs(worldPop - worldLegal) / worldPop < 1e-6, '併合前後で人口が重複計上されない');
  const i0 = occ[0];
  ok(i0 == null || SIM.efficiency(S, i0) < 0.6, `併合直後の地域経済効率は低い (${i0 != null ? SIM.efficiency(S, i0).toFixed(2) : '-'})`);
  const e0 = i0 != null ? SIM.efficiency(S, i0) : 0;
  run(S, 400);
  ok(i0 == null || SIM.efficiency(S, i0) > e0, `時間経過で効率が回復 (${i0 != null ? SIM.efficiency(S, i0).toFixed(2) : '-'})`);
  // 次の戦争は変更後の国境で行う
  const w2 = SIM.declareWar(S, np, cn);
  ok(S.r.owner.filter(o => o === np).length < ownCount(SIM.init(data, { aiAggression: 0 }), np), '次の戦争は変更後の国境線を使用');
  // 白紙講和で実効支配が元に戻る
  run(S, 30);
  SIM.peace(S, w2.id, null, 'white');
  ok(S.r.ctrl.every((c, i) => !(S.r.owner[i] === np || S.r.owner[i] === cn) || c === S.r.owner[i]), '白紙講和で占領地が返還される');
}

console.log('5. 島国・飛び地の戦争');
{
  const S = SIM.init(data, { player: 'JPN', aiAggression: 0 });
  const jp = idx(S, 'JPN'), nz = idx(S, 'NZL'), fj = idx(S, 'FJI');
  S.pacts = S.pacts.filter(p => !p.members.includes(nz));
  const w = SIM.declareWar(S, jp, fj);
  run(S, 120);
  ok(S.events.some(e => e.type === 'capture' && e.war === w.id), `日本→フィジー（海を隔てた戦争）で占領が発生 (${S.events.filter(e => e.type === 'capture' && e.war === w.id).length}地域, ${w.end ? '終結: ' + w.result.reason : '継続中'})`);
  const w2 = SIM.declareWar(S, idx(S, 'BOL'), idx(S, 'PRY'));
  run(S, 240);
  ok(S.events.some(e => e.type === 'capture' && e.war === w2.id), '内陸国同士（ボリビア対パラグアイ）でも戦線が動く');
}

console.log('6. 同盟国の参戦');
{
  const S = SIM.init(data, { player: 'RUS', aiAggression: 0 });
  const w = SIM.declareWar(S, idx(S, 'RUS'), idx(S, 'EST'));
  ok(w.D.length > 10, `NATO加盟国が防衛側で参戦 (${w.D.length}か国)`);
}

console.log('7. セーブ・ロード');
{
  const S = SIM.init(data, { player: 'DEU', aiAggression: 1 });
  SIM.declareWar(S, idx(S, 'DEU'), idx(S, 'CHE'));
  run(S, 50);
  const js = SIM.serialize(S);
  const T = SIM.deserialize(js);
  ok(T.r.ctrl.every((c, i) => c === S.r.ctrl[i]) && T.r.owner.every((c, i) => c === S.r.owner[i]) && T.wars.length === S.wars.length && T.day === S.day, `ロード後に領土・戦況が一致（セーブ ${(js.length / 1e6).toFixed(1)}MB）`);
  run(S, 20); run(T, 20);
  ok(T.r.ctrl.every((c, i) => c === S.r.ctrl[i]) && Math.abs(T.nations[0].gdp - S.nations[0].gdp) < 1, 'ロード後の進行も同一（乱数状態も保存）');
}

console.log('8. AI世界の長期安定性（3年）と小国の成長');
{
  const S = SIM.init(data, { player: 'TUV', aiAggression: 1 });
  const k = idx(S, 'TUV');
  S.nations[k].investPct = 6; S.nations[k].invest = { econ: 0.6, tech: 0.3, infra: 0.1 };
  const g0 = S.nations[k].gdp;
  const t0 = Date.now();
  run(S, 365 * 3);
  const ms = (Date.now() - t0) / (365 * 3);
  ok(S.nations[k].gdp > g0 * 1.12, `ツバル: 投資重視で3年GDP ${(S.nations[k].gdp / g0 * 100 - 100).toFixed(1)}% 成長`);
  ok(SIM.audit(S).length === 0, `3年後も兵力帳簿が整合（戦争 ${S.wars.length} 件）`);
  ok(ms < 30, `1日あたり処理時間 ${ms.toFixed(1)}ms`);
  ok(S.nations.every(n => Number.isFinite(n.gdp) && Number.isFinite(n.troops)), '数値が発散しない');
}
console.log(`\n結果: ${pass} 件成功 / ${fail} 件失敗`);
process.exit(fail ? 1 : 0);
