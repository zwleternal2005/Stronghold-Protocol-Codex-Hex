import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';

const port = Number(process.env.SP_ANDROID_CDP_PORT ?? 33948);
const version = 'act3autochess@V3_1_1';
const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const tab = tabs.find(({type, url}) => type === 'page' && url.startsWith('http://127.0.0.1:33947/'));
assert.ok(tab, JSON.stringify(tabs));
const socket = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, {once:true});
  socket.addEventListener('error', reject, {once:true});
});
const pending = new Map();
const errors = [];
let sequence = 0;
socket.addEventListener('message', ({data}) => {
  const frame = JSON.parse(data);
  pending.get(frame.id)?.(frame);
  if (frame.method === 'Runtime.exceptionThrown') errors.push(frame.params.exceptionDetails.exception?.description ?? frame.params.exceptionDetails.text);
});
function call(method, params = {}) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(Error(method)); }, 7000);
    pending.set(id, frame => {
      pending.delete(id);
      clearTimeout(timer);
      if (frame.error) reject(Error(frame.error.message));
      else resolve(frame.result);
    });
    socket.send(JSON.stringify({id, method, params}));
  });
}
async function js(expression) {
  const result = await call('Runtime.evaluate', {expression, returnByValue:true, awaitPromise:true});
  if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
}
async function until(expression, label, ms = 9000) {
  const end = Date.now() + ms;
  do {
    try {
      const result = await js(expression);
      if (result) return result;
    } catch (error) {
      if (Date.now() >= end) throw error;
    }
    await sleep(140);
  } while (Date.now() < end);
  const state = await js(`({path:location.href, text:document.body?.innerText.slice(-700), screenClasses:[...document.querySelectorAll('.screen')].map(el=>el.className)})`);
  throw Error(`等待超时 ${label}: ${JSON.stringify(state)}\n${errors.slice(-3).join('\n')}`);
}
const store = `import('/js/store.js').then(({store})=>store.get())`;
const phase = (name) => `${store}.then(s=>s.match?.public?.phase===${JSON.stringify(name)})`;
const hit = selector => `(()=>{for (const e of document.querySelectorAll(${JSON.stringify(selector)})) {
  if(e.disabled) continue;
  const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
  if(e.contains(document.elementFromPoint(x,y))) return {x,y,w:r.width,h:r.height,label:e.innerText.trim()};
}return false})()`;
async function tap(selector) {
  const {x,y,label} = await until(hit(selector), selector, 15000);
  await call('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[{x,y}]});
  await sleep(60);
  await call('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
  await sleep(250);
  return label;
}
async function layout() {
  return await js(`({w:innerWidth,h:innerHeight,dpr:devicePixelRatio,rem:parseFloat(getComputedStyle(document.documentElement).fontSize),scroll:document.documentElement.scrollWidth,android:document.documentElement.hasAttribute('data-android-offline')})`);
}
try {
  await call('Runtime.enable');
  await call('Page.enable');
  const dimensions = process.argv.slice(2).find(arg=>/^\d+x\d+$/.test(arg))?.split('x').map(Number);
  if (dimensions) {
    const [width,height] = dimensions;
    await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:2,mobile:true,screenWidth:width,screenHeight:height,screenOrientation:{type:'landscapePrimary',angle:90}});
  }
  const base = await layout();
  assert.ok(base.android);
  assert.ok(base.scroll <= base.w + 1, JSON.stringify(base));
  if (dimensions) assert.deepEqual([base.w,base.h],dimensions);
  if (process.argv.includes('--inspect')) {
    console.log(JSON.stringify({ layout:base, controls:await js(`Array.from(document.querySelectorAll('button')).filter(b=>b.getBoundingClientRect().width).map(b=>[b.className,b.innerText.trim()]).slice(0,40)`) }));
  } else {
    if (await js("Boolean(document.querySelector('.spa-entry__gate'))")) await tap('.spa-entry__gate');
    if (await js("Boolean(document.querySelector('.spa-entry[open]'))")) {
      if (await js(hit('.spa-entry__skip'))) await tap('.spa-entry__skip');
      await until("!document.querySelector('.spa-entry[open]')", '进入游戏', 18000);
    }
    if (process.argv.includes('--qq-link')) {
      const link = '.release-notes-body a[href="https://qm.qq.com/q/UxXFWMLHCo"][target="_self"]';
      if (!(await js(hit(link)))) await tap('.release-notes-entry');
      assert.equal(await tap(link), '反馈群');
      console.log(JSON.stringify({ qqLink: '真实触控命中', gameUrl: await js('location.href') }));
    } else {
    if (await js(hit('.release-notes button.btn--primary'))) await tap('.release-notes button.btn--primary');
    let current = await js(`${store}.then(s=>s.match?.public?.phase ?? '')`);
    if (!current) {
      if (await js("Boolean(document.querySelector('.title-login'))")) {
        await js(`(()=>{const field=document.querySelector('.title-login input'); field.value='安卓验收'; field.dispatchEvent(new Event('input',{bubbles:true}));})()`);
        await tap('.title-login button.btn--primary');
        await until("document.querySelector('.reg-switch') !== null", '游戏大厅', 15000);
      }
      if (!(await js(`${store}.then(s=>Boolean(s.room))`))) {
        if (await js("document.querySelector('.reg-switch').dataset.value !== 'solo'")) await tap('button[data-sim="solo"]');
        await tap('[data-slab="solo"]');
        await tap('.rp-start');
      }
      await until(`${store}.then(s=>s.room?.version===${JSON.stringify(version)})`, '本机房间');
      await tap('.rs-go');
    }
    current = await until(`${store}.then(s=>s.match?.public?.phase)`, '本地对局开始', 20000);
    if (current === 'INFO_CHECK') {
      await tap('.brief-go');
      await until(phase('BAND_DRAFT'), '策略选择', 18000);
      current = 'BAND_DRAFT';
    }
    if (current === 'BAND_DRAFT') {
      await tap('.dband');
      await tap('.draft-confirm');
      current = await until(`${store}.then(s=>s.match?.public?.phase!=='BAND_DRAFT' && s.match?.public?.phase)`, '策略确认');
    }
    if (current === 'CUSTOM_CHECK') await tap('[data-testid="diy-check-confirm"]');
    current = await until(`${store}.then(s=>['ROUND_START','PREP'].includes(s.match?.public?.phase) && s.match.public.phase)`, '第一回合', 24000);
    if (current === 'ROUND_START') {
      await tap('.hexd-card__hit');
      await tap('.hexd-card__hit[aria-pressed="true"]');
    }
    await until(phase('PREP'), '第一回合备战', 24000);
    const control = {};
    for (const selector of ['.gm__field','.lvcard','.readybtn','[data-shop-slot]']) control[selector] = await until(hit(selector),selector,12000);
    let purchase;
    if (process.argv.includes('--buy')) {
      const before = await js(`${store}.then(s=>{const p=s.match.private;const slot=p.shop.slots.findIndex(x=>x?.kind==='chess'&&x.price<=p.funds);return {funds:p.funds,slot,price:p.shop.slots[slot]?.price,hand:p.hand.filter(Boolean).length}})`);
      assert.ok(before.slot >= 0, JSON.stringify(before));
      const card = `[data-shop-slot="${before.slot}"]`;
      await tap(card);
      await tap(card);
      const after = await until(`${store}.then(s=>{const p=s.match.private;return p.funds===${before.funds-before.price}&&p.hand.filter(Boolean).length===${before.hand+1}&&{funds:p.funds,hand:p.hand.filter(Boolean).length}})`, '触控购买扣款和入列');
      purchase = { before, after };
    }
    const live = await js(`fetch('/healthz').then(res=>res.json()).then(h=>h.versions.hosts)`);
    assert.equal(live.transport, 'worker');
    assert.ok(live.matches >= 1);
    console.log(JSON.stringify({layout:await layout(), phase:'PREP', control, purchase, live, errors:errors.slice(-6)}));
    }
  }
} finally {
  if (process.argv[2]) await call('Emulation.clearDeviceMetricsOverride').catch(()=>{});
  socket.close();
}
