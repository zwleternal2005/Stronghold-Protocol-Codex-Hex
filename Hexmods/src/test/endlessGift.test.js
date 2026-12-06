// test/endlessGift.test.js — 无尽恩赐（v0.1.7 beta）：奖励库、抽取、个人/团队效果、窗口流程与战斗加成。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../server/match/Match.js';
import { getData } from '../server/data.js';
import { VirtualScheduler } from '../server/match/scheduler.js';
import { PHASE } from '../shared/constants.js';
import { createRng } from '../server/sim/rng.js';
import {
  ENDLESS_GIFTS, ENDLESS_GIFT_ENEMY_CAP, rollEndlessGifts, applyEndlessGift,
  giftState, giftEnemyScale, giftBattleMods, hasEquipRoom, giftLogView,
} from '../server/match/endlessGift.js';
import { createEndlessState, endlessScale } from '../server/match/endless.js';
import { makeBattle } from './helpers/battleHarness.js';
import { applyEndlessGiftUnit } from '../server/sim/battle/endlessGift.js';

function giftMatch(settings = {}) {
  const scheduler = new VirtualScheduler();
  const match = new Match({
    roomCode: 'TEST', mode: 'solo', difficulty: 'FUNNY', modeId: 'mode_single_funny', seed: 17,
    seats: [{ seat: 0, playerId: 'p1', name: '测试博士', isBot: false, connected: true }],
    globalSettings: { endlessEnabled: true, ...settings },
    scheduler, clientCombat: false, botRehearsal: 0,
    data: getData({ log: { warn() {}, error() {} } }),
    send() {}, broadcast() {}, onEnd() {},
  });
  match.phase = PHASE.PREP;
  match.round = 1;
  return { match, scheduler };
}

const byId = (id) => ENDLESS_GIFTS.find((g) => g.id === id);

test('奖励库：11 条、id 唯一、每条都有名称与描述', () => {
  assert.equal(ENDLESS_GIFTS.length, 11);
  assert.equal(new Set(ENDLESS_GIFTS.map((g) => g.id)).size, 11);
  for (const g of ENDLESS_GIFTS) {
    assert.ok(g.name, g.id);
    assert.ok(g.desc, g.id);
    assert.equal(typeof g.apply, 'function', g.id);
  }
});

test('抽取：2 个不重复，且只从可用池里抽', () => {
  const { match } = giftMatch();
  try {
    const ps = match.players.get('p1');
    match.endless.enemyHpSteps = ENDLESS_GIFT_ENEMY_CAP;
    const picked = rollEndlessGifts(match, ps, createRng(3));
    assert.equal(picked.length, 2);
    assert.notEqual(picked[0].id, picked[1].id);
    assert.ok(!picked.some((g) => g.id === 'enemyHpDown'), '封顶后不再出现');
    // 场上没有干员 ⇒ 没有空装备位，装备类不可用
    assert.equal(hasEquipRoom(ps), false);
    assert.ok(!picked.some((g) => g.id === 'equip6x3' || g.id === 'morphAndBond'));
  } finally { match.dispose(); }
});

test('敌人减益：5 层到 -50%，且不再进入抽取池', () => {
  const state = { enemyHpSteps: 0, enemyResSteps: 0 };
  assert.deepEqual(giftEnemyScale(state), { hpMul: 1, resMul: 1 });
  state.enemyHpSteps = 3;
  state.enemyResSteps = 5;
  assert.ok(Math.abs(giftEnemyScale(state).hpMul - 0.7) < 1e-9);
  assert.ok(Math.abs(giftEnemyScale(state).resMul - 0.5) < 1e-9);
  state.enemyHpSteps = 9;
  assert.equal(giftEnemyScale(state).hpMul, 0.5, '最多 -50%');
});

test('个人效果：幸运刷新、资金、穿透与全属性、弱点、记录', () => {
  const { match } = giftMatch();
  try {
    const ps = match.players.get('p1');
    const lucky0 = Number(ps.shop.lucky) || 0;
    assert.equal(applyEndlessGift(match, ps, 'lucky8').ok, true);
    assert.equal(Number(ps.shop.lucky), lucky0 + 8);
    const funds0 = ps.funds;
    assert.equal(applyEndlessGift(match, ps, 'funds20').ok, true);
    assert.equal(ps.funds, funds0 + 20);
    assert.equal(applyEndlessGift(match, ps, 'pierce').ok, true);
    const s = giftState(ps);
    assert.ok(Math.abs(s.pierce - 0.05) < 1e-9);
    assert.ok(Math.abs(s.allStats - 0.1) < 1e-9);
    assert.equal(applyEndlessGift(match, ps, 'weakness10').ok, true);
    assert.ok(Math.abs(giftState(ps).weakness - 0.1) < 1e-9);
    const mods = giftBattleMods(ps);
    assert.deepEqual(mods, { pierce: 0.05, allStats: 0.1, weakness: 0.1 });
    const log = giftLogView(ps);
    assert.deepEqual(log.map((g) => g.id), ['lucky8', 'funds20', 'pierce', 'weakness10']);
    assert.ok(log.every((g) => g.round === match.round));
  } finally { match.dispose(); }
});

test('金 / 彩海克斯：写入待选队列，选完恩赐后依次打开三选一', () => {
  const { match } = giftMatch();
  try {
    const ps = match.players.get('p1');
    assert.equal(applyEndlessGift(match, ps, 'hexGold2').ok, true);
    assert.equal(applyEndlessGift(match, ps, 'hexPrismatic1').ok, true);
    assert.deepEqual(ps.endlessGift.pendingHex, ['金', '金', '彩']);
    let done = 0;
    match._afterEndlessGift(() => { done++; });
    const w = match.offerWin[0];
    assert.ok(w && w.giftHex, '应打开金色三选一');
    assert.equal(w.options.get('p1').length, 3);
    assert.ok(w.options.get('p1').every((c) => c.rarity === '金'));
    match.requestOffer(ps, 'endless-gift-hex', 0);
    assert.deepEqual(ps.endlessGift.pendingHex, ['彩'], '第二张金卡已弹出');
    assert.equal(match.offerWin[0].options.get('p1')[0].rarity, '金');
    assert.equal(done, 0, '还有彩色海克斯未选');
  } finally { match.dispose(); }
});

test('盟约层数：给已激活层数最高的盟约 +150 层', () => {
  const { match } = giftMatch();
  try {
    const ps = match.players.get('p1');
    ps.bonds = { victoriaShip: { active: true, layers: 10 }, yanShip: { active: true, layers: 30 } };
    ps.layers = { victoriaShip: 10, yanShip: 30 };
    const before = ps.layers.yanShip;
    assert.equal(applyEndlessGift(match, ps, 'bondLayers150').ok, true);
    assert.equal(ps.layers.yanShip, before + 150);
    assert.equal(ps.layers.victoriaShip, 10);
  } finally { match.dispose(); }
});

test('窗口：每人 2 个选项，选完后关闭并继续下一关', () => {
  const { match } = giftMatch();
  try {
    const ps = match.players.get('p1');
    let done = 0;
    match.openEndlessGift(() => { done++; });
    const w = match.offerWin[0];
    assert.ok(w && w.endlessGift, '应打开无尽恩赐');
    assert.equal(w.slots, 2);
    assert.equal(w.options.get('p1').length, 2);
    // 固定成两条非海克斯奖励，验证选择与关闭
    w.options.set('p1', [
      { id: 'lucky8', name: '幸运眷顾', desc: '获得 8 次幸运刷新。' },
      { id: 'funds20', name: '意外之财', desc: '获得 20 资金。' },
    ]);
    const lucky0 = Number(ps.shop.lucky) || 0;
    assert.equal(match.requestOffer(ps, 'endless-gift', 1).ok, true);
    assert.equal(Number(ps.shop.lucky), lucky0);
    assert.equal(done, 1, '单人选择后立即继续');
    const view = match.publicView();
    assert.equal(view.offers, undefined, '窗口已关闭');
  } finally { match.dispose(); }
});

test('战斗加成：全属性 / 穿透挂常驻 buff，弱点转化按 10% 拆两段', () => {
  const h = makeBattle({ units: [{ chessId: 'chess_char_1_01_a', row: 10, col: 5 }],
    enemies: [{ key: 'enemy_1422_lrsldr', time: 0, route: 0 }], autoFinish: false });
  h.run(0.2);
  const u = h.allies()[0];
  assert.ok(u, '干员已上场');
  u._endlessGiftInstalled = false;
  u.player.input = { ...(u.player.input || {}), endlessGift: { pierce: 0.05, allStats: 0.1, weakness: 0.1 } };
  applyEndlessGiftUnit(h.battle, u);
  const buff = u.buffs.find((b) => b.key === 'endless:gift');
  assert.ok(buff, '带恩赐常驻 buff');
  assert.ok(Math.abs(buff.mods.atkPct - 0.1) < 1e-9);
  assert.ok(Math.abs(buff.mods.defIgnorePct - 0.05) < 1e-9);
  assert.ok(Math.abs(buff.mods.resMul - 1.1) < 1e-9);
  assert.equal(h.battle._endlessGiftWeaknessHook, true, '弱点钩子已安装');
});

test('无尽倍率计入恩赐的敌人减血 / 减抗', () => {
  const gd = { enemyScale: () => ({ hpMul: 1, atkMul: 1, speedMul: 1 }) };
  const state = createEndlessState({ bossRound: 14, hiddenRound: 15 }, { endlessEnabled: true });
  const base = endlessScale(gd, { ...state, repRound: 13 }, 'normal');
  assert.equal(base.hpMul, 1);
  state.enemyHpSteps = 5;
  state.enemyResSteps = 5;
  const cut = endlessScale(gd, { ...state, repRound: 13 }, 'normal');
  assert.ok(Math.abs(cut.hpMul - 0.5) < 1e-9);
  assert.ok(Math.abs(cut.defMul - 0.5) < 1e-9);
  assert.ok(Math.abs(cut.resMul - 0.5) < 1e-9);
});

test('奖励应用失败不会写入记录', () => {
  const { match } = giftMatch();
  try {
    const ps = match.players.get('p1');
    ps.bonds = {};
    ps.layers = {};
    assert.equal(applyEndlessGift(match, ps, 'bondLayers150').ok, false);
    assert.equal(byId('bondLayers150').available(match, ps), false);
    assert.deepEqual(giftState(ps).picks, []);
    assert.equal(applyEndlessGift(match, ps, 'nope').ok, false);
  } finally { match.dispose(); }
});
