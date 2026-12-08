import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

// Run against an existing Edge debugging endpoint: node test/smoke-v024-launcher.mjs [port]
const port = process.argv[2] ?? '41926';
assert.match(port, /^\d+$/, 'Supply an existing Edge CDP port');
const cdpOrigin = `http://127.0.0.1:${port}`;
const progressModule = pathToFileURL(join(homedir(), '.dsh', 'script-progress', 'progress.mjs'));
const { Progress } = await import(progressModule).catch((error) => {
  if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  return { Progress: class { update() {} close() {} } };
});

const assets = new Map(await Promise.all([
  ['launcher.html', 'text/html; charset=utf-8'],
  ['qq-penguin.png', 'image/png'],
  ['support-wechat.jpg', 'image/jpeg'],
  ['support-alipay.jpg', 'image/jpeg'],
].map(async ([name, type]) => [
  `/${name}`, { type, body: await readFile(new URL(`../app/src/main/assets/${name}`, import.meta.url)) },
])));
const sourceHash = createHash('sha256').update(assets.get('/launcher.html').body).digest('hex');

const server = createServer((request, response) => {
  const asset = assets.get(request.url);
  if (request.method === 'GET' && asset) {
    response.writeHead(200, { 'Content-Type': asset.type, 'Cache-Control': 'no-store' }).end(asset.body);
    return;
  }
  response.writeHead(request.url === '/favicon.ico' ? 204 : 404).end();
});

async function cdpHttp(path, options = {}) {
  const response = await fetch(`${cdpOrigin}${path}`, { ...options, signal: AbortSignal.timeout(5000) });
  assert.ok(response.ok, `${path}: HTTP ${response.status}`);
  return response;
}

async function connectDebugger(url, onEvent) {
  const socket = new WebSocket(url);
  const pending = new Map();
  let id = 0;
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (message.method) onEvent(message.method, message.params);
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.error) request.reject(new Error(`${request.method}: ${message.error.message}`));
    else request.resolve(message.result);
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('Connecting to the test tab timed out'));
    }, 5000);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Could not connect to the test tab')); }, { once: true });
  });
  function command(method, params = {}) {
    assert.equal(socket.readyState, WebSocket.OPEN, 'Test tab debugger disconnected');
    return new Promise((resolve, reject) => {
      const requestId = ++id;
      const timer = setTimeout(() => {
        pending.delete(requestId);
        reject(new Error(`${method} timed out`));
      }, 5000);
      pending.set(requestId, { method, timer, resolve, reject });
      socket.send(JSON.stringify({ id: requestId, method, params }));
    });
  }
  return { command, close: () => socket.close() };
}

const sizes = [[568, 320], [640, 360], [844, 390], [1024, 640], [320, 568]];
const nativeIdle = {
  version: '0.2.4', gameMode: '', gameStatus: '', gameFailed: false,
  phase: 'idle', message: '', latestVersion: '', notes: '', total: 0, bytes: 0,
  environment: 'Node.js 运行环境就绪', files: '游戏文件完整', service: '未启动',
  checkingHealth: false, verifying: false, verifyStatus: '', diagnostic: '', logs: [],
};
const browserErrors = [];
const failures = [];
const progress = new Progress({ total: sizes.length * 6, label: 'Android launcher smoke', unit: 'case' });
const started = performance.now();
let tab;
let debuggerClient;
let loadListener;
let passed = 0;
let touches = 0;
let testedCases = 0;

try {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  tab = await cdpHttp('/json/new?about:blank', { method: 'PUT' }).then((response) => response.json());
  debuggerClient = await connectDebugger(tab.webSocketDebuggerUrl, (method, params) => {
    if (method === 'Page.loadEventFired') loadListener?.();
    if (method === 'Runtime.exceptionThrown') {
      browserErrors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    }
    if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
      browserErrors.push(params.args.map((arg) => arg.value ?? arg.description).join(' '));
    }
    if (method === 'Log.entryAdded' && params.entry.level === 'error') browserErrors.push(params.entry.text);
  });
  const { command } = debuggerClient;
  await Promise.all(['Page.enable', 'Runtime.enable', 'Log.enable'].map((method) => command(method)));
  await command('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await command('Page.addScriptToEvaluateOnNewDocument', { source: `
    const bridgeCalls = [];
    window.Launcher = { run(command) { bridgeCalls.push(command); } };
    const observedTouches = [];
    for (const type of ['touchstart', 'click']) {
      document.addEventListener(type, (event) => {
        const control = event.target.closest('button, a');
        observedTouches.push({ type, trusted: event.isTrusted, id: control?.id || null,
          command: control?.dataset.command || null });
      }, { capture: true, passive: true });
    }
  ` });

  async function browser(fn, ...args) {
    const { result, exceptionDetails } = await command('Runtime.evaluate', {
      expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true,
    });
    assert.equal(exceptionDetails, undefined, result.description ?? JSON.stringify(exceptionDetails));
    return result.value;
  }

  async function load(width, height) {
    await command('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true });
    const loaded = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Launcher load event timed out')), 5000);
      loadListener = () => { clearTimeout(timer); resolve(); };
    });
    const navigation = await command('Page.navigate', { url: `${origin}/launcher.html` });
    assert.equal(navigation.errorText, undefined);
    await loaded;
    loadListener = null;
    const metrics = await browser(() => [innerWidth, innerHeight, visualViewport.width, visualViewport.height,
      navigator.maxTouchPoints, typeof window.renderLauncher, bridgeCalls]);
    assert.deepEqual(metrics, [width, height, width, height, 1, 'function', ['ready']]);
  }

  const state = (overrides = {}) => browser((next) => window.renderLauncher(next), { ...nativeIdle, ...overrides });
  const details = (selectors) => browser((selectors) => selectors.map((selector) => {
    const element = document.querySelector(selector);
    return { text: element.textContent.trim(), visible: !!element.getClientRects().length,
      disabled: element.disabled ?? false, value: element.getAttribute('value') };
  }), selectors);

  async function tap(selector, expectedCommand = null, disabled = false) {
    await command('Page.bringToFront');
    const point = await browser((query) => {
      const target = document.querySelector(query);
      if (!target?.getClientRects().length) throw new Error(`Hidden or missing control: ${query}`);
      let { x, y, width, height } = target.getBoundingClientRect();
      if (x < 0 || x + width > innerWidth || y < 0 || y + height > innerHeight) {
        target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        ({ x, y, width, height } = target.getBoundingClientRect());
      }
      x = Math.round(x + width / 2);
      y = Math.round(y + height / 2);
      const hit = document.elementFromPoint(x, y);
      return { x, y, hit: target.contains(hit), covering: hit?.outerHTML.slice(0, 160),
        eventIndex: observedTouches.length, commandIndex: bridgeCalls.length,
        id: target.id || null, command: target.dataset.command || null };
    }, selector);
    assert.ok(point.hit, `${selector} at ${point.x},${point.y} hit ${point.covering}`);
    await command('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.x, y: point.y }] });
    await command('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    touches++;
    const expectedEvents = (disabled ? ['touchstart'] : ['touchstart', 'click']).map((type) => ({
      type, trusted: true, id: point.id, command: point.command,
    }));
    const observe = () => browser(({ eventIndex, commandIndex }) => ({
      events: observedTouches.slice(eventIndex), commands: bridgeCalls.slice(commandIndex),
    }), point);
    const deadline = performance.now() + 1000;
    let observation = await observe();
    while (observation.events.length < expectedEvents.length && performance.now() < deadline) {
      await delay(25);
      observation = await observe();
    }
    assert.deepEqual(observation.events, expectedEvents, `${selector}: trusted touch and click events`);
    assert.deepEqual(observation.commands, expectedCommand ? [expectedCommand] : [], `${selector}: bridge commands`);
  }

  async function tabTo(panel) {
    await tap(`#tab-${panel}`);
    const tabs = await browser(() => [...document.querySelectorAll('[role=tab]')].map((tab) => ({
      name: tab.dataset.panel, selected: tab.getAttribute('aria-selected'), tabindex: tab.tabIndex,
      visible: !!document.getElementById(tab.getAttribute('aria-controls')).getClientRects().length,
    })));
    assert.deepEqual(tabs, ['play', 'update', 'health', 'logs'].map((name) => ({
      name, selected: String(name === panel), tabindex: name === panel ? 0 : -1, visible: name === panel,
    })));
  }

  async function checkLayout(label, dialog = null) {
    const problems = await browser((dialog) => {
      const root = dialog ? document.querySelector(dialog) : document.querySelector('main');
      const issues = [];
      const visible = [...root.querySelectorAll('.card, button, a')].filter((element) => element.getClientRects().length);
      const name = (element) => element.id || element.textContent.trim().slice(0, 40);
      const controls = visible.filter((element) => element.matches('button, a'));
      const epsilon = 1;
      if (Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) > innerWidth + epsilon) {
        issues.push(`document width ${document.documentElement.scrollWidth} > ${innerWidth}`);
      }
      for (const element of [root, ...visible]) {
        const { left, right, width } = element.getBoundingClientRect();
        if (left < -epsilon || right > innerWidth + epsilon) issues.push(`${name(element)} outside viewport: ${left}–${right}`);
        if (element.scrollWidth > width + epsilon) issues.push(`${name(element)} scroll width ${element.scrollWidth} > ${width}`);
      }
      for (const [index, first] of controls.entries()) {
        for (const second of controls.slice(index + 1)) {
          const a = first.getBoundingClientRect();
          const b = second.getBoundingClientRect();
          if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > epsilon &&
              Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > epsilon) {
            issues.push(`${name(first)} overlaps ${name(second)}`);
          }
        }
      }
      return issues;
    }, dialog);
    assert.deepEqual(problems, [], label);
  }

  async function image(name) {
    const metadata = await browser(async (name) => {
      const element = document.querySelector(`img[src="${name}"]`);
      await element.decode();
      return { sameOrigin: new URL(element.currentSrc).origin === location.origin,
        dimensions: [element.naturalWidth, element.naturalHeight], displayed: !!element.getClientRects().length };
    }, name);
    assert.ok(metadata.sameOrigin && metadata.displayed && metadata.dimensions.every((length) => length > 0), name);
    return metadata.dimensions.join('x');
  }

  async function testCase(size, name, run) {
    const errorIndex = browserErrors.length;
    try {
      const info = await run();
      assert.deepEqual(browserErrors.slice(errorIndex), [], 'No page errors');
      passed++;
      console.log(`PASS ${size} ${name}${info ? ` (${info})` : ''}`);
    } catch (error) {
      failures.push(`${size} ${name}: ${error.message}`);
      console.error(`FAIL ${failures.at(-1)}`);
    } finally {
      progress.update(++testedCases, `${size} ${name}`);
    }
  }

  console.log(`Edge launcher test tab ${tab.id} | launcher.html SHA-256 ${sourceHash}`);
  for (const [width, height] of sizes) {
    const size = `${width}x${height}`;
    await testCase(size, 'local and cloud launch, starting status, stop', async () => {
      await load(width, height);
      await state();
      await checkLayout('idle play');
      const buttons = await browser(() => ['launch', 'launch-cloud'].map((id) => {
        const element = document.getElementById(id);
        const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
        return { left, right, top, bottom, width, height, disabled: element.disabled };
      }));
      const [local, cloud] = buttons;
      assert.ok(!local.disabled && !cloud.disabled && local.right < cloud.left && Math.abs(local.top - cloud.top) < 1
        && local.height >= 44 && cloud.height >= 44, JSON.stringify(buttons));
      assert.equal((await details(['#stop-game']))[0].visible, false);
      for (const [mode, selector, labelSelector, action, loadingLabel] of [
        ['local', '#launch', '#launch-label', 'play', '正在启动…'],
        ['cloud', '#launch-cloud', '#cloud-label', 'cloud', '正在连接…'],
      ]) {
        await tap(selector, action);
        const gameStatus = mode === 'local' ? '正在准备本机游戏资源…' : '正在连接云服并核对本机游戏资源…';
        await state({ gameMode: mode, gameStatus, service: '本机服务正在准备游戏会话' });
        const [localButton, cloudButton, label, status, stop, service] = await details([
          '#launch', '#launch-cloud', labelSelector,
          '#game-status', '#stop-game', '#mini-service',
        ]);
        assert.ok(localButton.disabled && cloudButton.disabled);
        assert.equal(label.text, loadingLabel);
        assert.ok(status.visible && stop.visible && !stop.disabled);
        assert.equal(status.text, gameStatus);
        assert.equal(service.text, '本机服务正在准备游戏会话');
        await checkLayout(`${mode} starting`);
        await tap(selector, null, true);
        await tap('#stop-game', 'stop');
        await state();
        const [idleStatus, idleStop, idleLocal, idleCloud] = await details(['#game-status', '#stop-game', '#launch', '#launch-cloud']);
        assert.ok(!idleStatus.visible && !idleStop.visible && !idleLocal.disabled && !idleCloud.disabled);
      }
      return `local ${Math.round(local.width)}px, cloud ${Math.round(cloud.width)}px, gap ${Math.round(cloud.left - local.right)}px`;
    });

    await testCase(size, 'four tabs, health and verification', async () => {
      await state();
      await tabTo('play');
      await tap('#play [data-command="health"]', 'health');
      await tabTo('update');
      await checkLayout('update idle');
      await tabTo('health');
      await checkLayout('health');
      const [environment, files, service] = await details(['#environment', '#files', '#service']);
      assert.deepEqual([environment.text, files.text, service.text], [nativeIdle.environment, nativeIdle.files, nativeIdle.service]);
      await tap('#health [data-command="health"]', 'health');
      await state({ checkingHealth: true });
      assert.equal((await details(['#health [data-command="health"]']))[0].disabled, true);
      await tap('#verify-game', 'verify');
      await state({ verifying: true, verifyStatus: '正在校验游戏文件…' });
      const [verify, working] = await details(['#verify-game', '#verify-status']);
      assert.ok(verify.disabled && verify.visible);
      assert.equal(verify.text, '正在校验…');
      assert.equal(working.text, '正在校验游戏文件…');
      await state({ verifyStatus: '完整性校验通过' });
      assert.equal((await details(['#verify-status']))[0].text, '完整性校验通过');
      await tabTo('logs');
      await checkLayout('logs');
    });

    await testCase(size, 'diagnostic logs and bridge commands', async () => {
      await tabTo('logs');
      await state({ diagnostic: '检测到启动异常', logs: ['[12:00:00] 选择加入云服', '[12:00:01] 正在准备本机游戏资源'] });
      const [diagnostic, log] = await details(['#diagnostic', '#runtime-log']);
      assert.equal(diagnostic.text, '检测到启动异常');
      assert.equal(log.text, '[12:00:00] 选择加入云服\n[12:00:01] 正在准备本机游戏资源');
      await tap('[data-command="export"]', 'export');
      await tap('[data-command="clear-log"]', 'clear-log');
      await state();
      assert.equal((await details(['#runtime-log']))[0].text, '等待启动…');
    });

    await testCase(size, 'update and transfer states', async () => {
      await tabTo('update');
      await state();
      await tap('#check-update', 'check');
      await state({ phase: 'checking' });
      assert.equal((await details(['#check-update']))[0].disabled, true);
      const release = { latestVersion: '0.2.5', total: 80 * 1024 * 1024, notes: '安卓安装包测试更新', message: '测试镜像已连接' };
      await state({ ...release, phase: 'available' });
      const available = await details(['#latest-version', '#update-notes', '#total-size', '#sync-detail', '#transfer']);
      assert.deepEqual(available.map((element) => element.text), ['0.2.5', release.notes, '80.0 MiB', release.message, '下载进度']);
      assert.equal(available.at(-1).visible, false);
      await tap('#download-update', 'download');
      await state({ ...release, phase: 'downloading', bytes: 0 });
      assert.equal((await details(['#transfer-label']))[0].text, '正在准备下载');
      await state({ ...release, phase: 'downloading', bytes: release.total / 4 });
      const [transfer, sizeText, percent, bar, cancel] = await details(['#transfer', '#transfer-size', '#percent', '#progress', '#cancel-update']);
      assert.ok(transfer.visible && cancel.visible && !cancel.disabled);
      assert.equal(sizeText.text, '已下载 20.0 MiB / 80.0 MiB');
      assert.equal(percent.text, '25%');
      assert.equal(bar.value, '25');
      await checkLayout('downloading');
      await tap('#cancel-update', 'cancel');
      await state({ ...release, phase: 'cancelling', bytes: release.total / 4 });
      assert.equal((await details(['#cancel-update']))[0].disabled, true);
      await state({ ...release, phase: 'available' });
      await tap('#download-update', 'download');
      await state({ ...release, phase: 'verifying', bytes: release.total });
      const [verifyLabel, verifyBar, cancelVerify] = await details(['#transfer-label', '#progress', '#cancel-update']);
      assert.deepEqual([verifyLabel.text, verifyBar.value, cancelVerify.text], ['正在验证', '100', '取消更新']);
      await state({ ...release, phase: 'ready', bytes: release.total });
      assert.equal((await details(['#update-steps li:last-child small']))[0].text, '待确认');
      await tap('#install-update', 'install');
      await state({ phase: 'up-to-date' });
      const [source, recheck, download, install, checkStep] = await details([
        '#source-status', '#check-update', '#download-update', '#install-update', '#update-steps li:first-child small',
      ]);
      assert.deepEqual([source.text, recheck.text, checkStep.text], ['已是最新版本', '重新检查↻', '已完成']);
      assert.ok(recheck.visible && !download.visible && !install.visible);
      await tap('#check-update', 'check');
    });

    await testCase(size, 'cumulative content update does not request APK installation', async () => {
      await tabTo('update');
      const delta = { incremental: true, latestVersion: '0.2.6-fixture', total: 6 * 1024 * 1024 };
      await state({ ...delta, phase: 'available' });
      const [download, step] = await details(['#download-update', '#step-download']);
      assert.deepEqual([download.text, step.text], ['下载游戏增量', '下载增量']);
      await tap('#download-update', 'download');
      await state({ ...delta, phase: 'verifying', bytes: delta.total });
      await tabTo('play');
      assert.ok((await details(['#launch', '#launch-cloud'])).every(button => button.disabled));
      await tabTo('update');
      await state({ ...delta, phase: 'staged', bytes: delta.total });
      const [status, apply, install] = await details(['#source-status', '#update-steps li:last-child small', '#install-update']);
      assert.deepEqual([status.text, apply.text, install.visible], ['增量已就绪', '待启动', false]);
      await tabTo('play');
      await tap('#launch', 'play');
    });

    await testCase(size, 'announcement and support dialogs with bundled assets', async () => {
      await tabTo('play');
      await state();
      await tap('#show-news');
      const [news, headline] = await details(['#news', '#news .release-notes h3']);
      assert.ok(news.visible && news.text.includes('不稳定版本'));
      assert.equal(headline.text, 'v0.2.4 云服联机');
      await checkLayout('announcement dialog', '#news');
      await tap('#close-news');
      assert.equal((await details(['#news']))[0].visible, false);
      const qq = await image('qq-penguin.png');
      await tap('#show-support');
      const [support] = await details(['#support']);
      assert.ok(support.visible && support.text.includes('服务器维持和 Agent API 消耗费用'));
      const wechat = await image('support-wechat.jpg');
      const alipay = await image('support-alipay.jpg');
      await checkLayout('support dialog', '#support');
      await tap('#close-support');
      assert.equal((await details(['#support']))[0].visible, false);
      await tap('#show-support');
      assert.equal(await browser(() => window.closeSupport()), true, 'Android Back closes the dialog');
      assert.equal((await details(['#support']))[0].visible, false);
      assert.equal(await browser(() => window.closeSupport()), false, 'Android Back can fall through without an open dialog');
      return `QQ ${qq}, WeChat ${wechat}, Alipay ${alipay}`;
    });
  }
} finally {
  debuggerClient?.close();
  try {
    if (tab) {
      await cdpHttp(`/json/close/${tab.id}`);
      const tabStillOpen = async () => {
        const tabs = await cdpHttp('/json/list').then((response) => response.json());
        return tabs.some(({ id }) => id === tab.id);
      };
      const deadline = performance.now() + 3000;
      let open = await tabStillOpen();
      while (open && performance.now() < deadline) {
        await delay(50);
        open = await tabStillOpen();
      }
      assert.equal(open, false, 'The isolated test tab was closed');
    }
  } finally {
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    progress.close();
  }
}

const seconds = (performance.now() - started) / 1000;
console.log(`${passed}/${testedCases} cases passed, ${touches} trusted touch sequences dispatched, ${browserErrors.length} page errors, ${seconds.toFixed(2)} s, ${(testedCases / seconds).toFixed(2)} cases/s`);
assert.deepEqual(browserErrors, [], 'Launcher page errors');
assert.equal(failures.length, 0, failures.join('\n'));
