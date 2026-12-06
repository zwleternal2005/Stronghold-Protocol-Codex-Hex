// test/endless.test.js — 无尽模式（beta，v0.1.7）：设置项、关卡编排、成长曲线、波次与 Boss 生成。
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeGlobalSettings, GLOBAL_SETTINGS_DEFAULTS } from '../shared/globalSettings.js';
import {
  createEndlessState, endlessKindAt, endlessRepRound, endlessGrowth, endlessDualRes,
  endlessDamageTaken, endlessScale, endlessPoolMul, advanceEndless, endlessView,
} from '../server/match/endless.js';
import { buildEndlessWave, buildBossWave } from '../server/match/waves.js';
import { Match } from '../server/match/Match.js';
import { GameData } from '../server/match/gamedata.js';
import { VirtualScheduler } from '../server/match/scheduler.js';
import { getData } from '../server/data.js';
import { PHASE } from '../shared/constants.js';
import { makeBattle } from './helpers/battleHarness.js';
import { bossPoolHp } from '../server/match/finalAssault.js';

/** 一个 coop 模式的 GameData（14 普通 Boss / 15 隐秘核心），供纯函数测试用。 */
function gameData() {
  return new GameData(getData({ log: { warn() {}, error() {} } }), 'mode_multi_normal');
}

function endlessMatch(settings = {}) {
  const scheduler = new VirtualScheduler();
  const match = new Match({
    roomCode: 'TEST', mode: 'coop', difficulty: 'NORMAL', modeId: 'mode_multi_normal', seed: 11,
    seats: [
      { seat: 0, playerId: 'p1', name: '甲博士', isBot: false, connected: true },
      { seat: 1, playerId: 'p2', name: '乙博士', isBot: false, connected: true },
    ],
    globalSettings: { endlessEnabled: true, ...settings },
    scheduler, clientCombat: false, botRehearsal: 0,
    data: getData({ log: { warn() {}, error() {} } }),
    send() {}, broadcast() {}, onEnd() {},
  });
  match.phase = PHASE.PREP;
  match.round = 1;
  return { match, scheduler };
}

test('无尽设置：默认关闭、开关为布尔、两个滑块只接受 5–20 的整数', () => {
  assert.equal(GLOBAL_SETTINGS_DEFAULTS.endlessEnabled, false);
  assert.equal(GLOBAL_SETTINGS_DEFAULTS.endlessWaveGain, 5);
  assert.equal(GLOBAL_SETTINGS_DEFAULTS.endlessBossGain, 5);
  assert.equal(normalizeGlobalSettings({ endlessEnabled: true }).endlessEnabled, true);
  assert.equal(normalizeGlobalSettings({ endlessWaveGain: 20 }).endlessWaveGain, 20);
  assert.throws(() => normalizeGlobalSettings({ endlessEnabled: 1 }), /endlessEnabled must be boolean/);
  assert.throws(() => normalizeGlobalSettings({ endlessWaveGain: 4 }), /endlessWaveGain/);
  assert.throws(() => normalizeGlobalSettings({ endlessWaveGain: 21 }), /endlessWaveGain/);
  assert.throws(() => normalizeGlobalSettings({ endlessBossGain: 0 }), /endlessBossGain/);
  assert.throws(() => normalizeGlobalSettings({ endlessWaveGain: 5.5 }), /endlessWaveGain/);
});

test('无尽状态：关闭时不建立；开启时从主流程结束后一关开始', () => {
  const gd = gameData();
  assert.equal(createEndlessState(gd, { endlessEnabled: false }), null);
  const state = createEndlessState(gd, { endlessEnabled: true, endlessWaveGain: 10, endlessBossGain: 15 });
  assert.equal(state.startRound, 16);
  assert.equal(state.waveGainPct, 10);
  assert.equal(state.bossGainPct, 15);
  assert.deepEqual([state.cleared, state.normals, state.bossKills], [0, 0, 0]);
});

test('无尽关卡编排：5 个普通波 → 普通 Boss → 隐秘 Boss，波次连续叠加', () => {
  const state = createEndlessState(gameData(), { endlessEnabled: true });
  const kinds = [];
  for (let r = 16; r <= 29; r++) kinds.push(endlessKindAt(state, r));
  assert.deepEqual(kinds.slice(0, 7), ['normal', 'normal', 'normal', 'normal', 'normal', 'boss', 'hidden']);
  assert.deepEqual(kinds.slice(7, 14), ['normal', 'normal', 'normal', 'normal', 'normal', 'boss', 'hidden']);
  // 主流程回合不属于无尽
  assert.equal(endlessKindAt(state, 15), null);
  assert.equal(endlessKindAt(state, 14), null);
  // 隐藏核心未触发时起点被接到 15，节奏仍从 15 起算
  const shifted = { ...state, startRound: 15 };
  assert.equal(endlessKindAt(shifted, 15), 'normal');
  assert.equal(endlessKindAt(shifted, 20), 'boss');
});

test('无尽出怪代表回合落在最后 9–13 关', () => {
  const gd = gameData();
  for (const t of [0, 0.2, 0.5, 0.99, 1]) {
    const r = endlessRepRound(gd, () => t);
    assert.ok(r >= 9 && r <= 13, `repRound ${r}`);
  }
});

test('成长曲线：每波涨滑块值，隐秘核心额外乘 1.1 与滑块双抗，每 10 关 5% 减伤（上限 20%）', () => {
  const state = createEndlessState(gameData(), { endlessEnabled: true, endlessWaveGain: 10, endlessBossGain: 20 });
  assert.equal(endlessGrowth(state), 1, '首个无尽波无成长');
  const kinds = ['normal', 'normal', 'normal', 'normal', 'normal', 'boss', 'hidden'];
  for (let i = 0; i < 14; i++) {
    const kind = kinds[i % kinds.length];
    const before = endlessGrowth(state);
    advanceEndless(state, kind);
    const hiddenKills = Math.floor((i + 1) / kinds.length);
    assert.equal(state.cleared, i + 1);
    assert.ok(Math.abs(endlessGrowth(state) - 1.1 ** (i + 1) * 1.1 ** hiddenKills) < 1e-9, `通过第 ${i + 1} 波后累计乘算`);
    assert.ok(Math.abs(endlessGrowth(state) / before - 1.1 * (kind === 'hidden' ? 1.1 : 1)) < 1e-9, `${kind} 结算后下一波继续成长`);
    assert.ok(Math.abs(endlessDualRes(state) - (1 + hiddenKills * 0.2)) < 1e-9);
    assert.equal(endlessPoolMul(state), endlessGrowth(state));
    assert.ok(Math.abs(endlessDamageTaken(state) - (i + 1 < 10 ? 1 : 0.95)) < 1e-9);
  }
  state.cleared = 9;
  assert.equal(endlessDamageTaken(state), 1);
  state.cleared = 10;
  assert.ok(Math.abs(endlessDamageTaken(state) - 0.95) < 1e-9);
  state.cleared = 40;
  assert.ok(Math.abs(endlessDamageTaken(state) - 0.8) < 1e-9);
  state.cleared = 90;
  assert.ok(Math.abs(endlessDamageTaken(state) - 0.8) < 1e-9, '减伤封顶 20%');
});

test('无尽倍率：以代表关的官方倍率为基，叠攻血成长与双抗', () => {
  const gd = gameData();
  const state = createEndlessState(gd, { endlessEnabled: true, endlessWaveGain: 5, endlessBossGain: 10 });
  state.repRound = 13;
  state.normals = 10;
  state.cleared = 14;
  state.bossKills = 2;
  const scale = endlessScale(gd, state, 'normal');
  const base = gd.enemyScale(13);
  const grow = 1.05 ** 14 * 1.1 ** 2;
  assert.ok(Math.abs(scale.hpMul - base.hpMul * grow) < 1e-9);
  assert.ok(Math.abs(scale.atkMul - base.atkMul * grow) < 1e-9);
  assert.ok(Math.abs(scale.defMul - 1.2) < 1e-9);
  assert.ok(Math.abs(scale.resMul - 1.2) < 1e-9);
  // Boss 使用 14 / 15 关的官方倍率
  const bossScale = endlessScale(gd, { ...state, bossKills: 0, normals: 0, cleared: 0 }, 'boss');
  assert.equal(bossScale.hpMul, gd.enemyScale(gd.bossRound).hpMul);
  const hiddenScale = endlessScale(gd, { ...state, bossKills: 0, normals: 0, cleared: 0 }, 'hidden');
  assert.equal(hiddenScale.hpMul, gd.enemyScale(gd.hiddenRound).hpMul);
});

test('无尽波次：用 9–13 关的模板与敌人组合，并带上成长倍率', () => {
  const gd = gameData();
  const state = createEndlessState(gd, { endlessEnabled: true, endlessWaveGain: 20, endlessBossGain: 5 });
  state.repRound = 13;
  state.normals = 10;
  state.cleared = 12;
  state.bossKills = 1;
  const scale = endlessScale(gd, state, 'normal');
  const wave = buildEndlessWave(gd, Math.random, [], 13, scale);
  assert.equal(wave.repRound, 13);
  assert.ok(wave.spawns.length > 0, '无尽波次应有敌人');
  const spec = wave.spawns.find((s) => s.tag !== 'boss' && s.tag !== 'part' && s.mods && s.mods.hpMul != null);
  assert.ok(spec, '普通敌人带属性倍率');
  const grow = 1.2 ** 12 * 1.1;
  assert.ok(Math.abs(spec.mods.hpMul - gd.enemyScale(13).hpMul * grow) < 1e-9);
  assert.ok(Math.abs(spec.mods.atkMul - gd.enemyScale(13).atkMul * grow) < 1e-9);
  assert.equal(spec.mods.defMul, 1.05);
  assert.equal(spec.mods.resMul, 1.05);
});

test('无尽 Boss 波：复用主流程模板并接受成长后的双抗', () => {
  const gd = gameData();
  const state = createEndlessState(gd, { endlessEnabled: true, endlessBossGain: 20 });
  state.normals = 10;
  state.cleared = 12;
  state.bossKills = 1;
  const scale = endlessScale(gd, state, 'boss');
  const wave = buildBossWave(gd, Math.random, [], 21, {
    bossId: gd.bossWeights(false)[0][0], solo: false, pickRound: gd.bossRound, scale,
  });
  assert.ok(wave.spawns.length > 0, 'Boss 波应有敌人');
  assert.equal(wave.scale, scale);
  const leader = wave.spawns.find((s) => s.tag === 'boss');
  assert.ok(leader, 'Boss 波包含领袖');
  assert.equal(leader.mods.defMul, 1.2);
  assert.equal(leader.mods.resMul, 1.2);
});

test('关卡推进：普通波 / Boss / 隐秘 Boss 各算一关，只有隐秘 Boss 增加双抗计数', () => {
  const state = createEndlessState(gameData(), { endlessEnabled: true });
  advanceEndless(state, 'normal');
  assert.deepEqual([state.cleared, state.normals, state.bossKills], [1, 1, 0]);
  advanceEndless(state, 'boss');
  assert.deepEqual([state.cleared, state.normals, state.bossKills], [2, 1, 0]);
  advanceEndless(state, 'hidden');
  assert.deepEqual([state.cleared, state.normals, state.bossKills], [3, 1, 1]);
  const view = endlessView(state);
  assert.equal(view.active, true);
  assert.equal(view.cleared, 3);
  assert.equal(endlessView(null), null);
});

test('对局接入：开启无尽后第 16 关生成 9–13 关的波次，公共视图带状态', () => {
  const { match } = endlessMatch({ endlessWaveGain: 10 });
  try {
    assert.ok(match.endless, '开启后应建立无尽状态');
    match.startRound(match.endless.startRound);
    assert.equal(match.round, 16);
    assert.ok(match.wave, '无尽普通波应生成');
    assert.ok(match.wave.repRound >= 9 && match.wave.repRound <= 13);
    assert.ok(match.wave.spawns.length > 0);
    const pub = match.publicView();
    assert.equal(pub.endless.active, true);
    assert.equal(pub.endless.startRound, 16);
    assert.equal(pub.round, 16);
  } finally {
    match.dispose();
  }
});

test('对局接入：无尽第 21 / 22 关走 Boss 与隐秘核心的配对计划', () => {
  const { match } = endlessMatch();
  try {
    match.startRound(21);
    assert.equal(match.round, 21);
    assert.ok(match.bossWaves && match.bossWaves.length > 0, '普通 Boss 波应配对生成');
    assert.equal(match.wave, null);
    match.startRound(22);
    assert.equal(match.round, 22);
    assert.ok(match.bossWaves && match.bossWaves.length > 0, '隐秘核心波应配对生成');
  } finally {
    match.dispose();
  }
});

test('对局接入：主流程 Boss 后未进隐秘核心时，无尽起点接在下一关不跳号', () => {
  const { match } = endlessMatch();
  try {
    match.round = match.gd.bossRound;
    match._enterEndless(true, false);
    assert.equal(match.endless.startRound, match.gd.bossRound + 1);
    assert.equal(match.round, match.gd.bossRound + 1);
    assert.equal(match.endless.cleared, 0);
  } finally {
    match.dispose();
  }
});

test('对局接入：连续两组普通波 → Boss → 隐秘核心逐波乘算，恩赐后继续成长且共享血池同步', () => {
  const { match } = endlessMatch({ endlessWaveGain: 10, endlessBossGain: 20 });
  try {
    // 跳过策略选秀时补齐初始生命，普通波结算才能保持两名博士存活。
    for (const ps of match.alivePlayers()) ps.lp = 100;
    match.startRound(16);
    let previousGrowth = null;
    for (let cleared = 0; cleared <= 14; cleared++) {
      const round = 16 + cleared;
      const pos = cleared % 7;
      const kind = pos < 5 ? 'normal' : pos === 5 ? 'boss' : 'hidden';
      const hiddenKills = Math.floor(cleared / 7);
      assert.equal(match.round, round);
      assert.deepEqual(
        [match.endless.cleared, match.endless.normals, match.endless.bossKills],
        [cleared, hiddenKills * 5 + Math.min(pos, 5), hiddenKills],
      );
      assert.equal(endlessKindAt(match.endless, round), kind);
      const wave = kind === 'normal' ? match.wave : match.bossWaves[0].wave;
      const rep = kind === 'normal' ? wave.repRound : kind === 'boss' ? match.gd.bossRound : match.gd.hiddenRound;
      const base = match.gd.enemyScale(rep);
      const growth = 1.1 ** cleared * 1.1 ** hiddenKills;
      const actualGrowth = wave.scale.hpMul / base.hpMul;
      assert.ok(Math.abs(actualGrowth - growth) < 1e-9, `第 ${round} 关生命累计成长`);
      assert.ok(Math.abs(wave.scale.atkMul / base.atkMul - growth) < 1e-9, `第 ${round} 关攻击累计成长`);
      assert.ok(Math.abs(wave.scale.defMul - (1 + hiddenKills * 0.2)) < 1e-9);
      assert.ok(Math.abs(wave.scale.resMul - (1 + hiddenKills * 0.2)) < 1e-9);
      if (previousGrowth !== null) {
        const step = cleared % 7 === 0 ? 1.1 * 1.1 : 1.1;
        assert.ok(Math.abs(actualGrowth / previousGrowth - step) < 1e-9, `第 ${round} 关交界连续乘算`);
      }
      previousGrowth = actualGrowth;
      if (kind === 'normal') {
        const opts = match._normalOpts(match.players.get('p1'));
        assert.equal(opts.flags.enemyScale, wave.scale);
        assert.ok(Math.abs(opts.flags.enemyDmgTakenMul - (cleared < 10 ? 1 : 0.95)) < 1e-9);
        if (cleared === 14) break;
        // 用无漏怪结算代替战斗模拟，走真实普通波推进与下一波生成。
        match.settle(null, null);
        match.afterSettle();
      } else {
        const hidden = kind === 'hidden';
        const bossId = hidden ? match.hiddenBossId : match.bossId;
        const poolBase = bossPoolHp(match.gd, bossId, match.alivePlayers().length);
        match.startFinalAssault(hidden);
        assert.equal(match.phase, hidden ? PHASE.HIDDEN_CORE : PHASE.FINAL_ASSAULT);
        assert.equal(match.bossPool.maxHp, Math.max(1, Math.round(poolBase * growth)), `第 ${round} 关共享血池同步成长`);
        assert.ok(match.fields.length > 0, '应建立 Boss 战场');
        // 不推进调度器，避免实际跑 Boss 战；胜利仍走真实无尽推进入口。
        match.runner.stop();
        match._endlessNext(true, kind);
        if (hidden) {
          assert.equal(match.round, round, '隐秘核心后等待恩赐选择');
          assert.equal(match.endless.cleared, cleared + 1);
          assert.equal(match.endless.bossKills, hiddenKills + 1);
          const w = match.offerWin.find((x) => x.endlessGift);
          assert.ok(w, '应打开无尽恩赐');
          for (const id of ['p1', 'p2']) {
            w.options.set(id, [
              { id: 'funds20', name: '意外之财', desc: '获得 20 资金。' },
              { id: 'lucky8', name: '幸运眷顾', desc: '获得 8 次幸运刷新。' },
            ]);
          }
          assert.equal(match.requestOffer(match.players.get('p1'), 'endless-gift', 0).ok, true);
          assert.equal(match.round, round, '还有一个队友未选');
          assert.equal(match.requestOffer(match.players.get('p2'), 'endless-gift', 0).ok, true);
        }
        assert.equal(match.round, round + 1);
      }
    }
  } finally {
    match.dispose();
  }
});

test('对局接入：无尽 Boss 失败则结束对局', () => {
  const { match } = endlessMatch();
  try {
    let ended = null;
    match.onEndFn = (summary) => { ended = summary; };
    match.round = 21;
    match._endlessNext(false, 'boss');
    assert.equal(match.ended, true);
    assert.equal(match.outcome.victory, false);
    assert.ok(ended, '应返回结算');
  } finally {
    match.dispose();
  }
});

test('关闭无尽时不建立状态，原回合流程不变', () => {
  const { match } = endlessMatch({ endlessEnabled: false });
  try {
    assert.equal(match.endless, null);
    assert.equal(match.publicView().endless, undefined);
    match.startRound(9);
    assert.ok(match.wave);
    assert.equal(match.wave.repRound, undefined);
  } finally {
    match.dispose();
  }
});

test('对局接入：无尽 Boss 战复用终结战流程，血池随成长倍率提高', () => {
  const { match } = endlessMatch({ endlessWaveGain: 20 });
  try {
    match.endless.normals = 10;
    match.endless.cleared = 12;
    match.endless.bossKills = 1;
    match.startRound(28);
    assert.equal(match.round, 28);
    const base = bossPoolHp(match.gd, match.bossId, match.alivePlayers().length);
    match.startFinalAssault(false);
    assert.ok(match.bossPool, '应建立共享血池');
    assert.equal(match.bossPool.maxHp, Math.max(1, Math.round(base * 1.2 ** 12 * 1.1)));
    assert.equal(match.phase, PHASE.FINAL_ASSAULT);
    assert.ok(match.fields.length > 0, '应建立 Boss 战场');
  } finally {
    match.dispose();
  }
});

test('战斗接线：无尽波次的敌人数值走成长倍率，并通过常驻减伤降低受到的伤害', () => {
  const { match } = endlessMatch({ endlessWaveGain: 20 });
  try {
    match.startRound(16);
    const ps = match.players.get('p1');
    const opts = match._normalOpts(ps);
    assert.ok(opts.spawns.length > 0);
    assert.ok(Math.abs(opts.flags.enemyScale.hpMul - match.wave.scale.hpMul) < 1e-9);
    assert.equal(opts.flags.enemyDmgTakenMul, 1);
    const spec = opts.spawns.find((s) => s.mods && s.mods.hpMul != null);
    assert.ok(Math.abs(spec.mods.hpMul - match.gd.enemyScale(match.wave.repRound).hpMul) < 1e-9, '首波沿用代表关的官方基值');

    // 已通过 10 关（8 普通 + Boss + 隐秘）→ 5% 减伤，每波成长并计入隐秘额外乘算。
    match.endless.cleared = 10;
    match.endless.normals = 8;
    match.endless.bossKills = 1;
    match.startRound(26);
    const later = match._normalOpts(ps);
    const base = match.gd.enemyScale(match.wave.repRound);
    const growth = 1.2 ** 10 * 1.1;
    assert.ok(Math.abs(later.flags.enemyDmgTakenMul - 0.95) < 1e-9);
    assert.ok(Math.abs(later.flags.enemyScale.hpMul / base.hpMul - growth) < 1e-9);
    assert.ok(Math.abs(later.flags.enemyScale.atkMul / base.atkMul - growth) < 1e-9);
    const laterSpec = later.spawns.find((s) => s.mods && s.mods.hpMul != null);
    assert.ok(Math.abs(laterSpec.mods.hpMul - base.hpMul * growth) < 1e-9);
    assert.ok(Math.abs(laterSpec.mods.atkMul - base.atkMul * growth) < 1e-9);

    const h = makeBattle({ flags: { enemyDmgTakenMul: 0.95 }, enemies: [{ key: 'enemy_1422_lrsldr', time: 0, route: 0 }] });
    h.run(0.2);
    const enemy = h.enemies()[0];
    assert.ok(enemy, '敌人已生成');
    const buff = enemy.buffs.find((b) => b.key === 'endless:dmgTaken');
    assert.ok(buff, '敌人带常驻减伤');
    assert.ok(Math.abs(buff.mods.dmgTakenMul - 0.95) < 1e-9);
  } finally {
    match.dispose();
  }
});
