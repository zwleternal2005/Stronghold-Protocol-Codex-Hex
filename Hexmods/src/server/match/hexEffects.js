import { CEOBE_DELIVERY_CARD, HEX_CATALOG, hexBondCardBlocked, LONE_WOLF_CARD, LONE_WOLF_CHAR, LONE_WOLF_DAMAGE, LONE_WOLF_LAYERS, YAN_SEASONS_REWARDS, YAN_SEASONS_SPRING_MULTIPLIER } from '../../shared/hexCatalog.js';
import { PHASE } from '../../shared/constants.js';
import { ceobeFoodState, ceobeFoodTier, isCeobePiece, randomCeobeFood } from '../../shared/ceobeFood.js';
import { createRng, deriveSeed } from '../sim/rng.js';
import { parseKey } from './board.js';
import { pieceBonds, WUXIANG_EXCLUDED_BOND, subBondIdsOf } from './bondsMeta.js';
import { morphBodyId } from './player/morphShop.js';
import {
  LATERANO_TWINS_ANGEL_ID, LATERANO_TWINS_ANGEL_ELITE_ID, LATERANO_TWINS_BOND, LATERANO_TWINS_CARD,
  LATERANO_TWINS_ELITE_AMMO, LATERANO_TWINS_LEMUEN_CHAR, LATERANO_TWINS_LUCKY_AMMO, LATERANO_TWINS_UNLOCK_AMMO, LATERANO_TWINS_VERSION,
  CEOBE_BOND, CEOBE_CARD, CEOBE_ID,
  YAN_SEASONS_BOND, YAN_SEASONS_CARD, YAN_SEASONS_CHONGYUE_ID, YAN_SEASONS_WANG_BAND,
} from '../../shared/diy.js';

const cards = HEX_CATALOG.map((card, i) => ({ ...card, id: `hex_${i}` }));
const byName = new Map(cards.map(card => [card.name, card]));
const rewards = {
  '可露希尔的资金夹': [8, 1], '产能不足喵': [10, 1],
  '真的产能不足喵': [15, 2], '真的真的产能不足喵': [20, 4],
};
const health = { '苟住': 6, '真得苟住': 11, '血多不疼': 30 }; // 2026-11-25：血多不疼 20 → 30
const repeatable = new Set(['产能不足喵', '真的产能不足喵', '真的真的产能不足喵']);

// ── v0.1.3 ────────────────────────────────────────────────────────────────
// 花到上头两档：每休整期开始发放的 [资金, 免费刷新, 寻呼模块]
// 2026-11-25 削弱：金色奖励减半（资金按用户确认取整为 3），两档均不再发放寻呼模块。
const PURSE = { '花到上头': [3, 1, 0], '花到上头++': [8, 2, 0] };
const PAGER_ITEM = 'chess_item_4_01_e_a'; // 寻呼模块（items.json, tier 4）
// 引火成书 / 重锤回响 的赠与盟约
const GIFT_BOND = { '引火成书': 'yanShip', '重锤回响': 'victoriaShip' };
// 魔王冠冕：总加成 = 50% + 3%×完美 − 2%×非完美，下限 15%，无上限。
const CROWN_BASE = 50;
const CROWN_GAIN = 3;
const CROWN_LOSS = 2;
const CROWN_MIN = 15;

function hexOwned(ps, name) {
  return (ps.hexPicks || []).some(p => p.name === name);
}

const DEEP_SEA_STATS = ['hp', 'atk', 'def', 'res'];
const deepSeaNumber = v => typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, v)) : 0;

export function hexDeepSeaState(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return { ...(value.egir === true ? { egir: true } : {}),
    stats: Object.fromEntries(DEEP_SEA_STATS.map(k => [k, deepSeaNumber(value.stats?.[k])])) };
}

export function addHexDeepSea(piece, value) {
  const gain = hexDeepSeaState(value);
  if (!gain || piece?.kind !== 'chess') return false;
  const before = hexDeepSeaState(piece.meta?.hexDeepSea);
  const stats = Object.fromEntries(DEEP_SEA_STATS.map(k => [k, deepSeaNumber((before?.stats[k] || 0) + gain.stats[k])]));
  if (!gain.egir && !DEEP_SEA_STATS.some(k => gain.stats[k] > 0)) return false;
  (piece.meta ||= {}).hexDeepSea = { ...(before?.egir || gain.egir ? { egir: true } : {}), stats };
  return true;
}

/** 魔王冠冕当前总加成（百分点）；未持有返回 0。下限 15%。 */
export function hexCrownPct(ps) {
  const crown = ps.hexEffectState?.crown;
  if (!crown) return 0;
  return Math.max(CROWN_MIN, Number(crown.pct) || CROWN_BASE);
}

/** 每场自己的普通战斗结算后调用一次：完美 +3%，非完美 −2%，不低于 15%。 */
export function settleHexCrown(ps, perfect) {
  if (!hexOwned(ps, '魔王冠冕')) return null;
  const crown = (state(ps).crown ||= { pct: CROWN_BASE });
  const before = Math.max(CROWN_MIN, Number(crown.pct) || CROWN_BASE);
  const after = Math.max(CROWN_MIN, before + (perfect ? CROWN_GAIN : -CROWN_LOSS));
  crown.pct = after;
  ps.dirty();
  return { before, after, perfect };
}

/** 当前生效的「出售不给钱」档位名，null 表示不限制。 */
export function hexPurse(ps) {
  if (hexOwned(ps, '花到上头++')) return '花到上头++';
  if (hexOwned(ps, '花到上头')) return '花到上头';
  return null;
}

/** 出售干员是否被「花到上头」拦掉资金。 */
export function hexBlocksSellFunds(ps) {
  return hexPurse(ps) !== null;
}

/** 每休整期开始发放一次；同一回合重复调用只发一次。 */
function grantPurse(match, ps, s) {
  const name = hexPurse(ps);
  if (!name) return null;
  const purse = (s.purse ||= { lastRound: 0 });
  if (purse.lastRound === match.round) return null;
  const [funds, refreshes, pagers] = PURSE[name];
  ps.addFunds(funds, { reason: 'hex' });
  ps.shop.freeRefreshes += refreshes;
  let pagersGiven = 0;
  for (let i = 0; i < pagers; i++) if (ps.acquireItem(PAGER_ITEM, { source: 'hex' })) pagersGiven++;
  purse.lastRound = match.round;
  ps.dirty();
  return { name, funds, refreshes, pagers: pagersGiven };
}

/** 赠两名不同干员（按盟约筛选，不超过调度中心等级）。 */
function grantDistinctBondOperators(match, ps, bondId, count) {
  const granted = [], seen = new Set();
  for (let i = 0; i < count; i++) {
    const id = match.pool.roll(match.rngShop, {
      maxTier: ps.shop.level,
      filter: (cid) => {
        const rec = ps.gd.chess(cid);
        return !!rec && !!rec.bonds?.includes(bondId) && !match.chessExcluded(rec) && !seen.has(rec.name);
      },
      extra: ps.diyStockEntries(),
    });
    if (!id) break;
    const rec = ps.gd.chess(id);
    seen.add(rec.name);
    if (!ps.acquireChess(id, { source: 'hex' })) break;
    granted.push(rec.name);
  }
  return { granted, missing: Math.max(0, count - granted.length) };
}

/**
 * 多国外交政策（v0.2.1）：立即获得 2 名「主盟约互不相同」的干员，品阶不超过调度中心等级。
 * 口径按用户确认：两名干员各自身上挂着的主盟约集合不相交（只算 isCore 盟约，副盟约不参与去重）。
 */
function grantDiplomacyOperators(match, ps) {
  const granted = [];
  const used = new Set();
  const coreOf = (id) => (ps.gd.chess(id)?.bonds || []).filter(b => ps.gd.bond(b)?.isCore === true);
  const opts = {
    maxTier: ps.shop.level,
    extra: ps.diyStockEntries(),
    filter: (id) => {
      const rec = ps.gd.chess(id);
      return !!rec && Number.isInteger(rec.tier) && rec.tier <= ps.shop.level
        && coreOf(id).length > 0 && !match.chessExcluded(rec);
    },
  };
  const eligible = match.pool._eligible(opts).map(([id]) => id);
  const disjoint = (a, b) => {
    const A = coreOf(a);
    return A.length > 0 && A.every(bond => !coreOf(b).includes(bond));
  };
  for (let i = 0; i < 2; i++) {
    const id = match.pool.roll(match.rngShop, { ...opts, filter: (cid) => {
      if (!opts.filter(cid)) return false;
      const cores = coreOf(cid);
      if (!cores.every(b => !used.has(b))) return false;
      // 第一张必须留得下第二张：场上还得存在一个跟它主盟约不相交的候选
      return i > 0 || eligible.some(other => other !== cid && disjoint(cid, other));
    } });
    if (!id || !ps.acquireChess(id, { source: 'hex' })) break;
    for (const b of coreOf(id)) used.add(b);
    granted.push(ps.gd.chess(id).name);
  }
  return { status: granted.length === 2 ? 'applied' : 'partial', granted,
    ...(granted.length < 2 ? { reason: 'no-eligible-chess' } : {}) };
}

/**
 * 多国外交政策：每首次激活一个主盟约 → 1 个变形同构体 + 1 件该盟约的转职装备。
 * 由 PlayerState._reportActiveBonds 在 onActiveBonds 派发后调用（见 round.js）。
 * 每个盟约每局只发一次：状态在 hexEffectState.diplomacy.done 里。
 */
export function onHexBondsActivated(match, ps, activated) {
  if (!hexOwned(ps, '多国外交政策') || !Array.isArray(activated) || !activated.length) return null;
  const cores = activated.filter(id => ps.gd.bond(id)?.isCore === true);
  if (!cores.length) return null;
  const s = state(ps);
  const dip = (s.diplomacy ||= { done: {} });
  const granted = [];
  const items = ps.gd?.raw?.items || {};
  for (const bondId of cores) {
    if (dip.done[bondId]) continue;
    dip.done[bondId] = true;
    // 该盟约的转职装备：给盟约但本身不是变形同构体的普通装备（与转职商店同一口径）
    const equipId = Object.keys(items).find((id) => {
      const rec = items[id];
      return rec && rec.itemType === 'EQUIP' && !rec.isGolden
        && rec.giveBondId === bondId && !rec.canGiveBond;
    }) || null;
    const ids = [];
    const bodyId = morphBodyId(ps.gd);
    if (bodyId) ids.push(bodyId);
    if (equipId) ids.push(equipId);
    if (!ids.length) continue;
    granted.push({ bondId, ...grantHexItems(ps, ids) });
  }
  if (!granted.length) return null;
  ps.dirty();
  return { name: '多国外交政策', status: 'applied', granted };
}

/**
 * 小队增援（0.2.0 用户口径）：按盟约取 `tiers` 各阶各一张，不再钉死具体干员。
 * 「如果没有对应阶数则可以获得重复」——某一阶在本局数据里根本没有该盟约的干员时，改为重复本卡
 * 已经发出的那一张；该阶有干员但库存耗尽，仍按老规矩记一笔缺失（不透支、不偷换阶位）。
 * 库存口径与原固定小队一致：干员已离池（chessExcluded）时走直接赠与，否则要求池里还有余量。
 */
function grantSquadTiers(match, ps, bondId, tiers, banned) {
  const granted = [], missing = [];
  const excludedOf = (id) => match.chessExcluded(ps.gd.chess(id));
  const inStock = (id) => !excludedOf(id) && (() => {
    const pool = ps.poolOf(ps.gd.baseIdOf(id));
    return !pool.has(id) || pool.left(id) > 0;
  })();
  const candidates = (tier) => ps.gd.visibleChess.filter((id) => {
    const rec = ps.gd.chess(id);
    return !!rec && !rec.isDiy && !rec.isHidden && Number.isInteger(rec.tier)
      && Array.isArray(rec.bonds) && rec.bonds.includes(bondId)
      && (tier == null || rec.tier === tier);
  });
  const draw = (list) => (list.length ? list[match.rngShop.int(list.length)] : null);
  const give = (id) => {
    if (!id) return false;
    if (!ps.acquireChess(id, { source: 'hex', ignoreBan: banned, fromPool: !excludedOf(id) })) return false;
    granted.push(ps.gd.chess(id).name);
    return true;
  };
  const given = [];
  for (const tier of tiers) {
    const ofTier = candidates(tier);
    if (!ofTier.length) {
      // 该阶没有可用的盟约干员：按用户口径「获得重复」——再发一张本卡已经发出的干员。
      const repeat = draw(given.filter(inStock));
      if (give(repeat)) { given.push(repeat); continue; }
      missing.push(`${tier}阶`);
      continue;
    }
    const exact = draw(ofTier.filter(inStock));
    if (give(exact)) { given.push(exact); continue; }
    missing.push(`${tier}阶`);
  }
  return { granted, missing };
}

function state(ps) {
  return ps.hexEffectState ||= {};
}

const LONE_WOLF_ALTER_CHAR = 'char_1038_whitw2';
const SIRACUSA_BOND = 'siracusaShip';

function isRegularLappland(gd, id) {
  const rec = gd.chess(id);
  return rec?.charId === LONE_WOLF_CHAR && !rec.isDiy;
}

function loneWolfEliteIds(gd) {
  const golden = charId => {
    const base = gd.visibleChess.find(id => gd.chess(id)?.charId === charId);
    const id = base && gd.goldenIdOf(base);
    return id && gd.isGolden(id) && gd.chess(id)?.charId === charId ? id : null;
  };
  return { regular: golden(LONE_WOLF_CHAR), alter: golden(LONE_WOLF_ALTER_CHAR) };
}

export function hexLoneWolfAvailable(gd) {
  const { regular, alter } = loneWolfEliteIds(gd);
  return !!(regular && alter);
}

export function creditLoneWolfDamage(ps, battlePlayer) {
  const wolf = ps.hexEffectState?.loneWolf;
  const input = battlePlayer?.input;
  if (!wolf || wolf.transformed || wolf.lastCombatRound === ps.m.round || !input?.hexPicks?.includes(LONE_WOLF_CARD)) return;
  wolf.lastCombatRound = ps.m.round;
  const lapplands = new Map();
  for (const u of [...(input.units || []), ...(input.bench || [])]) {
    if (u.kind === 'chess' && Number.isInteger(u.uid) && !u.standIn && !u.diy && isRegularLappland(ps.gd, u.chessId)) {
      lapplands.set(u.uid, u.chessId);
    }
  }
  for (const u of battlePlayer.units || []) {
    if (u.kind !== 'op' || !lapplands.has(u.uid) || lapplands.get(u.uid) !== u.defId) continue;
    const damage = u.stats?.dmg;
    if (Number.isFinite(damage) && damage > 0) wolf.damage += damage;
  }
}

export function updateHexLoneWolf(ps) {
  const wolf = ps.hexEffectState?.loneWolf;
  if (!wolf || wolf.transformed || !ps.alive) return;
  if (ps.bonds[SIRACUSA_BOND]?.active && (ps.layers[SIRACUSA_BOND] || 0) >= LONE_WOLF_LAYERS) {
    wolf.layersReached = true;
  }
  if (!wolf.layersReached || wolf.damage < LONE_WOLF_DAMAGE || [PHASE.COMBAT, PHASE.UNITE].includes(ps.m.phase)) return;
  const isEligible = p => p?.kind === 'chess' && p.id === wolf.regularId;
  const gift = ps.find(wolf.uid)?.piece;
  const target = isEligible(gift) ? gift : ps.allChess().find(isEligible);
  if (!target) return;
  wolf.transformed = true;
  ps.returnCopies(target);
  ps.removeTokensOf(target.uid);
  target.id = wolf.alterId;
  const loc = ps.find(target.uid);
  if (loc?.area === 'board') {
    const [r, c] = parseKey(loc.key);
    if (ps._legal(target, r, c)) ps.grantTokensFor(target);
    else {
      ps._detach(loc);
      ps.stow(target);
    }
  }
  ps.recompute();
}

const YAN_BOND = 'yanShip';
const YAN_SEASONS_MEMBERS = new Set(YAN_SEASONS_REWARDS.map(([, name]) => name).concat('重岳'));

export function hexYanSeasonsBlocked(ps, name) {
  return name === YAN_SEASONS_CARD && ps.bandId === YAN_SEASONS_WANG_BAND;
}

export function hexYanSeasonsState(ps) {
  if (hexYanSeasonsBlocked(ps, YAN_SEASONS_CARD) || !hexOwned(ps, YAN_SEASONS_CARD)) return null;
  return state(ps).yanSeasons ||= { kills: 0, granted: false, lastPrepStart: 0, lastPrepEnd: 0 };
}

// Count only deployed operators and their actual Yan membership. Harmony and other virtual count bonuses do not enter.
function yanSeasonsFormation(ps) {
  const yanNames = new Set();
  const members = new Set();
  let yanPieces = 0;
  for (const piece of ps.board.values()) {
    if (piece?.kind !== 'chess') continue;
    const name = ps.gd.chess(piece.id)?.name;
    if (!name) continue;
    if (YAN_SEASONS_MEMBERS.has(name) && (name !== '重岳' || piece.id === YAN_SEASONS_CHONGYUE_ID)) members.add(name);
    if (pieceBonds(ps.gd, piece, ps.m?.rules).includes(YAN_BOND)) {
      yanNames.add(name);
      yanPieces++;
    }
  }
  const rank = members.size;
  return { rank, winter: rank === 4 && yanNames.size >= 9, yanPieces };
}

// Four Seasons exists only in the holder's display rows and its dedicated battle modifier.
export function hexYanSeasonsBondView(ps, rows) {
  if (hexYanSeasonsState(ps)) {
    const { rank, winter } = yanSeasonsFormation(ps);
    rows.push({ bondId: YAN_SEASONS_BOND, count: rank, tier: rank, active: rank > 0, layers: 0, thresholds: [1, 2, 3, 4], winter });
  }
  return rows;
}

export function hexYanSeasonsBattleMods(ps) {
  if (!hexYanSeasonsState(ps)) return null;
  const { rank, winter } = yanSeasonsFormation(ps);
  const groups = Math.floor((ps.layers[YAN_BOND] || 0) / 4);
  return { rank, winter, chongyueAtkPct: groups / 100, chongyueAspd: groups * 2 };
}

// This is an instance promotion, never a new shop / catalog tier for the base record.
export function yanSeasonsPromotedTier(piece) {
  return piece?.kind === 'chess' && piece.id === YAN_SEASONS_CHONGYUE_ID && piece.meta?.yanSeasonsPromoted === true ? 7 : undefined;
}

export function settleHexYanSeasons(ps, kills, chongyue) {
  const s = hexYanSeasonsState(ps);
  if (!s || !Number.isSafeInteger(kills) || kills <= 0 || kills > 1e5) return;
  const before = s.kills;
  s.kills += kills;
  const finalThreshold = YAN_SEASONS_REWARDS.at(-1)[0];
  if (before < finalThreshold && s.kills >= finalThreshold && chongyue?.kind === 'chess' && chongyue.id === YAN_SEASONS_CHONGYUE_ID) {
    (chongyue.meta ||= {}).yanSeasonsPromoted = true;
  }
  for (const [threshold, name] of YAN_SEASONS_REWARDS) {
    if (before >= threshold || s.kills < threshold) continue;
    const id = ps.gd.visibleChess.find(id => ps.gd.chess(id)?.name === name);
    if (id) ps.acquireChess(id, { source: 'hex', fromPool: false, ignoreBan: true });
  }
  ps.dirty();
}

function grantYanSeasonsOperator(match, ps) {
  const filter = id => {
    const rec = ps.gd.chess(id);
    return !rec?.hideInShop && !rec?.shopExcluded && rec?.bonds?.includes(YAN_BOND) && !match.chessExcluded(rec);
  };
  const drawn = match.pool.roll(match.rngShop, { maxTier: ps.shop.level, filter });
  const id = drawn || rollDisabledBondChess(match, ps, YAN_BOND);
  const granted = id && ps.acquireChess(id, { source: 'hex', fromPool: !!drawn, ignoreBan: !drawn }) ? [id] : [];
  return { name: YAN_SEASONS_CARD, status: granted.length ? 'applied' : 'partial', granted,
    ...(!granted.length ? { reason: 'no-eligible-chess' } : {}) };
}

// ── v0.1.6 幸运刷新 ────────────────────────────────────────────────────────
// 幸运刷新是独立的刷新库存：消耗时不花资金、不占免费刷新次数（用户 2026-11-21 拍板）。
// 幸运儿 / 量贩式幸运 / 奇迹中的幸运 只把一次普通刷新「变成」幸运刷新，那次刷新照常结算。
export const LUCKY_BULK_BASE = 0.15;
export const LUCKY_BULK_STEP = 0.10;
export const LUCKY_MIRACLE_CHANCE = 1 / 6; // 16.6%
export const LUCKY_CHILD_REFRESHES = 3;

/** 量贩式幸运：刷新费用 +1（经济层 refreshPriceOf 使用）。 */
export function hexRefreshSurcharge(ps) {
  return hexOwned(ps, '量贩式幸运') ? 1 : 0;
}

/** 把量贩式幸运的累计概率重置为基础值。 */
export function resetLuckyBulkChance(ps) {
  if (!hexOwned(ps, '量贩式幸运')) return;
  (state(ps).luckyBulk ||= { chance: LUCKY_BULK_BASE }).chance = LUCKY_BULK_BASE;
}

/** 商店视图用：现有库存与 幸运儿 本休整阶段还剩下的强制次数。 */
export function luckyRefreshStatus(ps, round) {
  const s = ps.hexEffectState || {};
  const charges = Math.max(0, Math.trunc(Number(ps.shop?.lucky) || 0));
  let forced = 0;
  if (hexOwned(ps, '幸运儿！')) {
    const c = s.luckyChild;
    const used = c && c.round === round ? Math.max(0, Number(c.used) || 0) : 0;
    forced = Math.max(0, LUCKY_CHILD_REFRESHES - used);
  }
  return { charges, forced };
}

/**
 * 本次刷新是否变成幸运刷新（幸运儿 → 量贩式幸运 → 奇迹中的幸运，按此优先级）。
 * 没有对应海克斯时不消耗任何 rng，普通对局的商店序列保持原样。
 * @returns {{ lucky: boolean, source?: 'child'|'bulk'|'miracle' }}
 */
// ── v0.1.6 风险经济：老实赚钱很枯燥吧 ─────────────────────────────────────
export const BORING_MONEY = '老实赚钱很枯燥吧';

// 各赛季会重用装备和干员 ID。固定奖励按名称与品质匹配当前对局的数据。
const fixedHexItems = new Map([
  ['身份证明', [['随身身份牌']]],
  ['身份证明+', [['随身身份牌', true]]],
  ['理财产品', [['盟约之币']]],
  ['紧急调度', [['紧急调度券']]],
  ['紧急调度+', [['紧急调度券', true]]],
  ['兔兔的理财计划', [['精打细算玩偶', true]]],
  ['可露希尔的理财计划', [['见钱眼开玩偶', true]]],
  ['我打电话叫人了', [['简易通讯机', true]]],
  ['定向寻访', [['寻呼模块']]],
  ['清仓大促销', [['一次性促销券', true]]],
  ['千变万化', [['投机骰子']]],
  ['永不后退', [['不退者力场'], ['不退者之盾']]],
  ['收割生命', [['汲取者之喙'], ['汲取者之心']]],
  ['动能射击', [['动能加速器'], ['动能单手弩']]],
  ['驱逐警戒', [['驱逐者瓦斯'], ['驱逐者防暴装备']]],
  ['下雨了', [['天马之盔'], ['天马之枪']]],
]);
const fixedHexRewardCache = new WeakMap();

function fixedHexRewards(gd, cardName) {
  let cache = fixedHexRewardCache.get(gd);
  if (!cache) fixedHexRewardCache.set(gd, cache = new Map());
  if (!cache.has(cardName)) {
    const entries = Object.entries(gd.raw.items || {});
    const items = fixedHexItems.get(cardName).map(([name, golden = false]) => ({
      name,
      id: entries.find(([, item]) => item?.name === name && item.itemType === 'EQUIP' && !!item.isGolden === golden)?.[0],
    }));
    const chess = cardName === '下雨了'
      ? Object.keys(gd.raw.chess || {}).find(id => gd.chess(id)?.name === '玛恩纳' && gd.isGolden(id))
      : undefined;
    cache.set(cardName, { items, chess });
  }
  return cache.get(cardName);
}

export function hexLateranoTwinsState(ps) {
  if (!hexOwned(ps, LATERANO_TWINS_CARD) || ps.gd.raw.config?.version?.id !== LATERANO_TWINS_VERSION) return null;
  return ps.hexEffectState?.lateranoTwins || null;
}

function lateranoTwinsMask(ps, units) {
  let mask = 0;
  for (const u of units) {
    if (u.kind !== 'chess' || u.standIn || u.diy) continue;
    if (u.chessId === LATERANO_TWINS_ANGEL_ID || u.chessId === LATERANO_TWINS_ANGEL_ELITE_ID) mask |= 2;
    else if (ps.gd.chess(u.chessId)?.charId === LATERANO_TWINS_LEMUEN_CHAR) mask |= 1;
  }
  return mask;
}

export function hexLateranoTwinsBattleMods(ps, units) {
  const s = hexLateranoTwinsState(ps);
  return s ? { ammoSpent: s.ammoSpent, mask: lateranoTwinsMask(ps, units) } : null;
}

export function hexLateranoTwinsView(ps) {
  const s = hexLateranoTwinsState(ps);
  if (!s) return null;
  const units = [...ps.board.values()].map(p => ({ kind: p.kind, chessId: p.id, standIn: ps.fieldsStandIn(p.id), diy: ps.gd.chess(p.id)?.isDiy }));
  const { ammoSpent, lemuenSpent, angelSpent, angelGranted, angelPromoted, pendingLucky } = s;
  return { ammoSpent, lemuenSpent, angelSpent, angelGranted, angelPromoted, pendingLucky, mask: lateranoTwinsMask(ps, units) };
}

export function hexLateranoTwinsBondView(ps, bonds, twins = hexLateranoTwinsView(ps)) {
  if (!twins) return bonds;
  const count = (twins.mask & 1) + ((twins.mask >> 1) & 1);
  return [...bonds, { id: LATERANO_TWINS_BOND, bondId: LATERANO_TWINS_BOND, tier: count, count, active: count > 0,
    layers: Math.floor(twins.ammoSpent / 2), thresholds: [1, 2], mask: twins.mask }];
}

export function creditHexLateranoTwins(ps, player) {
  const s = hexLateranoTwinsState(ps);
  const input = player?.input;
  const mods = input?.hexMods?.lateranoTwins;
  const totals = player?.lateranoTwins;
  if (!s || s.lastCombatRound === ps.m.round || !mods?.mask || !totals || mods.mask !== lateranoTwinsMask(ps, input.units || [])) return;
  const { ammoSpent, lemuenSpent, angelSpent } = totals;
  if (![ammoSpent, lemuenSpent, angelSpent].every(n => Number.isSafeInteger(n) && n >= 0)
    || lemuenSpent + angelSpent > ammoSpent || (lemuenSpent && !(mods.mask & 1)) || (angelSpent && !(mods.mask & 2))) return;
  s.lastCombatRound = ps.m.round;
  s.ammoSpent += ammoSpent;
  s.lemuenSpent += lemuenSpent;
  s.pendingLucky += Math.floor((s.angelSpent + angelSpent) / LATERANO_TWINS_LUCKY_AMMO) - Math.floor(s.angelSpent / LATERANO_TWINS_LUCKY_AMMO);
  s.angelSpent += angelSpent;
  ps.dirty();
}

/** Resolve earned pieces once the personal combat and any following defence have completed. */
export function settleHexLateranoTwins(ps) {
  const s = hexLateranoTwinsState(ps);
  if (!s) return;
  if (!s.angelGranted && s.lemuenSpent >= LATERANO_TWINS_UNLOCK_AMMO) {
    const angel = ps.acquireChess(LATERANO_TWINS_ANGEL_ID, { source: 'lateranoTwins', fromPool: false, ignoreBan: true });
    if (angel) s.angelUid = angel.uid;
  }
  if (!s.angelPromoted && s.angelSpent >= LATERANO_TWINS_ELITE_AMMO) {
    const found = ps.find(s.angelUid);
    if (found?.piece?.id !== LATERANO_TWINS_ANGEL_ID) return;
    s.angelPromoted = true;
    found.piece.id = LATERANO_TWINS_ANGEL_ELITE_ID;
    ps.recompute();
    if (found.area === 'board') ps.grantTokensFor(found.piece);
  }
}

const lateranoTwinsLemuen = gd => gd.visibleChess.find(id => {
  const rec = gd.chess(id);
  return !rec?.isDiy && !rec?.isGolden && rec?.charId === LATERANO_TWINS_LEMUEN_CHAR;
});

export function hexLateranoTwinsAvailable(gd) {
  return gd?.raw?.config?.version?.id === LATERANO_TWINS_VERSION
    && !!lateranoTwinsLemuen(gd) && !!gd.chess(LATERANO_TWINS_ANGEL_ID) && !!gd.chess(LATERANO_TWINS_ANGEL_ELITE_ID);
}

export function hexCeobeState(ps) {
  return hexOwned(ps, CEOBE_CARD) ? (state(ps).ceobe ??= { granted: false }) : null;
}

export function hexCeobeBondActive(ps) {
  for (const piece of ps.board.values()) {
    if (piece?.kind === 'chess' && piece.id === CEOBE_ID && pieceBonds(ps.gd, piece, ps.m.rules).includes(CEOBE_BOND)) return true;
  }
  return false;
}

export function hexCeobeBondView(ps, rows) {
  if (!hexOwned(ps, CEOBE_CARD)) return rows;
  const active = hexCeobeBondActive(ps);
  const count = Number(active);
  const ceobe = ps._chessLocations().map(({ piece }) => piece).filter(isCeobePiece)
    .sort((a, b) => ceobeFoodState(b.meta).exp - ceobeFoodState(a.meta).exp)[0];
  return [...rows, { id: CEOBE_BOND, bondId: CEOBE_BOND, tier: count, count, active, layers: 0, thresholds: [1],
    ceobeFoodTier: ceobeFoodTier(ceobe) ?? 1, ceobeFoodTasted: ceobeFoodState(ceobe?.meta).tasted.length }];
}

export function hexSeasonRewardsAvailable(gd, name) {
  if (name === CEOBE_CARD) return !!gd.chess(CEOBE_ID);
  if (name === LATERANO_TWINS_CARD) return hexLateranoTwinsAvailable(gd);
  if (name === YAN_SEASONS_CARD) return !!gd.bond(YAN_BOND) && !!gd.chess(YAN_SEASONS_CHONGYUE_ID);
  if (V21_ITEM_BY_HEX.has(name)) return !!gd.item(V21_ITEM_BY_HEX.get(name));
  if (!fixedHexItems.has(name)) return true;
  const { items, chess } = fixedHexRewards(gd, name);
  return items.every(item => item.id) && (name !== '下雨了' || !!chess);
}

// ── v0.2.1：万象 / 无我 / 多国外交政策 ─────────────────────────────────────
/**
 * 万象 / 无我 两件装备的 id。它们只能由对应海克斯获得：不进商店（hideInShop + shopExcluded），
 * 不进转职商店（giveBondId 为空），不进任何抽取池（池子按 isShopItem 过滤，非商店条目的库存视为无限）。
 */
export const V21_ITEMS = Object.freeze({
  wuxiang: 'chess_item_6_13_e_a',
  wuwo: 'chess_item_6_14_e_a',
});
export const V21_ITEM_BY_HEX = new Map([['万象', V21_ITEMS.wuxiang], ['无我', V21_ITEMS.wuwo]]);
/** 万象排除的副盟约：调和本身的效果是「视为拥有所有主盟约」，给了会让一张彩卡点亮全部主盟约。 */
export const V21_WUXIANG_EXCLUDED_BOND = WUXIANG_EXCLUDED_BOND;
/** 万象可点亮的副盟约（bondsMeta 的权威实现，已排除调和），按 gd.bondIds 的固定顺序。 */
export { subBondIdsOf };

/**
 * 夜莺（v0.2.1）：战斗结束时，每有一个存活的友方单位，使「当前层数最多」与「层数最少」的已激活盟约各 +2 层。
 * 用户口径：每个存活单位各算一次（6 人存活 = 两个盟约各 +12）；只计已激活且可叠层的盟约；并列按 gd.bondIds 序取前。
 * 在战斗结束、settle 之前调用（combat.js _finishCombat）——这时 ps.bonds 仍挂着战斗内的层数。
 * @returns {{top: string, low: string, alive: number, added: number}|null}
 */
export function settleHexNightingale(ps, pp) {
  if (!ps || !hexOwned(ps, '夜莺')) return null;
  const unitsEnd = Array.isArray(pp?.unitsEnd) ? pp.unitsEnd : [];
  const alive = unitsEnd.filter(u => u && u.alive).length;
  if (!alive) return null;
  const active = Object.keys(ps.bonds || {}).filter(id => ps.bonds[id]?.active && !ps.gd.bond(id)?.noStack);
  if (!active.length) return null;
  const order = ps.gd.bondIds || [];
  // 战斗结束时「当前层数」= 备战期层数 + 这一场战斗打出来的层数（settle 之前还是 pending 的 pp.layerGains）
  const gains = pp?.layerGains && typeof pp.layerGains === 'object' ? pp.layerGains : {};
  const layer = (id) => (Number(ps.layers?.[id]) || 0) + (Number(gains[id]) || 0);
  const sorted = [...active].sort((a, b) => layer(b) - layer(a) || order.indexOf(a) - order.indexOf(b));
  const top = sorted[0];
  const low = sorted[sorted.length - 1];
  const n = alive * 2;
  const added = {};
  for (const id of new Set([top, low])) {
    const got = ps.addLayers(id, n, { requireActive: true, reason: 'hex' });
    if (got) added[id] = got;
  }
  if (!Object.keys(added).length) return null;
  ps.dirty();
  return { top, low, alive, added };
}

/** 全部主盟约 id（isCore === true），按 gd.bondIds 的固定顺序。 */
export function coreBondIdsOf(gd) {
  const ids = Array.isArray(gd?.bondIds) ? gd.bondIds : Object.keys(gd?.raw?.bonds || {});
  return ids.filter(id => gd.bond(id)?.isCore === true);
}

/** 当前已激活的主盟约 id（按 gd.bondIds 顺序）。 */
function activeCoreBonds(ps) {
  return coreBondIdsOf(ps.gd).filter(id => ps.bonds?.[id]?.active === true);
}

/** 批量赠予装备；返回 { status, granted, missing }。 */
function grantHexItems(ps, ids) {
  const granted = [], missing = [];
  for (const id of ids) (ps.acquireItem(id, { source: 'hex' }) ? granted : missing).push(id);
  return { status: missing.length ? 'partial' : 'applied', granted, missing };
}

function grantCeobeDelivery(match, ps) {
  const { round } = match;
  const tier = Math.max(1, Math.min(6, Math.ceil(round / 2)));
  // Independent of shop rolls, Ceobe's own gifts, and delivery calls for other seats or rounds.
  const random = createRng(deriveSeed(match.seed, `ceobe-delivery:${ps.seat}:${round}`));
  const food = randomCeobeFood(tier, random);
  // Food follows the regular inventory/overflow path but is not a pooled equipment acquisition.
  if (!food || !ps.stow(ps.newPiece('item', food.id), { allowTemp: true })) {
    return { status: 'unimplemented', reason: 'food-delivery-failed' };
  }
  state(ps).ceobeDeliveryRound = round;
  ps.dirty();
  return { status: 'applied', granted: [food.id] };
}

function grantFixedHexItems(ps, name) {
  const { items } = fixedHexRewards(ps.gd, name);
  const result = grantHexItems(ps, items.flatMap(item => item.id ? [item.id] : []));
  for (const item of items) if (!item.id) result.missing.push(item.name);
  if (result.missing.length) result.status = 'partial';
  return result;
}
/** 资金下限：持有该卡时为 -30，否则 0。 */
export const DEBT_FLOOR = -30;

/** 持有「老实赚钱很枯燥吧」：资金可为负、可透支，驮兽储蓄罐改为随机负收益。 */
export function hexAllowsDebt(ps) {
  return hexOwned(ps, BORING_MONEY);
}

export function hexDebtFloor(ps) {
  return hexAllowsDebt(ps) ? DEBT_FLOOR : 0;
}

const piggyIdCache = new WeakMap();
/** 驮兽储蓄罐的普通形态 id（按名称在数据里找，不写死 id）。 */
export function hexPiggyItemId(ps) {
  const gd = ps?.gd;
  if (!gd || !gd.raw?.items) return null;
  if (piggyIdCache.has(gd)) return piggyIdCache.get(gd);
  let found = null;
  for (const [id, rec] of Object.entries(gd.raw.items)) {
    if (rec?.name === '驮兽储蓄罐' && rec.itemType === 'EQUIP' && !rec.isGolden) { found = id; break; }
  }
  piggyIdCache.set(gd, found);
  return found;
}

export function rollLuckyRefresh(match, ps, { free = false } = {}) {
  if (hexOwned(ps, '幸运儿！')) {
    const c = (state(ps).luckyChild ||= { round: 0, used: 0 });
    if (c.round !== match.round) { c.round = match.round; c.used = 0; }
    if (c.used < LUCKY_CHILD_REFRESHES) {
      c.used++;
      resetLuckyBulkChance(ps);
      return { lucky: true, source: 'child' };
    }
  }
  if (hexOwned(ps, '量贩式幸运')) {
    const st = (state(ps).luckyBulk ||= { chance: LUCKY_BULK_BASE });
    if (match.rngShop() < st.chance) {
      st.chance = LUCKY_BULK_BASE;
      return { lucky: true, source: 'bulk' };
    }
    st.chance = Math.min(1, st.chance + LUCKY_BULK_STEP);
  }
  if (free && hexOwned(ps, '奇迹中的幸运') && match.rngShop() < LUCKY_MIRACLE_CHANCE) {
    resetLuckyBulkChance(ps);
    return { lucky: true, source: 'miracle' };
  }
  return { lucky: false };
}

const DEEP_SEA_ITEMS = ['阿戈尔重刃', '变形同构体'];

function deepSeaEconomy(match, ps) {
  return state(ps).deepSeaEconomy ||= {
    selectedRound: match.round, lastPrepRound: match.round,
    items: Object.fromEntries(DEEP_SEA_ITEMS.map(name => [name, false])),
  };
}

// 逐件落账；缺货项留待选卡回调、升级或后续休整开始重试。
export function grantHexDeepSeaItems(match, ps) {
  if (!hexOwned(ps, '深海倾灭')) return null;
  const s = deepSeaEconomy(match, ps);
  if (ps.shop.level < 6 || s.grantingItems || DEEP_SEA_ITEMS.every(name => s.items[name])) return null;
  const granted = [], missing = [];
  s.grantingItems = true;
  try {
    for (const name of DEEP_SEA_ITEMS) {
      if (s.items[name]) continue;
      const id = Object.keys(ps.gd.raw.items || {}).find(id => {
        const rec = ps.gd.item(id);
        return rec?.name === name && rec.itemType === 'EQUIP' && !rec.isGolden;
      });
      if (id && match.itemPool.canGain(id) && ps.acquireItem(id, { source: 'hex' })) {
        s.items[name] = true;
        granted.push(id);
      } else missing.push(name);
    }
  } finally {
    delete s.grantingItems;
    ps.dirty();
  }
  return { name: '深海倾灭', status: missing.length ? 'partial' : 'applied', granted, missing };
}

function grantDeepSeaOperator(match, ps) {
  if (!hexOwned(ps, '深海倾灭')) return null;
  const s = deepSeaEconomy(match, ps);
  if (match.round <= s.selectedRound || match.round <= s.lastPrepRound) return null;
  s.lastPrepRound = match.round;
  ps.dirty();
  // 0.1.7：阿戈尔被本局禁用时，改为直接赠与（不进池、不吃库存），并解锁其按人数激活。
  const banned = bondHexDisabled(match, 'egirShip');
  const id = banned ? rollDisabledBondChess(match, ps, 'egirShip') : match.pool.roll(match.rngShop, {
    maxTier: ps.shop.level,
    filter: id => {
      const rec = ps.gd.chess(id);
      return rec?.visible && !rec.isGolden && !rec.isDiy && !rec.isHidden
        && !rec.hideInShop && !rec.shopExcluded && rec.bonds?.includes('egirShip') && !match.chessExcluded(rec);
    },
  });
  const granted = id && ps.acquireChess(id, { source: 'hex', ignoreBan: banned, fromPool: !banned }) ? [id] : [];
  if (granted.length) unlockBond(ps, 'egirShip');
  return { name: '深海倾灭', status: granted.length ? 'applied' : 'partial', granted,
    ...(!granted.length ? { reason: 'no-eligible-chess' } : {}) };
}

function grantRandomChess(match, ps, tier, count) {
  const granted = [];
  for (let i = 0; i < count; i++) {
    const id = match.pool.roll(match.rngShop, { tier, extra: ps.diyStockEntries() });
    if (!id || !ps.acquireChess(id, { source: 'hex' })) break;
    granted.push(id);
  }
  return granted;
}

export function lowSupplyItems(ps) {
  return Object.entries(ps.gd.raw.items || {}).filter(([, item]) => item && item.itemType === 'EQUIP'
    && item.tier === 1 && !item.isGolden && !item.isHidden && !item.hideInShop && !item.shopExcluded)
    .map(([id]) => id).sort();
}

export function lowSupplyAvailable(match, ps) {
  const ids = lowSupplyItems(ps);
  return ids.length > 0 && ids.every(id => match.itemPool.canGain(id));
}

/**
 * 盟约是否不可用。0.1.7（用户口径）：抽签禁用与模式静态不激活都不再锁死海克斯卡——被禁用盟约也要能被海克斯正常
 * 激活或带入干员；只有数据里根本没有这个盟约时才视为不可用。
 */
export function bondHexLocked(match, bondId) {
  return !match.gd.bond(bondId);
}

/** 本局被禁用（抽签或模式静态列表）的盟约：卡仍可用，只是获取干员时要绕开出池限制。 */
export function bondHexDisabled(match, bondId) {
  const name = match.gd.bond(bondId)?.name || bondId;
  return (match.inactiveBonds ?? match.gd.modeInactiveBonds).has(bondId)
    || [...(match.disabledBonds || []), ...(match.staticInactiveBonds || [])].some(b => b === bondId || b === name);
}

/** 标记：该盟约由海克斯解锁，按实际人数正常激活（bondsMeta.hexLitBonds），并立即重算一次档位。 */
function unlockBond(ps, bondId) {
  const map = (state(ps).unlockedBonds ||= {});
  if (map[bondId]) return;
  map[bondId] = true;
  ps.recompute();
}

/**
 * 从本局被禁用盟约的干员里直接取人（不进共享池、不占库存）：不再孤独 / 屠宰与手术 在被禁盟约上的兜底路径。
 * 与「干员离池」不冲突——那只是商店供给，卡是显式赠与。
 */
function rollDisabledBondChess(match, ps, bondId, used = new Set()) {
  const candidates = ps.gd.visibleChess.filter(id => {
    const rec = ps.gd.chess(id);
    return rec && !rec.isDiy && !rec.isHidden && !used.has(id)
      && Array.isArray(rec.bonds) && rec.bonds.includes(bondId) && rec.tier <= ps.shop.level;
  });
  if (!candidates.length) return null;
  return candidates[match.rngShop.int(candidates.length)];
}

export function eligibleGift(match, ps, source) {
  const owned = ps.hexPicks || [];
  const owns = c => owned.some(p => p.id === c.id || p.name === c.name);
  const reinforcement = owned.some(p => {
    const c = cards.find(x => x.id === p.id || x.name === p.name);
    return c?.tags?.includes('盟约') && c.tags.includes('增援');
  });
  const offerIndex = match.globalSettings.hexRounds.filter(r => r <= match.round).length;
  const eligible = cards.filter(c => c.rarity === source.rarity && c.name !== source.name
    && !hexYanSeasonsBlocked(ps, c.name)
    && (c.name !== LATERANO_TWINS_CARD || hexLateranoTwinsAvailable(ps.gd))
    && (repeatable.has(c.name) || !owns(c))
    && (typeof match.opts.hexEffectAvailable !== 'function' || match.opts.hexEffectAvailable(match, ps, c))
    && !(c.natural?.maxRound && match.round > c.natural.maxRound)
    && !hexBondCardBlocked(c, offerIndex)
    && !(reinforcement && c.tags?.includes('盟约') && c.tags.includes('增援'))
    && !c.incompatibleWith?.some(name => owned.some(p => p.name === name))
    && !owned.some(p => byName.get(p.name)?.incompatibleWith?.includes(c.name)));
  const normal = eligible.filter(c => !c.natural?.fallbackOnly);
  return normal.length ? normal : eligible.filter(c => c.natural?.fallbackOnly);
}

// Call after the selected card is recorded in ps.hexPicks.
export function applyHexEffect(match, ps, catalogCard) {
  const card = byName.get(catalogCard?.name);
  if (!card) return { status: 'unimplemented', reason: 'unknown-card' };
  const name = card.name;
  if (name === CEOBE_DELIVERY_CARD) {
    if (ps.hexEffectState?.ceobeDeliveryRound != null) return { status: 'applied' };
    return grantCeobeDelivery(match, ps);
  }
  if (name === CEOBE_CARD) {
    const ceobe = hexCeobeState(ps);
    if (ceobe?.granted) return { status: 'applied' };
    const piece = ps.acquireChess(CEOBE_ID, { source: 'ceobeHex', fromPool: false, ignoreBan: true });
    return piece ? { status: 'applied', granted: [CEOBE_ID] }
      : { status: 'unimplemented', reason: 'ceobe-grant-failed' };
  }
  if (name === LATERANO_TWINS_CARD) {
    if (!hexSeasonRewardsAvailable(ps.gd, name)) return { status: 'unimplemented', reason: 'laterano-twins-unavailable' };
    const s = state(ps);
    if (s.lateranoTwins) return { status: 'applied' };
    const lemuen = lateranoTwinsLemuen(ps.gd);
    if (!ps.acquireChess(lemuen, { source: 'hex', fromPool: false, ignoreBan: true })) {
      return { status: 'unimplemented', reason: 'laterano-twins-lemuen-grant-failed' };
    }
    s.lateranoTwins = { ammoSpent: 0, lemuenSpent: 0, angelSpent: 0, angelGranted: false, angelPromoted: false, pendingLucky: 0 };
    ps.dirty();
    return { status: 'applied', granted: [lemuen] };
  }
  if (name === LONE_WOLF_CARD) {
    if (ps.hexEffectState?.loneWolf) return { status: 'applied' };
    const { regular, alter } = loneWolfEliteIds(ps.gd);
    if (!regular || !alter) return { status: 'unimplemented', reason: 'lone-wolf-elites-missing' };
    const piece = ps.acquireChess(regular, { source: 'hex', fromPool: false, ignoreBan: true });
    if (!piece) return { status: 'unimplemented', reason: 'lone-wolf-grant-failed' };
    state(ps).loneWolf = { uid: piece.uid, regularId: regular, alterId: alter, damage: 0, layersReached: false, transformed: false };
    updateHexLoneWolf(ps);
    return { status: 'applied', granted: [regular] };
  }
  if (name === YAN_SEASONS_CARD) {
    const seasons = hexYanSeasonsState(ps);
    if (!seasons) return { status: 'unimplemented', reason: 'four-seasons-unavailable' };
    if (seasons.granted) return { status: 'applied' };
    const granted = ps.acquireChess(YAN_SEASONS_CHONGYUE_ID, { source: 'yanSeasons', fromPool: false, ignoreBan: true });
    return granted ? { status: 'applied', granted: [YAN_SEASONS_CHONGYUE_ID] }
      : { status: 'unimplemented', reason: 'four-seasons-chongyue-missing' };
  }
  if (name === '深海倾灭') {
    deepSeaEconomy(match, ps);
    unlockBond(ps, 'egirShip'); // 0.1.7：海克斯带来的阿戈尔不受模式静态禁用压住
    ps.recompute();
    return grantHexDeepSeaItems(match, ps) || { status: 'applied' };
  }
  if (name === '不再孤独') {
    const bondId = 'soloShip';
    if (bondHexLocked(match, bondId)) {
      return { status: 'partial', granted: [], reason: 'bond-disabled-or-missing' };
    }
    // 0.1.7：盟约被本局禁用时，卡仍要能带人并点亮它（禁用只限制商店供给，不限制海克斯赠与）。
    const banned = bondHexDisabled(match, bondId);
    const id = banned
      ? rollDisabledBondChess(match, ps, bondId)
      : match.pool.roll(match.rngShop, {
        maxTier: ps.shop.level,
        filter: id => ps.gd.chess(id)?.bonds?.includes(bondId) && !match.chessExcluded(ps.gd.chess(id)),
        extra: ps.diyStockEntries(),
      });
    const granted = id && ps.acquireChess(id, { source: 'hex', ignoreBan: banned, fromPool: !banned }) ? [id] : [];
    if (granted.length && banned) unlockBond(ps, bondId);
    return { status: granted.length ? 'applied' : 'partial', granted, ...(!granted.length ? { reason: 'no-eligible-chess' } : {}) };
  }
  if (name === '屠宰与手术') {
    const bondId = 'preciShip';
    if (bondHexLocked(match, bondId)) {
      return { status: 'partial', granted: [], reason: 'bond-disabled-or-missing' };
    }
    const banned = bondHexDisabled(match, bondId);
    const granted = [], used = new Set();
    for (let i = 0; i < 2; i++) {
      const id = banned
        ? rollDisabledBondChess(match, ps, bondId, used)
        : match.pool.roll(match.rngShop, {
          maxTier: ps.shop.level,
          filter: id => ps.gd.chess(id)?.bonds?.includes(bondId) && !match.chessExcluded(ps.gd.chess(id)),
          extra: ps.diyStockEntries(),
        });
      if (!id || !ps.acquireChess(id, { source: 'hex', ignoreBan: banned, fromPool: !banned })) break;
      used.add(id);
      granted.push(id);
    }
    if (granted.length && banned) unlockBond(ps, bondId);
    return { status: granted.length === 2 ? 'applied' : 'partial', granted,
      ...(granted.length < 2 ? { reason: 'no-eligible-chess' } : {}) };
  }
  if (name === '愈合于铿锵战火') {
    if (bondHexLocked(match, 'docShip')) return { status: 'partial', reason: 'bond-disabled-or-missing' };
    ps.recompute();
    return { status: ps.bonds.docShip?.active ? 'applied' : 'partial', ...(!ps.bonds.docShip?.active ? { reason: 'bond-disabled-or-missing' } : {}) };
  }
  if (name === '奇迹！' || name === '真正的奇迹！' || name === '华尔街之狼') {
    const s = state(ps);
    const bondId = name === '华尔街之狼' ? 'investShip' : 'miraShip';
    if (bondHexLocked(match, bondId)) return { status: 'partial', reason: 'bond-disabled-or-missing' };
    (s.forcedBonds ||= {})[bondId] = true;
    if (bondId === 'miraShip') ps.counters['hex:miracle:mode'] = name === '奇迹！' ? 1 : 2;
    else s.wallStreet = { lastRound: match.round };
    ps.recompute();
    // 2026-11-25：华尔街之狼 扣费固定 2（原随机 1~3）
    if (bondId === 'investShip') ps.addFunds(-2, { reason: 'hex' });
    return { status: ps.bonds[bondId]?.active ? 'applied' : 'partial', ...(!ps.bonds[bondId]?.active ? { reason: 'bond-disabled-or-missing' } : {}) };
  }
  if (name === '真知灼见') {
    ps.counters['hex:insight:paid'] = Math.floor((ps.layers.visiShip || 0) / 10);
    ps.counters['hex:insight:active'] = 1;
    const granted = [], missing = [];
    for (const operator of ['渡桥', '空弦']) {
      const id = ps.gd.visibleChess.find(id => ps.gd.chess(id).name === operator && !match.chessExcluded(ps.gd.chess(id)));
      const pool = id && ps.poolOf(ps.gd.baseIdOf(id));
      if (id && (!pool.has(id) || pool.left(id) > 0) && ps.acquireChess(id, { source: 'hex' })) granted.push(operator);
      else missing.push(operator);
    }
    return { status: missing.length ? 'partial' : 'applied', granted, missing };
  }
  // ── v0.1.3 经济 / 回合类 ──────────────────────────────────────────────
  // ── v0.1.6 幸运刷新 ──────────────────────────────────────────────────
  if (name === '幸运币') {
    ps.shop.lucky = Math.max(0, Math.trunc(Number(ps.shop.lucky) || 0)) + 1;
    state(ps).luckyCoin = { round: match.round, paid: false };
    ps.dirty();
    return { status: 'applied', lucky: ps.shop.lucky };
  }
  if (name === '奇迹中的幸运') {
    ps.shop.lucky = Math.max(0, Math.trunc(Number(ps.shop.lucky) || 0)) + 1;
    ps.shop.freeRefreshes += 5;
    ps.dirty();
    return { status: 'applied', lucky: ps.shop.lucky, freeRefreshes: ps.shop.freeRefreshes };
  }
  if (name === '量贩式幸运') {
    (state(ps).luckyBulk ||= { chance: LUCKY_BULK_BASE });
    ps.dirty();
    return { status: 'applied' };
  }
  if (name === '幸运儿！') {
    state(ps).luckyChild = { round: match.round, used: 0 };
    ps.addFunds(4, { reason: 'hex' });
    ps.dirty();
    return { status: 'applied', funds: 4 };
  }
  if (name === BORING_MONEY) {
    const s = state(ps);
    (s.boringBank ||= { round: 0 });
    (s.boringShop ||= { round: 0 });
    const id = hexPiggyItemId(ps);
    const granted = id && ps.acquireItem(id, { source: 'hex' }) ? [id] : [];
    if (granted.length) s.boringBank.round = match.round;
    // 获得当回合也算「休整期开始」：本回合的首次刷新同样触发 5 个免费驮兽
    if (typeof ps._applyBoringMoneyShop === 'function') ps._applyBoringMoneyShop();
    return { status: granted.length ? 'applied' : 'partial', granted };
  }
  if (name === '再就业回执') {
    ps.addFunds(1, { reason: 'hex' });
    state(ps).rehire = { round: match.round, used: false };
    ps.dirty();
    return { status: 'applied' };
  }
  if (PURSE[name]) {
    const granted = grantPurse(match, ps, state(ps));
    return { status: 'applied', ...(granted ? { granted } : {}) };
  }
  if (name === '超前投资') {
    ps.addFunds(3, { reason: 'hex' });
    const lost = ps.funds; // 含刚获得的 3 资金：文案顺序为先得 3，再失去当前全部资金
    ps.addFunds(-lost, { reason: 'hex' });
    state(ps).invest = { paid: false, lost, dueRound: match.round + 2 };
    ps.dirty();
    return { status: 'applied', lost };
  }
  if (name === '越级调度') {
    // 2026-11-25 增强：原本的免费刷新全部改为免费「幸运刷新」
    const addLucky = n => { ps.shop.lucky = Math.max(0, Math.trunc(Number(ps.shop.lucky) || 0)) + n; };
    if (ps.shop.level >= ps.gd.maxShopLevel) {
      ps.addFunds(15, { reason: 'hex' });
      addLucky(5);
      ps.dirty();
      return { status: 'applied', alt: 'max-level', lucky: 5 };
    }
    ps.shop.level++;
    ps.shop.upgradePrice = ps.gd.upgradeBase(ps.shop.level) ?? 0;
    if (typeof ps._openLevelSlots === 'function') ps._openLevelSlots();
    addLucky(3);
    match.dispatch(ps, 'onLevelUp', { level: ps.shop.level, price: 0 });
    grantHexDeepSeaItems(match, ps);
    ps.dirty();
    return { status: 'applied', level: ps.shop.level };
  }
  if (name === '重奏之影') {
    state(ps).encore = { left: 2 };
    return { status: 'applied' };
  }
  if (GIFT_BOND[name]) {
    const { granted, missing } = grantDistinctBondOperators(match, ps, GIFT_BOND[name], 2);
    return { status: missing ? 'partial' : 'applied', granted,
      ...(missing ? { reason: 'no-eligible-chess' } : {}) };
  }
  if (name === '名刀司命！') {
    const s = state(ps);
    s.lastStand = { used: false, payoutRound: 0, paid: false };
    return { status: 'applied' };
  }
  if (name === '魔王冠冕') {
    state(ps).crown = { pct: CROWN_BASE };
    return { status: 'applied' };
  }
  if (rewards[name]) {
    const [funds, refreshes] = rewards[name];
    ps.addFunds(funds, { reason: 'hex' });
    ps.shop.freeRefreshes += refreshes;
    ps.dirty();
    return { status: 'applied' };
  }
  if (health[name]) {
    ps.lp += health[name];
    ps.dirty();
    match.markPublic();
    return { status: 'applied' };
  }
  if (name === '随机白银' || name === '随机黄金') {
    const pool = eligibleGift(match, ps, card);
    const gift = match.rngShop.pick(pool);
    if (!gift) return { status: 'unavailable', reason: 'no-eligible-gift' };
    (ps.hexPicks ||= []).push({ id: gift.id, name: gift.name, rarity: gift.rarity, round: match.round, custom: false, gifted: true });
    const result = ['低阶调香', '众志合一', '众志合一+'].includes(gift.name)
      ? { status: 'applied' } : applyHexEffect(match, ps, gift);
    ps.addFunds(name === '随机白银' ? 3 : 6, { reason: 'hex' });
    ps.dirty();
    return { status: result.status === 'applied' || gift.name === '安慰奖' ? 'applied' : 'partial', gift: gift.name, result };
  }
  if (name === '一阶增援') {
    const granted = grantRandomChess(match, ps, 1, 4);
    return { status: granted.length === 4 ? 'applied' : 'partial', granted };
  }
  if (name === '维多利亚的低级补给') {
    const ids = lowSupplyItems(ps);
    if (!lowSupplyAvailable(match, ps)) return { status: 'unavailable', reason: 'equipment-unavailable', granted: [] };
    const granted = [];
    for (const id of ids) {
      if (!ps.acquireItem(id, { source: 'hex' })) return { status: 'partial', reason: 'equipment-acquisition-failed', granted };
      granted.push(id);
    }
    return { status: 'applied', granted };
  }
  if (card.squad) {
    // 小队增援（0.2.0）：按盟约取 1 / 2 / 3 阶干员各一张，不再钉死三名具体干员。
    // 绑定的盟约被本局禁用时，改为直接赠与并点亮该盟约（0.1.7）。
    const cardBond = card.bond ? ps.gd.bondIds.find(id => ps.gd.bond(id)?.name === card.bond) : null;
    const banned = !!cardBond && bondHexDisabled(match, cardBond);
    const res = grantSquadTiers(match, ps, cardBond, card.squad.tiers, banned);
    if (res.granted.length && banned) unlockBond(ps, cardBond);
    return { status: res.missing.length ? 'partial' : 'applied', granted: res.granted, missing: res.missing };
  }
  // ── v0.1.7 物品型 ──
  if (['永不后退', '收割生命', '动能射击', '驱逐警戒', '可露希尔的理财计划', '我打电话叫人了'].includes(name)) {
    return grantFixedHexItems(ps, name);
  }
  if (name === '清仓大促销') {
    const g = grantFixedHexItems(ps, name);
    ps.addFunds(4, { reason: 'hex' });
    ps.dirty();
    return { ...g, funds: 4 };
  }
  if (name === '下雨了') {
    const { chess } = fixedHexRewards(ps.gd, name);
    const awarded = chess && ps.acquireChess(chess, { source: 'hex', fromPool: false, ignoreBan: true }) ? [chess] : [];
    const items = grantFixedHexItems(ps, name);
    return { status: awarded.length && items.status === 'applied' ? 'applied' : 'partial',
      granted: [...awarded, ...items.granted], missing: awarded.length ? items.missing : ['玛恩纳', ...items.missing] };
  }
  if (name === '兔兔的理财计划') {
    state(ps).bunny = { done: false };
    return grantFixedHexItems(ps, name);
  }
  if (name === '紧急调度' || name === '紧急调度+') {
    state(ps).dispatch = { next: match.round + 2 };
    return grantFixedHexItems(ps, name);
  }
  if (name === '人生切片') {
    const s = state(ps).slice = { lastRound: match.round, done: false };
    const tier = Math.min(6, Math.ceil(match.round / 2));
    const granted = grantRandomChess(match, ps, tier, 1);
    if (tier === 6 && granted.length) s.done = true;
    return { status: granted.length ? 'applied' : 'partial', granted };
  }
  // 众志合一++：立即获得 2 名盟约各不相同的干员（不超过当前调度中心等级）
  if (name === '众志合一++') {
    const granted = [], used = new Set();
    const opts = { maxTier: ps.shop.level, extra: ps.diyStockEntries(), filter: id => {
      const rec = ps.gd.chess(id);
      return rec?.tier <= ps.shop.level && rec.bonds?.length > 0 && !match.chessExcluded(rec);
    } };
    const eligible = match.pool._eligible(opts).map(([id]) => id);
    const disjoint = (a, b) => ps.gd.chess(a).bonds.every(bond => !ps.gd.chess(b).bonds.includes(bond));
    for (let i = 0; i < 2; i++) {
      const id = match.pool.roll(match.rngShop, { ...opts, filter: id => opts.filter(id)
        && ps.gd.chess(id).bonds.every(b => !used.has(b))
        && (i > 0 || eligible.some(other => disjoint(id, other))) });
      if (!id || !ps.acquireChess(id, { source: 'hex' })) break;
      for (const b of (ps.gd.chess(id).bonds || [])) used.add(b);
      granted.push(id);
    }
    return { status: granted.length === 2 ? 'applied' : 'partial', granted,
      ...(granted.length < 2 ? { reason: 'no-eligible-chess' } : {}) };
  }
  // 第四艺术：立即获得 4 名 4 阶干员（战斗效果仍在战斗中生效）
  if (name === '第四艺术') {
    const granted = grantRandomChess(match, ps, 4, 4);
    return { status: granted.length === 4 ? 'applied' : 'partial', granted,
      ...(granted.length < 4 ? { reason: 'no-eligible-chess' } : {}) };
  }
  if (name === '内部推荐' || name === '定向寻访') {
    const reward = name === '定向寻访' ? grantFixedHexItems(ps, name) : { status: 'applied' };
    ps.addFunds(4, { reason: 'hex' });
    ps.dirty();
    return { ...reward, funds: 4 };
  }
  // ── v0.2.1 ──────────────────────────────────────────────────────────────
  // 夜莺 / 不朽赐福：选到时各加 1 资金；结算分别在战斗结束与战斗内的致命拦截（见 hexmods.js）。
  if (name === '夜莺' || name === '不朽赐福') {
    ps.addFunds(1, { reason: 'hex' });
    ps.dirty();
    return { status: 'applied', funds: 1 };
  }
  // 战争交响曲：纯战斗内叠层（见 hexmods.js 的 attack 钩子），选到时无立即效果。
  if (name === '战争交响曲') return { status: 'applied' };
  // 万象 / 无我：各给一件专属装备；两件都带不进池，也不可进阶。
  if (V21_ITEM_BY_HEX.has(name)) {
    const id = V21_ITEM_BY_HEX.get(name);
    // 互斥是抽卡层挡的，但已持有的旧装备（改名、回滚存档）仍可能同时在场，先不再补一件。
    const owned = [...(ps.hand || []), ...(ps.temp || [])]
      .some(p => p?.kind === 'item' && p.id === id)
      || [...(ps.board?.values() || [])].some(p => (p?.items || []).some(it => it.id === id));
    if (owned) return { status: 'applied', item: id, duplicate: true };
    return grantHexItems(ps, [id]);
  }
  // 多国外交政策：选到时立即获得 2 名主盟约互不相同的干员（不超过调度中心等级）。
  // 「首次激活主盟约 → 变形同构体 + 转职装备」见 onHexBondsActivated；
  // 「休整期开始 ≥5 主盟约 → 全场进阶」见 advanceHexEffects 的 prepStart 段。
  if (name === '多国外交政策') {
    return grantDiplomacyOperators(match, ps);
  }
  // 被动卡：以下卡在休整期开始时结算或挂在价格/合并/升级钩子上，选到时本身无立即效果。
  // 0.1.9：偏科补课 已实装（advanceHexEffects 的 prepEnd 分支给最低层已激活盟约 +8），原先漏在白名单外
  // 导致 applyHexEffect 落到 unimplemented 兜底，选卡时被当成失败而点不动。
  if (['身份证明', '身份证明+', '理财产品', '装备返现', '招募返现', '千变万化', '偏科补课'].includes(name)) {
    return { status: 'applied' };
  }
  if (name === '小小运营下') {
    state(ps).thrifty = { selectedRound: match.round, lastEnd: 0, pending: false, lastStart: 0 };
    return { status: 'applied' };
  }
  if (name === '文火猛炖') {
    state(ps).stew = { selectedRound: match.round, lastStart: match.round, distributed: false };
    return { status: 'applied' };
  }
  if (name === '安慰奖') {
    ps.addFunds(8, { reason: 'hex' });
    return { status: 'partial', unimplemented: ['全员1%攻击'] };
  }
  return { status: 'unimplemented', reason: 'missing-effect-context' };
}

// roundStart runs once after PlayerState.startRound; prepEnd runs before its counters reset.
export function advanceHexEffects(match, ps, event) {
  const s = state(ps), round = match.round, results = [];
  const twins = hexLateranoTwinsState(ps);
  if (twins?.pendingLucky && event === 'prepStart') {
    ps.shop.lucky = Math.max(0, Math.trunc(Number(ps.shop.lucky) || 0)) + twins.pendingLucky;
    twins.pendingLucky = 0;
    ps.dirty();
  }
  const seasons = hexYanSeasonsState(ps);
  if (seasons && event === 'prepStart' && seasons.lastPrepStart !== round) {
    seasons.lastPrepStart = round;
    results.push(grantYanSeasonsOperator(match, ps));
  }
  if (seasons && event === 'prepEnd' && seasons.lastPrepEnd !== round) {
    seasons.lastPrepEnd = round;
    const { rank, yanPieces } = yanSeasonsFormation(ps);
    if (rank && yanPieces) ps.addLayers(YAN_BOND, yanPieces * rank * YAN_SEASONS_SPRING_MULTIPLIER, { reason: 'hex' });
  }
  if (event === 'prepEnd' && s.thrifty && round >= s.thrifty.selectedRound && round > s.thrifty.lastEnd) {
    s.thrifty.pending = ps.round.buys === 0;
    s.thrifty.lastEnd = round;
  }
  if (event === 'prepEnd') {
    // 偏科补课：层数最低的已激活可叠层盟约 +8，并列按 gd.bondIds 固定顺序取第一个
    if (hexOwned(ps, '偏科补课')) {
      const active = Object.keys(ps.bonds || {}).filter(id => ps.bonds[id]?.active && !ps.gd.bond(id)?.noStack);
      if (active.length) {
        const low = active.reduce((m, id) => Math.min(m, ps.layers[id] || 0), Infinity);
        const order = ps.gd.bondIds || [];
        const pick = active.filter(id => (ps.layers[id] || 0) === low)
          .sort((a, b) => order.indexOf(a) - order.indexOf(b))[0];
        const added = ps.addLayers(pick, 8, { requireActive: true, reason: 'hex' });
        results.push({ name: '偏科补课', status: added === 8 ? 'applied' : 'partial', bondId: pick, added });
      }
    }
    // 内部推荐：未装备的干员视为携 2 张进阶卫戍推荐信 → 所属已激活盟约 +4 层
    if (hexOwned(ps, '内部推荐')) {
      const bondIds = new Set();
      for (const piece of ps.board.values()) {
        if (!piece || piece.kind !== 'chess' || (piece.items || []).length) continue;
        for (const b of pieceBonds(ps.gd, piece, ps.m?.rules)) bondIds.add(b);
      }
      const added = {};
      for (const id of bondIds) {
        const n = ps.addLayers(id, 4, { requireActive: true, reason: 'hex' });
        if (n) added[id] = n;
      }
      if (Object.keys(added).length) results.push({ name: '内部推荐', status: 'applied', added });
    }
    // 可露希尔：休整期结束时刚好剩 1 资金 → 再给一个进阶见钱眼开玩偶
    if (hexOwned(ps, '可露希尔的理财计划') && ps.funds === 1) {
      const g = grantFixedHexItems(ps, '可露希尔的理财计划');
      if (g.status === 'applied') ps.dirty();
      results.push({ name: '可露希尔的理财计划', ...g });
    }
    // 兔兔：资金达到 50 时再给一个（每局一次）
    if (hexOwned(ps, '兔兔的理财计划')) {
      const bunny = (s.bunny ||= { done: false });
      if (!bunny.done && ps.funds >= 50) {
        bunny.done = true;
        const g = grantFixedHexItems(ps, '兔兔的理财计划');
        results.push({ name: '兔兔的理财计划', ...g });
      }
    }
    s.prepEndFunds = ps.funds;
    // 重锤回响：维多利亚每跨 25 层里程碑 +5 资金，每回合最多 3 次
    if (hexOwned(ps, '重锤回响')) {
      const milestones = Math.floor((ps.layers.victoriaShip || 0) / 25);
      const h = (s.hammer ||= { paid: milestones });
      if (milestones > h.paid) {
        const times = Math.min(3, milestones - h.paid);
        ps.addFunds(times * 5, { reason: 'hex' });
        h.paid = milestones;
        ps.dirty();
        results.push({ name: '重锤回响', status: 'applied', funds: times * 5, times });
      }
    }
  }
  if (event === 'prepStart') {
    if (hexOwned(ps, CEOBE_DELIVERY_CARD) && round > s.ceobeDeliveryRound) {
      results.push({ name: CEOBE_DELIVERY_CARD, ...grantCeobeDelivery(match, ps) });
    }
    const deepSeaItems = grantHexDeepSeaItems(match, ps);
    if (deepSeaItems) results.push(deepSeaItems);
    const deepSeaOperator = grantDeepSeaOperator(match, ps);
    if (deepSeaOperator) results.push(deepSeaOperator);
    const purse = grantPurse(match, ps, s);
    if (purse) results.push({ name: purse.name, status: 'applied', funds: purse.funds, refreshes: purse.refreshes, pagers: purse.pagers });
    if (s.lastStand?.used && !s.lastStand.paid && round >= s.lastStand.payoutRound) {
      ps.addFunds(12, { reason: 'hex' });
      ps.shop.lucky = Math.max(0, Math.trunc(Number(ps.shop.lucky) || 0)) + 2;
      ps.dirty();
      s.lastStand.paid = true;
      results.push({ name: '名刀司命！', status: 'applied', funds: 12, lucky: 2 });
    }
    // 幸运币：2 回合后再次获得一次幸运刷新
    if (s.luckyCoin && !s.luckyCoin.paid && round >= s.luckyCoin.round + 2) {
      ps.shop.lucky = Math.max(0, Math.trunc(Number(ps.shop.lucky) || 0)) + 1;
      s.luckyCoin.paid = true;
      ps.dirty();
      results.push({ name: '幸运币', status: 'applied', lucky: ps.shop.lucky });
    }
    // 身份证明 / 身份证明+：每个休整期各 1 个身份牌
    for (const name of ['身份证明', '身份证明+']) {
      if (!hexOwned(ps, name)) continue;
      const st = (s.idProof ||= { round: -1 });
      if (st.round === round) continue;
      const g = grantFixedHexItems(ps, name);
      if (g.status === 'applied') { st.round = round; ps.dirty(); }
      results.push({ name, ...g });
    }
    // 理财产品：上回合结束时还有剩余资金 → 盟约之币
    if (hexOwned(ps, '理财产品') && (s.prepEndFunds || 0) > 0 && s.coinRound !== round) {
      const g = grantFixedHexItems(ps, '理财产品');
      if (g.status === 'applied') { s.coinRound = round; ps.dirty(); }
      results.push({ name: '理财产品', ...g });
    }
    // 紧急调度 / 紧急调度+：每 2 个回合 1 张
    if (hexOwned(ps, '紧急调度') || hexOwned(ps, '紧急调度+')) {
      const dp = (s.dispatch ||= { next: match.round + 2 });
      if (round >= dp.next) {
        dp.next = round + 2;
        const name = hexOwned(ps, '紧急调度+') ? '紧急调度+' : '紧急调度';
        const g = grantFixedHexItems(ps, name);
        ps.dirty();
        results.push({ name, ...g });
      }
    }
    // 定向寻访：每个休整阶段 1 个寻呼模块
    if (hexOwned(ps, '定向寻访') && s.pagerRound !== round) {
      const g = grantFixedHexItems(ps, '定向寻访');
      if (g.status === 'applied') { s.pagerRound = round; ps.dirty(); }
      results.push({ name: '定向寻访', ...g });
    }
    // 兔兔：资金达到 50 时再给一个（每局一次）
    if (hexOwned(ps, '兔兔的理财计划')) {
      const bunny = (s.bunny ||= { done: false });
      if (!bunny.done && ps.funds >= 50) {
        bunny.done = true;
        results.push({ name: '兔兔的理财计划', ...grantFixedHexItems(ps, '兔兔的理财计划') });
      }
    }
    // 多国外交政策：休整期开始时若已激活至少 5 个主盟约，将场上所有干员与装备进阶
    if (hexOwned(ps, '多国外交政策') && activeCoreBonds(ps).length >= 5) {
      const dip = (s.diplomacy ||= { done: {} });
      if (dip.lastUpgradeRound !== round) {
        dip.lastUpgradeRound = round;
        const chessUp = [], itemUp = [];
        for (const piece of ps.board.values()) {
          if (!piece) continue;
          if (piece.kind === 'chess') {
            if (ps.promote(piece)) chessUp.push(piece.uid);
            for (const it of piece.items || []) if (ps.upgradeItem(it)) itemUp.push(it.uid);
          }
        }
        for (const piece of ps.hand || []) {
          if (piece?.kind === 'item' && ps.upgradeItem(piece)) itemUp.push(piece.uid);
        }
        ps.recompute();
        ps.dirty();
        results.push({ name: '多国外交政策', status: 'applied', upgradedChess: chessUp.length, upgradedItems: itemUp.length });
      }
    }
    // 老实赚钱很枯燥吧：每个休整期开始送一个驮兽储蓄罐
    if (hexOwned(ps, BORING_MONEY)) {
      const bank = (s.boringBank ||= { round: 0 });
      const id = hexPiggyItemId(ps);
      if (id && bank.round !== round && ps.acquireItem(id, { source: 'hex' })) {
        bank.round = round;
        ps.dirty();
        results.push({ name: BORING_MONEY, status: 'applied', item: id });
      }
    }
    return results;
  }
  if (event !== 'roundStart') return results;
  if (s.invest && !s.invest.paid && round >= s.invest.dueRound) {
    const payout = s.invest.lost * 3;
    ps.addFunds(payout, { reason: 'hex' });
    s.invest.paid = true;
    results.push({ name: '超前投资', status: 'applied', funds: payout });
  }
  if (s.wallStreet && round > s.wallStreet.lastRound) {
    // 2026-11-25：华尔街之狼 每回合固定扣 2 资金（原随机 1~3）
    const amount = 2;
    const deducted = -ps.addFunds(-amount, { reason: 'hex' });
    s.wallStreet.lastRound = round;
    results.push({ name: '华尔街之狼', status: 'applied', deducted });
  }
  if (s.thrifty && round > s.thrifty.selectedRound && round > s.thrifty.lastStart) {
    if (s.thrifty.pending && s.thrifty.lastEnd === round - 1) {
      ps.addFunds(1, { reason: 'hex' });
      ps.shop.freeRefreshes++;
      ps.dirty();
      results.push({ name: '小小运营下', status: 'applied' });
    }
    s.thrifty.pending = false;
    s.thrifty.lastStart = round;
  }
  if (s.slice && !s.slice.done && round > s.slice.lastRound) {
    const tier = Math.min(6, Math.ceil(round / 2));
    const granted = grantRandomChess(match, ps, tier, 1);
    s.slice.lastRound = round;
    if (tier === 6 && granted.length) s.slice.done = true;
    results.push({ name: '人生切片', status: granted.length ? 'applied' : 'partial', granted });
  }
  if (s.stew && round > s.stew.lastStart) {
    // 2026-11-25：每回合资金 2 → 6
    ps.addFunds(6, { reason: 'hex' });
    s.stew.lastStart = round;
    let distribution = null;
    if (!s.stew.distributed && round >= s.stew.selectedRound + 3) {
      const active = Object.keys(ps.bonds).filter(id => ps.bonds[id]?.active).sort();
      distribution = {};
      if (active.length) {
        const total = round * 15, base = Math.floor(total / active.length), remainder = total % active.length;
        active.forEach((id, i) => { distribution[id] = ps.addLayers(id, base + (i < remainder ? 1 : 0), { requireActive: true, reason: 'hex' }); });
      }
      s.stew.distributed = true;
    }
    const distributed = distribution && Object.values(distribution).reduce((sum, n) => sum + n, 0);
    results.push({ name: '文火猛炖', status: distribution && distributed !== round * 15 ? 'partial' : 'applied', distribution });
  }
  // 资金透支扣血（华尔街之狼等回合初扣费）可能把生命打到 0：回合初效果结算完后立即判断淘汰
  if (typeof match.eliminateBroken === 'function' && match.alivePlayers().some((p) => p._debtDeath)) {
    for (const p of match.players.values()) delete p._debtDeath;
    match.eliminateBroken();
  }
  return results;
}

// ── v0.1.7 价格与合并类 ──────────────────────────────────────────────────────
/** 清仓大促销：普通商店与转职商店均按最终装备售价减 1。 */
export function hexEquipmentPriceDelta(ps) {
  return hexOwned(ps, '清仓大促销') ? -1 : 0;
}

/** 商店价格修正：清仓大促销 装备 -1；装备/招募返现 每回合首次购买对应类别免费。 */
export function hexPriceAdjust(ps, slot) {
  if (!slot) return { free: false, delta: 0 };
  const round = ps.m?.round ?? 0;
  const mark = (state(ps).refund ||= { round: -1, chess: false, item: false });
  if (mark.round !== round) { mark.round = round; mark.chess = false; mark.item = false; }
  const delta = slot.kind === 'item' ? hexEquipmentPriceDelta(ps) : 0;
  const card = slot.kind === 'chess' ? '招募返现' : '装备返现';
  const free = !mark[slot.kind] && hexOwned(ps, card);
  return { free, delta };
}

/** 买到手才算用掉「首次免费」。 */
export function markHexBought(ps, kind) {
  if (kind !== 'chess' && kind !== 'item') return;
  const mark = (state(ps).refund ||= { round: -1, chess: false, item: false });
  mark[kind] = true;
}

/** 升级调度中心：千变万化 给一个投机骰子。 */
export function applyHexLevelUp(ps) {
  if (!hexOwned(ps, '千变万化')) return null;
  return grantFixedHexItems(ps, '千变万化');
}

/** 合并（干员三合一 / 装备两合一）：招募返现、装备返现各 +2 资金；我打电话叫人了 再给通讯机。 */
export function applyHexMerge(ps, kind) {
  const out = { funds: 0, granted: [] };
  if (kind === 'chess' && hexOwned(ps, '招募返现')) out.funds += 2;
  if (kind === 'item' && hexOwned(ps, '装备返现')) out.funds += 2;
  if (out.funds) ps.addFunds(out.funds, { reason: 'hex' });
  if (kind === 'chess' && hexOwned(ps, '我打电话叫人了')) {
    const g = grantFixedHexItems(ps, '我打电话叫人了');
    out.granted = g.granted;
  }
  return out;
}
