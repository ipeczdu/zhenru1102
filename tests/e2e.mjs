import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';
const OUT = path.join(path.dirname(new URL(import.meta.url).pathname), 'shots');
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('XNNPACK')) errs.push(m.text()); });
await page.goto('http://localhost:8765/index.html');
await page.waitForFunction(() => window.__brow?.state.design, null, { timeout: 120000 });
fs.mkdirSync(OUT, { recursive: true });
const styles = ['powder', 'hair', 'combo'];
const tpls = ['standard','willow','straight','arched','natural'];
await page.uncheck('#showGuides'); await page.uncheck('#showHandles');
await page.click('#viewSeg button[data-view="brow"]');
for (let i = 0; i < 10; i++) {
  await page.click(`#thumbs img[data-i="${i}"]`);
  await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('识别完成'));
  await page.click(`#tplList button[data-k="${tpls[i % 5]}"]`);
  await page.click(`#styleSeg button[data-style="${styles[i % 3]}"]`);
  await page.locator('#cv').screenshot({ path: `${OUT}/clean_${String(i+1).padStart(2,'0')}.png` });
}
// 交互测试：第1张，拖动画面左侧眉峰，验证镜像联动
await page.click('#thumbs img[data-i="0"]');
await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('识别完成'));
await page.check('#showHandles'); await page.check('#showGuides');
await page.click('#tplList button[data-k="standard"]');
await page.click('#styleSeg button[data-style="combo"]');
const before = await page.evaluate(() => { const s = window.__brow.state; return { L: s.design.imgLeft.peak, R: s.design.imgRight.peak, F: s.analysis.F.toLocal(s.design.imgRight.peak) }; });
const scr = await page.evaluate(() => {
  const s = window.__brow.state, cv = document.querySelector('#cv'), r = cv.getBoundingClientRect();
  const { vp, k } = s.vp, p = s.design.imgLeft.peak;
  return { x: r.left + (p.x - vp.x) * k * r.width / cv.width, y: r.top + (p.y - vp.y) * k * r.height / cv.height, sx: r.width / cv.width * k };
});
await page.mouse.move(scr.x, scr.y); await page.mouse.down();
await page.mouse.move(scr.x, scr.y - 15, { steps: 5 }); await page.mouse.up();
const after = await page.evaluate(() => { const s = window.__brow.state; const F = s.analysis.F; return { L: s.design.imgLeft.peak, R: s.design.imgRight.peak, lL: F.toLocal(s.design.imgLeft.peak), lR: F.toLocal(s.design.imgRight.peak) }; });
console.log('peak moved (img px):', (before.L.y - after.L.y).toFixed(1), ' mirror local L/R:', after.lL.u.toFixed(1), after.lL.v.toFixed(1), '/', after.lR.u.toFixed(1), after.lR.v.toFixed(1));
await page.locator('#cv').screenshot({ path: OUT + '/edit_handles.png' });
await page.check('#compare');
await page.locator('#cv').screenshot({ path: OUT + '/compare.png' });
await page.uncheck('#compare');
// 保存模板并套到另一张脸
page.once('dialog', (d) => d.accept('测试模板'));
await page.click('#saveTpl');
await page.click('#thumbs img[data-i="4"]');
await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('识别完成'));
await page.click('#myTplList button');
console.log('my template applied:', await page.evaluate(() => window.__brow.state.myTplId !== null));
console.log('measure:', (await page.textContent('#measure')).replace(/\s+/g,' '));
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#export')]);
await dl.saveAs(OUT + '/export.jpg');
await page.click('#viewSeg button[data-view="face"]');
await page.screenshot({ path: OUT + '/ui.png' });
// 手机布局
const m = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
await m.goto('http://localhost:8765/index.html');
await m.waitForFunction(() => window.__brow?.state.design, null, { timeout: 120000 });
await m.screenshot({ path: OUT + '/mobile.png' });
console.log('errors:', errs);
await browser.close();
