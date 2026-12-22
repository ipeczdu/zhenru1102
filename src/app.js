import { FaceLandmarker, FilesetResolver } from '../vendor/vision_bundle.mjs';
import {
  SIDES, SIDE_NAME, TEMPLATES, CONSTRAINT_TEXT, detectBase, frameFrom, buildBrow, autoDesign, constrain,
  measure, toNorm, fromNorm, cloneDesign, cloneBase, add, sub, mul, dot, norm, dist, lerpP, mid,
  KEYS, HEAD_UP_MM, contourTicks, photoQuality,
} from './geometry.js';
import { STYLES, MAX_HAIRS, normalizeStyle, drawPowder, drawHair } from './hair.js';
import * as Archive from './archive.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);
const cv = $('#cv');
const layerC = document.createElement('canvas');
const blurC = document.createElement('canvas');
const hairC = document.createElement('canvas');
const MAX_SIDE = 1200;
const MY_TPL_KEY = 'brow.myTemplates.v2';
const PIGMENTS = [['咖啡棕', '#5a3e2b'], ['灰棕', '#6b5a4e'], ['浅棕', '#8a6a50'], ['摩卡', '#6e4b3a'], ['黑茶', '#3a2e28'], ['深灰', '#4a4644']];

const LAYERS = [
  ['anchors', 'L1 基准点（灰组）'], ['lines', 'L1 比例线：中轴 / 水平线 / V 三角 / 尾向线'],
  ['lower', 'L2 下缘线（绿）'], ['upper', 'L2 上轮廓'], ['spine', 'L2 眉脊线（红）'], ['axes', 'L2 峰轴 / 脊轴'],
  ['ticks', 'L2 轮廓刻度 1–6'], ['l3', 'L3 毛流与色度'], ['handles', '拖动点'],
];
const ALL_ON = Object.fromEntries(LAYERS.map(([k]) => [k, true]));
const MODE_LAYERS = {
  pro: { ...ALL_ON },
  client: { anchors: false, lines: false, lower: false, upper: false, spine: false, axes: false, ticks: false, l3: true, handles: true },
};
// 推荐动画分镜（文档第 8–15 条）
const STAGES = [
  ['s8', 0.0, 1.0, '基准锚点：原点 · 唇点 · 内外角 · 鼻翼 · 眉心'],
  ['s9', 1.0, 1.4, '比例线：中轴 · 水平线 · 对称三角 · 尾向线'],
  ['s10', 2.4, 1.1, '下缘骨架：眼轴 + 上眼皮弧度'],
  ['s11', 3.5, 1.1, '眉峰落位，上轮廓展开'],
  ['s12', 4.6, 1.3, '眉脊定型：视觉重心'],
  ['s13', 5.9, 1.1, '峰轴 / 脊轴自动连到中线'],
  ['s14', 7.0, 1.4, 'L3 毛流 / 色度叠加'],
  ['s15', 8.4, 0.6, '设计师接管：拖动 头 · 峰 · 脊 · 尾'],
];
const ANIM_LEN = 10.0;
const FULL = Object.fromEntries(STAGES.map(([k]) => [k, 1]));

const state = {
  img: null, base: null, baseAuto: null, design: null, params: null, tplKey: 'standard', myTplId: null,
  styleKey: 'combo', style: normalizeStyle(STYLES.combo), color: '#5a3e2b', opacity: 0.8, soft: 0.45,
  mirror: true, mirrorSpine: true, bindDS: false, sel: { side: 'imgLeft', key: 'D' }, quality: null,
  lockL2: false, calibrate: false, fadeDrag: true, page: 'studio',
  mode: 'pro', layers: { ...MODE_LAYERS.pro }, labels: true, speed: 1,
  view: 'face', compare: false, split: 0.5, hairAlpha: 1,
  drag: null, lockedVp: null, vp: null, anim: null, recording: false,
  constraintLog: [], calibLog: [],
  recordId: null, refillMode: false, defects: {},
};
let landmarker = null;
const setStatus = (t) => { $('#status').textContent = t; };

// ---------- 模型 ----------
async function initModel() {
  const fileset = await FilesetResolver.forVisionTasks(new URL('../vendor/wasm', import.meta.url).href);
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: new URL('../vendor/face_landmarker.task', import.meta.url).href, delegate },
    runningMode: 'IMAGE', numFaces: 1,
  });
  try { landmarker = await FaceLandmarker.createFromOptions(fileset, opts('GPU')); }
  catch { landmarker = await FaceLandmarker.createFromOptions(fileset, opts('CPU')); }
}

async function loadImage(src) {
  const im = new Image(); im.src = src; await im.decode();
  const k = Math.min(1, MAX_SIDE / Math.max(im.naturalWidth, im.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
  c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
  return c;
}

/** 打开照片：L1 自动识别 → L2 按模板生成。opts.restore = 档案版本（同一张照片精确还原） */
async function openPhoto(src, opts = {}) {
  stopAnim();
  setStatus('识别中…');
  const img = await loadImage(src);
  const res = landmarker.detect(img);
  if (!res.faceLandmarks?.length) { setStatus('未检测到人脸：请换一张正脸、光线均匀、眉毛无遮挡的照片'); return false; }
  const pts = res.faceLandmarks[0].map((p) => ({ x: p.x * img.width, y: p.y * img.height }));
  state.img = img;
  state.baseAuto = detectBase(pts);
  state.base = cloneBase(state.baseAuto);
  state.constraintLog = []; state.calibLog = [];
  state.quality = checkQuality(img, state.base); renderQuality();
  if (opts.restore) restoreVersion(opts.restore, opts.sameImage !== false);
  else applyTemplate(state.tplKey || 'standard');
  const bad = state.quality.items.filter((i) => i.level >= 2);
  setStatus(bad.length ? `识别完成 · 拍摄提醒：${bad.map((i) => i.label).join('、')}（见"照片"页）` : '识别完成：可拖动点位调整');
  return true;
}

// ---------- 拍摄质量 ----------
function checkQuality(img, base) {
  const W = img.width, H = img.height;
  const data = img.getContext('2d').getImageData(0, 0, W, H).data;
  const lum = (p, r) => {
    let s = 0, n = 0; const R = Math.max(2, Math.round(r)), st = Math.max(1, Math.round(R / 6));
    for (let y = Math.round(p.y) - R; y <= p.y + R; y += st) for (let x = Math.round(p.x) - R; x <= p.x + R; x += st) {
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const i = (y * W + x) * 4; s += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]; n++;
    }
    return n ? s / n : 0;
  };
  return photoQuality(base, lum, W);
}
const LV_TEXT = ['合格', '注意', '不合格'];
function renderQuality() {
  const q = state.quality; if (!q) return;
  $('#quality').innerHTML = q.items.map((i) => `<li class="lv${i.level}"><span>${i.label}</span><b>${i.value} · ${LV_TEXT[i.level]}</b>${i.level ? `<small>${i.tip}</small>` : ''}</li>`).join('');
}

// ---------- L2 设计 ----------
function applyTemplate(key) {
  state.tplKey = key; state.myTplId = null;
  const tpl = TEMPLATES[key];
  state.design = {};
  for (const s of SIDES) { const r = autoDesign(state.base, s, tpl); state.design[s] = r.d; state.params = r.params; }
  symmetrize('imgLeft');
  syncControls(); refreshChips(); render(); updateMeasure();
}

function constrainAll(sides = SIDES) {
  const F = frameFrom(state.base), logs = [];
  for (const s of sides) for (const c of constrain(state.base, F, s, state.design[s], state.params)) logs.push([s, c]);
  return logs;
}
function symmetrize(from) {
  const F = frameFrom(state.base);
  const to = from === 'imgLeft' ? 'imgRight' : 'imgLeft';
  const keys = [];
  if (state.mirror) keys.push('H', 'Hu', 'D', 'T');
  if (state.mirrorSpine) keys.push('S');
  if (!keys.length) return [];
  for (const k of keys) state.design[to][k] = F.mirror(state.design[from][k]);
  if (state.mirrorSpine) state.design[to].off = state.design[from].off || 0;
  return constrainAll([to]);
}
/** 眉尾对齐尾向线：两侧眉尾各自滑到本侧"鼻翼外缘—外眼角延长线"上，高度不变（文档：左右各自对应） */
function snapTails() {
  const F = frameFrom(state.base);
  for (const s of SIDES) {
    const b = state.base.sides[s];
    const T = F.toW(s, state.design[s].T), a = F.toW(s, b.alar), o = F.toW(s, b.outer);
    if (Math.abs(o.v - a.v) < 1e-6) continue;
    const t = (T.v - a.v) / (o.v - a.v);
    state.design[s].T = F.fromW(s, { w: a.w + (o.w - a.w) * t, v: T.v });
  }
  pushConstraintLogs(constrainAll());
  render(); updateMeasure();
}
function pushConstraintLogs(logs) {
  const seen = new Set();
  for (const [s, c] of logs) {
    const key = s + c; if (seen.has(key)) continue; seen.add(key);
    state.constraintLog.unshift({ time: new Date().toISOString(), side: s, code: c });
  }
  state.constraintLog = state.constraintLog.slice(0, 30);
  renderLogs();
}

function currentStyle() { return state.style; }

// ---------- 画布工具 ----------
const CANVAS_FILTER_OK = (() => {
  if (new URLSearchParams(location.search).has('nofilter')) return false;
  try {
    const t = document.createElement('canvas'); t.width = t.height = 20;
    const c = t.getContext('2d'); c.filter = 'blur(3px)'; c.fillRect(8, 8, 4, 4);
    return c.getImageData(4, 10, 1, 1).data[3] > 0;
  } catch { return false; }
})();
function blurInto(dst, src, px, W) {
  if (px < 0.3) { dst.drawImage(src, 0, 0); return; }
  if (CANVAS_FILTER_OK) { dst.filter = `blur(${px.toFixed(2)}px)`; dst.drawImage(src, 0, 0); dst.filter = 'none'; return; }
  const off = W + 50;
  dst.save(); dst.shadowColor = state.color; dst.shadowBlur = px * 2; dst.shadowOffsetX = off;
  dst.drawImage(src, -off, 0); dst.restore();
}
function ensureSize(c, W, H) { if (c.width !== W) c.width = W; if (c.height !== H) c.height = H; }
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const easeIO = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
const easeBack = (t) => { const c1 = 1.70158, c3 = c1 + 1; return t <= 0 ? 0 : 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); };

function partialLine(c, pts, frac) {
  if (frac <= 0 || pts.length < 2) return;
  let total = 0; const segs = [];
  for (let i = 1; i < pts.length; i++) { const d = dist(pts[i - 1], pts[i]); segs.push(d); total += d; }
  let left = total * clamp01(frac);
  c.beginPath(); c.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length && left > 0; i++) {
    const d = segs[i - 1];
    if (d <= left) { c.lineTo(pts[i].x, pts[i].y); left -= d; }
    else { const p = lerpP(pts[i - 1], pts[i], left / d); c.lineTo(p.x, p.y); left = 0; }
  }
  c.stroke();
}
function haloLine(c, pts, frac, color, w, u, dash) {
  c.save();
  if (dash) c.setLineDash(dash.map((x) => x * u));
  c.lineCap = 'round'; c.lineJoin = 'round';
  c.strokeStyle = 'rgba(255,255,255,.55)'; c.lineWidth = w + 1.6 * u; partialLine(c, pts, frac);
  c.strokeStyle = color; c.lineWidth = w; partialLine(c, pts, frac);
  c.restore();
}
/** 渐细线（02 版：中间粗、两端细）。按全长定粗细，展开动画时形状不变 */
function taperPoly(pts, frac, w) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
  const total = cum[cum.length - 1] || 1, end = total * clamp01(frac);
  const P = [], Wd = [];
  for (let i = 0; i < pts.length; i++) {
    if (cum[i] <= end) { P.push(pts[i]); Wd.push(cum[i] / total); continue; }
    const d = cum[i] - cum[i - 1] || 1; P.push(lerpP(pts[i - 1], pts[i], (end - cum[i - 1]) / d)); Wd.push(end / total); break;
  }
  if (P.length < 2) return null;
  const L = [], Rr = [];
  for (let i = 0; i < P.length; i++) {
    const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)];
    const t = norm(sub(b, a)), n = { x: -t.y, y: t.x };
    const hw = (w / 2) * (0.18 + 0.82 * Math.pow(Math.sin(Math.PI * Wd[i]), 0.7));
    L.push(add(P[i], mul(n, hw))); Rr.push(add(P[i], mul(n, -hw)));
  }
  return [...L, ...Rr.reverse()];
}
function taperLine(c, pts, frac, color, w, u, halo = true) {
  const fill = (poly, col) => { c.beginPath(); poly.forEach((q, i) => (i ? c.lineTo(q.x, q.y) : c.moveTo(q.x, q.y))); c.closePath(); c.fillStyle = col; c.fill(); };
  if (halo) { const h = taperPoly(pts, frac, w + 1.4 * u); if (h) fill(h, 'rgba(255,250,235,.5)'); }
  const p = taperPoly(pts, frac, w); if (p) fill(p, color);
}
function dotAt(c, p, r, fill, u, opts = {}) {
  if (r <= 0) return;
  c.beginPath(); c.arc(p.x, p.y, r, 0, Math.PI * 2);
  if (opts.hollow) { c.lineWidth = 2.4 * u; c.strokeStyle = '#fff'; c.stroke(); c.lineWidth = 1.6 * u; c.strokeStyle = fill; c.stroke(); }
  else { c.fillStyle = fill; c.fill(); c.lineWidth = 1.5 * u; c.strokeStyle = '#fff'; c.stroke(); }
}
function label(c, p, text, color, u, dx = 8, dy = -8) {
  c.save();
  c.font = `${12 * u}px -apple-system, "PingFang SC", sans-serif`;
  c.lineWidth = 3 * u; c.strokeStyle = 'rgba(255,255,255,.85)'; c.lineJoin = 'round';
  c.strokeText(text, p.x + dx * u, p.y + dy * u);
  c.fillStyle = color; c.fillText(text, p.x + dx * u, p.y + dy * u);
  c.restore();
}

const COL = { gray: '#7c7c7c', line: 'rgba(40,36,34,.8)', lower: '#16a34a', upper: '#0d9488', D: '#1e3a8a', spine: '#dc2626', peakAxis: '#38bdf8' };

/** 几何叠加层（图像坐标） */
function drawOverlay(c, G, F, o, u) {
  const base = state.base, P = o.prog, L = o.layers, lab = o.labels;
  const ext = (A, B, t) => add(A, mul(sub(B, A), t));
  // 9. 比例线
  if (L.lines && P.s9 > 0) {
    const p = P.s9, w = 0.8 * u;
    const lipV = F.toLocal(base.lip).v;
    haloLine(c, [F.toImage({ u: 0, v: lipV - F.scale * 0.05 }), add(base.O, mul(F.ey, F.scale * 0.95))], p, COL.line, w, u);
    haloLine(c, [add(base.O, mul(F.ex, -F.scale * 0.72)), add(base.O, mul(F.ex, F.scale * 0.72))], p, COL.line, w, u);
    for (const s of SIDES) {
      const b = base.sides[s], g = G[s];
      haloLine(c, [base.lip, ext(base.lip, g.T, 1.12)], p, COL.line, w, u); // V 形对称三角
      const td = sub(b.outer, b.alar), t = dot(sub(g.T, b.alar), td) / dot(td, td) * 1.12;
      haloLine(c, [b.alar, ext(b.alar, b.outer, t)], p, COL.line, w, u, [5, 4]); // 尾向线
      haloLine(c, [b.inner, b.outer], p, COL.line, w, u); // 眼轴
    }
    if (lab && p >= 1) { label(c, add(base.O, mul(F.ey, F.scale * 0.9)), '中轴', COL.line, u); }
  }
  // 8. 基准锚点
  if (L.anchors && P.s8 > 0) {
    const pop = (i) => easeBack(clamp01(P.s8 * 1.6 - i * 0.08));
    dotAt(c, base.O, 4.5 * u * pop(0), COL.gray, u);
    dotAt(c, base.lip, 4.5 * u * pop(1), COL.gray, u);
    let i = 2;
    for (const s of SIDES) {
      const b = base.sides[s];
      for (const p of [b.inner, b.outer, b.alar]) dotAt(c, p, 3.8 * u * pop(i++), COL.gray, u);
      dotAt(c, b.C, 3.8 * u * pop(i++), COL.gray, u, { hollow: true });
    }
    if (lab && P.s8 >= 1) {
      label(c, base.O, 'O 原点', COL.gray, u, 6, 14);
      label(c, base.lip, '-1 唇点', COL.gray, u, 8, 4);
      const b = base.sides.imgLeft;
      label(c, b.inner, '内角', COL.gray, u, 2, 14); label(c, b.outer, '外角', COL.gray, u, -30, 14);
      label(c, b.alar, '鼻翼', COL.gray, u, -34, 4); label(c, b.C, 'C 眉心', COL.gray, u, -18, 16);
    }
  }
  for (const s of SIDES) {
    const g = G[s];
    // 10. 绿色下缘
    if (L.lower && P.s10 > 0) {
      taperLine(c, g.lower, P.s10, COL.lower, 1.7 * u, u);
      dotAt(c, g.H, 4.5 * u * easeBack(clamp01(P.s10 * 3)), COL.lower, u);
      if (P.s10 >= 1) dotAt(c, g.T, 4.5 * u, COL.lower, u, { hollow: true });
    }
    // 11. 眉峰与上轮廓
    if (L.upper && P.s11 > 0) {
      dotAt(c, g.D, 4.5 * u * easeBack(clamp01(P.s11 * 2.5)), COL.D, u);
      taperLine(c, [g.Htop, ...g.upper.slice(1)], P.s11, COL.upper, 1.4 * u, u);
      if (P.s11 >= 1) dotAt(c, g.Hu, 3.2 * u, COL.upper, u);
    }
    // 12. 眉脊（高潮：脉冲光晕）
    if (L.spine && P.s12 > 0) {
      const pulse = P.s12 < 1 ? 1 + 0.6 * Math.sin(P.s12 * Math.PI) : 1;
      c.save(); c.globalAlpha = 0.2; taperLine(c, g.spine, P.s12, COL.spine, Math.max(3 * u, g.spineWidth * 0.6) * pulse, u, false); c.restore();
      taperLine(c, g.spine, P.s12, COL.spine, Math.max(1.8 * u, g.spineWidth * 0.18), u);
      dotAt(c, g.S, 4.5 * u * easeBack(clamp01(P.s12 * 2.5)), COL.spine, u);
    }
    // 13. 两轴
    if (L.axes && P.s13 > 0) {
      if (g.peakAxis) { haloLine(c, [g.T, g.peakAxis.pt], P.s13, COL.peakAxis, 0.9 * u, u); if (P.s13 >= 1) dotAt(c, g.peakAxis.pt, 4 * u, COL.peakAxis, u); }
      if (g.spineAxis) { haloLine(c, [g.T, g.spineAxis.pt], P.s13, COL.spine, 0.9 * u, u, [6, 4]); if (P.s13 >= 1) dotAt(c, g.spineAxis.pt, 4 * u, COL.spine, u, { hollow: true }); }
    }
    // 轮廓刻度 1–6（02 版第 15 页）
    if (L.ticks && P.s11 >= 1 && o.ticks !== false) {
      for (const t of contourTicks(g)) {
        const top = add(t.up, mul(g.nUp, 2.5 * u)), bot = t.low;
        haloLine(c, [bot, top], 1, 'rgba(120,90,20,.75)', 0.7 * u, u, [2, 2]);
        if (lab) { c.save(); c.font = `${10 * u}px sans-serif`; c.textAlign = 'center'; c.fillStyle = '#8a6410'; const q = add(t.up, mul(g.nUp, 9 * u)); c.fillText(String(t.n), q.x, q.y); c.restore(); }
      }
    }
  }
  if (lab) {
    const g = G.imgLeft;
    if (L.lower && P.s10 >= 1) { label(c, g.H, 'A 眉头', COL.lower, u, 6, 16); label(c, g.T, 'B 眉尾', COL.lower, u, -46, 16); }
    if (L.upper && P.s11 >= 1) { label(c, g.D, 'D 眉峰', COL.D, u, -18, -10); label(c, g.Hu, '上眉头', COL.upper, u, -40, -6); }
    if (L.spine && P.s12 >= 1) label(c, g.S, '脊点', COL.spine, u, 8, 4);
    if (L.axes && P.s13 >= 1) {
      if (g.peakAxis) label(c, g.peakAxis.pt, '2 峰轴', '#0284c7', u, 8, -6);
      if (g.spineAxis) label(c, g.spineAxis.pt, '1 脊轴', COL.spine, u, 8, 14);
    }
  }
}

// 拖动点：H 眉头 / Hu 上眉头（半固定，小点）/ D 眉峰 / S 脊点 / T 眉尾 / Hm 脊线起点（拖动 = 脊线高低）
const HANDLE_STYLE = { H: [COL.lower, false, 7], Hu: [COL.upper, false, 5.5], D: [COL.D, false, 7], S: [COL.spine, false, 7], T: [COL.lower, true, 7.5], Hm: [COL.spine, true, 5] };
const HANDLE_KEYS = ['H', 'Hu', 'Hm', 'D', 'S', 'T'];
const HANDLE_NAME = { H: '眉头', Hu: '上眉头', Hm: '脊线起点', D: '眉峰', S: '脊点', T: '眉尾' };
const handlePt = (g, k) => (k === 'Hm' ? g.Hmid : g[k]);
function drawHandles(c, G, u, alpha = 1) {
  c.save(); c.globalAlpha = alpha;
  for (const s of SIDES) for (const k of HANDLE_KEYS) {
    const [col, hollow, r] = HANDLE_STYLE[k];
    const p = handlePt(G[s], k);
    if (state.sel && state.sel.side === s && state.sel.key === k && alpha >= 1) {
      c.beginPath(); c.arc(p.x, p.y, (r + 5) * u, 0, Math.PI * 2); c.lineWidth = 1.6 * u; c.strokeStyle = '#e0a82e'; c.setLineDash([3 * u, 2 * u]); c.stroke(); c.setLineDash([]);
    }
    if (hollow) { dotAt(c, p, r * u, col, u, { hollow: true }); c.lineWidth = 2.4 * u; c.strokeStyle = col; c.beginPath(); c.arc(p.x, p.y, r * u, 0, Math.PI * 2); c.stroke(); }
    else dotAt(c, p, r * u, col, u);
  }
  c.restore();
}
function calibPoints() {
  const b = state.base, out = [['O', null, b.O], ['lip', null, b.lip]];
  for (const s of SIDES) for (const k of ['inner', 'outer', 'alar', 'C']) out.push([k, s, b.sides[s][k]]);
  return out;
}
function drawCalib(c, u) {
  for (const [, , p] of calibPoints()) {
    c.beginPath(); c.arc(p.x, p.y, 9 * u, 0, Math.PI * 2);
    c.lineWidth = 1.5 * u; c.strokeStyle = '#fff'; c.setLineDash([3 * u, 3 * u]); c.stroke(); c.setLineDash([]);
    dotAt(c, p, 4.5 * u, '#555', u);
  }
}

/** 渲染一帧。o: { vp, k, prog, layers, labels, handles, handlesAlpha, calib, compare, split, hairAlpha, unit, caption, watermark } */
function renderScene(target, o) {
  const { vp, k } = o;
  const W = Math.round(vp.w * k), H = Math.round(vp.h * k);
  ensureSize(target, W, H);
  for (const x of [layerC, blurC, hairC]) ensureSize(x, W, H);
  const c = target.getContext('2d');
  const m = [k, 0, 0, k, -vp.x * k, -vp.y * k];
  c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, W, H);
  c.setTransform(...m); c.drawImage(state.img, 0, 0);
  const F = frameFrom(state.base);
  const G = {}; for (const s of SIDES) G[s] = buildBrow(state.base, F, s, state.design[s], state.params);

  const l3 = o.layers.l3 ? o.prog.s14 : 0;
  if (l3 > 0) {
    const st = currentStyle();
    const lc = layerC.getContext('2d'), hc = hairC.getContext('2d'), bc = blurC.getContext('2d');
    for (const x of [lc, hc, bc]) { x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, W, H); }
    lc.setTransform(...m); hc.setTransform(...m);
    for (const s of SIDES) { drawPowder(lc, G[s], st, state.color); drawHair(hc, G[s], st, state.color, s === 'imgLeft' ? 7 : 13); }
    blurInto(bc, layerC, (0.05 + 0.2 * state.soft) * G.imgLeft.th * k, W);
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.save();
    if (o.compare) { const sx = o.split * W; c.beginPath(); c.rect(sx, 0, W - sx, H); c.clip(); }
    const a = state.opacity * l3;
    c.globalCompositeOperation = 'multiply';
    c.globalAlpha = a; c.drawImage(blurC, 0, 0);
    c.globalAlpha = a * o.hairAlpha; c.drawImage(hairC, 0, 0);
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = a * 0.25; c.drawImage(blurC, 0, 0);
    c.globalAlpha = a * 0.3 * o.hairAlpha; c.drawImage(hairC, 0, 0);
    c.restore();
  }
  const u = o.unit / k;
  c.setTransform(...m);
  drawOverlay(c, G, F, o, u);
  if (o.handles && o.layers.handles) drawHandles(c, G, u, o.handlesAlpha ?? 1);
  if (o.calib) drawCalib(c, u);
  if (o.outline) for (const sd of SIDES) {
    c.beginPath(); G[sd].outline.forEach((q, i) => (i ? c.lineTo(q.x, q.y) : c.moveTo(q.x, q.y))); c.closePath();
    c.lineWidth = 1.2 * u; c.strokeStyle = 'rgba(224,168,46,.95)'; c.stroke();
  }
  c.setTransform(1, 0, 0, 1, 0, 0);
  const U = o.unit;
  if (o.compare) {
    const sx = o.split * W;
    c.fillStyle = '#fff'; c.fillRect(sx - 1.5 * U, 0, 3 * U, H);
    c.font = `${14 * U}px sans-serif`; c.textAlign = 'center';
    c.fillStyle = 'rgba(0,0,0,.55)'; c.fillRect(sx - 66 * U, 8 * U, 132 * U, 24 * U);
    c.fillStyle = '#fff'; c.fillText('原眉 ◀ ▶ 设计', sx, 25 * U);
    c.textAlign = 'start';
  }
  if (o.caption) {
    c.font = `bold ${14 * U}px -apple-system, "PingFang SC", sans-serif`;
    const tw = c.measureText(o.caption).width;
    c.fillStyle = 'rgba(58,46,40,.82)'; c.fillRect(10 * U, 10 * U, tw + 20 * U, 28 * U);
    c.fillStyle = '#fff'; c.fillText(o.caption, 20 * U, 29 * U);
  }
  if (o.watermark) {
    c.font = `${13 * U}px -apple-system, "PingFang SC", sans-serif`; c.textAlign = 'right';
    c.lineWidth = 3 * U; c.strokeStyle = 'rgba(0,0,0,.35)'; c.strokeText(o.watermark, W - 12 * U, H - 12 * U);
    c.fillStyle = 'rgba(255,255,255,.92)'; c.fillText(o.watermark, W - 12 * U, H - 12 * U);
    c.textAlign = 'start';
  }
  return { vp, k, G, F };
}

// ---------- 视野 ----------
function fitBox(pts, padX, padTop, padBottom, aspect) {
  const W = state.img.width, H = state.img.height;
  let x0 = Math.min(...pts.map((p) => p.x)), x1 = Math.max(...pts.map((p) => p.x));
  let y0 = Math.min(...pts.map((p) => p.y)), y1 = Math.max(...pts.map((p) => p.y));
  const w0 = x1 - x0;
  x0 -= w0 * padX; x1 += w0 * padX; y0 -= w0 * padTop; y1 += w0 * padBottom;
  let w = x1 - x0, h = y1 - y0;
  if (aspect) { if (w / h > aspect) { const nh = w / aspect; y0 -= (nh - h) / 2; h = nh; } else { const nw = h * aspect; x0 -= (nw - w) / 2; w = nw; } }
  w = Math.min(w, W); h = Math.min(h, H);
  x0 = Math.max(0, Math.min(W - w, x0)); y0 = Math.max(0, Math.min(H - h, y0));
  return { x: x0, y: y0, w, h };
}
function computeViewport(view) {
  const F = frameFrom(state.base), b = state.base;
  const G = SIDES.map((s) => buildBrow(b, F, s, state.design[s], state.params));
  if (view === 'brow') {
    const pts = [];
    for (const g of G) pts.push(...g.outline);
    for (const s of SIDES) pts.push(b.sides[s].outer, b.sides[s].inner, b.sides[s].iris.c);
    return fitBox(pts, 0.1, 0.18, 0.12, null);
  }
  const top = add(b.O, mul(F.ey, F.scale * 0.85));
  const pts = [b.lip, top, ...G.map((g) => g.T), ...SIDES.map((s) => b.sides[s].alar)];
  return fitBox(pts, 0.12, 0.05, 0.12, 3 / 4);
}
function displayUnit() { const r = cv.getBoundingClientRect(); return r.width ? cv.width / r.width : 1; }

let rafPending = false;
function render() {
  if (!state.design || state.recording) return;
  if (state.anim) return; // 动画循环自己负责绘制
  const vp = state.lockedVp || computeViewport(state.view);
  const k = Math.min(3, Math.max(0.5, 1200 / vp.w));
  state.vp = renderScene(cv, {
    vp, k, prog: FULL, layers: state.layers, labels: state.labels && state.mode === 'pro',
    handles: !state.lockL2, calib: state.calibrate && state.mode === 'pro',
    compare: state.compare, split: state.split, hairAlpha: state.hairAlpha, unit: displayUnit(),
  });
  const u = displayUnit();
  if (Math.abs(u - (state._lastUnit || 0)) > 0.01) { state._lastUnit = u; requestAnimationFrame(render); }
}
function scheduleRender() { if (rafPending) return; rafPending = true; requestAnimationFrame(() => { rafPending = false; render(); }); }

function fadeHairTo(target, ms = 300) {
  const from = state.hairAlpha, t0 = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - t0) / ms);
    state.hairAlpha = from + (target - from) * t; render();
    if (t < 1 && !state.drag) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// ---------- L4 展开动画 ----------
function progAt(t) {
  const p = {}; let caption = '';
  STAGES.forEach(([k, s, d, cap], i) => { p[k] = easeIO(clamp01((t - s) / d)); if (t >= s) caption = `${i + 8}. ${cap}`; });
  return { p, caption };
}
function playAnim() {
  if (!state.design) return;
  stopAnim();
  const vp = computeViewport(state.view), k = Math.min(3, Math.max(0.5, 1200 / vp.w));
  state.anim = { t0: performance.now(), vp, k };
  $('#play').textContent = '■ 停止';
  const loop = (now) => {
    if (!state.anim) return;
    const t = ((now - state.anim.t0) / 1000) * state.speed;
    const { p, caption } = progAt(t);
    state.vp = renderScene(cv, {
      vp, k, prog: p, layers: ALL_ON, labels: state.labels, handles: true, handlesAlpha: p.s15,
      hairAlpha: 1, unit: displayUnit(), caption: state.labels ? caption : '',
    });
    if (t < ANIM_LEN) state.anim.raf = requestAnimationFrame(loop); else stopAnim();
  };
  state.anim.raf = requestAnimationFrame(loop);
}
function stopAnim() {
  if (!state.anim) return;
  cancelAnimationFrame(state.anim.raf); state.anim = null;
  $('#play').textContent = '▶ 展开演示';
  render();
}

// ---------- 录制短视频 ----------
function pickMime() {
  if (!window.MediaRecorder) return null;
  for (const t of ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']) {
    if (MediaRecorder.isTypeSupported(t)) return t;
  }
  return null;
}
async function recordVideo() {
  if (!state.design || state.recording) return;
  const mime = pickMime();
  const rec = document.createElement('canvas'); rec.id = 'recCanvas';
  if (!mime || !rec.captureStream) {
    showModal({ tip: '这台设备的浏览器不支持直接录制视频。请打开手机自带"屏幕录制"，再点"展开演示"录屏。' });
    return;
  }
  stopAnim();
  document.body.appendChild(rec);
  const vp = computeViewport('face'); const k = 720 / vp.w; const U = 720 / 400;
  const wm = ($('#watermark').value.trim() || '') + ' · 效果图仅供参考';
  const frame = (o) => renderScene(rec, { vp, k, unit: U, hairAlpha: 1, watermark: wm, ...o });
  frame({ prog: Object.fromEntries(STAGES.map(([k2]) => [k2, 0])), layers: ALL_ON, labels: true });
  const stream = rec.captureStream(30);
  const mr = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 5e6 });
  const chunks = [];
  mr.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const done = new Promise((res) => { mr.onstop = res; });
  state.recording = true;
  mr.start(250);
  const T1 = ANIM_LEN / state.speed, T2 = 3.2, T3 = 1.6, total = T1 + T2 + T3;
  const t0 = performance.now();
  const ctx = cv.getContext('2d');
  await new Promise((resolve) => {
    const loop = (now) => {
      const t = (now - t0) / 1000;
      if (t < T1) {
        const { p, caption } = progAt(t * state.speed);
        frame({ prog: p, layers: ALL_ON, labels: true, handles: true, handlesAlpha: p.s15, caption });
      } else if (t < T1 + T2) {
        const x = (t - T1) / T2;
        const split = x < 0.5 ? 1 - easeIO(x * 2) * 0.98 : 0.02 + easeIO((x - 0.5) * 2) * 0.48;
        frame({ prog: FULL, layers: MODE_LAYERS.client, compare: true, split, caption: '前后对比' });
      } else {
        frame({ prog: FULL, layers: MODE_LAYERS.client, caption: $('#watermark').value.trim() || '眉型设计' });
      }
      ensureSize(cv, rec.width, rec.height); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(rec, 0, 0);
      setStatus(`录制中 ${Math.min(100, Math.round((t / total) * 100))}%`);
      if (t < total) requestAnimationFrame(loop); else resolve();
    };
    requestAnimationFrame(loop);
  });
  mr.stop(); await done;
  stream.getTracks().forEach((tr) => tr.stop());
  rec.remove();
  state.recording = false;
  setStatus('录制完成');
  render();
  const blob = new Blob(chunks, { type: mime.split(';')[0] });
  const ext = mime.includes('mp4') ? 'mp4' : 'webm';
  window.__brow.lastVideo = { size: blob.size, type: blob.type };
  showModal({ video: blob, name: `眉型展开_${Date.now()}.${ext}`, tip: ext === 'webm' ? '已生成 webm 视频。部分 App 不支持 webm，可先用剪映等工具转换。' : '视频已生成，可分享或保存。' });
}

// ---------- 导出图片 ----------
function makeCompare() {
  const after = document.createElement('canvas');
  const vp = computeViewport('face');
  const k = Math.min(2, 1000 / vp.w);
  renderScene(after, { vp, k, prog: FULL, layers: MODE_LAYERS.client, handles: false, hairAlpha: 1, unit: 1 });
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
  const name = state.tplKey ? TEMPLATES[state.tplKey].name : '我的模板';
  c.fillText(`设计后 · ${name} · ${STYLES[state.styleKey]?.name || ''}`, W * 1.5 + pad * 2, H + pad + bar * 0.62);
  const wm = $('#watermark').value.trim();
  if (wm) {
    c.font = `${Math.round(bar * 0.32)}px sans-serif`; c.textAlign = 'right';
    c.fillStyle = 'rgba(255,255,255,.85)'; c.fillText(wm + ' · 效果图仅供参考', out.width - pad * 2, H - pad);
  }
  return out;
}
function designImage() {
  const c = document.createElement('canvas');
  const vp = computeViewport('face');
  renderScene(c, { vp, k: Math.min(2, 800 / vp.w), prog: FULL, layers: MODE_LAYERS.client, handles: false, hairAlpha: 1, unit: 1 });
  return c;
}
const toBlob = (c, q = 0.88) => new Promise((res) => c.toBlob(res, 'image/jpeg', q));

function showModal({ img, video, name, tip }) {
  const m = $('#modal'), im = $('#modalImg'), vd = $('#modalVideo');
  im.hidden = !img; vd.hidden = !video;
  $('#modalTip').innerHTML = tip || '';
  let blobP = null, url = null;
  if (img) { url = img.toDataURL('image/jpeg', 0.92); im.src = url; blobP = toBlob(img, 0.92); }
  if (video) { url = URL.createObjectURL(video); vd.src = url; blobP = Promise.resolve(video); }
  $('#modalDownload').hidden = !url;
  $('#modalDownload').onclick = () => { const a = document.createElement('a'); a.download = name; a.href = url; a.click(); };
  const share = $('#modalShare'); share.hidden = true;
  blobP?.then((blob) => {
    if (!blob) return;
    const file = new File([blob], name, { type: blob.type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      share.hidden = false;
      share.onclick = () => navigator.share({ files: [file], title: '眉型设计' }).catch(() => {});
    }
  });
  m.hidden = false;
}

// ---------- 交互 ----------
function toImage(e) {
  const r = cv.getBoundingClientRect();
  const cx = (e.clientX - r.left) * (cv.width / r.width), cy = (e.clientY - r.top) * (cv.height / r.height);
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
  if (state.recording) return;
  if (state.anim) { stopAnim(); return; }
  if (!state.design) return;
  const p = toImage(e);
  const hit = (16 * displayUnit()) / state.vp.k;
  let best = null;
  const consider = (d0, obj) => { if (d0 < hit && (!best || d0 < best.d)) best = { ...obj, d: d0 }; };
  if (state.calibrate && state.mode === 'pro') {
    for (const [key, side, pt] of calibPoints()) consider(dist(p, pt), { type: 'calib', key, side, from: { ...pt } });
  }
  if (!best && !state.lockL2 && state.layers.handles) {
    for (const s of SIDES) for (const key of HANDLE_KEYS) consider(dist(p, handlePt(state.vp.G[s], key)) * (key === 'Hu' || key === 'Hm' ? 1.15 : 1), { type: 'point', side: s, key, last: p });
  }
  if (!best && state.compare) {
    const { vp } = state.vp;
    if (Math.abs(p.x - (vp.x + state.split * vp.w)) < hit) best = { type: 'split' };
  }
  if (!best && !state.lockL2) for (const s of SIDES) if (pointInPoly(p, state.vp.G[s].outline)) best = { type: 'body', side: s, last: p };
  if (!best) return;
  state.drag = { ...best, logs: [] };
  if (best.type === 'point') { state.sel = { side: best.side, key: best.key }; renderSel(); }
  state.lockedVp = state.vp.vp;
  if ((best.type === 'point' || best.type === 'body') && state.fadeDrag) state.hairAlpha = 0.15;
  cv.setPointerCapture(e.pointerId); cv.style.cursor = 'grabbing';
});
cv.addEventListener('pointermove', (e) => {
  const dr = state.drag; if (!dr) return;
  const p = toImage(e);
  if (dr.type === 'split') { const { vp } = state.vp; state.split = Math.min(0.98, Math.max(0.02, (p.x - vp.x) / vp.w)); }
  else if (dr.type === 'calib') {
    if (dr.side) state.base.sides[dr.side][dr.key] = p; else state.base[dr.key] = p;
  } else {
    const dx = p.x - dr.last.x, dy = p.y - dr.last.y; dr.last = p;
    if (dr.type === 'point') movePoint(dr.side, dr.key, { x: dx, y: dy }, dr.logs);
    else { const d = state.design[dr.side]; for (const k of KEYS) d[k] = { x: d[k].x + dx, y: d[k].y + dy }; dr.logs.push(...constrainAll([dr.side]), ...symmetrize(dr.side)); }
  }
  scheduleRender(); updateMeasure();
});
/** 移动一个点（图像坐标增量）。眉头带动上眉头；眉峰可绑定脊点；Hm = 脊线起点只改高低 off */
function movePoint(side, key, dv, logs = []) {
  const d = state.design[side];
  const shift = (k) => { d[k] = add(d[k], dv); };
  if (key === 'Hm') {
    const g = buildBrow(state.base, frameFrom(state.base), side, d, state.params);
    d.off = (d.off || 0) + dot(dv, g.nUp);
  } else {
    shift(key);
    if (key === 'H') shift('Hu');
    if (key === 'D' && state.bindDS) shift('S');
    if (key === 'S' && state.bindDS) shift('D');
  }
  logs.push(...constrainAll([side]), ...symmetrize(side));
  return logs;
}
const endDrag = () => {
  const dr = state.drag; if (!dr) return;
  state.drag = null; state.lockedVp = null; cv.style.cursor = 'grab';
  if (dr.type === 'calib') {
    const to = dr.side ? state.base.sides[dr.side][dr.key] : state.base[dr.key];
    state.calibLog.unshift({ time: new Date().toISOString(), point: dr.key, side: dr.side, from: dr.from, to: { ...to } });
    renderLogs();
  }
  if (dr.logs?.length) pushConstraintLogs(dr.logs);
  if (state.hairAlpha < 1) fadeHairTo(1); else render();
  updateMeasure();
};
cv.addEventListener('pointerup', endDrag);
cv.addEventListener('pointercancel', endDrag);
window.addEventListener('resize', () => render());

// ---------- 面板 ----------
const fmt = (x, d = 1) => (x == null ? '—' : x.toFixed(d));
function updateMeasure() {
  if (!state.design) return;
  const m = measure(state.base, state.design, state.params);
  const rows = [
    ['眉长 右 / 左', `${fmt(m.length.imgLeft)} / ${fmt(m.length.imgRight)} mm`],
    ['眉头间距', `${fmt(m.headGap)} mm`],
    ['唇点偏离中轴', `${fmt(m.lipOff)} mm`, m.lipOff > 3],
    ['眉峰高低差', `${fmt(m.peakDiff)} mm`, m.peakDiff > 1.5],
    ['峰轴交点差（点 2）', m.peakAxisDiff == null ? '—' : `${fmt(m.peakAxisDiff)} mm`, m.peakAxisDiff > 2],
    ['脊轴交点差（点 1）', m.spineAxisDiff == null ? '—' : `${fmt(m.spineAxisDiff)} mm`, m.spineAxisDiff > 2],
  ];
  for (const s of SIDES) {
    const x = m.sides[s], n = SIDE_NAME[s];
    rows.push([`${n} 眉眼距（瞳孔上方）`, `${fmt(x.browEye)} mm ≈ ${fmt(x.browEyeIris)} 个瞳孔`]);
    rows.push([`${n} 眉尾偏离尾向线`, `${fmt(x.tailOff)} mm`, x.tailOff > 2]);
    rows.push([`${n} 眉尾`, x.tailDrop > 1 ? `低于眉头 ${fmt(x.tailDrop)} mm` : '不低于眉头', x.tailDrop > 1]);
  }
  $('#measure').innerHTML = rows.map(([a, b, w]) => `<tr><td>${a}</td><td class="${w ? 'warn' : ''}">${b}</td></tr>`).join('');
  state.lastMeasure = m;
}
function renderLogs() {
  $('#clog').innerHTML = state.constraintLog.length
    ? state.constraintLog.slice(0, 12).map((l) => `<li>${l.time.slice(11, 19)} ${SIDE_NAME[l.side]}：${CONSTRAINT_TEXT[l.code]}</li>`).join('')
    : '<li>暂无</li>';
  $('#calLog').innerHTML = state.calibLog.length
    ? state.calibLog.slice(0, 12).map((l) => `<li>${l.time.slice(11, 19)} ${l.side ? SIDE_NAME[l.side] : ''}${({ O: '原点', lip: '唇点', inner: '内角', outer: '外角', alar: '鼻翼', C: '眉心' })[l.point]}：移动 ${fmt(dist(l.from, l.to) * state.base.mmPerPx)} mm</li>`).join('')
    : '<li>未校准（使用 AI 自动定位）</li>';
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function loadMyTemplates() { try { return JSON.parse(localStorage.getItem(MY_TPL_KEY)) || []; } catch { return []; } }
function refreshChips() {
  $('#tplList').innerHTML = Object.entries(TEMPLATES).map(([k, t]) =>
    `<button data-k="${k}" class="${state.tplKey === k ? 'on' : ''}">${t.name}<small>${t.face}</small></button>`).join('');
  $('#styleList').innerHTML = Object.entries(STYLES).map(([k, s]) =>
    `<button data-k="${k}" class="${state.styleKey === k ? 'on' : ''}">${s.name}<small>${s.tag}</small></button>`).join('');
  const mine = loadMyTemplates();
  $('#myTplList').innerHTML = mine.length
    ? mine.map((t) => `<button data-id="${t.id}" class="${state.myTplId === t.id ? 'on' : ''}">${esc(t.name)}<span class="del" data-del="${t.id}">×</span></button>`).join('')
    : '<span class="hint">满意的设计存下来，下次一键套用到新客人脸上（按骨相比例换算）</span>';
  $('#defects').innerHTML = Archive.DEFECTS.map((d) => {
    const lv = state.defects[d] || 0;
    return `<button data-d="${d}" class="lv${lv}">${d}${lv ? '·' + Archive.LEVELS[lv] : ''}</button>`;
  }).join('');
}
function setRange(id, v) { const el = $(id); el.value = v; showVal(el); }
function showVal(el) {
  const o = el.parentElement.querySelector('output'); if (!o) return;
  const sc = Number(el.dataset.scale || 1); o.textContent = sc === 1 ? el.value : (Number(el.value) / sc).toFixed(1);
}
/** 每个滑杆两侧加 − / ＋（02 版：所有参数可精细调节），长按连续调整 */
function addSteppers() {
  for (const el of $$('.row > input[type=range]')) {
    const wrap = document.createElement('span'); wrap.className = 'stepper';
    el.replaceWith(wrap);
    const mk = (t, dir) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = t; b.className = 'step'; b.dataset.dir = dir;
      let timer = null, rep = null;
      const once = () => { const st = Number(el.step) || 1; el.value = Number(el.value) + dir * st; el.dispatchEvent(new Event('input', { bubbles: true })); };
      const stop = () => { clearTimeout(timer); clearInterval(rep); timer = rep = null; };
      b.addEventListener('pointerdown', (e) => { e.preventDefault(); once(); timer = setTimeout(() => { rep = setInterval(once, 70); }, 380); });
      for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, stop);
      return b;
    };
    const out = document.createElement('output');
    wrap.append(mk('−', -1), el, mk('＋', 1), out);
    el.addEventListener('input', () => showVal(el));
    showVal(el);
  }
}
function syncSideParams() {
  if (!state.design) return;
  const s = state.sel.side, F = frameFrom(state.base), d = state.design[s];
  const hu = dot(sub(d.Hu, d.H), F.ey) * state.base.mmPerPx;
  setRange('#pHeadUp', Math.round(hu * 10));
  const hh = dot(sub(d.Hu, d.H), F.ey) || 1;
  setRange('#pSpineOff', Math.round(((d.off || 0) / hh) * 100));
}
function renderSel() {
  const { side, key } = state.sel;
  $('#selName').textContent = `已选：${SIDE_NAME[side]} · ${HANDLE_NAME[key]}`;
  $('#selSide').innerHTML = SIDES.map((s) => `<button data-s="${s}" class="${s === side ? 'on' : ''}">${SIDE_NAME[s]}</button>`).join('')
    + HANDLE_KEYS.map((k) => `<button data-k="${k}" class="${k === key ? 'on' : ''}">${HANDLE_NAME[k]}</button>`).join('');
  $$('.side-name').forEach((e) => { e.textContent = SIDE_NAME[side]; });
  syncSideParams();
}
function syncControls() {
  if (state.params) {
    setRange('#pSpine', Math.round(state.params.spine * 100));
    setRange('#pLower', Math.round(state.params.lowerArc * 100));
    setRange('#pSharp', Math.round(state.params.sharp * 100));
  }
  setRange('#sCount', Math.round(state.style.count || 0));
  setRange('#sLength', Math.round(state.style.length * 100));
  setRange('#sWidth', Math.round(state.style.width * 100));
  setRange('#sCurl', Math.round(state.style.curl * 100));
  $('#color').value = state.color;
  setRange('#opacity', Math.round(state.opacity * 100));
  setRange('#soft', Math.round(state.soft * 100));
  $('#lockL2').checked = state.lockL2;
  $('#mirror').checked = state.mirror;
  $('#mirrorSpine').checked = state.mirrorSpine;
  $('#bindDS').checked = state.bindDS;
  $('#ticksOn').checked = !!state.layers.ticks;
  syncSideParams();
  $('#l2Controls').classList.toggle('locked', state.lockL2);
  $$('#colors button').forEach((b) => b.classList.toggle('on', b.dataset.c === state.color));
  $('#layerList').innerHTML = LAYERS.map(([k, n]) => `<label class="chk block"><input type="checkbox" data-layer="${k}" ${state.layers[k] ? 'checked' : ''}/> ${n}</label>`).join('');
}
function setMode(mode) {
  state.mode = mode;
  state.layers = { ...MODE_LAYERS[mode] };
  if (mode === 'client') { state.calibrate = false; $('#calibrate').checked = false; }
  document.body.classList.toggle('mode-client', mode === 'client');
  document.body.classList.toggle('mode-pro', mode === 'pro');
  $$('#modeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
  syncControls(); render();
}
function setTab(t) {
  $$('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
  $$('.tab').forEach((d) => { d.hidden = d.dataset.tab !== t; });
}

function onSlider(id, fn) { $(id).addEventListener('input', (e) => { fn(Number(e.target.value) / Number(e.target.dataset.scale || 100)); render(); updateMeasure(); }); }
const NUDGE = { up: [0, 1], down: [0, -1], left: [-1, 0], right: [1, 0] };
function nudge(dir) {
  if (!state.design || state.lockL2) return;
  const F = frameFrom(state.base), st = 0.2 / state.base.mmPerPx, [a, b] = NUDGE[dir];
  const dv = add(mul(F.ex, a * st), mul(F.ey, b * st));
  const logs = movePoint(state.sel.side, state.sel.key, dv);
  if (logs.length) pushConstraintLogs(logs);
  render(); updateMeasure(); syncSideParams();
}
function bindControls() {
  $('#colors').innerHTML = PIGMENTS.map(([n, c]) => `<button title="${n}" data-c="${c}" style="background:${c}"></button>`).join('');
  $('#tabs').addEventListener('click', (e) => { const t = e.target.dataset.tab; if (t) setTab(t); });
  $('#modeSeg').addEventListener('click', (e) => { const m = e.target.dataset.mode; if (m) setMode(m); });
  $('#viewSeg').addEventListener('click', (e) => {
    const v = e.target.dataset.view; if (!v) return;
    state.view = v; $$('#viewSeg button').forEach((b) => b.classList.toggle('on', b.dataset.view === v)); render();
  });
  $('#play').addEventListener('click', () => (state.anim ? stopAnim() : playAnim()));
  $('#compare').addEventListener('change', (e) => { state.compare = e.target.checked; render(); });
  // L2
  $('#tplList').addEventListener('click', (e) => { const k = e.target.closest('button')?.dataset.k; if (k && state.base && !state.lockL2) applyTemplate(k); });
  $('#lockL2').addEventListener('change', (e) => { state.lockL2 = e.target.checked; syncControls(); render(); });
  const relink = () => { if (state.design) { symmetrize(state.sel.side); render(); updateMeasure(); syncSideParams(); } };
  $('#mirror').addEventListener('change', (e) => { state.mirror = e.target.checked; relink(); });
  $('#mirrorSpine').addEventListener('change', (e) => { state.mirrorSpine = e.target.checked; relink(); });
  $('#bindDS').addEventListener('change', (e) => { state.bindDS = e.target.checked; });
  $('#ticksOn').addEventListener('change', (e) => { state.layers.ticks = e.target.checked; syncControls(); render(); });
  $('#nudge').addEventListener('click', (e) => { const n = e.target.dataset.n; if (n) nudge(n); });
  $('#selSide').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.s) state.sel.side = b.dataset.s; if (b.dataset.k) state.sel.key = b.dataset.k;
    renderSel(); render();
  });
  const sideEdit = (fn) => (v) => {
    if (!state.design || state.lockL2) return;
    const s = state.sel.side, F = frameFrom(state.base), d = state.design[s];
    fn(d, F, v);
    pushConstraintLogs([...constrainAll([s]), ...symmetrize(s)].map((x) => x));
  };
  onSlider('#pHeadUp', sideEdit((d, F, mm) => {
    const h = F.toLocal(d.H), r = F.toLocal(d.Hu);
    d.Hu = F.toImage({ u: r.u, v: h.v + mm / state.base.mmPerPx });
  }));
  onSlider('#pSpineOff', sideEdit((d, F, pct) => { d.off = pct * dot(sub(d.Hu, d.H), F.ey); }));
  $('#calibrate').addEventListener('change', (e) => { state.calibrate = e.target.checked; render(); });
  const P = (key) => (v) => { state.params[key] = v; constrainAll(); };
  onSlider('#pSpine', P('spine')); onSlider('#pLower', P('lowerArc')); onSlider('#pSharp', P('sharp'));
  $('#snapTail').addEventListener('click', () => { if (state.design && !state.lockL2) snapTails(); });
  $('#reset').addEventListener('click', () => { state.base = cloneBase(state.baseAuto); state.calibLog = []; renderLogs(); applyTemplate(state.tplKey || 'standard'); });
  $('#saveTpl').addEventListener('click', () => {
    if (!state.design) return;
    const name = prompt('模板名称（例如：野生眉-少女感）', `我的模板 ${loadMyTemplates().length + 1}`); if (!name) return;
    const list = loadMyTemplates();
    list.push({ id: Date.now(), name, norm: toNorm(state.base, state.design), params: { ...state.params }, styleKey: state.styleKey, style: { ...state.style }, color: state.color, opacity: state.opacity, soft: state.soft });
    localStorage.setItem(MY_TPL_KEY, JSON.stringify(list)); refreshChips();
  });
  $('#myTplList').addEventListener('click', (e) => {
    const del = e.target.dataset.del;
    if (del) { localStorage.setItem(MY_TPL_KEY, JSON.stringify(loadMyTemplates().filter((t) => String(t.id) !== del))); refreshChips(); return; }
    const t = loadMyTemplates().find((x) => String(x.id) === e.target.closest('button')?.dataset.id);
    if (!t || !state.base) return;
    if (!state.lockL2) { state.design = fromNorm(state.base, t.norm); state.params = { ...t.params }; constrainAll(); }
    Object.assign(state, { styleKey: t.styleKey, style: normalizeStyle(t.style), color: t.color, opacity: t.opacity, soft: t.soft, myTplId: t.id, tplKey: null });
    syncControls(); refreshChips(); render(); updateMeasure();
  });
  // L3
  $('#styleList').addEventListener('click', (e) => {
    const k = e.target.closest('button')?.dataset.k; if (!k) return;
    state.styleKey = k; state.style = normalizeStyle(STYLES[k]); syncControls(); refreshChips(); render();
  });
  const S = (key) => (v) => { state.style[key] = v; };
  onSlider('#sCount', (v) => { state.style.count = Math.round(v); if (v > 0) state.style.hair = Math.max(state.style.hair || 0, 0.8); }); onSlider('#sLength', S('length')); onSlider('#sWidth', S('width')); onSlider('#sCurl', S('curl'));
  $('#colors').addEventListener('click', (e) => { const c = e.target.dataset.c; if (c) { state.color = c; syncControls(); render(); } });
  $('#color').addEventListener('input', (e) => { state.color = e.target.value; syncControls(); render(); });
  onSlider('#opacity', (v) => { state.opacity = v; }); onSlider('#soft', (v) => { state.soft = v; });
  $('#fadeDrag').addEventListener('change', (e) => { state.fadeDrag = e.target.checked; });
  // L4
  $('#layerList').addEventListener('change', (e) => { const k = e.target.dataset.layer; if (k) { state.layers[k] = e.target.checked; render(); } });
  $('#showLabels').addEventListener('change', (e) => { state.labels = e.target.checked; render(); });
  $('#speed').addEventListener('change', (e) => { state.speed = Number(e.target.value); });
  // 导出
  $('#export').addEventListener('click', () => { if (state.design) showModal({ img: makeCompare(), name: `眉型设计_${Date.now()}.jpg`, tip: '📱 手机：<b>长按图片</b> → 存储到相册 / 保存图片' }); });
  $('#record').addEventListener('click', recordVideo);
  $('#modalClose').addEventListener('click', closeModal);
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
  // 照片
  $('#upload').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    $$('#thumbs img').forEach((i) => i.classList.remove('on'));
    state.recordId = null; state.refillMode = false; updateRecBanner();
    const url = URL.createObjectURL(f); await openPhoto(url); URL.revokeObjectURL(url); e.target.value = '';
  });
  bindArchive();
}
function closeModal() { $('#modal').hidden = true; const v = $('#modalVideo'); v.pause(); }

async function loadGallery() {
  const list = await (await fetch('samples/credits.json')).json();
  $('#thumbs').innerHTML = list.map((s, i) => `<img data-i="${i}" src="samples/${s.file}" alt="示例${i + 1}" title="${esc(s.person)} · ${esc(s.license)}" />`).join('');
  $('#thumbs').addEventListener('click', (e) => {
    const i = e.target.dataset.i; if (i === undefined) return;
    $$('#thumbs img').forEach((im) => im.classList.toggle('on', im.dataset.i === i));
    state.recordId = null; state.refillMode = false; updateRecBanner();
    openPhoto(`samples/${list[i].file}`);
  });
  return list;
}

// ---------- L5 档案 ----------
function snapshot(type, note) {
  const m = state.lastMeasure || measure(state.base, state.design, state.params);
  return {
    date: new Date().toISOString(), type, note, operator: $('#fOperator').value.trim(),
    L1: { base: cloneBase(state.base), calibrated: state.calibLog.length > 0, calibLog: state.calibLog.slice(), mirror: state.mirror, mirrorSpine: state.mirrorSpine, quality: state.quality?.items.map(({ key, level, value }) => ({ key, level, value })) },
    L2: {
      tplKey: state.tplKey, params: { ...state.params }, sides: cloneDesign(state.design, state.base), norm: toNorm(state.base, state.design),
      axes: { peakAxisDiffMm: m.peakAxisDiff, spineAxisDiffMm: m.spineAxisDiff }, metrics: m, constraintLog: state.constraintLog.slice(),
    },
    L3: { styleKey: state.styleKey, styleVersion: STYLES[state.styleKey]?.version, style: { ...state.style }, color: state.color, opacity: state.opacity, soft: state.soft },
  };
}
/** 还原档案版本。sameImage=true：同一张原图，四点与基准按原坐标还原；false：新照片，按骨相比例换算 */
function restoreVersion(v, sameImage) {
  if (sameImage) { state.base = cloneBase(v.L1.base); if (!state.base.nose) state.base.nose = cloneBase(state.baseAuto).nose; state.design = cloneDesign(v.L2.sides, state.base); state.calibLog = v.L1.calibLog?.slice() || []; }
  else state.design = fromNorm(state.base, v.L2.norm);
  state.params = { ...v.L2.params }; state.tplKey = v.L2.tplKey; state.mirror = v.L1.mirror ?? true; state.mirrorSpine = v.L1.mirrorSpine ?? state.mirror;
  Object.assign(state, { styleKey: v.L3.styleKey, style: normalizeStyle(v.L3.style), color: v.L3.color, opacity: v.L3.opacity, soft: v.L3.soft });
  constrainAll(); // 01 版存档没有上眉头，这里按默认值补齐
  syncControls(); refreshChips(); renderLogs(); render(); updateMeasure();
}
function formData() {
  return {
    name: $('#fName').value.trim(), operator: $('#fOperator').value.trim(), date: $('#fDate').value,
    refillDays: Number($('#fRefill').value) || 30,
    defects: Object.entries(state.defects).filter(([, l]) => l).map(([tag, level]) => ({ tag, level: Archive.LEVELS[level] })),
    strategy: $('#fStrategy').value.trim(), note: $('#fNote').value.trim(),
  };
}
function fillForm(r) {
  $('#fName').value = r.name || ''; $('#fOperator').value = r.operator || '';
  $('#fDate').value = (r.date || '').slice(0, 10); $('#fRefill').value = r.refillDays || 30;
  $('#fStrategy').value = r.strategy || ''; $('#fNote').value = r.note || '';
  state.defects = {}; for (const d of r.defects || []) state.defects[d.tag] = Archive.LEVELS.indexOf(d.level);
  $('#fConsent').checked = !!r.consent; refreshChips();
}
async function saveArchive(asVersion) {
  if (!state.design) return alert('请先打开一张照片');
  const f = formData();
  if (!f.name) return alert('请填写客人姓名');
  if (!$('#fConsent').checked) return alert('请先确认客人已同意在本机保存照片与方案');
  const type = state.refillMode ? 'refill' : 'design';
  const snap = snapshot(type, f.note);
  snap.designImg = await toBlob(designImage());
  snap.compareImg = await toBlob(makeCompare(), 0.85);
  let rec;
  if (asVersion && state.recordId) {
    rec = await Archive.getRecord(state.recordId);
    Object.assign(rec, f, { consent: true });
    rec.versions.push({ ...snap, v: rec.versions.length + 1 });
    if (type === 'refill') rec.refills = [...(rec.refills || []), snap.date];
    if (state.refillMode) rec.photo = await toBlob(state.img, 0.9); // 补色用新照片时，原图更新为本次照片
  } else {
    rec = { id: 'r' + Date.now(), createdAt: new Date().toISOString(), consent: true, ...f, photo: await toBlob(state.img, 0.9), versions: [{ ...snap, v: 1 }], refills: [] };
  }
  await Archive.putRecord(rec);
  state.recordId = rec.id; state.refillMode = false;
  updateRecBanner(); await renderRecords();
  setStatus(`已保存：${rec.name} 第 ${rec.versions.length} 版`);
  return rec;
}
let recordURLs = [];
async function renderRecords() {
  recordURLs.forEach((u) => URL.revokeObjectURL(u)); recordURLs = [];
  const q = $('#search').value.trim();
  const list = (await Archive.listRecords()).filter((r) => !q || r.name.includes(q)).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const today = new Date();
  $('#records').innerHTML = list.length ? list.map((r) => {
    const last = r.versions[r.versions.length - 1];
    const u = URL.createObjectURL(last.designImg || r.photo); recordURLs.push(u);
    const nx = Archive.nextRefill(r), due = nx <= today;
    return `<div class="rec" data-id="${r.id}"><img src="${u}" alt="" />
      <div class="info"><b>${esc(r.name)}</b> · ${esc(r.operator || '')}
        <small>${last.date.slice(0, 10)} · 共 ${r.versions.length} 版 · 补色 ${r.refills?.length || 0} 次</small>
        <small class="${due ? 'due' : ''}">下次补色 ${nx.toISOString().slice(0, 10)}${due ? '（已到期）' : ''}</small>
        <small>${(r.defects || []).map((d) => esc(d.tag + d.level)).join('、')}</small></div>
      <div><button data-act="open">打开</button><br/><button data-act="refill">补色</button><br/><button data-act="del">删除</button></div></div>`;
  }).join('') : '<p class="hint">还没有档案</p>';
}
function updateRecBanner() {
  const b = $('#recBanner');
  $('#saveVer').disabled = !state.recordId;
  if (!state.recordId) { b.hidden = true; $('#banner').hidden = true; return; }
  b.hidden = false;
  b.textContent = state.refillMode ? '补色模式：已调出上次的四点与眉脊参数，L2 框架已锁定，只需调整 L3 毛流 / 颜色后"存为新版本"。' : '已打开档案，修改后可"存为当前档案新版本"。';
  $('#banner').hidden = !state.refillMode; $('#banner').textContent = '补色模式 · L2 已锁定';
}
let pendingRefill = null;
function bindArchive() {
  $('#fDate').value = new Date().toISOString().slice(0, 10);
  $('#defects').addEventListener('click', (e) => {
    const d = e.target.closest('button')?.dataset.d; if (!d) return;
    state.defects[d] = ((state.defects[d] || 0) + 1) % 4; refreshChips();
  });
  $('#saveNew').addEventListener('click', () => saveArchive(false));
  $('#saveVer').addEventListener('click', () => saveArchive(true));
  $('#search').addEventListener('input', renderRecords);
  $('#records').addEventListener('click', async (e) => {
    const act = e.target.dataset.act; if (!act) return;
    const id = e.target.closest('.rec').dataset.id;
    const r = await Archive.getRecord(id);
    const last = r.versions[r.versions.length - 1];
    if (act === 'del') { if (confirm(`删除 ${r.name} 的全部档案？此操作无法恢复`)) { await Archive.deleteRecord(id); if (state.recordId === id) state.recordId = null; updateRecBanner(); renderRecords(); } return; }
    fillForm(r);
    if (act === 'open') {
      state.refillMode = false; state.lockL2 = false;
      const u = URL.createObjectURL(r.photo); await openPhoto(u, { restore: last, sameImage: true }); URL.revokeObjectURL(u);
      state.recordId = id; updateRecBanner();
    } else if (act === 'refill') {
      if (confirm('补色：是否拍摄 / 上传今天的新照片？\n确定 = 新照片（按骨相比例套用上次方案）\n取消 = 使用原照片')) {
        pendingRefill = { id, last }; $('#refillUpload').click();
      } else {
        const u = URL.createObjectURL(r.photo); await openPhoto(u, { restore: last, sameImage: true }); URL.revokeObjectURL(u);
        enterRefill(id);
      }
    }
  });
  $('#refillUpload').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f || !pendingRefill) return;
    const u = URL.createObjectURL(f);
    const ok = await openPhoto(u, { restore: pendingRefill.last, sameImage: false }); URL.revokeObjectURL(u);
    if (ok) enterRefill(pendingRefill.id);
    pendingRefill = null; e.target.value = '';
  });
  $('#backup').addEventListener('click', async () => {
    const blob = await Archive.exportAll();
    const a = document.createElement('a'); a.download = `眉型档案备份_${new Date().toISOString().slice(0, 10)}.json`; a.href = URL.createObjectURL(blob); a.click();
  });
  $('#restore').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { const n = await Archive.importAll(f); alert(`已导入 ${n} 份档案`); renderRecords(); } catch (err) { alert('导入失败：' + err.message); }
    e.target.value = '';
  });
}
function enterRefill(id) {
  state.recordId = id; state.refillMode = true; state.lockL2 = true;
  syncControls(); updateRecBanner(); render(); setTab('l3');
}

// ---------- 页面：启动页 / 风格库 / 拍摄示范 ----------
function setPage(pg) {
  state.page = pg;
  $$('#pageSeg button').forEach((b) => b.classList.toggle('on', b.dataset.page === pg));
  $$('.page').forEach((e) => { e.hidden = e.id !== pg; });
  if (pg === 'library') renderLibrary();
  if (pg === 'demo') renderDemo();
  if (pg === 'studio') render();
  window.scrollTo(0, 0);
}
/** 临时换掉设计 / 风格，渲染一张小预览，然后还原 */
function preview(c, { tplKey, styleKey }, o = {}) {
  const keep = { design: state.design, params: state.params, style: state.style, styleKey: state.styleKey };
  try {
    if (tplKey) {
      state.design = {};
      for (const s of SIDES) { const r = autoDesign(state.base, s, TEMPLATES[tplKey]); state.design[s] = r.d; state.params = r.params; }
      const F = frameFrom(state.base);
      for (const k of ['H', 'Hu', 'D', 'S', 'T']) state.design.imgRight[k] = F.mirror(state.design.imgLeft[k]);
      constrainAll(['imgRight']);
    }
    if (styleKey) state.style = normalizeStyle(STYLES[styleKey]);
    const vp = computeViewport('brow');
    renderScene(c, { vp, k: 480 / vp.w, prog: FULL, layers: MODE_LAYERS.client, handles: false, hairAlpha: 1, unit: 480 / 220, outline: !!tplKey && !styleKey || o.outline });
    return { design: state.design, params: state.params };
  } finally { Object.assign(state, keep); }
}
const lib = { tpl: null, style: null };
function renderLibrary() {
  if (!state.design) { $('#libTpl').innerHTML = '<p class="hint">请先在设计台打开一张照片</p>'; return; }
  lib.tpl = lib.tpl || state.tplKey || 'standard'; lib.style = lib.style || state.styleKey;
  const card = (kind, k, name, sub) => `<button class="lib-card ${(kind === 'tpl' ? lib.tpl : lib.style) === k ? 'on' : ''}" data-${kind}="${k}"><canvas></canvas><b>${name}</b><small>${sub}</small></button>`;
  $('#libTpl').innerHTML = Object.entries(TEMPLATES).map(([k, t]) => card('tpl', k, t.name, t.face)).join('');
  $('#libStyle').innerHTML = Object.entries(STYLES).map(([k, t]) => card('style', k, t.name, `${t.tag}${t.count ? ' · ' + t.count + ' 根' : ''}`)).join('');
  const st = lib.style;
  $$('#libTpl .lib-card').forEach((b) => preview(b.querySelector('canvas'), { tplKey: b.dataset.tpl, styleKey: st }, { outline: true }));
  $$('#libStyle .lib-card').forEach((b) => preview(b.querySelector('canvas'), { tplKey: lib.tpl, styleKey: b.dataset.style }));
  $('#libPick').textContent = `已选：${TEMPLATES[lib.tpl].name} + ${STYLES[lib.style].name}`;
}
function bindPages() {
  $('#pageSeg').addEventListener('click', (e) => { const pg = e.target.dataset.page; if (pg) setPage(pg); });
  $('#toDemo').addEventListener('click', (e) => { e.preventDefault(); setPage('demo'); });
  $('#libTpl').addEventListener('click', (e) => { const k = e.target.closest('button')?.dataset.tpl; if (k) { lib.tpl = k; renderLibrary(); } });
  $('#libStyle').addEventListener('click', (e) => { const k = e.target.closest('button')?.dataset.style; if (k) { lib.style = k; renderLibrary(); } });
  $('#libUse').addEventListener('click', () => {
    if (!state.design) return;
    if (!state.lockL2) applyTemplate(lib.tpl);
    state.styleKey = lib.style; state.style = normalizeStyle(STYLES[lib.style]);
    syncControls(); refreshChips(); setPage('studio'); setTab('l2');
  });
  $('#enterApp').addEventListener('click', () => { $('#splash').hidden = true; render(); });
  $('#enterDemo').addEventListener('click', () => { $('#splash').hidden = true; setPage('demo'); });
  $('#demoUpload').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    setPage('studio'); setTab('photo');
    $$('#thumbs img').forEach((i) => i.classList.remove('on'));
    state.recordId = null; state.refillMode = false; updateRecBanner();
    const url = URL.createObjectURL(f); await openPhoto(url); URL.revokeObjectURL(url); e.target.value = '';
  });
}
let demoCache = null;
async function renderDemo() {
  const c = $('#demoCv');
  if (!landmarker || !state.gallery) return;
  if (!demoCache) {
    const img = await loadImage(`samples/${state.gallery[0].file}`);
    const res = landmarker.detect(img);
    demoCache = { img, base: res.faceLandmarks?.length ? detectBase(res.faceLandmarks[0].map((p) => ({ x: p.x * img.width, y: p.y * img.height }))) : null };
  }
  const { img, base } = demoCache;
  c.width = img.width; c.height = img.height;
  const x = c.getContext('2d'); x.drawImage(img, 0, 0);
  if (!base) return;
  const F = frameFrom(base), u = img.width / 420, L = base.sides.imgLeft, Rt = base.sides.imgRight;
  const gold = '#e0a82e';
  haloLine(x, [add(L.outer, mul(F.ex, -F.scale * 0.35)), add(Rt.outer, mul(F.ex, F.scale * 0.35))], 1, gold, 1.4 * u, u, [6, 4]);
  haloLine(x, [F.toImage({ u: 0, v: F.toLocal(base.lip).v - F.scale * 0.25 }), add(base.O, mul(F.ey, F.scale * 0.9))], 1, gold, 1.4 * u, u, [6, 4]);
  const pts = [...L.natUpper, ...Rt.natUpper, ...L.natLower, ...Rt.natLower];
  const x0 = Math.min(...pts.map((p) => p.x)), x1 = Math.max(...pts.map((p) => p.x)), y0 = Math.min(...pts.map((p) => p.y)), y1 = Math.max(...pts.map((p) => p.y));
  const pad = F.scale * 0.08;
  x.save(); x.strokeStyle = '#fff'; x.lineWidth = 1.6 * u; x.setLineDash([4 * u, 3 * u]); x.strokeRect(x0 - pad, y0 - pad, x1 - x0 + 2 * pad, y1 - y0 + 2 * pad); x.restore();
  label(x, add(Rt.outer, mul(F.ex, F.scale * 0.05)), '① 双眼水平', '#7a5a00', u, 0, -6);
  label(x, add(base.O, mul(F.ey, F.scale * 0.8)), '② 鼻尖居中', '#7a5a00', u, 6, 0);
  label(x, { x: x0 - pad, y: y0 - pad }, '③ 眉毛完整露出', '#7a5a00', u, 0, -8);
  label(x, base.lip, '④ 表情自然', '#7a5a00', u, 10, 6);
}

// ---------- 启动 ----------
window.__brow = {
  state, openPhoto, applyTemplate, render, playAnim, stopAnim, recordVideo, saveArchive, renderRecords, makeCompare,
  setMode, setTab, setPage, snapTails, nudge, movePoint, Archive, CANVAS_FILTER_OK, ready: null,
};
window.__brow.ready = (async () => {
  addSteppers(); bindControls(); bindPages(); refreshChips(); syncControls(); renderLogs(); renderSel();
  if (new URLSearchParams(location.search).has('nosplash')) $('#splash').hidden = true;
  if (window.innerWidth < 900) { state.view = 'brow'; $$('#viewSeg button').forEach((b) => b.classList.toggle('on', b.dataset.view === 'brow')); }
  const list = await loadGallery(); state.gallery = list;
  renderRecords().catch(() => {});
  await initModel();
  setStatus('模型就绪：选择示例照片或上传客人照片');
  $('#splashLoad').textContent = 'AI 模型已就绪';
  $('#thumbs img')?.classList.add('on');
  await openPhoto(`samples/${list[0].file}`);
  renderSel();
})().catch((err) => { console.error(err); setStatus('加载失败：' + err.message); $('#splashLoad').textContent = '加载失败：' + err.message; });
