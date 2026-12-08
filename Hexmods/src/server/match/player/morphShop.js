// server/match/player/morphShop.js — PlayerState methods: the 转职商店 (morph shop) — a prep-side vendor that sells
// every equipment carrying a `giveBondId` (炎国短刀 and its kin, the pieces 变形同构体 can borrow a bond from) at twice
// the shelf price, plus 变形同构体 itself for a flat 10 funds.
// Installed on PlayerState.prototype by server/match/PlayerState.js (a method container: never instantiated; `this` is
// the player state).

import { ERR } from '../../../shared/constants.js';
import { freeSlot } from '../board.js';
import { hexEquipmentPriceDelta } from '../hexEffects.js';
import { OK, fail } from './common.js';

/** 变形同构体 buys for a flat price (the owner's number, 2026-12-04). */
export const MORPH_BODY_PRICE = 10;
/** Every listed equipment costs this multiple of its shelf price. */
export const MORPH_MARKUP = 2;

/**
 * The id of 变形同构体 in this data set: the BOND_GRANT equipment whose own `giveBondId` is empty (it takes the bond of
 * the copy equipped beside it). Resolved rather than hard-coded — the id differs between versions
 * (`chess_item_6_03_e_a` in 规程, `chess_item_6_09_e_a` in the older sets).
 * @param {import('../gamedata.js').GameData} gd
 * @returns {string|null}
 */
export function morphBodyId(gd) {
  const items = gd?.raw?.items;
  if (!items || typeof items !== 'object') return null;
  for (const [id, rec] of Object.entries(items)) {
    if (rec && rec.canGiveBond === true && !rec.giveBondId && rec.itemType === 'EQUIP') return id;
  }
  return null;
}

export class PlayerMorphShop {
  /**
   * `shop.morph` of the private view: every bond-granting equipment, grouped by the bond it grants, each with the
   * 转职商店 price. Groups follow the bond order the rest of the UI uses (identifier, then id).
   * @returns {{ bodyId: string|null, bodyPrice: number, groups: Array<{bondId: string, bondName: string, items: Array<{id: string, name: string, tier: number, price: number}> }> }}
   */
  morphShopView() {
    const items = this.gd?.raw?.items || {};
    const byBond = new Map();
    for (const [id, rec] of Object.entries(items)) {
      if (!rec || rec.itemType !== 'EQUIP' || rec.isGolden) continue;
      // the bond-granting copies only: 变形同构体 itself (canGiveBond) and anything without a giveBondId is not a listing
      if (!rec.giveBondId || rec.canGiveBond) continue;
      const group = byBond.get(rec.giveBondId) || [];
      group.push({ id, name: rec.name || id, tier: Number(rec.tier) || 0, price: this.morphPriceOf(rec) });
      byBond.set(rec.giveBondId, group);
    }
    const groups = [];
    const ids = typeof this.gd?.bondIds?.length === 'number' ? this.gd.bondIds : [...byBond.keys()].sort();
    for (const bondId of ids) {
      const list = byBond.get(bondId);
      if (!list) continue;
      list.sort((a, b) => (a.tier - b.tier) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      groups.push({ bondId, bondName: this.gd.bond(bondId)?.name || bondId, items: list });
    }
    // a data set whose bonds are missing from gd.bondIds still lists its equipment
    for (const [bondId, list] of byBond) {
      if (groups.some((g) => g.bondId === bondId)) continue;
      list.sort((a, b) => (a.tier - b.tier) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      groups.push({ bondId, bondName: this.gd.bond(bondId)?.name || bondId, items: list });
    }
    const bodyPrice = MORPH_BODY_PRICE + hexEquipmentPriceDelta(this);
    return { bodyId: morphBodyId(this.gd), bodyPrice, groups };
  }

  /** Price of a listed equipment after the vendor markup and applicable discount. */
  morphPriceOf(rec) {
    const base = Number.isFinite(rec?.price) ? Math.max(0, Math.trunc(rec.price)) : 0;
    return Math.max(0, base * MORPH_MARKUP + hexEquipmentPriceDelta(this));
  }

  /** A regular hand slot is needed exactly where g.buy needs one. */
  _morphHandFull(kind) {
    return this.equipHand ? this.handSlot(kind) < 0 : freeSlot(this.hand) < 0;
  }

  /** Both purchases end the same way: the bookkeeping of a bought piece. */
  _morphBought(piece, price, itemId) {
    this.stats.buys++;
    this.round.buys++;
    this.m.dispatch(this, 'onBuy', { piece, slot: { kind: 'item', id: itemId, price }, price, kind: 'item' });
    this._afterSpend(price, 'morph');
    this.recompute();
    return OK;
  }

  /** g.morphBody: buy one 变形同构体 at the vendor's body price. */
  buyMorphBody() {
    const g = this._gate(); if (g) return g;
    const id = morphBodyId(this.gd);
    if (!id) return fail(ERR.BAD_TARGET, 'no morph body in this data set');
    if (this._morphHandFull('item')) return fail(ERR.HAND_FULL);
    const price = MORPH_BODY_PRICE + hexEquipmentPriceDelta(this);
    if (!this.canAfford(price)) return fail(ERR.NO_FUNDS);
    this.spend(price);
    // The vendor keeps its own supply: like a displayed shop slot it is never sold out, and a missing copy is
    // recorded as pool debt instead of turning the purchase down (see acquireItem's `displayed`).
    const piece = this.acquireItem(id, { source: 'morph', displayed: true });
    if (!piece) return fail(ERR.SOLD_OUT);
    return this._morphBought(piece, price, id);
  }

  /**
   * g.morphBuy {itemId}: buy one listed equipment at MORPH_MARKUP× its shelf price. Only a listed copy can be bought —
   * no golden upgrades, no 变形同构体, nothing that grants no bond.
   */
  buyMorphItem(itemId) {
    const g = this._gate(); if (g) return g;
    const rec = this.gd.item(itemId);
    if (!rec || rec.itemType !== 'EQUIP' || rec.isGolden || !rec.giveBondId || rec.canGiveBond) return fail(ERR.BAD_TARGET);
    const price = this.morphPriceOf(rec);
    if (this._morphHandFull('item')) return fail(ERR.HAND_FULL);
    if (!this.canAfford(price)) return fail(ERR.NO_FUNDS);
    this.spend(price);
    const piece = this.acquireItem(itemId, { source: 'morph', displayed: true });
    if (!piece) return fail(ERR.SOLD_OUT);
    return this._morphBought(piece, price, itemId);
  }
}
