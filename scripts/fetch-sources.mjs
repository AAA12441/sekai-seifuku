// 公開統計データ・地図データの取得スクリプト
// 使い方: node scripts/fetch-sources.mjs   (プロキシ環境では NODE_USE_ENV_PROXY=1 を付ける)
// 取得したデータは raw/ に保存し、raw/manifest.json に取得日時・出典・取得結果を記録する。
// ゲーム本体はこのスクリプトを実行しない（プレイ中に外部APIへアクセスしない）。
import fs from 'node:fs/promises';
import path from 'node:path';

const RAW = path.resolve('raw');
const NE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson';
const now = new Date().toISOString();
const manifest = { fetchedAt: now, sources: [] };

// World Bank WDI 指標（一次ソース: api.worldbank.org）
export const WB_INDICATORS = {
  'NY.GDP.MKTP.CD': ['gdp', '名目GDP', 'current US$'],
  'NY.GDP.MKTP.KD.ZG': ['growth', '実質GDP成長率', '%'],
  'NY.GDP.MKTP.PP.CD': ['gdpPpp', '購買力平価GDP', 'current international $'],
  'NY.GDP.PCAP.CD': ['gdpPc', '一人当たりGDP', 'current US$'],
  'FP.CPI.TOTL.ZG': ['inflation', 'インフレ率(CPI)', '%'],
  'SL.UEM.TOTL.ZS': ['unemployment', '失業率', '% of labor force (ILO推計)'],
  'GC.DOD.TOTL.GD.ZS': ['debtPct', '中央政府債務', '% of GDP'],
  'GC.REV.XGRT.GD.ZS': ['revenuePct', '歳入(補助金除く)', '% of GDP'],
  'GC.XPN.TOTL.GD.ZS': ['expensePct', '歳出', '% of GDP'],
  'NE.EXP.GNFS.CD': ['exports', '輸出額', 'current US$'],
  'NE.IMP.GNFS.CD': ['imports', '輸入額', 'current US$'],
  'FI.RES.TOTL.CD': ['reserves', '外貨準備高(金含む)', 'current US$'],
  'NV.AGR.TOTL.ZS': ['agriPct', '農林水産業', '% of GDP'],
  'NV.IND.TOTL.ZS': ['indPct', '工業(建設含む)', '% of GDP'],
  'NV.IND.MANF.ZS': ['manufPct', '製造業', '% of GDP'],
  'NV.SRV.TOTL.ZS': ['servPct', 'サービス業', '% of GDP'],
  'SP.POP.TOTL': ['pop', '総人口', '人'],
  'SL.TLF.TOTL.IN': ['labor', '労働人口', '人'],
  'SP.POP.GROW': ['popGrowth', '人口増加率', '%'],
  'SP.DYN.CBRT.IN': ['birthRate', '出生率', '人口千人当たり'],
  'SP.DYN.CDRT.IN': ['deathRate', '死亡率', '人口千人当たり'],
  'SP.DYN.LE00.IN': ['lifeExp', '平均寿命', '年'],
  'SP.URB.TOTL.IN.ZS': ['urban', '都市化率', '%'],
  'SE.TER.ENRR': ['tertiary', '高等教育就学率', '% gross'],
  'AG.SRF.TOTL.K2': ['area', '国土面積', 'km²'],
  'MS.MIL.XPND.CD': ['milex', '軍事支出(SIPRI由来)', 'current US$'],
  'MS.MIL.XPND.GD.ZS': ['milexPct', '軍事支出GDP比(SIPRI由来)', '% of GDP'],
  'MS.MIL.TOTL.P1': ['armedForces', '軍関係人員', '人'],
  'EG.IMP.CONS.ZS': ['energyImportPct', 'エネルギー純輸入', '% of energy use'],
};
// IMF WEO (DataMapper API)。最新年以降は予測値として扱う。
export const IMF_INDICATORS = {
  NGDP_RPCH: ['growth', '実質GDP成長率', '%'],
  PCPIPCH: ['inflation', 'インフレ率', '%'],
  LUR: ['unemployment', '失業率', '%'],
  GGXWDG_NGDP: ['debtPct', '一般政府総債務', '% of GDP'],
  rev: ['revenuePct', '一般政府歳入', '% of GDP'],
  exp: ['expensePct', '一般政府歳出', '% of GDP'],
};

// 一次ソースが使えない環境向けのミラー（World Bank WDI を再配布している datahub.io の公開リポジトリ）
const MIRRORS = {
  'NY.GDP.MKTP.CD': 'https://raw.githubusercontent.com/datasets/gdp/main/data/gdp.csv',
  'SP.POP.TOTL': 'https://raw.githubusercontent.com/datasets/population/main/data/population.csv',
  'FP.CPI.TOTL.ZG': 'https://raw.githubusercontent.com/datasets/inflation/main/data/inflation-consumer.csv',
};

const FILES = [
  ['ne/admin0.geojson', `${NE}/ne_10m_admin_0_countries.geojson`, 'Natural Earth 1:10m Admin 0 Countries', 'Public domain'],
  ['ne/admin1.geojson', `${NE}/ne_10m_admin_1_states_provinces.geojson`, 'Natural Earth 1:10m Admin 1 States/Provinces', 'Public domain'],
  ['ne/places.geojson', `${NE}/ne_10m_populated_places.geojson`, 'Natural Earth 1:10m Populated Places', 'Public domain'],
  ['owid/energy.csv', 'https://raw.githubusercontent.com/owid/energy-data/master/owid-energy-data.csv', 'Our World in Data energy-data (Energy Institute Statistical Review, Ember, EIA)', 'CC BY 4.0'],
  ['countries.json', 'https://raw.githubusercontent.com/mledoze/countries/master/countries.json', 'mledoze/countries (首都・国境・日本語名)', 'ODbL 1.0'],
];

async function get(url, { timeout = 120000 } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'user-agent': 'world-conquest-data-builder' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  } finally { clearTimeout(t); }
}
async function save(rel, buf) {
  const p = path.join(RAW, rel);
  await fs.mkdir(path.dirname(p), { recursive: true });
  await fs.writeFile(p, buf);
}
function record(o) { manifest.sources.push({ ...o, fetchedAt: new Date().toISOString() }); console.log(o.ok ? 'OK ' : 'NG ', o.id, o.note || ''); }

async function fetchFiles() {
  for (const [rel, url, name, license] of FILES) {
    try {
      const exists = await fs.stat(path.join(RAW, rel)).catch(() => null);
      if (!exists || process.argv.includes('--force')) await save(rel, await get(url, { timeout: 600000 }));
      record({ id: rel, name, url, license, ok: true });
    } catch (e) { record({ id: rel, name, url, license, ok: false, note: String(e) }); }
  }
}

async function fetchWorldBank() {
  for (const [code, [key, label, unit]] of Object.entries(WB_INDICATORS)) {
    const url = `https://api.worldbank.org/v2/country/all/indicator/${code}?format=json&per_page=20000&date=2010:2030`;
    try {
      const json = JSON.parse((await get(url)).toString());
      const rows = (json[1] || []).filter(r => r.value != null).map(r => ({ iso3: r.countryiso3code, year: +r.date, value: r.value }));
      if (!rows.length) throw new Error('empty');
      await save(`wb/${code}.json`, JSON.stringify({ code, key, label, unit, source: 'World Bank WDI API', url, rows }));
      record({ id: `wb/${code}`, name: `World Bank WDI ${code} ${label}`, url, license: 'CC BY 4.0', ok: true });
    } catch (e) {
      const mirror = MIRRORS[code];
      if (!mirror) { record({ id: `wb/${code}`, name: `World Bank WDI ${code} ${label}`, url, license: 'CC BY 4.0', ok: false, note: String(e) }); continue; }
      try {
        const csv = (await get(mirror)).toString().trim().split(/\r?\n/).slice(1);
        const rows = csv.map(l => { const m = l.match(/^(?:"[^"]*"|[^,]*),([A-Z0-9]{3}),(\d{4}),(.+)$/); return m && { iso3: m[1], year: +m[2], value: +m[3] }; }).filter(r => r && Number.isFinite(r.value) && r.year >= 2010);
        await save(`wb/${code}.json`, JSON.stringify({ code, key, label, unit, source: 'World Bank WDI (datahub.io mirror)', url: mirror, rows }));
        record({ id: `wb/${code}`, name: `World Bank WDI ${code} ${label}（ミラー経由）`, url: mirror, license: 'CC BY 4.0 / ODC-PDDL', ok: true, note: `一次API失敗(${e})のためミラーを使用` });
      } catch (e2) { record({ id: `wb/${code}`, name: code, url: mirror, ok: false, note: String(e2) }); }
    }
  }
}

async function fetchImf() {
  for (const [code, [key, label, unit]] of Object.entries(IMF_INDICATORS)) {
    const url = `https://www.imf.org/external/datamapper/api/v1/${code}`;
    try {
      const json = JSON.parse((await get(url)).toString());
      const rows = [];
      for (const [iso3, years] of Object.entries(json.values?.[code] || {})) for (const [y, v] of Object.entries(years)) rows.push({ iso3, year: +y, value: v });
      await save(`imf/${code}.json`, JSON.stringify({ code, key, label, unit, source: 'IMF World Economic Outlook (DataMapper API)', url, rows }));
      record({ id: `imf/${code}`, name: `IMF WEO ${code} ${label}`, url, license: 'IMF Copyright and Usage (出典明記で利用可)', ok: true });
    } catch (e) { record({ id: `imf/${code}`, name: `IMF WEO ${code}`, url, ok: false, note: String(e) }); }
  }
}

// SIPRI は再配布条件があるため自動ダウンロードしない。
// https://www.sipri.org/databases/milex から "SIPRI-Milex-data-1949-2024.xlsx" 等を取得し raw/sipri/ に置くと build-data が読み込む（xlsx→csv 変換: "Current US$" シートを CSV 保存）。
async function checkSipri() {
  const files = await fs.readdir(path.join(RAW, 'sipri')).catch(() => []);
  record({ id: 'sipri', name: 'SIPRI Military Expenditure Database', url: 'https://www.sipri.org/databases/milex', license: 'SIPRI terms of use（出典明記、データベース全体の再配布不可）', ok: files.length > 0, note: files.length ? files.join(',') : '未配置: World Bank の MS.MIL.XPND.* (SIPRI由来) を代わりに使用' });
}

// 国旗: lipis/flag-icons (MIT License) の SVG を取得
async function fetchFlags() {
  const a0 = JSON.parse(await fs.readFile(path.join(RAW, 'ne/admin0.geojson'), 'utf8'));
  const codes = [...new Set(a0.features.map(f => (f.properties.ISO_A2_EH || '').toLowerCase()).filter(c => /^[a-z]{2}$/.test(c)))];
  codes.push('xk');
  let ok = 0, ng = [];
  for (const c of codes) {
    const rel = `flags/${c}.svg`;
    if (await fs.stat(path.join(RAW, rel)).catch(() => null)) { ok++; continue; }
    try { await save(rel, await get(`https://raw.githubusercontent.com/lipis/flag-icons/main/flags/4x3/${c}.svg`)); ok++; } catch { ng.push(c); }
  }
  record({ id: 'flags', name: 'lipis/flag-icons 4x3 SVG', url: 'https://github.com/lipis/flag-icons', license: 'MIT', ok: ok > 0, note: `${ok}件取得${ng.length ? ' / 未取得: ' + ng.join(',') : ''}` });
}

await fs.mkdir(RAW, { recursive: true });
await fetchFiles();
await fetchFlags();
await fetchWorldBank();
await fetchImf();
await checkSipri();
await fs.writeFile(path.join(RAW, 'manifest.json'), JSON.stringify(manifest, null, 1));
console.log('manifest written');
