/* Ledgerleaf Field Companion – Canvas 2D drawing (no chart library).
   P2: 103 mod 4 = 3 → DONUT CHART BY CATEGORY.
   P1 results are highlighted on the donut (berry ring = share of spikes in each slice) and on
   the rolling strip beside it (moving average line, min–max range, bootstrap band, spike dots).
   Handles devicePixelRatio for sharp lines on phones, hit-tests slices and points, exports PNG. */
import { CATEGORIES, PALETTES } from './domain.js';
import { fmtCompact, fmtINR0, esc } from './ui.js';

const TAU = Math.PI * 2;
const START = -Math.PI / 2;

export class DonutChart {
  constructor(canvas, tip, { onSliceClick } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.tip = tip;
    this.onSliceClick = onSliceClick;
    this.result = null;
    this.settings = null;
    this.hover = null;          // { kind: 'slice'|'point', index }
    this.geom = null;           // layout from the last draw, used for hit-testing
    new ResizeObserver(() => this.draw()).observe(canvas.parentElement);
    canvas.addEventListener('pointermove', (e) => this.onMove(e));
    canvas.addEventListener('pointerleave', () => { this.hover = null; this.tip.hidden = true; this.draw(); });
    canvas.addEventListener('click', (e) => this.onClick(e));
  }

  update(result, settings) { this.result = result; this.settings = settings; this.draw(); }
  setSettings(settings) { this.settings = settings; this.draw(); }

  colors() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n) => cs.getPropertyValue(n).trim();
    return { paper: v('--paper'), ink: v('--ink'), ink2: v('--ink-2'), line: v('--line'), moss: v('--moss'), berry: v('--berry'), gold: v('--gold'), lime: v('--lime') };
  }

  measure(c) {
    const m = this.settings ? this.settings.donutMeasure : 'amount';
    return m === 'count' ? c.count : m === 'gst' ? c.gst : c.amount;
  }
  fmtMeasure(v) {
    const m = this.settings ? this.settings.donutMeasure : 'amount';
    return m === 'count' ? Math.round(v).toLocaleString('en-IN') + ' entries' : fmtCompact(v);
  }

  /** Lay out and paint everything. Safe to call often (resize, theme, settings, data). */
  draw() {
    const canvas = this.canvas;
    const wrap = canvas.parentElement;
    const cssW = Math.max(280, Math.floor(wrap.clientWidth));
    const wide = cssW >= 720;
    const legendRows = CATEGORIES.length;
    const donutSize = wide ? Math.min(380, cssW * 0.42) : Math.min(cssW, 360);
    const legendH = legendRows * 24 + 12;
    const stripH = wide ? donutSize + legendH : 230;
    const cssH = wide ? donutSize + legendH + 30 : donutSize + legendH + stripH + 50;

    // devicePixelRatio: draw at device resolution, scale the context back to CSS pixels
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr); canvas.height = Math.round(cssH * dpr);
    }
    canvas.style.height = cssH + 'px';
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const col = this.colors();
    const pal = PALETTES[(this.settings && this.settings.palette) || 'leaf'];

    ctx.fillStyle = col.paper;                     // solid background so the PNG export is not transparent
    ctx.fillRect(0, 0, cssW, cssH);

    const r = this.result;
    if (!r || !r.n) {
      ctx.fillStyle = col.ink2; ctx.font = '500 16px Outfit, system-ui, sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(r ? 'No entries yet. Save one or generate test data.' : 'Run the analysis to draw the chart.', cssW / 2, cssH / 2);
      this.geom = null;
      return;
    }

    const donut = { cx: donutSize / 2, cy: donutSize / 2 + 6, R: donutSize / 2 - 22 };
    donut.r = donut.R * 0.58;
    const legend = { x: 8, y: donutSize + 16, w: wide ? donutSize : cssW - 16 };
    const strip = wide
      ? { x: donutSize + 64, y: 26, w: cssW - donutSize - 84, h: stripH - 60 }
      : { x: 52, y: donutSize + legendH + 40, w: cssW - 68, h: stripH - 60 };

    this.geom = { donut, strip, slices: [], points: [], cssW, cssH };
    this.drawDonut(ctx, r, donut, col, pal);
    this.drawLegend(ctx, r, legend, col, pal);
    this.drawStrip(ctx, r, strip, col, pal);

    ctx.fillStyle = col.ink2; ctx.font = '11px Outfit, system-ui, sans-serif'; ctx.textAlign = 'right';
    ctx.fillText(`gst_103 · ${r.n.toLocaleString('en-IN')} entries · W = ${r.W} · spike > ${r.spikePct}% · ${new Date().toLocaleDateString('en-IN')}`, cssW - 8, cssH - 8);
  }

  drawDonut(ctx, r, d, col, pal) {
    const cats = r.categories;
    const total = cats.reduce((s, c) => s + this.measure(c), 0) || 1;
    let a0 = START;
    const gap = cats.filter((c) => this.measure(c) > 0).length > 1 ? 0.012 : 0;
    cats.forEach((c, i) => {
      const v = this.measure(c);
      const sweep = (v / total) * TAU;
      const slice = { index: i, a0, a1: a0 + sweep, cat: c };
      this.geom.slices.push(slice);
      if (v <= 0) return;
      const hovered = this.hover && this.hover.kind === 'slice' && this.hover.index === i;
      const mid = a0 + sweep / 2;
      const off = hovered ? 8 : 0;
      const ox = Math.cos(mid) * off, oy = Math.sin(mid) * off;
      ctx.beginPath();
      ctx.arc(d.cx + ox, d.cy + oy, d.R, a0 + gap, a0 + sweep - gap);
      ctx.arc(d.cx + ox, d.cy + oy, d.r, a0 + sweep - gap, a0 + gap, true);
      ctx.closePath();
      ctx.fillStyle = pal[i % pal.length];
      ctx.globalAlpha = this.hover && this.hover.kind === 'slice' && !hovered ? 0.55 : 1;
      ctx.fill();
      ctx.globalAlpha = 1;

      // P1 highlight: berry ring over the share of this slice's entries that are spikes
      if (c.spikes && c.count) {
        const share = Math.max(0.04, c.spikes / c.count);
        ctx.beginPath();
        ctx.arc(d.cx + ox, d.cy + oy, d.R + 7, a0 + gap, a0 + gap + (sweep - 2 * gap) * share);
        ctx.strokeStyle = col.berry; ctx.lineWidth = 6; ctx.lineCap = 'round'; ctx.stroke();
      }
      // percentage label on big slices
      if (sweep > 0.32) {
        const lr = (d.R + d.r) / 2;
        ctx.fillStyle = idealText(pal[i % pal.length]);
        ctx.font = '600 13px Outfit, system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(Math.round((v / total) * 100) + '%', d.cx + ox + Math.cos(mid) * lr, d.cy + oy + Math.sin(mid) * lr);
      }
      a0 += sweep;
    });

    // centre: total and the latest rolling average (P1)
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = col.ink; ctx.font = `600 ${Math.max(18, d.r * 0.32)}px Fraunces, Georgia, serif`;
    ctx.fillText(this.fmtMeasure(total), d.cx, d.cy + 2);
    ctx.fillStyle = col.ink2; ctx.font = '500 12px Outfit, system-ui, sans-serif';
    ctx.fillText(`latest ${r.W}-bill avg ${fmtCompact(r.latest.ma)}`, d.cx, d.cy + 22);
    ctx.fillStyle = col.berry;
    ctx.fillText(`${r.spikes.toLocaleString('en-IN')} spikes`, d.cx, d.cy + 40);
  }

  drawLegend(ctx, r, L, col, pal) {
    const total = r.categories.reduce((s, c) => s + this.measure(c), 0) || 1;
    ctx.textBaseline = 'middle';
    r.categories.forEach((c, i) => {
      const y = L.y + i * 24;
      const hovered = this.hover && this.hover.kind === 'slice' && this.hover.index === i;
      ctx.fillStyle = pal[i % pal.length];
      roundRect(ctx, L.x, y - 7, 14, 14, 4); ctx.fill();
      ctx.fillStyle = col.ink; ctx.font = `${hovered ? 700 : 500} 13px Outfit, system-ui, sans-serif`; ctx.textAlign = 'left';
      ctx.fillText(`${c.label} · ${c.rate}%`, L.x + 22, y);
      ctx.textAlign = 'right'; ctx.fillStyle = col.ink2;
      const pct = Math.round((this.measure(c) / total) * 100);
      ctx.fillText(`${this.fmtMeasure(this.measure(c))} · ${pct}%`, L.x + L.w - 54, y);
      if (c.spikes) { ctx.fillStyle = col.berry; ctx.fillText(`▲${c.spikes}`, L.x + L.w, y); }
    });
    ctx.textBaseline = 'alphabetic';
  }

  drawStrip(ctx, r, S, col, pal) {
    const pts = r.strip;
    if (!pts.length) return;
    let max = 0;
    pts.forEach((p) => { max = Math.max(max, p.a, p.mx, p.hi); });
    max = niceMax(max);
    const x = (i) => S.x + (pts.length === 1 ? S.w / 2 : (i / (pts.length - 1)) * S.w);
    const y = (v) => S.y + S.h - (v / max) * S.h;

    // title + axes
    ctx.fillStyle = col.ink; ctx.font = '600 14px Fraunces, Georgia, serif'; ctx.textAlign = 'left';
    ctx.fillText(`Rolling statistics · last ${pts.length} bills (W = ${r.W})`, S.x, S.y - 10);
    ctx.strokeStyle = col.line; ctx.lineWidth = 1; ctx.fillStyle = col.ink2; ctx.font = '11px Outfit, system-ui, sans-serif'; ctx.textAlign = 'right';
    for (let k = 0; k <= 4; k++) {
      const v = (max / 4) * k, yy = Math.round(y(v)) + 0.5;
      ctx.beginPath(); ctx.moveTo(S.x, yy); ctx.lineTo(S.x + S.w, yy); ctx.stroke();
      ctx.fillText(fmtCompact(v), S.x - 6, yy + 4);
    }
    ctx.textAlign = 'left';
    ctx.fillText(new Date(pts[0].t).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }), S.x, S.y + S.h + 16);
    ctx.textAlign = 'right';
    ctx.fillText(new Date(pts[pts.length - 1].t).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }), S.x + S.w, S.y + S.h + 16);

    // bootstrap 90 % band of the moving average
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(x(i), y(p.hi)) : ctx.moveTo(x(i), y(p.hi))));
    for (let i = pts.length - 1; i >= 0; i--) ctx.lineTo(x(i), y(pts[i].lo));
    ctx.closePath();
    ctx.fillStyle = hexA(col.lime, 0.35); ctx.fill();

    // rolling min–max range
    ctx.strokeStyle = hexA(col.ink2, 0.35); ctx.lineWidth = 1;
    pts.forEach((p, i) => { ctx.beginPath(); ctx.moveTo(x(i), y(p.mn)); ctx.lineTo(x(i), y(p.mx)); ctx.stroke(); });

    // moving average line
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(x(i), y(p.ma)) : ctx.moveTo(x(i), y(p.ma))));
    ctx.strokeStyle = col.moss; ctx.lineWidth = 2.5; ctx.lineJoin = 'round'; ctx.stroke();

    // bill points (category colour); spikes highlighted in berry
    const catIndex = Object.fromEntries(CATEGORIES.map((c, i) => [c.key, i]));
    pts.forEach((p, i) => {
      const px = x(i), py = y(p.a);
      const hovered = this.hover && this.hover.kind === 'point' && this.hover.index === i;
      this.geom.points.push({ x: px, y: py, p });
      ctx.beginPath(); ctx.arc(px, py, hovered ? 6 : p.spike ? 4.5 : 2.6, 0, TAU);
      ctx.fillStyle = p.spike ? col.berry : pal[catIndex[p.cat] % pal.length];
      ctx.fill();
      if (p.spike || hovered) { ctx.strokeStyle = p.spike ? col.berry : col.ink; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(px, py, hovered ? 9 : 7.5, 0, TAU); ctx.stroke(); }
    });

    // strip legend
    const items = [[col.moss, 'line', `${r.W}-bill moving avg`], [hexA(col.lime, 0.6), 'box', '90% bootstrap band'], [hexA(col.ink2, 0.5), 'bar', 'rolling min–max'], [col.berry, 'dot', `spike > ${r.spikePct}%`]];
    let lx = S.x; const ly = S.y + S.h + 34;
    ctx.font = '12px Outfit, system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    items.forEach(([c, kind, label]) => {
      const w = ctx.measureText(label).width + 30;
      if (lx + w > S.x + S.w + 10) return;
      ctx.fillStyle = c; ctx.strokeStyle = c;
      if (kind === 'line') { ctx.lineWidth = 2.5; ctx.beginPath(); ctx.moveTo(lx, ly); ctx.lineTo(lx + 16, ly); ctx.stroke(); }
      else if (kind === 'box') { ctx.fillRect(lx, ly - 6, 16, 12); }
      else if (kind === 'bar') { ctx.fillRect(lx + 7, ly - 7, 2, 14); }
      else { ctx.beginPath(); ctx.arc(lx + 8, ly, 5, 0, TAU); ctx.fill(); }
      ctx.fillStyle = col.ink2; ctx.fillText(label, lx + 22, ly);
      lx += w;
    });
    ctx.textBaseline = 'alphabetic';
  }

  // ---------------------------------------------------------------- hit-testing
  hitTest(mx, my) {
    const g = this.geom;
    if (!g) return null;
    const { donut: d } = g;
    const dx = mx - d.cx, dy = my - d.cy;
    const dist = Math.hypot(dx, dy);
    if (dist >= d.r - 2 && dist <= d.R + 14) {
      let ang = Math.atan2(dy, dx);
      if (ang < START) ang += TAU;
      const s = g.slices.find((sl) => ang >= sl.a0 && ang < sl.a1 && sl.cat.count > 0 && this.measure(sl.cat) > 0);
      if (s) return { kind: 'slice', index: s.index, slice: s };
    }
    // legend rows also count as the slice
    const S = g.strip;
    if (mx >= S.x - 8 && mx <= S.x + S.w + 8 && my >= S.y - 8 && my <= S.y + S.h + 8 && g.points.length) {
      let best = null;
      g.points.forEach((pt, i) => { const dd = Math.abs(pt.x - mx); if (!best || dd < best.d) best = { d: dd, i, pt }; });
      if (best && best.d < 14) return { kind: 'point', index: best.i, point: best.pt };
    }
    return null;
  }

  pos(e) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  onMove(e) {
    const { x, y } = this.pos(e);
    const hit = this.hitTest(x, y);
    const key = hit ? hit.kind + hit.index : null;
    const prevKey = this.hover ? this.hover.kind + this.hover.index : null;
    this.hover = hit;
    if (key !== prevKey) this.draw();
    this.canvas.style.cursor = hit ? 'pointer' : 'crosshair';
    if (!hit) { this.tip.hidden = true; return; }
    const r = this.result;
    if (hit.kind === 'slice') {
      const c = hit.slice.cat;
      this.tip.innerHTML = `<b>${esc(c.label)} · ${c.rate}% GST</b>${c.count.toLocaleString('en-IN')} entries · ${fmtCompact(c.amount)} billed<br>GST ${fmtCompact(c.gst)}<br>Latest ${r.W}-bill avg ${fmtINR0(c.ma)} (min ${fmtINR0(c.min)}, max ${fmtINR0(c.max)})<br><span style="color:#ef7a5c">▲ ${c.spikes} spikes</span> · ${c.eway} e-way<br><i>Click to list these entries</i>`;
    } else {
      const p = hit.point.p;
      this.tip.innerHTML = `<b>${esc(p.shop)}</b>${new Date(p.t).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}<br>Bill ${fmtINR0(p.a)}${p.spike ? ' <span style="color:#ef7a5c">▲ spike</span>' : ''}<br>${r.W}-bill avg ${fmtINR0(p.ma)} · band ${fmtINR0(p.lo)}–${fmtINR0(p.hi)}<br>window min ${fmtINR0(p.mn)} · max ${fmtINR0(p.mx)}`;
    }
    this.tip.hidden = false;
    const tw = this.tip.offsetWidth, th = this.tip.offsetHeight;
    const left = Math.min(Math.max(0, x + 14), this.geom.cssW - tw);
    const top = y + 14 + th > this.geom.cssH ? y - th - 10 : y + 14;
    this.tip.style.left = left + 'px'; this.tip.style.top = Math.max(0, top) + 'px';
  }

  onClick(e) {
    const { x, y } = this.pos(e);
    const hit = this.hitTest(x, y);
    if (hit && hit.kind === 'slice' && this.onSliceClick) this.onSliceClick(hit.slice.cat);
  }

  /** Export the current drawing as a PNG file (canvas.toBlob). */
  exportPNG(filename) {
    return new Promise((resolve, reject) => {
      if (!this.result) { reject(new Error('Nothing drawn yet. Run the analysis first.')); return; }
      this.hover = null; this.tip.hidden = true; this.draw();
      this.canvas.toBlob((blob) => {
        if (!blob) { reject(new Error('The browser could not encode the PNG.')); return; }
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 3000);
        resolve(blob.size);
      }, 'image/png');
    });
  }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function niceMax(v) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}
function hexA(hex, a) {
  const h = hex.replace('#', '');
  if (h.length !== 6) return hex;
  return `rgba(${parseInt(h.slice(0, 2), 16)}, ${parseInt(h.slice(2, 4), 16)}, ${parseInt(h.slice(4, 6), 16)}, ${a})`;
}
function idealText(hex) {
  const h = hex.replace('#', '');
  const lum = (0.299 * parseInt(h.slice(0, 2), 16) + 0.587 * parseInt(h.slice(2, 4), 16) + 0.114 * parseInt(h.slice(4, 6), 16)) / 255;
  return lum > 0.6 ? '#14231a' : '#fffbf2';
}
