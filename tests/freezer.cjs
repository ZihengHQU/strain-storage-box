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
  const context = await browser.newContext({ baseURL, viewport: { width: 1366, height: 900 } });
  context.setDefaultTimeout(7000);
  const errors = [];
  context.on('page', tab => tab.on('pageerror', error => errors.push(error.message)));
  await context.route('**/*', route => route.request().url().startsWith(baseURL + '/')
    ? route.continue() : route.abort());
  const page = await context.newPage();

  const api = async (url, options) => {
    const response = await page.request.fetch(url, { failOnStatusCode: true, ...options });
    return response.json();
  };
  const { freezers: [primary] } = await api('/api/boxes');
  const primaryUrl = '/api/freezers/' + primary.id;
  const { box } = await api('/api/boxes', { method: 'POST', data: { name: '已有盒' } });
  const endpoint = '/api/boxes/' + box.id;
  await api(endpoint + '/slots/17', { method: 'PUT', data: { strainName: 'TEST-017' } });

  const map = page.locator('#freezerView');
  const depth = n => map.locator(`button[data-depth="${n}"]`);
  const layoutField = (field, index = 0) =>
    page.locator(`#layoutForm [data-layout-field="${field}"]`).nth(index);
  const layoutSubmit = '#layoutForm [type="submit"]';
  async function drawer(layer, id, capacity = 4) {
    await map.locator(`button[data-layer="${layer}"]`).click();
    await map.locator(`button[data-drawer="${id}"]`).click();
    await depth(capacity).waitFor();
    assert.equal(await map.locator('button[data-depth]:visible').count(), capacity);
  }
  async function submit(button, method, url) {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === method && r.url() === baseURL + url),
      page.click(button),
    ]);
    assert.ok(response.ok(), await response.text());
    return response.json();
  }
  async function search(query) {
    await Promise.all([
      page.waitForResponse(r => {
        const url = new URL(r.url());
        return url.pathname === '/api/search' && url.searchParams.get('q') === query;
      }),
      page.fill('#searchInput', query),
    ]);
    await page.locator('#searchPanel[aria-busy="false"]').waitFor();
  }
  async function checkLocation(selector) {
    const el = page.locator(selector);
    await el.waitFor();
    const text = (await el.innerText()).replace(/\s+/g, '');
    assert.match(text, /U2-B03-2|上层.*B.*(第?2盒|2号|②|第2位)/);
  }

  // 从地图新建保种盒，验证默认位置和空盒的持久化。
  await page.goto('/#/freezer');
  await drawer(2, '1-A01');
  await depth(4).click();
  await page.click('#placeCreate');
  await page.fill('#boxNameInput', '新建盒');
  await submit('#boxSubmitBtn', 'POST', '/api/boxes');
  await page.locator('#boxModal[aria-hidden="true"]').waitFor({ state: 'attached' });
  const created = (await api('/api/boxes')).boxes.find(b => b.name === '新建盒');
  assert.deepEqual(created.location, { freezerId: primary.id, layer: 2, rack: 1, column: 1, row: 1, depth: 4 });

  // 定位已有盒后，搜索和总清单都应能指向原来的第 17 格。
  await page.click('#navFreezer');
  await drawer(1, '2-B03');
  await depth(2).click();
  await page.locator('#placeDialog').waitFor();
  await page.selectOption('#placeBox', box.id);
  await submit('#placeSubmit', 'PATCH', endpoint);
  assert.deepEqual((await api(endpoint)).box.location,
    { freezerId: primary.id, layer: 1, rack: 2, column: 2, row: 3, depth: 2 });
  await page.reload();
  await search('TEST-017');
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
  await drawer(1, '2-B03');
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
  await page.click('#pickFront [data-layer="2"]');
  await page.click('#pickFront [data-drawer="1-A01"]');
  assert.ok(await page.isDisabled('#pickDetail [data-depth="4"]'));
  await page.click('#pickDetail [data-depth="3"]');
  await page.click('#pickSubmit');
  assert.equal((await api(endpoint)).box.location, null);
  await submit('#boxSubmitBtn', 'PATCH', endpoint);
  await page.click('#boxLocation');
  await depth(3).filter({hasText:'已有盒'}).waitFor();
  await page.click('#freezerDetail [data-move="' + box.id + '"]');
  await page.click('#pickFront [data-layer="1"]');
  await page.click('#pickFront [data-drawer="1-C02"]');
  await page.click('#pickDetail [data-depth="1"]');
  await submit('#pickSubmit', 'PATCH', endpoint);
  await depth(1).filter({hasText:'已有盒'}).waitFor();

  // 布局调整不能移除已占用的列，允许缩减空架。
  await page.click('#layoutBtn');
  await layoutField('columns').fill('2');
  await page.waitForSelector('#layoutForm .field-error:visible');
  assert.ok(await page.isDisabled(layoutSubmit));
  await layoutField('columns').fill('3');
  await layoutField('rows', 1).fill('1');
  await submit(layoutSubmit, 'PATCH', primaryUrl);
  await page.waitForSelector('#layoutDialog', { state: 'hidden' });
  const [topRack, bottomRack] = primary.layout.layers[0].racks;
  assert.equal(await map.locator('button[data-drawer]').count(), topRack.rows * topRack.columns + bottomRack.columns);
  await search('L1-A01-4');
  await page.click('[data-show-position]');
  await depth(4).filter({hasText:'新建盒'}).waitFor();
  assert.equal(await map.locator('[data-depth="4"][aria-pressed="true"]').count(), 1);

  // 另一端抢先定位了待放的盒子。失败后不应再次提交旧选项。
  const loose = (await api('/api/boxes', {method:'POST',data:{name:'待放盒'}})).box;
  await page.reload();
  await depth(1).click();
  await page.waitForSelector('#placeDialog[open]');
  const remote = {freezerId:primary.id,layer:2,rack:2,row:1,column:2,depth:2};
  await api('/api/boxes/' + loose.id, {method:'PATCH',data:{location:remote}});
  await page.click('#placeSubmit');
  await page.waitForSelector('#placeDialog', {state:'hidden'});
  assert.deepEqual((await api('/api/boxes/' + loose.id)).box.location, remote);

  // 新增设备并改名，单独改变第一架的尺寸和抽屉深度。
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.click('#addFreezerBtn');
  await page.fill('#freezerName', '新增冰箱');
  await layoutField('rows').fill('2');
  await layoutField('columns').fill('3');
  await layoutField('depth').fill('3');
  const { freezer: second } = await submit(layoutSubmit, 'POST', '/api/freezers');
  assert.equal(second.name, '新增冰箱');
  assert.notEqual(second.id, primary.id);
  await page.locator('#layoutDialog').waitFor({ state: 'hidden' });
  await page.selectOption('#freezerSelect', second.id);
  await drawer(1, '1-C02', 3);
  assert.equal(await map.locator('[data-drawer^="1-"]').count(), 6);
  const secondUrl = '/api/freezers/' + second.id;
  const newName = '西区备用冰箱';
  await page.click('#layoutBtn');
  await page.fill('#freezerName', newName);
  await layoutField('depth').fill('5');
  await submit(layoutSubmit, 'PATCH', secondUrl);
  await page.locator('#layoutDialog').waitFor({ state: 'hidden' });
  const cabinets = (await api('/api/boxes')).freezers;
  const updated = cabinets.find(f => f.id === second.id);
  assert.equal(updated.name, newName);
  assert.notEqual(updated.revision, second.revision);
  assert.equal(updated.layout.layers[0].racks[0].depth, 5);
  assert.equal(cabinets.find(f => f.id === primary.id).layout.layers[0].racks[0].depth, 4);

  // 同一层、架、排、列、深度在不同冰箱可以分别放盒。
  await drawer(1, '1-C02', 5);
  await depth(1).click();
  await page.fill('#boxNameInput', '备用盒');
  const { box: spare } = await submit('#boxSubmitBtn', 'POST', '/api/boxes');
  const source = (await api(endpoint)).box.location;
  assert.deepEqual(source, { freezerId: primary.id, layer: 1, rack: 1, row: 2, column: 3, depth: 1 });
  assert.deepEqual(spare.location, { ...source, freezerId: second.id });
  await api('/api/boxes/' + spare.id + '/slots/23', { method: 'PUT', data: { strainName: 'TEST-023' } });
  await api('/api/boxes/' + created.id + '/slots/19', { method: 'PUT', data: { strainName: 'TEST-019' } });

  // 跨设备移位应按目标抽屉的容量和占用情况选位，保留原菌株。
  await page.click('#navFreezer');
  await page.selectOption('#freezerSelect', primary.id);
  await drawer(1, '1-C02');
  await depth(1).filter({ hasText: '已有盒' }).waitFor();
  await page.click('#freezerDetail [data-move="' + box.id + '"]');
  await page.selectOption('#pickFreezerSelect', second.id);
  await page.click('#pickFront [data-layer="1"]');
  await page.click('#pickFront [data-drawer="1-C02"]');
  assert.ok(await page.isDisabled('#pickDetail [data-depth="1"]'));
  await page.click('#pickDetail [data-depth="5"]');
  await submit('#pickSubmit', 'PATCH', endpoint);
  await page.locator('#pickDialog').waitFor({ state: 'hidden' });
  const moved = (await api(endpoint)).box;
  assert.deepEqual(moved.location, { ...spare.location, depth: 5 });
  assert.equal(moved.slots[0].strainName, 'TEST-017');
  await page.selectOption('#freezerSelect', primary.id);
  await drawer(1, '1-C02');
  assert.doesNotMatch(await depth(1).innerText(), /已有盒|备用盒/);

  // 按冰箱名查找，并从结果直达另一台冰箱的正确盒位。
  await search(newName);
  await page.locator('#searchResults [data-result-slot="17"]').waitFor();
  await page.locator('#searchResults [data-result-slot="23"]').waitFor();
  assert.equal(await page.locator('#searchResults [data-result-slot="19"]').count(), 0);
  await page.click('#searchResults [data-show-position="' + box.id + '"]');
  await depth(5).filter({ hasText: '已有盒' }).waitFor();
  assert.equal(await page.inputValue('#freezerSelect'), second.id);
  assert.equal(await depth(5).getAttribute('aria-pressed'), 'true');
  await depth(1).filter({ hasText: '备用盒' }).waitFor();

  // 清单、筛选和导出包含且只包含选中设备的记录。
  await page.click('#navInventory');
  await page.fill('#invSearch', '');
  await page.locator('#invTbody [data-inv-slot="19"]').waitFor();
  await page.selectOption('#invFreezerFilter', second.id);
  const rows = page.locator('#invTbody [data-inv-slot]');
  assert.equal(await rows.count(), 2);
  for (const row of await rows.allInnerTexts()) assert.ok(row.includes(newName), row);
  const filteredDownload = page.waitForEvent('download');
  await page.click('#invExportBtn');
  const filteredCsv = fs.readFileSync(await (await filteredDownload).path(), 'utf8');
  assert.ok(filteredCsv.includes(newName));
  assert.match(filteredCsv, /TEST-017/);
  assert.match(filteredCsv, /TEST-023/);
  assert.doesNotMatch(filteredCsv, /TEST-019/);
  await page.selectOption('#invFreezerFilter', primary.id);
  assert.equal(await rows.count(), 1);
  assert.match(await rows.innerText(), /TEST-019/);

  // 先验证已使用的第 5 个盒位会阻止缩短抽屉，再删除空设备。
  await page.click('#navFreezer');
  await page.selectOption('#freezerSelect', second.id);
  await page.click('#layoutBtn');
  await layoutField('depth').fill('4');
  await page.waitForSelector('#layoutForm .field-error:visible');
  assert.ok(await page.isDisabled(layoutSubmit));
  await page.keyboard.press('Escape');
  await page.locator('#layoutDialog').waitFor({ state: 'hidden' });
  const { freezer: empty } = await api('/api/freezers', {
    method: 'POST', data: { name: '空设备', layout: second.layout },
  });
  await page.reload();
  await page.selectOption('#freezerSelect', empty.id);
  await page.click('#layoutBtn');
  await page.click('#deleteFreezerBtn');
  await page.waitForSelector('#removeFreezerDialog[open]');
  await submit('#removeFreezerSubmit', 'DELETE', '/api/freezers/' + empty.id + '?revision=' + empty.revision);
  await page.locator('#removeFreezerDialog').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#freezerSelect option[value="' + empty.id + '"]').count(), 0);
  assert.deepEqual((await api('/api/boxes')).freezers.map(f => f.id).sort(), [primary.id, second.id].sort());

  // 另一个标签页替换同一格记录后，旧搜索结果不能打开替换后的记录。
  await search('TEST-017');
  await result.filter({ hasText: 'TEST-017' }).waitFor();
  const peer = await context.newPage();
  await peer.goto('/#/box/' + box.id + '/slot/17');
  await peer.locator('#slotDrawer[aria-hidden="false"]').waitFor();
  assert.equal(await peer.inputValue('#strainName'), 'TEST-017');
  await peer.fill('#strainName', 'REPLACEMENT-042');
  await peer.click('#saveSlotBtn');
  await peer.locator('#slotDrawer[aria-hidden="true"]').waitFor({ state: 'attached' });
  assert.equal((await api(endpoint)).box.slots[0].strainName, 'REPLACEMENT-042');
  await result.click();
  await page.locator('#toastRegion').getByText(/该格记录已变更/).waitFor();
  assert.equal(await page.getAttribute('#slotDrawer', 'aria-hidden'), 'true');
  assert.doesNotMatch(page.url(), /\/slot\/17$/);

  // 另一页删除当前空冰箱后，搜索可以读到新数据，但不能偷偷把旧地图的放入目标切走。
  const { freezer: retired } = await api('/api/freezers', {
    method: 'POST', data: { name: '已停用的空冰箱', layout: second.layout },
  });
  await page.reload();
  await page.locator('#loadingState').waitFor({ state: 'hidden' });
  if (await map.isHidden()) await page.click('#navFreezer');
  await page.selectOption('#freezerSelect', retired.id);
  await drawer(1, '1-A01', 3);
  await peer.click('#navFreezer');
  await peer.selectOption('#freezerSelect', retired.id);
  await peer.click('#layoutBtn');
  await peer.click('#deleteFreezerBtn');
  await peer.click('#removeFreezerSubmit');
  await peer.locator('#removeFreezerDialog').waitFor({ state: 'hidden' });
  assert.ok(!(await api('/api/boxes')).freezers.some(f => f.id === retired.id));
  await search('TEST-023');
  await page.locator('#searchResults [data-result-slot="23"]').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.inputValue('#freezerSelect'), retired.id);
  await depth(1).click();
  await page.locator('#boxModal[aria-hidden="false"]').waitFor();
  assert.ok((await page.innerText('#boxLocationPick')).includes(retired.name));
  await page.click('#boxCancelBtn');
  await peer.close();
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
