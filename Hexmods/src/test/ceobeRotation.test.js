import test from 'node:test';
import assert from 'node:assert/strict';
import { CEOBE_ID, ceobeRecord } from '../shared/diy.js';
import { getDefaultSource } from '../server/sim/simdata.js';
import { updateAlly } from '../server/sim/ai.js';
import { AUTO_OP_COOLDOWN, COLS } from '../server/sim/constants.js';
import { makeBattle, enemyRec } from './helpers/battleHarness.js';

const [S1, S2, S3] = [1, 2, 3].map(n => `skchr_cerber_${n}`);
const ORDINARY = 'test_ordinary_cerber_a';
const record = ceobeRecord(getDefaultSource());
const defs = {
  chess: { [ORDINARY]: { ...record, chessId: ORDINARY, baseId: ORDINARY } },
  enemies: Object.fromEntries([['low', 10], ['high', 150], ['outer', 1]].map(([key, def]) => [key,
    enemyRec({ key, def, speed: 0, hp: 1e6 })])),
};

function fixture(chessId = CEOBE_ID, opts = {}) {
  const end = [], starts = [], hits = [];
  const h = makeBattle({ units: [{ chessId, row: 10, col: 5 }], defs, timeLimit: 300, ...opts,
    setup(b) {
      b.on('skillStart', ({ skill }) => starts.push(skill.id));
      b.on('skillEnd', ({ skill, reason }) => end.push([skill.id, reason]));
      b.on('damaged', ({ source, target, dmg }) => {
        if (source?.defId === chessId) hits.push([target.defId, dmg.type, !!dmg.isSkill, dmg.tags]);
      });
    },
  });
  h.b.start();
  return { h, u: h.unit(chessId), starts, end, hits };
}

const fill = sk => sk.setSpTotal(sk.spCost);
const attack = (b, u) => { u.atkCd = 0; updateAlly(b, u, 0); };

function assertSpGain(sk, expected, seconds = 1) {
  const before = sk.spTotal;
  sk.tick(seconds);
  const gained = sk.spTotal - before;
  assert.ok(Math.abs(gained - expected) < 1e-9, `expected +${expected} SP, got +${gained}`);
}

function s1Cast(h, u) {
  const target = h.spawn('low', { pos: [10, 6] });
  h.b._buildEnemyIndex();
  fill(u.skill);
  assert.ok(u.skill.onAboutToAttack());
  attack(h.b, u);
  return target;
}

test('专属刻俄伯 1→2→3→1：一技发射才切换，持续技到时才切换，原效果保留', () => {
  const { h, u, starts, end, hits } = fixture(CEOBE_ID, { flags: { startOpCooldown: AUTO_OP_COOLDOWN } });
  const { b } = h;
  const sk = u.skill;
  const baseRange = u.rangeKeys.slice();
  const outerKey = 11 * COLS + 8;
  assert.equal(sk.id, S1);
  assert.equal(sk.manual, false);
  assert.equal(sk.baseSpCost, 7);
  assert.equal(sk.rule, 'DEFAULT');
  assert.equal(sk.spTotal, 0);
  assert.ok(!baseRange.includes(outerKey));

  // Blocked target would normally come first, but the pending axe must select the unblocked one instead.
  const high = h.spawn('high', { pos: [10, 5] });
  high.blockedBy = u;
  u.blocking.push(high);
  const low = h.spawn('low', { pos: [9, 6] });
  b._buildEnemyIndex();
  fill(sk);
  assert.ok(sk.onAboutToAttack(), 'AUTO S1 ignores the initial operation cooldown');
  assert.equal(sk.id, S1);
  assert.equal(sk.pending, true);
  assert.deepEqual(end, []);
  attack(b, u);
  assert.deepEqual(h.eventsOf('atk').at(-1).slice(1, 3), [u.id, low.id]);
  assert.equal(u.skill, sk, 'the running unit keeps its runtime (modifiers and hooks)');
  assert.equal(sk.id, S2);
  assert.equal(b.fieldMeta().units.find(x => x.id === u.id).skillIndex, 1);
  assert.equal(sk.rule, 'DEFAULT');
  assert.equal(sk.manual, true);
  assert.equal(sk.baseSpCost, 47);
  assert.equal(sk.spTotal, 13);
  assert.deepEqual(end, [[S1, 'instant']]);
  assert.ok(h.runUntil(() => low.s.flags.bind, 2), 'the already-fired axe still binds after advancing');
  assert.ok(hits.some(([id, type, skill]) => id === low.defId && type === 'arts' && skill), JSON.stringify(hits));
  assert.ok(hits.some(([id, , , tags]) => id === low.defId && tags?.includes('cerber:shell')));

  sk.spCostMul = 0.75;
  fill(sk);
  assert.equal(sk.spCost, 35);
  assert.equal(sk.onAboutToAttack(), false, 'S2 must respect the ongoing operation cooldown');
  assert.ok(h.runUntil(() => sk.active, 6));
  assert.equal(sk.id, S2);
  assert.equal(sk.duration, 33);
  assert.ok(Math.abs(u.s.interval / (u.base.bat * 100 / u.s.aspd) - 0.6) < 1e-9);
  assert.equal(h.eventsOf('atk').at(-1)[2], high.id);
  assert.equal(sk.gainSp(20, 'time'), 0, 'SP is locked during S2');
  assert.equal(sk.id, S2);
  assert.deepEqual(end, [[S1, 'instant']]);
  assert.ok(h.runUntil(() => sk.id === S3, 35));
  assert.equal(sk.active, false);
  assert.equal(sk.rule, 'ACTIVE_RANGE');
  assert.equal(sk.baseSpCost, 80);
  assert.equal(sk.spCostMul, 0.75);
  assert.equal(sk.spCost, 60);
  assert.ok(sk.spTotal >= 41 && sk.spTotal < 42, 'S3 starts with its own initial SP, not S2 charges');
  assert.ok(Math.abs(u.s.interval - u.base.bat * 100 / u.s.aspd) < 1e-9);

  b.kill(high);
  b.kill(low);
  const outer = h.spawn('outer', { pos: [11, 8] });
  assert.ok(!u.rangeKeys.includes(outerKey));
  fill(sk);
  assert.ok(h.runUntil(() => sk.active, 1), 'S3 can trigger on its extended range');
  assert.equal(sk.duration, 56);
  assert.ok(u.rangeKeys.includes(outerKey));
  // The lowest-DEF outer enemy wins even though another selectable enemy is in base range.
  const inside = h.spawn('high', { pos: [10, 6] });
  assert.ok(h.runUntil(() => outer.s.flags.silence, 4));
  assert.ok(!inside.s.flags.silence);
  assert.ok(hits.some(([id, type, skill]) => id === outer.defId && type === 'phys' && skill));
  assert.equal(sk.id, S3);
  assert.ok(h.runUntil(() => sk.id === S1, 57));
  assert.deepEqual(u.rangeKeys, baseRange);
  assert.equal(u.def.skill.id, S1, 'the shared/default loadout is not mutated');
  assert.equal(sk.spCostMul, 0.75);
  assert.deepEqual(starts, [S1, S2, S3]);
  assert.deepEqual(h.eventsOf('skill').filter(e => e[1] === u.id && e[2] === 1).map(e => e[3]), [0, 1, 2]);
  assert.deepEqual(end, [[S1, 'instant'], [S2, 'duration'], [S3, 'duration']]);
  assert.equal(b.errorCount, 0);
});

test('不手动加技力时，依靠正常回复和自动操作完整循环；目标丢失不空转', () => {
  const { h, u, starts, end } = fixture(CEOBE_ID, { flags: { startOpCooldown: AUTO_OP_COOLDOWN } });
  h.run(10);
  assert.equal(u.skill.id, S1);
  assert.equal(u.skill.ready, true);
  assert.deepEqual(starts, []);
  h.spawn('high', { pos: [9, 6] });
  assert.ok(h.runUntil(() => starts.length >= 4, 180));
  assert.deepEqual(starts.slice(0, 4), [S1, S2, S3, S1]);
  assert.deepEqual(end.slice(0, 3), [[S1, 'instant'], [S2, 'duration'], [S3, 'duration']]);
  assert.equal(h.b.errorCount, 0);
});

test('专属刻俄伯每次真实释放叠加 1 技力/秒，持续技期间与阻回时不回复', () => {
  const { h, u } = fixture();
  const sk = u.skill;
  const rate = u.s.spRecovery;
  assertSpGain(sk, rate);
  s1Cast(h, u);
  assert.equal(sk.id, S2);
  assert.equal(sk.spTotal, 13);
  assertSpGain(sk, rate + 1);
  h.b.addBuff(u, { key: 'test:spRate', mods: { spRecoveryMul: 0.5 } });
  assertSpGain(sk, 0.5 * rate + 1);
  h.b.removeBuff(u, 'test:spRate');
  h.b.addBuff(u, { key: 'test:noSp', flags: { noSp: true } });
  assertSpGain(sk, 0);
  h.b.removeBuff(u, 'test:noSp');

  fill(sk);
  assert.ok(sk.activate());
  assertSpGain(sk, 0);
  sk.tick(sk.timeLeft);
  assert.equal(sk.id, S3);
  sk.setSpTotal(0); // measure the rate independently of the expiry tick/residual initial SP
  assertSpGain(sk, rate + 2);

  fill(sk);
  assert.ok(sk.activate());
  assertSpGain(sk, 0);
  sk.tick(sk.timeLeft);
  assert.equal(sk.id, S1);
  sk.setSpTotal(0);
  assertSpGain(sk, rate + 3);
  s1Cast(h, u);
  assert.equal(sk.id, S2);
  assert.equal(sk.spTotal, 13);
  assertSpGain(sk, rate + 4);
});

test('一技仅预备、丢失目标、释放前撤销或倒地均不增加回复', () => {
  const { h, u } = fixture();
  const { b } = h;
  const sk = u.skill;
  const rate = u.s.spRecovery;
  fill(sk);
  assert.equal(sk.onAboutToAttack(), false);
  assert.equal(sk.activate('manual'), true); // directly arm it so the attack lookup can still fail
  attack(b, u);
  assert.equal(h.eventsOf('atk').length, 0);
  assert.equal(sk.pending, true);
  assertSpGain(sk, rate);
  sk.stop();
  assert.equal(sk.id, S1);
  assertSpGain(sk, rate);

  const target = h.spawn('low', { pos: [10, 6] });
  b._buildEnemyIndex();
  fill(sk);
  assert.ok(sk.onAboutToAttack());
  b.on('beforeAttack', ({ attacker }) => { if (attacker === u) b.kill(u); }, { once: true });
  attack(b, u);
  assert.equal(h.eventsOf('atk').filter(e => e[1] === u.id).length, 0);
  assert.equal(sk.id, S1);
  assert.equal(sk.pending, false);
  assertSpGain(sk, 0);
  assert.equal(sk.activate('manual', { free: true }), false);
  b.kill(target);
  assert.ok(b._deploy(u));
  assertSpGain(sk, rate);
});

test('一技已发射后被攻击钩子打断，仍保留这次回复加成', () => {
  const { h, u } = fixture();
  h.b.on('attack', ({ attacker }) => { if (attacker === u) h.b.kill(u); }, { once: true });
  s1Cast(h, u);
  assert.equal(h.eventsOf('atk').filter(e => e[1] === u.id).length, 1);
  assert.equal(u.skill.id, S1);
  assert.ok(h.b._deploy(u));
  assertSpGain(u.skill, u.s.spRecovery + 1);
});

test('同场倒地打断不跳技，重部署仍是当前轮转位；新的战斗从一技开始', () => {
  const { h, u, end } = fixture();
  s1Cast(h, u);
  assert.equal(u.skill.id, S2);
  fill(u.skill);
  assert.ok(u.skill.activate());
  h.b.kill(u);
  assert.equal(u.skill.id, S2);
  assert.deepEqual(end, [[S1, 'instant'], [S2, 'death']]);
  assert.ok(h.b._deploy(u));
  assert.equal(u.skill.id, S2);
  assert.equal(u.skill.active, false);
  assert.equal(u.skill.spTotal, 13);
  assertSpGain(u.skill, u.s.spRecovery + 2); // S1 launched and S2 was applied before death
  const fresh = fixture().u;
  assert.equal(fresh.skill.id, S1);
  assert.equal(fresh.skill.spTotal, 0);
  assertSpGain(fresh.skill, fresh.s.spRecovery);
});

test('普通刻俄伯仍用固定技、不叠加回复；generic 模式不安装专属效果', () => {
  const { h, u } = fixture(ORDINARY);
  assert.equal(u.kit.skillRotation, undefined);
  s1Cast(h, u);
  assert.equal(u.skill.id, S1);
  fill(u.skill);
  attack(h.b, u);
  assert.equal(u.skill.id, S1);
  assert.equal(u.skill.activations, 2);
  assertSpGain(u.skill, u.s.spRecovery);
  const generic = fixture(CEOBE_ID, { content: 'generic' }).u;
  assert.equal(generic.kit.skillRotation, undefined);
  assert.equal(generic.kit.spRecoveryPerCast, undefined);
});

test('结束钩子获得的技力记入新技能，战斗结束不视为技能打完', () => {
  const { h, u, end } = fixture();
  h.b.on('skillEnd', ({ unit, skill }) => {
    if (unit === u && skill.id === S1) skill.gainSp(3, 'item');
  });
  s1Cast(h, u);
  assert.equal(u.skill.id, S2);
  assert.equal(u.skill.spTotal, 13 + 3);
  fill(u.skill);
  assert.ok(u.skill.activate());
  h.b.forceEnd();
  assert.equal(u.skill.id, S2);
  assert.equal(h.result().perPlayer.p1.unitsEnd[0].skillActive, true);
  assert.deepEqual(end, [[S1, 'instant']]);
});

test('十二种食物奖励扩大四周范围，普攻与一技能均最多选三个不同目标', () => {
  const build = (chessId, reward) => fixture(chessId, {
    players: [{ playerId: 'p1', seat: 0, side: 'L', units: [{ uid: 1, kind: 'chess', chessId, row: 10, col: 5, ceobeFoodCollection: reward }] }],
  });
  const { u: original } = build(CEOBE_ID, false);
  const { h, u } = build(CEOBE_ID, true);
  const { b } = h;
  const behind = 10 * COLS + 4;
  assert.ok(!original.rangeKeys.includes(behind));
  assert.ok(u.rangeKeys.includes(behind));
  assert.ok(u.liveRangeGrid.some(([r, c]) => r === 0 && c === -1));
  assert.ok(u.baseRangeKeys.includes(behind));
  assert.equal(build(ORDINARY, true).u.mem.ceobeFoodCollection, undefined);
  const foes = [[10, 4], [10, 5], [10, 6], [11, 6]].map(pos => h.spawn('low', { pos }));
  b._buildEnemyIndex();
  const strikes = [];
  b.on('attack', ({ attacker, targets }) => { if (attacker === u) strikes.push(targets.slice()); });
  attack(b, u);
  assert.equal(new Set(strikes.at(-1)).size, 3);
  foes[1].blockedBy = u;
  u.blocking.push(foes[1]);
  fill(u.skill);
  assert.ok(u.skill.onAboutToAttack());
  attack(b, u);
  assert.equal(new Set(strikes.at(-1)).size, 3);
  assert.ok(!strikes.at(-1).includes(foes[1]), '一技能优先选择三个未被阻挡的敌人');
  assert.equal(u.skill.id, S2);
  assert.ok(u.rangeKeys.includes(behind), '一技能结束后，范围奖励仍生效');
});
