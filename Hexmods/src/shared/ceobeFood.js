// 蜜饼！食物：独立于原生装备目录及池。
import { CEOBE_ID } from './diy.js';

export const CEOBE_FOOD_CONFIG = Object.freeze({
  chance: 0.15,
  levelThresholds: Object.freeze([0, 5, 15, 30, 50, 75, 105]),
  endlessLevelExp: 45,
  collectionReward: 12,
});

// Stats use additive channels (`atkPct: 0.1` means +10%). Special triggers are not accepted here.
const FOOD_STAT_KEYS = Object.freeze(['atkFlat', 'atkPct', 'atkFinal', 'defFlat', 'defPct', 'hpFlat', 'hpPct', 'resFlat', 'resPct', 'aspd', 'aspdPct', 'batPct', 'hpRegenRatio', 'defIgnorePct', 'resIgnorePct', 'spRecoveryFlat', 'atkPctPerEquip', 'atkPctDuringSkill', 'lowHpDamagePct']);

export const CEOBE_FOOD_REPEAT_CHANCE = 0.02;
export const CEOBE_FOOD_SKILL_ATTACK_GAIN = 0.01;

/** Total XP and level-local progress are independent of the tier's seven-step cap. */
export function ceobeFoodLevel(exp) {
  const total = Number.isSafeInteger(exp) && exp >= 0 ? exp : 0;
  const { levelThresholds, endlessLevelExp } = CEOBE_FOOD_CONFIG;
  const last = levelThresholds[levelThresholds.length - 1];
  if (total >= last) {
    const extra = Math.floor((total - last) / endlessLevelExp);
    return { level: 7 + extra, tier: 7, levelExp: (total - last) % endlessLevelExp,
      nextExp: endlessLevelExp, futureBonus: 0.20, allBonus: (5 + extra) / 10 };
  }
  const index = levelThresholds.findIndex(value => value > total) - 1;
  const level = index + 1;
  return { level, tier: level, levelExp: total - levelThresholds[index],
    nextExp: levelThresholds[index + 1] - levelThresholds[index],
    futureBonus: level >= 6 ? 0.20 : level >= 3 ? 0.10 : 0, allBonus: 0 };
}

export function ceobeFoodTier(piece) {
  return isCeobePiece(piece) ? ceobeFoodLevel(ceobeFoodState(piece.meta).exp).tier : undefined;
}

/** Extra memberships stack with the original bonds; item policies still take precedence. */
export function ceobeFoodBonds(tier) {
  return [...(tier >= 4 ? ['skillfulShip', 'swiftShip'] : []),
    ...(tier >= 5 ? ['indomShip', 'steadShip'] : []),
    ...(tier >= 6 ? ['preciShip', 'arcaneShip'] : [])];
}

export function randomCeobeFood(tier, random) {
  const foods = tier == null ? FOOD_LIST : FOOD_BY_TIER.get(tier);
  return foods?.[Math.min(foods.length - 1, Math.floor(random() * foods.length))] ?? null;
}

export const CEOBE_FOOD_BOX_ID = 'item_hex_ceobe_food_6_snack_box';
export const CEOBE_FOOD_BOX_BONUS = 0.05;

function makeFood(id, tier, name, { stats = {}, special = {}, exp = tier, price = tier, effect, icon }) {
  return Object.freeze({
    id,
    itemId: id,
    trapId: id,
    name,
    desc: `${effect} 装备时销毁，不可进阶。刻俄伯获得 ${exp} 点经验并记录品种；其他干员需有空装备栏，不获得经验。`,
    effect,
    icon,
    tier,
    price,
    exp,
    itemType: 'FOOD',
    benefits: Object.freeze({ stats: Object.freeze(stats), ...special }),
    isHidden: true,
    visible: false,
    mergeable: false,
  });
}

const TIER_ONE = [
  makeFood('item_hex_ceobe_food_1', 1, '精选兽肉罐头', {
    price: 1, exp: 1, icon: '/icons/ceobe-food/rogue_4_relic_legacy_9.png',
    stats: { hpRegenRatio: 0.005 }, effect: '每秒回复 0.5% 最大生命值，可叠加。',
  }),
  makeFood('item_hex_ceobe_food_1_seaweed', 1, '凉拌海草', {
    price: 1, exp: 1, icon: '/icons/ceobe-food/rogue_4_relic_legacy_10.png',
    stats: { aspd: 1 }, effect: '攻击速度 +1，可叠加。',
  }),
  makeFood('item_hex_ceobe_food_1_orange', 1, '橙味风暴', {
    price: 1, exp: 1, icon: '/icons/ceobe-food/rogue_4_relic_legacy_11.png',
    stats: { atkPct: 0.01 }, effect: '攻击力 +1%，可叠加。',
  }),
];
const TIER_TWO = [
  makeFood('item_hex_ceobe_food_2', 2, '咖啡平原糖果', {
    price: 2, exp: 2, icon: '/icons/ceobe-food/rogue_4_relic_legacy_12.png',
    stats: { atkPct: 0.005, aspd: 3 }, effect: '攻击力 +0.5%，攻击速度 +3，可叠加。',
  }),
  makeFood('item_hex_ceobe_food_2_cherry', 2, '尖叫樱桃', {
    price: 2, exp: 2, icon: '/icons/ceobe-food/rogue_4_relic_legacy_13.png',
    stats: { atkPct: 0.04 }, effect: '攻击力 +4%，可叠加。',
  }),
  makeFood('item_hex_ceobe_food_2_fruit', 2, '皮特水果什锦', {
    price: 2, exp: 2, icon: '/icons/ceobe-food/rogue_4_relic_legacy_14.png',
    stats: { atkPct: 0.01, hpPct: 0.01, aspdPct: 0.01, defPct: 0.01, resPct: 0.01 },
    effect: '攻击力、最大生命值、攻击速度、防御力、法术抗性各 +1%，可叠加。',
  }),
];
const TIER_THREE = [
  makeFood('item_hex_ceobe_food_3', 3, '特级馥郁咖啡豆', {
    price: 3, exp: 3, icon: '/icons/ceobe-food/rogue_4_relic_legacy_19.png',
    stats: { hpPct: 0.02, defPct: 0.02, resPct: 0.02 }, special: { ceobeFoodDeployShield: 1 },
    effect: '最大生命值、防御力、法术抗性各 +2%，可叠加。每次部署获得 1 层护盾，此效果不叠加。',
  }),
  makeFood('item_hex_ceobe_food_3_fish', 3, '恐鱼干', {
    price: 3, exp: 3, icon: '/icons/ceobe-food/rogue_4_relic_legacy_63.png',
    stats: { defIgnorePct: 0.005, resIgnorePct: 0.005 },
    effect: '全能穿透 +0.5%，可叠加。很可怕的“食物”。',
  }),
  makeFood('item_hex_ceobe_food_3_soda', 3, '香草沙士汽水', {
    price: 3, exp: 3, icon: '/icons/ceobe-food/rogue_4_relic_legacy_131.png',
    stats: { spRecoveryFlat: 0.3 }, effect: '技力自然回复 +0.3 点/秒，可叠加。',
  }),
];
const TIER_FOUR = [
  makeFood('item_hex_ceobe_food_4', 4, '羽兽肝酱', {
    price: 4, exp: 4, icon: '/icons/ceobe-food/rogue_4_relic_legacy_132.png',
    special: { ceobeFoodRepeatSkill: true },
    effect: `技能正常结束时，有 ${CEOBE_FOOD_REPEAT_CHANCE * 100}% 概率免费再释放一次该技能，再次释放不重复判定。重复食用不提高概率。`,
  }),
  makeFood('item_hex_ceobe_food_4_morgan', 4, '摩根队长佳酿', {
    price: 4, exp: 4, icon: '/icons/ceobe-food/rogue_4_relic_legacy_134.png',
    special: { ceobeFoodSkillAttack: true },
    effect: `技能期间每次攻击后攻击力 +${CEOBE_FOOD_SKILL_ATTACK_GAIN * 100}%，本场战斗内可叠加。重复食用不提高单次加成。`,
  }),
  makeFood('item_hex_ceobe_food_4_water', 4, '生命之水', {
    price: 4, exp: 4, icon: '/icons/ceobe-food/rogue_4_relic_legacy_135.png',
    stats: { aspd: -2, atkPct: 0.05 }, effect: '攻击速度 −2，攻击力 +5%，可叠加。',
  }),
];
const TIER_FIVE = [
  makeFood('item_hex_ceobe_food_5', 5, '皇家利口酒', {
    price: 5, exp: 5, icon: '/icons/ceobe-food/rogue_4_relic_legacy_136.png',
    stats: { atkPctPerEquip: 0.05 }, effect: '每携带一件装备，攻击力 +5%，可叠加。',
  }),
  makeFood('item_hex_ceobe_food_5_siracusa', 5, '叙拉古人的愤怒', {
    price: 5, exp: 5, icon: '/icons/ceobe-food/rogue_4_relic_legacy_148.png',
    stats: { atkPctDuringSkill: 0.10 }, effect: '技能期间攻击力 +10%，可叠加。（别让叙拉古干员看到）',
  }),
  makeFood('item_hex_ceobe_food_5_stir_fry', 5, '炎国小炒', {
    price: 5, exp: 5, icon: '/icons/ceobe-food/rogue_5_relic_explore_3.png',
    special: { ceobeFoodBurn: true }, effect: '造成伤害时，额外施加该次伤害 2% 的灼燃损伤。重复食用不提高比例。',
  }),
];
const TIER_SIX = [
  makeFood('item_hex_ceobe_food_6', 6, '涌动之餐', {
    icon: '/icons/ceobe-food/rogue_2_relic_fight_30.png',
    stats: { hpPct: 0.10, defPct: 0.10, resPct: 0.10 }, special: { ceobeFoodElementImmune: true },
    effect: '免疫元素损伤。最大生命值、防御力、法术抗性各 +10%，属性可叠加。',
  }),
  makeFood('item_hex_ceobe_food_6_cocoa', 6, '热辣可可', {
    icon: '/icons/ceobe-food/rogue_6_relic_fight_14.png',
    stats: { lowHpDamagePct: 0.10, defIgnorePct: 0.01, resIgnorePct: 0.01 },
    effect: '对生命值低于 50% 的敌人造成的伤害 +10%，可叠加；全能穿透 +1%，可叠加。',
  }),
  makeFood(CEOBE_FOOD_BOX_ID, 6, '博士的零食箱', {
    icon: '/icons/ceobe-food/rogue_6_relic_assign_13.png',
    effect: '本干员已获得和之后获得的食物数值效果提升 5%，包括概率与负面数值；不影响经验或免疫。每份零食箱额外提高 5 个百分点。',
  }),
];
const FOOD_BY_TIER = new Map([TIER_ONE, TIER_TWO, TIER_THREE, TIER_FOUR, TIER_FIVE, TIER_SIX].map((foods, i) => [i + 1, foods]));
const FOOD_LIST = [...FOOD_BY_TIER.values()].flat();
export const CEOBE_FOOD_IDS = Object.freeze(FOOD_LIST.map(({ id }) => id));
export const CEOBE_FOODS = Object.freeze(Object.fromEntries(FOOD_LIST.map(food => [food.id, food])));

/** Use the same single draw for both the fixed cover chance and equal-weight same-tier variants. */
export function rollCeobeFood(tier, random) {
  const variants = FOOD_BY_TIER.get(tier);
  if (!variants) return null;
  const roll = random();
  const { chance } = CEOBE_FOOD_CONFIG;
  if (!(roll >= 0 && roll < chance)) return null;
  return variants[Math.min(variants.length - 1, Math.floor(roll * variants.length / chance))];
}

export function ceobeFoodRecord(id) {
  return typeof id === 'string' && Object.hasOwn(CEOBE_FOODS, id) ? CEOBE_FOODS[id] : null;
}

export function isCeobePiece(piece) {
  return piece?.kind === 'chess' && piece.id === CEOBE_ID;
}

/** Food-only slots are separate from ordinary capacity and always empty between equip actions. */
export function ceobeFoodSlotCount(piece) {
  return isCeobePiece(piece) ? 1 : 0;
}

/** `ordinaryUsed` and `ordinaryCap` come from the same slot policy as normal equipment. */
export function canEquipCeobeFood(piece, ordinaryUsed, ordinaryCap) {
  return piece?.kind === 'chess' && (ceobeFoodSlotCount(piece) > 0 || ordinaryUsed < ordinaryCap);
}

export function cleanCeobeFoodStats(stats) {
  if (!stats || typeof stats !== 'object' || Array.isArray(stats)) return null;
  const out = {};
  for (const key of FOOD_STAT_KEYS) {
    if (!Object.hasOwn(stats, key)) continue;
    const value = stats[key];
    if (Number.isFinite(value) && value !== 0) out[key] = value;
  }
  return Object.keys(out).length ? out : null;
}

const foodIds = (ids) => Array.isArray(ids) ? [...new Set(ids.filter(ceobeFoodRecord))] : [];

/** Save battle effects separately from the exclusive XP and tasting log. */
export function recordCeobeFoodEffects(piece, food) {
  if (food.id === CEOBE_FOOD_BOX_ID) {
    const meta = (piece.meta ||= {});
    const boxes = Number.isSafeInteger(meta.ceobeFoodBoxes) && meta.ceobeFoodBoxes > 0 ? meta.ceobeFoodBoxes : 0;
    meta.ceobeFoodBoxes = Math.min(Number.MAX_SAFE_INTEGER, boxes + 1);
  }
  if (Object.keys(food.benefits).some(key => key !== 'stats')) {
    const meta = (piece.meta ||= {});
    const ids = foodIds(meta.ceobeFoodSpecials);
    if (!ids.includes(food.id)) {
      meta.ceobeFoodSpecials = [...ids, food.id];
      const bonus = isCeobePiece(piece) ? ceobeFoodLevel(ceobeFoodState(meta).exp).futureBonus : 0;
      if (bonus) (meta.ceobeFoodSpecialBonuses ||= {})[food.id] = bonus;
    }
  }
}

/** Battle gets scaled stats and unlocked effects, not the whole food history. */
export function ceobeFoodBattleInput(piece) {
  if (piece?.kind !== 'chess') return {};
  const stats = cleanCeobeFoodStats(piece.meta?.ceobeFoodStats);
  const boxes = piece.meta?.ceobeFoodBoxes;
  const boxBonus = Number.isSafeInteger(boxes) && boxes > 0 ? boxes * CEOBE_FOOD_BOX_BONUS : 0;
  const { exp, tasted } = ceobeFoodState(piece.meta);
  const allBonus = isCeobePiece(piece) ? ceobeFoodLevel(exp).allBonus : 0;
  const boost = allBonus ? (1 + boxBonus) * (1 + allBonus) - 1 : boxBonus;
  if (stats && boost) for (const k of Object.keys(stats)) stats[k] *= 1 + boost;
  const input = stats ? { ceobeFoodStats: cleanCeobeFoodStats(stats) } : {};
  if (isCeobePiece(piece) && tasted.length >= CEOBE_FOOD_CONFIG.collectionReward) input.ceobeFoodCollection = true;
  if (boost) input.ceobeFoodBoost = boost;
  const ids = new Set([...foodIds(piece.meta?.ceobeFoodSpecials), ...tasted]);
  for (const id of ids) {
    const { stats: _stats, ...special } = ceobeFoodRecord(id).benefits;
    Object.assign(input, special);
    const bonus = piece.meta?.ceobeFoodSpecialBonuses?.[id];
    if (bonus === 0.10 || bonus === 0.20) {
      for (const key of Object.keys(special)) if (key !== 'ceobeFoodElementImmune') {
        (input.ceobeFoodSpecialBonuses ||= {})[key] = bonus;
      }
    }
  }
  return input;
}

/** Resolve the stat gain at consumption time; scale the delta, never the operator's stat or final multiplier. */
export function ceobeFoodStatGain(food, piece) {
  const stats = cleanCeobeFoodStats(food?.benefits?.stats);
  if (!stats || piece?.kind !== 'chess') return null;
  if (isCeobePiece(piece)) {
    const { futureBonus } = ceobeFoodLevel(ceobeFoodState(piece.meta).exp);
    for (const key of Object.keys(stats)) stats[key] *= 2 * (1 + futureBonus);
  }
  return cleanCeobeFoodStats(stats);
}

export function ceobeFoodState(meta) {
  const state = meta?.ceobeFood;
  return {
    exp: Number.isSafeInteger(state?.exp) && state.exp > 0 ? state.exp : 0,
    tasted: Array.isArray(state?.tasted) ? [...new Set(state.tasted.filter(ceobeFoodRecord))] : [],
  };
}
