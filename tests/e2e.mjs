// 端到端测试：L1–L5 主流程。用法见 README「测试」。
import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';
const OUT = path.join(path.dirname(new URL(import.meta.url).pathname), 'shots');
fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => { if (m.type() === 'error' && !/XNNPACK/.test(m.text())) errs.push(m.text()); });
let dismissNext = false;
page.on('dialog', (d) => { if (dismissNext) { dismissNext = false; return d.dismiss(); } d.accept(d.type() === 'prompt' ? '测试模板' : undefined); });
await page.goto('http://localhost:8765/index.html');
await page.screenshot({ path: `${OUT}/splash.png` });
await page.waitForFunction(() => window.__brow?.state.design, null, { timeout: 120000 });
await page.click('#enterApp');
const B = (fn, a) => page.evaluate(fn, a);
// 客户模式 + 各风格
await page.click('#modeSeg button[data-mode="client"]');
await page.click('#viewSeg button[data-view="brow"]');
await page.click('#tabs button[data-tab="l3"]');
for (const s of ['powder', 'hair', 'wild', 'combo']) { await page.click(`#styleList button[data-k="${s}"]`); await page.locator('#cv').screenshot({ path: `${OUT}/c_${s}.png` }); }
await page.click('#modeSeg button[data-mode="pro"]');
await page.click('#viewSeg button[data-view="face"]');
// 动画帧
await page.click('#play');
for (const t of [0.8, 2.0, 3.0, 4.2, 5.5, 6.6, 8.0, 9.5]) {
  await B((t) => { window.__brow.state.anim.t0 = performance.now() - t * 1000; }, t);
  await page.waitForTimeout(150);
  await page.locator('#cv').screenshot({ path: `${OUT}/a_${String(t).replace('.', '_')}.png` });
}
await B(() => window.__brow.stopAnim());
// 拖动：把画面左侧眉峰往下拖到眉内很低处，触发约束；检查镜像
await page.click('#tabs button[data-tab="l2"]');
const scr = (side, key) => B(([side, key]) => {
  const s = window.__brow.state, cv = document.querySelector('#cv'), r = cv.getBoundingClientRect();
  const { vp, k, G } = s.vp; const p = G[side][key];
  return { x: r.left + (p.x - vp.x) * k * r.width / cv.width, y: r.top + (p.y - vp.y) * k * r.height / cv.height };
}, [side, key]);
let p = await scr('imgLeft', 'D');
await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(p.x, p.y + 60, { steps: 6 });
console.log('hairAlpha during drag', await B(() => window.__brow.state.hairAlpha));
await page.mouse.up(); await page.waitForTimeout(500);
console.log('hairAlpha after', (await B(() => window.__brow.state.hairAlpha)).toFixed(2));
console.log('constraint log', await page.textContent('#clog'));
// 镜像检查：用 measure 的峰高差
console.log('measure', (await page.textContent('#measure')).replace(/\s+/g, ' '));
// 脊点单独拖
p = await scr('imgLeft', 'S'); await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(p.x + 5, p.y - 200, { steps: 4 }); await page.mouse.up();
console.log('after spine drag log', (await page.textContent('#clog')).slice(0, 120));
await page.locator('#cv').screenshot({ path: OUT + '/drag.png' });
// 校准
await page.check('#calibrate');
p = await B(() => { const s = window.__brow.state, cv = document.querySelector('#cv'), r = cv.getBoundingClientRect(); const { vp, k } = s.vp; const q = s.base.lip; return { x: r.left + (q.x - vp.x) * k * r.width / cv.width, y: r.top + (q.y - vp.y) * k * r.height / cv.height }; });
await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(p.x + 10, p.y, { steps: 3 }); await page.mouse.up();
console.log('calib log', await page.textContent('#calLog'));
await page.uncheck('#calibrate');
// 我的模板
await page.click('#saveTpl'); console.log('my tpl', await page.textContent('#myTplList'));
// 档案：保存 → 打开 → 补色（原照片）
await page.click('#tabs button[data-tab="archive"]');
await page.fill('#fName', '测试客人'); await page.fill('#fOperator', '小王');
await page.click('#defects button[data-d="高低眉"]'); await page.click('#defects button[data-d="高低眉"]'); await page.click('#defects button[data-d="缺尾"]');
await page.check('#fConsent');
const before = await B(() => JSON.stringify(window.__brow.state.design));
await page.click('#saveNew'); await page.waitForFunction(() => document.querySelector('#records .rec'));
console.log('records', (await page.textContent('#records')).replace(/\s+/g, ' ').slice(0, 160));
await page.click('#tabs button[data-tab="photo"]'); await page.click('#thumbs img[data-i="3"]');
await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('识别完成'));
await page.click('#tabs button[data-tab="archive"]');
await page.click('#records .rec button[data-act="open"]');
await page.waitForFunction(() => window.__brow.state.recordId);
const after = await B(() => JSON.stringify(window.__brow.state.design));
const maxDiff = (a, b) => { a = JSON.parse(a); b = JSON.parse(b); let m = 0; for (const sd in a) for (const k in a[sd]) { const x = a[sd][k], y = b[sd][k]; m = Math.max(m, typeof x === 'number' ? Math.abs(x - y) : Math.hypot(x.x - y.x, x.y - y.y)); } return m; };
console.log('restore exact:', before === after, 'max diff px', maxDiff(before, after));
dismissNext = true;
await page.click('#records .rec button[data-act="refill"]');
await page.waitForFunction(() => window.__brow.state.refillMode);
console.log('refill: lock', await B(() => window.__brow.state.lockL2), 'banner', await page.textContent('#banner'));
await page.click('#tabs button[data-tab="l3"]'); await page.click('#styleList button[data-k="wild"]');
const after2 = await B(() => JSON.stringify(window.__brow.state.design));
console.log('L2 unchanged after style swap:', after === after2);
await page.click('#tabs button[data-tab="archive"]'); await page.click('#saveVer');
await page.waitForFunction(() => document.querySelector('#records').textContent.includes('共 2 版'));
console.log('records2', (await page.textContent('#records')).replace(/\s+/g, ' ').slice(0, 160));
const rec = await B(async () => { const r = (await window.__brow.Archive.listRecords())[0]; return { keys: Object.keys(r), v: r.versions.map((v) => ({ type: v.type, L1: Object.keys(v.L1), L2: Object.keys(v.L2), L3: Object.keys(v.L3), img: !!v.designImg && !!v.compareImg })), refills: r.refills.length, defects: r.defects }; });
console.log(JSON.stringify(rec));
// 备份导出
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#backup')]);
console.log('backup', dl.suggestedFilename());
// 录视频
await page.click('#tabs button[data-tab="export"]');
await page.click('#record');
await page.waitForSelector('#modal:not([hidden])', { timeout: 60000 });
console.log('video', JSON.stringify(await B(() => window.__brow.lastVideo)), await page.textContent('#modalTip'));
const [dv] = await Promise.all([page.waitForEvent('download'), page.click('#modalDownload')]);
await dv.saveAs(OUT + '/video.' + dv.suggestedFilename().split('.').pop());
await page.click('#modalClose');
await page.screenshot({ path: OUT + '/ui_pro.png' });

// ---------- 02 版 ----------
const st = () => B(() => JSON.parse(JSON.stringify(window.__brow.state.design)));
const near = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) < 0.01;
await page.click('#tabs button[data-tab="l2"]');
await page.uncheck('#lockL2'); // 上面补色流程锁定了 L2
// 上眉头：默认约 10mm，拖远会被限制在 4–16mm
console.log('headUp mm', await B(() => window.__brow.state.lastMeasure.sides.imgLeft.headUp.toFixed(1)));
p = await scr('imgLeft', 'Hu'); await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(p.x, p.y - 400, { steps: 4 }); await page.mouse.up();
console.log('headUp after big drag', await B(() => window.__brow.state.lastMeasure.sides.imgLeft.headUp.toFixed(1)), (await page.textContent('#clog')).includes('上眉头'));
// 脊线左右分离：关闭脊线联动后，拖左侧脊点不影响右侧
await page.uncheck('#mirrorSpine');
let d0 = await st();
p = await scr('imgLeft', 'S'); await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(p.x + 15, p.y - 4, { steps: 3 }); await page.mouse.up();
let d1 = await st();
console.log('spine split: left moved', !near(d0.imgLeft.S, d1.imgLeft.S), 'right kept', near(d0.imgRight.S, d1.imgRight.S), 'frame still mirrored', near(d0.imgRight.D, d1.imgRight.D));
// 脊线高低（Hm 点）
p = await scr('imgLeft', 'Hmid'); await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(p.x, p.y - 6, { steps: 3 }); await page.mouse.up();
d1 = await st(); console.log('spine off left / right', d1.imgLeft.off.toFixed(2), d1.imgRight.off.toFixed(2));
// 框架左右分离
await page.uncheck('#mirror');
d0 = await st();
p = await scr('imgRight', 'T'); await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(p.x + 10, p.y - 10, { steps: 3 }); await page.mouse.up();
d1 = await st(); console.log('frame split: right T moved', !near(d0.imgRight.T, d1.imgRight.T), 'left T kept', near(d0.imgLeft.T, d1.imgLeft.T));
// 眉峰—脊点绑定
await page.check('#bindDS');
d0 = await st();
p = await scr('imgLeft', 'D'); await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(p.x + 8, p.y, { steps: 3 }); await page.mouse.up();
d1 = await st();
console.log('bind D-S: dD', (d1.imgLeft.D.x - d0.imgLeft.D.x).toFixed(2), 'dS', (d1.imgLeft.S.x - d0.imgLeft.S.x).toFixed(2));
await page.uncheck('#bindDS');
// 方向键微调 0.2mm
d0 = await st(); await page.click('#nudge [data-n="right"]'); d1 = await st();
console.log('nudge mm', await B(([a, b]) => (Math.hypot(b.x - a.x, b.y - a.y) * window.__brow.state.base.mmPerPx).toFixed(2), [d0.imgLeft.D, d1.imgLeft.D]));
await page.check('#mirror'); await page.check('#mirrorSpine');
d1 = await st(); console.log('relinked', await B(() => window.__brow.state.lastMeasure.peakDiff.toFixed(2)));
// ± 按钮
const v0 = await page.inputValue('#pSpine'); await page.locator('#pSpine').locator('xpath=following-sibling::button[1]').click();
console.log('stepper', v0, '→', await page.inputValue('#pSpine'));
await page.locator('#cv').screenshot({ path: OUT + '/v2_split.png' });
// 毛流根数
await page.click('#tabs button[data-tab="l3"]'); await page.click('#styleList button[data-k="hair"]');
for (const n of [40, 400]) { await B((n) => { const e = document.querySelector('#sCount'); e.value = n; e.dispatchEvent(new Event('input')); }, n); await page.locator('#cv').screenshot({ path: `${OUT}/count_${n}.png` }); }
console.log('count', await B(() => window.__brow.state.style.count));
// 01 版存档兼容：没有 Hu / off、style 只有 density
const compat = await B(async () => {
  const w = window.__brow, s = w.state;
  const v = JSON.parse(JSON.stringify({ L1: { base: s.base, mirror: true }, L2: { tplKey: 'standard', params: s.params, sides: s.design }, L3: { styleKey: 'hair', style: { name: '线条眉', powder: .25, hair: 1, density: .6, length: .6, width: .5, curl: .3, vertical: 0, headLight: .2, tailTaper: .5 }, color: '#5a3e2b', opacity: .8, soft: .45 } }));
  for (const sd of ['imgLeft', 'imgRight']) { delete v.L2.sides[sd].Hu; delete v.L2.sides[sd].off; }
  await w.openPhoto('samples/face01.jpg', { restore: v, sameImage: true });
  return { count: s.style.count, hu: !!s.design.imgLeft.Hu, headUp: s.lastMeasure.sides.imgLeft.headUp.toFixed(1) };
});
console.log('v01 compat', JSON.stringify(compat));
// 风格库 / 拍摄示范
await page.click('#pageSeg button[data-page="library"]'); await page.click('#libTpl [data-tpl="yuanshan"]'); await page.click('#libStyle [data-style="wild"]');
await page.screenshot({ path: OUT + '/library.png', fullPage: true });
await page.click('#libUse');
console.log('library use', await B(() => [window.__brow.state.tplKey, window.__brow.state.styleKey, window.__brow.state.page]));
await page.click('#pageSeg button[data-page="demo"]'); await page.waitForTimeout(1500);
await page.screenshot({ path: OUT + '/demo.png', fullPage: true });
await page.click('#pageSeg button[data-page="studio"]');
// 鲁棒性：fixtures 识别与拍摄提醒
for (const f of JSON.parse(fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), 'fixtures/credits.json')))) {
  const r = await B(async (file) => {
    const w = window.__brow; const ok = await w.openPhoto('tests/fixtures/' + file);
    if (!ok) return { ok };
    const m = w.state.lastMeasure;
    return { ok, warn: w.state.quality.items.filter((i) => i.level).map((i) => `${i.label}${i.value}`), peakAxisDiff: m.peakAxisDiff?.toFixed(2), headGap: m.headGap.toFixed(1) };
  }, f.file);
  console.log('fixture', f.file, f.why, JSON.stringify(r));
  await page.locator('#cv').screenshot({ path: `${OUT}/fx_${f.file.replace('.jpg', '')}.png` });
}
console.log('errors', errs);
await browser.close();
