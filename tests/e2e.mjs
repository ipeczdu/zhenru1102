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
await page.waitForFunction(() => window.__brow?.state.design, null, { timeout: 120000 });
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
console.log('restore exact:', before === after);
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
console.log('errors', errs);
await browser.close();
