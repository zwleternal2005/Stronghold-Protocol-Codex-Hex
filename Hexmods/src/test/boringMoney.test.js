// v0.1.6 风险经济：老实赚钱很枯燥吧 —— 驮兽储蓄罐负收益、首次免费驮兽商店、负资金与扣血。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../server/match/Match.js';
import { getVersionData } from '../server/data.js';
import { VirtualScheduler } from '../server/match/scheduler.js';
import { PHASE } from '../shared/constants.js';
import { HEX_CATALOG } from '../shared/hexCatalog.js';
import { applyHexEffect, advanceHexEffects, hexPiggyItemId, DEBT_FLOOR } from '../server/match/hexEffects.js';
import { createRegistry } from '../server/match/effectsMeta.js';
import { registerBuiltins } from '../server/match/builtinMeta.js';

const CARD = '老实赚钱很枯燥吧';
const card = HEX_CATALOG.find(c => c.name === CARD);

function fixture() {
  const log = { warn() {}, error() {} };
  const data = getVersionData('act3autochess@V3_1', { log });
  // 驮兽是「装备时销毁」类道具：注册表要按本版本数据注册，g.equip 才找得到 item: 键
  const registry = createRegistry({ builtins: false });
  registerBuiltins(registry, data);
  const match = new Match({
    mode: 'coop', difficulty: 'FUNNY', seed: 9, scheduler: new VirtualScheduler(),
    seats: [{ seat: 0, playerId: 'p1', name: '一', connected: true }],
    data, registry,
    send() {}, broadcast() {}, onEnd() {},
  });
  match.round = 1;
  match.phase = PHASE.PREP;
  const ps = match.players.get('p1');
  ps.startRound(1);
  ps.funds = 10;
  ps.lp = 30;
  return { match, ps };
}

/** 走真实持有路径：先记入 hexPicks，再结算效果。 */
function give(match, ps) {
  (ps.hexPicks ||= []).push({ name: CARD, rarity: card.rarity });
  return applyHexEffect(match, ps, card);
}

const piggyUnits = (ps) => [...ps.hand, ...ps.temp].filter(p => p && (p.kind === 'item' || !p.kind) && ps.gd.item(p.id)?.name === '驮兽储蓄罐');

test('目录：金色、经济/风险标签，文案给出区间与下限', () => {
  assert.equal(card.rarity, '金');
  assert.deepEqual(card.tags, ['经济', '风险']);
  assert.match(card.effect, /驮兽储蓄罐/);
  assert.match(card.effect, /-10~20/);
  assert.match(card.effect, /-30~50/);
  assert.match(card.effect, /5 个售价为 0/);
  assert.match(card.effect, /-30/);
});

test('获得时与每个休整期开始各给一个驮兽储蓄罐', () => {
  const { match, ps } = fixture();
  assert.equal(give(match, ps).status, 'applied');
  assert.equal(piggyUnits(ps).length, 1, '获得当回合一个');
  match.round = 2;
  advanceHexEffects(match, ps, 'prepStart');
  advanceHexEffects(match, ps, 'prepStart');
  // 第二个可能与第一个自动合并为精锐，按任意形态存在判定
  assert.ok(piggyUnits(ps).length >= 1, '第 2 回合获得');
  match.dispose();
});

test('每个休整期首次刷新必定 5 个 0 价驮兽，并临时扩到 6 格', () => {
  const { match, ps } = fixture();
  give(match, ps);
  // 获得当回合立即触发一次
  const slots = ps.shop.slots;
  assert.equal(slots.length, 6);
  assert.equal(slots.filter(s => s && s.kind === 'item' && s.id === hexPiggyItemId(ps) && s.basePrice === 0).length, 5);
  assert.ok(slots[5]);

  // 同回合再刷新：回到普通商店
  assert.equal(ps.refresh().ok, true);
  assert.ok(ps.shop.slots.length < 6 || ps.shop.slots.filter(s => s.id === hexPiggyItemId(ps)).length === 0);

  // 下一回合开始自动铺店再次触发
  match.round = 2;
  ps.startRound(2);
  assert.equal(ps.shop.slots.filter(s => s && s.id === hexPiggyItemId(ps) && s.basePrice === 0).length, 5);
  match.dispose();
});

test('驮兽收益变为 -10~20（精锐 -30~50）', () => {
  const { match, ps } = fixture();
  give(match, ps);
  const piggy = piggyUnits(ps)[0];
  assert.ok(piggy);
  const funds = ps.funds;
  // 放到棋盘上的一个干员身上
  const chessId = [...match.pool.entries.keys()].find(id => match.gd.chess(id)?.tier === 1);
  const piece = ps.acquireChess(chessId, { source: 'test' });
  assert.ok(piece);
  const before = ps.funds;
  assert.equal(ps.equip(piggy.uid, piece.uid).ok, true);
  const delta = ps.funds - before;
  assert.ok(delta >= -10 && delta <= 20, `普通驮兽收益 ${delta}`);
  assert.notEqual(delta, 0);
  // 精锐驮兽：-30~50
  const rec = ps.gd.item(hexPiggyItemId(ps));
  const golden = ps.acquireItem(rec.goldenId || rec.upgradeChessId, { source: 'test' });
  assert.ok(golden, '精锐驮兽应可获得');
  const before2 = ps.funds;
  assert.equal(ps.equip(golden.uid, piece.uid).ok, true);
  const delta2 = ps.funds - before2;
  assert.ok(delta2 >= -30 && delta2 <= 50, `精锐驮兽收益 ${delta2}`);
  match.dispose();
});

test('资金可负、下限 -30，超出部分扣目标生命；负数不能升级调度中心', () => {
  const { match, ps } = fixture();
  give(match, ps);
  ps.funds = 5;
  ps.lp = 40;
  assert.equal(ps.spend(8), true);
  assert.equal(ps.funds, -3, '小额透支');
  assert.equal(ps.lp, 40, '未超过下限不扣血');
  // 再花 100：资金锁 -30，超出 73 点扣生命
  assert.equal(ps.spend(100), true);
  assert.equal(ps.funds, DEBT_FLOOR);
  assert.equal(ps.lp, 0, '目标生命扣到 0 为止');
  // 负数不能升级调度中心
  const up = ps.levelUp();
  assert.equal(up.error, 'NO_FUNDS');
  match.dispose();
});

test('买干员/刷新可透支；目标生命归零立即淘汰', () => {
  const { match, ps } = fixture();
  give(match, ps);
  // 手动摆一个 3 费干员位，资金 -1 也能买
  const chessId = [...match.pool.entries.keys()].find(id => match.gd.chess(id)?.tier === 1);
  ps.shop.slots[0] = { kind: 'chess', id: chessId, basePrice: 3, frozen: false, sold: false };
  ps.funds = -1;
  assert.equal(ps.buy(0).ok, true);
  assert.equal(ps.funds, -4);

  // 生命 1，资金 -30，买 3 费 → 超额 3 点 → 生命 0 → 指令结束后淘汰
  ps.lp = 1;
  ps.funds = -30;
  ps.shop.slots[1] = { kind: 'chess', id: chessId, basePrice: 3, frozen: false, sold: false };
  match.handle('p1', { t: 'g.buy', slot: 1 });
  assert.equal(ps.alive, false, '透支扣血归零后淘汰');
  match.dispose();
});
