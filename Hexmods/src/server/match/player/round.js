// server/match/player/round.js — PlayerState methods: the round lifecycle the match calls — startRound (income, pending
// coins, the shop, summon stacks topped up), endPrep (temp resolved, due reward offers lapse: lapseOffers), eliminate (every copy back to the pool), recompute (legality,
// out-of-range summons, temp pieces into free hand slots, bonds; onActiveBonds when the set of active bonds changed),
// the bond views — and battleInput (the player's PlayerBattleInput: board units with their loadout, their 补位 mark or
// their 自选 pick, carried 联防 state, the reached layers).
// Installed on PlayerState.prototype by server/match/PlayerState.js (a method container: never instantiated; `this` is
// the player state).

import { CEOBE_FOOD_IDS, ceobeFoodBattleInput, ceobeFoodLevel, ceobeFoodState, ceobeFoodTier, isCeobePiece } from '../../../shared/ceobeFood.js';
import { createRng, deriveSeed } from '../../sim/rng.js';
import { boardOrder, pieceDir } from '../board.js';
import { equippedItemProgress } from '../itemProgress.js';
import { garrisonShowTags } from '../showTags.js';
import { syncCommand, commandBattleInput, commandBondOverrides, keepsFunds } from '../bandCommands.js';
import { computeBonds, bondSnapshot, activatedLayers, bondsWithGains, pieceBonds } from '../bondsMeta.js';
import { hexDeepSeaState, hexLateranoTwinsBattleMods, hexYanSeasonsBattleMods, onHexBondsActivated, updateHexLoneWolf, yanSeasonsPromotedTier } from '../hexEffects.js';
import { giftBattleMods } from '../endlessGift.js';

export class PlayerRound {
  startRound(r) {
    this.round = { refreshes: 0, buys: 0, sells: 0, spent: 0, gainedChess: 0, arts: 0 };
    this.pendingLayerGains = null; // settled (or lapsed) at the last SETTLE
    if (r > 1) this.shop.upgradePrice = Math.max(0, this.shop.upgradePrice - 1);
    // onIncome handlers may rewrite ev.income / ev.pending (e.g. 老鲤 withholds R1–R2 income until R3)
    const ev = { round: r, income: this.gd.income(r), pending: this.pendingFunds };
    this.pendingFunds = 0;
    this.m.dispatch(this, 'onIncome', ev);
    const nonNeg = (v) => (Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0);
    const interest = this.m.globalSettings.classicAutoChess ? Math.floor(Math.max(0, this.funds) / 10) : 0;
    this.addFunds(nonNeg(ev.income) + nonNeg(ev.pending) + interest, { reason: 'income' });
    // temp is NOT wiped here: the last prep's deadline resolved what the player could act on (endPrep); what overflowed
    // after it (battle-result grants, SETTLE merges, returned equipment) is shown and usable in this prep (tempDue).
    // Likewise the queued reward offers: the last prep's deadline lapsed the ones the player could act on (endPrep);
    // what is still queued arrived after that (after Ready, at the prep end, in COMBAT / SETTLE) and is shown in this
    // prep, lapsing at its end (offerDue, DESIGN §37.339)
    this.ready = false;
    // summon stacks removed from temp at the last prep deadline come back (PRTS 卫戍协议/帮助 §手牌区); full hand ⇒ temp
    for (const p of [...this.board.values()]) if (p.kind === 'chess') this.grantTokensFor(p);
    this.rollShop({ keepFrozen: true });
    this.shop.frozen = false;
    for (const s of this.shop.slots) if (s) s.frozen = false;
    this.recompute();
  }

  /** Ownership includes the board, bench and temporary storage; bond activation is not required. */
  _ownsCeobeFoodLevel(level) {
    return this._chessLocations().some(({ piece }) => isCeobePiece(piece) && ceobeFoodLevel(ceobeFoodState(piece.meta).exp).level >= level);
  }

  /** Prep XP applies once per round, including to benched or temporarily stored Ceobe. */
  grantCeobePrepXp(round) {
    if (!Number.isSafeInteger(round) || round <= 0 || this._ceobeFoodXpRound === round) return;
    this._ceobeFoodXpRound = round;
    let changed = false;
    for (const { piece } of this._chessLocations()) {
      if (!isCeobePiece(piece)) continue;
      const { exp, tasted } = ceobeFoodState(piece.meta);
      (piece.meta ||= {}).ceobeFood = { exp: Math.min(Number.MAX_SAFE_INTEGER, exp + round), tasted };
      if (ceobeFoodTier(piece) >= 4) this._ceobeFoodPermanentDiscount = true;
      changed = true;
    }
    if (changed) this.recompute();
  }

  /** Grant as food, not as a shop purchase or a pooled equipment acquisition. */
  grantCeobePrepFood(round) {
    if (this._ceobeFoodGiftRound === round) return;
    // Only ownership at the first entry into this round's prep qualifies.
    this._ceobeFoodGiftRound = round;
    if (!this._ownsCeobeFoodLevel(7)) return;
    const rng = this._ceobeFoodGiftRng ??= createRng(deriveSeed(this.m.seed, `ceobe-food-gift:${this.seat}`));
    for (let i = 0; i < 2; i++) {
      const id = CEOBE_FOOD_IDS[Math.floor(rng() * CEOBE_FOOD_IDS.length)];
      this.stow(this.newPiece('item', id), { allowTemp: true });
    }
    this.recompute();
  }

  /**
   * Prep deadline (Match.endPrep, after the <休整期结束时> onPrepEnd effects): the queued reward offers due at this
   * prep lapse; the temp pieces due at it were already resolved before those effects (Match.endPrep, §37.356), so the
   * resolveTemp here finds nothing new — what overflowed or was offered after Ready or during onPrepEnd stays for the
   * next prep, which `prepsEnded` now names.
   */
  endPrep() {
    this.resolveTemp();
    this.lapseOffers();
    this.prepsEnded++;
    for (const uid of [...this._tempDue.keys()]) if (!this.temp.some((p) => p && p.uid === uid)) this._tempDue.delete(uid);
    this.clearUnfrozenShop();
    if (!this.m.globalSettings.classicAutoChess && !keepsFunds(this)) this.funds = 0;
    this.ready = true;
    this.dirty();
  }

  /**
   * Prep deadline: every queued reward offer due at this prep (offerDue ≤ prepsEnded) lapses unpicked — nothing is
   * picked for the player, and a multi-pick offer (规程 促销券 golden: 2 of 6) goes as a whole, its open picks too. The
   * official client tip 「晋级的特殊奖励无法被刷新、冻结，也不会保留至下一回合」 (autoChessData.gameTipsList, every season)
   * names the promotion reward; the strategies' special refreshes and the item / 调度中心 offers follow it [ASSUMED]
   * (the owner's decision of 2026-11-22, DESIGN §37.339 — it reverses the keep-until-picked rule of §32.14.32). Offers
   * queued after the player could no longer act in this prep (after Ready, during onPrepEnd) wait for the next prep
   * [ASSUMED: the tip does not cover them].
   * The Final Assault and Hidden Core preps end the same way [ASSUMED, as before].
   */
  lapseOffers() {
    const kept = this.offers.filter((o) => this.offerDue(o) > this.prepsEnded);
    if (kept.length === this.offers.length) return;
    this.offers = kept;
    this.dirty();
  }

  // `effects` are kept: a 信标 gift still pending is delivered to the teammate at the next round start (builtin_gift is
  // flagged afterElimination — GitHub #86); nothing else of an eliminated player is dispatched.
  eliminate(round) {
    delete this.tempLayers;
    this.alive = false;
    this.ready = false;
    this.eliminatedRound = round;
    const all = [];
    for (const p of this.board.values()) all.push(p);
    for (const p of this.hand) if (p) all.push(p);
    for (const p of this.temp) if (p) all.push(p);
    for (const p of all) {
      this.returnCopies(p);
      if (p.kind === 'item') this.releaseItemStock(p);
      for (const it of p.items || []) this.releaseItemStock(it);
    }
    this.board.clear();
    this.hand.fill(null);
    this.temp.fill(null);
    this._tempDue.clear();
    this.offers = [];
    this.bounties = [];
    this.personalChoice = null;
    this.shop.slots = [];
    this.funds = this.m.globalSettings.infiniteFunds ? 99 : 0;
    this.pendingFunds = 0;
    this.recompute();
  }

  recompute() {
    this.deployMap(); // a change of the deploy field (a boss round's prep) marks the legality stale
    if (this._legalityStale) this._evictIllegal();
    this._liftOutOfRange();
    // a free regular hand slot pulls a temp piece in (PRTS 卫戍协议/帮助 §手牌区 "常规手牌区出现空位时自动移入")
    this._fillHandFromTemp();
    // the states the last recompute stored: the change since then is reported once (_reportActiveBonds)
    const before = this.bonds;
    // Drop obsolete hidden counts, including pending reports and the temporary ledger, before rebuilding views.
    for (const id of this.gd.bondIds) if (this.gd.regulationLayers && this.gd.bond(id)?.noStack) {
      for (const ledger of [this.layers, this.pendingLayerGains, this.tempLayers]) if (ledger) delete ledger[id];
    }
    this.bonds = computeBonds(this.gd, this);
    syncCommand(this);
    this.dirty();
    this._reportActiveBonds(before, this.bonds);
    updateHexLoneWolf(this);
  }

  /**
   * onActiveBonds (docs/META.md §2.2): the set of active bonds differs between `before` and `after` — every path that
   * changes what the bonds count ends in recompute (a board edit in prep: place, move, swap, withdraw; buys, sells,
   * merges, transformations, temp moves, equipment, effects, an eviction). Bonds that light up pay their owed layer
   * milestones at once (维多利亚's hammers, 远见 / 奇迹's funds — the maintainer's report of 2026-10-15). Each recompute
   * reports the difference to the previous computed state, so a handler's own recompute (a hammer's onGain) reports
   * only what changed after it, and nothing twice. Never for an eliminated player (eliminate clears the board) nor a
   * detached copy (preview.js previewPlayer).
   */
  _reportActiveBonds(before, after) {
    if (!this.alive || typeof this.m.dispatch !== 'function') return;
    if (this.m.players && this.m.players.get(this.playerId) !== this) return;
    const activated = [];
    const deactivated = [];
    for (const id of this.gd.bondIds) {
      const was = !!(before && before[id] && before[id].active);
      const is = !!(after && after[id] && after[id].active);
      if (is && !was) activated.push(id);
      else if (was && !is) deactivated.push(id);
    }
    if (activated.length || deactivated.length) {
      this.m.dispatch(this, 'onActiveBonds', { activated, deactivated });
      // 多国外交政策（v0.2.1）：每首次激活一个主盟约 → 1 个变形同构体 + 1 件该盟约的转职装备。
      // 发装备会再走一次 recompute → 这里用一个重入标记挡住，避免嵌套发奖。
      if (activated.length && !this._hexBondsBusy) {
        this._hexBondsBusy = true;
        try {
          onHexBondsActivated(this.m, this, activated);
        } finally {
          this._hexBondsBusy = false;
        }
      }
    }
  }

  activatedLayers() { return activatedLayers(this.bonds); }

  /**
   * The bond states the views show (m.private bonds, m.public players[].bonds): the computed states plus the pending
   * in-battle gains of this round's finished normal battle (bondsMeta.bondsWithGains). The 联防 field fights with them too
   * (battleInput `reached`); no other rule reads them.
   */
  bondsView() { return bondsWithGains(this.bonds, this.pendingLayerGains, { gd: this.gd, uncap: this.m.globalSettings?.bondLayerUncap === true }); }

  /**
   * `reached`: the bonds carry the layers this round's own combat reached (bondsView: the pending in-battle gains, capped
   * like settle()) — the 联防 field (unite.js; PRTS 卫戍协议/帮助 §联防阶段 "将以其阵地当前的状态", [ASSUMED] the current
   * state includes those layers, as the strip shows them). The gains stay pending: settle() adds them once.
   */
  battleInput({ side = 'L', colOffset = 0, carry = null, reached = false, kind = 'normal' } = {}) {
    const deepSeaEnabled = kind === 'normal' && this.hexPicks?.some(p => p.name === '深海倾灭');
    // a terrain change not yet followed by a recompute (a content hook at the prep end) never fields an illegal board
    this.deployMap();
    if (this._legalityStale) this.recompute();
    const units = [];
    for (const { r, c, piece } of boardOrder(this.board)) {
      if (piece.kind === 'chess') {
        const u = { uid: piece.uid, kind: 'chess', chessId: piece.id, row: r, col: c, dir: pieceDir(piece), items: (piece.items || []).map((i) => i.id) };
        Object.assign(u, ceobeFoodBattleInput(piece));
        const promotedTier = ceobeFoodTier(piece) ?? yanSeasonsPromotedTier(piece);
        if (promotedTier !== undefined) u.tier = promotedTier;
        const deepSea = deepSeaEnabled && hexDeepSeaState(piece.meta?.hexDeepSea);
        if (deepSea) u.hexDeepSea = deepSea;
        const progress = equippedItemProgress(this, piece);
        if (progress) u.itemProgress = progress;
        const tags = garrisonShowTags(this, piece);
        if (tags) u.garrisonTags = tags;
        const pick = this.diyPickOf(piece.id);
        if (pick) {
          // 0.2.0 自选编队: a slotted DIY slot fights as its pick (sim getChess(id, { diy }): the operator's body, the pick's
          // skill and module — no loadout fields, docs/SIM.md §12)
          u.diy = { charId: pick.charId, skillIndex: pick.skillIndex, uniEquipId: pick.uniEquipId };
        } else if (this.fieldsStandIn(piece.id)) {
          // 0.2.0 补位: a chess this player does not own fights as its stand-in (sim getChess(id, { standIn: true }): the
          // backup skill / module — no loadout fields, docs/SIM.md §12)
          u.standIn = true;
        } else {
          // DESIGN §16: the equipped skill / module (elite only) from the loadout (defaults when absent)
          const lo = this.loadoutFor(this.gd.chess(piece.id));
          u.skillIndex = lo.skillIndex;
          u.moduleId = lo.moduleId;
        }
        // 0.2.2: the potential / 练度 of an operator the player owns (the chess as itself, an owned 自选 pick — the player's
        // 干员调配 settings, 潜能 6 / 精英2 Lv.60 by default and for bots; never a stand-in's nor a prototype pick's)
        const cv = u.standIn ? null : this.cultivationFor(this.gd.chess(piece.id));
        if (cv) { u.potential = cv.potential; u.cultivate = cv.cultivate; }
        // 皮肤 (docs/SKINS.md): the appearance this player wears for the operator the piece fields, carried into the sim
        // so it reaches Unit.skin and the snapshot every client draws from. A 自选 slot's own record has no charId (its
        // appearance is the PICK's operator), so the pick's operator decides the key first.
        const skinId = this.skinFor(this.gd.chess(piece.id), pick ? pick.charId : null);
        if (skinId) u.skin = skinId;
        if (carry && carry.has(piece.uid)) u.carryState = carry.get(piece.uid);
        units.push(u);
      } else if (piece.kind === 'token') {
        const u = { uid: piece.uid, kind: 'token', tokenId: piece.id, row: r, col: c, dir: pieceDir(piece), ownerUid: piece.ownerUid };
        if (carry && carry.has(piece.uid)) u.carryState = carry.get(piece.uid); // 联防: { sp } (unite.js)
        units.push(u);
      }
    }
    let bonds = reached ? this.bondsView() : this.bonds;
    if (kind !== 'normal' && this.hexPicks?.some(p => p.name === '深海倾灭')) {
      const view = Object.create(this);
      const original = p => p?.meta?.hexDeepSea ? { ...p, meta: { ...p.meta, hexDeepSea: undefined } } : p;
      view.board = new Map([...this.board].map(([key, p]) => [key, original(p)]));
      view.hand = this.hand.map(original);
      view.hexPicks = this.hexPicks.filter(p => p.name !== '深海倾灭');
      bonds = computeBonds(this.gd, view);
      if (reached) bonds = bondsWithGains(bonds, this.pendingLayerGains, { gd: this.gd, uncap: this.m.globalSettings?.bondLayerUncap === true });
    }
    const bandProgress = this.bandProgressView();
    const yanSeasons = kind === 'normal' && hexYanSeasonsBattleMods(this);
    const lateranoTwins = kind === 'normal' && hexLateranoTwinsBattleMods(this, units);
    const input = {
      playerId: this.playerId,
      seat: this.seat,
      side,
      colOffset,
      units,
      ...commandBattleInput(this, units),
      bonds: bondSnapshot(bonds),
      ...(yanSeasons || lateranoTwins ? { hexMods: { ...(yanSeasons ? { yanSeasons } : {}), ...(lateranoTwins ? { lateranoTwins } : {}) } } : {}),
      ...(deepSeaEnabled ? { hexDeepSeaEnabled: true } : kind !== 'normal' ? { hexDeepSeaEnabled: false } : {}),
      ...(this.hexPicks?.length ? { hexPicks: this.hexPicks.map(p => p.name) } : {}),
      // 无尽恩赐（beta）：全属性 / 全能穿透 / 伤害转弱点，只在本人的战斗里生效
      ...(giftBattleMods(this) ? { endlessGift: giftBattleMods(this) } : {}),
      // 魔王冠冕：当前总加成随完美/非完美作战浮动，战斗开场按此值重新应用（整局累计）。
      ...(this.hexEffectState?.crown ? { hexCrown: Math.max(15, Number(this.hexEffectState.crown.pct) || 50) } : {}),
      ...(this.counters['hex:insight:active'] ? { hexInsightStacks: (this.counters['hex:insight:stacks'] || 0)
        + (reached && this.bonds.visiShip?.active ? Math.max(0, Math.floor((this.bondsView().visiShip?.layers || 0) / 10) - (this.counters['hex:insight:paid'] || 0)) : 0) } : {}),
      bandId: this.bandId,
      // v0.1.3「背水一战」：战斗内需要当前与初始玩家生命判断 50% 阈值
      lp: this.lp,
      startLp: this.gd.startLp(this.bandId),
      ...(bandProgress ? { bandProgress } : {}),
      playerEffects: this.effects.filter((e) => e.battle !== false).map((e) => ({
        id: e.id, key: e.key ?? null, source: e.iconKind ?? null, params: e.params ?? null, counter: e.counter ?? null, data: e.data ?? null,
      })),
      deviceOverrides: { ...this.deviceOverrides },
    };
    // 规程 bench summons also need the stats of any fed hand piece they might deploy.
    const bench = regulationBench(this, deepSeaEnabled, bonds);
    if (bench) input.bench = bench;
    return input;
  }
}

const SWITCH_EFFECTS = new Set([
  'act3autochess_gar_effect_switchcharinhand[trigger]',
  'act3autochess_gar_effect_switchhand_triggergar',
]);

function boardNeedsBench(ps) {
  for (const { piece } of boardOrder(ps.board)) {
    if (!piece || piece.kind !== 'chess') continue;
    const rec = ps.gd.chess(piece.id);
    const gids = rec && rec.garrisonIds;
    if (!Array.isArray(gids)) continue;
    for (const gid of gids) {
      const g = ps.gd.garrison(gid);
      if (g && SWITCH_EFFECTS.has(g.effectKey)) return true;
    }
  }
  return false;
}

/** Hand chess the switch garrisons may summon. Same loadout fields as a board unit. Rightmost is the highest index. */
function regulationBench(ps, deepSeaEnabled, bonds) {
  const egirEffect = ps.gd.bond('egirShip')?.effectId;
  const egirSwitch = bonds.egirShip?.active && (commandBondOverrides(ps)[egirEffect] || egirEffect) === 'bondeffect_egir_2';
  // The Kazimierz switch normally needs only hand-piece IDs, but fed pieces also need their stat data.
  const kazimierzFood = bonds.kazimierzShip?.active && ps.hand.some(p => Object.keys(ceobeFoodBattleInput(p)).length > 0);
  if (!deepSeaEnabled && !egirSwitch && !kazimierzFood && !boardNeedsBench(ps)) return null;
  const bench = [];
  for (let i = 0; i < ps.hand.length; i++) {
    const piece = ps.hand[i];
    if (!piece || piece.kind !== 'chess') continue;
    const rec = ps.gd.chess(piece.id);
    const u = {
      uid: piece.uid, kind: 'chess', chessId: piece.id, idx: i, dir: pieceDir(piece),
      items: (piece.items || []).map((it) => it.id),
      bonds: pieceBonds(ps.gd, deepSeaEnabled ? piece : { ...piece, meta: { ...piece.meta, hexDeepSea: undefined } }, ps.m.rules),
    };
    Object.assign(u, ceobeFoodBattleInput(piece));
    const ceobeTier = ceobeFoodTier(piece);
    if (ceobeTier !== undefined) u.tier = ceobeTier;
    const deepSea = deepSeaEnabled && hexDeepSeaState(piece.meta?.hexDeepSea);
    if (deepSea) {
      u.hexDeepSea = deepSea;
      if (deepSea.egir && !u.bonds.includes('egirShip')) u.bonds.push('egirShip');
    }
    const progress = equippedItemProgress(ps, piece);
    if (progress) u.itemProgress = progress;
    const tags = garrisonShowTags(ps, piece);
    if (tags) u.garrisonTags = tags;
    const pick = ps.diyPickOf(piece.id);
    if (pick) {
      u.diy = { charId: pick.charId, skillIndex: pick.skillIndex, uniEquipId: pick.uniEquipId };
    } else if (ps.fieldsStandIn(piece.id)) {
      u.standIn = true;
    } else {
      const lo = ps.loadoutFor(rec);
      u.skillIndex = lo.skillIndex;
      u.moduleId = lo.moduleId;
    }
    const cv = u.standIn ? null : ps.cultivationFor(rec);
    if (cv) { u.potential = cv.potential; u.cultivate = cv.cultivate; }
    const skinId = ps.skinFor(rec, pick ? pick.charId : null);
    if (skinId) u.skin = skinId;
    bench.push(u);
  }
  return bench;
}
