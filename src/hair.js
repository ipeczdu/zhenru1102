// L3 表层显化与风格匹配：严格服从 L2 框架。
// 毛流用"矢量重排"：每根毛发存的是框架内的相对坐标 (a 沿眉长, q 跨眉宽)，
// 每次渲染按当前四点重新映射，所以拖动时实时跟随变形；全部裁剪在轮廓内（不穿帮）。
import { at, add, sub, mul, dot, norm, lerpP, smooth, dist } from './geometry.js';

// 风格模板：气质标签、毛流方向预设、密度/粗细/长度/弧度、色度分布（眉头淡、眉脊浓、眉尾收）
// count = 每侧毛流根数（02 版：基础眉形模板下毛流数量可调）
export const STYLES = {
  powder: { name: '雾眉', tag: '柔和 · 妆感', version: '2.0', powder: 1.0, hair: 0, count: 0, length: 0.5, width: 0.5, curl: 0.2, vertical: 0, headLight: 0.12, tailTaper: 0.45 },
  hair: { name: '线条眉', tag: '清晰 · 根根分明', version: '2.0', powder: 0.25, hair: 1, count: 140, length: 0.6, width: 0.5, curl: 0.3, vertical: 0, headLight: 0.2, tailTaper: 0.5 },
  wild: { name: '野生眉', tag: '少女 · 毛流感', version: '2.0', powder: 0.2, hair: 1, count: 190, length: 0.85, width: 0.45, curl: 0.15, vertical: 0.55, headLight: 0.3, tailTaper: 0.55 },
  combo: { name: '雾+线', tag: '百搭 · 立体', version: '2.0', powder: 0.6, hair: 0.8, count: 110, length: 0.55, width: 0.45, curl: 0.25, vertical: 0, headLight: 0.15, tailTaper: 0.5 },
};
export const MAX_HAIRS = 400;
/** 兼容 01 版存档（density → count） */
export function normalizeStyle(st) {
  const o = { ...st };
  if (o.count == null) o.count = Math.round((o.density || 0) * 230);
  if (o.count > 0 && !o.hair) o.hair = 1;
  return o;
}

export function rgba(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
function rng(seed) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export function pathOf(points) {
  const p = new Path2D();
  points.forEach((q, i) => (i ? p.lineTo(q.x, q.y) : p.moveTo(q.x, q.y)));
  p.closePath();
  return p;
}
function polyPath(c, pts) { c.beginPath(); pts.forEach((q, i) => (i ? c.lineTo(q.x, q.y) : c.moveTo(q.x, q.y))); }

/** 色度层：整体淡粉雾 + 眉脊色带（最浓、定视觉重心） */
export function drawPowder(c, g, st, color) {
  const path = pathOf(g.outline);
  c.save();
  c.clip(path);
  const along = (a0, a1, alphaScale) => {
    const gr = c.createLinearGradient(g.H.x, g.H.y, g.T.x, g.T.y);
    gr.addColorStop(0, rgba(color, st.headLight * alphaScale));
    gr.addColorStop(0.22, rgba(color, 0.75 * alphaScale));
    gr.addColorStop(0.5, rgba(color, 0.9 * alphaScale));
    gr.addColorStop(0.85, rgba(color, 0.85 * alphaScale));
    gr.addColorStop(1, rgba(color, st.tailTaper * alphaScale));
    return gr;
  };
  c.fillStyle = along(0, 1, st.powder * 0.7);
  c.fill(path);
  // 眉脊色带：不受风格影响的最低浓度，保证重心在眉脊
  c.strokeStyle = along(0, 1, Math.max(0.4, st.powder));
  c.lineWidth = g.spineWidth;
  c.lineCap = 'round'; c.lineJoin = 'round';
  polyPath(c, g.spine);
  c.stroke();
  c.restore();
}

/** 毛流层 */
export function drawHair(c, g, st, color, seed) {
  const count = Math.max(0, Math.min(MAX_HAIRS, Math.round(st.count || 0)));
  if (!count) return 0;
  const N = g.lower.length - 1;
  const r = rng(seed);
  c.save();
  c.clip(pathOf(g.outline));
  c.lineCap = 'round';
  for (let i = 0; i < count; i++) {
    const a = Math.pow(r(), 0.92) * 0.98, q = r(), r1 = r(), r2 = r();
    const lo = at(g.lower, a), hi = at(g.upper, a), sp = at(g.spine, a);
    const across = sub(hi, lo), thick = dot(across, g.nUp);
    if (thick <= 0) continue;
    const qs = Math.min(0.9, Math.max(0.1, dot(sub(sp, lo), g.nUp) / thick));
    const base = lerpP(lo, hi, q);
    const tan = norm(sub(at(g.spine, Math.min(1, a + 1 / N)), at(g.spine, Math.max(0, a - 1 / N))));
    const up = norm(across);
    const headZone = 1 - smooth(0.06, 0.3, a);
    // 交错毛流：脊线以下向上扬、以上向下压，汇向眉脊
    const cross = q < qs ? 0.45 : -0.3;
    const v = st.vertical;
    let dir = add(mul(tan, (1 - headZone) * (1 - 0.55 * v)), mul(up, headZone + cross * (1 - headZone) + v * 0.7));
    dir = norm(dir);
    const L = thick * st.length * (0.55 + 0.45 * r1) * (1 - 0.35 * a);
    // 离眉脊越远越淡，避免野生毛改变视觉重心
    const w = (1 - 0.6 * Math.abs(q - qs)) * (0.35 + 0.65 * smooth(0, 0.22, a)) * (1 - (1 - st.tailTaper) * smooth(0.8, 1, a));
    const side = { x: -dir.y, y: dir.x };
    const bend = L * (st.curl * 0.5 + (r2 - 0.5) * 0.3);
    const p1 = add(base, mul(dir, L * 0.5)), ctrl = add(p1, mul(side, bend)), p2 = add(base, mul(dir, L));
    c.strokeStyle = rgba(color, 0.9 * w);
    c.lineWidth = Math.max(0.6, g.th * 0.03 * (0.6 + st.width));
    c.beginPath(); c.moveTo(base.x, base.y); c.quadraticCurveTo(ctrl.x, ctrl.y, p2.x, p2.y); c.stroke();
  }
  c.restore();
  return count;
}
export { dist };
