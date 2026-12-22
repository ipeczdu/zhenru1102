// L1 基础骨相定位 + L2 眉型框架与眉脊定型。纯函数，不依赖 DOM，可移植到小程序。
// 术语与《可视化眉型设计系统 · 最终版整理文档》一致：
//   灰组（基准）：原点 O、唇点 -1、内角 A、外角 B、鼻翼、眉心 C
//   四拖点：眉头（实心绿 A）、眉峰（深蓝 D）、脊点（红实心）、眉尾（空心绿 B）
//   02 版新增：上眉头 Hu（半固定，默认在下眉头上方 1cm）；脊线高低偏移 off（脊线单独编辑时整体拖动）
//   两轴：峰轴（D—眉尾延长到中线 = 点 2）、脊轴（脊点—眉尾延长到中线 = 点 1）
//   三曲线：下缘线（绿）、眉脊线（红）、上轮廓（眉头—眉峰—眉尾）

export const SIDES = ['imgLeft', 'imgRight']; // 画面左 = 客人右眉
export const SIDE_NAME = { imgLeft: '右眉', imgRight: '左眉' };

// MediaPipe Face Landmarker 478 点索引
export const LM = {
  lip: 14, // 唇下中点（上下唇交界中点，下唇侧）
  imgLeft: {
    browUpper: [107, 66, 105, 63, 70], browLower: [55, 65, 52, 53, 46],
    inner: 133, outer: 33, alar: 129,
    lid: [33, 246, 161, 160, 159, 158, 157, 173, 133], // 上眼皮
  },
  imgRight: {
    browUpper: [336, 296, 334, 293, 300], browLower: [285, 295, 282, 283, 276],
    inner: 362, outer: 263, alar: 358,
    lid: [263, 466, 388, 387, 386, 385, 384, 398, 362],
  },
  irisA: [468, 469, 470, 471, 472],
  irisB: [473, 474, 475, 476, 477],
};
export const IRIS_DIAMETER_MM = 11.7;
export const HEAD_UP_MM = 10; // 上眉头默认高出下眉头 1cm
export const KEYS = ['H', 'Hu', 'D', 'S', 'T'];

// ---------- 向量 ----------
export const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
export const mul = (a, k) => ({ x: a.x * k, y: a.y * k });
export const dot = (a, b) => a.x * b.x + a.y * b.y;
export const len = (a) => Math.hypot(a.x, a.y);
export const norm = (a) => { const l = len(a) || 1; return { x: a.x / l, y: a.y / l }; };
export const mid = (a, b) => mul(add(a, b), 0.5);
export const dist = (a, b) => len(sub(a, b));
export const lerp = (a, b, t) => a + (b - a) * t;
export const lerpP = (a, b, t) => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) });
export const smooth = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const cp = (p) => ({ x: p.x, y: p.y });

function interp(xs, ys, x) {
  if (x <= xs[0]) return ys[0] + (ys[1] - ys[0]) * (x - xs[0]) / ((xs[1] - xs[0]) || 1);
  const n = xs.length;
  if (x >= xs[n - 1]) return ys[n - 1] + (ys[n - 1] - ys[n - 2]) * (x - xs[n - 1]) / ((xs[n - 1] - xs[n - 2]) || 1);
  let i = 0; while (i < n - 2 && x > xs[i + 1]) i++;
  return lerp(ys[i], ys[i + 1], (x - xs[i]) / ((xs[i + 1] - xs[i]) || 1));
}

// ---------- L1 ----------
/**
 * 动态坐标系：原点 O = 水平基准线与面部中轴的交点。
 * 中轴过 O、垂直于两外眼角连线（眼轴）；水平基准线过 O、平行眼轴。
 * 说明：文档中轴下端是唇点 -1。实测头部轻微偏转或口唇不正时，"唇点→原点"会明显歪斜，
 * 导致左右镜像出错，所以中轴方向取眼轴的垂线；唇点仍用于 V 形对称三角，并给出"唇点偏离中轴"测量。
 * ey 指向额头，ex 指向画面右侧。
 */
export function frameFrom(base) {
  const ex = norm(sub(base.sides.imgRight.outer, base.sides.imgLeft.outer));
  const ey = { x: ex.y, y: -ex.x };
  const origin = base.O;
  const scale = dist(base.sides.imgLeft.outer, base.sides.imgRight.outer);
  const toLocal = (p) => { const d = sub(p, origin); return { u: dot(d, ex), v: dot(d, ey) }; };
  const toImage = (l) => add(origin, add(mul(ex, l.u), mul(ey, l.v)));
  const mirror = (p) => { const l = toLocal(p); return toImage({ u: -l.u, v: l.v }); };
  const sign = (side) => (side === 'imgLeft' ? -1 : 1);
  const toW = (side, p) => { const l = toLocal(p); return { w: l.u * sign(side), v: l.v }; }; // w = 向外距离
  const fromW = (side, q) => toImage({ u: q.w * sign(side), v: q.v });
  return { ex, ey, origin, scale, toLocal, toImage, mirror, sign, toW, fromW };
}

function irisInfo(pts, idx) {
  const c = pts[idx[0]];
  const r = (dist(pts[idx[1]], pts[idx[3]]) + dist(pts[idx[2]], pts[idx[4]])) / 4;
  return { c: cp(c), r };
}

/** 由 478 个关键点生成 L1 基准（可被"校准"手动修改） */
export function detectBase(pts) {
  const irises = [irisInfo(pts, LM.irisA), irisInfo(pts, LM.irisB)];
  const sides = {};
  for (const s of SIDES) {
    const S = LM[s];
    const eyeC = mid(pts[S.inner], pts[S.outer]);
    const iris = dist(irises[0].c, eyeC) < dist(irises[1].c, eyeC) ? irises[0] : irises[1];
    sides[s] = {
      inner: cp(pts[S.inner]), outer: cp(pts[S.outer]), alar: cp(pts[S.alar]), iris,
      lid: S.lid.map((i) => cp(pts[i])),
      natUpper: S.browUpper.map((i) => cp(pts[i])),
      natLower: S.browLower.map((i) => cp(pts[i])),
      natThick: median(S.browUpper.map((u, i) => dist(pts[u], pts[S.browLower[i]]))),
      C: null,
    };
  }
  const lip = cp(pts[LM.lip]);
  const M = mid(sides.imgLeft.inner, sides.imgRight.inner);
  const ex0 = norm(sub(sides.imgRight.outer, sides.imgLeft.outer));
  const ey0 = { x: ex0.y, y: -ex0.x };
  // 水平基准高度 = 两侧原生"下眉头结束点"(55/285) 在中轴方向上的平均高度
  const hb = (dot(sub(pts[55], M), ey0) + dot(sub(pts[285], M), ey0)) / 2;
  const base = { lip, nose: cp(pts[1]), O: add(M, mul(ey0, hb)), sides, mmPerPx: IRIS_DIAMETER_MM / (irises[0].r + irises[1].r) };
  // 眉心 C：瞳孔正上方的原生眉下缘点（半固定）
  const F = frameFrom(base);
  for (const s of SIDES) {
    const b = sides[s];
    const wI = F.toW(s, b.iris.c).w;
    b.C = F.fromW(s, { w: wI, v: polyV(F, s, b.natLower, wI) });
  }
  return base;
}
function median(a) { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; }

/** 折线在 w 处的高度 v（局部坐标） */
export function polyV(F, side, poly, w) {
  const q = poly.map((p) => F.toW(side, p)).sort((a, b) => a.w - b.w);
  return interp(q.map((p) => p.w), q.map((p) => p.v), w);
}

/** 上眼皮弧度轮廓：返回 h(a)，a∈[0,1] 内→外，h = 高出弦线的比例 */
function lidProfile(F, side, lid) {
  const q = lid.map((p) => F.toW(side, p)).sort((a, b) => a.w - b.w);
  const A = q[0], B = q[q.length - 1];
  const dw = B.w - A.w || 1, dv = B.v - A.v, L = Math.hypot(dw, dv);
  const dir = { w: dw / L, v: dv / L }, n = { w: -dir.v, v: dir.w }; // n 朝上
  const as = [], hs = [];
  for (const p of q) {
    const d = { w: p.w - A.w, v: p.v - A.v };
    as.push((d.w * dir.w + d.v * dir.v) / L);
    hs.push(Math.max(0, (d.w * n.w + d.v * n.v) / L));
  }
  return (a) => (a <= 0 || a >= 1 ? 0 : Math.max(0, interp(as, hs, a)));
}

// ---------- L2 ----------
// 基础眉型模板：四点初始偏移（相对原生眉粗）、轮廓曲率、脊轴 / 峰轴参考、适用脸型
// arch=眉峰挑高  tailLift=眉尾上提  headIn=眉头内收  peakShift=眉峰前后  spine=眉脊粗度  lowerArc=下缘弧度  sharp=眉峰尖锐  spineAt=脊点高度比例
export const TEMPLATES = {
  standard: { name: '标准眉', face: '鹅蛋脸 / 通用', arch: 0.35, tailLift: 0, headIn: 0, spine: 0.45, lowerArc: 0.45, sharp: 0.35, spineAt: 0.5 },
  willow: { name: '柳叶眉', face: '圆脸 / 方脸', arch: 0.5, tailLift: -0.1, headIn: -0.15, spine: 0.35, lowerArc: 0.6, sharp: 0.2, spineAt: 0.5 },
  straight: { name: '一字眉', face: '长脸', arch: 0.05, tailLift: 0.1, headIn: 0, spine: 0.5, lowerArc: 0.15, sharp: 0.1, spineAt: 0.5 },
  arched: { name: '挑眉', face: '圆脸 / 短脸', arch: 0.85, tailLift: 0.05, headIn: 0, spine: 0.4, lowerArc: 0.5, sharp: 0.75, spineAt: 0.45 },
  natural: { name: '野生眉', face: '通用 / 少女感', arch: 0.15, tailLift: 0.05, headIn: 0.1, spine: 0.5, lowerArc: 0.35, sharp: 0.2, spineAt: 0.5 },
  crescent: { name: '弯月眉', face: '方脸 / 菱形脸', arch: 0.45, tailLift: -0.2, headIn: -0.1, spine: 0.38, lowerArc: 0.85, sharp: 0.05, spineAt: 0.5 },
  flatSoft: { name: '平柔眉', face: '长脸 / 少女感', arch: 0.12, tailLift: 0.05, headIn: 0, spine: 0.48, lowerArc: 0.3, sharp: 0.08, spineAt: 0.5 },
  euro: { name: '欧式眉', face: '圆脸 / 骨相立体', arch: 1.0, tailLift: 0.1, headIn: 0, peakShift: 0.5, spine: 0.42, lowerArc: 0.55, sharp: 0.85, spineAt: 0.45 },
  yuanshan: { name: '远山眉', face: '鹅蛋脸 / 古典', arch: 0.3, tailLift: 0.15, headIn: -0.2, peakShift: 0.9, spine: 0.32, lowerArc: 0.4, sharp: 0.15, spineAt: 0.55 },
  dropTail: { name: '落尾眉', face: '温柔 / 下垂眼', arch: 0.3, tailLift: -0.45, headIn: 0, spine: 0.42, lowerArc: 0.55, sharp: 0.3, spineAt: 0.5 },
};

function hermite(p0, m0, p1, m1, n) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, t2 = t * t, t3 = t2 * t;
    const a = 2 * t3 - 3 * t2 + 1, b = t3 - 2 * t2 + t, c = -2 * t3 + 3 * t2, d = t3 - t2;
    out.push({ x: a * p0.x + b * m0.x + c * p1.x + d * m1.x, y: a * p0.y + b * m0.y + c * p1.y + d * m1.y });
  }
  return out;
}
/** A → B → C 平滑曲线，B 处切线 tanB */
function curve3(A, B, C, tanB, n = 24) {
  const a = hermite(A, sub(B, A), B, tanB, n);
  const b = hermite(B, tanB, C, sub(C, B), n);
  return a.concat(b.slice(1));
}
function polyLength(p) { let s = 0; for (let i = 1; i < p.length; i++) s += dist(p[i], p[i - 1]); return s; }

/** 把曲线按"眉头→眉尾"弦线方向重新采样成 N+1 个点 */
function resampleByChord(pts, H, dir, L, N) {
  const q = pts.map((p) => ({ a: dot(sub(p, H), dir) / L, p })).sort((x, y) => x.a - y.a);
  const xs = q.map((o) => o.a), X = q.map((o) => o.p.x), Y = q.map((o) => o.p.y);
  const out = [];
  for (let i = 0; i <= N; i++) {
    const a = clamp(i / N, xs[0], xs[xs.length - 1]);
    out.push({ x: interp(xs, X, a), y: interp(xs, Y, a) });
  }
  return out;
}

/**
 * 生成一侧眉的完整框架。
 * d = { H, D, S, T }（图像坐标），params = { head, spine, lowerArc, sharp }
 */
export function buildBrow(base, F, side, d, params, N = 40) {
  const b = base.sides[side];
  const th = b.natThick;
  const { H, D, S, T } = d;
  const Hu = d.Hu || add(H, mul(F.ey, HEAD_UP_MM / base.mmPerPx));
  const off = d.off || 0;
  const chord = sub(T, H), L = len(chord) || 1, dir = mul(chord, 1 / L);
  let nUp = { x: -dir.y, y: dir.x }; if (dot(nUp, F.ey) < 0) nUp = mul(nUp, -1);
  const outward = mul(F.ex, F.sign(side));

  // 下缘线：眼轴 + 上眼皮弧 + 眉头 + 眉尾
  const lidH = lidProfile(F, side, b.lid);
  const lower = [];
  for (let i = 0; i <= N; i++) {
    const a = i / N;
    lower.push(add(add(H, mul(chord, a)), mul(nUp, lidH(a) * L * params.lowerArc)));
  }
  // 上轮廓：上眉头 Hu → 眉峰 D（最高点，切线水平）→ 眉尾
  const Htop = Hu;
  const headH = dot(sub(Hu, H), F.ey);
  const tanD = mul(outward, dist(Htop, T) * 0.55 * (1 - 0.85 * params.sharp));
  let upper = resampleByChord(curve3(Htop, D, T, tanD), H, dir, L, N);
  // 防越界：上轮廓不得低于下缘线（眉尾处收拢）
  for (let i = 0; i <= N; i++) {
    const a = i / N, minGap = th * 0.3 * (1 - smooth(0.78, 1, a));
    const g = dot(sub(upper[i], lower[i]), nUp);
    if (g < minGap) upper[i] = add(upper[i], mul(nUp, minGap - g));
  }
  upper[0] = Htop;
  // 眉脊线：眉头中部（+ 脊线高低偏移）→ 脊点 → 眉尾
  const Hmid = add(mid(H, Htop), mul(nUp, off));
  const tanS = mul(norm(sub(T, Hmid)), dist(Hmid, T) * 0.5);
  const spine = resampleByChord(curve3(Hmid, S, T, tanS), H, dir, L, N);
  spine[0] = Hmid;

  // 眉头圆角：H 与 Htop 之间向内鼓出
  const head = [];
  const ctrl = sub(Hmid, mul(outward, headH * 0.45));
  for (let i = 1; i < 8; i++) {
    const t = i / 8, u = 1 - t;
    head.push({ x: u * u * H.x + 2 * u * t * ctrl.x + t * t * Htop.x, y: u * u * H.y + 2 * u * t * ctrl.y + t * t * Htop.y });
  }
  const outline = [...upper, ...lower.slice().reverse(), ...head];

  // 两轴：延长线与中轴（u = 0）的交点
  const axisHit = (P, Q) => {
    const p = F.toLocal(P), q = F.toLocal(Q);
    if (Math.abs(q.u - p.u) < 1e-6) return null;
    const t = -p.u / (q.u - p.u);
    const v = p.v + (q.v - p.v) * t;
    return { v, pt: F.toImage({ u: 0, v }) };
  };
  return {
    H, Hu, D, S, T, Htop, Hmid, off, lower, upper, spine, outline, nUp, dir, chordLen: L, th,
    spineWidth: th * params.spine,
    peakAxis: axisHit(T, D), spineAxis: axisHit(T, S),
    length: polyLength(spine),
  };
}

/** 曲线在弦参数 a 处的点（a∈[0,1]） */
export function at(arr, a) {
  const N = arr.length - 1, x = clamp(a, 0, 1) * N, i = Math.min(N - 1, Math.floor(x));
  return lerpP(arr[i], arr[i + 1], x - i);
}

/**
 * 约束：防折角、防越界。直接修改 d，返回触发的约束代码。
 * - 眉峰、脊点必须在眉头与眉尾之间
 * - 眉峰不能低于下缘线；脊点必须在上下轮廓之间
 */
export function constrain(base, F, side, d, params) {
  const logs = [];
  const th = base.sides[side].natThick;
  const minLen = th * 2.5;
  let chord = sub(d.T, d.H);
  if (len(chord) < minLen) { d.T = add(d.H, mul(norm(chord), minLen)); logs.push('tail_short'); chord = sub(d.T, d.H); }
  const L = len(chord), dir = mul(chord, 1 / L);
  const fixOrder = (key, lo, hi, code) => {
    const a = dot(sub(d[key], d.H), dir) / L;
    const c = clamp(a, lo, hi);
    if (c !== a) { d[key] = add(d[key], mul(dir, (c - a) * L)); logs.push(code); }
  };
  fixOrder('D', 0.15, 0.92, 'peak_order');
  fixOrder('S', 0.12, 0.92, 'spine_order');
  // 上眉头（半固定）：在下眉头上方 4–16mm，前后偏离不超过 5mm
  const mm = base.mmPerPx;
  if (!d.Hu) d.Hu = add(d.H, mul(F.ey, HEAD_UP_MM / mm));
  { const r = F.toLocal(d.Hu), h = F.toLocal(d.H);
    let du = r.u - h.u, dv = r.v - h.v;
    const cu = Math.max(-5 / mm, Math.min(5 / mm, du)), cv = Math.max(4 / mm, Math.min(16 / mm, dv));
    if (cu !== du || cv !== dv) { d.Hu = F.toImage({ u: h.u + cu, v: h.v + cv }); logs.push('head_up'); } }
  // 脊线高低：起点保持在上下眉头之间（15%–85%）
  { const hh = dot(sub(d.Hu, d.H), F.ey), o = d.off || 0, lo = -0.35 * hh, hi = 0.35 * hh;
    const c = Math.max(lo, Math.min(hi, o)); if (c !== o) { d.off = c; logs.push('spine_off'); } }
  let g = buildBrow(base, F, side, d, params);
  const aOf = (p) => dot(sub(p, d.H), dir) / L;
  const lowAt = (a) => at(g.lower, a);
  // 眉峰不得低于下缘线 + 0.5 倍原生眉粗
  const dD = dot(sub(d.D, lowAt(aOf(d.D))), g.nUp);
  if (dD < th * 0.5) { d.D = add(d.D, mul(g.nUp, th * 0.5 - dD)); logs.push('peak_low'); g = buildBrow(base, F, side, d, params); }
  // 脊点在上下轮廓之间（15%–85%）
  const aS = aOf(d.S), lo = lowAt(aS), hi = at(g.upper, aS);
  const tk = dot(sub(hi, lo), g.nUp), dS = dot(sub(d.S, lo), g.nUp);
  const c = clamp(dS, tk * 0.15, tk * 0.85);
  if (c !== dS) { d.S = add(d.S, mul(g.nUp, c - dS)); logs.push('spine_out'); }
  return logs;
}
export const CONSTRAINT_TEXT = {
  tail_short: '眉长过短，已保持最小长度',
  peak_order: '眉峰越过眉头/眉尾，已限制',
  spine_order: '脊点越过眉头/眉尾，已限制',
  peak_low: '眉峰低于下缘线，已上推',
  spine_out: '脊点超出上下轮廓，已限制在眉内',
  head_up: '上眉头超出范围（下眉头上方 4–16mm），已限制',
  spine_off: '脊线起点超出上下眉头之间，已限制',
};

/** 从 L1 + 模板生成四点初始值 */
export function autoDesign(base, side, tpl) {
  const F = frameFrom(base);
  const b = base.sides[side];
  const th = b.natThick;
  const W = (p) => F.toW(side, p);
  const center = b.natUpper.map((u, i) => mid(u, b.natLower[i]));
  // 沿射线 A→B 延长，找与原生眉中线的交点
  const hit = (A, B, fb) => {
    const a = W(A), c = W(B); let prev = null;
    for (let t = 0.5; t <= 5; t += 0.01) {
      const q = { w: lerp(a.w, c.w, t), v: lerp(a.v, c.v, t) };
      const f = q.v - polyV(F, side, center, q.w);
      if (prev && Math.sign(f) !== Math.sign(prev)) return q;
      prev = f;
    }
    return { w: lerp(a.w, c.w, fb), v: lerp(a.v, c.v, fb) };
  };
  const irisOuter = F.fromW(side, { w: W(b.iris.c).w + b.iris.r, v: W(b.iris.c).v });
  // 眉头：鼻翼与内眼角之间的竖线，落在原生"下眉头"高度
  const wH = (W(b.alar).w + W(b.inner).w) / 2 + tpl.headIn * th;
  const H = F.fromW(side, { w: wH, v: polyV(F, side, b.natLower, wH) });
  // 眉尾：鼻翼外缘—外眼角延长线（尾向线）
  const tq = hit(b.alar, b.outer, 2.0);
  const T = F.fromW(side, { w: tq.w, v: tq.v + tpl.tailLift * th });
  // 眉峰：按点位示意图，位于虹膜外缘正上方（沿中轴方向），高度 = 原生上缘 + 模板挑高
  const wD = W(irisOuter).w + (tpl.peakShift || 0) * th;
  const Hu = add(H, mul(F.ey, HEAD_UP_MM / base.mmPerPx));
  const D = F.fromW(side, { w: wD, v: polyV(F, side, b.natUpper, wD) + tpl.arch * th });
  const params = { spine: tpl.spine, lowerArc: tpl.lowerArc, sharp: tpl.sharp };
  // 脊点：眉峰垂直下方，位于下缘与眉峰之间
  const g = buildBrow(base, F, side, { H, Hu, D, S: D, T, off: 0 }, params);
  const aD = dot(sub(D, H), g.dir) / g.chordLen;
  const lo = at(g.lower, aD);
  const S = add(lo, mul(sub(D, lo), tpl.spineAt));
  const d = { H, Hu, D, S, T, off: 0 };
  constrain(base, F, side, d, params);
  return { d, params };
}

/** 测量（毫米） */
export function measure(base, design, params) {
  const F = frameFrom(base), mm = base.mmPerPx;
  const g = {}; for (const s of SIDES) g[s] = buildBrow(base, F, s, design[s], params);
  const L = g.imgLeft, R = g.imgRight;
  const axisDiff = (k) => (L[k] && R[k] ? Math.abs(L[k].v - R[k].v) * mm : null);
  const out = {
    length: { imgLeft: L.length * mm, imgRight: R.length * mm },
    headGap: dist(L.H, R.H) * mm,
    lipOff: Math.abs(F.toLocal(base.lip).u) * mm,
    peakDiff: Math.abs(F.toLocal(L.D).v - F.toLocal(R.D).v) * mm,
    peakAxisDiff: axisDiff('peakAxis'), spineAxisDiff: axisDiff('spineAxis'),
    sides: {},
  };
  for (const s of SIDES) {
    const b = base.sides[s], G = g[s];
    // 眉眼距：瞳孔正上方，下缘线到上眼皮的距离；同时用瞳孔(虹膜)直径表示
    const wI = F.toW(s, b.iris.c).w;
    const aI = (dot(sub(F.fromW(s, { w: wI, v: 0 }), G.H), G.dir)) / G.chordLen;
    const lowP = at(G.lower, aI);
    const lidV = polyV(F, s, b.lid, F.toW(s, lowP).w);
    const gapPx = F.toLocal(lowP).v - lidV;
    // 尾向线偏差：眉尾到"鼻翼—外眼角"延长线的垂直距离
    const td = norm(sub(b.outer, b.alar)), rel = sub(G.T, b.alar);
    const tailOff = Math.abs(rel.x * td.y - rel.y * td.x) * mm;
    // C 点参考偏差
    const aC = dot(sub(b.C, G.H), G.dir) / G.chordLen;
    const cOff = dot(sub(at(G.lower, aC), b.C), G.nUp) * mm;
    out.sides[s] = {
      browEye: gapPx * mm, browEyeIris: gapPx / (2 * b.iris.r),
      tailOff, cOff,
      tailDrop: (F.toLocal(G.H).v - F.toLocal(G.T).v) * mm,
      headUp: dist(G.Hu, G.H) * mm,
      spineOff: G.off * mm,
    };
  }
  return out;
}

/** 归一化（相对动态坐标系 / 外眼角间距），用于跨照片套用方案 */
export function toNorm(base, design) {
  const F = frameFrom(base), out = {};
  for (const s of SIDES) {
    out[s] = { off: (design[s].off || 0) / F.scale };
    for (const k of KEYS) { if (!design[s][k]) continue; const l = F.toLocal(design[s][k]); out[s][k] = { u: l.u / F.scale, v: l.v / F.scale }; }
  }
  return out;
}
export function fromNorm(base, n) {
  const F = frameFrom(base), out = {};
  for (const s of SIDES) {
    out[s] = { off: (n[s].off || 0) * F.scale };
    for (const k of KEYS) if (n[s][k]) out[s][k] = F.toImage({ u: n[s][k].u * F.scale, v: n[s][k].v * F.scale });
    if (!out[s].Hu) out[s].Hu = add(out[s].H, mul(F.ey, HEAD_UP_MM / base.mmPerPx)); // 兼容 01 版存档
  }
  return out;
}
export function cloneDesign(d, base) {
  const o = {};
  for (const s of SIDES) {
    o[s] = {};
    for (const k of KEYS) if (d[s][k]) o[s][k] = cp(d[s][k]);
    o[s].off = d[s].off || 0;
    if (!o[s].Hu && base) o[s].Hu = add(o[s].H, mul(frameFrom(base).ey, HEAD_UP_MM / base.mmPerPx));
  }
  return o;
}
export function cloneBase(b) { return JSON.parse(JSON.stringify(b)); }

/** 轮廓分段刻度 1–6（参考 02 版第 15 页示意图）：眉头→眉峰分 3 段，眉峰→眉尾分 2 段 */
export function contourTicks(g) {
  const aD = Math.max(0.05, Math.min(0.95, dot(sub(g.D, g.H), g.dir) / g.chordLen));
  const as = [0, aD / 3, (2 * aD) / 3, aD, aD + (1 - aD) / 2, 1];
  return as.map((a, i) => ({ n: i + 1, a, up: at(g.upper, a), low: at(g.lower, a) }));
}

/**
 * 拍摄质量检查（L1 录入标准：中性表情、光线均匀、角度校正）。
 * lum(p, r) = 以 p 为中心、半径 r 的平均亮度 0–255；imgW = 照片宽度（像素）
 */
export function photoQuality(base, lum, imgW) {
  const L = base.sides.imgLeft, R = base.sides.imgRight;
  const d = sub(R.outer, L.outer), eye = len(d);
  const roll = (Math.atan2(d.y, d.x) * 180) / Math.PI;
  const ex = mul(d, 1 / eye), m = mid(L.outer, R.outer);
  const yaw = dot(sub(base.nose, m), ex) / eye; // 鼻尖偏离两眼中线的比例
  const r = eye * 0.12;
  const cheekL = lum(add(L.alar, mul(sub(L.outer, L.alar), 0.5)), r);
  const cheekR = lum(add(R.alar, mul(sub(R.outer, R.alar), 0.5)), r);
  const browL = lum(L.C, r * 0.6), browR = lum(R.C, r * 0.6);
  const mean = (cheekL + cheekR) / 2;
  const sideDiff = Math.abs(cheekL - cheekR) / Math.max(1, mean);
  const items = [
    { key: 'roll', label: '头部歪斜', value: `${Math.abs(roll).toFixed(1)}°`, level: Math.abs(roll) > 6 ? 2 : Math.abs(roll) > 3 ? 1 : 0, tip: '双眼保持水平，不歪头' },
    { key: 'yaw', label: '左右转头', value: `${Math.abs(yaw * 100).toFixed(0)}%`, level: Math.abs(yaw) > 0.1 ? 2 : Math.abs(yaw) > 0.05 ? 1 : 0, tip: '正对镜头，鼻尖对准两眼中间' },
    { key: 'size', label: '人脸大小', value: `${Math.round(eye)}px`, level: eye < 110 ? 2 : eye < 160 ? 1 : 0, tip: '靠近一些或裁掉多余背景，外眼角间距最好大于 160 像素' },
    { key: 'light', label: '左右光线', value: `相差 ${(sideDiff * 100).toFixed(0)}%`, level: sideDiff > 0.3 ? 2 : sideDiff > 0.15 ? 1 : 0, tip: '面向窗户或环形灯，避免侧光' },
    { key: 'expo', label: '整体亮度', value: `${Math.round(mean)}`, level: mean < 60 || mean > 235 ? 2 : mean < 90 || mean > 215 ? 1 : 0, tip: mean < 90 ? '光线偏暗，请补光' : '光线过曝，请避开强光直射' },
  ];
  // 眉部与皮肤对比太低：可能被刘海遮挡或眉毛很淡
  const browContrast = (mean - (browL + browR) / 2) / Math.max(1, mean);
  items.push({ key: 'brow', label: '眉部可见', value: browContrast < 0.04 ? '偏弱' : '正常', level: browContrast < 0.04 ? 1 : 0, tip: '撩起刘海，露出整条眉毛' });
  return { roll, yaw, eye, items, level: Math.max(...items.map((i) => i.level)), imgW };
}
