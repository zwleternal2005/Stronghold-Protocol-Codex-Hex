// server/sim/battle/players.js — Battle methods: players and units: board → field tiles and directions, ally creation
// from the PlayerBattleInput, token defs for an owner's loadout, and the kit / profile / skill setup of a unit.
// Installed on Battle.prototype by server/sim/Battle.js (a method container: never instantiated; `this` is the battle).

import { COLS, BOSS_ROW_OFFSET } from '../constants.js';
import { GEO } from '../../../shared/constants.js';
import { Unit } from '../units.js';
import { normDir, mirrorDir } from '../dir.js';
import { SkillRuntime } from '../skills.js';
import { resolveProfile } from '../professions.js';
import { normalizeToken } from '../simdata.js';
import { isPotential, isCultivate } from '../../../shared/potential.js';
import { CEOBE_FOOD_SKILL_ATTACK_GAIN, ceobeFoodBonds, cleanCeobeFoodStats } from '../../../shared/ceobeFood.js';
import { CEOBE_ID, YAN_SEASONS_CHONGYUE_ID, LATERANO_TWINS_ANGEL_ID, LATERANO_TWINS_ANGEL_ELITE_ID } from '../../../shared/diy.js';
import { setupUnitKit } from '../content/index.js';
import { hasHp } from '../attack.js';
import { installTraitAttackSpeed } from '../content/traitMods.js';
import { installHexBattleHooks, applyHexDeepSeaUnit, initHexDeepSeaPlayer, applyYanSeasonsUnit, applyLateranoTwinsUnit } from './hexmods.js';
import { applyEndlessGiftUnit } from './endlessGift.js';
import { clone } from './util.js';

function promotedBattleDef(def, chessId, tier) {
  if (chessId === CEOBE_ID && Number.isInteger(tier) && tier >= 2 && tier <= 7) {
    return { ...def, tier, bonds: [...new Set([...(def.bonds ?? []), ...ceobeFoodBonds(tier)])] };
  }
  return chessId === YAN_SEASONS_CHONGYUE_ID && tier === 7 ? { ...def, tier: 7 } : def;
}

function installCeobeFood(battle, unit, input) {
  if (unit.def?.id === CEOBE_ID && input.ceobeFoodCollection === true) unit.mem.ceobeFoodCollection = true;
  const { atkPctPerEquip = 0, atkPctDuringSkill = 0, lowHpDamagePct = 0, ...mods } = cleanCeobeFoodStats(input.ceobeFoodStats) ?? {};
  // Stat entries already include the box boost; only the fixed values attached to flags need scaling here.
  const allScale = 1 + (Number.isFinite(input.ceobeFoodBoost) ? Math.max(0, input.ceobeFoodBoost) : 0);
  const scaleOf = (key) => {
    const bonus = input.ceobeFoodSpecialBonuses?.[key];
    return allScale * (1 + (bonus === 0.10 || bonus === 0.20 ? bonus : 0));
  };
  // Equipment is fixed in a battle loadout; consumed food never occupies a slot or counts as equipment.
  if (atkPctPerEquip && unit.items.length) mods.atkPct = (mods.atkPct ?? 0) + atkPctPerEquip * unit.items.length;
  if (Object.keys(mods).length) battle.addBuff(unit, { key: 'item:ceobeFood:stats', persist: true, allowDead: true, mods });
  if (atkPctDuringSkill) unit.mem.ceobeFoodAtkPctDuringSkill = atkPctDuringSkill;
  if (lowHpDamagePct > 0) {
    // damageOutput sees the resolved enemy (not the aimed-at tile) and precedes HP loss. Gauge hits bypass it.
    battle.on('damageOutput', (ctx) => {
      const { source, target } = ctx;
      if (source === unit && target?.side === 'enemy' && target.hp < target.s.maxHp * 0.5) ctx.amount *= 1 + lowHpDamagePct;
    }, { owner: unit });
  }
  if (input.ceobeFoodElementImmune === true) {
    battle.on('elementHit', ({ target, dmg }) => {
      if (target === unit) dmg.cancel = true;
    }, { owner: unit });
  }
  if (input.ceobeFoodBurn === true) {
    const tag = 'item:ceobeFood:burn';
    const burnRatio = 0.02 * scaleOf('ceobeFoodBurn');
    battle.on('damageApplied', ({ source, target, amount, dmg }) => {
      if (source !== unit || target?.side !== 'enemy' || !hasHp(target) || dmg?.tags?.includes(tag)) return;
      battle.dealElementDamage({ source: unit, target, element: 'burn', amount: amount * burnRatio, tags: [tag] });
    }, { owner: unit });
  }
  if (input.ceobeFoodDeployShield === 1) {
    const layers = Math.min(100, scaleOf('ceobeFoodDeployShield'));
    const whole = Math.floor(layers);
    const fraction = layers - whole;
    battle.on('deploy', ({ unit: deployed, move }) => {
      if (deployed !== unit || move) return;
      // Shield consumption is discrete; roll the fractional last layer once per real deployment.
      const shieldHits = whole + (fraction > 0 && battle.rng() < fraction ? 1 : 0);
      battle.addBuff(unit, { key: 'item:ceobeFood:deployShield', shieldHits, visible: true });
    }, { owner: unit });
  }
  if (input.ceobeFoodRepeatSkill === true) unit.mem.ceobeFoodRepeatScale = scaleOf('ceobeFoodRepeatSkill');
  if (input.ceobeFoodSkillAttack === true) {
    const gain = CEOBE_FOOD_SKILL_ATTACK_GAIN * scaleOf('ceobeFoodSkillAttack');
    let attacks = 0;
    battle.on('attack', ({ attacker, targets, isSkill }) => {
      const skill = unit.skill;
      if (attacker !== unit || !unit.alive || !unit.deployed || !targets.length || !skill?.active || !(skill.isTimed || isSkill)) return;
      battle.addBuff(unit, { key: 'item:ceobeFood:skillAttack', persist: true,
        mods: { atkPct: ++attacks * gain } });
    }, { owner: unit });
  }
}

export class BattlePlayers {
  _addPlayer(p) {
    const bossLike = this.kind === 'boss' || this.kind === 'hidden';
    const side = p.side === 'R' ? 'R' : 'L';
    const mirror = bossLike && side === 'R';
    const ps = {
      playerId: p.playerId,
      seat: p.seat ?? this.players.length,
      side,
      colOffset: Number(p.colOffset) || 0,
      rowOffset: p.rowOffset,
      coords: p.coords ?? 'board',
      mirror,
      facing: mirror ? -1 : 1,
      // default direction of this player's units on this field (the FA right side is mirrored: RIGHT ↔ LEFT)
      dir: mirror ? 'LEFT' : 'RIGHT',
      half: mirror || (Number(p.colOffset) || 0) >= 8 ? 'R' : 'L',
      bonds: clone(p.bonds ?? {}),
      bandId: p.bandId ?? null,
      playerEffects: clone(p.playerEffects ?? []),
      lpForBoss: p.lpForBoss ?? null,
      dp: this.flags.dpInfinite ? this.flags.dpMax : this.flags.dpInit,
      units: [],
      input: p,
    };
    for (const [id, bond] of Object.entries(ps.bonds)) if (bond && (this.data.regulationLayers && this.data.rawBond?.(id)?.noStack)) bond.layers = 0;
    if (this.opts.morphPairing === 'plus') ps.morphPairing = 'plus';
    this.players.push(ps);
    this._perPlayer[ps.playerId] = {
      // `killed` / `total` / `leaked` / `perfect` keep the official `counted` reading (DESIGN §5.1); `killedInTotal` /
      // `leakedInTotal` are the HUD capsule's counters of this player's own field (only enemies the round scheduled:
      // spawns.js `_queueSpawn` / `inTotal`, deploy.js), `resolved` is derived from them at result time.
      killed: 0, total: 0, leaked: [], perfect: true, killedInTotal: 0, leakedInTotal: 0,
      layerGains: {}, coins: 0, damageDealt: 0, bossDamage: 0, healingDone: 0, deaths: 0, unitsEnd: [], unitStats: [],
    };
    // Restore the helper's own-battle temporary layers before installing any content. Unite cannot gain more.
    if (this.kind === 'unite' && p.tempLayers && typeof p.tempLayers === 'object') {
      const entries = Object.entries(p.tempLayers).filter(([id, n]) => id && !(this.data.regulationLayers && this.data.rawBond?.(id)?.noStack) && Number.isFinite(n) && n > 0)
        .map(([id, n]) => [id, Math.min(Number.MAX_SAFE_INTEGER, Math.floor(n))]).filter(([, n]) => n > 0);
      if (entries.length) (this._temporaryLayers ||= new Map()).set(ps.playerId, new Map(entries));
    }
    const late = [];
    for (const u of [...(p.units ?? []), ...(p.commandReserves ?? [])]) {
      try {
        const unit = this._createAllyFromInput(ps, u);
        if (unit && unit.kind === 'token' && !unit.ownerUnit && u.ownerUid != null) late.push([unit, u]);
      } catch (e) { this._internalError('createUnit', e); }
    }
    // a token piece listed before its owner (board order is top→bottom) is linked once every unit exists, and takes
    // the owner-level variant (elite owners: `_b` stats) of the owner's loadout (DESIGN §16)
    for (const [t, inp] of late) {
      const owner = ps.units.find((x) => x.kind === 'op' && x.uid === inp.ownerUid);
      if (!owner) continue;
      t.ownerUnit = owner;
      // the appearance follows the owner too, now that the owner is known (docs/SKINS.md; display only)
      t.skin = owner.skin ?? null;
      const def = inp.def ? null : this._tokenDef(inp.tokenId ?? inp.chessId, owner, null);
      if (!def || def === t.def) continue;
      const st = def.stats;
      t.def = def; t.defId = def.id; t.name = def.name; t.rangeGrid = def.rangeGrid;
      Object.assign(t.base, {
        maxHp: st.maxHp, atk: st.atk, def: st.def, res: st.res, aspd: st.aspd, bat: st.bat, blockCnt: st.blockCnt, spRecovery: st.spRecovery,
        tauntLevel: st.tauntLevel, massLevel: st.massLevel, hpRecoveryPerSec: st.hpRecoveryPerSec, cost: st.cost, respawnTime: st.respawnTime,
      });
      t.markDirty();
      t.hp = t.s.maxHp;
    }
    initHexDeepSeaPlayer(this, ps);
  }

  /** Board → field tile for a player (see header). */
  mapTile(ps, row, col, abs = false) {
    if (abs || ps.coords === 'field') return [row, col];
    return this._boardTile(ps, row, col);
  }

  /**
   * Whether field tile (r, c) lies on player `ps`'s own board: the board region GEO.FIELD (rows 9–12, cols 2–10, the
   * tiles its pieces are deployed on) mapped onto this field — the 联防 right-hand helper's +8 columns, the boss field's
   * rows 2–5, the mirrored right half of a pair (whatever coordinates the player's input uses). Never the hand / 临时
   * 整备区 rows of a boss field (rows 0–1, inside BOSS_RECT) nor the other half of a 联防 or boss field. Moves that must
   * stay where the player could deploy read it (乌尔比安's S3 【移动】, kits/ops/chess_char_5_05-ulpia.js); the 突袭
   * landing reads onFieldBoard (any player of this field), with a Raid-only multiplayer boss/hidden exception (§29.13).
   */
  onOwnBoard(ps, r, c) {
    if (!ps) return false;
    let keys = ps._boardKeys;
    if (!keys) {
      keys = ps._boardKeys = new Set();
      for (let br = GEO.FIELD.r0; br <= GEO.FIELD.r1; br++) {
        for (let bc = GEO.FIELD.c0; bc <= GEO.FIELD.c1; bc++) { const [fr, fc] = this._boardTile(ps, br, bc); keys.add(fr * COLS + fc); }
      }
    }
    return keys.has(r * COLS + c);
  }

  /**
   * Whether field tile (r, c) lies on the board of a player standing on this field: onOwnBoard of one of `players`,
   * the players whose units this battle holds (a teammate eliminated before it or playing another field is not one).
   * Both halves on the two-helper 联防 field and on a Final Assault / Hidden Core pair field; the own half only for a
   * lone 联防 helper and on a solo boss field; never a boss field's hand / 临时整备区 rows. The 突袭 landing reads it
   * (bonds/addon/battle.js raidTile — the owner's decision of 2026-10-07, DESIGN §26.1), then separately admits the
   * empty deployment half in multiplayer boss/hidden battles only (§29.13); this general method is unchanged.
   */
  onFieldBoard(r, c) {
    for (const ps of this.players) if (this.onOwnBoard(ps, r, c)) return true;
    return false;
  }

  _boardTile(ps, row, col) {
    const bossLike = this.kind === 'boss' || this.kind === 'hidden';
    let r = row;
    if (ps.rowOffset != null) r = row + ps.rowOffset;
    else if (bossLike && row >= 7) r = row + BOSS_ROW_OFFSET;
    const c = ps.mirror ? (col <= 10 ? COLS - 1 - col : col) : col + ps.colOffset;
    return [r, c];
  }

  /**
   * Board direction → field direction for a player (DESIGN §3): as given (default RIGHT) except on the mirrored Final
   * Assault right side, where RIGHT ↔ LEFT (UP / DOWN unchanged). `abs` / field coordinates are taken as they are.
   */
  mapDir(ps, dir, abs = false) {
    const d = normDir(dir);
    return ps && ps.mirror && !abs && ps.coords !== 'field' ? mirrorDir(d) : d;
  }

  _createAllyFromInput(ps, inp) {
    // coerce (a string row would otherwise concatenate: "10" + -7 → "10-7"); non-integers never deploy
    const row = Number(inp.row), col = Number(inp.col);
    if (!Number.isInteger(row) || !Number.isInteger(col)) { this.log(`bad tile ${inp.row},${inp.col} for ${inp.chessId ?? inp.tokenId}`); return null; }
    const [r, c] = this.mapTile(ps, row, col, !!inp.abs);
    const dir = this.mapDir(ps, inp.dir, !!inp.abs);
    if (inp.kind === 'token') {
      const owner = inp.ownerUid != null ? ps.units.find((x) => x.uid === inp.ownerUid) : null;
      const def = this._tokenDef(inp.tokenId ?? inp.chessId, owner, inp.def);
      if (!def) { this.log(`unknown token ${inp.tokenId}`); return null; }
      // 召唤物皮肤 (docs/SKINS.md): a summon wears the appearance its owner's outfit brings (Unit.skin, display only).
      const u = this._makeAlly(ps, def, 'token', r, c, { uid: inp.uid, ownerUnit: owner, dir, skin: owner?.skin ?? null, mods: inp.mods });
      installCeobeFood(this, u, inp);
      u.carry = inp.carryState ?? null;
      return u;
    }
    // the unit's own loadout (DESIGN §16): an entry without loadout fields is the DEFAULT — never another player's
    // choice for the same chess id in a multi-player field (the per-battle data view maps id-only lookups); `standIn:
    // true` fields the chess as its 补位 stand-in (simdata getStandIn: the stand-in's body, the chess's identity); `diy`
    // fills a 自选 slot with its pick (simdata getDiy: the slot's identity, the operator's body, skill and module);
    // `potential` (潜能 1–6, 0.2.2) composes the def at it (never a stand-in's); `skin` (docs/SKINS.md) is the
    // appearance the owning player chose and rides through to the unit, so every client draws that model (never a rule)
    const lo = { skillIndex: inp.skillIndex ?? null, moduleId: inp.moduleId ?? null };
    if (inp.standIn === true) lo.standIn = true;
    if (inp.diy && typeof inp.diy === 'object') lo.diy = inp.diy;
    if (inp.standIn !== true && isPotential(inp.potential)) lo.potential = inp.potential;
    const baseDef = this.data.getChess(inp.chessId, lo);
    if (!baseDef) { this.log(`unknown chess ${inp.chessId}${lo.diy ? ' (illegal 自选 pick)' : ''}`); return null; }
    // Promotion carries into this field only; never mutate the shared definition or recalculate the base stats.
    const def = promotedBattleDef(baseDef, inp.chessId, inp.tier);
    // a DIY slot has no body of its own (甄选干员): it fights only as a 自选 piece (its `diy` pick)
    if (def.raw?.isDiy && !def.diyFor) { this.log(`自选 slot ${inp.chessId} without a pick`); return null; }
    const u = this._makeAlly(ps, def, 'op', r, c, { uid: inp.uid, dir, skin: inp.skin, mods: inp.mods });
    if (inp.commandReserveFor != null) {
      u.commandReserveFor = inp.commandReserveFor;
      u.deferDeploy = true;
      u.respawnAt = Infinity;
    }
    if (inp.commandLayerCapBonus > 0) u.commandLayerCapBonus = inp.commandLayerCapBonus;
    u.items = [...(inp.items ?? [])];
    installCeobeFood(this, u, inp);
    applyHexDeepSeaUnit(this, u, inp);
    if (inp.itemProgress) u.itemProgress = inp.itemProgress.map(p => ({ ...p }));
    if (inp.garrisonTags) u.garrisonTags = structuredClone(inp.garrisonTags);
    u.carry = inp.carryState ?? null;
    // 练度 (自持有, 0.2.2): the owned operator's ×ATK / ×DEF / ×max HP (units.js Πmul) — never a 补位 stand-in's nor a
    // prototype 自选 pick's (another character than the one the player owns)
    if (isCultivate(inp.cultivate) && !def.standInFor && !def.raw?.diyProto) {
      const mul = typeof this.data.cultivateMul === 'function' ? this.data.cultivateMul(inp.cultivate) : null;
      if (mul) { u.cultivate = inp.cultivate; u.cultMul = Object.freeze({ ...mul }); u.markDirty(); }
    }
    return u;
  }

  /**
   * Token def: an inline def (PlayerBattleInput `def`, spawnToken `opts.def`) as given, else the data record's variant
   * for the owner — `owner` = the owning ally unit (its chess and its selected skill / module: getToken(id,
   * owner.defId, owner.def.loadout), DESIGN §16), a chess id, or null.
   */
  _tokenDef(tokenId, owner, inline) {
    if (inline) return normalizeToken(tokenId, inline);
    if (!this.data.getToken) return null;
    if (owner && typeof owner === 'object') return this.data.getToken(tokenId, owner.defId ?? null, owner.def?.loadout ?? null);
    return this.data.getToken(tokenId, owner ?? null);
  }

  _makeAlly(ps, def, kind, r, c, extra = {}) {
    const st = def.stats;
    const u = new Unit({
      id: ++this._idSeq, side: 'ally', kind, def, defId: def.id, name: def.name, ownerId: ps ? ps.playerId : null,
      uid: extra.uid ?? null, ownerUnit: extra.ownerUnit ?? null, skin: extra.skin ?? null, x: c, y: r, tileR: r, tileC: c,
      dir: extra.dir != null ? normDir(extra.dir) : extra.facing != null ? normDir(extra.facing) : ps ? ps.dir : 'RIGHT',
      base: {
        maxHp: st.maxHp, atk: st.atk, def: st.def, res: st.res, aspd: st.aspd, bat: st.bat, blockCnt: st.blockCnt,
        moveSpeed: 0, spRecovery: st.spRecovery, tauntLevel: st.tauntLevel, massLevel: st.massLevel,
        hpRecoveryPerSec: st.hpRecoveryPerSec, cost: st.cost, respawnTime: st.respawnTime,
      },
    });
    const mods = extra.mods && typeof extra.mods === 'object' ? extra.mods : {};
    const hpMul = Number.isFinite(mods.hpMul) && mods.hpMul > 0 ? mods.hpMul : 1;
    const atkMul = Number.isFinite(mods.atkMul) && mods.atkMul >= 0 ? mods.atkMul : 1;
    u.base.maxHp *= hpMul;
    u.base.atk *= atkMul;
    u.hp = u.base.maxHp;
    u.alive = false;
    u.deployed = false;
    u.items = [];
    u.rangeGrid = def.rangeGrid;
    u.player = ps;
    this.units.push(u);
    this.allyUnits.push(u);
    if (ps) ps.units.push(u);
    return u;
  }

  /**
   * Field an operator that was not on the board (规程 bench switch: 卡西米尔 melee piece, 阿戈尔 any piece).
   * Field tiles, like spawnToken. Does not spend the match hand. Refuses a tile outside the rect, a living unit
   * (`unitAt`, except a 卡尔顿 that `yieldsDeployTile`) or a knocked-out operator (`downOn`). `opts.loadout` is
   * getChess's loadout (null = the record's default); `opts.stats` overwrite base stats before setup. Returns the
   * operator, or null.
   */
  spawnOperator(playerId, chessId, row, col, opts = {}) {
    if (!Number.isInteger(row) || !Number.isInteger(col) || !this.grid.inRect(row, col)) return null;
    const occ = this.unitAt(row, col);
    if ((occ && !this.yieldsDeployTile(occ)) || this.downOn(row, col)) return null;
    const ps = this.getPlayer(playerId);
    if (!ps) return null;
    const def = this.data.getChess(chessId, opts.loadout ?? null);
    if (!def) { this.log(`unknown chess ${chessId}`); return null; }
    const dir = opts.dir != null ? normDir(opts.dir) : ps.dir;
    const u = this._makeAlly(ps, def, 'op', row, col, { uid: opts.uid ?? null, dir, skin: opts.skin ?? null });
    if (opts.stats) for (const [k, v] of Object.entries(opts.stats)) if (Number.isFinite(v)) u.base[k] = v;
    if (Array.isArray(opts.items)) u.items = opts.items.slice();
    // The bond's bench switch provides the owned piece's UID but not its battle input.
    const bench = ps.input.bench;
    if (opts.uid != null && Array.isArray(bench)) {
      const piece = bench.find(p => p?.uid === opts.uid && p.chessId === chessId);
      if (piece) installCeobeFood(this, u, piece);
    }
    this._setupUnit(u, opts.kit ?? null);
    if (!this._deploy(u, { initial: false })) {
      u.removed = true;
      this.offOwner(u);
      return null;
    }
    return u;
  }

  /** Resolve kit/profile/skill for a unit (called by content/index.js; safe to call again). */
  _setupUnit(u, kit = null) {
    if (u.kind === 'op') applyEndlessGiftUnit(this, u);
    if (u.kind === 'op' && !u._hexInstalled) {
      u._hexInstalled = true;
      applyYanSeasonsUnit(this, u);
      applyLateranoTwinsUnit(this, u);
      const picks = u.player?.input?.hexPicks || [];
      // v0.1.3 海克斯：开场 / 持续类效果统一在 hexmods.js，只在持有者自己的战斗里生效；
      // 未选这些卡的对局不安装钩子，保持原执行路径。
      installHexBattleHooks(this, picks);
      const active = Object.values(u.player?.bonds || {}).filter(b => b?.active).length;
      const tiers = { '众志合一': [0.03, 0.005], '众志合一+': [0.05, 0.01], '众志合一++': [0.07, 0.015] };
      let atk = picks.includes('安慰奖') ? 0.01 : 0, hp = 0, pen = 0;
      const insight = u.player?.hexInsightStacks ?? u.player?.input?.hexInsightStacks ?? 0;
      if (insight > 0) this.addBuff(u, { key: 'hex:insight', persist: true, allowDead: true, mods: { atkPct: insight * 0.02 } });
      for (const [name, [stats, pierce]] of Object.entries(tiers)) if (picks.includes(name)) {
        atk += stats * active; hp += stats * active; pen += pierce * active;
      }
      if (atk || hp || pen) this.addBuff(u, { key: 'hex:stats', persist: true, allowDead: true,
        mods: { atkPct: atk, hpPct: hp, defIgnorePct: pen, resIgnorePct: pen } });
      if (picks.includes('低阶调香')) this.on('tick', ({ dt }) => {
        if (u.alive && u.deployed) this.heal({ source: u, target: u, amount: u.s.maxHp * 0.002 * dt });
      }, { owner: u });
    }
    if (!kit) {
      try { kit = setupUnitKit(this, u, this.contentMode); } catch (e) {
        if (e?.contentFault || this.contentFault) throw e;
        this._internalError('setupUnitKit', e);
        kit = null;
      }
    }
    u.kit = kit || {};
    u.profile = resolveProfile(u.def, u.kit.trait || null);
    if (u.defId === LATERANO_TWINS_ANGEL_ID || u.defId === LATERANO_TWINS_ANGEL_ELITE_ID) u.profile.hpDrain = 0;
    if (u.def.untargetable) this.addBuff(u, { key: 'trait:untargetable', flags: { untargetable: true }, persist: true, allowDead: true });
    // abnormal effects a summon holds (tokens.json `abnormal`, PRTS; user playtest #6 item 18): 禁疗 — no heal reaches it;
    // 孤立 ("无法被同阵营选中") — no ally heal or ally selection (auras over a range) reaches it
    const ab = u.def.abnormal;
    if (Array.isArray(ab) && ab.length) {
      const flags = {};
      if (ab.includes('healFree')) flags.noHeal = true;
      if (ab.includes('isolated')) { flags.isolated = true; flags.noHeal = true; }
      if (Object.keys(flags).length) this.addBuff(u, { key: 'trait:abnormal', flags, persist: true, allowDead: true });
    }
    const spec = u.kit.skill || null;
    u.skill = new SkillRuntime(this, u, u.def.skill, spec, u.def.skill?.bb ?? {});
    if (u.profile.install && !u._profInstalled) {
      u._profInstalled = true;
      this._safe(() => u.profile.install(this, u), 'profile.install', u);
    }
    for (const t of u.kit.talents || []) {
      if (t && typeof t.install === 'function') this._safe(() => t.install(this, u), 'talent.install', u);
    }
    if (typeof u.kit.install === 'function') this._safe(() => u.kit.install(this, u), 'kit.install', u);
    // trait lines the ENGINE owns for every operator (content/traitMods.js: the module attack-speed riders whose
    // condition is a pure function of the field — 「攻击范围内存在N名及以上敌人时攻击速度+X」). Runs after kit.install:
    // a kit that implements its own line for this trait is never double-counted — traitMods.js refuses every condition
    // shape a kit already owns (`reason: 'kit'`), and the kits whose line it DOES take over (the two REA-Y ones) had
    // their hand-written copy deleted in the same change. Calling it before kit.install would let a kit's own buff and
    // this rule both land on the same unit.
    if (!u.def.raw?.noOperatorTrait) this._safe(() => installTraitAttackSpeed(this, u), 'traitMods.attackSpeed', u);
    return u.kit;
  }
}
