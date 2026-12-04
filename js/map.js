/* 地図描画（Canvas 2D）。ゲームロジックとは独立し、状態配列(ctrl/owner等)と色関数だけを受け取る。
 * - 地域ごとに Path2D を事前計算し、パン・ズームは変換行列で処理
 * - 静止画はオフスクリーンにキャッシュし、変化した地域だけ再描画（ダーティ矩形）
 * - ズームに応じて高精細データへ切り替え */
(function () {
  'use strict';
  const W0 = 2000, H0 = 1000;

  class WorldMap {
    constructor(canvas, opt) {
      this.cv = canvas; this.ctx = canvas.getContext('2d');
      this.opt = opt; // { topo, regions, countries, cities, colorOf, onClick, onHover, light }
      this.k = 1; this.tx = 0; this.ty = 0;
      this.cache = document.createElement('canvas'); this.cctx = this.cache.getContext('2d');
      this.anim = new Map(); // region -> {from, to, t0}
      this.battle = new Set(); this.selected = -1; this.hl = new Set();
      this.state = null; // {ctrl, owner, occ}
      this.patterns = new Map(); this.flags = new Map();
      this.proj = d3.geoNaturalEarth1().fitExtent([[10, 10], [W0 - 10, H0 - 10]], { type: 'Sphere' });
      this.spherePath = new Path2D(); d3.geoPath(this.proj, this.spherePath)({ type: 'Sphere' });
      this.graticule = new Path2D(); d3.geoPath(this.proj, this.graticule)(d3.geoGraticule10 ? d3.geoGraticule10() : { type: 'MultiLineString', coordinates: [] });
      this.build(opt.topo);
      this.capPts = Object.values(opt.countries).filter(c => c.capital).map(c => ({ id: c.id, p: this.proj([c.capital.lon, c.capital.lat]), name: c.capital.name }));
      this.cityPts = opt.cities.filter(c => !c.cap).map(c => ({ p: this.proj([c.lon, c.lat]), n: c.n, pop: c.pop, r: c.r }));
      this.labelPts = {}; this.labelRegion = {};
      const ctx0 = this.ctx;
      for (const c of Object.values(opt.countries)) {
        const l = c.label || (c.capital ? [c.capital.lon, c.capital.lat] : null); if (!l) continue;
        const p = this.proj(l); this.labelPts[c.id] = p;
        for (let i = 0; i < this.paths.length; i++) { if (opt.regions[i].owner !== c.id) continue; const b = this.bbox[i]; if (p[0] < b[0] || p[0] > b[2] || p[1] < b[1] || p[1] > b[3]) continue; if (ctx0.isPointInPath(this.paths[i], p[0], p[1])) { this.labelRegion[c.id] = i; break; } }
      }
      this.bindEvents();
      this.resize();
    }
    build(topo) {
      const obj = topo.objects[Object.keys(topo.objects)[0]];
      this.topo = topo; this.obj = obj;
      const geoms = obj.geometries; geoms.forEach((g, i) => (g.ix = i));
      const feats = topojson.feature(topo, obj).features;
      this.paths = []; this.bbox = [];
      const gp = d3.geoPath(this.proj);
      for (const f of feats) {
        const p = new Path2D(); d3.geoPath(this.proj, p)(f); this.paths.push(p);
        const b = gp.bounds(f); this.bbox.push([b[0][0], b[0][1], b[1][0], b[1][1]]);
      }
      // 地域の重心（表示用）
      this.center = feats.map(f => gp.centroid(f));
      this.adminMesh = this.mesh((a, b) => a !== b);
      this.coastMesh = this.mesh((a, b) => a === b);
    }
    mesh(filter) { const p = new Path2D(); d3.geoPath(this.proj, p)(topojson.mesh(this.topo, this.obj, filter)); return p; }
    async upgrade(url) { // 高精細データへの切替
      if (this.hi || this.loadingHi) return; this.loadingHi = true;
      try { const t = await this.opt.loadJson(url); this.build(t); this.hi = true; this.updateMeshes(); this.redraw(); } catch (e) { console.warn('hi-res load failed', e); }
    }
    setState(st) { this.state = st; this.updateMeshes(); this.redraw(); }
    // 国境・実効支配線・戦線の再計算（支配が変わった時のみ）
    updateMeshes() {
      const st = this.state; if (!st) return;
      const { ctrl, owner } = st;
      const ix = g => g.ix;
      this.ownerMesh = this.mesh((a, b) => a !== b && owner[ix(a)] !== owner[ix(b)]);
      this.ctrlMesh = this.mesh((a, b) => a !== b && ctrl[ix(a)] !== ctrl[ix(b)] && (ctrl[ix(a)] !== owner[ix(a)] || ctrl[ix(b)] !== owner[ix(b)]));
      const atWar = this.opt.atWar;
      this.frontMesh = this.mesh((a, b) => a !== b && ctrl[ix(a)] >= 0 && ctrl[ix(b)] >= 0 && ctrl[ix(a)] !== ctrl[ix(b)] && atWar(ctrl[ix(a)], ctrl[ix(b)]));
      this.prewarMesh = this.mesh((a, b) => a !== b && owner[ix(a)] !== owner[ix(b)] && (ctrl[ix(a)] !== owner[ix(a)] || ctrl[ix(b)] !== owner[ix(b)]));
    }
    resize() {
      const dpr = this.opt.light() ? 1 : Math.min(2, window.devicePixelRatio || 1);
      const w = this.cv.clientWidth, h = this.cv.clientHeight;
      this.cv.width = this.cache.width = Math.round(w * dpr); this.cv.height = this.cache.height = Math.round(h * dpr);
      this.dpr = dpr; this.w = w; this.h = h;
      if (!this.fitted) { this.fit(); this.fitted = true; }
      this.redraw();
    }
    fit() { const k = Math.max(this.w / W0, this.h / H0) * 0.98; this.k = Math.min(k, this.w / W0 * 1.6); this.tx = (this.w - W0 * this.k) / 2; this.ty = (this.h - H0 * this.k) / 2; }
    focus(lon, lat, k) { const p = this.proj([lon, lat]); this.k = k ?? Math.max(this.k, 4); this.tx = this.w / 2 - p[0] * this.k; this.ty = this.h / 2 - p[1] * this.k; this.clampView(); this.redraw(); }
    clampView() {
      const minK = Math.min(this.w / W0, this.h / H0) * 0.9; this.k = Math.max(minK, Math.min(160, this.k));
      const mw = W0 * this.k, mh = H0 * this.k;
      this.tx = mw < this.w ? (this.w - mw) / 2 : Math.min(this.w * 0.3, Math.max(this.w * 0.7 - mw, this.tx));
      this.ty = mh < this.h ? (this.h - mh) / 2 : Math.min(this.h * 0.3, Math.max(this.h * 0.7 - mh, this.ty));
    }
    toBase(x, y) { return [(x - this.tx) / this.k, (y - this.ty) / this.k]; }
    hit(x, y) {
      const [bx, by] = this.toBase(x, y), c = this.ctx;
      c.save(); c.setTransform(1, 0, 0, 1, 0, 0);
      let found = -1;
      for (let i = this.paths.length - 1; i >= 0; i--) {
        const b = this.bbox[i]; if (bx < b[0] - 1 || bx > b[2] + 1 || by < b[1] - 1 || by > b[3] + 1) continue;
        if (c.isPointInPath(this.paths[i], bx, by)) { found = i; break; }
      }
      if (found < 0) { // 小さな島などはクリック判定を広げる
        let bd = 6 / this.k;
        for (let i = 0; i < this.paths.length; i++) { const b = this.bbox[i]; if (Math.max(b[2] - b[0], b[3] - b[1]) * this.k > 14) continue; const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2; const d = Math.hypot(cx - bx, cy - by) - Math.max(b[2] - b[0], b[3] - b[1]) / 2; if (d < bd) { bd = d; found = i; } }
      }
      c.restore(); return found;
    }
    bindEvents() {
      const cv = this.cv, pts = new Map();
      let moved = 0, last = null, pinch = null;
      cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.offsetX, e.offsetY]); moved = 0; last = [e.offsetX, e.offsetY]; if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), k: this.k, cx: (a[0] + b[0]) / 2, cy: (a[1] + b[1]) / 2, tx: this.tx, ty: this.ty }; } });
      cv.addEventListener('pointermove', e => {
        if (!pts.has(e.pointerId)) { if (e.pointerType === 'mouse') this.hoverAt(e.offsetX, e.offsetY); return; }
        pts.set(e.pointerId, [e.offsetX, e.offsetY]);
        if (pts.size === 2 && pinch) {
          const [a, b] = [...pts.values()]; const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
          const k = pinch.k * d / pinch.d; const cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2;
          this.tx = cx - (pinch.cx - pinch.tx) * k / pinch.k; this.ty = cy - (pinch.cy - pinch.ty) * k / pinch.k; this.k = k; moved = 99;
        } else if (pts.size === 1 && last) { this.tx += e.offsetX - last[0]; this.ty += e.offsetY - last[1]; moved += Math.abs(e.offsetX - last[0]) + Math.abs(e.offsetY - last[1]); last = [e.offsetX, e.offsetY]; }
        this.clampView(); this.quick();
      });
      const up = e => {
        pts.delete(e.pointerId); if (pts.size < 2) pinch = null;
        if (pts.size === 0) { if (moved < 6) { const i = this.hit(e.offsetX, e.offsetY); this.opt.onClick(i); } last = null; this.settle(); }
        else last = [...pts.values()][0];
      };
      cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
      cv.addEventListener('wheel', e => { e.preventDefault(); this.zoomAt(e.offsetX, e.offsetY, Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
      cv.addEventListener('pointerleave', () => this.opt.onHover(-1));
      new ResizeObserver(() => this.resize()).observe(cv);
    }
    hoverAt(x, y) { const now = performance.now(); if (now - (this._ht || 0) < 60) return; this._ht = now; const i = this.hit(x, y); if (i !== this._hov) { this._hov = i; this.opt.onHover(i); } }
    zoomAt(x, y, f) { const k = this.k * f; this.tx = x - (x - this.tx) * k / this.k; this.ty = y - (y - this.ty) * k / this.k; this.k = k; this.clampView(); this.quick(); this.settle(); }
    zoomBy(f) { this.zoomAt(this.w / 2, this.h / 2, f); }
    // 操作中はキャッシュ画像を変換して即時表示し、操作が止まってから再描画
    quick() {
      if (!this.cacheView) return this.redraw();
      const c = this.ctx, v = this.cacheView, s = this.k / v.k;
      c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      c.fillStyle = this.opt.theme().ocean; c.fillRect(0, 0, this.w, this.h);
      c.drawImage(this.cache, 0, 0, this.cache.width, this.cache.height, this.tx - v.tx * s, this.ty - v.ty * s, this.w * s, this.h * s);
      this.overlay(false);
    }
    settle() { clearTimeout(this._st); this._st = setTimeout(() => { this.redraw(); if (this.k > 5 && !this.hi && !this.opt.light()) this.upgrade(this.opt.hiUrl); }, 140); }
    lw(px) { return px / this.k; }
    // 全体の再描画（キャッシュ再生成）
    redraw(rect) {
      if (!this.state) return;
      const c = this.cctx, T = this.opt.theme();
      const st = this.state, k = this.k;
      c.save();
      c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      if (rect) { c.beginPath(); c.rect(rect[0] * k + this.tx, rect[1] * k + this.ty, (rect[2] - rect[0]) * k, (rect[3] - rect[1]) * k); c.clip(); }
      c.fillStyle = T.bg; c.fillRect(0, 0, this.w, this.h);
      c.translate(this.tx, this.ty); c.scale(k, k);
      c.fillStyle = T.ocean; c.fill(this.spherePath);
      c.strokeStyle = T.grat; c.lineWidth = this.lw(0.6); c.stroke(this.graticule);
      const vb = [-this.tx / k, -this.ty / k, (this.w - this.tx) / k, (this.h - this.ty) / k];
      const rb = rect ? [Math.max(vb[0], rect[0]), Math.max(vb[1], rect[1]), Math.min(vb[2], rect[2]), Math.min(vb[3], rect[3])] : vb;
      const light = this.opt.light();
      const mode = this.opt.mode();
      for (let i = 0; i < this.paths.length; i++) {
        const b = this.bbox[i]; if (b[2] < rb[0] || b[0] > rb[2] || b[3] < rb[1] || b[1] > rb[3]) continue;
        const col = this.opt.colorOf(i);
        c.fillStyle = col.fill; c.fill(this.paths[i]);
        if (col.hatch && (!light || k > 2)) { c.fillStyle = this.pattern(col.hatch); c.fill(this.paths[i]); }
      }
      // 境界線: 行政区画 → 実効支配線 → 国境 → 開戦前国境(破線) → 戦線
      if (k > 1.6 || !light) { c.strokeStyle = T.admin; c.lineWidth = this.lw(k > 3 ? 0.5 : 0.3); c.stroke(this.adminMesh); }
      c.strokeStyle = T.coast; c.lineWidth = this.lw(0.7); c.stroke(this.coastMesh);
      c.strokeStyle = T.border; c.lineWidth = this.lw(1.1); c.stroke(this.ownerMesh);
      const showWar = ['war', 'political', 'compare'].includes(mode);
      if (showWar && this.prewarMesh) {
        c.save(); c.setLineDash([this.lw(4), this.lw(3)]); c.strokeStyle = T.prewar; c.lineWidth = this.lw(1.2); c.stroke(this.prewarMesh); c.restore();
        c.strokeStyle = T.ctrl; c.lineWidth = this.lw(1.3); c.stroke(this.ctrlMesh);
      }
      if (this.frontMesh) {
        c.strokeStyle = T.frontGlow; c.lineWidth = this.lw(6); c.lineJoin = 'round'; c.stroke(this.frontMesh);
        c.strokeStyle = T.front; c.lineWidth = this.lw(2.4); c.stroke(this.frontMesh);
      }
      c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.labels(c, T, rb);
      c.restore();
      this.cacheView = { k: this.k, tx: this.tx, ty: this.ty };
      this.overlay(true);
    }
    // 変化した地域だけを再描画
    redrawRegions(list) {
      if (!list.length) return;
      if (list.length > 200) return this.redraw();
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      for (const i of list) { const b = this.bbox[i]; x0 = Math.min(x0, b[0]); y0 = Math.min(y0, b[1]); x1 = Math.max(x1, b[2]); y1 = Math.max(y1, b[3]); }
      const pad = 40 / this.k;
      this.redraw([x0 - pad, y0 - pad, x1 + pad, y1 + pad]);
    }
    pattern(color) {
      let p = this.patterns.get(color); if (p) return p;
      const s = document.createElement('canvas'); s.width = s.height = 10; const g = s.getContext('2d');
      g.strokeStyle = color; g.lineWidth = 3; g.beginPath(); g.moveTo(-2, 12); g.lineTo(12, -2); g.moveTo(-2, 2); g.lineTo(2, -2); g.moveTo(8, 12); g.lineTo(12, 8); g.stroke();
      p = this.ctx.createPattern(s, 'repeat'); this.patterns.set(color, p); return p;
    }
    flag(id) {
      const c = this.opt.countries[id]; if (!c?.flag) return null;
      let im = this.flags.get(id);
      if (!im) { im = new Image(); im.onload = () => { im.ok = true; clearTimeout(this._fl); this._fl = setTimeout(() => this.redraw(), 200); }; im.src = c.flag; this.flags.set(id, im); }
      return im.ok ? im : null;
    }
    labels(c, T, rb) {
      const k = this.k, light = this.opt.light();
      const toS = p => [p[0] * k + this.tx, p[1] * k + this.ty];
      const st = this.state;
      // 主要都市・首都
      if (k > 2.2) {
        c.font = `500 11px ${T.font}`; c.textBaseline = 'middle';
        for (const q of this.cityPts) {
          if (q.r > (k > 6 ? 8 : k > 3.5 ? 4 : 2)) continue;
          const [x, y] = toS(q.p); if (x < -50 || y < -20 || x > this.w + 50 || y > this.h + 20) continue;
          c.fillStyle = T.city; c.beginPath(); c.arc(x, y, 2.2, 0, 7); c.fill();
          if (k > 3.5) { c.fillStyle = T.cityText; c.strokeStyle = T.halo; c.lineWidth = 3; c.strokeText(q.n, x + 5, y); c.fillText(q.n, x + 5, y); }
        }
      }
      if (k > 2.6) {
        c.font = `600 11px ${T.font}`;
        for (const q of this.capPts) {
          const [x, y] = toS(q.p); if (x < -50 || y < -20 || x > this.w + 50 || y > this.h + 20) continue;
          star(c, x, y, 4.5, T.capital, T.halo);
          if (k > 2.8) { c.fillStyle = T.cityText; c.strokeStyle = T.halo; c.lineWidth = 3; c.strokeText(q.name, x + 7, y); c.fillText(q.name, x + 7, y); }
        }
      }
      // 国名・国旗（実効支配中の領域の面積で大きさを決める）
      const areaBy = this.opt.areaOf();
      // 小さな島国・都市国家は地図上で見失わないよう丸印を付ける
      for (const q of this.capPts) {
        const a = areaBy[q.id] || 0; if (a <= 0 || a > 3000) continue;
        const [x, y] = toS(q.p); if (x < -10 || y < -10 || x > this.w + 10 || y > this.h + 10) continue;
        c.beginPath(); c.arc(x, y, 5, 0, 7); c.strokeStyle = T.label; c.lineWidth = 1.5; c.stroke();
        if (k > 4) { c.font = `600 11px ${T.font}`; c.textBaseline = 'middle'; c.fillStyle = T.label; c.strokeStyle = T.halo; c.lineWidth = 3; const nm = this.opt.countries[q.id].name; c.strokeText(nm, x + 8, y); c.fillText(nm, x + 8, y); }
      }
      const items = [];
      // 国名の位置: 元の位置の地域を失った国は、支配中の最大の地域に表示
      const ids = this.opt.ids, best = {}, maxFs = this.w < 600 ? 13 : 15;
      for (let i = 0; i < st.ctrl.length; i++) { const c = st.ctrl[i]; if (c < 0) continue; const a = this.opt.regions[i].area; if (!best[c] || a > best[c][1]) best[c] = [i, a]; }
      for (const id in this.labelPts) {
        const a = areaBy[id] || 0; if (a <= 0) continue;
        // raw は画面上の国の大きさの目安。文字は控えめな上限にし、国の幅に収まらない名前は拡大するまで出さない
        const raw = Math.sqrt(a) / 95 * k * 2.1;
        if (raw < (light ? 9 : 7.5)) continue;
        const len = [...this.opt.countries[id].name].length;
        const size = Math.min(maxFs, 9 + raw * 0.25, raw * 7.5 / len);
        if (size < 9.5) continue;
        const ki = ids.indexOf(id), lr = this.labelRegion[id];
        const pt = lr != null && st.ctrl[lr] !== ki && best[ki] ? this.center[best[ki][0]] : this.labelPts[id];
        const [x, y] = toS(pt); if (x < -100 || y < -40 || x > this.w + 100 || y > this.h + 40) continue;
        items.push({ id, size, raw, x, y });
      }
      items.sort((a, b) => b.size - a.size);
      const boxes = [];
      for (const it of items) {
        const name = this.opt.countries[it.id].name;
        const fs = it.size;
        c.font = `600 ${fs}px ${T.font}`;
        const tw = c.measureText(name).width;
        const fl = it.raw > 14 && !light ? this.flag(it.id) : null;
        const fw = fl ? fs * 1.2 : 0;
        const bx = [it.x - tw / 2 - fw / 2 - 2, it.y - fs / 2 - 2, it.x + tw / 2 + fw / 2 + 2, it.y + fs / 2 + 2];
        if (boxes.some(b => !(bx[2] < b[0] || bx[0] > b[2] || bx[3] < b[1] || bx[1] > b[3]))) continue;
        boxes.push(bx);
        if (fl) { c.drawImage(fl, bx[0], it.y - fs * 0.45, fs * 1.2, fs * 0.9); c.strokeStyle = T.halo; c.lineWidth = 1; c.strokeRect(bx[0], it.y - fs * 0.45, fs * 1.2, fs * 0.9); }
        c.textBaseline = 'middle'; c.textAlign = 'left';
        c.lineWidth = 2.5; c.lineJoin = 'round'; c.strokeStyle = T.halo; c.strokeText(name, bx[0] + fw + 2, it.y);
        c.fillStyle = T.label; c.fillText(name, bx[0] + fw + 2, it.y);
      }
    }
    // 毎フレームの重ね描き（戦闘中の点滅・色の遷移アニメーション・選択）
    overlay(fromRedraw) {
      const c = this.ctx;
      if (fromRedraw) { c.setTransform(1, 0, 0, 1, 0, 0); c.drawImage(this.cache, 0, 0); }
      c.save(); c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); c.translate(this.tx, this.ty); c.scale(this.k, this.k);
      const now = performance.now(), T = this.opt.theme();
      for (const [i, a] of this.anim) {
        const t = Math.min(1, (now - a.t0) / 700);
        c.globalAlpha = 1 - t; c.fillStyle = a.from; c.fill(this.paths[i]);
        if (t >= 1) this.anim.delete(i);
      }
      c.globalAlpha = 1;
      if (this.battle.size && !this.opt.reduced()) {
        const al = 0.18 + 0.22 * (0.5 + 0.5 * Math.sin(now / 220));
        c.fillStyle = `rgba(255,236,170,${al})`;
        for (const i of this.battle) c.fill(this.paths[i]);
      } else if (this.battle.size) { c.fillStyle = 'rgba(255,236,170,.25)'; for (const i of this.battle) c.fill(this.paths[i]); }
      if (this.hl.size) { c.strokeStyle = T.hl; c.lineWidth = this.lw(1.6); for (const i of this.hl) c.stroke(this.paths[i]); }
      if (this.selected >= 0) {
        c.strokeStyle = T.sel; c.lineWidth = this.lw(2.5); c.stroke(this.paths[this.selected]);
        const b = this.bbox[this.selected];
        if (Math.max(b[2] - b[0], b[3] - b[1]) * this.k < 10) { c.beginPath(); c.arc((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, this.lw(12), 0, 7); c.lineWidth = this.lw(2.5); c.stroke(); }
      }
      c.restore();
    }
    loop() {
      const tick = () => {
        if (this.battle.size || this.anim.size) { const c = this.ctx; c.setTransform(1, 0, 0, 1, 0, 0); c.drawImage(this.cache, 0, 0); this.overlay(false); }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }
  }
  function star(c, x, y, r, fill, halo) {
    c.beginPath();
    for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r * 0.45 : r; c.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); }
    c.closePath(); c.fillStyle = fill; c.strokeStyle = halo; c.lineWidth = 2; c.stroke(); c.fill();
  }
  window.WorldMap = WorldMap;
})();
