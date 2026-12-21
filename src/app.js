import { FaceLandmarker, FilesetResolver } from '../vendor/vision_bundle.mjs';
import { analyzeFace, designFromTemplate, browGeometry, TEMPLATES, dist } from './brow.js';

const $ = (s) => document.querySelector(s);
const cv = $('#cv');
const ctx = cv.getContext('2d');
const layer = document.createElement('canvas');
const blurLayer = document.createElement('canvas');
const SIDES = ['imgLeft', 'imgRight'];
const SIDE_NAME = { imgLeft: '右眉(画面左)', imgRight: '左眉(画面右)' };
const PIGMENTS = [
  ['咖啡棕', '#5a3e2b'], ['灰棕', '#6b5a4e'], ['浅棕', '#8a6a50'],
  ['摩卡', '#6e4b3a'], ['黑茶', '#3a2e28'], ['深灰', '#4a4644'],
];
const MAX_SIDE = 1200;
const MY_TPL_KEY = 'brow.myTemplates';

const state = {
  img: null, analysis: null, design: null, tplKey: 'standard', myTplId: null,
  style: 'powder', color: '#5a3e2b', opacity: 0.8, thick: 1, soft: 0.45,
  mirror: true, view: 'face', compare: false, split: 0.5,
  showGuides: true, showHandles: true, drag: null, vp: null,
};
let landmarker = null;

// ---------- 模型加载 ----------
async function initModel() {
  const fileset = await FilesetResolver.forVisionTasks(new URL('../vendor/wasm', import.meta.url).href);
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: new URL('../vendor/face_landmarker.task', import.meta.url).href, delegate },
    runningMode: 'IMAGE', numFaces: 1,
  });
  try { landmarker = await FaceLandmarker.createFromOptions(fileset, opts('GPU')); }
  catch { landmarker = await FaceLandmarker.createFromOptions(fileset, opts('CPU')); }
}

function setStatus(t) { $('#status').textContent = t; }

// ---------- 载入照片 ----------
async function loadImage(src) {
  const im = new Image();
  im.src = src;
  await im.decode();
  const k = Math.min(1, MAX_SIDE / Math.max(im.naturalWidth, im.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
  c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
  return c;
}

async function openPhoto(src) {
  setStatus('识别中…');
  const img = await loadImage(src);
  const res = landmarker.detect(img);
  if (!res.faceLandmarks || !res.faceLandmarks.length) {
    setStatus('未检测到人脸，请换一张正脸、光线均匀、眉毛无遮挡的照片');
    return false;
  }
  const pts = res.faceLandmarks[0].map((p) => ({ x: p.x * img.width, y: p.y * img.height }));
  state.img = img;
  state.analysis = analyzeFace(pts);
  state.myTplId = null;
  applyTemplate(state.tplKey);
  setStatus('识别完成：可拖动控制点微调');
  return true;
}

// ---------- 设计 ----------
function applyTemplate(key) {
  state.tplKey = key; state.myTplId = null;
  const tpl = TEMPLATES[key];
  state.design = {};
  for (const s of SIDES) state.design[s] = designFromTemplate(state.analysis, s, tpl, 1);
  if (state.mirror) symmetrize('imgLeft');
  refreshChips(); render(); updateMeasure();
}

/** 以 from 侧为准，镜像到另一侧（保持两侧眉头到中线距离一致） */
function symmetrize(from) {
  const F = state.analysis.F;
  const to = from === 'imgLeft' ? 'imgRight' : 'imgLeft';
  const a = state.design[from], b = state.design[to];
  b.head = F.mirror(a.head); b.peak = F.mirror(a.peak); b.tail = F.mirror(a.tail);
  b.T0 = a.T0; b.profile = [...a.profile]; b.sharp = a.sharp;
}

function loadMyTemplates() { try { return JSON.parse(localStorage.getItem(MY_TPL_KEY)) || []; } catch { return []; } }
function saveMyTemplates(list) { localStorage.setItem(MY_TPL_KEY, JSON.stringify(list)); }

function saveCurrentAsTemplate() {
  if (!state.design) return;
  const name = prompt('模板名称（例如：客户A-野生眉）', `我的模板 ${loadMyTemplates().length + 1}`);
  if (!name) return;
  const F = state.analysis.F;
  const toN = (p) => { const l = F.toLocal(p); return { u: l.u / F.scale, v: l.v / F.scale }; };
  const sides = {};
  for (const s of SIDES) {
    const d = state.design[s];
    sides[s] = { head: toN(d.head), peak: toN(d.peak), tail: toN(d.tail), T0: d.T0 / F.scale, profile: d.profile, sharp: d.sharp };
  }
  const list = loadMyTemplates();
  list.push({ id: Date.now(), name, sides, style: state.style, color: state.color, opacity: state.opacity, soft: state.soft });
  saveMyTemplates(list);
  refreshChips();
}

function applyMyTemplate(t) {
  const F = state.analysis.F;
  const fromN = (l) => F.toImage({ u: l.u * F.scale, v: l.v * F.scale });
  state.design = {};
  for (const s of SIDES) {
    const d = t.sides[s];
    state.design[s] = { head: fromN(d.head), peak: fromN(d.peak), tail: fromN(d.tail), T0: d.T0 * F.scale, profile: [...d.profile], sharp: d.sharp };
  }
  Object.assign(state, { style: t.style, color: t.color, opacity: t.opacity, soft: t.soft, myTplId: t.id, tplKey: null });
  state.thick = 1;
  syncControls(); refreshChips(); render(); updateMeasure();
}

// ---------- 渲染 ----------
function hexToRgba(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
function mulberry32(seed) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function geomOf(side) {
  const d = state.design[side];
  return browGeometry({ ...d, T0: d.T0 * state.thick }, state.analysis.F.ey);
}
function pathOf(points) {
  const p = new Path2D();
  points.forEach((q, i) => (i ? p.lineTo(q.x, q.y) : p.moveTo(q.x, q.y)));
  p.closePath();
  return p;
}

function computeViewport(view) {
  const W = state.img.width, H = state.img.height;
  if (view === 'portrait') {
    // 导出用：以眼睛为中心裁出头部，避免全身照里眉毛太小
    const F = state.analysis.F;
    const w = F.scale * 3.2, h = w * 1.25;
    let x = F.origin.x - w / 2, y = F.origin.y - h * 0.42;
    x = Math.max(0, Math.min(W - w, x)); y = Math.max(0, Math.min(H - h, y));
    return { x: Math.max(0, x), y: Math.max(0, y), w: Math.min(W, w), h: Math.min(H, h) };
  }
  if (view !== 'brow') return { x: 0, y: 0, w: W, h: H };
  const pts = [];
  for (const s of SIDES) { pts.push(...geomOf(s).outline); pts.push(state.analysis.sides[s].eyeOuter, state.analysis.sides[s].alar); }
  let x0 = Math.min(...pts.map((p) => p.x)), x1 = Math.max(...pts.map((p) => p.x));
  let y0 = Math.min(...pts.map((p) => p.y)), y1 = Math.max(...pts.map((p) => p.y));
  const pad = (x1 - x0) * 0.12;
  x0 -= pad; x1 += pad; y0 -= pad * 1.5; y1 += pad * 0.5;
  return { x: Math.max(0, x0), y: Math.max(0, y0), w: Math.min(W, x1) - Math.max(0, x0), h: Math.min(H, y1) - Math.max(0, y0) };
}

/** 把设计好的眉毛画到 c 上（c 已设好变换） */
function drawBrows(c, k) {
  for (const s of SIDES) {
    const d = state.design[s];
    const g = geomOf(s);
    const path = pathOf(g.outline);
    const T = d.T0 * state.thick;
    const powderAlpha = state.style === 'hair' ? 0.22 : state.style === 'combo' ? 0.6 : 1;
    // 雾眉：眉头淡、眉身实、眉尾略淡
    const grad = c.createLinearGradient(d.head.x, d.head.y, d.tail.x, d.tail.y);
    grad.addColorStop(0, hexToRgba(state.color, 0.12 * powderAlpha));
    grad.addColorStop(0.2, hexToRgba(state.color, 0.7 * powderAlpha));
    grad.addColorStop(0.4, hexToRgba(state.color, 1 * powderAlpha));
    grad.addColorStop(0.85, hexToRgba(state.color, 0.95 * powderAlpha));
    grad.addColorStop(1, hexToRgba(state.color, 0.6 * powderAlpha));
    c.fillStyle = grad;
    c.fill(path);
    if (state.style !== 'powder') {
      // 线条眉：按毛流方向生成发丝
      c.save(); c.clip(path);
      const rnd = mulberry32(s === 'imgLeft' ? 7 : 13);
      const n = Math.round((g.length / T) * 70);
      c.lineCap = 'round';
      c.strokeStyle = hexToRgba(state.color, 0.9);
      for (let i = 0; i < n; i++) {
        const idx = Math.floor(rnd() * g.spine.length);
        const sp = g.spine[idx];
        const r = (rnd() - 0.5) * 0.95;
        const base = { x: sp.p.x + sp.n.x * sp.t * r, y: sp.p.y + sp.n.y * sp.t * r };
        const along = Math.min(1, Math.max(0, (sp.u - 0.05) / 0.3));
        const tilt = r > 0 ? -0.25 : 0.35; // 上半部向下压、下半部向上扬，形成交错毛流
        let dx = sp.n.x * (1 - along) + sp.tan.x * along + sp.n.x * tilt * along;
        let dy = sp.n.y * (1 - along) + sp.tan.y * along + sp.n.y * tilt * along;
        const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
        const L = T * (0.45 + 0.35 * rnd()) * (1 - 0.4 * sp.u);
        c.lineWidth = Math.max(0.6, T * 0.035);
        c.beginPath();
        c.moveTo(base.x - dx * L * 0.3, base.y - dy * L * 0.3);
        c.quadraticCurveTo(base.x + dx * L * 0.3, base.y + dy * L * 0.3 + 0, base.x + dx * L * 0.7, base.y + dy * L * 0.7);
        c.stroke();
      }
      c.restore();
    }
  }
}

function drawGuides(c, unit) {
  c.save();
  c.lineWidth = 1.2 * unit;
  c.setLineDash([6 * unit, 4 * unit]);
  for (const s of SIDES) {
    const a = state.analysis.sides[s];
    const d = state.design[s];
    const ext = (A, B, t) => ({ x: A.x + (B.x - A.x) * t, y: A.y + (B.y - A.y) * t });
    // 眉头竖线：沿面部竖直方向，从鼻翼高度画到眉头上方
    const F0 = state.analysis.F;
    const hl = F0.toLocal(d.head), al = F0.toLocal(a.alar);
    const b0 = F0.toImage({ u: hl.u, v: al.v }), b1 = F0.toImage({ u: hl.u, v: hl.v + (hl.v - al.v) * 0.15 });
    c.strokeStyle = 'rgba(80,200,255,.9)';
    c.beginPath(); c.moveTo(b0.x, b0.y); c.lineTo(b1.x, b1.y); c.stroke();
    const lines = [
      ['rgba(255,210,80,.9)', a.alar, ext(a.alar, a.irisOuter, 1.0), d.peak],
      ['rgba(255,120,160,.9)', a.alar, ext(a.alar, a.eyeOuter, 1.0), d.tail],
    ];
    for (const [col, ...pts] of lines) {
      c.strokeStyle = col; c.beginPath();
      // 沿射线延长到眉的高度
      const A = pts[0], B = pts[1];
      const target = pts[pts.length - 1];
      const dirx = B.x - A.x, diry = B.y - A.y, L = Math.hypot(dirx, diry) || 1;
      const t = ((target.x - A.x) * dirx + (target.y - A.y) * diry) / (L * L);
      c.moveTo(A.x, A.y); c.lineTo(A.x + dirx * t * 1.15, A.y + diry * t * 1.15);
      c.stroke();
    }
  }
  // 面部中线
  const F = state.analysis.F;
  c.strokeStyle = 'rgba(255,255,255,.5)';
  c.beginPath();
  c.moveTo(F.origin.x - F.ey.x * F.scale * 0.6, F.origin.y - F.ey.y * F.scale * 0.6);
  c.lineTo(F.origin.x + F.ey.x * F.scale * 0.5, F.origin.y + F.ey.y * F.scale * 0.5);
  c.stroke();
  c.restore();
}

function drawHandles(c, unit) {
  const colors = { head: '#50c8ff', peak: '#ffd250', tail: '#ff78a0' };
  for (const s of SIDES) {
    const d = state.design[s];
    c.lineWidth = 1 * unit; c.strokeStyle = 'rgba(255,255,255,.8)';
    c.stroke(pathOf(geomOf(s).outline));
    for (const k of ['head', 'peak', 'tail']) {
      c.beginPath(); c.arc(d[k].x, d[k].y, 6 * unit, 0, Math.PI * 2);
      c.fillStyle = colors[k]; c.fill();
      c.lineWidth = 2 * unit; c.strokeStyle = '#fff'; c.stroke();
    }
  }
}

/** 渲染到任意画布。opts: {target, view, guides, handles, compare} */
function renderTo(target, opts) {
  const vp = opts.fixed || computeViewport(opts.view);
  const k = Math.min(3, Math.max(1, (opts.view === 'face' ? 1000 : 1400) / vp.w), MAX_SIDE * 2 / vp.w);
  const W = Math.round(vp.w * k), H = Math.round(vp.h * k);
  target.width = W; target.height = H;
  layer.width = blurLayer.width = W; layer.height = blurLayer.height = H;
  const c = target.getContext('2d');
  const m = [k, 0, 0, k, -vp.x * k, -vp.y * k];
  c.setTransform(...m);
  c.drawImage(state.img, 0, 0);

  const lc = layer.getContext('2d');
  lc.setTransform(1, 0, 0, 1, 0, 0); lc.clearRect(0, 0, W, H);
  lc.setTransform(...m);
  drawBrows(lc, k);
  const bc = blurLayer.getContext('2d');
  bc.setTransform(1, 0, 0, 1, 0, 0); bc.clearRect(0, 0, W, H);
  const T = state.design.imgLeft.T0 * state.thick;
  const blurPx = (state.style === 'hair' ? 0.03 : 0.04 + 0.16 * state.soft) * T * k;
  blurInto(bc, layer, blurPx, W);

  c.setTransform(1, 0, 0, 1, 0, 0);
  c.save();
  const splitX = (state.split * vp.w) * k;
  if (opts.compare) { c.beginPath(); c.rect(splitX, 0, W - splitX, H); c.clip(); }
  c.globalCompositeOperation = 'multiply';
  c.globalAlpha = state.opacity;
  c.drawImage(blurLayer, 0, 0);
  c.globalCompositeOperation = 'source-over';
  c.globalAlpha = state.opacity * 0.25; // 深肤色上也能看出颜色
  c.drawImage(blurLayer, 0, 0);
  c.restore();

  const unit = opts.unit / k;
  c.setTransform(...m);
  if (opts.guides) drawGuides(c, unit);
  if (opts.handles) drawHandles(c, unit);
  c.setTransform(1, 0, 0, 1, 0, 0);
  if (opts.compare) {
    c.fillStyle = '#fff'; c.fillRect(splitX - 1.5 * opts.unit, 0, 3 * opts.unit, H);
    c.font = `${14 * opts.unit}px sans-serif`; c.fillStyle = 'rgba(0,0,0,.55)';
    c.fillRect(splitX - 64 * opts.unit, 8 * opts.unit, 128 * opts.unit, 24 * opts.unit);
    c.fillStyle = '#fff'; c.textAlign = 'center';
    c.fillText('原眉 ◀ ▶ 设计', splitX, 25 * opts.unit);
  }
  return { vp, k };
}

// iOS 17 及更早的 Safari 不支持 ctx.filter（设置了也不生效），用像素实测判断
const CANVAS_FILTER_OK = (() => {
  if (new URLSearchParams(location.search).has('nofilter')) return false; // 测试兼容路径用
  try {
    const t = document.createElement('canvas'); t.width = t.height = 20;
    const c = t.getContext('2d');
    c.filter = 'blur(3px)';
    c.fillRect(8, 8, 4, 4);
    return c.getImageData(4, 10, 1, 1).data[3] > 0; // 方块外有颜色 = 模糊生效
  } catch { return false; }
})();

/** 把 src 模糊后画到 dst。不支持 filter 时用阴影模糊：把图画到画布外，只让阴影落回画布 */
function blurInto(dst, src, px, W) {
  if (px < 0.3) { dst.drawImage(src, 0, 0); return; }
  if (CANVAS_FILTER_OK) {
    dst.filter = `blur(${px.toFixed(2)}px)`;
    dst.drawImage(src, 0, 0);
    dst.filter = 'none';
    return;
  }
  const off = W + 50;
  dst.save();
  dst.shadowColor = state.color; // 眉形只有一种颜色、靠透明度做渐变，所以阴影颜色可以直接用色料色
  dst.shadowBlur = px * 2; // shadowBlur ≈ 2 × CSS blur 半径
  dst.shadowOffsetX = off;
  dst.drawImage(src, -off, 0);
  dst.restore();
}

function displayUnit() {
  const r = cv.getBoundingClientRect();
  return r.width ? cv.width / r.width : 1;
}

function render() {
  if (!state.design) return;
  state.vp = renderTo(cv, {
    view: state.view, guides: state.showGuides, handles: state.showHandles,
    compare: state.compare, unit: displayUnit(),
  });
  // 尺寸变化后再画一次，保证控制点大小按屏幕像素
  const u = displayUnit();
  if (Math.abs(u - (state._lastUnit || 0)) > 0.01) { state._lastUnit = u; render(); }
}

// ---------- 测量 ----------
function updateMeasure() {
  if (!state.design) return;
  const { F, mmPerPx } = state.analysis;
  const mm = (px) => (px * mmPerPx).toFixed(1) + ' mm';
  const g = {}; for (const s of SIDES) g[s] = geomOf(s);
  const L = state.design.imgLeft, R = state.design.imgRight;
  const vL = F.toLocal(L.peak).v, vR = F.toLocal(R.peak).v;
  const peakDiff = Math.abs(vL - vR) * mmPerPx;
  const rows = [
    [SIDE_NAME.imgLeft + ' 长', mm(g.imgLeft.length)],
    [SIDE_NAME.imgRight + ' 长', mm(g.imgRight.length)],
    ['眉头间距', mm(dist(L.head, R.head))],
    ['眉峰高低差', peakDiff.toFixed(1) + ' mm', peakDiff > 1.5],
  ];
  for (const s of SIDES) {
    const d = state.design[s];
    const drop = (F.toLocal(d.head).v - F.toLocal(d.tail).v) * mmPerPx;
    rows.push([SIDE_NAME[s] + ' 眉峰位置', Math.round(g[s].sPeak * 100) + '%（建议 60–70%）', g[s].sPeak < 0.55 || g[s].sPeak > 0.75]);
    rows.push([SIDE_NAME[s] + ' 眉尾', drop > 1 ? `低于眉头 ${drop.toFixed(1)} mm` : '不低于眉头', drop > 1]);
  }
  $('#measure').innerHTML = rows.map(([a, b, w]) => `<tr><td>${a}</td><td class="${w ? 'warn' : ''}">${b}</td></tr>`).join('');
}

// ---------- 交互 ----------
function toImage(e) {
  const r = cv.getBoundingClientRect();
  const cx = (e.clientX - r.left) * (cv.width / r.width);
  const cy = (e.clientY - r.top) * (cv.height / r.height);
  const { vp, k } = state.vp;
  return { x: vp.x + cx / k, y: vp.y + cy / k };
}
function pointInPoly(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

cv.addEventListener('pointerdown', (e) => {
  if (!state.design) return;
  const p = toImage(e);
  const hit = (14 * displayUnit()) / state.vp.k;
  const { vp } = state.vp;
  if (state.compare && Math.abs(p.x - (vp.x + state.split * vp.w)) < hit) {
    state.drag = { type: 'split' };
  } else {
    let best = null;
    if (state.showHandles) {
      for (const s of SIDES) for (const key of ['head', 'peak', 'tail']) {
        const d0 = dist(p, state.design[s][key]);
        if (d0 < hit && (!best || d0 < best.d)) best = { type: 'point', side: s, key, d: d0 };
      }
    }
    if (!best) for (const s of SIDES) if (pointInPoly(p, geomOf(s).outline)) best = { type: 'body', side: s, last: p };
    state.drag = best;
  }
  if (state.drag) { cv.setPointerCapture(e.pointerId); cv.style.cursor = 'grabbing'; }
});
cv.addEventListener('pointermove', (e) => {
  if (!state.drag) return;
  const p = toImage(e);
  const dr = state.drag;
  if (dr.type === 'split') {
    const { vp } = state.vp;
    state.split = Math.min(0.98, Math.max(0.02, (p.x - vp.x) / vp.w));
  } else if (dr.type === 'point') {
    state.design[dr.side][dr.key] = p;
    if (state.mirror) symmetrize(dr.side);
  } else if (dr.type === 'body') {
    const d = state.design[dr.side];
    const dx = p.x - dr.last.x, dy = p.y - dr.last.y;
    for (const key of ['head', 'peak', 'tail']) d[key] = { x: d[key].x + dx, y: d[key].y + dy };
    dr.last = p;
    if (state.mirror) symmetrize(dr.side);
  }
  // 眉部特写下拖动时锁定视野，避免画面跳动
  if (state.view === 'brow') {
    state.vp = renderTo(cv, { view: 'brow', fixed: state.vp.vp, guides: state.showGuides, handles: state.showHandles, compare: state.compare, unit: displayUnit() });
  } else render();
  updateMeasure();
});
const endDrag = () => { if (state.drag) { state.drag = null; cv.style.cursor = 'grab'; render(); } };
cv.addEventListener('pointerup', endDrag);
cv.addEventListener('pointercancel', endDrag);
window.addEventListener('resize', () => render());

// ---------- 导出：前后对比拼图 + 水印 ----------
function exportImage() {
  if (!state.design) return;
  const after = document.createElement('canvas');
  const { vp, k } = renderTo(after, { view: 'portrait', guides: false, handles: false, compare: false, unit: 1 });
  const W = after.width, H = after.height;
  const out = document.createElement('canvas');
  const pad = Math.round(W * 0.02), bar = Math.round(W * 0.07);
  out.width = W * 2 + pad * 3; out.height = H + bar + pad * 2;
  const c = out.getContext('2d');
  c.fillStyle = '#f6f1ee'; c.fillRect(0, 0, out.width, out.height);
  c.drawImage(state.img, vp.x, vp.y, vp.w, vp.h, pad, pad, W, H);
  c.drawImage(after, W + pad * 2, pad);
  c.fillStyle = '#3a2e28'; c.textAlign = 'center';
  c.font = `bold ${Math.round(bar * 0.42)}px sans-serif`;
  c.fillText('设计前', pad + W / 2, H + pad + bar * 0.62);
  const tplName = state.tplKey ? TEMPLATES[state.tplKey].name : (loadMyTemplates().find((t) => t.id === state.myTplId)?.name || '');
  c.fillText(`设计后 · ${tplName}`, W * 1.5 + pad * 2, H + pad + bar * 0.62);
  const wm = $('#watermark').value.trim();
  if (wm) {
    c.font = `${Math.round(bar * 0.32)}px sans-serif`; c.textAlign = 'right';
    c.fillStyle = 'rgba(255,255,255,.85)';
    c.fillText(wm + ' · 效果图仅供参考', out.width - pad * 2, H - pad);
  }
  showExport(out);
  return out;
}

/** 导出结果弹窗：手机长按图片存相册，或用系统分享（iOS 分享菜单里有"存储图像"） */
function showExport(canvas) {
  const url = canvas.toDataURL('image/jpeg', 0.92);
  const name = `眉形设计_${Date.now()}.jpg`;
  $('#exportImg').src = url;
  $('#exportModal').hidden = false;
  $('#exportDownload').onclick = () => {
    const a = document.createElement('a');
    a.download = name; a.href = url; a.click();
  };
  const shareBtn = $('#exportShare');
  shareBtn.hidden = true;
  canvas.toBlob((blob) => {
    if (!blob) return;
    const file = new File([blob], name, { type: 'image/jpeg' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      shareBtn.hidden = false;
      shareBtn.onclick = () => navigator.share({ files: [file], title: '眉形设计效果图' }).catch(() => {});
    }
  }, 'image/jpeg', 0.92);
}

// ---------- 控件 ----------
function refreshChips() {
  $('#tplList').innerHTML = Object.entries(TEMPLATES)
    .map(([k, t]) => `<button data-k="${k}" class="${state.tplKey === k ? 'on' : ''}">${t.name}</button>`).join('');
  const mine = loadMyTemplates();
  $('#myTplList').innerHTML = mine.length
    ? mine.map((t) => `<button data-id="${t.id}" class="${state.myTplId === t.id ? 'on' : ''}">${escapeHtml(t.name)}<span class="del" data-del="${t.id}">×</span></button>`).join('')
    : '<span class="hint">把满意的设计存下来，下次一键套用到新客人脸上</span>';
}
function escapeHtml(s) { return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])); }
function syncControls() {
  $('#opacity').value = Math.round(state.opacity * 100);
  $('#soft').value = Math.round(state.soft * 100);
  $('#thick').value = Math.round(state.thick * 100);
  $('#color').value = state.color;
  document.querySelectorAll('#styleSeg button').forEach((b) => b.classList.toggle('on', b.dataset.style === state.style));
  document.querySelectorAll('#colors button').forEach((b) => b.classList.toggle('on', b.dataset.c === state.color));
}

function bindControls() {
  $('#colors').innerHTML = PIGMENTS.map(([n, c]) => `<button title="${n}" data-c="${c}" style="background:${c}"></button>`).join('');
  $('#colors').addEventListener('click', (e) => { const c = e.target.dataset.c; if (c) { state.color = c; syncControls(); render(); } });
  $('#color').addEventListener('input', (e) => { state.color = e.target.value; syncControls(); render(); });
  $('#opacity').addEventListener('input', (e) => { state.opacity = e.target.value / 100; render(); });
  $('#soft').addEventListener('input', (e) => { state.soft = e.target.value / 100; render(); });
  $('#thick').addEventListener('input', (e) => { state.thick = e.target.value / 100; render(); updateMeasure(); });
  $('#mirror').addEventListener('change', (e) => { state.mirror = e.target.checked; if (state.mirror && state.design) { symmetrize('imgLeft'); render(); updateMeasure(); } });
  $('#showGuides').addEventListener('change', (e) => { state.showGuides = e.target.checked; render(); });
  $('#showHandles').addEventListener('change', (e) => { state.showHandles = e.target.checked; render(); });
  $('#compare').addEventListener('change', (e) => { state.compare = e.target.checked; render(); });
  $('#reset').addEventListener('click', () => { state.thick = 1; syncControls(); applyTemplate(state.tplKey || 'standard'); });
  $('#saveTpl').addEventListener('click', saveCurrentAsTemplate);
  $('#export').addEventListener('click', exportImage);
  $('#exportClose').addEventListener('click', () => { $('#exportModal').hidden = true; });
  $('#exportModal').addEventListener('click', (e) => { if (e.target.id === 'exportModal') $('#exportModal').hidden = true; });
  $('#styleSeg').addEventListener('click', (e) => { const s = e.target.dataset.style; if (s) { state.style = s; syncControls(); render(); } });
  $('#viewSeg').addEventListener('click', (e) => {
    const v = e.target.dataset.view; if (!v) return;
    state.view = v;
    document.querySelectorAll('#viewSeg button').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
    render();
  });
  $('#tplList').addEventListener('click', (e) => { const k = e.target.dataset.k; if (k && state.analysis) applyTemplate(k); });
  $('#myTplList').addEventListener('click', (e) => {
    const del = e.target.dataset.del;
    if (del) { saveMyTemplates(loadMyTemplates().filter((t) => String(t.id) !== del)); refreshChips(); return; }
    const id = e.target.closest('button')?.dataset.id;
    const t = loadMyTemplates().find((x) => String(x.id) === id);
    if (t && state.analysis) applyMyTemplate(t);
  });
  $('#upload').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const url = URL.createObjectURL(f);
    document.querySelectorAll('#thumbs img').forEach((i) => i.classList.remove('on'));
    await openPhoto(url);
    URL.revokeObjectURL(url);
  });
}

async function loadGallery() {
  const list = await (await fetch('samples/credits.json')).json();
  $('#thumbs').innerHTML = list.map((s, i) => `<img data-i="${i}" src="samples/${s.file}" alt="示例${i + 1}" title="${escapeHtml(s.person)} · ${escapeHtml(s.license)}" />`).join('');
  $('#thumbs').addEventListener('click', (e) => {
    const i = e.target.dataset.i; if (i === undefined) return;
    document.querySelectorAll('#thumbs img').forEach((im) => im.classList.toggle('on', im.dataset.i === i));
    openPhoto(`samples/${list[i].file}`);
  });
  return list;
}

// 测试与调试入口
window.__brow = { state, openPhoto, applyTemplate, exportImage, render, layer, blurLayer, geomOf, CANVAS_FILTER_OK, ready: null };

window.__brow.ready = (async () => {
  bindControls(); refreshChips();
  // 手机屏幕上全脸视图里眉毛太小，默认进入眉部特写
  if (window.innerWidth < 900) {
    state.view = 'brow';
    document.querySelectorAll('#viewSeg button').forEach((b) => b.classList.toggle('on', b.dataset.view === 'brow'));
  }
  const list = await loadGallery();
  await initModel();
  setStatus('模型就绪：选择示例照片或上传客人照片');
  document.querySelector('#thumbs img')?.classList.add('on');
  await openPhoto(`samples/${list[0].file}`);
})().catch((err) => { console.error(err); setStatus('加载失败：' + err.message); });
