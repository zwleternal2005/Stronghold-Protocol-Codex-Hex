// v0.1.8：限伤关闭（BOSS_HIT_LIMIT = 0）、版本换人干员的技能包按版本数据解析。
import test from 'node:test';
import assert from 'node:assert/strict';
import { BOSS_HIT_LIMIT } from '../shared/constants.js';
import { makeBattle } from './helpers/battleHarness.js';
import { kitOf, officialKitKey } from '../server/sim/content/index.js';
import acrbotKit from '../server/sim/content/kits/ops/ver-acrbot.js';
import { getVersionData } from '../server/data.js';

test('限伤已关闭：Boss 单次超过 30 万的伤害不再作废', () => {
  assert.equal(BOSS_HIT_LIMIT, 0);
  const h = makeBattle({
    units: [{ chessId: 'chess_char_1_01_a', row: 10, col: 5 }],
    enemies: [{ key: 'enemy_9013_acstmk', time: 0, route: 0, tag: 'boss' }],
    kind: 'boss', content: 'full', timeLimit: Infinity, seed: 5,
  });
  h.step(3);
  const leader = h.enemies().find(e => e.isBoss);
  assert.ok(leader, '最终攻势里应有一名领袖');
  const before = leader.bossPool ? leader.bossPool.hp : leader.hp;
  const dealt = h.b.dealDamage({ source: h.battle.allyUnits[0] ?? null, target: leader, amount: 900000, type: 'true', canDodge: false });
  const after = leader.bossPool ? leader.bossPool.hp : leader.hp;
  assert.ok(dealt > 0, '伤害应完整结算而不是整次取消');
  assert.ok(after < before);
});

test('版本数据把 chess id 换给别的干员时，技能包按 charId 解析（暴躁铁皮）', () => {
  const data = getVersionData('act3autochess@V3_1', { log: { warn() {}, error() {} } });
  const def = data.chess?.['chess_char_5_22_a'];
  assert.ok(def && def.charId === 'char_618_acrbot');
  assert.equal(officialKitKey(def, data), 'char_618_acrbot');
  assert.equal(kitOf(def, undefined, data), acrbotKit.char_618_acrbot);
  // 不带版本数据时保持旧行为（按 chess id 找原干员的包）
  assert.equal(officialKitKey(def), 'chess_char_5_22_a');
});

test('暴躁铁皮在版本数据下用回自己的技能包：技能期间打得到友方', async () => {
  const { DataSource, getDefaultSource } = await import('../server/sim/simdata.js');
  const data = getVersionData('act3autochess@V3_1', { log: { warn() {}, error() {} } });
  const src = new DataSource({
    chess: { 'chess_char_5_22_a': data.chess['chess_char_5_22_a'] },
    config: data.config,
  }, getDefaultSource());
  const h = makeBattle({
    units: [
      { chessId: 'chess_char_5_22_a', row: 10, col: 5 },
      { chessId: 'chess_char_1_01_a', row: 10, col: 6 },
    ],
    enemies: [],
    autoFinish: false,
    seed: 3,
    data: src,
  });
  h.step(3);
  const acr = h.unit('chess_char_5_22_a');
  const ally = h.unit('chess_char_1_01_a');
  assert.equal(acr.skill.id, 'skchr_acrbot_1');
  assert.equal(acr.skill.activate('manual', { free: true }), true);
  h.step(80);
  assert.ok(ally.hp < ally.s.maxHp, '技能期间友方应受到伤害');
});
