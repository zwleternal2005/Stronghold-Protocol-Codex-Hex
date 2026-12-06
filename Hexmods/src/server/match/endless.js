// server/match/endless.js — 无尽模式（beta）的关卡编排与成长曲线。
//
// 用户口径（v0.1.7）：
//   * 主波次（14 普通 Boss / 15 隐秘核心）结束后开启无限终局，波次编号继续叠加，Boss 与隐秘 Boss 各算一关。
//   * 每个无尽普通波使用「最后 9–13 关」的出怪规则（模板、敌人组合与时限）。
//   * 每 5 个普通波后进行一次普通 Boss 战与隐秘核心 Boss 战（周期 7 个波次：5 普通 + Boss + 隐秘）。
//   * 每通过一波（含 Boss / 隐秘核心），下一波怪物生命 / 攻击提高设置值（5%–20%，默认 5%，乘算）。
//   * 每次击败隐秘核心后，怪物防御 / 法抗提高设置值，攻击 / 生命额外提高 10%。
//   * 每通过 10 关，怪物获得 5% 全伤害减免，最多 20%。
//
// 状态存在 Match 上（this.endless），设置来自房间全局设置（shared/globalSettings.js）。纯函数，便于测试。

import { giftEnemyScale } from './endlessGift.js';

/** 每组的普通波数（之后接普通 Boss 与隐秘 Boss）。 */
export const ENDLESS_NORMAL_PER_CYCLE = 5;
/** 一组占用的波次编号数：5 普通 + 普通 Boss + 隐秘 Boss。 */
export const ENDLESS_CYCLE_LENGTH = 7;

/** 每次击败隐秘核心后攻击 / 生命的额外成长（固定 10%，与双抗滑块无关）。 */
export const ENDLESS_BOSS_EXTRA = 0.1;
/** 每通过 10 关的全伤害减免步长与上限。 */
export const ENDLESS_REDUCTION_STEP = 0.05;
export const ENDLESS_REDUCTION_MAX = 0.2;
export const ENDLESS_REDUCTION_EVERY = 10;

const GAIN_MIN = 5;
const GAIN_MAX = 20;

function gainPct(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return GAIN_MIN;
  return Math.max(GAIN_MIN, Math.min(GAIN_MAX, n));
}

/**
 * 无尽状态。未开启时返回 null（对局完全走原路径）。
 * startRound：主流程结束后的第一关编号（隐藏核心存在时为 16；隐藏核心未触发时由调用方改成 bossRound+1）。
 */
export function createEndlessState(gd, settings) {
  if (!settings || settings.endlessEnabled !== true) return null;
  const endOfMain = Number.isInteger(gd.hiddenRound) && gd.hiddenRound > 0 ? gd.hiddenRound : gd.bossRound;
  return {
    active: true,
    startRound: endOfMain + 1,
    waveGainPct: gainPct(settings.endlessWaveGain),
    bossGainPct: gainPct(settings.endlessBossGain),
    /** 无尽中已经通过的关数（普通 / 普通 Boss / 隐秘 Boss 各算一关） */
    cleared: 0,
    /** 已通过的普通波数（用于普通波统计；逐波成长使用 cleared） */
    normals: 0,
    /** 已击败的隐秘核心次数（每次双抗与额外攻血成长） */
    bossKills: 0,
    /** 本波使用的「最后 9–13 关」代表回合 */
    repRound: null,
    /** 恩赐「敌人生命 -10%」已叠加步数（0–5，团队共享） */
    enemyHpSteps: 0,
    /** 恩赐「敌人抗性 -10%」已叠加步数（0–5，团队共享） */
    enemyResSteps: 0,
  };
}

/** 该回合在无尽中的类型：'normal' | 'boss' | 'hidden'，主流程回合返回 null。 */
export function endlessKindAt(state, round) {
  if (!state || !state.active) return null;
  if (!Number.isInteger(round) || round < state.startRound) return null;
  const pos = (round - state.startRound) % ENDLESS_CYCLE_LENGTH;
  if (pos === ENDLESS_NORMAL_PER_CYCLE) return 'boss';
  if (pos === ENDLESS_NORMAL_PER_CYCLE + 1) return 'hidden';
  return 'normal';
}

/** 无尽普通波的出怪代表回合：最后 9–13 关（按本模式的 bossRound 推，单人短局自动收窄）。 */
export function endlessRepRound(gd, rng) {
  const hi = Math.max(1, (Number.isInteger(gd.bossRound) && gd.bossRound > 1 ? gd.bossRound : 14) - 1);
  const lo = Math.max(1, hi - 4);
  const span = hi - lo + 1;
  const t = rng && typeof rng === 'function' ? rng() : 0.5;
  return lo + Math.min(span - 1, Math.max(0, Math.floor(t * span)));
}

/** 攻血成长倍率：每通过一波（含 Boss / 隐秘核心）×(1+滑块)，每次隐秘核心额外 ×1.1。 */
export function endlessGrowth(state) {
  if (!state) return 1;
  const steps = state.cleared;
  const wave = Math.pow(1 + state.waveGainPct / 100, steps);
  const boss = Math.pow(1 + ENDLESS_BOSS_EXTRA, state.bossKills);
  return wave * boss;
}

/** 双抗倍率：每次隐秘核心 +滑块（防御与法抗同值）。 */
export function endlessDualRes(state) {
  if (!state) return 1;
  return 1 + (state.bossKills * state.bossGainPct) / 100;
}

/** 敌人受到伤害的倍率（1 - 减免）：每通过 10 关 +5%，最多 20%。 */
export function endlessDamageTaken(state) {
  const cut = Math.min(ENDLESS_REDUCTION_MAX,
    Math.floor((state ? state.cleared : 0) / ENDLESS_REDUCTION_EVERY) * ENDLESS_REDUCTION_STEP);
  return 1 - cut;
}

/** Boss 共享血池的成长倍率（与攻血同源，并计入「敌人生命 -10%」的恩赐）。 */
export function endlessPoolMul(state) {
  return endlessGrowth(state) * giftEnemyScale(state).hpMul;
}

/**
 * 本关的敌人倍率：以代表回合的官方倍率为基，叠无尽成长与双抗。
 * kind：'normal'（用 state.repRound）| 'boss' | 'hidden'。
 */
export function endlessScale(gd, state, kind) {
  const rep = kind === 'normal'
    ? (state.repRound ?? endlessRepRound(gd))
    : kind === 'boss'
      ? gd.bossRound
      : (Number.isInteger(gd.hiddenRound) && gd.hiddenRound > 0 ? gd.hiddenRound : gd.bossRound);
  const base = gd.enemyScale(rep) || {};
  const growth = endlessGrowth(state);
  const dual = endlessDualRes(state);
  const gift = giftEnemyScale(state);
  const hp = Number.isFinite(base.hpMul) && base.hpMul > 0 ? base.hpMul : 1;
  const atk = Number.isFinite(base.atkMul) && base.atkMul >= 0 ? base.atkMul : 1;
  return {
    ...base,
    hpMul: Math.max(0.01, hp * growth * gift.hpMul),
    atkMul: Math.max(0, atk * growth),
    defMul: dual * gift.resMul,
    resMul: dual * gift.resMul,
  };
}

/** 通过一关后的状态推进（普通波在结算后调用，Boss 在终结战胜利后调用）。 */
export function advanceEndless(state, kind) {
  if (!state || !state.active) return state;
  state.cleared += 1;
  if (kind === 'normal') state.normals += 1;
  else if (kind === 'hidden') state.bossKills += 1;
  return state;
}

/** 公共视图片段（m.public.endless）；未开启时省略该键。 */
export function endlessView(state) {
  if (!state || !state.active) return null;
  return {
    active: true,
    startRound: state.startRound,
    cleared: state.cleared,
    normals: state.normals,
    bossKills: state.bossKills,
    waveGain: state.waveGainPct,
    bossGain: state.bossGainPct,
    damageCut: Math.round((1 - endlessDamageTaken(state)) * 100),
  };
}
