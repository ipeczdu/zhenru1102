import { chromium, devices } from 'playwright';
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const errs = [];
async function run(q) {
  const ctx = await browser.newContext({ ...devices['iPhone 13'], acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errs.push(q + ' ' + e.message));
  await page.goto('http://localhost:8765/index.html' + q);
  await page.waitForFunction(() => window.__brow?.state.design, null, { timeout: 120000 });
  const r = await page.evaluate(() => {
    const B = window.__brow; const d = B.blurLayer.getContext('2d').getImageData(0, 0, B.blurLayer.width, B.blurLayer.height).data;
    let soft = 0, solid = 0; for (let i = 3; i < d.length; i += 4) { if (d[i] > 0 && d[i] < 200) soft++; else if (d[i] >= 200) solid++; }
    const c = B.blurLayer.getContext('2d'); const px = Array.from(c.getImageData(0,0,1,1).data);
    return { filterOK: B.CANVAS_FILTER_OK, view: B.state.view, soft, solid };
  });
  console.log(q || '(default)', JSON.stringify(r));
  await page.locator('#cv').screenshot({ path: `tests/m${q ? '_nofilter' : ''}.png` });
  await page.click('#export');
  await page.waitForSelector('#exportModal:not([hidden])');
  const src = await page.getAttribute('#exportImg', 'src');
  console.log('  modal shown, img', src.slice(0, 23), Math.round(src.length / 1024) + 'KB', 'share btn hidden:', await page.isHidden('#exportShare'));
  await page.screenshot({ path: `tests/m_modal${q ? '_nofilter' : ''}.png` });
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#exportDownload')]);
  console.log('  download:', dl.suggestedFilename());
  await page.click('#exportClose');
  console.log('  closed:', await page.isHidden('#exportModal'));
  await ctx.close();
}
await run('');
await run('?nofilter');
console.log('errors', errs);
await browser.close();
