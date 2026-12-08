// server/sim/battle/hexmods.js — v0.1.3 新增海克斯的战斗内效果。
//
// 生效范围（用户 2026-11-17 确认）：海克斯只作用于持有者自己的战斗。这里的每个效果都从
// `unit.player.input.hexPicks` 读取（该玩家自己的选择），联合 / 联防的继承状态走 run 外的
// `carryState`。深海倾灭另外检查 kind === 'normal' 与玩家 hexDeepSeaEnabled，隔离永久成长和转化。
//
// 开场类在 battleStart 统一结算（需要全队列信息：干员数、相邻、玩家生命）；持续类挂在
// hpChanged / skillStart / attack / tick 上。深海倾灭通过 battleEnd 只输出本场持久增量。
import * as S from '../content/support/index.js';
import { hasHp } from '../attack.js';
import { weaknessType, WEAKNESS_PRIORITY } from '../content/garrisons/battle.js';
import {
  YAN_SEASONS_CARD, YAN_SEASONS_CHONGYUE_ID, LATERANO_TWINS_CARD, LATERANO_TWINS_LEMUEN_CHAR,
  LATERANO_TWINS_ANGEL_ID, LATERANO_TWINS_ANGEL_ELITE_ID,
} from '../../../shared/diy.js';
import {
  LATERANO_TWINS_BULLETS_PER_LAYER, LATERANO_TWINS_ATK_PER_LAYER, LATERANO_TWINS_ASPD_PER_LAYER,
  LATERANO_TWINS_AMMO_PER_LAYER, LATERANO_TWINS_PIERCE_PER_BULLET, LATERANO_TWINS_TRUE_PER_BULLET,
} from '../../../shared/hexCatalog.js';

const OP = 'op';
const ALLY = 'ally';
const LONG = 1e9; // 「持续本场」用的等价无限时长（避免 Infinity 参与时长运算）

function picksOf(unit) {
  return unit?.player?.input?.hexPicks || [];
}

function has(unit, name) {
  return picksOf(unit).includes(name);
}

function itemsOf(unit) {
  return Array.isArray(unit?.items) ? unit.items : [];
}

function isOwnOp(unit) {
  return !!unit && unit.kind === OP && unit.side === ALLY && !!unit.player;
}

/** 四向相邻的**同一玩家**干员（「你的干员」口径；与原版「周围四格」一致）。 */
function neighbours(battle, unit) {
  const out = [];
  for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const other = battle.unitAt(unit.tileR + dr, unit.tileC + dc);
    if (other && other.side === ALLY && other.kind === OP && other.player === unit.player) out.push(other);
  }
  return out;
}

/** 主目标周围 8 格里离施法者最近的另一个敌人。 */
function adjacentEnemy(battle, primary, source) {
  let best = null;
  let bestDist = Infinity;
  for (const enemy of battle.aliveEnemies()) {
    if (enemy === primary || !enemy.alive) continue;
    const dr = Math.abs(enemy.tileR - primary.tileR);
    const dc = Math.abs(enemy.tileC - primary.tileC);
    if (Math.max(dr, dc) !== 1) continue;
    const dist = Math.abs(enemy.x - source.x) + Math.abs(enemy.y - source.y);
    if (dist < bestDist) { bestDist = dist; best = enemy; }
  }
  return best;
}

/** 开场类：空装上阵 / 结阵 / 海克斯装备集成 / 少而精 / 背水一战 / 名刀司命 / 备用电容。 */
export function applyOpeningHexes(battle) {
  const byPlayer = new Map();
  for (const unit of battle.allyUnits) {
    if (!isOwnOp(unit)) continue;
    const list = byPlayer.get(unit.player.playerId);
    if (list) list.push(unit); else byPlayer.set(unit.player.playerId, [unit]);
  }
  for (const ops of byPlayer.values()) {
    for (const unit of ops) {
      const picks = picksOf(unit);
      if (!picks.length) continue;
      // 空装上阵：未携带任何装备
      if (picks.includes('空装上阵') && itemsOf(unit).length === 0) {
        battle.addBuff(unit, { key: 'hex:bareGear', persist: true, allowDead: true, mods: { atkPct: 0.10, hpPct: 0.10 } });
      }
      // 结阵：每个相邻干员给一份（文案未设上限）
      if (picks.includes('结阵')) {
        const n = neighbours(battle, unit).length;
        if (n > 0) {
          battle.addBuff(unit, { key: 'hex:formation', persist: true, allowDead: true,
            mods: { hpFlat: 500 * n, defPct: 0.10 * n } });
        }
      }
      // 海克斯装备集成：至少 2 件装备
      if (picks.includes('海克斯装备集成') && itemsOf(unit).length >= 2) {
        battle.addBuff(unit, { key: 'hex:gearSet', persist: true, allowDead: true, mods: { atkPct: 0.20, hpPct: 0.15 } });
      }
      // 名刀司命！：全体干员 80% 全属性（攻击 / 防御 / 生命 / 法抗）。整局常驻——
      // 选卡后每场战斗开场都会重新应用，不是只生效一次。
      if (picks.includes('名刀司命！')) {
        battle.addBuff(unit, { key: 'hex:lastStand', persist: true, allowDead: true,
          mods: { atkPct: 0.80, defPct: 0.80, hpPct: 0.80, resMul: 1.8 } });
      }
      // 魔王冠冕：干员 +1 阻挡，并按当前总加成（50% 起，完美 +3% / 非完美 −2%，下限 15%）
      // 提升攻击、防御、最大生命与法抗。加成在结算时更新，每场开场重新应用；此处再夹一次下限做双保险。
      const crownRaw = Number(unit.player?.input?.hexCrown);
      if (Number.isFinite(crownRaw) && crownRaw > 0) {
        const pct = Math.max(15, crownRaw) / 100;
        battle.addBuff(unit, { key: 'hex:crown', persist: true, allowDead: true,
          mods: { atkPct: pct, defPct: pct, hpPct: pct, resMul: 1 + pct, blockCnt: 1 } });
      }
      // 备用电容：开场 6 点技力（gainSp 自身把溢出转成充能，不越过技力上限）
      if (picks.includes('备用电容') && unit.skill && !unit.skill.noSkill) unit.skill.gainSp(6, 'hex', true);
    }
    const lead = ops[0];
    const picks = picksOf(lead);
    // 少而精：该玩家的干员不超过 5 名（不含召唤物、装置）
    if (ops.length > 0 && ops.length <= 5 && picks.includes('少而精')) {
      for (const unit of ops) {
        battle.addBuff(unit, { key: 'hex:fewElite', persist: true, allowDead: true,
          mods: { atkPct: 1.60, hpPct: 1.60, aspd: 40, blockCnt: 4 } });
      }
    }
    // 背水一战：玩家生命不高于本局初始生命 50%
    const input = lead.player?.input;
    const lp = Number(input?.lp);
    const startLp = Number(input?.startLp);
    if (picks.includes('背水一战') && Number.isFinite(lp) && Number.isFinite(startLp)
      && startLp > 0 && lp <= startLp * 0.5) {
      for (const unit of ops) {
        battle.addBuff(unit, { key: 'hex:lastDitch', persist: true, allowDead: true, mods: { atkPct: 0.25, hpPct: 0.25 } });
      }
    }
  }
}

/** 热身完毕：开战 12 秒时仍存活的干员获得 15 点攻速。 */
function onWarmupTick(battle) {
  if (battle._hexWarmupDone || battle.time < 12) return;
  battle._hexWarmupDone = true;
  for (const unit of battle.allyUnits) {
    if (!unit.alive || !unit.deployed || !has(unit, '热身完毕')) continue;
    battle.addBuff(unit, { key: 'hex:warmup', persist: true, mods: { aspd: 15 } });
  }
}

/** 坚定风采（两档）：每名干员每场一次，生命首次低于 30% 时回复并（金版）短暂减伤。 */
function onFirmHpChanged(battle, ctx) {
  const unit = ctx.target;
  if (!isOwnOp(unit) || !unit.alive) return;
  if (unit._hexFirmUsed) return;
  const gold = has(unit, '坚定风采+');
  if (!gold && !has(unit, '坚定风采')) return;
  const maxHp = unit.s.maxHp;
  if (!(maxHp > 0) || unit.hp / maxHp >= 0.30) return;
  unit._hexFirmUsed = true;
  battle.heal({ source: unit, target: unit, amount: maxHp * (gold ? 0.80 : 0.50), mode: 'restore' });
  if (gold) battle.addBuff(unit, { key: 'hex:firmPlus', duration: 3, mods: { dmgTakenMul: 0.8 }, visible: true });
}

/** 技力传递：施法者开技时，给同队一名未开技、技力充满比例最低的干员 +5 技力。 */
function transferSp(battle, caster) {
  const playerId = caster.player?.playerId;
  if (playerId == null) return;
  let best = null;
  let bestRatio = Infinity;
  for (const unit of battle.allyUnits) {
    if (unit === caster || !isOwnOp(unit) || !unit.alive || !unit.deployed) continue;
    if (unit.player.playerId !== playerId) continue;
    const skill = unit.skill;
    if (!skill || skill.noSkill || skill.active || skill.kind === 'passive') continue;
    const cost = skill.spCost || 0;
    if (!(cost > 0)) continue;
    const ratio = (skill.sp || 0) / cost;
    if (ratio < bestRatio) { bestRatio = ratio; best = unit; }
  }
  if (best) best.skill.gainSp(5, 'hex');
}

/** 余音护航 / 引火成书 / 技力传递：释放技能时。 */
function onSkillStart(battle, ctx) {
  const unit = ctx.unit;
  if (!isOwnOp(unit)) return;
  // 余音护航：护盾 = 该技能的技力条（满条值）× 100，可叠加，持续到战斗结束
  if (has(unit, '余音护航') && unit.skill) {
    const amount = Math.round((unit.skill.spCost || 0) * 100);
    if (amount > 0) {
      const held = unit.findBuff('hex:echoShield');
      battle.addBuff(unit, { key: 'hex:echoShield', shield: (held?.shield || 0) + amount,
        duration: LONG, visible: true, refresh: 'replace' });
    }
  }
  // 引火成书：炎已激活时，每名炎干员本场首次主动开技 +5 层
  if (has(unit, '引火成书') && !unit._hexEmberUsed && (unit.def?.bonds || []).includes('yanShip')
    && unit.player.bonds?.yanShip?.active) {
    unit._hexEmberUsed = true;
    battle.addLayers(unit.player.playerId, 'yanShip', 5, 'hex');
  }
  if (has(unit, '技力传递')) transferSp(battle, unit);
}

/**
 * 不朽赐福（v0.2.1）：受到致命伤害时不死，保留 1 点生命并隐匿 3.5 秒；每名干员每场一次。
 * 窗口内再吃到致命伤害同样不死（不消耗次数、不刷新时长）——首次触发与同一 tick 的后续致命都走这里。
 */
function onImmortalFatal(battle, ctx) {
  const unit = ctx.unit;
  if (!isOwnOp(unit) || !unit.alive) return;
  if (!has(unit, '不朽赐福')) return;
  // 窗口判定：buff 仍在（3.5 秒到期即移除）为主，到期时间兜底；两者都不依赖 battle.time 是否推进。
  const until = unit._hexImmortalUntil;
  const inWindow = !!unit.findBuff?.('hex:immortal') || (Number.isFinite(until) && Number.isFinite(battle.time) && battle.time < until);
  if (inWindow) { ctx.prevented = true; return; }
  if (unit._hexImmortalUsed) return;
  unit._hexImmortalUsed = true;
  ctx.prevented = true;
  battle.addBuff(unit, {
    key: 'hex:immortal', duration: 3.5, flags: { stealth: true }, status: 'stealth', visible: true,
  });
  unit._hexImmortalUntil = Number.isFinite(battle.time) ? battle.time + 3.5 : Infinity;
}

/** 第四艺术：每第 4 次对敌普攻，主目标与相邻另一敌人各受 44% 攻击法术伤害。 */
function onAttack(battle, ctx) {
  const unit = ctx.attacker;
  if (!isOwnOp(unit)) return;
  // 战争交响曲（v0.2.1）：每次攻击叠 1% 攻击力 + 0.25% 全能穿透，直到战斗结束。
  // 用户裁决「技能期间的攻击也算」，因此这一支必须排在下面的 isSkill 早退之前。
  if (has(unit, '战争交响曲')) {
    battle.addBuff(unit, {
      key: 'hex:symphony', refresh: 'stack', maxStacks: 9999, persist: true, visible: true,
      mods: { atkPct: 0.01, defIgnorePct: 0.0025, resIgnorePct: 0.0025 },
    });
  }
  if (ctx.isSkill) return;
  if (!has(unit, '第四艺术')) return;
  const count = (unit._hexArtCount = (unit._hexArtCount || 0) + 1);
  if (count % 4 !== 0) return;
  const primary = Array.isArray(ctx.targets) ? ctx.targets[0] : null;
  if (!primary || !primary.alive) return;
  const targets = [primary, adjacentEnemy(battle, primary, unit)].filter(t => t && t.alive);
  for (const target of targets) {
    battle.dealDamage({ source: unit, credit: unit, target, amount: unit.s.atk * 0.44, type: 'arts',
      attackType: 'ADDITION', applyWay: 'NONE', calculation: 'precomputed', dodgeMode: 'ignore',
      tags: ['hex:fourthArt'] });
  }
}

const DEEP_SEA_STATS = ['hp', 'atk', 'def', 'res'];
const deepSeaNumber = v => typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, v)) : 0;
export const hexDeepSeaEnabled = (battle, player) => battle.kind === 'normal' && player?.input?.hexDeepSeaEnabled === true;

/** 只接收真实输入棋子的身份；召唤物及临时生成的干员不创造可持久棋子。 */
export function applyHexDeepSeaUnit(battle, unit, input) {
  if (!isOwnOp(unit) || !hexDeepSeaEnabled(battle, unit.player)) return;
  const stats = Object.fromEntries(DEEP_SEA_STATS.map(k => [k, deepSeaNumber(input.hexDeepSea?.stats?.[k])]));
  unit.hexDeepSea = { stats, ...(input.hexDeepSea?.egir === true ? { egir: true } : {}) };
  unit._hexDeepSeaInitialStats = { ...stats };
  unit._hexDeepSeaPiece = input.uid != null;
  applyDeepSeaStats(battle, unit);
}

function applyDeepSeaStats(battle, unit) {
  const s = unit.hexDeepSea.stats;
  if (DEEP_SEA_STATS.some(k => s[k] > 0)) S.passiveBuff(battle, unit, 'hex:deepSea:stats', {
    hpFlat: s.hp, atkFlat: s.atk, defFlat: s.def, resFlat: s.res,
  });
}

function deepSeaBases(battle, player) {
  return new Set(player.units.filter(u => u._hexDeepSeaPiece && u.commandReserveFor == null
    && S.unitBonds(u).includes('egirShip')).map(S.baseChessId));
}

/** 保留输入的人数加成与调和；只把新出现的不同 baseId 追加到人数。倒地不减少编队人数。 */
function refreshDeepSeaCount(battle, player) {
  const state = player.bonds?.egirShip, initial = player._hexDeepSeaCount;
  if (!state || !initial) return;
  const bases = deepSeaBases(battle, player);
  const added = [...bases].filter(id => !initial.bases.has(id)).length;
  const harmony = initial.bases.size === 0 && bases.size > 0 && S.bondActive(battle, player.playerId, 'maniShip') ? 1 : 0;
  state.count = deepSeaNumber(initial.count + added + harmony);
  const thresholds = Array.isArray(state.thresholds) && state.thresholds.length ? state.thresholds : [3, 6, 9, 12];
  state.tier = thresholds.filter(n => Number.isFinite(n) && state.count >= n).length;
  state.active = state.tier > 0;
}

function deepSeaGainEntry(battle, unit) {
  if (!unit._hexDeepSeaPiece || !hexDeepSeaEnabled(battle, unit.player)) return null;
  let byUid = battle._hexDeepSeaGains.get(unit.ownerId);
  if (!byUid) battle._hexDeepSeaGains.set(unit.ownerId, (byUid = new Map()));
  let entry = byUid.get(unit.uid);
  if (!entry) byUid.set(unit.uid, (entry = { uid: unit.uid }));
  return entry;
}

function onDeepSeaDeath(battle, ctx) {
  const killer = ctx.killer, victim = ctx.unit;
  // death 是实际击倒：fatal/kill 救回不会到这里；death 复活不撤销本次击倒。
  if (ctx.reason !== 'killed' || !victim || !isOwnOp(killer) || !hexDeepSeaEnabled(battle, killer.player)) return;
  const state = killer.player.bonds?.egirShip;
  if (!state?.active || state.count < 9 || !S.isMember(battle, killer, 'egirShip')) return;
  // 先锁定本次击倒前的档位，转化凑足 12 人只影响后续击倒。
  const absorb = state.count >= 12;
  if (victim.kind === OP && !S.unitBonds(victim).includes('egirShip')) {
    victim.hexDeepSea ??= { stats: Object.fromEntries(DEEP_SEA_STATS.map(k => [k, 0])) };
    victim.hexDeepSea.egir = true;
    const entry = deepSeaGainEntry(battle, victim);
    if (entry) entry.egir = true;
    if (hexDeepSeaEnabled(battle, victim.player)) {
      refreshDeepSeaCount(battle, victim.player);
      battle.emit('hexDeepSeaMembers', { playerId: victim.ownerId });
    }
  }
  if (!absorb || !ctx.stats) return;
  killer.hexDeepSea ??= { stats: Object.fromEntries(DEEP_SEA_STATS.map(k => [k, 0])) };
  const stats = killer.hexDeepSea.stats;
  let changed = false;
  for (const k of DEEP_SEA_STATS) {
    const gain = deepSeaNumber(ctx.stats[k === 'hp' ? 'maxHp' : k] * 0.01);
    const total = deepSeaNumber(stats[k] + gain);
    if (total > stats[k]) { stats[k] = total; changed = true; }
  }
  if (!changed) return;
  applyDeepSeaStats(battle, killer);
  // 立即重算，后续 death 钩子与同一吞噬链都能使用成长后的属性。
  void killer.s;
  const entry = deepSeaGainEntry(battle, killer);
  if (entry) entry.stats = Object.fromEntries(DEEP_SEA_STATS.map(k => [k,
    deepSeaNumber(stats[k] - (killer._hexDeepSeaInitialStats?.[k] ?? 0)),
  ]));
}

/** 每个玩家输入完成后初始化，早于盟约安装；不依赖海克斯的展示名或 coop 模式。 */
export function initHexDeepSeaPlayer(battle, player) {
  if (!hexDeepSeaEnabled(battle, player)) return;
  const bases = deepSeaBases(battle, player);
  player._hexDeepSeaCount = { bases, count: deepSeaNumber(player.bonds?.egirShip?.count ?? bases.size) };
  if (battle._hexDeepSeaGains) return;
  battle._hexDeepSeaGains = new Map();
  battle.on('death', ctx => onDeepSeaDeath(battle, ctx), { priority: 100 });
  battle.on('deploy', ({ unit }) => {
    if (!isOwnOp(unit) || !hexDeepSeaEnabled(battle, unit.player)) return;
    refreshDeepSeaCount(battle, unit.player);
    battle.emit('hexDeepSeaMembers', { playerId: unit.ownerId });
  }, { priority: 100 });
  battle.on('battleEnd', ({ result }) => {
    const gains = Object.create(null);
    for (const [pid, byUid] of battle._hexDeepSeaGains) {
      if (!hexDeepSeaEnabled(battle, battle.getPlayer(pid))) continue;
      const entries = [...byUid.values()].filter(e => e.egir || DEEP_SEA_STATS.some(k => e.stats?.[k] > 0));
      if (entries.length) gains[pid] = entries.map(e => ({ ...e, ...(e.stats ? { stats: { ...e.stats } } : {}) }));
    }
    result.hexDeepSeaGains = gains;
  });
}

const YAN_SUMMER_FAVORED = new Set(['char_2026_yu', 'char_2025_shu', 'char_2015_dusk', 'char_2024_chyue']);
const YAN_SUMMER_SECONDARY = new Set([
  'dot', 'periodic', 'hpLoss', 'addition', 'extra', 'extraAttack', 'counter', 'reflect', 'talent', 'module',
  'trap', 'drone', 'blazeGround', 'blazeAid',
]);

function isYanSeasonsOperator(unit, state) {
  return isOwnOp(unit) && unit.player === state.player && S.unitBonds(unit).includes('yanShip');
}

function isYanSeasonsChongyue(unit, state) {
  return unit?.kind === OP && unit.player === state.player && unit.defId === YAN_SEASONS_CHONGYUE_ID
    && state.chongyueUids.has(unit.uid);
}

/** 个人常规场的四时数据由比赛端计算。 */
export function initYanSeasons(battle) {
  if (battle.kind !== 'normal' || battle.players.length !== 1) return;
  const [player] = battle.players;
  const input = player.input;
  const mods = input.hexMods?.yanSeasons;
  if (!input.hexPicks?.includes(YAN_SEASONS_CARD) || !Number.isInteger(mods?.rank) || mods.rank < 0 || mods.rank > 4) return;
  const chongyueUids = new Set();
  for (const piece of [...(input.units ?? []), ...(input.bench ?? [])]) {
    if (piece?.kind !== 'token' && piece?.chessId === YAN_SEASONS_CHONGYUE_ID && Number.isInteger(piece.uid)) {
      chongyueUids.add(piece.uid);
    }
  }
  const state = battle._yanSeasons = { player, rank: mods.rank, mods, chongyueUids, kills: 0 };
  battle.yanSeasonsIndependentElements = mods.winter === true;
  if (state.rank >= 2) battle.on('damageApplied', ({ source, target, dmg }) => {
    if (target.side !== 'enemy' || !hasHp(target) || !isYanSeasonsOperator(source, state)) return;
    if (!dmg || dmg.origin || (!dmg.isAttack && !dmg.isSkill)) return;
    if (dmg.attackType !== 'NORMAL' && dmg.attackType !== 'SPLASH') return;
    if (dmg.type !== 'phys' && dmg.type !== 'arts' && dmg.type !== 'true') return;
    if (dmg.tags.some(tag => YAN_SUMMER_SECONDARY.has(tag))) return;
    const ratio = YAN_SUMMER_FAVORED.has(source.def.charId) ? 0.25 : 0.10;
    // 保留统计与击杀归属，附伤自身不触发来源侧的攻击和技能效果。
    battle.dealDamage({ credit: source, target, amount: source.s.atk * ratio, type: 'true',
      attackType: 'ADDITION', applyWay: 'NONE', calculation: 'resolved', dodgeMode: 'ignore',
      tags: ['addition', 'hex:yanSeasons:summer'] });
  }, { priority: -100 });
  if (state.rank >= 3) battle.on('damageCalculateTarget', ({ source, target, dmg }) => {
    if (target.side === 'enemy' && (dmg.type === 'phys' || dmg.type === 'arts') && isYanSeasonsOperator(source, state)) {
      dmg.type = weaknessType(source, target, dmg);
    }
  }, { priority: WEAKNESS_PRIORITY });
  if (chongyueUids.size) battle.on('death', ({ unit, reason, killer }) => {
    if (reason === 'killed' && unit.side === 'enemy' && unit.counted && isYanSeasonsChongyue(killer, state)) state.kills++;
  });
}

export function applyYanSeasonsUnit(battle, unit) {
  const state = battle._yanSeasons;
  if (!state) return;
  if (state.rank >= 3 && isYanSeasonsOperator(unit, state)) {
    S.passiveBuff(battle, unit, 'hex:yanSeasons:autumn', { defIgnorePct: 0.05, resIgnorePct: 0.05 });
  }
  if (isYanSeasonsChongyue(unit, state)) {
    const { chongyueAtkPct, chongyueAspd } = state.mods;
    const atkPct = Number.isFinite(chongyueAtkPct) ? Math.max(0, chongyueAtkPct) : 0;
    const aspd = Number.isFinite(chongyueAspd) ? Math.max(0, chongyueAspd) : 0;
    if (atkPct > 0 || aspd > 0) S.passiveBuff(battle, unit, 'hex:yanSeasons:chongyue', { atkPct, aspd });
  }
}

function lateranoTwinsRole(unit, player) {
  if (!isOwnOp(unit) || unit.player !== player || !Number.isInteger(unit.uid) || unit.def.standInFor || unit.def.diyFor) return 0;
  if (unit.defId === LATERANO_TWINS_ANGEL_ID || unit.defId === LATERANO_TWINS_ANGEL_ELITE_ID) return 2;
  return unit.def.charId === LATERANO_TWINS_LEMUEN_CHAR ? 1 : 0;
}

function applyLateranoTwinsBuff(battle, unit, state) {
  const role = lateranoTwinsRole(unit, state.player);
  if (!(role & state.mask)) return;
  const layers = Math.floor((state.previousAmmo + state.spent.ammoSpent) / LATERANO_TWINS_BULLETS_PER_LAYER);
  const pen = role === 2 && state.mask === 3 ? state.spent.lemuenSpent * LATERANO_TWINS_PIERCE_PER_BULLET : 0;
  S.passiveBuff(battle, unit, 'hex:lateranoTwins', {
    atkPct: layers * LATERANO_TWINS_ATK_PER_LAYER, aspd: layers * LATERANO_TWINS_ASPD_PER_LAYER,
    defIgnorePct: pen, resIgnorePct: pen,
  });
}

/** 只在持有者自己的普通战斗中生效。输入是上一轮的总实耗，输出只记录本场新增。 */
export function initLateranoTwins(battle) {
  if (battle.kind !== 'normal' || battle.players.length !== 1) return;
  const [player] = battle.players;
  const mods = player.input.hexMods?.lateranoTwins;
  if (!player.input.hexPicks?.includes(LATERANO_TWINS_CARD) || !Number.isSafeInteger(mods?.ammoSpent) || mods.ammoSpent < 0) return;
  const mask = player.units.reduce((bits, unit) => bits | lateranoTwinsRole(unit, player), 0);
  if (!mask || mask !== mods.mask) return;
  const spent = player.lateranoTwins = { ammoSpent: 0, lemuenSpent: 0, angelSpent: 0 };
  const state = battle._lateranoTwins = { player, mask, spent, previousAmmo: mods.ammoSpent };
  battle.on('ammoSpent', ({ unit, count }) => {
    if (!isOwnOp(unit) || unit.player !== player || !Number.isInteger(unit.uid) || !Number.isSafeInteger(count) || count < 1) return;
    const prevLayers = Math.floor((state.previousAmmo + spent.ammoSpent) / LATERANO_TWINS_BULLETS_PER_LAYER);
    const role = lateranoTwinsRole(unit, player);
    spent.ammoSpent += count;
    if (role === 1) spent.lemuenSpent += count;
    if (role === 2) spent.angelSpent += count;
    const layersChanged = Math.floor((state.previousAmmo + spent.ammoSpent) / LATERANO_TWINS_BULLETS_PER_LAYER) !== prevLayers;
    if (layersChanged || (role === 1 && mask === 3)) {
      for (const member of player.units) if (!member.removed) applyLateranoTwinsBuff(battle, member, state);
    }
  });
  battle.on('skillStart', ({ unit, skill }) => {
    if (!(lateranoTwinsRole(unit, player) & mask) || skill.kind !== 'ammo' || !skill.active || !(skill.ammoLeft > 0)) return;
    const layers = Math.floor((state.previousAmmo + spent.ammoSpent) / LATERANO_TWINS_BULLETS_PER_LAYER);
    skill.ammoLeft += Math.floor(skill.ammoLeft * layers * LATERANO_TWINS_AMMO_PER_LAYER + 1e-9);
  }, { priority: -100 });
  if (mask === 3) battle.on('damageApplied', ({ source, target, dmg, amount }) => {
    if (!spent.angelSpent || lateranoTwinsRole(source, player) !== 1 || target.side !== 'enemy' || !hasHp(target)) return;
    if (!dmg || dmg.origin || (!dmg.isAttack && !dmg.isSkill) || (dmg.attackType !== 'NORMAL' && dmg.attackType !== 'SPLASH')) return;
    if (dmg.tags.some(tag => YAN_SUMMER_SECONDARY.has(tag))) return;
    battle.dealDamage({ credit: source, target, amount: amount * spent.angelSpent * LATERANO_TWINS_TRUE_PER_BULLET,
      type: 'true', attackType: 'ADDITION', applyWay: 'NONE', calculation: 'resolved', dodgeMode: 'ignore',
      tags: ['addition', 'hex:lateranoTwins:true'] });
  }, { priority: -100 });
}

export function applyLateranoTwinsUnit(battle, unit) {
  const state = battle._lateranoTwins;
  if (state) applyLateranoTwinsBuff(battle, unit, state);
}

/** v0.1.3 会在战斗内注册钩子的卡名；没有它就不安装，未选卡的对局保持原执行路径。 */
const BATTLE_HEX = new Set([
  '空装上阵', '备用电容', '热身完毕', '结阵', '坚定风采', '坚定风采+', '余音护航',
  '引火成书', '背水一战', '海克斯装备集成', '技力传递', '少而精', '第四艺术', '名刀司命！',
  '魔王冠冕', '不朽赐福', '战争交响曲',
]);

/** 在战斗上安装一次；由 _setupUnit 的首次调用触发（早于 battleStart）。 */
export function installHexBattleHooks(battle, picks = []) {
  if (battle._hexHooksInstalled) return;
  if (!picks.some(name => BATTLE_HEX.has(name))) return;
  battle._hexHooksInstalled = true;
  battle.on('battleStart', () => applyOpeningHexes(battle), { priority: -10 });
  battle.on('tick', () => onWarmupTick(battle), { priority: -10 });
  battle.on('hpChanged', (ctx) => onFirmHpChanged(battle, ctx || {}));
  battle.on('fatal', (ctx) => onImmortalFatal(battle, ctx || {}));
  battle.on('skillStart', (ctx) => onSkillStart(battle, ctx || {}));
  battle.on('attack', (ctx) => onAttack(battle, ctx || {}));
}
