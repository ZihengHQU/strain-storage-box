// 在项目根目录运行 node tests/freezer.cjs，需要 Playwright、Chrome 和 py -3.11。
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

async function exercise(browser, baseURL) {
  const page = await browser.newPage({ baseURL, viewport: { width: 1366, height: 900 } });
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.request().url().startsWith(baseURL + '/')
    ? route.continue() : route.abort());

  const api = async (url, options) => {
    const response = await page.request.fetch(url, { failOnStatusCode: true, ...options });
    return response.json();
  };
  const { box } = await api('/api/boxes', { method: 'POST', data: { name: '已有盒' } });
  const endpoint = '/api/boxes/' + box.id;
  await api(endpoint + '/slots/17', { method: 'PUT', data: { strainName: 'TEST-017' } });

  const map = page.locator('#freezerView');
  const depth = n => map.locator(`button[data-depth="${n}"]`);
  async function drawer(layer, id) {
    await map.locator(`button[data-layer="${layer}"]`).click();
    await map.locator(`button[data-drawer="${id}"]`).click();
    await depth(4).waitFor();
    assert.equal(await map.locator('button[data-depth]:visible').count(), 4);
  }
  async function submit(button, method, url) {
    const saved = page.waitForResponse(r => r.request().method() === method && r.url() === baseURL + url);
    await page.click(button);
    const response = await saved;
    assert.ok(response.ok(), await response.text());
  }
  async function checkLocation(selector) {
    const el = page.locator(selector);
    await el.waitFor();
    const text = (await el.innerText()).replace(/\s+/g, '');
    assert.match(text, /U2-B03-2|上层.*B.*(第?2盒|2号|②|第2位)/);
  }

  // 从地图新建保种盒，验证默认位置和空盒的持久化。
  await page.goto('/#/freezer');
  await drawer('lower', '1-A01');
  await depth(4).click();
  await page.click('#placeCreate');
  await page.fill('#boxNameInput', '新建盒');
  await submit('#boxSubmitBtn', 'POST', '/api/boxes');
  await page.locator('#boxModal[aria-hidden="true"]').waitFor({ state: 'attached' });
  const created = (await api('/api/boxes')).boxes.find(b => b.name === '新建盒');
  assert.deepEqual(created.location, { layer: 'lower', rack: 1, column: 1, row: 1, depth: 4 });

  // 定位已有盒后，搜索和总清单都应能指向原来的第 17 格。
  await page.click('#navFreezer');
  await drawer('upper', '2-B03');
  await depth(2).click();
  await page.locator('#placeDialog').waitFor();
  await page.selectOption('#placeBox', box.id);
  await submit('#placeSubmit', 'PATCH', endpoint);
  assert.deepEqual((await api(endpoint)).box.location,
    { layer: 'upper', rack: 2, column: 2, row: 3, depth: 2 });
  await page.reload();
  await page.fill('#searchInput', 'TEST-017');
  const result = page.locator('#searchResults [data-result-slot="17"]');
  await result.waitFor();
  await checkLocation('#searchResults');
  await result.click();
  await checkLocation('#drawerLocation');
  assert.equal(await page.inputValue('#strainName'), 'TEST-017');
  await page.fill('#notes', '未保存的修改');
  await page.click('#routeBtn');
  await page.waitForSelector('#routeContent .fz-mini-grid');
  assert.equal(await page.innerText('#routeContent .fz-mini-shelf .hit'), 'B03');
  assert.equal(await page.innerText('#routeContent .fz-mini-grid .hit'), '17');
  assert.equal(await page.getAttribute('#routeContent .fz-pocket.selected', 'data-tray'), '2');
  await page.click('#routeClose');
  assert.equal(await page.inputValue('#notes'), '未保存的修改');
  await page.click('#drawerClose');
  await page.click('#navInventory');
  await checkLocation('#invTbody [data-inv-slot="17"]');
  await page.fill('#invSearch', 'U2-B03-2');
  await checkLocation('#invTbody [data-inv-slot="17"]');
  const download = page.waitForEvent('download');
  await page.click('#invExportBtn');
  const csv = fs.readFileSync(await (await download).path(), 'utf8');
  assert.match(csv, /TEST-017.*上层.*U2-B03-2/);

  // 手机宽度下查看盒位、打开已有盒、从详情跳回并取消定位。
  await page.click('#navFreezer');
  await page.setViewportSize({ width: 390, height: 844 });
  await drawer('upper', '2-B03');
  await depth(2).filter({ hasText: '已有盒' }).waitFor();
  for (const selector of ['html', '#content', '#freezerView']) {
    const overflow = await page.locator(selector).evaluate(el => el.scrollWidth - el.clientWidth);
    assert.ok(overflow <= 1, `${selector} 横向溢出 ${overflow}px`);
  }
  await depth(2).click();
  await checkLocation('#boxLocation');
  await page.click('#boxLocation');
  await depth(2).filter({ hasText: '已有盒' }).click();
  await page.click('#editBoxBtn');
  await page.click('#boxLocationClear');
  await submit('#boxSubmitBtn', 'PATCH', endpoint);
  const after = (await api(endpoint)).box;
  assert.equal(after.location, null);
  assert.equal(after.slots[0].strainName, 'TEST-017');

  // 手机端直接编辑旧盒位置。弹窗先暂存选择，保存后再落库。
  await page.click('#editBoxBtn');
  await page.click('#boxLocationPick');
  await page.click('#pickFront [data-layer="lower"]');
  await page.click('#pickFront [data-drawer="1-A01"]');
  assert.ok(await page.isDisabled('#pickDetail [data-depth="4"]'));
  await page.click('#pickDetail [data-depth="3"]');
  await page.click('#pickSubmit');
  assert.equal((await api(endpoint)).box.location, null);
  await submit('#boxSubmitBtn', 'PATCH', endpoint);
  await page.click('#boxLocation');
  await depth(3).filter({hasText:'已有盒'}).waitFor();
  await page.click('#freezerDetail [data-move="' + box.id + '"]');
  await page.click('#pickFront [data-layer="upper"]');
  await page.click('#pickFront [data-drawer="1-C02"]');
  await page.click('#pickDetail [data-depth="1"]');
  await submit('#pickSubmit', 'PATCH', endpoint);
  await depth(1).filter({hasText:'已有盒'}).waitFor();

  // 布局调整不能移除已占用的列，允许关闭空架。
  await page.click('#layoutBtn');
  await page.fill('#layoutForm [name="columns"]', '2');
  await page.click('#layoutForm [type="submit"]');
  await page.waitForSelector('#layoutForm .field-error:visible');
  await page.fill('#layoutForm [name="columns"]', '3');
  await page.fill('#layoutForm [name="upper2"]', '0');
  await submit('#layoutForm [type="submit"]', 'PUT', '/api/layout');
  await page.waitForSelector('#layoutDialog', { state: 'hidden' });
  assert.equal(await map.locator('button[data-drawer]').count(), 12);
  await page.fill('#searchInput', 'L1-A01-4');
  await page.click('[data-show-position]');
  await depth(4).filter({hasText:'新建盒'}).waitFor();
  assert.equal(await map.locator('[data-depth="4"][aria-pressed="true"]').count(), 1);

  // 另一端抢先定位了待放的盒子。失败后不应再次提交旧选项。
  const loose = (await api('/api/boxes', {method:'POST',data:{name:'待放盒'}})).box;
  await page.reload();
  await depth(1).click();
  await page.waitForSelector('#placeDialog[open]');
  const remote = {layer:'lower',rack:2,row:1,column:2,depth:2};
  await api('/api/boxes/' + loose.id, {method:'PATCH',data:{location:remote}});
  await page.click('#placeSubmit');
  await page.waitForSelector('#placeDialog', {state:'hidden'});
  assert.deepEqual((await api('/api/boxes/' + loose.id)).box.location, remote);
  assert.deepEqual(errors, []);
}

async function main() {
  const host = '127.0.0.1';
  const probe = net.createServer().listen(0, host);
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const baseURL = `http://${host}:${port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strainbox-e2e-'));
  const server = spawn('py', ['-3.11', 'app.py'], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, HOST: host, PORT: String(port), STRAINBOX_DATA_DIR: dir, PYTHONUTF8: '1' },
  });
  let browser;
  try {
    // 仅在当前子进程确实绑定了测试端口后才发送写入请求。
    const startup = await Promise.race([
      once(server.stdout, 'data', { signal: AbortSignal.timeout(10000) }),
      once(server, 'exit').then(([code]) => { throw Error('服务启动失败 ' + code); }),
    ]);
    assert.ok(startup[0].toString().includes(baseURL));
    browser = await chromium.launch({ channel: 'chrome' });
    await exercise(browser, baseURL);
    console.log('冰箱定位桌面和手机测试通过');
  } finally {
    // Windows 上 py.exe 还会派生 python.exe，关闭本次测试的整个子进程树。
    if (server.pid && server.exitCode === null) {
      spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { windowsHide: true });
    }
    await browser?.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
