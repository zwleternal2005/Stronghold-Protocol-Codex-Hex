// Global room settings shared by the lobby, Match and BattleSpec.

export const GLOBAL_SETTINGS_DEFAULTS = Object.freeze({
  difficultyMercy: true,
  enemyHpBonus: 0,
  enemyAtkBonus: 0,
  allyHpBonus: 0,
  allyAtkBonus: 0,
  infiniteFunds: false,
  /** 破解版：游戏内无限资金（资金始终为 99） */
  infiniteCost: false,
  classicAutoChess: false,
  targetedDraft: false,
  bondLayerUncap: true,
  operatorLayerCapScale: 0,
  /** 无尽模式（beta）：主波次结束后进入无限终局 */
  endlessEnabled: false,
  /** 每通过一波无尽（含 Boss / 隐秘核心），下一波怪物生命 / 攻击提高的百分比（5–20，默认 5） */
  endlessWaveGain: 5,
  /** 每次击败无尽隐秘核心后，怪物防御 / 法抗提高的百分比（5–20，默认 5） */
  endlessBossGain: 5,
  /**
   * 全解锁模式（v0.1.8，无尽设置面板）：本局不抽签禁用盟约、不出现在「禁用的盟约组」选择、多人房间不显示禁用盟约，
   * 全部干员与全部盟约都在牌库里。与 `endlessEnabled` 独立——开启即对本局生效。
   */
  endlessUnlockAll: false,
  hexEnabled: true,
  hexRounds: Object.freeze([1, 5, 9]),
  hexCustomEnabled: false,
  hexRarityWeights: Object.freeze({ silver: 25, gold: 55, prismatic: 20 }),
  hexSelectionSeconds: 15,
});

export const OPERATOR_LAYER_CAP_SCALES = Object.freeze([-2, -1, 0, 1, 2, 3]);

/** 无尽难度滑块：5%–20%，整数步进 1% */
export const ENDLESS_GAIN_MIN = 5;
export const ENDLESS_GAIN_MAX = 20;
export const ENDLESS_GAIN_DEFAULT = 5;

/**
 * 定向甄选（房间全局设置 `targetedDraft`，默认关）的判定表。
 *
 * 每次刷新（`rollShop`：手动刷新与回合开始各算一次）整体掷**一次**骰子，落在哪一段就整店定向：
 *   0 ~ 0.15      场上已激活的**最多**盟约（层数最高）的干员
 *   0.15 ~ 0.20   已激活的**第二多**盟约（层数第二高）的干员
 *   0.20 ~ 0.21   场上**已上场**（部署在棋盘上）的干员——同名副本，便于升星
 *   0.21 ~ 1      普通刷新，与没开这个开关时完全一致
 * 定向抽卡遵守调度中心等级与共享池剩余副本；抽不到（该盟约售罄 / 层级不符 / 没有第二个盟约也没有已上场干员）
 * 的格子保留原本的普通结果。冻结保留下来的格子不参与替换。
 */
export const TARGETED_DRAFT_CHANCES = Object.freeze({ topBond: 0.15, secondBond: 0.05, deployed: 0.01 });


export function operatorLayerCap(base, scale = 0) {
  const n = Number(base);
  if (!(n > 0)) return Infinity;
  if (scale === 3) return Infinity;
  const factor = 1 + (Number.isInteger(scale) ? scale * 0.5 : 0);
  return Math.max(0, Math.floor(n * factor));
}

export const GLOBAL_SETTINGS_KEYS = Object.freeze(Object.keys(GLOBAL_SETTINGS_DEFAULTS));

const isPlain = (value) => !!value && typeof value === 'object' && !Array.isArray(value)
  && Object.getPrototypeOf(value) === Object.prototype;
const isBonus = (value) => Number.isInteger(value) && value >= 0 && value <= 10;

/**
 * Normalize a complete or partial settings object into a frozen, JSON-safe snapshot.
 * Throws RangeError/TypeError when a caller crosses the protocol boundary with bad data.
 */
export function normalizeGlobalSettings(input = {}, { partial = false } = {}) {
  if (!isPlain(input)) throw new TypeError('global settings must be a plain object');
  for (const key of Object.keys(input)) {
    if (!GLOBAL_SETTINGS_KEYS.includes(key)) throw new RangeError(`unknown global setting ${key}`);
  }
  const out = partial ? {} : { ...GLOBAL_SETTINGS_DEFAULTS };
  for (const key of Object.keys(input)) out[key] = input[key];
  if (!partial || Object.hasOwn(out, 'difficultyMercy')) {
    if (typeof out.difficultyMercy !== 'boolean') throw new TypeError('difficultyMercy must be boolean');
  }
  for (const key of ['enemyHpBonus', 'enemyAtkBonus', 'allyHpBonus', 'allyAtkBonus']) {
    if ((!partial || Object.hasOwn(out, key)) && !isBonus(out[key])) throw new RangeError(`${key} must be an integer from 0 to 10`);
  }
  for (const key of ['infiniteFunds', 'infiniteCost', 'classicAutoChess', 'targetedDraft', 'bondLayerUncap', 'hexEnabled', 'hexCustomEnabled', 'endlessEnabled', 'endlessUnlockAll']) {
    if ((!partial || Object.hasOwn(out, key)) && typeof out[key] !== 'boolean') throw new TypeError(`${key} must be boolean`);
  }
  for (const key of ['endlessWaveGain', 'endlessBossGain']) {
    if ((!partial || Object.hasOwn(out, key))
      && (!Number.isInteger(out[key]) || out[key] < ENDLESS_GAIN_MIN || out[key] > ENDLESS_GAIN_MAX)) {
      throw new RangeError(`${key} must be an integer from ${ENDLESS_GAIN_MIN} to ${ENDLESS_GAIN_MAX}`);
    }
  }
  if ((!partial || Object.hasOwn(out, 'operatorLayerCapScale')) && !OPERATOR_LAYER_CAP_SCALES.includes(out.operatorLayerCapScale)) {
    throw new RangeError('operatorLayerCapScale must be one of -2,-1,0,1,2,3');
  }
  if (!partial || Object.hasOwn(out, 'hexRounds')) {
    const rounds = out.hexRounds;
    if (!Array.isArray(rounds) || Array.from(rounds).some((n) => !Number.isInteger(n) || n < 1 || n > 14)
      || new Set(rounds).size !== rounds.length) throw new RangeError('hexRounds must contain unique integers from 1 to 14');
    out.hexRounds = Object.freeze([...rounds].sort((a, b) => a - b));
  }
  if (!partial || Object.hasOwn(out, 'hexRarityWeights')) {
    const weights = out.hexRarityWeights;
    const keys = ['silver', 'gold', 'prismatic'];
    if (!isPlain(weights) || Object.keys(weights).length !== keys.length
      || keys.some((key) => !Object.hasOwn(weights, key) || !Number.isInteger(weights[key]) || weights[key] < 0 || weights[key] > 100)
      || keys.reduce((sum, key) => sum + weights[key], 0) !== 100) {
      throw new RangeError('hexRarityWeights must contain silver, gold and prismatic integers totaling 100');
    }
    out.hexRarityWeights = Object.freeze({ silver: weights.silver, gold: weights.gold, prismatic: weights.prismatic });
  }
  if ((!partial || Object.hasOwn(out, 'hexSelectionSeconds'))
    && (!Number.isInteger(out.hexSelectionSeconds) || out.hexSelectionSeconds < 1 || out.hexSelectionSeconds > 60)) {
    throw new RangeError('hexSelectionSeconds must be an integer from 1 to 60');
  }
  return Object.freeze(out);
}

/** Strict structural check for the room.setGlobalSettings patch. */
export function isGlobalSettingsPatch(value) {
  if (!isPlain(value) || Object.keys(value).length === 0) return false;
  try {
    normalizeGlobalSettings(value, { partial: true });
    return true;
  } catch {
    return false;
  }
}

export function enemyGlobalScale(settings) {
  const s = normalizeGlobalSettings(settings);
  const mercy = s.difficultyMercy ? 0.7 : 1;
  return Object.freeze({
    hpMul: mercy * (1 + s.enemyHpBonus / 10),
    atkMul: mercy * (1 + s.enemyAtkBonus / 10),
  });
}

export function allyGlobalScale(settings) {
  const s = normalizeGlobalSettings(settings);
  return Object.freeze({
    hpMul: 1 + s.allyHpBonus / 10,
    atkMul: 1 + s.allyAtkBonus / 10,
  });
}

/** Apply the authoritative ally/enemy scales to a Battle option snapshot. */
export function applyGlobalBattleScales(options, settings) {
  const s = normalizeGlobalSettings(settings);
  const enemy = enemyGlobalScale(s);
  const ally = allyGlobalScale(settings);
  const mul = (value, factor, fallback = 1) => (Number.isFinite(value) ? value : fallback) * factor;
  const players = Array.isArray(options?.players) ? options.players.map((player) => ({
    ...player,
    units: Array.isArray(player?.units) ? player.units.map((unit) => ({
      ...unit,
      mods: { ...(unit.mods || {}), hpMul: mul(unit.mods?.hpMul, ally.hpMul), atkMul: mul(unit.mods?.atkMul, ally.atkMul) },
    })) : player?.units,
  })) : options?.players;
  const spawns = Array.isArray(options?.spawns) ? options.spawns.map((spawn) => ({
    ...spawn,
    mods: { ...(spawn.mods || {}), hpMul: mul(spawn.mods?.hpMul, enemy.hpMul), atkMul: mul(spawn.mods?.atkMul, enemy.atkMul) },
  })) : options?.spawns;
  const current = options?.flags?.enemyScale;
  const enemyScale = {
    ...(current && typeof current === 'object' ? current : {}),
    hpMul: mul(current?.hpMul, enemy.hpMul),
    atkMul: mul(current?.atkMul, enemy.atkMul),
  };
  return { ...options, players, spawns, flags: {
    ...(options?.flags || {}),
    enemyScale,
    bondLayerUncap: s.bondLayerUncap === true,
    operatorLayerCapScale: s.operatorLayerCapScale,
  } };
}
