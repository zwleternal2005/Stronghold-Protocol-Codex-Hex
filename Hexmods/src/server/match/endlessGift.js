// server/match/endlessGift.js — 无尽恩赐（v0.1.7 beta）：每次击败无尽隐秘核心后，每人 2 选 1 的奖励库。
//
// 用户口径（2026-11-24）：
//   * 每人独立 2 选 1；随机抽 2 个不重复选项，已选过的奖励仍可出现并继续叠加
//     （例外：减血/减抗封顶 50% 后不再出现；场上装备全满时装备类不出现）。
//   * 「伤害的 10% 转化成弱点伤害」按拆两段结算：90% 保持原类型、10% 按目标更痛的物理/法术类型结算，总量不变。
//   * 「再次选择 2 次金色 / 1 次彩色海克斯」在选完恩赐后立即依次打开三选一（不能刷新）。
//
// 敌人减血 / 减抗是全队共享的敌人属性，记在 match.endless 上（取已选层数，团队生效）。

import { createRng, deriveSeed } from '../sim/rng.js';
import { morphBodyId } from './player/morphShop.js';

export const ENDLESS_GIFT_OPTIONS = 2;
/** 敌人生命 / 抗性的最大削减（各 50%）。 */
export const ENDLESS_GIFT_ENEMY_CAP = 5;
/** 每条敌人减益的步长。 */
export const ENDLESS_GIFT_ENEMY_STEP = 0.1;
/** 弱点转化每条 10%（可叠加）。 */
export const ENDLESS_GIFT_WEAKNESS_STEP = 0.1;
/** 全能穿透 / 全属性每条 5% / 10%。 */
export const ENDLESS_GIFT_PIERCE_STEP = 0.05;
export const ENDLESS_GIFT_STATS_STEP = 0.1;

const HEX_GOLD = '金';
const HEX_PRISMATIC = '彩';

/** 个人恩赐状态（懒建立，存在 PlayerState 上）。 */
export function giftState(ps) {
  if (!ps.endlessGift) {
    ps.endlessGift = {
      /** 已获得的恩赐（按获得顺序；顶部记录用） */
      picks: [],
      /** 全能穿透（百分比，0.05 = 5%） */
      pierce: 0,
      /** 全属性提升（百分比） */
      allStats: 0,
      /** 伤害转弱点比例 */
      weakness: 0,
      /** 待打开的海克斯三选一品质队列 */
      pendingHex: [],
    };
  }
  return ps.endlessGift;
}

/** 场上是否还有空装备位（同构体/转职道具这类 canGiveBond 装备不占位）。 */
export function hasEquipRoom(ps) {
  for (const p of ps.board.values()) {
    if (!p || p.kind !== 'chess') continue;
    const cap = ps.gd.equipSlots(p.id);
    const used = (p.items || []).filter((i) => !ps.gd.item(i)?.canGiveBond).length;
    if (used < cap) return true;
  }
  return false;
}

/** 层数最高的已激活盟约（并列按首字母稳定排序）；没有激活盟约时返回 null。 */
export function topActiveBond(ps) {
  const rows = Object.entries(ps.bonds || {})
    .filter(([id, b]) => b && b.active && !(ps.m?.inactiveBonds ?? ps.gd.modeInactiveBonds)?.has?.(id))
    .sort((a, b) => (b[1].layers || 0) - (a[1].layers || 0) || String(a[0]).localeCompare(String(b[0])));
  return rows.length ? rows[0][0] : null;
}

/** 6 阶装备的可用池（非金色、非转职道具、库存可发）。 */
function tier6Pool(match) {
  const ids = match.gd.shopItemsByTier?.[6] || [];
  return [...new Set(ids)].filter((id) => {
    const rec = match.gd.item(id);
    return rec && rec.itemType === 'EQUIP' && !rec.isGolden && !rec.giveBondId && match.itemPool.canGain(id);
  });
}

/** 某盟约的转职道具（giveBondId === bondId 的基础装备，优先高阶）。 */
function bondItemOf(match, bondId) {
  const tiers = Object.keys(match.gd.shopItemsByTier || {}).sort((a, b) => Number(b) - Number(a));
  for (const t of tiers) {
    const id = (match.gd.shopItemsByTier[t] || []).find((x) => {
      const rec = match.gd.item(x);
      return rec && rec.giveBondId === bondId && !rec.isGolden;
    });
    if (id) return id;
  }
  return null;
}

function addItem(match, ps, id) {
  return !!id && match.gd.item(id) && ps.acquireItem(id, { source: 'endless-gift' });
}

function healFunds(ps, n) {
  ps.addFunds(n, { reason: 'endless-gift' });
  ps.dirty();
}

/** 奖励库。available(match, ps) 决定该条是否进入抽取池；apply 返回是否成功。 */
export const ENDLESS_GIFTS = Object.freeze([
  {
    id: 'lucky8',
    name: '幸运眷顾',
    desc: '获得 8 次幸运刷新。',
    apply: (match, ps) => {
      ps.shop.lucky = Math.max(0, Math.trunc(Number(ps.shop.lucky) || 0)) + 8;
      ps.dirty();
      return true;
    },
  },
  {
    id: 'pierce',
    name: '破甲之心',
    desc: '所有干员获得 5% 全能穿透、10% 全属性提升。',
    apply: (match, ps) => {
      const s = giftState(ps);
      s.pierce += ENDLESS_GIFT_PIERCE_STEP;
      s.allStats += ENDLESS_GIFT_STATS_STEP;
      ps.recompute();
      return true;
    },
  },
  {
    id: 'funds20',
    name: '意外之财',
    desc: '获得 20 资金。',
    apply: (match, ps) => { healFunds(ps, 20); return true; },
  },
  {
    id: 'hexGold2',
    name: '金色回响',
    desc: '立即再选择 2 次金色海克斯。',
    apply: (match, ps) => {
      const s = giftState(ps);
      s.pendingHex.push(HEX_GOLD, HEX_GOLD);
      return true;
    },
  },
  {
    id: 'hexPrismatic1',
    name: '棱彩回响',
    desc: '立即再选择 1 次彩色海克斯。',
    apply: (match, ps) => {
      giftState(ps).pendingHex.push(HEX_PRISMATIC);
      return true;
    },
  },
  {
    id: 'bondLayers150',
    name: '盟约共鸣',
    desc: '已经激活层数最多的盟约获得 150 层。',
    available: (match, ps) => !!topActiveBond(ps),
    apply: (match, ps) => {
      const bondId = topActiveBond(ps);
      if (!bondId) return false;
      ps.addLayers(bondId, 150, { requireActive: false, reason: 'endless-gift' });
      ps.recompute();
      return true;
    },
  },
  {
    id: 'weakness10',
    name: '洞悉弱点',
    desc: '干员造成伤害的 10% 转化为弱点伤害。',
    apply: (match, ps) => {
      giftState(ps).weakness += ENDLESS_GIFT_WEAKNESS_STEP;
      return true;
    },
  },
  {
    id: 'equip6x3',
    name: '神机天降',
    desc: '获得随机 3 件 6 阶装备。',
    available: (match, ps) => hasEquipRoom(ps) && tier6Pool(match).length > 0,
    apply: (match, ps) => {
      const rng = createRng(deriveSeed(match.seed, `gift:equip:${match.round}:${ps.seat}`));
      const pool = rng.shuffle(tier6Pool(match)).slice(0, 3);
      let n = 0;
      for (const id of pool) if (addItem(match, ps, id)) n++;
      ps.recompute();
      return n > 0;
    },
  },
  {
    id: 'morphAndBond',
    name: '同构转职',
    desc: '获得 3 个变形同构体和 2 个已激活最高层数盟约的转职道具。',
    available: (match, ps) => hasEquipRoom(ps),
    apply: (match, ps) => {
      let n = 0;
      const bodyId = morphBodyId(ps.gd);
      if (bodyId) for (let i = 0; i < 3; i++) if (addItem(match, ps, bodyId)) n++;
      const bondId = topActiveBond(ps);
      const bondItem = bondId ? bondItemOf(match, bondId) : null;
      if (bondItem) for (let i = 0; i < 2; i++) if (addItem(match, ps, bondItem)) n++;
      else {
        // 没有激活盟约：补足为 2 件随机 6 阶装备（仍与该条「装备」性质一致）
        const rng = createRng(deriveSeed(match.seed, `gift:morph:${match.round}:${ps.seat}`));
        for (const id of rng.shuffle(tier6Pool(match)).slice(0, 2)) if (addItem(match, ps, id)) n++;
      }
      ps.recompute();
      return n > 0;
    },
  },
  {
    id: 'enemyHpDown',
    name: '虚弱之敌',
    desc: '敌人的生命值 -10%（最多不超过 50%）。',
    available: (match) => (match.endless?.enemyHpSteps || 0) < ENDLESS_GIFT_ENEMY_CAP,
    apply: (match) => {
      if (!match.endless) return false;
      if ((match.endless.enemyHpSteps || 0) >= ENDLESS_GIFT_ENEMY_CAP) return false;
      match.endless.enemyHpSteps = (match.endless.enemyHpSteps || 0) + 1;
      return true;
    },
  },
  {
    id: 'enemyResDown',
    name: '破防之敌',
    desc: '敌人的抗性 -10%（最多不超过 50%）。',
    available: (match) => (match.endless?.enemyResSteps || 0) < ENDLESS_GIFT_ENEMY_CAP,
    apply: (match) => {
      if (!match.endless) return false;
      if ((match.endless.enemyResSteps || 0) >= ENDLESS_GIFT_ENEMY_CAP) return false;
      match.endless.enemyResSteps = (match.endless.enemyResSteps || 0) + 1;
      return true;
    },
  },
]);

const BY_ID = new Map(ENDLESS_GIFTS.map((g) => [g.id, g]));

/** 抽取 2 个不重复的可用奖励。rng 由调用方给出（可复现）。 */
export function rollEndlessGifts(match, ps, rng) {
  const pool = ENDLESS_GIFTS.filter((g) => (typeof g.available !== 'function' || g.available(match, ps)));
  const picked = rng.shuffle(pool.slice()).slice(0, Math.min(ENDLESS_GIFT_OPTIONS, pool.length));
  return picked.map((g) => ({ ...g, giftId: g.id, id: g.id, name: g.name, desc: g.desc }));
}

/** 应用一项恩赐并写入个人记录。 */
export function applyEndlessGift(match, ps, giftId) {
  const def = BY_ID.get(giftId);
  if (!def) return { ok: false, reason: 'unknown-gift' };
  if (typeof def.available === 'function' && !def.available(match, ps)) return { ok: false, reason: 'unavailable' };
  let ok = false;
  try { ok = def.apply(match, ps) !== false; } catch { ok = false; }
  if (!ok) return { ok: false, reason: 'apply-failed' };
  const s = giftState(ps);
  s.picks.push({ id: def.id, name: def.name, round: match.round });
  ps.dirty();
  return { ok: true, def };
}

/** 顶部记录用的摘要（个人）。 */
export function giftLogView(ps) {
  const s = ps.endlessGift;
  if (!s) return [];
  return s.picks.map((p) => ({ id: p.id, name: p.name, round: p.round }));
}

/** 战斗内个人加成的快照（battleInput → sim 的 endlessGift 字段）。 */
export function giftBattleMods(ps) {
  const s = ps.endlessGift;
  if (!s || !(s.pierce || s.allStats || s.weakness)) return null;
  return {
    pierce: Number(s.pierce) || 0,
    allStats: Number(s.allStats) || 0,
    weakness: Number(s.weakness) || 0,
  };
}

/** 敌人减血 / 减抗的团队倍率（叠到无尽 scale 上）：每层 -10%，最多 5 层到 -50%。 */
export function giftEnemyScale(endless) {
  if (!endless) return { hpMul: 1, resMul: 1 };
  const hpSteps = Math.min(ENDLESS_GIFT_ENEMY_CAP, Math.max(0, endless.enemyHpSteps || 0));
  const resSteps = Math.min(ENDLESS_GIFT_ENEMY_CAP, Math.max(0, endless.enemyResSteps || 0));
  return {
    hpMul: Math.max(0.5, 1 - ENDLESS_GIFT_ENEMY_STEP * hpSteps),
    resMul: Math.max(0.5, 1 - ENDLESS_GIFT_ENEMY_STEP * resSteps),
  };
}
