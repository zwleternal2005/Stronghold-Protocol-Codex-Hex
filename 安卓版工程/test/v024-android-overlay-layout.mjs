import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
const { Progress } = await import(pathToFileURL(process.env.DSH_SCRIPT_PROGRESS_HELPER || resolve(homedir(), '.dsh', 'script-progress', 'progress.mjs')));

// Use an existing Edge instance with a CDP port. Only this test's new tab is touched.
// node test/v024-android-overlay-layout.mjs PORT [PC_PUBLIC_DIRECTORY]
const [port, publicPath = fileURLToPath(new URL('../../../卫戍协议：规程 海克斯模组-v0.2.3/Hexmods/src/public/', import.meta.url))] = process.argv.slice(2);
assert.match(port ?? '', /^\d+$/, 'Supply the existing Edge CDP port');
const overlay = await readFile(new URL('../game/overlay/public/css/android-fit.css', import.meta.url));
const index = await readFile(resolve(publicPath, 'index.html'), 'utf8');
const stylesheetPaths = [...index.matchAll(/<link rel="stylesheet" href="(\/css\/[^"\n]+)"/g)].map(([, path]) => path);
assert.ok(stylesheetPaths.includes('/css/screens/channel-chat.css'));
const stylesheets = new Map(await Promise.all(stylesheetPaths.map(async (path) => [path, await readFile(resolve(publicPath, `.${path}`))])));
stylesheets.set('/css/android-fit.css', overlay);

const names = Array.from({ length: 20 }, (_, i) => `<li>罗德岛博士${i} · ${'LongName'.repeat(9)}</li>`).join('');
const chat = (scope) => `<section class="channel-chat" data-scope="${scope}"><div class="channel-chat__content">
  <header class="channel-chat__header"><strong>聊天</strong>${scope === 'match' ? '<button class="channel-chat__toggle">收起消息</button>' : ''}</header>
  <div class="channel-chat__announcement"><b>公告</b><p class="channel-chat__announcement-text">公告正文${'很长的公告'.repeat(18)}</p></div>
  <div class="channel-chat__history"><ol class="channel-chat__messages">${names}</ol></div>
  <div class="channel-chat__compose"><input class="channel-chat__input" placeholder="输入聊天消息" enterkeyhint="send"><button class="channel-chat__send" onclick="this.dataset.hit = '1'">发送</button></div>
  </div><div class="channel-chat__footer"><span>每条最多 200 字</span>${scope === 'match' ? '<button class="channel-chat__toggle channel-chat__panel-toggle">收起</button>' : ''}</div></section>`;
const rooms = `<div class="modal"><div class="modal__box public-rooms has-x" style="width:min(7.6rem, 94vw)">
  <button class="modal__x" onclick="this.closest('.modal').remove()">×</button><div class="modal__head"><b class="modal__title">房间大厅</b></div>
  <div class="modal__body"><ul class="public-rooms__list">${Array.from({ length: 20 }, (_, i) => `<li class="public-room">
    <div class="public-room__info"><strong class="public-room__name">${'长房间名'.repeat(12)}</strong><div class="public-room__options"><span>公开</span></div></div>
    <span class="public-room__seats">1/4</span><button class="btn btn--sm" onclick="this.dataset.hit = '1'">加入${i}</button></li>`).join('')}</ul></div></div></div>`;
const roomName = `<div class="modal"><div class="modal__box has-x" style="width:4.8rem">
  <div class="modal__stripe"></div><button class="modal__x" onclick="this.closest('.modal').remove()">×</button>
  <header class="modal__head"><b class="modal__title">修改房间名称</b></header>
  <div class="modal__body"><input class="input" name="room-name" value="在线房间"></div>
  <footer class="modal__actions"><button class="btn btn--secondary">恢复默认</button><button class="btn btn--primary" onclick="this.closest('.modal').remove()">保存</button></footer>
</div></div>`;
const tools = `<div class="gm__corner"><div class="ewheel"><button class="ewheel__btn has-sprite">交流</button></div>${['设置', '说明', '全屏', 'DPS'].map((label) => `<button class="gm__gear">${label}</button>`).join('')}</div>`;
const screens = {
  lobby: `<main class="screen lobby-screen lobby-hub" data-season="act3autochess"><header class="topbar">
      <div class="topbar__left"><button class="btn">返回</button><div class="topbar__tools">${['公告', '设置', '帮助'].map((label) => `<button class="btn btn--sm btn--square">${label}</button>`).join('')}</div></div>
      <div class="topbar__right"><div class="online-players"><button class="online-players__button" onclick="nextElementSibling.hidden = !nextElementSibling.hidden">在线玩家 20</button>
      <div class="online-players__panel" hidden><h2>在线玩家</h2><ul>${names}</ul></div></div><button class="btn">版本</button></div></header>
      <main class="hub-stage"><div class="hub-center"><h1 class="hub-center__title">卫戍协议：规程</h1></div>
      <div class="hub-chat hub-chat--short">${chat('lobby')}</div><aside class="hub-right"><button class="hub-plate">物资调配处</button></aside>
      <section class="hub-entries hub-entries--reg"><button class="reg-slab reg-room-lobby" onclick="document.querySelector('.app-root').insertAdjacentHTML('beforeend', document.querySelector('template').innerHTML)">房间大厅</button>
      <button class="reg-slab">快速模拟</button><button class="reg-slab is-primary">同盟模拟</button></section></main></main><template>${rooms}</template>`,
  room: `<main class="screen rs"><header class="rs-top"><div class="rs-top__left"><button class="btn">返回</button><span>准备</span></div>
    <div class="rs-top__right"><button class="rs-lobby-name" onclick="document.querySelector('.app-root').insertAdjacentHTML('beforeend', document.querySelector('template').innerHTML)"><span class="rs-lobby-name__text">${'在线房间'.repeat(8)}</span></button>
    <button class="rs-lobby-public" onclick="this.dataset.hit = '1'">公开房间</button></div></header>
    <template>${roomName}</template><div class="rs-seats"><div class="rseat">玩家</div></div>
    <footer class="room-bar rs-foot"><div class="rs-foot__left"><div class="rs-chat">${chat('room')}</div></div>
    <div class="rs-foot__center"><p class="rs-hint">等待其他玩家就绪</p><div class="rs-pill"><button class="rs-pill__diff">规程 Ⅰ</button></div></div>
    <div class="room-bar__right rs-foot__right"><button class="btn">设置</button><button class="btn">开始模拟</button></div></footer></main>`,
  match: `<main class="screen gm"><div class="gm__hud"><div class="gm-chat">${chat('match')}</div>${tools}</div></main>`,
};
const server = createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (stylesheets.has(url.pathname)) {
    response.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' }).end(stylesheets.get(url.pathname));
    return;
  }
  const screen = screens[url.pathname.slice(1)];
  if (!screen) {
    response.writeHead(404).end();
    return;
  }
  const desktop = url.searchParams.has('desktop');
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html><html lang="zh-CN" class="${desktop ? '' : 'sp-coarse'}" ${desktop ? '' : 'data-android-offline'}>
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
    ${[...stylesheets.keys()].map((path) => `<link rel="stylesheet" href="${path}">`).join('')}<div class="app-root">${screen}</div></html>`);
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${server.address().port}`;
const cdpOrigin = `http://127.0.0.1:${port}`;
const sizes = [[568, 320, 128], [640, 360, 144], [844, 390, 158]];
const progress = new Progress({ total: 10, label: 'Android overlay layout', unit: 'case' });
let socket;
let tab;
try {
  tab = await fetch(`${cdpOrigin}/json/new?about:blank`, { method: 'PUT', signal: AbortSignal.timeout(3000) }).then((response) => response.json());
  socket = new WebSocket(tab.webSocketDebuggerUrl);
  const pending = new Map();
  let id = 0;
  let resolveLoad;
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === 'Page.loadEventFired') resolveLoad?.();
    if (!pending.has(message.id)) return;
    const { resolve: done, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else done(message.result);
  });
  await new Promise((done, reject) => {
    socket.addEventListener('open', done, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const command = (method, params = {}) => new Promise((done, reject) => {
    const requestId = ++id;
    const timeout = setTimeout(() => reject(new Error(`CDP timed out: ${method}`)), 3000);
    pending.set(requestId, {
      resolve(result) { clearTimeout(timeout); done(result); },
      reject(error) { clearTimeout(timeout); reject(error); },
    });
    socket.send(JSON.stringify({ id: requestId, method, params }));
  });
  const js = async (expression) => {
    const response = await command('Runtime.evaluate', { expression, returnByValue: true });
    assert.equal(response.exceptionDetails, undefined, JSON.stringify(response.exceptionDetails));
    return response.result.value;
  };
  async function load(screen, width, height, mobile = true) {
    await command('Emulation.setDeviceMetricsOverride', { width, height, mobile, deviceScaleFactor: 1 });
    await command('Emulation.setTouchEmulationEnabled', { enabled: mobile });
    const loaded = new Promise((done) => { resolveLoad = done; });
    await command('Page.navigate', { url: `${origin}/${screen}${mobile ? '' : '?desktop'}` });
    await loaded;
    resolveLoad = null;
    await js(`document.body.insertAdjacentHTML('beforeend', '<style>*{animation:none!important;transition:none!important}</style>')`);
  }
  const hit = (selector) => js(`(() => {const e = document.querySelector(${JSON.stringify(selector)}); const r = e.getBoundingClientRect();
    const x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2; const top = document.elementFromPoint(x, y);
    return { x, y, height: r.height, ok: e.contains(top), found: top?.className, bottom: r.bottom };})()`);
  async function tap(selector) {
    const { x, y, ok, found } = await hit(selector);
    assert.ok(ok, `${selector} at ${x},${y} hit ${found}`);
    await command('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await command('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  const scroll = (selector) => js(`(() => { const e = document.querySelector(${JSON.stringify(selector)});
    e.scrollTop = e.scrollHeight; return e.scrollTop > 0; })()`);
  await command('Page.enable');
  for (const [width, height, keyboardHeight] of sizes) {
    await load('lobby', width, height);
    await tap('.online-players__button');
    assert.ok(await scroll('.online-players__panel'));
    await tap('.online-players__button');
    assert.ok((await hit('.channel-chat__input')).ok, 'Lobby chat input is unobstructed');
    await tap('.reg-room-lobby');
    await tap('.public-room:first-child .btn');
    assert.equal(await js(`document.querySelector('.public-room:first-child .btn').dataset.hit`), '1');
    assert.ok(await scroll('.public-rooms__list'));
    await tap('.public-room:last-child .btn');
    await tap('.modal__x');
    progress.tick(`${width}×${height} lobby, names and room list`);

    await load('room', width, height);
    assert.ok(await scroll('.channel-chat__history'));
    await tap('.channel-chat__input');
    await js(`document.documentElement.style.setProperty('--sp-vh', '${keyboardHeight / 100}px')`);
    const roomSend = await hit('.channel-chat__send');
    assert.ok(roomSend.ok && roomSend.bottom <= keyboardHeight, JSON.stringify(roomSend));
    await tap('.channel-chat__send');
    await js(`document.documentElement.style.removeProperty('--sp-vh')`);
    assert.ok(await js(`(() => { const e = document.querySelector('.rs-lobby-name__text'); return e.scrollWidth > e.clientWidth; })()`));
    assert.ok((await hit('.rs-lobby-public')).height >= 32);
    await tap('.rs-lobby-public');
    assert.equal(await js(`document.querySelector('.rs-lobby-public').dataset.hit`), '1');
    await tap('.rs-lobby-name');
    await tap('input[name="room-name"]');
    await command('Emulation.setDeviceMetricsOverride', { width, height: keyboardHeight, mobile: true, deviceScaleFactor: 1 });
    const rename = await hit('input[name="room-name"]');
    assert.ok(rename.ok && rename.bottom <= keyboardHeight, JSON.stringify(rename));
    await tap('.modal__actions .btn--primary');
    progress.tick(`${width}×${height} room chat and rename resized to ${keyboardHeight}`);

    await load('match', width, height);
    const clearance = await js(`document.querySelector('.gm__corner').getBoundingClientRect().top - document.querySelector('.gm-chat').getBoundingClientRect().bottom`);
    assert.ok(clearance >= 0, `Match chat overlaps corner by ${-clearance}px`);
    await tap('.channel-chat__input');
    await js(`document.documentElement.style.setProperty('--sp-vh', '${keyboardHeight / 100}px')`);
    const matchSend = await hit('.channel-chat__send');
    assert.ok(matchSend.ok && matchSend.bottom <= keyboardHeight, JSON.stringify(matchSend));
    await tap('.channel-chat__send');
    progress.tick(`${width}×${height} match resized to ${keyboardHeight}`);
  }
  await load('match', 1280, 720, false);
  assert.equal(await js(`getComputedStyle(document.querySelector('.channel-chat')).display`), 'grid');
  assert.equal(await js(`getComputedStyle(document.querySelector('.gm-chat')).getPropertyValue('--android-corner-clearance')`), '');
  progress.tick('1280×720 unmarked desktop keeps inherited chat layout');
  console.log('PASS 10 overlay layout cases in Edge');
} finally {
  socket?.close();
  if (tab?.id) await fetch(`${cdpOrigin}/json/close/${tab.id}`, { signal: AbortSignal.timeout(3000) }).catch(() => {});
  server.closeAllConnections();
  server.close();
}
