// server/match/match/endlessGifts.js — Match methods: 无尽恩赐窗口（beta）。
//
// 时机：无尽中每次击败隐秘核心后、进入下一关之前。每人独立 2 选 1（rng 由回合 + 座位派生）。
// 选项效果在点击时立即结算；「再次选择金/彩海克斯」记入个人队列，恩赐窗口关闭后依次为每人打开三选一。
// 窗口关闭回调统一走 offers 的 `w.onClosed`（超时/自动托管也会触发）。

import { HEX_CATALOG } from '../../../shared/hexCatalog.js';
import { createRng, deriveSeed } from '../../sim/rng.js';
import { rollEndlessGifts, applyEndlessGift, ENDLESS_GIFT_OPTIONS } from '../endlessGift.js';

const GIFT_CARDS = HEX_CATALOG.map((card, i) => ({ ...card, id: `hex_${i}` }));

export class MatchEndlessGifts {
  /**
   * 打开恩赐窗口；全员选完（或超时）后调用 next()。
   * 单人无时限，多人沿用「海克斯选择时间」。
   */
  openEndlessGift(next) {
    const alive = this.alivePlayers().filter((p) => !p.left);
    if (!alive.length) { next(); return; }
    const windowSec = this.mode === 'solo' ? 0 : this.globalSettings.hexSelectionSeconds;
    const w = {
      id: 'endless-gift', pluginId: 'endless', at: 'gift', round: this.round, seq: this.offerSeq++,
      slots: ENDLESS_GIFT_OPTIONS, quorum: 'all', offer: { windowSec }, refresh: { perSlot: 0 },
      deadline: windowSec ? this.sched.now() + this.scaled(windowSec * 1000) : 0,
      options: new Map(), picks: new Map(), refreshUsed: new Map(), closed: false,
      endlessGift: true,
      onClosed: () => this._afterEndlessGift(next),
    };
    for (const ps of alive) {
      const rng = createRng(deriveSeed(this.seed, `endless-gift:${this.round}:${ps.seat}`));
      w.options.set(ps.playerId, rollEndlessGifts(this, ps, rng));
      w.refreshUsed.set(ps.playerId, Array(w.slots).fill(0));
    }
    this.offerWin.push(w);
    if (windowSec) this._offerTimers.set(w, this.later(this.scaled(windowSec * 1000), () => this._offerDeadline(w)));
    for (const ps of alive) if (ps.botControlled) this._offerDefault(ps, w);
    this._offerSettleIfDone(w);
    this.markPublic();
  }

  /** 恩赐窗口的一次选择（offers._offerApply 的 gift 分支）。 */
  endlessGiftPick(ps, w, idx) {
    const card = w.options.get(ps.playerId)?.[idx];
    if (!card) return false;
    const res = applyEndlessGift(this, ps, card.id);
    if (!res.ok) {
      this.reportError('endlessGift', new Error(`恩赐结算失败: ${ps.playerId} ${card.id} ${res.reason || ''}`));
      return false;
    }
    this.markPrivate(ps);
    this.markPublic();
    return true;
  }

  /** 恩赐窗口关闭后：先消化金/彩海克斯队列（逐人、逐张），再进入下一关。 */
  _afterEndlessGift(next) {
    const ps = this.alivePlayers().find((p) => (p.endlessGift?.pendingHex || []).length);
    if (ps) {
      const rarity = ps.endlessGift.pendingHex.shift();
      this.openGiftHex(ps, rarity, () => this._afterEndlessGift(next));
      return;
    }
    next();
  }

  /** 指定品质的海克斯三选一（恩赐奖励），不能刷新。 */
  openGiftHex(ps, rarity, next) {
    const options = this.giftHexOptions(ps, rarity);
    if (!options.length) { next(); return; }
    const windowSec = this.mode === 'solo' ? 0 : this.globalSettings.hexSelectionSeconds;
    const w = {
      id: 'endless-gift-hex', pluginId: 'endless', at: 'gift', round: this.round, seq: this.offerSeq++,
      slots: options.length, quorum: 'all', offer: { windowSec }, refresh: { perSlot: 0 },
      deadline: windowSec ? this.sched.now() + this.scaled(windowSec * 1000) : 0,
      options: new Map([[ps.playerId, options]]), picks: new Map(),
      refreshUsed: new Map([[ps.playerId, options.map(() => 0)]]),
      seen: new Map(), rng: new Map(), rarity: new Map(), closed: false,
      hex: true, giftHex: true, onClosed: next,
    };
    this.offerWin.push(w);
    if (windowSec) this._offerTimers.set(w, this.later(this.scaled(windowSec * 1000), () => this._offerDeadline(w)));
    if (ps.botControlled) this._offerDefault(ps, w);
    this._offerSettleIfDone(w);
    this.markPublic();
  }

  /** 指定品质的 3 张可用卡（不足时给实际张数）。 */
  giftHexOptions(ps, rarity) {
    const rng = createRng(deriveSeed(this.seed, `endless-gift-hex:${this.round}:${ps.seat}:${rarity}`));
    const pool = GIFT_CARDS.filter((c) => c.rarity === rarity
      && !c.natural?.fallbackOnly
      && this.hexPickAvailable(ps, c));
    return rng.shuffle(pool.slice()).slice(0, 3);
  }
}
