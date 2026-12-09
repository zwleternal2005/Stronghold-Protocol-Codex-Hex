// server/match/bondsMeta.js — bond member counting, activation tiers and persistent layers (DESIGN §6.3,
// research 02 §2.1–§2.2).
//
// Counting modes (data/bonds.json `countMode`):
//   BOARD            distinct base chess (normal/elite of one operator count once) on the board carrying the bond
//   BOARD_AND_DECK   BOARD + the hand (整备区; the 5 temporary slots do not count) — 远见 / 奇迹 / 投资人
//   BOARD_ALL_CHESS  every elite (精锐) chess on the board, duplicates included — 绝技 (thresholdTemplate *_golden)
// Membership = the chess's own `bonds` + bonds granted by 变形同构体 (an item with `canGiveBond`) worn together with
// an item that has a `giveBondId` (research 02 §2.1).
// Special rules:
//   调和 (maniShip): while active, every CORE bond that already has ≥ 1 real member on the board gets count +1
//                    (one +1 total, research 02 §2.1 [ASSUMED]). Such a state carries `harmony: 1` — the views send it
//                    (bondList: m.private bonds, m.public players[].bonds), so the client's bond popup can say where the
//                    extra count comes from without re-deriving the rule (DESIGN §21.26); the battle input does not
//                    (bondSnapshot).
//   助力 (deputShip): tier 1 needs `thresholds[0]` distinct operators; the upper tiers count operators that differ
//                    in name OR elite state (PRTS 修正).
//   独行 (soloShip, count_threshold_downward): active iff 1 ≤ count ≤ maxCount (distinct 独行 operators).
//   v0.1.7: the static list no longer wins over a hex that lights the bond (hexLitBonds) — 愈合 / 奇迹！/ 真正的奇迹！/
//                    华尔街之狼 force a tier, 不再孤独 / 屠宰与手术 / 深海倾灭 unlock the count-based activation of the
//                    operators they bring.
//   v0.1.8 (owner's call): no ban disables a bond any more. The per-match drawn bans (规程: m.disabledBonds) and the
//                    mode's static inactive list (m.staticInactiveBonds / modeInactiveBonds) only thin the operator
//                    pool (pool.bannedChessForBonds); every bond is computed and stacks normally once its members /
//                    items are there. The views no longer send an `off` list and the strip has no 本局禁用 disc.
// `tier` = number of thresholds reached (downward: 1 when active); `active = tier ≥ 1`.
// Layers (`ps.layers[bondId]`) persist between rounds. Effects require activation.
// 规程 excludes noStack layer balances; covenant retains hidden counts (research 02 §2.2).

import { layerGainRoom } from '../../shared/constants.js';
import { HEX_CATALOG } from '../../shared/hexCatalog.js';
import { ceobeFoodBonds, ceobeFoodTier } from '../../shared/ceobeFood.js';
import { grantedBondsByMorph, ruleOption } from '../../shared/plugins/rules.js';

export const HARMONY_BOND = 'maniShip';
export const DEPUTY_BOND = 'deputShip';
/** 聚合（模组追加的盟约，数据层内部键）；愈合于铿锵战火 让它始终按 1 档激活。 */
export const DOC_BOND = 'docShip';

// v0.2.1 装备 万象 / 无我 改写盟约归属（用户口径，与 server/sim/content/support/index.js 的 unitBonds 同源）：
//   万象 (chess_item_6_13_e_a) → 视为拥有全部副盟约（`isCore !== true`，排除调和，含本局被禁用的盟约）；
//   无我 (chess_item_6_14_e_a) → 不再视为拥有任何盟约（连自己原本的也没有）；
//   两件同时携带 → 万象优先，不做成空集。
export const WUXIANG_ITEM_KEY = 'chess_item_6_13_e';
export const WUWO_ITEM_KEY = 'chess_item_6_14_e';
/** 万象唯一排除的副盟约：调和本身「视为拥有所有主盟约」，给了会一张彩卡点亮全部主盟约。 */
export const WUXIANG_EXCLUDED_BOND = HARMONY_BOND;

/** Registry key of an item (`_a` / `_b` 后缀去掉；与 server/sim/content/support 的 itemKeyOf 同规则)。 */
function itemKeyOf(gd, it) {
  const id = typeof it === 'string' ? it : it && it.id;
  const rec = id != null && gd && typeof gd.item === 'function' ? gd.item(id) : null;
  return String(rec && rec.effectRef != null ? rec.effectRef : (id ?? '')).replace(/_[ab]$/, '');
}

const SUB_BONDS = new WeakMap();
/** 全部副盟约 id（排除调和）。operatorTraits 传的伪 gd 没有 bondIds / raw 时退化为空表。 */
export function subBondIdsOf(gd) {
  const cacheable = gd && typeof gd === 'object';
  if (cacheable) {
    const hit = SUB_BONDS.get(gd);
    if (hit) return hit;
  }
  const all = Array.isArray(gd && gd.bondIds) ? gd.bondIds
    : gd && gd.raw && typeof gd.raw.bonds === 'object' ? Object.keys(gd.raw.bonds) : [];
  const ids = all.filter((id) => id !== WUXIANG_EXCLUDED_BOND && gd && typeof gd.bond === 'function' && !!gd.bond(id) && gd.bond(id).isCore !== true);
  if (cacheable) SUB_BONDS.set(gd, ids);
  return ids;
}

/**
 * Bonds of a chess piece: own bonds ∪ bonds granted by 变形同构体 pairings.
 * @param {import('./gamedata.js').GameData} gd
 * @param {{ id: string, items?: Array<{ id: string }> }} piece
 * @param {Record<string, string>|null} [rules] the room's rule switches; omitted keeps the official pairing
 * @param {{ hexDeepSeaEnabled?: boolean }} [opts] 非普通战斗可剔除永久转化
 * @returns {string[]}
 */
export function pieceBonds(gd, piece, rules = null, { hexDeepSeaEnabled = true } = {}) {
  const c = gd.chess(piece.id);
  const out = c && Array.isArray(c.bonds) ? c.bonds.slice() : [];
  for (const id of ceobeFoodBonds(ceobeFoodTier(piece))) if (!out.includes(id)) out.push(id);
  const items = Array.isArray(piece.items) ? piece.items : [];
  // 万象 / 无我（v0.2.1）：不依赖 gd.raw / gd.bondIds（operatorTraits 的伪 gd 两者都没有）。
  const keys = items.map((it) => itemKeyOf(gd, it));
  if (!keys.includes(WUXIANG_ITEM_KEY) && keys.includes(WUWO_ITEM_KEY)) return [];
  const mode = ruleOption(rules, 'morphPairing');
  for (const b of grantedBondsByMorph(items, (id) => gd.item(id), { mode, bondOk: (id) => !!gd.bond(id) })) {
    if (!out.includes(b)) out.push(b);
  }
  const deepSea = Object.hasOwn(piece.meta || {}, 'hexDeepSea') ? piece.meta.hexDeepSea : piece.hexDeepSea;
  if (hexDeepSeaEnabled && deepSea?.egir === true && !out.includes('egirShip')) out.push('egirShip');
  if (keys.includes(WUXIANG_ITEM_KEY)) for (const id of subBondIdsOf(gd)) if (!out.includes(id)) out.push(id);
  return out;
}

const mergeThresholds = (...lists) => [...new Set(lists.flat().filter(Number.isFinite))].sort((a, b) => a - b);

/**
 * 0.1.7 海克斯点亮的盟约（用户口径：被禁用盟约应当能被海克斯正常激活）。
 * `forced` — 至少按 1 档激活：奇迹！/ 真正的奇迹！/ 华尔街之狼（hexEffectState.forcedBonds）与 愈合于铿锵战火（聚合）。
 * `unlocked` — 按实际人数正常计数激活：不再孤独 / 屠宰与手术 / 深海倾灭 带来的干员（hexEffectState.unlockedBonds）。
 * @param {{ hexPicks?: Array<any>, hexEffectState?: any }} ps
 * @returns {{ forced: Set<string>, unlocked: Set<string>, all: Set<string> }}
 */
export function hexLitBonds(ps) {
  const s = ps?.hexEffectState || {};
  const forced = new Set(Object.keys(s.forcedBonds || {}).filter(id => s.forcedBonds[id]));
  const picks = ps?.hexPicks || [];
  if (picks.some(p => (typeof p === 'string' ? p : p.name) === '愈合于铿锵战火')) forced.add(DOC_BOND);
  const unlocked = new Set(Object.keys(s.unlockedBonds || {}).filter(id => s.unlockedBonds[id]));
  return { forced, unlocked, all: new Set([...forced, ...unlocked]) };
}

/** 按持有卡的声明聚合，未声明 bondChanges 的既有盟约效果沿用目录原文。 */
function hexBondChanges(gd, ps, hexDeepSeaEnabled) {
  const changes = {};
  const names = new Set((ps.hexPicks || []).map(p => typeof p === 'string' ? p : p.name));
  for (const card of HEX_CATALOG) {
    if (!names.has(card.name) || (!hexDeepSeaEnabled && card.name === '深海倾灭')) continue;
    const change = card.bondChanges;
    // 0.2.0：小队增援从 card.operators 改成 card.squad，同样不参与「盟约效果」的注入。
    const bondId = change?.bondId || (!card.operators && !card.squad && gd.bondIds.find(id => gd.bond(id)?.name === card.bond));
    if (!bondId) continue;
    const entry = changes[bondId] ||= { thresholds: [], hexEffects: [] };
    entry.thresholds = mergeThresholds(entry.thresholds, change?.thresholds || []);
    for (const effect of change?.effects || [{ effect: card.effect }]) {
      entry.hexEffects.push({ name: card.name, effect: effect.effect,
        ...(Number.isFinite(effect.threshold) ? { threshold: effect.threshold } : {}) });
    }
  }
  return changes;
}

/**
 * perf: base id / golden flag / bonds of a piece. A piece without items has no morph-granted bonds, so all three depend on its chess
 * record alone (static data): cached per GameData object, a DIY view included (diyGameData returns `Object.create(gd)`, so each view is
 * its own WeakMap key with its own entries). The record check is a second guard: an entry is recomputed when the id resolves to another
 * record than the one it was built from. The cached bond list is frozen (callers only read it); a piece with items is computed afresh
 * as before.
 */
const PIECE_INFO = new WeakMap();
function pieceInfo(gd, p, rules, opts = {}) {
  const deepSea = Object.hasOwn(p.meta || {}, 'hexDeepSea') ? p.meta.hexDeepSea : p.hexDeepSea;
  const cacheable = !(Array.isArray(p.items) && p.items.length) && !deepSea && ceobeFoodTier(p) === undefined;
  if (cacheable) {
    const rec = gd.chess(p.id);
    if (rec) { // the second guard (see above): an entry is valid while the id resolves to the record it was built from
      let m = PIECE_INFO.get(gd);
      if (!m) PIECE_INFO.set(gd, (m = new Map()));
      let r = m.get(p.id);
      if (!r || r.rec !== rec) m.set(p.id, (r = { rec, base: gd.baseIdOf(p.id), golden: gd.isGolden(p.id), bonds: Object.freeze(pieceBonds(gd, p, rules, opts)) }));
      return r;
    }
  }
  return { base: gd.baseIdOf(p.id), golden: gd.isGolden(p.id), bonds: pieceBonds(gd, p, rules, opts) };
}

/**
 * Who carries which bond (computeBonds' and offBondCounts' shared first step): bondId → Set(baseId) on the board / in
 * the hand (the 5 temporary slots never count), bondId → Set(baseId|golden) on the board, and the elite chess on the board.
 */
function membership(gd, ps, opts = {}) {
  const boardChess = [];
  for (const p of ps.board.values()) if (p && p.kind === 'chess') boardChess.push(p);
  const handChess = ps.hand.filter((p) => p && p.kind === 'chess');
  const onBoard = new Map();
  const onBoardVariant = new Map();
  const inHand = new Map();
  const add = (m, bond, key) => { let s = m.get(bond); if (!s) m.set(bond, (s = new Set())); s.add(key); };
  let goldenOnBoard = 0;
  for (const p of boardChess) {
    const { base, golden, bonds } = pieceInfo(gd, p, ps.m?.rules, opts);
    if (golden) goldenOnBoard++;
    for (const b of bonds) { add(onBoard, b, base); add(onBoardVariant, b, `${base}|${golden ? 1 : 0}`); }
  }
  for (const p of handChess) {
    const { base, bonds } = pieceInfo(gd, p, ps.m?.rules, opts);
    for (const b of bonds) add(inHand, b, base);
  }
  return { onBoard, onBoardVariant, inHand, goldenOnBoard };
}

/** A bond's member count by its counting mode (before 调和's +1), with the effects' per-bond count bonus. */
function rawCount(gd, id, mem, ps) {
  const bond = gd.bond(id);
  let count;
  if (bond.countMode === 'BOARD_ALL_CHESS' || bond.thresholdTemplate === 'count_threshold_upward_golden') {
    count = mem.goldenOnBoard;
  } else if (bond.countMode === 'BOARD_AND_DECK') {
    const s = new Set([...(mem.onBoard.get(id) || []), ...(mem.inHand.get(id) || [])]);
    count = s.size;
  } else {
    count = (mem.onBoard.get(id) || new Set()).size;
  }
  const bonus = ps.bondCountBonus || {};
  return Math.max(0, count + (Number.isInteger(bonus[id]) ? bonus[id] : 0));
}

const layersIn = (ps, id, gd) => {
  if (gd.regulationLayers && gd.bond(id)?.noStack) return 0;
  const v = ps.layers && ps.layers[id];
  return Number.isFinite(v) && v > 0 ? v : 0;
};

/**
 * Compute every bond's state for a player. `harmony` (only present when it applies) = the +1 that 调和 added to `count`.
 * @param {import('./gamedata.js').GameData} gd
 * @param {{ board: Map<string, any>, hand: Array<any>, layers: Record<string, number>, bondCountBonus?: Record<string, number>, hexPicks?: Array<any>, hexDeepSeaEnabled?: boolean }} ps
 * @param {{ hexDeepSeaEnabled?: boolean }} [opts] false 时剔除深海转化人数、扩展档位及说明
 * @returns {Record<string, { count: number, active: boolean, tier: number, layers: number, thresholds: number[], hexEffects?: Array<{name: string, effect: string, threshold?: number}>, harmony?: number }>}
 */
export function computeBonds(gd, ps, { hexDeepSeaEnabled = ps.hexDeepSeaEnabled !== false } = {}) {
  const mem = membership(gd, ps, { hexDeepSeaEnabled });
  const changes = hexBondChanges(gd, ps, hexDeepSeaEnabled);
  // v0.1.8（用户口径）：任何禁用都只影响干员供给，盟约本身一律可叠层——抽签禁用（m.disabledBonds）与模式静态列表
  // （m.staticInactiveBonds / modeInactiveBonds）都不再清零档位，也不再从计算里剔除；能凑到人或装备就正常激活。
  const lit = hexLitBonds(ps);
  const effectiveBond = (id) => {
    const bond = gd.bond(id);
    return { ...bond, thresholds: mergeThresholds(thresholdsOf(bond), changes[id]?.thresholds || []) };
  };
  const { onBoard, onBoardVariant } = mem;

  /** @type {Record<string, { count: number, active: boolean, tier: number, layers: number, harmony?: number }>} */
  const out = {};
  const layersOf = (id) => layersIn(ps, id, gd);
  const bonus = ps.bondCountBonus || {};
  const bonusOf = (id) => (Number.isInteger(bonus[id]) ? bonus[id] : 0);

  // first pass: raw counts
  const raw = {};
  for (const id of gd.bondIds) raw[id] = rawCount(gd, id, mem, ps);
  // 调和: +1 to core bonds with ≥ 1 real board member while it is active
  const harmony = gd.bond(HARMONY_BOND) && effectiveBond(HARMONY_BOND);
  const harmonyActive = harmony && raw[HARMONY_BOND] != null && tierFor(harmony, raw[HARMONY_BOND]) >= 1;
  for (const id of Object.keys(raw)) {
    const bond = effectiveBond(id);
    const harmonyBonus = harmonyActive && bond.isCore && (onBoard.get(id)?.size ?? 0) >= 1 ? 1 : 0;
    const count = raw[id] + harmonyBonus;
    let tier = tierFor(bond, count);
    // 被海克斯强制激活（奇迹 / 华尔街 / 愈合的聚合）的盟约至少 1 档；其余一律按实际人数计档。
    if (lit.forced.has(id)) tier = Math.max(1, tier);
    if (id === DEPUTY_BOND && tier >= 1) {
      // upper tiers: operators differing in name OR elite state
      const variants = (onBoardVariant.get(id)?.size ?? 0) + bonusOf(id);
      const th = thresholdsOf(bond);
      let t = 1;
      for (let i = 1; i < th.length; i++) if (variants >= th[i]) t = i + 1;
      tier = t;
    }
    out[id] = { count, active: tier >= 1, tier, layers: layersOf(id), thresholds: bond.thresholds };
    if (changes[id]?.hexEffects.length) out[id].hexEffects = changes[id].hexEffects;
    if (harmonyBonus) out[id].harmony = harmonyBonus;
  }
  return out;
}

/**
 * The bonds this mode never activates (the static inactive list — 标准模拟's 拉特兰 阿戈尔 卡西米尔 灵巧 奥术 奇迹 投资人 突袭
 * 独行 绝技) that the player has members of, counted like computeBonds would (投资人 / 奇迹 with the hand): { [bondId]:
 * { count, layers } }, null when the mode switches nothing off. Only the views use it (bondList `off`) — the strip shows
 * such a bond as a grey 本局禁用 disc instead of leaving the player to wonder why it does nothing (0.1.3).
 * @param {import('./gamedata.js').GameData} gd
 * @param {{ board: Map<string, any>, hand: Array<any>, layers: Record<string, number>, bondCountBonus?: Record<string, number> }} ps
 * @returns {Record<string, { count: number, layers: number }>|null}
 */
/**
 * v0.1.8：盟约不再有「本局禁用」。这个函数保留给视图的调用点（bondList `off`），恒返回 null——静态列表与抽签禁用
 * 现在只把干员移出牌库，拥有成员的盟约照常按人数激活，条带不再出现灰色禁用盘。
 * @returns {null}
 */
export function offBondCounts() {
  return null;
}

/**
 * Ascending member-count thresholds of a bond (fallback: activeCount). perf: one list per bond record (static data), shared by every
 * caller and every match in the process (bondList puts it on the m.private views), so it is frozen: an in-place edit throws instead of
 * changing the bond's tiers for every later match. A caller that needs its own list copies it.
 */
const THRESHOLDS_CACHE = new WeakMap();
export function thresholdsOf(bond) {
  let r = THRESHOLDS_CACHE.get(bond);
  if (r !== undefined) return r;
  if (Array.isArray(bond.thresholds) && bond.thresholds.length) r = bond.thresholds.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  else if (Number.isFinite(bond.activeCount)) r = [bond.activeCount];
  else r = [2];
  THRESHOLDS_CACHE.set(bond, Object.freeze(r));
  return r;
}

/** Tier for a member count (downward bonds: 1 while 1 ≤ count ≤ maxCount). */
export function tierFor(bond, count) {
  const th = thresholdsOf(bond);
  if (bond.thresholdTemplate === 'count_threshold_downward') {
    const max = Number.isFinite(bond.maxCount) ? bond.maxCount : th[0];
    return count >= th[0] && count <= max ? 1 : 0;
  }
  let t = 0;
  for (const n of th) if (count >= n) t++;
  return t;
}

/** Σ layers over active bonds (hidden-core check, 不朽盟约 title). */
export function activatedLayers(bonds) {
  let n = 0;
  for (const b of Object.values(bonds || {})) if (b.active) n += b.layers || 0;
  return n;
}

/**
 * View list for m.private / m.public: bonds with members or layers, active first, then layers desc, then data order.
 * An entry whose count includes 调和's +1 carries `harmony: 1` (both views; absent otherwise). `off` (offBondCounts): the
 * mode-off bonds the player has members of follow, in data order, as `{ bondId, count, active: false, tier: 0, layers,
 * off: true }` — the strip's grey 本局禁用 discs; never in computeBonds, so never in the battle input.
 * `effectOverrides` (commandBondOverrides, effect id → effect id): a listed bond whose own effect is mapped gains
 * `effectId`. A mapped bond with no members, layers or active tier is included as a zero row so the popup can open it;
 * the strip hides that row. A bond `off` will claim is not also given a zero row, and an `off` row never gains `effectId`
 * (it stays the grey 本局禁用 disc). With an empty map the list is unchanged, including on seasons without commands.
 * @param {import('./gamedata.js').GameData} gd
 * @param {ReturnType<typeof computeBonds>} bonds
 * @param {{ full?: boolean, off?: ReturnType<typeof offBondCounts>, tempLayers?: Record<string, number>, effectOverrides?: Record<string, string> }} [opts] 公私均含有效 thresholds/hexEffects，full 另含 countsHand
 */
export function bondList(gd, bonds, { full = false, off = null, tempLayers = {}, effectOverrides = null } = {}) {
  const overrides = effectOverrides && typeof effectOverrides === 'object' ? effectOverrides : {};
  const order = new Map(gd.bondIds.map((id, i) => [id, i]));
  const list = [];
  const listed = new Set();
  const mappedTarget = (bondId) => {
    const target = overrides[gd.bond(bondId)?.effectId];
    return typeof target === 'string' && target && gd.raw.effects?.[target] ? target : null;
  };
  const extras = (e, state = bonds?.[e.bondId]) => {
    const bond = gd.bond(e.bondId);
    const native = bond ? thresholdsOf(bond) : [];
    e.thresholds = [...(state?.thresholds || native)];
    if (state?.hexEffects?.length) e.hexEffects = state.hexEffects.map(effect => ({ ...effect }));
    if (!(gd.regulationLayers && bond?.noStack) && tempLayers[e.bondId] > 0) e.tempLayers = tempLayers[e.bondId];
    if (!e.off) {
      const target = mappedTarget(e.bondId);
      if (target) {
        e.effectId = target;
        const display = gd.raw.effects[target].displayThresholds;
        if (Array.isArray(display) && display.length) {
          e.thresholds = mergeThresholds(display, e.thresholds.filter(n => !native.includes(n)),
            (e.hexEffects || []).map(effect => effect.threshold));
        }
      }
    }
    if (full) e.countsHand = !!(bond && bond.countMode === 'BOARD_AND_DECK');
    return e;
  };
  for (const [bondId, b] of Object.entries(bonds || {})) {
    const noStack = gd.regulationLayers && gd.bond(bondId)?.noStack;
    const layers = noStack ? 0 : b.layers;
    if (!(b.count > 0 || b.active || b.hexEffects?.length || (!noStack && (layers > 0 || tempLayers[bondId] > 0)))) continue;
    const e = { bondId, count: b.count, active: b.active, tier: b.tier, layers };
    if (b.harmony > 0) e.harmony = b.harmony;
    list.push(extras(e));
    listed.add(bondId);
  }
  // Zero rows sort with the live list. Off rows are appended after the sort and stay last.
  if (Object.keys(overrides).length) {
    for (const bondId of gd.bondIds) {
      if (listed.has(bondId) || off?.[bondId]?.count > 0 || !mappedTarget(bondId)) continue;
      list.push(extras({ bondId, count: 0, active: false, tier: 0, layers: 0 }));
    }
  }
  list.sort((a, b) => (b.active - a.active) || (b.layers - a.layers) || ((order.get(a.bondId) ?? 99) - (order.get(b.bondId) ?? 99)));
  if (off) {
    for (const bondId of gd.bondIds) {
      const o = off[bondId];
      if (!o || !(o.count > 0) || (bonds && bonds[bondId])) continue;
      list.push(extras({ bondId, count: o.count, active: false, tier: 0, layers: Number.isFinite(o.layers) && o.layers > 0 ? o.layers : 0, off: true }, o));
    }
  }
  return list;
}

/**
 * The bond states the views show (m.private / m.public players[].bonds, DESIGN §20.15): `bonds` with this round's
 * IN_BATTLE gains of a finished normal battle (`gains` = the result's layerGains, PlayerState.pendingLayerGains, set
 * when the COMBAT phase ends) added the way settle() will add them — at most up to BOND_LAYER_CAP — so the strip of a
 * player (and of a teammate watching him) keeps the layers his battle reached through the 联防 until the settlement
 * makes them persistent. `bonds` itself when there is nothing to add; the persistent state is never touched.
 * @param {ReturnType<typeof computeBonds>} bonds
 * @param {Record<string, number>|null|undefined} gains
 * @param {import('./gamedata.js').GameData|null} [gd]
 */
export function bondsWithGains(bonds, gains, { gd = null, uncap = false } = {}) {
  if (!gains || typeof gains !== 'object') return bonds;
  let out = null;
  for (const [id, n] of Object.entries(gains)) {
    const b = bonds && bonds[id];
    if (!b || (gd?.regulationLayers && gd.bond(id)?.noStack)) continue;
    const add = layerGainRoom(b.layers, Math.floor(Number(n) || 0), { uncap });
    if (!(add > 0)) continue;
    if (!out) out = { ...bonds };
    out[id] = { ...b, layers: (b.layers || 0) + add };
  }
  return out || bonds;
}

/** 战斗快照复制有效 thresholds，供战斗中人数变化重新计算 tier。 */
export function bondSnapshot(bonds) {
  const o = {};
  for (const [id, b] of Object.entries(bonds || {})) o[id] = { count: b.count, active: b.active, tier: b.tier, layers: b.layers,
    ...(b.thresholds ? { thresholds: [...b.thresholds] } : {}) };
  return o;
}
