// 在项目根目录运行 node tests/ai-search.cjs。仅使用临时数据库和本机模拟服务。
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const host = '127.0.0.1';
const key = 'fake-e2e-credential';
const alias = 'RAVEN-CB9Z';
const query = '帮我找那份海蓝色的文件夹';
const cabinet = '北区测试柜-4C9';
const boxName = '仅本地的示例盒-32R';
const note = '本地备注-5K8';
const incoming = [];
let fail = false;

function mockModel(req, res) {
  let raw = '';
  req.setEncoding('utf8');
  req.on('data', chunk => { raw += chunk; });
  req.on('end', () => {
    incoming.push({ method: req.method, path: req.url, auth: req.headers.authorization, raw });
    res.writeHead(fail ? 503 : 200, { 'Content-Type': 'application/json' });
    if (fail) return res.end(JSON.stringify({ error: 'PRIVATE-UPSTREAM-' + key }));
    const filters = incoming.length === 1 ? { slot: 17 } : { terms: [], aliases: [alias] };
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(filters) } }] }));
  });
}

async function exercise(browser, baseURL, modelUrl, dir) {
  const page = await browser.newPage({ baseURL, viewport: { width: 1366, height: 900 } });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.request().url().startsWith(baseURL + '/')
    ? route.continue() : route.abort());
  async function api(url, data, method = 'POST') {
    const response = await page.request.fetch(url, { method: data ? method : 'GET', data, failOnStatusCode: true });
    return response.json();
  }
  async function run(url, action) {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url() === baseURL + url && r.request().method() !== 'GET'),
      action(),
    ]);
    assert.ok(response.ok(), url + ' HTTP ' + response.status());
    const data = await response.json();
    assert.ok(!JSON.stringify(data).includes(key));
    return data;
  }
  const { freezers: [primary] } = await api('/api/boxes');
  const { freezer: secondary } = await api('/api/freezers', { name: cabinet, layout: primary.layout });
  const location = { freezerId: secondary.id, layer: 2, rack: 1, row: 2, column: 2, depth: 3 };
  const { box } = await api('/api/boxes', { name: boxName, location });
  await api('/api/boxes/' + box.id + '/slots/29', { strainName: alias, notes: note }, 'PUT');
  const { box: other } = await api('/api/boxes', {
    name: '对照盒', location: { ...location, freezerId: primary.id },
  });
  await api('/api/boxes/' + other.id + '/slots/29', { strainName: 'OTHER-29' }, 'PUT');

  async function openSearch() {
    await page.click('#smartSearchBtn');
    await page.locator('#smartSearchDialog').waitFor();
    await page.selectOption('#smartFreezer', secondary.id);
  }
  async function search(text, shortcut = false) {
    await page.fill('#smartQuery', text);
    return run('/api/ai/search', () => shortcut
      ? page.press('#smartQuery', 'Control+Enter') : page.click('#smartSubmit'));
  }
  const records = page.locator('#smartResults .smart-record');
  const target = records.filter({ hasText: alias });
  await page.goto('/#/freezer');
  await page.waitForSelector('#freezerView');
  await openSearch();
  const offline = await search(query);
  assert.equal(offline.mode, 'offline');
  assert.equal(offline.results.length, 0);
  assert.equal(incoming.length, 0);

  // 只将模拟服务地址和假密钥填入自定义配置。
  await page.click('#aiSettingsBtn');
  await page.waitForSelector('#aiConfigDialog');
  assert.equal(await page.inputValue('#aiProvider'), 'offline');
  const providers = await page.locator('#aiProvider option').evaluateAll(options => options.map(o => o.value));
  assert.deepEqual(providers, ['offline', 'qwen4', 'deepseek', 'doubao', 'ollama', 'lmstudio', 'llamacpp', 'custom']);
  await page.selectOption('#aiProvider', 'qwen4');
  assert.equal(await page.inputValue('#aiModel'), 'qwen4:35b-a3b');
  assert.ok(await page.isVisible('#qwenInfo'));
  assert.ok(await page.isHidden('#aiApiKey'));
  await page.selectOption('#aiProvider', 'custom');
  await page.fill('#aiBaseUrl', modelUrl);
  await page.fill('#aiModel', 'fake-model');
  await page.fill('#aiApiKey', key);
  const test = await run('/api/ai/test', () => page.click('#aiTestBtn'));
  assert.equal(test.ok, true);
  await page.locator('#aiConfigStatus').filter({ hasText: /成功|可用|连通|正常|通过/ }).waitFor();
  assert.ok(await page.isVisible('#aiConfigDialog'));
  assert.equal(await page.inputValue('#aiApiKey'), '');
  await page.click('#aiSaveBtn');
  await page.locator('#aiConfigDialog').waitFor({ state: 'hidden' });
  const config = await api('/api/ai/config');
  assert.equal(config.provider, 'custom');
  assert.equal(config.hasKey, true);
  assert.ok(!JSON.stringify(config).includes(key));
  assert.ok(!(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).includes(key));
  assert.ok(!fs.readFileSync(path.join(dir, 'ai-settings.json'), 'utf8').includes(key));
  const backup = JSON.stringify(await api('/api/export'));
  assert.ok(!backup.includes(key) && !backup.includes(modelUrl));

  // 模型只提供别名，命中必须来自本地记录。地图应高亮目标冰箱和盒位。
  assert.ok(await page.isChecked('#smartUseModel'));
  await page.selectOption('#smartFreezer', secondary.id);
  const parsed = await search(query, true);
  assert.equal(parsed.mode, 'model');
  assert.deepEqual(parsed.terms, [alias]);
  assert.deepEqual(parsed.results.map(r => [r.boxId, r.slot]), [[box.id, 29]]);
  await target.waitFor();
  assert.equal(await records.count(), 1);
  await target.locator('[data-smart-map]').click();
  await page.locator('#freezerDetail [data-depth="3"][aria-pressed="true"]').filter({ hasText: boxName }).waitFor();
  assert.equal(await page.inputValue('#freezerSelect'), secondary.id);
  assert.equal(await page.getAttribute('#freezerFront [data-drawer="1-B02"]', 'aria-pressed'), 'true');

  // 模型不可用时仅在所选冰箱内离线匹配，不能泄露上游响应。
  fail = true;
  await page.setViewportSize({ width: 390, height: 844 });
  await openSearch();
  const fallback = await search('第29格');
  assert.equal(fallback.mode, 'fallback');
  assert.deepEqual(fallback.results.map(r => r.boxId), [box.id]);
  assert.ok(!JSON.stringify(fallback).includes('PRIVATE-UPSTREAM'));
  await page.locator('#smartStatus').filter({ hasText: /离线|本地|本机/ }).waitFor();
  assert.ok(await page.locator('#smartSearchDialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await target.locator('[data-smart-open]').click();
  await page.locator('#slotDrawer.open').waitFor();
  assert.equal(await page.inputValue('#strainName'), alias);
  assert.equal(await page.innerText('#drawerSlotNo'), '29');
  assert.equal(await page.inputValue('#notes'), note);

  assert.equal(incoming.length, 3);
  const descriptions = ['查询第17格的记录', query, '第29格'];
  incoming.forEach(({ method, path, auth, raw }, i) => {
    assert.equal(method, 'POST');
    assert.equal(path, '/v1/chat/completions');
    assert.equal(auth, 'Bearer ' + key);
    const body = JSON.parse(raw);
    assert.equal(body.messages.length, 2);
    assert.deepEqual(body.messages[1], { role: 'user', content: descriptions[i] });
    for (const value of [key, cabinet, secondary.id, boxName, box.id, alias, note, 'OTHER-29']) {
      assert.ok(!JSON.stringify(body).includes(value), '模型请求带出了额外信息');
    }
  });
  assert.deepEqual(errors, []);
}

async function main() {
  const mock = http.createServer(mockModel).listen(0, host);
  await once(mock, 'listening');
  const modelUrl = 'http://' + host + ':' + mock.address().port + '/v1';
  const probe = net.createServer().listen(0, host);
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const baseURL = 'http://' + host + ':' + port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strainbox-ai-'));
  const server = spawn('py', ['-3.11', '-B', 'app.py'], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, HOST: host, PORT: String(port), STRAINBOX_DATA_DIR: dir, PYTHONUTF8: '1' },
  });
  let browser;
  try {
    const startup = await Promise.race([
      once(server.stdout, 'data', { signal: AbortSignal.timeout(10000) }),
      once(server, 'exit').then(([code]) => { throw Error('测试服务启动失败 ' + code); }),
    ]);
    assert.ok(startup[0].toString().includes(baseURL));
    browser = await chromium.launch({ channel: 'chrome' });
    await exercise(browser, baseURL, modelUrl, dir);
    console.log('智能检索本机模拟及离线回退测试通过');
  } finally {
    mock.close();
    if (server.pid && server.exitCode === null) {
      spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { windowsHide: true });
    }
    await browser?.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
