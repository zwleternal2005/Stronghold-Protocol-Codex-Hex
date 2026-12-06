// server/sim/battle/endlessGift.js — 无尽恩赐在战斗内的个人加成（v0.1.7 beta）。
//
//   * 全属性 / 全能穿透：每个干员一份常驻 buff（atkPct / defPct / hpPct / resMul + defIgnorePct / resIgnorePct）。
//   * 弱点转化：本次伤害的 share 改为「物法中对目标更痛」的类型结算，原伤害扣掉这一份，总量不变
//     （用户 2026-11-24 拍板：拆两段，不额外增伤）。
//
// 只在持有者自己的战斗里生效：数据来自 unit.player.input.endlessGift（PlayerState.battleInput）。
import { weaknessType } from '../content/garrisons/battle.js';

export function applyEndlessGiftUnit(battle, u) {
  const gift = u?.player?.input?.endlessGift;
  if (!gift || u._endlessGiftInstalled) return;
  u._endlessGiftInstalled = true;
  const stats = Math.max(0, Number(gift.allStats) || 0);
  const pierce = Math.max(0, Number(gift.pierce) || 0);
  if (stats > 0 || pierce > 0) {
    battle.addBuff(u, {
      key: 'endless:gift', persist: true, allowDead: true, visible: false,
      mods: {
        ...(stats > 0 ? { atkPct: stats, defPct: stats, hpPct: stats, resMul: 1 + stats } : {}),
        ...(pierce > 0 ? { defIgnorePct: pierce, resIgnorePct: pierce } : {}),
      },
    });
  }
  if (!battle._endlessGiftWeaknessHook) {
    battle._endlessGiftWeaknessHook = true;
    battle.on('damageBeforeApply', (c) => splitWeakness(battle, c));
  }
}

/** 把一次物理/法术伤害的 share 拆成「目标更痛的属性」，原伤害相应减少（总量不变）。 */
function splitWeakness(battle, c) {
  const dmg = c && c.dmg;
  const source = c && c.source;
  const target = c && c.target;
  if (!dmg || !source || !target || target.side !== 'enemy' || !target.alive) return;
  if (source.side !== 'ally' || (dmg.type !== 'phys' && dmg.type !== 'arts')) return;
  if (dmg.attackType === 'ADDITION' || dmg.calculation === 'precomputed') return;
  const share = Math.min(1, Math.max(0, Number(source.player?.input?.endlessGift?.weakness) || 0));
  if (!(share > 0)) return;
  const weak = weaknessType(source, target, dmg);
  if (weak === dmg.type) return;
  const amount = Number(dmg.amount) || 0;
  if (!(amount > 0)) return;
  dmg.amount = amount * (1 - share);
  try {
    battle.dealDamage({
      source, credit: source, target, amount: amount * share, type: weak,
      attackType: 'ADDITION', applyWay: 'NONE', calculation: 'precomputed', origin: dmg,
    });
  } catch { /* 战斗的错误处理负责上报 */ }
}
