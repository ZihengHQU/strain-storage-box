// node tests/layout.cjs — Playwright, Chrome and Python 3.11; no live data or models.
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const viewports = [[1440, 900], [1280, 720], [1161, 768], [960, 700], [768, 1024], [390, 844], [320, 700]];

async function seed(request) {
  const post = async (url, data, method = 'POST') =>
    (await request.fetch(url, { method, data, failOnStatusCode: true })).json();
  const { freezers: [first] } = await (await request.get('/api/boxes')).json();
  await post('/api/freezers', { name: '北区 301 室 · 备用冰箱', layout: first.layout });
  const location = { freezerId: first.id, layer: 1, rack: 1, row: 1, column: 1, depth: 1 };
  const { box } = await post('/api/boxes', { name: '蓝色标签 · 年度归档样本 DEMO-1207', location });
  await post('/api/boxes', { name: '绿色标签 · 备份', location: { ...location, depth: 4 } });
  await post('/api/boxes', { name: '尚未分配位置的保种盒' });
  await post('/api/boxes/' + box.id + '/slots/1', {
    strainName: 'DEMO-1207-017', notes: '本地排版检查的模拟记录', storageDate: '2025-12-07',
  }, 'PUT');
}

// The detailed plate can scroll. The compact plate and inventory must fit.
// Check siblings together before scrolling each action into view for hit testing.
function inspect({ containers, groups }) {
  const errors = [];
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible';
  function checkWidth(el, label) {
    const r = el.getBoundingClientRect();
    if (r.left < -1 || r.right > innerWidth + 1) {
      errors.push(label + ' 超出视口 [' + Math.round(r.left) + ', ' + Math.round(r.right) + ']');
    }
    if (!el.matches('input,textarea,select') && el.scrollWidth > el.clientWidth + 1) {
      errors.push(label + ' 内部横向溢出 ' + (el.scrollWidth - el.clientWidth) + 'px');
    }
  }
  for (const selector of ['html', ...containers]) {
    const el = document.querySelector(selector);
    if (!el || !visible(el)) errors.push(selector + ' 不可见');
    else checkWidth(el, selector);
  }
  for (const selectors of groups) {
    const siblings = [];
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      if (!el || !visible(el)) {
        errors.push(selector + ' 入口缺失或隐藏');
        continue;
      }
      const rect = el.getBoundingClientRect();
      checkWidth(el, selector);
      for (const other of siblings) {
        const a = other.rect;
        const w = Math.min(a.right, rect.right) - Math.max(a.left, rect.left);
        const h = Math.min(a.bottom, rect.bottom) - Math.max(a.top, rect.top);
        if (w > 1 && h > 1) errors.push(other.selector + ' 与 ' + selector + ' 重叠');
      }
      siblings.push({ el, selector, rect });
    }
    for (const { el, selector } of siblings) {
      if (!el.matches('input,textarea,select,button') || el.disabled) continue;
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!el.contains(hit)) errors.push(selector + ' 中心被 ' + (hit?.id || hit?.className || '视口边界') + ' 遮挡');
    }
  }
  return errors;
}

async function exercise(browser, baseURL, width, height) {
  const page = await browser.newPage({ baseURL, viewport: { width, height }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(7000);
  const issues = [];
  page.on('pageerror', err => issues.push(err.message));
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === baseURL && (!url.pathname.startsWith('/api/ai/') ||
        (url.pathname === '/api/ai/config' && req.method() === 'GET') ||
        (url.pathname === '/api/ai/search' && req.postDataJSON().useModel === false))) return route.continue();
    issues.push('拦截非测试请求 ' + url.pathname);
    return route.abort();
  });
  const main = ['#main', '.topbar', '#content', '.content-inner'];
  const audit = async (view, containers, ...groups) => {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const findings = await page.evaluate(inspect, { containers, groups });
    issues.push(...findings.map(s => view + ' ' + s));
  };
  // Keep the failure but use keyboard navigation to check the remaining screens.
  const enter = selector => issues.some(s => s.includes(selector + ' 中心被'))
    ? page.press(selector, 'Enter') : page.click(selector);
  try {
    await page.goto('/#/freezer');
    await page.waitForSelector('#freezerDetail [data-depth="1"]');
    const mobile = await page.isVisible('#menuBtn');
    await audit('地图', [...main, '#freezerView', '.fz-toolbar', '#freezerFront', '#freezerDetail', '#unplacedBoxes'],
      [...(mobile ? ['#menuBtn'] : []), '#searchInput', '#smartSearchBtn', '#addBoxTop'],
      ['#freezerTitle', '#layoutBtn', '#addFreezerBtn'],
      ['#freezerSelect', '#freezerStats .fz-facts', '#freezerStats .fz-used', '#freezerStats [data-waiting]'],
      ['#freezerFront [data-layer="1"]', '#freezerFront [data-layer="2"]'],
      ['#freezerDetail [data-depth="1"]', '#freezerDetail [data-move]', '#freezerDetail [data-depth="2"]'],
      ['#unplacedBoxes [data-move]']);

    await page.click('#freezerDetail [data-depth="2"]');
    await audit('放入保种盒', ['#placeDialog', '#placeForm'],
      ['#placeBox', '#placeForm [data-cancel]', '#placeCreate', '#placeSubmit']);
    await page.click('#placeCreate');
    await audit('新建保种盒', ['#boxModal .modal', '#boxForm'],
      ['#boxNameInput', '#boxNoteInput', '#boxLocationPick', '#boxCancelBtn', '#boxSubmitBtn']);
    await page.click('#boxLocationPick');
    await audit('选择位置', ['#pickDialog', '#pickForm', '#pickFront', '#pickDetail'],
      ['#pickFreezerSelect', '#pickFront [data-layer="1"]', '#pickFront [data-layer="2"]'],
      ['#pickDetail [data-depth="2"]', '#pickDetail [data-depth="3"]'],
      ['#pickAddress', '#pickForm [data-cancel]', '#pickSubmit']);
    await page.click('#pickForm [data-cancel]');
    await page.click('#boxCancelBtn');

    await enter('#layoutBtn');
    await audit('冰箱设置', ['#layoutDialog', '#layoutForm', '.fz-settings-body', '#layerFields'],
      ['#layoutTitle', '#settingsClose'], ['#freezerName', '#addLayerBtn'],
      ['#layerFields [data-rack] input', '#layerFields [data-layout-field="rows"]',
        '#layerFields [data-layout-field="columns"]', '#layerFields [data-layout-field="depth"]'],
      ['#deleteFreezerBtn', '#layoutForm [data-cancel]', '#saveFreezerBtn']);
    await page.click('#settingsClose');

    await enter('#smartSearchBtn');
    await page.waitForSelector('#smartSubmit:enabled');
    await page.fill('#smartQuery', 'DEMO-1207-017');
    await page.click('#smartSubmit');
    await page.waitForSelector('[data-smart-open]');
    await audit('智能搜索', ['#smartSearchDialog', '#smartForm', '#smartResults', '.smart-record'],
      ['#smartTitle', '#aiSettingsBtn', '#smartClose'], ['#smartQuery', '#smartFreezer', '#smartSubmit'],
      ['[data-smart-open]', '[data-smart-map]']);
    await page.click('#aiSettingsBtn');
    await audit('模型设置', ['#aiConfigDialog', '#aiConfigForm'],
      ['#aiConfigTitle', '#aiProvider', '#aiConfigCancel', '#aiSaveBtn']);
    await page.click('#aiConfigCancel');
    await page.click('#smartClose');

    await page.click('#freezerDetail [data-depth="1"]');
    await page.waitForSelector('#workspace .slot.occupied');
    await audit('保种盒', [...main, '#workspace', '#workspace .hero-copy', '#workspace .hero-stat', '.plate-card'],
      ['#boxTitle', '#boxLocation', '#editBoxBtn', '#deleteBoxBtn']);
    if (width <= 820) {
      await audit('格号视图', ['#plateScroll', '#plateGrid'], ['#plateMode', '#plateTitle']);
      assert.equal(await page.locator('#plateGrid .slot:visible').count(), 81);
      await page.click('#plateMode');
      await page.waitForSelector('#plateGrid .slot-name:visible');
      await page.click('#plateMode');
      await page.waitForSelector('#plateGrid .slot-name', {state:'hidden'});
    }
    await page.click('#workspace .slot.occupied');
    await page.waitForSelector('#slotDrawer[aria-hidden="false"]');
    await audit('记录抽屉', ['#slotDrawer', '#slotForm'],
      ['#drawerClose', '#routeBtn', '#strainName'], ['#moveSlotBtn', '#copySlotBtn'],
      ['#clearSlotBtn', '#cancelSlotBtn', '#saveSlotBtn']);
    await page.click('#routeBtn');
    await page.waitForSelector('#routeContent .fz-mini-grid');
    await audit('位置图', ['#routeDialog', '#routeContent', '.fz-route-maps'], ['#routeTitle', '#routeClose']);
    await page.click('#routeClose');
    await page.click('#drawerClose');

    if (mobile) await enter('#menuBtn');
    await page.waitForSelector('#navInventory');
    await audit('导航', ['#sidebar'], ['#addBoxSide', '#navFreezer', '#navInventory'], ['#exportBtn', '#importBtn']);
    await enter('#navInventory');
    await page.waitForSelector('#invTbody [data-inv-slot]');
    await audit('总清单', [...main, '#inventoryView', '.inventory-card', '.inventory-toolbar', '.inventory-table-wrap'],
      ['#invListTitle', '#invExportBtn'], ['#invSearch', '#invFreezerFilter', '#invBoxFilter', '#invSort']);
  } catch (err) {
    issues.push(err.message);
  } finally {
    await page.close();
  }
  console.log(width + '×' + height, issues.length ? '\n  ' + issues.join('\n  ') : '通过');
  return issues.length;
}

async function main() {
  const host = '127.0.0.1';
  const probe = net.createServer().listen(0, host);
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const baseURL = 'http://' + host + ':' + port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strainbox-layout-'));
  const server = spawn('py', ['-3.11', 'app.py'], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HOST: host, PORT: String(port), STRAINBOX_DATA_DIR: dir, PYTHONUTF8: '1' },
  });
  let browser;
  try {
    server.stderr.resume();
    const [line] = await Promise.race([
      once(server.stdout, 'data', { signal: AbortSignal.timeout(10000) }),
      once(server, 'exit').then(([code]) => { throw Error('测试服务启动失败 ' + code); }),
    ]);
    assert.ok(line.toString().includes(baseURL));
    browser = await chromium.launch({ channel: 'chrome' });
    const fixture = await browser.newContext({ baseURL });
    await seed(fixture.request);
    await fixture.close();
    const counts = [];
    for (const [w, h] of viewports) counts.push(await exercise(browser, baseURL, w, h));
    assert.equal(counts.reduce((a, b) => a + b, 0), 0, '存在布局问题，请查看上方明细');
  } finally {
    if (server.pid && server.exitCode === null) {
      spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { windowsHide: true });
    }
    await browser?.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
