// v0.1.7：被本局禁用的盟约仍要能被海克斯正常激活（规程单人二选一 + 模式静态禁用）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../server/match/Match.js';
import { getVersionData } from '../server/data.js';
import { VirtualScheduler } from '../server/match/scheduler.js';
import { drawDisabledBonds } from '../server/match/pool.js';
import { UNBANNABLE_BONDS } from '../shared/constants.js';
import { HEX_CATALOG } from '../shared/hexCatalog.js';
import { applyHexEffect } from '../server/match/hexEffects.js';
import { computeBonds, offBondCounts } from '../server/match/bondsMeta.js';
import { makeBattle } from './helpers/battleHarness.js';
import { DataSource } from '../server/sim/simdata.js';
import { enemyStealthed } from '../server/sim/targeting.js';
import { gameData, setGameData } from '../server/sim/content/support/index.js';
import * as addonBonds from '../server/sim/content/bonds/addon.js';

const card = name => HEX_CATALOG.find(c => c.name === name);

/** 规程单人（等级 1 的模式静态禁用表包括奇迹、独行和阿戈尔）。 */
function fixture(modeId = 'mode_single_1', version = 'act3autochess@V3_1') {
  const match = new Match({
    mode: 'solo', difficulty: 'NORMAL', modeId, seed: 11, scheduler: new VirtualScheduler(),
    seats: [{ seat: 0, playerId: 'p1', name: '一', connected: true }],
    globalSettings: { hexEnabled: true, hexRounds: [1], hexCustomEnabled: true },
    data: getVersionData(version, { log: { warn() {}, error() {} } }),
    send() {}, broadcast() {}, onEnd() {},
  });
  const ps = match.players.get('p1');
  if (match.bondChoice) match.bondChoice.picked = 0; // 二选一已选，卡与获取路径才开放
  return { match, ps };
}

test('协防干员、调和、投资人均不进入静态禁用表或随机抽签', () => {
  const { match, ps } = fixture('mode_single_1', 'act3autochess@V3_1_1');
  try {
    for (const id of UNBANNABLE_BONDS) assert.equal(ps.gd.modeInactiveBonds.has(id), false);
    assert.ok(ps.gd.modeInactiveBonds.has('miraShip'));
    const eligible = (modeInactiveBonds) => drawDisabledBonds({
      bondIds: [...UNBANNABLE_BONDS, 'miraShip', 'soloShip'],
      bond: () => ({ weight: 1, isCore: false }),
      modeInactiveBonds: new Set(modeInactiveBonds),
      bans: () => ({ core: 0, addon: 10 }),
      visibleChess: [],
    }, { shuffle() {} });
    assert.deepEqual(eligible(['soloShip']).drawn, ['miraShip']);
    assert.deepEqual(eligible([...UNBANNABLE_BONDS, 'soloShip']).staticOff, ['soloShip']);
  } finally { match.dispose(); }
});

test('规程等级1：绑定静态禁用盟约的卡仍可发放（0.1.7）', () => {
  const { match, ps } = fixture();
  try {
    assert.equal(ps.gd.modeInactiveBonds.has('miraShip'), true);
    for (const name of ['奇迹！', '真正的奇迹！', '华尔街之狼', '不再孤独', '深海倾灭']) {
      assert.equal(match.opts.hexEffectAvailable(match, ps, card(name)), true, `${name} 不应被禁用盟约拦下`);
    }
  } finally { match.dispose(); }
});

test('静态禁用的盟约被强制激活后按档位生效，并退出「本局禁用」灰盘', () => {
  const { match, ps } = fixture();
  try {
    ps.hexPicks = [{ name: '奇迹！' }];
    assert.equal(applyHexEffect(match, ps, card('奇迹！')).status, 'applied');
    ps.recompute();
    const state = ps.bonds.miraShip;
    assert.equal(state.active, true);
    assert.equal(state.tier, 1);          // 强制激活至少 1 档，不虚增人数
    assert.equal(state.count, 0);
    // 卡的追加效果照常挂在盟约上（层数结算由 hexBondEconomy 的奇迹用例覆盖）
    assert.deepEqual(state.hexEffects.map(e => e.name), ['奇迹！']);
    // 视图：不再作为 off 行下发；private 里带 hexLitBonds 供客户端撤掉本局禁用标记
    const view = ps.privateView();
    assert.equal((view.bonds || []).some(b => b.bondId === 'miraShip' && b.off), false);
    assert.equal((view.bonds || []).find(b => b.bondId === 'miraShip')?.active, true);
    assert.deepEqual(view.hexLitBonds, ['miraShip']);
    // 未被点亮的静态禁用盟约仍是 off 行（灰盘逻辑不变）
    ps.board.set('x', { uid: 1, kind: 'chess', id: ps.gd.visibleChess.find(id => ps.gd.chess(id)?.bonds?.includes('egirShip')), items: [] });
    ps.recompute();
    // v0.1.8：静态列表只让干员离池，盟约不再有「本局禁用」灰盘（off 恒为 null），阿戈尔按人数照常激活
    assert.equal(offBondCounts(ps.gd, ps), null);
    assert.equal(ps.bonds.egirShip.count, 1); // 按人数照常计数（档位仍受 2 人门槛限制）
  } finally { match.dispose(); }
});

test('抽签禁用的盟约卡不再锁死，抽签禁用本身只影响干员供给', () => {
  const { match, ps } = fixture();
  try {
    match.disabledBonds = ['soloShip'];
    assert.equal(match.opts.hexEffectAvailable(match, ps, card('不再孤独')), true);
    ps.shop.level = 4;
    ps.hexPicks = [{ name: '不再孤独' }];
    const res = applyHexEffect(match, ps, card('不再孤独'));
    assert.equal(res.status, 'applied');
    assert.equal(res.granted.length, 1);
    assert.equal(ps.hexEffectState.unlockedBonds.soloShip, true);
    // 解除后按人数正常计档（独行门槛 1）
    const st = computeBonds(ps.gd, ps);
    assert.ok(st.soloShip, '被点亮的盟约应出现在计算结果里');
  } finally { match.dispose(); }
});

test('聚合（愈合于铿锵战火）在模式静态禁用时仍可点亮', () => {
  const { match, ps } = fixture();
  try {
    ps.hexPicks = [{ name: '愈合于铿锵战火' }];
    match.staticInactiveBonds = ['docShip'];
    assert.equal(applyHexEffect(match, ps, card('愈合于铿锵战火')).status, 'applied');
    assert.equal(ps.bonds.docShip.active, true);
    assert.equal((ps.privateView().hexLitBonds || []).includes('docShip'), true);
  } finally { match.dispose(); }
});


test('奥术反隐：出生即隐匿的敌人进入攻击范围后失去隐匿（0.1.7）', (t) => {
  const vd = getVersionData('act3autochess@V3_1', { log: { warn() {}, error() {} } });
  const previous = gameData();
  setGameData(vd);
  t.after(() => setGameData(previous));
  const fight = (bonds) => {
    const h = makeBattle({
      content: 'full',
      data: new DataSource(vd),
      flags: { startOpCooldown: 0 },
      bonds,
      units: [{ chessId: 'chess_char_1_09_a', row: 9, col: 3, dir: 'RIGHT' }],
      enemies: [{ key: 'enemy_1009_lurker', time: 0, pos: [9, 6] }],
      timeLimit: 30,
    });
    h.b.start();
    h.run(1.5);
    return (h.b.units || []).find((u) => u.side === 'enemy' && u.alive);
  };
  const hidden = fight({});
  assert.ok(hidden, '对照组敌人应仍存活');
  assert.equal(enemyStealthed(hidden), true);
  // 攻击范围内的反隐阻止隐匿生效，移出范围后保留的隐匿可恢复。
  const revealed = fight({ arcaneShip: { count: 3, active: true, tier: 2, layers: 0 } });
  assert.ok(revealed, '敌人应仍存活');
  assert.equal(revealed.s.flags.reveal, true);
  assert.equal(enemyStealthed(revealed), false);
});

test('v0.1.8 全解锁模式：不抽签禁用、无盟约组选择、全部干员与盟约入池', () => {
  const match = new Match({
    mode: 'solo', difficulty: 'NORMAL', modeId: 'mode_single_1', seed: 11, scheduler: new VirtualScheduler(),
    seats: [{ seat: 0, playerId: 'p1', name: '一', connected: true }],
    globalSettings: { hexEnabled: true, hexRounds: [1], hexCustomEnabled: true, endlessUnlockAll: true },
    data: getVersionData('act3autochess@V3_1', { log: { warn() {}, error() {} } }),
    send() {}, broadcast() {}, onEnd() {},
  });
  try {
    const ps = match.players.get('p1');
    assert.equal(match.bondUnlockAll, true);
    assert.deepEqual(match.disabledBonds, []);
    assert.deepEqual(match.staticInactiveBonds, []);
    assert.equal(match.bondChoice, null);
    assert.deepEqual(match.bannedChess, []);
    assert.equal(match.inactiveBonds.size, 0);
    // 全部可见干员都在共享池里
    assert.equal(match.pool.entries.size, ps.gd.visibleChess.filter(id => ps.gd.poolCopies(id) > 0).length);
    // 模式静态禁用表里的盟约有成员就照常激活
    assert.equal(ps.gd.modeInactiveBonds.size > 0, true);
    const solo = ps.gd.visibleChess.find(id => ps.gd.chess(id)?.bonds?.includes('egirShip'));
    ps.board.set('b1', { kind: 'chess', id: solo, items: [] });
    ps.recompute();
    assert.equal(ps.bonds.egirShip.count, 1);
    assert.equal(ps.bonds.egirShip.active, false); // 1 人未到 2 人门槛，但已计入而非禁用
  } finally { match.dispose(); }
});
