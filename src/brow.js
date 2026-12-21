// 眉形几何：人脸坐标系、自动定位、眉形轮廓生成。纯函数，不依赖 DOM，方便以后移植到小程序。

// MediaPipe Face Landmarker 关键点索引（图像左侧 = 客人右眉）
export const LM = {
  imgLeft: {
    browUpper: [107, 66, 105, 63, 70], // 内 -> 外
    browLower: [55, 65, 52, 53, 46],
    eyeInner: 133,
    eyeOuter: 33,
    alar: 129, // 鼻翼
  },
  imgRight: {
    browUpper: [336, 296, 334, 293, 300],
    browLower: [285, 295, 282, 283, 276],
    eyeInner: 362,
    eyeOuter: 263,
    alar: 358,
  },
  irisA: [468, 469, 470, 471, 472],
  irisB: [473, 474, 475, 476, 477],
};

export const IRIS_DIAMETER_MM = 11.7; // 成人虹膜直径相对稳定，用来估算毫米

const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const mul = (a, k) => ({ x: a.x * k, y: a.y * k });
const len = (a) => Math.hypot(a.x, a.y);
const norm = (a) => { const l = len(a) || 1; return { x: a.x / l, y: a.y / l }; };
const mid = (a, b) => mul(add(a, b), 0.5);
export const dist = (a, b) => len(sub(a, b));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

/** 人脸局部坐标系：原点在两内眼角中点，ex 指向图像右侧，ey 指向额头 */
export function faceFrame(pts) {
  const oL = pts[LM.imgLeft.eyeOuter], oR = pts[LM.imgRight.eyeOuter];
  const ex = norm(sub(oR, oL));
  const ey = { x: ex.y, y: -ex.x };
  const origin = mid(pts[LM.imgLeft.eyeInner], pts[LM.imgRight.eyeInner]);
  const scale = dist(oL, oR); // 外眼角间距，用于归一化模板
  const toLocal = (p) => { const d = sub(p, origin); return { u: d.x * ex.x + d.y * ex.y, v: d.x * ey.x + d.y * ey.y }; };
  const toImage = (l) => add(origin, add(mul(ex, l.u), mul(ey, l.v)));
  const mirror = (p) => { const l = toLocal(p); return toImage({ u: -l.u, v: l.v }); };
  return { ex, ey, origin, scale, toLocal, toImage, mirror };
}

function irisInfo(pts, idx) {
  const c = pts[idx[0]];
  const r = (dist(pts[idx[1]], pts[idx[3]]) + dist(pts[idx[2]], pts[idx[4]])) / 4;
  return { c, r };
}

/** 从关键点分析原生眉、眼、鼻翼，返回自动定位结果和测量基准 */
export function analyzeFace(pts) {
  const F = faceFrame(pts);
  const irises = [irisInfo(pts, LM.irisA), irisInfo(pts, LM.irisB)];
  const mmPerPx = IRIS_DIAMETER_MM / (irises[0].r + irises[1].r); // 平均直径
  const sides = {};
  for (const key of ['imgLeft', 'imgRight']) {
    const S = LM[key];
    const sign = key === 'imgLeft' ? -1 : 1; // 向外方向
    const toW = (p) => { const l = F.toLocal(p); return { w: l.u * sign, v: l.v }; };
    const fromW = (q) => F.toImage({ u: q.w * sign, v: q.v });
    // 原生眉中线与粗细
    const centers = S.browUpper.map((u, i) => toW(mid(pts[u], pts[S.browLower[i]])));
    const thick = S.browUpper.map((u, i) => dist(pts[u], pts[S.browLower[i]]));
    centers.sort((a, b) => a.w - b.w);
    const browV = (w) => {
      const c = centers;
      let i = 0;
      if (w <= c[0].w) i = 0; else if (w >= c[c.length - 1].w) i = c.length - 2;
      else while (i < c.length - 2 && w > c[i + 1].w) i++;
      const t = (w - c[i].w) / (c[i + 1].w - c[i].w || 1);
      return lerp(c[i].v, c[i + 1].v, t);
    };
    // 沿射线 A->B 延长，找与原生眉中线的交点
    const hitBrow = (A, B, fallbackT) => {
      const a = toW(A), b = toW(B);
      let prev = null;
      for (let t = 0.5; t <= 5; t += 0.01) {
        const q = { w: lerp(a.w, b.w, t), v: lerp(a.v, b.v, t) };
        const f = q.v - browV(q.w);
        if (prev && Math.sign(f) !== Math.sign(prev.f)) return fromW(q);
        prev = { q, f };
      }
      return fromW({ w: lerp(a.w, b.w, fallbackT), v: lerp(a.v, b.v, fallbackT) });
    };
    const alar = pts[S.alar];
    const eyeOuter = pts[S.eyeOuter], eyeInner = pts[S.eyeInner];
    const eyeC = mid(eyeOuter, eyeInner);
    const iris = dist(irises[0].c, eyeC) < dist(irises[1].c, eyeC) ? irises[0] : irises[1];
    const irisOuter = fromW(add2w(toW(iris.c), iris.r));
    // 三点定位：眉头在鼻翼正上方，眉峰在鼻翼-瞳孔外缘延长线，眉尾在鼻翼-外眼角延长线
    // 鼻翼关键点 129/358 偏外侧，直接用会让眉头间距偏大（实测约 40–48mm），
    // 这里取鼻翼与内眼角的中点作为眉头竖线，更接近手工定位习惯
    const headW = (toW(alar).w + toW(eyeInner).w) / 2;
    const head = fromW({ w: headW, v: browV(headW) });
    const peak = hitBrow(alar, irisOuter, 2.2);
    const tail = hitBrow(alar, eyeOuter, 2.0);
    sides[key] = {
      sign, alar, eyeOuter, eyeInner, iris, irisOuter,
      natural: { head, peak, tail, thickness: median(thick) },
    };
  }
  return { F, mmPerPx, sides };
}
function add2w(q, dw) { return { w: q.w + dw, v: q.v }; }
function median(a) { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; }

// 眉形模板：arch=眉峰上提(相对眉粗)，profile=[眉头,眉峰,眉尾]粗细系数，sharp=眉峰尖锐度(0圆润~1尖)
export const TEMPLATES = {
  standard: { name: '标准眉', arch: 0.25, tailLift: 0.0, profile: [0.95, 0.9, 0.22], sharp: 0.35, headIn: 0 },
  willow: { name: '柳叶眉', arch: 0.4, tailLift: -0.1, profile: [0.7, 0.8, 0.12], sharp: 0.2, headIn: -0.15 },
  straight: { name: '一字眉', arch: -0.05, tailLift: 0.1, profile: [1.0, 1.0, 0.4], sharp: 0.1, headIn: 0 },
  arched: { name: '挑眉', arch: 0.75, tailLift: 0.05, profile: [0.85, 0.85, 0.15], sharp: 0.75, headIn: 0 },
  natural: { name: '野生眉', arch: 0.1, tailLift: 0.05, profile: [1.1, 1.0, 0.35], sharp: 0.2, headIn: 0.1 },
};

/** 根据自动定位 + 模板生成一侧眉的设计参数（图像坐标） */
export function designFromTemplate(analysis, key, tpl, thicknessScale = 1) {
  const { F, sides } = analysis;
  const s = sides[key];
  const nat = s.natural;
  const T0 = nat.thickness * 1.05 * thicknessScale;
  const up = F.ey;
  const outward = mul(F.ex, s.sign);
  const head = add(nat.head, mul(outward, tpl.headIn * T0));
  const peak = add(nat.peak, mul(up, tpl.arch * T0));
  const tail = add(nat.tail, mul(up, tpl.tailLift * T0));
  return { head, peak, tail, T0, profile: [...tpl.profile], sharp: tpl.sharp };
}

function hermite(p0, m0, p1, m1, t) {
  const t2 = t * t, t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
  return { x: h00 * p0.x + h10 * m0.x + h01 * p1.x + h11 * m1.x, y: h00 * p0.y + h10 * m0.y + h01 * p1.y + h11 * m1.y };
}

/** 生成眉中线采样点、粗细、法线，以及外轮廓多边形 */
export function browGeometry(d, up, N = 48) {
  const { head: H, peak: P, tail: T } = d;
  const k = 1 - 0.85 * d.sharp; // 眉峰处切线缩短 => 更尖
  const mH = mul(sub(P, H), 1.0);
  const mP = mul(sub(T, H), 0.5 * k);
  const mT = mul(sub(T, P), 1.0);
  const spine = [];
  for (let i = 0; i <= N; i++) spine.push({ p: hermite(H, mH, P, mP, i / N), seg: 0 });
  for (let i = 1; i <= N; i++) spine.push({ p: hermite(P, mP, T, mT, i / N), seg: 1 });
  // 弧长参数
  let acc = 0; spine[0].s = 0;
  for (let i = 1; i < spine.length; i++) { acc += dist(spine[i].p, spine[i - 1].p); spine[i].s = acc; }
  const total = acc || 1;
  const sPeak = spine[N].s / total;
  const [fh, fp, ft] = d.profile;
  // 弦线 H->T：用于让下缘比上缘平直（真实眉形的弧度主要在上缘）
  const chord = sub(T, H);
  const chordN = norm({ x: chord.y, y: -chord.x });
  const cn = chordN.x * up.x + chordN.y * up.y < 0 ? mul(chordN, -1) : chordN;
  const upper = [], lower = [];
  for (let i = 0; i < spine.length; i++) {
    const a = spine[Math.max(0, i - 1)].p, b = spine[Math.min(spine.length - 1, i + 1)].p;
    const tan = norm(sub(b, a));
    let n = { x: tan.y, y: -tan.x };
    if (n.x * up.x + n.y * up.y < 0) n = mul(n, -1);
    const s = spine[i].s / total;
    let f;
    if (s <= sPeak) f = lerp(fh, fp, smooth(0, sPeak, s));
    else {
      const x = (s - sPeak) / (1 - sPeak || 1);
      f = lerp(fp, ft, Math.pow(x, 1.1));
      if (x > 0.8) f *= 1 - 0.75 * ((x - 0.8) / 0.2); // 眉尾收尖
    }
    // 眉头圆角
    const cap = Math.sqrt(Math.min(1, s * total / (d.T0 * 0.6 + 1e-6)));
    const t = d.T0 * f * (0.55 + 0.45 * cap);
    const dev = (spine[i].p.x - H.x) * cn.x + (spine[i].p.y - H.y) * cn.y; // 中线高出弦线的量
    Object.assign(spine[i], { tan, n, t, u: s });
    upper.push(add(add(spine[i].p, mul(n, t * 0.55)), mul(cn, dev * 0.1)));
    lower.push(sub(sub(spine[i].p, mul(n, t * 0.45)), mul(cn, dev * 0.35)));
  }
  const outline = [...upper, ...lower.reverse()];
  return { spine, outline, length: total, sPeak };
}
