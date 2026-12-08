import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

// node test/v026-android-fit.mjs EDGE_CDP_PORT ACTIVE_HEXMODS_RUN
// Run on an isolated Edge instance (SwiftShader for headless). The game server and browser tab are disposable.
const [port, source] = process.argv.slice(2);
assert.match(port ?? '', /^\d+$/, 'Pass the Edge CDP port');
assert.ok(source, 'Pass the active Hexmods run directory documented in 规程模组-必读.md');
const runtime = await realpath(source);
const overlay = new URL('../game/overlay/public/', import.meta.url);
const cdp = `http://127.0.0.1:${port}`;
const { Progress } = await import(pathToFileURL(path.join(homedir(), '.dsh', 'script-progress', 'progress.mjs')))
  .catch((err) => { if (err.code !== 'ERR_MODULE_NOT_FOUND') throw err; return {}; });
const progress = Progress && new Progress({ total: 10, label: 'Android fit real game', unit: 'case' });
const tick = (label) => { progress?.tick(label); console.log(`PASS ${label}`); };
const profile = await mkdtemp(path.join(tmpdir(), 'sp-v026-fit-profile-'));
let game, tab, socket;

function replace(text, anchor, replacement) {
  assert.equal(text.split(anchor).length, 2, `Missing or ambiguous injection anchor ${anchor}`);
  return text.replace(anchor, replacement);
}

try {
  for (const key of Object.keys(process.env)) if (/^(SP_.*|PORT|HOST)$/i.test(key)) delete process.env[key];
  Object.assign(process.env, {
    SP_LOCAL_PROFILE_DIR: profile, SP_P2P: 'off', SP_PLUGIN_SCRIPTS: 'off', SP_TEST_MODE: 'off',
    SP_MATCH_HOST: 'worker', SP_MOD_UPDATE_URL: 'http://127.0.0.1:1/update-unavailable',
  });
  const { APP_VERSION } = await import(pathToFileURL(path.join(runtime, 'shared/constants.js')));
  const { startServer } = await import(pathToFileURL(path.join(runtime, 'server/index.js')));
  game = await startServer({ host: '127.0.0.1', port: 0, studio: false, assetIndex: false, quiet: true,
    versions: { enabled: ['act3autochess@V3_1_1'], default: 'act3autochess@V3_1_1' },
    log: { debug() {}, info() {}, warn: (...a) => {
      if (!String(a[0]).startsWith('[modupd]')) console.error(...a);
    }, error: (...a) => console.error(...a) } });
  const origin = new URL(game.url).origin;
  assert.deepEqual(game.versions.ids, ['act3autochess@V3_1_1']);
  assert.ok(game.wss, 'Expected local WebSocket rather than a relay');
  tick('actual active game server bound to loopback');
  const html = await fetch(origin).then((r) => r.text());
  const styled = replace(html, '<html lang="zh-CN">', '<html lang="zh-CN" data-android-offline>');
  const viewport = replace(styled, 'viewport-fit=cover"', 'viewport-fit=cover, interactive-widget=resizes-content"');
  const sansFonts = viewport.replace(/  <!-- Web fonts:[^\n]*\n[\s\S]*?  <script src="\/js\/webFonts\.js" defer><\/script>\n/, '');
  const after = '  <link rel="stylesheet" href="/css/ui-theme.css" />';
  const page = replace(sansFonts, after, `${after}\n  <link rel="stylesheet" href="/css/android-fit.css" />\n  <script type="module" src="/js/android-fit.js"></script>`);
  const getSource = (name) => readFile(path.join(runtime, 'public', name), 'utf8');
  let render = await getSource('js/render/app.js');
  const ensurePixi = "import { ensurePixi } from './app/pixi.js';";
  render = replace(render, ensurePixi, `${ensurePixi}\nimport { limitAndroidResolution, effectiveAndroidQuality } from '../android-render.js';`);
  const settings = "const settings = { damageNumbers: true, officialDamageNumbers: false, ammoEnergyCount: false, quality: 'high', officialFx: 'auto', ...(opts.settings || {}) };";
  render = replace(render, settings, `${settings}\n  settings.quality = effectiveAndroidQuality(settings.quality);`);
  for (const [fn, cap] of [['dpr', 'QUALITY_RES'], ['boardDpr', 'BOARD_RES']]) {
    const original = `Math.min(globalThis.devicePixelRatio || 1, ${cap}[settings.quality] || 2)`;
    render = replace(render, `const ${fn} = () => ${original};`, `const ${fn} = () => limitAndroidResolution(${original});`);
  }
  render = replace(render, 'settings.quality = s.quality;', 'settings.quality = effectiveAndroidQuality(s.quality);');
  let fx = await getSource('js/render/vfx/tier.js');
  fx = replace(fx, 'export const OFFICIAL_FX', "import { androidRenderProfile } from '../../android-render.js';\n\nexport const OFFICIAL_FX");
  fx = replace(fx, "return touch ? 'lite' : 'full';", "return touch || androidRenderProfile().android ? 'lite' : 'full';");
  const resources = new Map([
    ['/css/android-fit.css', await readFile(new URL('css/android-fit.css', overlay))],
    ['/js/android-fit.js', await readFile(new URL('js/android-fit.js', overlay))],
    ['/js/android-render.js', await readFile(new URL('js/android-render.js', overlay))],
    ['/js/render/app.js', render], ['/js/render/vfx/tier.js', fx],
  ]);
  // Override only this disposable server's HTTP overlay paths, leaving its real WebSocket upgrade alone.
  const handlers = game.server.listeners('request');
  game.server.removeAllListeners('request');
  game.server.on('request', function (request, response) {
    const url = new URL(request.url, origin);
    const text = url.pathname === '/' ? url.searchParams.has('android') && page : resources.get(url.pathname);
    if (!text) {
      for (const handler of handlers) handler.call(this, request, response);
      return;
    }
    const type = url.pathname === '/' ? 'text/html' : url.pathname.endsWith('.css') ? 'text/css' : 'application/javascript';
    response.writeHead(200, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' }).end(text);
  });
  tab = await fetch(`${cdp}/json/new?about:blank`, { method: 'PUT', signal: AbortSignal.timeout(3000) }).then((r) => r.json());
  socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const pending = new Map();
  let id = 0;
  const command = (method, params = {}) => new Promise((resolve, reject) => {
    const requestId = ++id;
    const timer = setTimeout(() => {
      pending.delete(requestId);
      reject(Error(`CDP timeout: ${method} ${params?.expression?.slice(0, 100) ?? ''}`));
    }, 15000);
    pending.set(requestId, { resolve, reject, timer });
    socket.send(JSON.stringify({ id: requestId, method, params }));
  });
  const pageErrors = [];
  socket.addEventListener('message', ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.method === 'Runtime.exceptionThrown') pageErrors.push(msg.params.exceptionDetails?.exception?.description);
    if (msg.method === 'Log.entryAdded' && /WebSocket|\/ws/i.test(msg.params.entry.text)) pageErrors.push(msg.params.entry.text);
    if (msg.method === 'Network.webSocketFrameError' && msg.params.errorMessage) pageErrors.push(msg.params.errorMessage);
    if (msg.method === 'Network.webSocketHandshakeResponseReceived' && msg.params.response.status !== 101) pageErrors.push(`WS status ${msg.params.response.status}`);
    if (msg.method === 'Network.webSocketFrameReceived') {
      try { const frame = JSON.parse(msg.params.response.payloadData); if (frame.t === 'error') pageErrors.push(`WS error ${JSON.stringify(frame)}`); } catch { /* not a text frame */ }
    }
    if (!pending.has(msg.id)) return;
    const { resolve, reject, timer } = pending.get(msg.id);
    pending.delete(msg.id); clearTimeout(timer);
    if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
  });
  const js = async (expression) => {
    const reply = await command('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    assert.equal(reply.exceptionDetails, undefined, reply.exceptionDetails?.exception?.description);
    return reply.result.value;
  };
  const wait = async (label, expression, timeout = 12500) => {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      const result = await js(expression);
      if (result) return result;
      await delay(150);
    }
    const snapshot = await js(`({screen:document.querySelector('.screen')?.className, active:document.activeElement?.outerHTML?.slice(0,180), root:document.documentElement.getAttribute('style'), focus:document.hasFocus(), height:innerHeight, modal:document.querySelector('.modal')?.textContent?.slice(0,90), versions:globalThis.__SP__?.store.get().versions, player:globalThis.__SP__?.store.get().me?.playerId, net:{ status:globalThis.__SP__?.net.status, url:globalThis.__SP__?.net.ws?.url, ready:globalThis.__SP__?.net.ws?.readyState, retry:globalThis.__SP__?.net.attempt }})`);
    throw Error(`${label} not ready; ${JSON.stringify(snapshot)}; browser errors=${JSON.stringify(pageErrors.slice(-2))}`);
  };
  const sel = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
  const available = (selector) => wait(selector, `Boolean(${sel(selector)}?.offsetWidth && !${sel(selector)}?.disabled)`);
  const hit = (selector) => js(`(() => { const el = ${sel(selector)}; if (!el) return null;
    const r = el.getBoundingClientRect(); const x = (r.left + r.right)/2, y = (r.top + r.bottom)/2;
    const top = document.elementFromPoint(x,y); return {x,y,left:r.left,top:r.top,right:r.right,bottom:r.bottom,ok:el.contains(top),found:top?.outerHTML?.slice(0,200)};
  })()`);
  const click = async (selector, touch = true) => {
    await available(selector);
    const where = await hit(selector);
    assert.ok(where?.ok, `${selector}: ${JSON.stringify(where)}`);
    const { x, y } = where;
    if (touch) {
      await command('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await command('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      await command('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await command('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    }
  };
  const emu = (width, height, mobile = true) => command('Emulation.setDeviceMetricsOverride', { width, height, mobile, deviceScaleFactor: mobile ? 2.75 : 1 });
  const geometry = () => js(`(() => { const root = document.documentElement, css = getComputedStyle(root);
    const {left,top,width,height} = document.querySelector('.app-root').getBoundingClientRect();
    return { left,top,width,height,rem:parseFloat(css.fontSize), ime:root.hasAttribute('data-android-ime'),
      native:root.hasAttribute('data-android-native-insets'), low:root.hasAttribute('data-android-low-render') };
  })()`);
  const near = (a,b) => assert.ok(Math.abs(a-b) < .7, `Expected ${a} ≈ ${b}`);

  await command('Page.enable');
  await command('Runtime.enable');
  await command('Network.enable');
  await command('Log.enable');
  await command('Network.setBypassServiceWorker', { bypass: true });
  await command('Network.setCacheDisabled', { cacheDisabled: true });
  await command('Page.addScriptToEvaluateOnNewDocument', { source: `
    if (location.origin === ${JSON.stringify(origin)}) {
      const q = new URLSearchParams(location.search);
      window.__SP_ENTRY_FILM__ = 'off';
      if (q.has('android')) window.AndroidGameDevice = { isLowRamDevice: () => q.has('low'), handlesInsets: () => q.has('native') };
      localStorage.setItem(${JSON.stringify(`sp.pref.release-seen.${APP_VERSION}`)}, '1');
      localStorage.setItem('sp.pref.lobby.version', '"act3autochess@V3_1_1"');
    }` });
  await emu(844, 390);
  await command('Emulation.setTouchEmulationEnabled', { enabled: true });
  await command('Page.navigate', { url: `${origin}/?android&low` });
  await available('.title-login input');
  await wait('Android fit initialized', `document.documentElement.hasAttribute('data-android-low-render')`);
  const title = '.title-login input';
  const full = await geometry();
  near(full.width, 844); near(full.height, 390); near(full.rem, 390/10.8);
  assert.equal(full.low, true);
  // The browser cannot produce a physical notch under CDP; inject exactly the upstream env() result.
  await js(`[['l',36],['r',12],['t',8],['b',10]].forEach(([side,n]) => document.documentElement.style.setProperty('--sa-'+side,n+'px'))`);
  const safe = await geometry();
  near(safe.left, 36); near(safe.top, 8); near(safe.height, 372); near(safe.width, 796); near(safe.rem, 372/10.8);
  tick('844×390 low-RAM profile with asymmetric CSS safe area');
  await emu(568, 320);
  await wait('new viewport', `document.querySelector('.app-root').getBoundingClientRect().width < 550`);
  const phone = await geometry(); near(phone.rem, 520/19.2);
  await emu(844, 390);
  await wait('restored viewport', `document.querySelector('.app-root').getBoundingClientRect().width > 750`);
  tick('568×320 scales proportionally with a single root rem');

  await click(title);
  await wait('title text focused', `document.activeElement === ${sel(title)}`);
  await command('Input.insertText', { text: 'FitEdge' });
  await emu(844, 160); // exercises the native content-resize path without a Windows touch keyboard
  await wait('title IME', `document.documentElement.hasAttribute('data-android-ime')`);
  near((await geometry()).rem, safe.rem);
  // The tall title artwork scrolls without relaying or shrinking the title column.
  await js(`${sel(title)}.scrollIntoView({block:'center'})`);
  assert.ok((await hit(title)).ok, 'focused title input still reachable');
  await emu(844, 390);
  await wait('title IME restored', `!document.documentElement.hasAttribute('data-android-ime')`);
  await click('.title-login .btn--primary');
  await available('.lobby-screen');
  tick('actual callsign focused and entered by touch with stable IME geometry');

  // New installs may show update notes automatically; close the real panel if present.
  if (await js(`Boolean(document.querySelector('.release-notes .modal__x'))`)) await click('.release-notes .modal__x');
  await wait('regulation lobby welcome', `globalThis.__SP__?.store.get().versions?.some(v => v.id === 'act3autochess@V3_1_1')`);
  await click('[data-testid="room-lobby-open"]');
  await click('.public-rooms .modal__x');
  tick('lobby public directory opens and closes by real touch hit test');
  await click('.reg-slab--ally');
  await click('[data-testid="alliance-create"]');
  await available('.screen.rs');
  await click('[data-testid="room-name-edit"]');
  await click('input[name="room-name"]');
  await command('Input.insertText', { text: 'X' });
  await emu(844, 160);
  await wait('room-name IME', `document.documentElement.hasAttribute('data-android-ime')`);
  const save = await hit('[data-testid="room-name-save"]');
  assert.ok(save?.ok && save.bottom <= 160, JSON.stringify(save));
  await click('[data-testid="room-name-save"]');
  await emu(844, 390);
  await wait('real room name saved', `!document.querySelector('input[name="room-name"]')`);
  tick('real rename modal stays touchable above resized keyboard');

  await click('.rs-chat .channel-chat__input');
  await command('Input.insertText', { text: 'Touch IME' });
  await emu(844, 174);
  await wait('room-chat IME', `document.documentElement.hasAttribute('data-android-ime')`);
  const send = await hit('.rs-chat .channel-chat__send');
  assert.ok(send?.ok && send.bottom <= 174, JSON.stringify(send));
  await click('.rs-chat .channel-chat__send');
  await emu(844, 390);
  await wait('real chat response', `document.querySelector('.rs-chat')?.textContent.includes('Touch IME')`);
  tick('actual room chat submitted by touch with keyboard viewport');

  await click('.rs-go');
  await click('.brief-go');
  await click('.draft-grid .dband[aria-disabled="false"]');
  await click('.draft-confirm');
  await click('[data-testid="diy-check-confirm"]');
  await wait('actual game has a WebGL canvas', `document.querySelector('.gm__field canvas')?.width > 10`, 28000);
  const field = await js(`(() => { const canvas = document.querySelector('.gm__field canvas');
    return { w:canvas.width,h:canvas.height,cssW:canvas.clientWidth,cssH:canvas.clientHeight,rem:getComputedStyle(document.documentElement).fontSize,dpr:devicePixelRatio };
  })()`);
  assert.ok(field.dpr >= 2 && field.cssW > 0 && field.cssH > 0, JSON.stringify(field));
  near(field.w/field.cssW, 1); near(field.h/field.cssH, 1);
  // The opening protocols / initial ritual intentionally cover the match HUD. Verify that an
  // interactive match control receives a real hit after it is shown, rather than clicking through it.
  const matchControl = await wait('visible match interaction target', `(() => {
    for (const el of document.querySelectorAll('.offerov button:not(:disabled), .gm__gear')) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && el.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))) {
        return { selector: el.closest('.offerov') ? '.offerov' : '.gm__gear', x:(r.left+r.right)/2, y:(r.top+r.bottom)/2 };
      }
    }
    return false;
  })()`);
  assert.ok(matchControl.x >= 36 && matchControl.x < 832 && matchControl.y >= 8 && matchControl.y < 380,
    JSON.stringify(matchControl));
  tick(`actual low-RAM match backing ${field.w}×${field.h}, CSS ${field.cssW}×${field.cssH}, DPR ${field.dpr}`);

  await command('Page.navigate', { url: `${origin}/?android&native` });
  await wait('native bridge owner picked', `document.documentElement.hasAttribute('data-android-native-insets') && document.querySelector('.app-root')`);
  assert.equal(await js(`getComputedStyle(document.documentElement).getPropertyValue('--sa-l').trim()`), '0px');
  assert.equal((await geometry()).native, true);
  tick('WebView inset ownership suppresses duplicate CSS safe-area handling');

  await emu(1280, 720, false);
  await command('Emulation.setTouchEmulationEnabled', { enabled: false });
  await command('Page.navigate', { url: origin });
  await wait('desktop layout', `!document.documentElement.hasAttribute('data-android-offline') && document.querySelector('.app-root')`);
  assert.equal(await js(`getComputedStyle(document.documentElement).getPropertyValue('--android-design-room')`), '');
  const gear = await js(`Boolean(document.querySelector('.gm__gear'))`);
  if (gear) await click('.gm__gear', false);
  else if (await js(`Boolean(document.querySelector('.title-stats'))`)) await click('.title-stats', false);
  else await click('[data-testid="room-lobby-open"]', false);
  tick('unmodified PC layout still takes real mouse input and uses no Android fit');
} finally {
  socket?.close();
  if (tab?.id) await fetch(`${cdp}/json/close/${tab.id}`, { signal: AbortSignal.timeout(3000) }).catch(() => {});
  await game?.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
