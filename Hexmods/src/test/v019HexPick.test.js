// v0.1.9 回归：抽到部分海克斯却点不动（默认 onHexSelected 对 partial 误抛错 → applyHex 回滚）
// 这几张卡的效果本来就是「部分生效」（物品池缺货、干员库存不足、手牌已满、盟约暂未激活），
// 卡本身已经拿到手，不该判为失败。此前一律 throw，玩家点选只收到 BAD_TARGET 且那一格永久失效。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../server/match/Match.js';
import { getData, getVersionData } from '../server/data.js';
import { VirtualScheduler } from '../server/match/scheduler.js';
import { HEX_CATALOG } from '../shared/hexCatalog.js';

function fixture({ regulation = false, allow = () => true } = {}) {
  const log = { warn() {}, error() {} };
  const match = new Match({ mode: 'coop', difficulty: 'FUNNY', seed: 17, scheduler: new VirtualScheduler(),
    seats: [{ seat: 0, playerId: 'p1', name: '一', connected: true }],
    globalSettings: { hexEnabled: true, hexRounds: [1, 5, 9] },
    data: regulation ? getVersionData('act3autochess@V3_1', { log }) : getData({ log }),
    hexEffectAvailable: allow, send() {}, broadcast() {}, onEnd() {} });
  match.round = 5;
  match.players.get('p1').shop.level = 6;
  return { match, ps: match.players.get('p1') };
}
const card = name => HEX_CATALOG.find(c => c.name === name);

// 在真实窗口里塞入指定卡，然后走 requestOffer（等同玩家点选）
function pick(match, ps, name) {
  assert.equal(match.openHexWindow(), true);
  const w = match.offerWin[0];
  const c = card(name);
  assert.ok(c, name);
  w.options.set('p1', [{ ...c, id: `hex_${c.name}` }]);
  return { w, result: match.requestOffer(ps, 'hex', 0) };
}

// 修复前这些卡在默认 onHexSelected 下都会抛错 → requestOffer 返回 BAD_TARGET，且 hexPicks 被回滚
const FORMERLY_UNPICKABLE = ['偏科补课', '清仓大促销', '永不后退', '收割生命', '动能射击',
  '驱逐警戒', '老实赚钱很枯燥吧', '愈合于铿锵战火'];

test('部分生效的海克斯可以正常选中并留下记录', () => {
  for (const name of FORMERLY_UNPICKABLE) {
    const { match, ps } = fixture();
    try {
      const { result } = pick(match, ps, name);
      assert.equal(result.ok, true, `${name} 应当可以选中`);
      assert.equal((ps.hexPicks || []).length, 1, `${name} 的选择应当被记录`);
      assert.equal(ps.hexPicks[0].name, name);
      assert.equal(match.errors.some(e => e.source === 'onHexSelected'), false, `${name} 不应记录 onHexSelected 错误`);
    } finally { match.dispose(); }
  }
});

test('规程版本下同样可选中：下雨了 / 重锤回响 / 众志合一++ / 第四艺术', () => {
  for (const name of ['下雨了', '重锤回响', '众志合一++', '第四艺术']) {
    const { match, ps } = fixture({ regulation: true });
    try {
      const { result } = pick(match, ps, name);
      assert.equal(result.ok, true, `${name} 应当可以选中`);
      assert.equal((ps.hexPicks || []).length, 1);
    } finally { match.dispose(); }
  }
});

test('随机黄金只发一次奖励：再点不会重复发资金', () => {
  const { match, ps } = fixture();
  try {
    ps.funds = 10;
    const { w, result } = pick(match, ps, '随机黄金');
    assert.equal(result.ok, true);
    assert.equal(w.picks.get('p1').idx, 0);
    assert.ok((ps.hexPicks || []).some(p => p.name === '随机黄金'));
    const after = ps.funds;
    // 窗口已被选择关闭，重复点选不再产生资金
    const again = match.requestOffer(ps, 'hex', 0);
    assert.ok(again.error, '已关闭的窗口不应再次选中');
    assert.equal(ps.funds, after, '重复点选不应再发资金');
  } finally { match.dispose(); }
});

test('战斗内生效的卡照常可选，不会被当成未实装回滚', () => {
  for (const name of ['众志合一', '坚定风采', '少而精', '海克斯装备集成']) {
    const { match, ps } = fixture();
    try {
      const { result } = pick(match, ps, name);
      assert.equal(result.ok, true, `${name} 应当可以选中`);
      assert.equal((ps.hexPicks || []).length, 1);
    } finally { match.dispose(); }
  }
});

test('选中回调真正抛错时仍然回滚（保留原有保护）', () => {
  const { match, ps } = fixture();
  try {
    match.opts.onHexSelected = () => { throw new Error('boom'); };
    const { result } = pick(match, ps, '清仓大促销');
    assert.ok(result.error);
    assert.deepEqual(ps.hexPicks, [], '异常时必须回滚选择记录');
    assert.ok(match.errors.some(e => e.message.includes('boom')));
  } finally { match.dispose(); }
});
