// server/match/player/economy.js — PlayerState methods: the economy — funds, spending (onSpend), prep-side bond layer
// gains (clamped by layerGainRoom), the shop (onPrice prices, copy-weighted rolls from the shared pool plus the player's
// own 自选 stock — player/diy.js —, freeze) and its intents: g.buy, g.refresh, g.freeze, g.levelUp, g.sell.
// Installed on PlayerState.prototype by server/match/PlayerState.js (a method container: never instantiated; `this` is
// the player state).

import { ERR, PHASE, layerGainRoom } from '../../../shared/constants.js';
import { TARGETED_DRAFT_CHANCES } from '../../../shared/globalSettings.js';
import { ruleOption } from '../../../shared/plugins/rules.js';
import { ceobeFoodRecord, randomCeobeFood, rollCeobeFood } from '../../../shared/ceobeFood.js';
import { createRng, deriveSeed } from '../../sim/rng.js';
import { freeSlot } from '../board.js';
import { computeBonds } from '../bondsMeta.js';
import { OK, fail } from './common.js';
import { syncCommand } from '../bandCommands.js';
import { hexBlocksSellFunds, grantHexDeepSeaItems, hexRefreshSurcharge, resetLuckyBulkChance, rollLuckyRefresh,
  hexAllowsDebt, hexCeobeBondActive, hexDebtFloor, hexPiggyItemId, DEBT_FLOOR, hexPriceAdjust, markHexBought, applyHexLevelUp } from '../hexEffects.js';

export class PlayerEconomy {
  canAfford(n) {
    const v = Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
    if (this.m.globalSettings.infiniteFunds) return true;
    // 老实赚钱很枯燥吧：资金可为负，任何消费都可把资金透支到 -30
    if (hexAllowsDebt(this)) return true;
    return v <= this.funds;
  }

  /**
   * 资金变动的唯一入口（addFunds / spend 共用）。持有「老实赚钱很枯燥吧」时资金最低 -30，
   * 超出部分按等量扣除玩家生命值（用户 2026-11-21 口径）；未持有时仍按原版不低于 0。
   * @param {number} v 正数入账、负数支出
   * @returns {number} 实际变化量
   */
  _applyFunds(v, { reason = '' } = {}) {
    const before = this.funds;
    if (this.m.globalSettings.infiniteFunds) {
      this.funds = 99;
      this.dirty();
      return this.funds - before;
    }
    let next = this.funds + v;
    let overflow = 0;
    const floor = hexDebtFloor(this);
    if (next < floor) {
      overflow = floor - next;
      next = floor;
    }
    this.funds = next;
    if (v > 0) this.stats.fundsGained += v;
    if (overflow > 0) {
      this.lp = Math.max(0, this.lp - overflow);
      this.stats.lpLost += overflow;
      this.m.toast?.(this, 'error', `资金跌破 ${DEBT_FLOOR}，扣除 ${overflow} 点目标生命值`);
      this.m.markPublic?.();
      // 只有真的因透支扣血归零才在本指令结束后淘汰（0 生命的测试夹具不应被误判）
      if (this.lp <= 0) this._debtDeath = true;
    }
    this.dirty();
    return this.funds - before;
  }

  addFunds(n, { reason = '' } = {}) {
    if (!Number.isFinite(n) || n === 0) return 0;
    return this._applyFunds(Math.trunc(n), { reason });
  }

  spend(n) {
    const v = Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
    if (this.m.globalSettings.infiniteFunds) {
      this.stats.gold += v;
      this.round.spent += v;
      this.funds = 99;
      this.dirty();
      return true;
    }
    // 普通玩家：资金不足直接拒绝；老实赚钱很枯燥吧：允许透支（下限由 _applyFunds 处理）
    if (v > this.funds && !hexAllowsDebt(this)) return false;
    this._applyFunds(-v);
    this.stats.gold += v;
    this.round.spent += v;
    return true;
  }

  /** onSpend, dispatched once a payment's action is complete (buy / refresh / levelUp / reward / effect). */
  _afterSpend(amount, reason) {
    syncCommand(this);
    if (!(amount > 0)) return;
    this.m.dispatch(this, 'onSpend', { amount, reason, total: this.stats.gold });
  }

  /**
   * Bond layer gain (prep-side). `requireActive` = "使已激活的【X】层数+N". Returns layers added: at most the room left
   * under BOND_LAYER_CAP (999, shared/constants.js) — a gain at the cap adds 0 and dispatches nothing.
   */
  addLayers(bondId, n, { requireActive = false, reason = '' } = {}) {
    if (!this.gd.bond(bondId) || (this.gd.regulationLayers && this.gd.bond(bondId).noStack) || !Number.isFinite(n) || n <= 0) return 0;
    if (requireActive && !(this.bonds[bondId] && this.bonds[bondId].active)) return 0;
    const before = this.layers[bondId] || 0;
    const add = layerGainRoom(before, Math.floor(n), { uncap: this.m.globalSettings?.bondLayerUncap === true });
    if (add <= 0) return 0;
    this.layers[bondId] = before + add;
    this.recompute();
    // A live prep gain, not a view delta: reconnects and combat-result backfill must not replay the cue.
    if ([PHASE.ROUND_START, PHASE.SP_DRAFT, PHASE.PREP].includes(this.m.phase)) {
      this.m.sendTo(this.playerId, { t: 'm.layer', playerId: this.playerId, bondId, add });
    }
    this.m.dispatch(this, 'onLayers', { bondId, from: before, to: before + add, reason });
    return add;
  }

  _foodShopBasePrice(slot, food) {
    const base = slot.luckyFood ? Math.ceil(food.price / 2) : food.price;
    return Math.max(0, base - (this._ceobeFoodPermanentDiscount ? 1 : 0));
  }

  /** Effective price of a shop slot after onPrice modifiers (never negative). */
  priceOf(slot) {
    if (!slot) return 0;
    const food = slot.kind === 'item' && ceobeFoodRecord(slot.id);
    if (food) {
      const discount = this._ceobeFoodDiscountRound !== this.m.round && this._ownsCeobeFoodLevel(2);
      return Math.max(0, this._foodShopBasePrice(slot, food) - (discount ? 1 : 0));
    }
    const hexAdj = hexPriceAdjust(this, slot);
    const ev = { slot, kind: slot.kind, id: slot.id, price: slot.basePrice };
    this.m.dispatch(this, 'onPrice', ev, { quiet: true });
    const p = Number(ev.price);
    const base = Number.isFinite(p) ? Math.max(0, Math.round(p)) : slot.basePrice;
    if (hexAdj.free) return 0;
    return Math.max(0, base + (slot.kind === 'item' ? hexAdj.delta : 0));
  }

  /** 本次刷新的实际费用：量贩式幸运使其 +1（幸运刷新库存不花资金，不经过这里）。 */
  refreshPriceOf() {
    return Math.max(0, this.gd.refreshPrice + hexRefreshSurcharge(this));
  }

  _rollChessSlot() {
    // the slotted 自选 pieces join the draw once the 调度中心 reaches their slot's level (player/diy.js diyRollEntries)
    const id = this.m.pool.roll(this.m.rngShop, { maxTier: this.shop.level, extra: this.diyRollEntries() });
    return id ? { kind: 'chess', id, basePrice: this.gd.chessPrice(id), frozen: false, sold: false } : null;
  }

  _rollItemSlot() {
    // startRound rolls the shop before recompute, so the cached this.bonds can be one round behind.
    // bondBias therefore calls computeBonds at the roll (no rng). The official rule passes null and
    // does not call it, so the shop's rng stays today's two draws.
    let bias = null;
    if (ruleOption(this.m?.rules, 'shopBias') === 'bondBias') {
      const bonds = computeBonds(this.gd, this);
      bias = new Set();
      for (const [id, st] of Object.entries(bonds)) if (st && st.active) bias.add(id);
    }
    const id = this.m.pool.rollItem(this.m.rngShop, this.shop.level, this.m.itemPool, bias);
    return id ? { kind: 'item', id, basePrice: this.gd.itemPrice(id), frozen: false, sold: false } : null;
  }

  /**
   * Reroll the shop. keepFrozen → frozen unsold slots survive (round start); otherwise everything is rerolled
   * (manual refresh). Slot counts follow the current level.
   *
   * skipBondRefresh → do not spend a queued `shop.bondRefresh` job and do not mark this roll special.
   * [ASSUMED] A 指挥 refresh (`skill_refresh_shop_high_tier` / `skill_refresh_shop_bond_char` /
   * `skill_refresh_shop_board_char`) passes this. No official source says whether that refresh counts as the
   * next garrison `SERVER_GAIN_SPECIAL_REFRESH_BOND_CHAR` roll. The row the player sees is the command's own
   * picks, so spending the charge on it and marking that row special cannot be right. `refreshSeq` still
   * advances, because the row is new. 佩佩's `specialRefreshCharges` is a different counter and is not read
   * here (`markSpecialRefresh` runs only from that band's own manual-refresh hook).
   * When deferFood is set, return eligible natural slot references for processing after the refresh hooks.
   */
  rollShop({ keepFrozen = false, skipBondRefresh = false, deferFood = false } = {}) {
    if (this._consumeTestShop()) return null;
    this.shop.luckyKind = null;
    const { chess: nChess, item: nItem } = this.gd.shopSlots(this.shop.level);
    const old = this.shop.slots;
    const layout = this.shop.layout || { chess: old.length, item: 0 };
    const oldChess = old.slice(0, layout.chess);
    const oldItems = old.slice(layout.chess);
    const keep = (s, kind) => (keepFrozen && s && (s.ceobeFoodOriginal?.kind ?? s.kind) === kind && !s.sold && s.frozen ? { ...s } : null);
    // 食物占用下方干员的原位：和普通卡一样逐格冻结保留、多份可以同时存在。
    const slots = [];
    const fresh = new Set();
    const natural = new Map();
    for (let i = 0; i < nChess; i++) {
      const kept = keep(oldChess[i], 'chess');
      if (kept) slots.push(kept);
      else {
        const slot = this._rollChessSlot();
        slots.push(slot);
        fresh.add(i);
        if (slot) natural.set(i, slot);
      }
    }
    for (let i = 0; i < nItem; i++) slots.push(keep(oldItems[i], 'item') ?? this._rollItemSlot());
    this.shop.slots = slots;
    this.shop.layout = { chess: nChess, item: nItem };
    const directed = this._applyTargetedDraft(fresh, nChess);
    const special = skipBondRefresh ? false : this._applyBondRefresh(fresh, nChess);
    const boring = this._applyBoringMoneyShop();
    const foodCandidates = skipBondRefresh || directed || special || boring ? null : natural;
    for (const s of this.shop.slots) if (s) s.frozen = this.shop.frozen;
    // Every real roll is a new shop row: the client's slots panel plays its refresh animation only when
    // this sequence changes (C# AutoChessStylizedShopSlotsPanel.Render). `specialRefresh` is this roll's
    // one-shot marker; the charge it spends is the bondRefresh queue (`_applyBondRefresh`), never 佩佩's
    // separate armed count (`specialRefreshCharges`, spent by its own manual refresh in markSpecialRefresh).
    // skipBondRefresh forces the marker off, including a true left by the previous roll.
    // [ASSUMED: a fully frozen row is kept unchanged at the round start but the sequence still advances, so the
    // client replays the refresh clip on an unchanged row; "increment only when the row changed" is the
    // alternative and neither has an official source.]
    this.shop.refreshSeq = (Number(this.shop.refreshSeq) || 0) + 1;
    this.shop.specialRefresh = !!special;
    if (!deferFood && foodCandidates?.size) this._rollCeobeFood(foodCandidates);
    this.dirty();
    return foodCandidates;
  }

  /** Only fresh natural chess draws that survived any refresh effects can be covered with food. */
  _rollCeobeFood(candidates) {
    if (!candidates?.size || this.shop.specialRefresh || !hexCeobeBondActive(this)) return;
    const { slots } = this.shop;
    for (const [index, original] of candidates) {
      if (slots[index] !== original || original.kind !== 'chess' || original.sold || original.fixed) continue;
      // Keep normal shop, lucky, and other players' food rolls on separate seeded streams.
      const rng = this._ceobeFoodRng ??= createRng(deriveSeed(this.m.seed, `ceobe-food:${this.seat}`));
      const record = rollCeobeFood(this.gd.tierOf(original.id), rng);
      if (!record) continue;
      slots[index] = this._luckySlot('item', record.id, record.price, { ceobeFoodOriginal: original, frozen: original.frozen });
    }
  }

  /**
   * 定向甄选（this fork，房间全局设置 `targetedDraft`，默认关）：判定表见 `shared/globalSettings.js`
   * 的 `TARGETED_DRAFT_CHANCES`。每次刷新**整体掷一次**骰子，命中后把这次新刷出的**所有干员位**换成该档目标的干员
   * （冻结保留下来的格子不动）。定向抽卡仍走共享池，遵守调度中心等级与剩余副本：抽不到的格子保留原来的普通结果，
   * 不会留下空位。开关关闭时不消耗任何 rng，商店与从前逐位相同。
   * @param {Set<number>} fresh 这次刷新新抽出的干员位下标
   * @param {number} nChess 商店的干员位数量
   */
  _applyTargetedDraft(fresh, nChess) {
    if (this.m.globalSettings?.targetedDraft !== true) return;
    const targets = [...fresh].filter((i) => i < nChess && this.shop.slots[i]);
    if (!targets.length) return;
    const { topBond, secondBond, deployed } = TARGETED_DRAFT_CHANCES;
    const r = this.m.rngShop();
    let filter = null;
    if (r < topBond) filter = this._targetedBondFilter(0);
    else if (r < topBond + secondBond) filter = this._targetedBondFilter(1);
    else if (r < topBond + secondBond + deployed) filter = this._targetedDeployedFilter();
    if (!filter) return;
    for (const i of targets) {
      const id = this.m.pool.roll(this.m.rngShop, { maxTier: this.shop.level, filter, extra: this.diyRollEntries() });
      if (!id) continue;
      this.shop.slots[i] = { kind: 'chess', id, basePrice: this.gd.chessPrice(id), frozen: false, sold: false };
    }
    return true;
  }

  /**
   * 定向甄选 · 「按盟约」那一档的候选谓词：按已激活盟约的当前层数从高到低排名，取第 `rank` 名（0 = 最多）。
   * 层数相同按 id 字典序稳定排序（不掷骰子，保证同一份局面结果可复现）。只有一个激活盟约时「第二多」没有对象，
   * 仍按这一条定向，5% 不落空。
   * @param {number} rank 0 = 最多盟约，1 = 第二多盟约
   * @returns {((cid: string) => boolean)|null} null = 没有任何激活盟约
   */
  _targetedBondFilter(rank) {
    // startRound 先 rollShop 后 recompute，缓存的 this.bonds 可能落后一回合 —— 按当前局面重算（不消耗 rng）
    const bonds = computeBonds(this.gd, this);
    const ranked = [];
    for (const [id, st] of Object.entries(bonds)) {
      if (!st || !st.active) continue;
      const layers = Math.max(0, Math.trunc(Number(this.layers[id] ?? st.layers) || 0));
      ranked.push([id, layers]);
    }
    if (!ranked.length) return null;
    ranked.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const bond = (ranked[rank] || ranked[0])[0];
    return (cid) => {
      const rec = this.gd.chess(cid);
      return !!(rec && Array.isArray(rec.bonds) && rec.bonds.includes(bond));
    };
  }

  /**
   * 定向甄选 · 「已上场」那一档的候选谓词：棋盘上（不包含手牌 / 临时区）已部署干员的基础 id 集合。
   * @returns {((cid: string) => boolean)|null} null = 场上还没有干员
   */
  _targetedDeployedFilter() {
    const ids = new Set();
    for (const p of this.board.values()) if (p && p.kind === 'chess') ids.add(this.gd.baseIdOf(p.id));
    if (!ids.size) return null;
    return (cid) => ids.has(this.gd.baseIdOf(cid));
  }

  /**
   * One special-refresh charge (规程 SERVER_GAIN_SPECIAL_REFRESH_BOND_CHAR): the next roll shows `count` chess of that
   * bond. The charge is consumed even when the filtered roll comes back empty. A queued test shop returns before this
   * (rollShop), so it does not spend a charge. `rollShop({ skipBondRefresh: true })` does not call this either
   * (a 指挥 refresh [ASSUMED]: the shown row is the command's picks). Frozen kept slots are not replaced.
   * @returns {boolean} true when a charge was consumed (this roll is a special refresh)
   */
  _applyBondRefresh(fresh, nChess) {
    const jobs = this.shop.bondRefresh;
    if (!Array.isArray(jobs) || !jobs.length) return false;
    const job = jobs.shift();
    if (!jobs.length) delete this.shop.bondRefresh;
    if (!job || typeof job.bond !== 'string' || !(job.count > 0)) return false;
    const need = Math.floor(job.count);
    const hasBond = (s) => {
      if (!s || s.kind !== 'chess' || !s.id) return false;
      const rec = this.gd.chess(s.id);
      return !!(rec && Array.isArray(rec.bonds) && rec.bonds.includes(job.bond));
    };
    let found = 0;
    for (let i = 0; i < nChess; i++) if (hasBond(this.shop.slots[i])) found++;
    if (found >= need) return true;
    for (let i = nChess - 1; i >= 0 && found < need; i--) {
      if (!fresh.has(i)) continue;
      const cur = this.shop.slots[i];
      if (cur && cur.frozen) continue;
      if (hasBond(cur)) continue;
      const id = this.m.pool.roll(this.m.rngShop, {
        maxTier: this.shop.level,
        filter: (cid) => {
          const rec = this.gd.chess(cid);
          return !!(rec && Array.isArray(rec.bonds) && rec.bonds.includes(job.bond));
        },
        extra: this.diyRollEntries(),
      });
      if (!id) continue;
      this.shop.slots[i] = { kind: 'chess', id, basePrice: this.gd.chessPrice(id), frozen: false, sold: false };
      found++;
    }
    return true;
  }

  // ── v0.1.6 风险经济：老实赚钱很枯燥吧 ─────────────────────────────────────
  /**
   * 每个休整期的首次刷新（含回合开始自动铺店）：整店改为 5 个售价 0 的驮兽储蓄罐 + 1 个普通商品，
   * 低等级商店临时扩到 6 格（用户 2026-11-21 拍板）。每回合只触发一次。
   * @returns {boolean} 本次是否改写了商店
   */
  _applyBoringMoneyShop() {
    if (!hexAllowsDebt(this)) return false;
    const s = (this.hexEffectState ||= {});
    const st = (s.boringShop ||= { round: 0 });
    if (st.round === this.m.round) return false;
    const id = hexPiggyItemId(this);
    if (!id) return false;
    const slots = [];
    for (let i = 0; i < 5; i++) slots.push(this._luckySlot('item', id, 0));
    slots.push(this._rollChessSlot() || this._rollItemSlot());
    this.shop.slots = slots;
    this.shop.layout = { chess: slots.length, item: 0 };
    st.round = this.m.round;
    this.dirty();
    return true;
  }

  // ── v0.1.6 幸运刷新 ──────────────────────────────────────────────────────
  // 幸运商店把干员位与装备位合起来当作一个格子池（用户 2026-11-21 拍板），所以布局临时写成「全部干员位」，
  // 每格自带 kind，商店栏按 kind 分行显示。下一次普通刷新会恢复标准布局。
  _luckyShopTotal() {
    const { chess, item } = this.gd.shopSlots(this.shop.level);
    return Math.max(1, chess + item);
  }

  _luckySlot(kind, id, basePrice = null, extra = null) {
    if (!id) return null;
    const price = Number.isFinite(basePrice)
      ? Math.max(0, Math.trunc(basePrice))
      : (kind === 'chess' ? this.gd.chessPrice(id) : this.gd.itemPrice(id));
    return { kind, id, basePrice: price, frozen: false, sold: false, ...(extra || {}) };
  }

  /** 幸运商店的干员抽取：指定阶优先，抽空后向下兜底，保证不走普通商量的等级上限。 */
  _luckyChessId({ tier = null, maxTier = 6, filter = null } = {}) {
    const pool = this.m.pool, rng = this.m.rngShop;
    if (Number.isInteger(tier)) {
      let id = pool.roll(rng, filter ? { tier, filter } : { tier });
      if (!id && filter) id = pool.roll(rng, { tier });
      if (!id) id = pool.roll(rng, { maxTier: Math.max(tier, maxTier) });
      return id;
    }
    let id = pool.roll(rng, filter ? { maxTier, filter } : { maxTier });
    if (!id && filter) id = pool.roll(rng, { maxTier });
    return id;
  }

  /** 商店可售装备候选。bondId: undefined = 不限；null = 任意可组合盟约的装备；字符串 = 该盟约。 */
  _luckyItemIds({ minTier = 1, maxTier = 6, bondId = undefined } = {}) {
    const out = [];
    for (const [k, list] of Object.entries(this.gd.shopItemsByTier || {})) {
      const t = Number(k);
      if (!(t >= minTier && t <= maxTier)) continue;
      for (const id of list) {
        const rec = this.gd.item(id);
        if (!rec || rec.isGolden || rec.itemType !== 'EQUIP') continue;
        if (bondId === null && !rec.giveBondId) continue;
        if (typeof bondId === 'string' && rec.giveBondId !== bondId) continue;
        if (!this.m.itemPool.canGain(id)) continue;
        out.push(id);
      }
    }
    return out;
  }

  _luckyItemPick(opts) {
    const ids = this._luckyItemIds(opts);
    return ids.length ? this.m.itemPool.pick(this.m.rngShop, ids) : null;
  }

  _luckyItemByName(name) {
    for (const id of Object.keys(this.gd.raw.items || {})) {
      const rec = this.gd.item(id);
      if (rec && rec.name === name && !rec.isGolden && rec.itemType === 'EQUIP') return id;
    }
    return null;
  }

  _luckyChessByName(name) {
    for (const id of Object.keys(this.gd.raw.chess || {})) {
      const rec = this.gd.chess(id);
      if (rec && rec.name === name && !rec.isGolden) return id;
    }
    return null;
  }

  /** 已激活盟约按当前层数从多到少（并列按 id 字典序），与定向甄选同一口径。 */
  _luckyBondRank() {
    const bonds = computeBonds(this.gd, this);
    const ranked = [];
    for (const [id, st] of Object.entries(bonds)) {
      if (!st || !st.active) continue;
      ranked.push([id, Math.max(0, Math.trunc(Number(this.layers[id] ?? st.layers) || 0))]);
    }
    ranked.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return ranked.map(([id]) => id);
  }

  /** 3 阶及以上干员，购买免费（调度中心未到 3 级时只出 3 阶）。 */
  _luckyFreeSlot(maxTier) {
    const id = this._luckyChessId({
      maxTier: 6,
      filter: (cid) => { const t = this.gd.tierOf(cid); return t >= 3 && t <= maxTier; },
    });
    return id ? this._luckySlot('chess', id, 0) : null;
  }

  /** 精锐化干员：实收 2 倍、界面划掉 3 倍（用户口径），不超过调度中心等级。 */
  _luckyEliteSlot() {
    const filter = (cid) => {
      const rec = this.gd.chess(cid);
      return !!rec && !rec.isGolden && !!this.gd.goldenIdOf(cid);
    };
    const id = this.m.pool.roll(this.m.rngShop, { maxTier: this.shop.level, filter });
    if (!id) return null;
    const normal = this.gd.chessPrice(id);
    return this._luckySlot('chess', this.gd.goldenIdOf(id), normal * 2, { strikePrice: normal * 3, luckyElite: true });
  }

  _luckyMorphSlot() {
    const id = this._luckyItemByName('变形同构体');
    return id ? this._luckySlot('item', id) : null;
  }

  /** 可与变形同构体组合的装备：默认不限盟约；显式传入排名时优先对应盟约（错误商店沿用）。 */
  _luckyBondItemSlot(rank = 0, bonds = []) {
    if (bonds.length) {
      const order = rank < bonds.length ? bonds.slice(rank).concat(bonds.slice(0, rank)) : bonds;
      for (const bondId of order) {
        const id = this._luckyItemPick({ bondId });
        if (id) return this._luckySlot('item', id);
      }
    }
    const id = this._luckyItemPick({ bondId: null });
    return id ? this._luckySlot('item', id) : null;
  }

  /** 指定阶干员；给了 bondId 时优先该盟约，抽空后退回同阶任意干员。 */
  _luckyTierSlot(tier, bondId = null) {
    const filter = bondId ? (cid) => !!this.gd.chess(cid)?.bonds?.includes(bondId) : null;
    const id = this._luckyChessId({ tier, filter }) || this._luckyChessId({ maxTier: tier });
    return id ? this._luckySlot('chess', id) : null;
  }

  /** 驮兽储蓄罐：首个免费，之后每格 +2。 */
  _luckyPiggySlot(index) {
    const id = this._luckyItemByName('驮兽储蓄罐');
    return id ? this._luckySlot('item', id, Math.max(0, index) * 2) : null;
  }

  /** 错误商店里的两名固定干员：售价由用户给定（暴躁铁皮 10、优等生 6）。 */
  _luckyFixedChessSlot(name, price) {
    const id = this._luckyChessByName(name);
    return id ? this._luckySlot('chess', id, price, { fixed: true }) : null;
  }

  /** 18/18/19/15/10/10/5/5：只从原先最高的三档调出 5%。 */
  _luckyOutcome() {
    const roll = this.m.rngShop() * 100;
    if (roll < 18) return 'free3';
    if (roll < 36) return 'elite';
    if (roll < 55) return 'morph';
    if (roll < 70) return 'tier5';
    if (roll < 80) return 'tier6';
    if (roll < 90) return 'piggy';
    if (roll < 95) return 'food';
    return 'glitch';
  }

  /** 错误商店后几格：从 1–6 条中随机取一种内容。 */
  _luckyRandomSlot(bonds, maxTier) {
    switch (1 + this.m.rngShop.int(6)) {
      case 1: return this._luckyFreeSlot(maxTier) || this._luckySlot('item', this._luckyItemPick({ minTier: 3 }));
      case 2: return this._luckyEliteSlot();
      case 3: return this._luckyBondItemSlot(0, bonds);
      case 4: return this._luckyTierSlot(5, bonds[0]);
      case 5: return this._luckyTierSlot(6, bonds[0]);
      default: return this._luckyPiggySlot(0);
    }
  }

  /**
   * 生成一次幸运商店（整店替换）。同一档位抽一次，再逐格填内容；抽空的位置退回普通抽取，不留空位。
   * @returns {string} 本次档位键（'free3'|'elite'|'morph'|'tier5'|'tier6'|'piggy'|'food'|'glitch'）
   */
  rollLuckyShop() {
    const kind = this._luckyOutcome();
    const total = kind === 'food' ? 6 : this._luckyShopTotal();
    const bonds = this._luckyBondRank();
    // 3 阶起步；调度中心未达 3 级时也只出 3 阶（用户口径）
    const maxTier = Math.max(3, Math.min(6, this.shop.level));
    const slots = new Array(total).fill(null);
    if (kind === 'food') {
      for (let i = 0; i < total; i++) {
        const food = randomCeobeFood(i + 1, this.m.rngShop);
        slots[i] = this._luckySlot('item', food.id, Math.ceil(food.price / 2), { luckyFood: true, strikePrice: food.price });
      }
    } else if (kind === 'free3') {
      for (let i = 0; i < total; i++) {
        slots[i] = i === total - 1
          ? (this._luckySlot('item', this._luckyItemPick({ minTier: 3 })) || this._luckyFreeSlot(maxTier))
          : this._luckyFreeSlot(maxTier);
      }
    } else if (kind === 'elite') {
      for (let i = 0; i < total; i++) slots[i] = this._luckyEliteSlot();
    } else if (kind === 'morph') {
      for (let i = 0; i < total; i++) {
        slots[i] = i === 0 ? (this._luckyMorphSlot() || this._luckyBondItemSlot()) : this._luckyBondItemSlot();
      }
    } else if (kind === 'tier5' || kind === 'tier6') {
      const tier = kind === 'tier5' ? 5 : 6;
      for (let i = 0; i < total; i++) slots[i] = this._luckyTierSlot(tier, i < 2 ? bonds[i] || bonds[0] || null : null);
    } else if (kind === 'piggy') {
      for (let i = 0; i < total; i++) slots[i] = this._luckyPiggySlot(i);
    } else {
      slots[0] = this._luckyFixedChessSlot('“暴躁铁皮”', 10) || this._luckyTierSlot(5, bonds[0]);
      slots[1] = total > 1 ? (this._luckyFixedChessSlot('盟约·辅助干员', 6) || this._luckyTierSlot(3, bonds[0])) : null;
      for (let i = 2; i < total; i++) slots[i] = this._luckyRandomSlot(bonds, maxTier);
    }
    for (let i = 0; i < total; i++) if (!slots[i]) slots[i] = this._rollChessSlot() || this._rollItemSlot();
    this.shop.slots = slots;
    this.shop.layout = { chess: slots.length, item: 0 };
    this.shop.luckyKind = kind;
    for (const s of slots) if (s) s.frozen = this.shop.frozen;
    this.dirty();
    return kind;
  }

  /**
   * A test match's queued next shop (g.test shop) replaces this roll once and draws no rng. Queued layouts are validated by the command; level upgrades stay blocked until the roll consumes the queue.
   * The defensive fallback handles only corrupted internal state.
   * [ASSUMED] The queue replaces frozen slots too. Absent on a normal match, so this returns false immediately.
   * @returns {boolean} true when the queue was applied
   */
  _consumeTestShop() {
    const queued = this._testShopNext;
    if (this.m.test !== true || !queued) return false;
    this._testShopNext = null;
    const { chess: nChess, item: nItem } = this.gd.shopSlots(this.shop.level);
    const ok = Array.isArray(queued) && queued.length === nChess + nItem && queued.every((s, i) => {
      const kind = i < nChess ? 'chess' : 'item';
      return !!s && s.kind === kind && (kind === 'chess' ? !!this.gd.chess(s.id) : !!this.gd.item(s.id));
    });
    if (!ok) return false;
    const slots = queued.map((s) => ({
      kind: s.kind, id: s.id,
      basePrice: s.kind === 'chess' ? this.gd.chessPrice(s.id) : this.gd.itemPrice(s.id),
      frozen: false, sold: false,
    }));
    this.shop.slots = slots;
    this.shop.layout = { chess: nChess, item: nItem };
    for (const s of slots) if (s) s.frozen = this.shop.frozen;
    this.shop.refreshSeq = (Number(this.shop.refreshSeq) || 0) + 1;
    this.shop.specialRefresh = false;
    this.dirty();
    return true;
  }

  /**
   * The 调度中心's upgrade opens the new level's extra slots at once — EMPTY: no card is drawn into them (a `null` slot).
   * The next roll (a manual refresh or the round start) fills them with the other unfrozen slots; the cards already shown
   * stay where they are (chess slots keep their index, the item slot stays after them). Official: the footage of a 1→2
   * upgrade (bilibili BV1AXwuzdEys 1:39, GitHub #332 / PR #333 by @2321Robin) shows the new slot appear and stay empty, and
   * the texts only name the slots — the tutorial's 休整期 page 「升级后将出现更多的商品栏位」, PRTS 帮助 「增加刷新栏位」 —,
   * never a card that comes with them. 0.2.0 drew a card into each new slot instead (item 19 of the community report of
   * 2026-10-06, 「升级商店获得新的商店位时用新卡补上，而不是空着」, one uncorroborated remark; its follow-on, that the new card
   * follows the freeze toggle, was [ASSUMED]); until then the extra slots waited for the next roll as well.
   */
  _openLevelSlots() {
    const { chess: nChess, item: nItem } = this.gd.shopSlots(this.shop.level);
    const old = this.shop.slots;
    const layout = this.shop.layout || { chess: old.length, item: 0 };
    if (nChess <= layout.chess && nItem <= layout.item) return;
    const chess = old.slice(0, layout.chess);
    const items = old.slice(layout.chess);
    while (chess.length < nChess) chess.push(null); // loop-cap: shopSlots chess max 8
    while (items.length < nItem) items.push(null);
    this.shop.slots = [...chess, ...items];
    this.shop.layout = { chess: chess.length, item: items.length };
  }

  /** Combat start: unfrozen slots are emptied (research 01 A1). */
  clearUnfrozenShop() {
    this.shop.slots = this.shop.slots.map((s) => (s && s.frozen && !s.sold ? s : null));
    this.dirty();
  }

  /**
   * g.buy {slot}. A full regular hand refuses every purchase, also one whose copy would complete a merge at once (PRTS
   * 卫戍协议/帮助 §手牌区 "当常规手牌区全满无空位时，玩家将无法执行使手牌溢出的操作" — "例如招募/购入等通常情况下会增加手牌的
   * 操作"; BWIKI 盟约 "当整备区达到上限后将无法进行涉及到整备区的操作（购买、撤回等）"; GitHub #82: the reporter's first-hand
   * check in the official game, "哪怕是已经有了两个相同干员情况"). Until 0.1.3 such a purchase was let through.
   */
  buy(slotIdx) {
    const g = this._gate(); if (g) return g;
    if (!Number.isInteger(slotIdx) || slotIdx < 0 || slotIdx >= this.shop.slots.length) return fail(ERR.BAD_TARGET);
    const slot = this.shop.slots[slotIdx];
    if (!slot) return fail(ERR.BAD_TARGET);
    if (slot.sold) return fail(ERR.SOLD_OUT);
    const price = this.priceOf(slot);
    if (!this.canAfford(price)) return fail(ERR.NO_FUNDS);
    const handFull = this.equipHand ? this.handSlot(slot.kind) < 0 : freeSlot(this.hand) < 0;
    let piece;
    const food = slot.kind === 'item' && ceobeFoodRecord(slot.id);
    if (food) {
      const original = slot.ceobeFoodOriginal;
      if (!slot.luckyFood && original?.kind !== 'chess') return fail(ERR.BAD_TARGET);
      if (handFull) return fail(ERR.HAND_FULL);
      // Do not pass food to acquireItem or equipment purchase effects: it is not pool stock or equipment.
      piece = this.newPiece('item', food.id);
      if (!this.stow(piece, { allowTemp: false })) return fail(ERR.HAND_FULL);
      if (price < this._foodShopBasePrice(slot, food)) this._ceobeFoodDiscountRound = this.m.round;
      this.spend(price);
      slot.sold = true;
      if (original) {
        original.frozen = slot.frozen;
        this.shop.slots[slotIdx] = original;
      }
    } else if (slot.kind === 'chess') {
      const rec = this.gd.chess(slot.id);
      // a DIY slot sells only as this player's own 自选 piece (a slotted slot's record carries `diyFor`)
      const ignoreBan = slot.fixed === true || slot.ignoreBan === true;
      if (!rec || (rec.isDiy && !rec.diyFor) || (!ignoreBan && this.m.chessExcluded(rec))) return fail(ERR.BAD_TARGET);
      // Already displayed operators stay purchasable after stock runs out (#498; 路标月报#2,
      // BV1eLXXBqEgF 2:50–2:57: nine owned + four shop offers => thirteen owned).
      // acquireChess records every copy, including the deficit; future rolls still exclude empty stock.
      if (handFull) return fail(ERR.HAND_FULL);
      this.spend(price);
      markHexBought(this, slot.kind);
      slot.sold = true;
      piece = this.acquireChess(slot.id, { source: 'buy', ignoreBan });
      // 幸运商店的精锐化干员：直接买入也照常给一次精锐化奖励
      if (slot.luckyElite) this.grantPurchasedEliteReward(piece);
    } else {
      if (!this.gd.item(slot.id)) return fail(ERR.BAD_TARGET);
      // Already displayed equipment stays purchasable after stock runs out (#624, maintainer 2026-10-14).
      // acquireItem records the debt. Future rolls still exclude empty stock. SOLD_OUT is only this slot, already sold.
      if (handFull) return fail(ERR.HAND_FULL);
      this.spend(price);
      markHexBought(this, slot.kind);
      slot.sold = true;
      piece = this.acquireItem(slot.id, { source: 'buy', displayed: true });
    }
    this.stats.buys++;
    this.round.buys++;
    if (!food) this.m.dispatch(this, 'onBuy', { piece, slot, price, kind: slot.kind });
    this._afterSpend(price, 'buy');
    this.recompute();
    return OK;
  }

  refresh() {
    const g = this._gate(); if (g) return g;
    // 幸运刷新库存：独立、免费，且不扣免费刷新次数（用户 2026-11-21 拍板）
    const charge = Math.max(0, Math.trunc(Number(this.shop.lucky) || 0)) > 0;
    const free = !charge && this.shop.freeRefreshes > 0;
    const price = charge || free ? 0 : this.refreshPriceOf();
    if (!charge && !free && !this.canAfford(price)) return fail(ERR.NO_FUNDS);
    if (charge) this.shop.lucky -= 1;
    else if (free) this.shop.freeRefreshes--;
    else this.spend(price);
    // A manual refresh cancels the freeze: the new cards are not frozen (official, the owner's play of 2026-10-14;
    // GitHub #584, DESIGN §32.14.7). A refresh that fails (funds, phase) returns above and leaves the freeze on.
    this.shop.frozen = false;
    // 幸运刷新：库存直接生效；否则由幸运儿 / 量贩式幸运 / 奇迹中的幸运决定这次是否变成幸运刷新
    const verdict = charge ? { lucky: true, source: 'stock' } : rollLuckyRefresh(this.m, this, { free });
    if (charge) resetLuckyBulkChance(this);
    let foodCandidates = null;
    if (verdict.lucky) this.rollLuckyShop();
    else foodCandidates = this.rollShop({ deferFood: true });
    this.stats.refreshes++;
    this.round.refreshes++;
    this.m.dispatch(this, 'onRefresh', { slots: this.shop.slots, free: free || charge, price, lucky: !!verdict.lucky, luckySource: verdict.source || null });
    this._afterSpend(price, 'refresh');
    // Effects may replace a slot or mark the whole refresh special; inspect the final row before rolling food.
    if (foodCandidates?.size) this._rollCeobeFood(foodCandidates);
    this.dirty();
    return OK;
  }

  freeze() {
    const g = this._gate(); if (g) return g;
    this.shop.frozen = !this.shop.frozen;
    for (const s of this.shop.slots) if (s && !s.sold) s.frozen = this.shop.frozen;
    this.dirty();
    return OK;
  }

  levelUp() {
    if (this.m.test === true && this._testShopNext) return fail(ERR.WRONG_PHASE);
    const g = this._gate(); if (g) return g;
    if (this.shop.level >= this.gd.maxShopLevel) return fail(ERR.MAX_LEVEL);
    const price = Math.max(0, this.shop.upgradePrice);
    // 负资金不可用于提升调度中心等级（老实赚钱很枯燥吧），高资金玩家仍按原判据
    if (!this.m.globalSettings.infiniteFunds && this.funds < price) return fail(ERR.NO_FUNDS);
    this.spend(price);
    this.shop.level++;
    this.shop.upgradePrice = this.gd.upgradeBase(this.shop.level) ?? 0;
    this._openLevelSlots();
    this.m.tickerFor('SHOP_LEVEL', [this.name, String(this.shop.level)], { playerId: this.playerId, param: String(this.shop.level) });
    this.m.dispatch(this, 'onLevelUp', { level: this.shop.level, price });
    applyHexLevelUp(this);
    grantHexDeepSeaItems(this.m, this);
    this._afterSpend(price, 'levelUp');
    this.dirty();
    return OK;
  }

  /**
   * g.buySlot: 花资金购买一个额外上阵栏位（整局累计上限 gd.deploySlotMax，默认 9 人，每个 15 资金）。
   * 已购栏位单独记在 deploySlotBought，在部署保底之后叠加，避免被保底吞掉或与 deployCapBonus 重复计算。
   */
  buyDeploySlot() {
    const g = this._gate(); if (g) return g;
    const max = this.gd.deploySlotMax;
    if (this.deploySlotBought >= max) return fail(ERR.MAX_DEPLOY_SLOTS);
    const price = this.gd.deploySlotPrice;
    if (!this.canAfford(price)) return fail(ERR.NO_FUNDS);
    this.spend(price);
    this.deploySlotBought++;
    this.m.dispatch(this, 'onDeploySlot', { bought: this.deploySlotBought, price });
    this._afterSpend(price, 'buySlot');
    this.recompute();
    return OK;
  }

  sell(uid) {
    const g = this._gate(); if (g) return g;
    const loc = this.find(uid);
    if (!loc) return fail(ERR.BAD_TARGET);
    if (loc.piece.kind !== 'chess') return fail(ERR.BAD_TARGET, loc.piece.kind === 'item' ? 'items cannot be sold' : 'tokens cannot be sold');
    const piece = loc.piece;
    // Returned equipment can always wait in the overflow queue, even when all fifteen visible slots are occupied.
    this._detach(loc);
    this.removeTokensOf(piece.uid);
    for (const it of piece.items || []) this.stow(it, { allowTemp: true });
    piece.items = [];
    this.returnCopies(piece);
    const ev = { piece, gain: this.sellPriceOf(piece) };
    this.m.dispatch(this, 'onSold', ev);
    // 花到上头 / 花到上头++：出售干员不再获得资金（文案优先于售价与 onSold 修正）
    const blocked = hexBlocksSellFunds(this);
    const gain = blocked ? 0 : (Number.isFinite(ev.gain) ? Math.max(0, Math.trunc(ev.gain)) : 1);
    this.addFunds(gain, { reason: 'sell' });
    // 再就业回执：每个休整期首次出售干员 +1 次免费刷新
    if ((this.hexPicks || []).some((p) => p.name === '再就业回执')) {
      const s = (this.hexEffectState ||= {});
      const r = (s.rehire ||= { round: 0, used: false });
      if (r.round !== this.m.round) { r.round = this.m.round; r.used = false; }
      if (!r.used) { r.used = true; this.shop.freeRefreshes++; this.dirty(); }
    }
    this.stats.sells++;
    this.round.sells++;
    this.checkItemMerges();
    this.recompute();
    return OK;
  }
}
