// 无尽恩赐（beta）界面验收夹具：独立起服务，只渲染 EndlessGiftView，记录点击与布局。
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../server/index.js';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sp-endless-gift-'));
process.env.SP_LOCAL_PROFILE_DIR = dir;
const app = await startServer({ port: 0, host: '127.0.0.1', quiet: true, studio: false, assetIndex: false });
const [normal] = app.server.listeners('request');
app.server.removeListener('request', normal);
app.server.on('request', (req, res) => {
  const url = new URL(req.url, app.url);
  if (url.pathname === '/__endless-gift-stop') { res.end('已停止'); void close(); return; }
  if (url.pathname === '/__endless-gift-report' && req.method === 'POST') {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => { console.log(body); res.end('ok'); });
    return;
  }
  if (url.pathname !== '/__endless-gift-test') { normal(req, res); return; }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>无尽恩赐验收</title>
<link rel="stylesheet" href="/fonts/fonts.css"><link rel="stylesheet" href="/css/theme.css"><link rel="stylesheet" href="/css/components.css">
<link rel="stylesheet" href="/css/screens/game-panels.css">
<script type="importmap">{"imports":{"preact":"/vendor/preact.module.js","preact/hooks":"/vendor/hooks.module.js","htm":"/vendor/htm.module.js"}}</script>
<div id="app"></div>
<pre id="diag" style="position:fixed;top:0;left:0;z-index:99999;max-width:100vw;margin:0;padding:2px;background:#000;color:#0f0;font-size:10px;white-space:pre-wrap">boot</pre>
<textarea id="result" readonly aria-label="验收结果" style="position:fixed;bottom:0;left:0;z-index:9999;font-size:12px;pointer-events:none;background:#111;color:#eee;width:100%;height:34px" tabindex="-1">等待渲染</textarea>
<script>
window.addEventListener('error', (e) => { var d = document.getElementById('diag'); if (d) d.textContent = 'ERR ' + e.message; });
</script>
<script type="module">
import { render } from '/vendor/preact.module.js';
import { html } from '/js/ui/components.js';
import { useState } from '/vendor/hooks.module.js';
import { EndlessGiftView } from '/js/ui/offerOverlay.js';
import { spTap } from '/js/ui/choiceOverlay.js';
const diag = document.getElementById('diag');
diag.textContent = 'vw=' + innerWidth + ' vh=' + innerHeight;
function Demo() {
  const [armed, setArmed] = useState(null);
  const onTap = (idx) => {
    const next = spTap(armed, idx, true);
    setArmed(next.armed);
    if (next.pick != null) window.__picked = next.pick;
  };
  return html\`<\${EndlessGiftView} offer=\${offer} myId="p1" armed=\${armed} onTap=\${onTap} />\`;
}

const result = { clicks: [], inputs: [], armedSeen: false, errors: [] };
window.addEventListener('error', (e) => result.errors.push(e.message));
window.addEventListener('unhandledrejection', (e) => result.errors.push(String(e.reason)));
window.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  const rect = button.getBoundingClientRect();
  const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
  result.clicks.push({ label: button.textContent.trim().slice(0, 24), trusted: event.isTrusted, pointerHit: !!hit && button.contains(hit) });
  requestAnimationFrame(inspect);
}, true);

const offer = {
  id: 'endless-gift', seq: 1, at: 'gift', round: 22, deadline: 0, windowSec: 0, waiting: 1, players: 1, endlessGift: true,
  seats: [{
    playerId: 'p1', picked: false,
    giftLog: [
      { id: 'lucky8', name: '幸运眷顾', round: 15 },
      { id: 'pierce', name: '破甲之心', round: 22 },
      { id: 'weakness10', name: '洞悉弱点', round: 22 },
    ],
    slots: [
      { idx: 0, id: 'hexGold2', name: '金色回响', desc: '立即再选择 2 次金色海克斯。', available: true, remaining: 0 },
      { idx: 1, id: 'morphAndBond', name: '同构转职', desc: '获得 3 个变形同构体和 2 个已激活最高层数盟约的转职道具。', available: true, remaining: 0 },
    ],
  }],
};
const root = document.querySelector('#app');
const output = document.querySelector('#result');
function inspect() {
  const win = document.querySelector('.hexd--gift .hexd__win');
  const grid = document.querySelector('.hexd--gift .hexd__grid');
  const cards = [...document.querySelectorAll('.hexd--gift .hexd-card')];
  const log = [...document.querySelectorAll('.hexd-giftlog__chip')].map((el) => el.textContent);
  const winRect = win?.getBoundingClientRect();
  const gridRect = grid?.getBoundingClientRect();
  result.ui = {
    giftRoot: !!document.querySelector('.hexd.hexd--gift'),
    betaBrand: document.querySelector('.hexd--gift .hexd__brand')?.textContent,
    title: document.querySelector('.hexd--gift .hexd__title')?.textContent.replace(/\\s+/g, ' ').trim(),
    cards: cards.length,
    columns: grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 0,
    logChips: log,
    logVisible: !!document.querySelector('[data-testid="endless-gift-log"]'),
    cardTone: cards[0] ? getComputedStyle(cards[0]).getPropertyValue('--hc').trim() : null,
    winBg: win ? getComputedStyle(win).backgroundColor || getComputedStyle(win).backgroundImage : null,
    insideViewport: !!winRect && winRect.left >= 0 && winRect.top >= 0 && winRect.right <= innerWidth + 1 && winRect.bottom <= innerHeight + 1,
    gridWidth: gridRect ? Math.round(gridRect.width) : 0,
    armedCards: document.querySelectorAll('.hexd-card.is-armed').length,
    confirmText: document.querySelector('.hexd-card__confirm')?.textContent || null,
    textOverflow: cards.some((c) => c.scrollHeight > c.clientHeight + 1),
  };
  result.armedSeen ||= result.ui.armedCards > 0;
  const report = JSON.stringify(result);
  if (output.value !== report) { output.value = report; void fetch('/__endless-gift-report', { method: 'POST', body: report }); }
}
try {
  render(html\`<div style="position:fixed;inset:0;background:#07090b"><\${Demo} /></div>\`, root);
} catch (e) {
  diag.textContent = 'RENDER ' + e.message;
}
new MutationObserver(inspect).observe(root, { childList: true, subtree: true, attributes: true });
inspect();
</script></html>`);
});
console.log(JSON.stringify({ port: app.port, test: `${app.url}/__endless-gift-test` }));
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  clearTimeout(timer);
  await app.close();
  await fs.rm(dir, { recursive: true, force: true });
}
const timer = setTimeout(close, 10 * 60_000);
process.once('SIGTERM', close);
process.once('SIGINT', close);
