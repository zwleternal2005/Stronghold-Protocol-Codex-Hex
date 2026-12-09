import test from 'node:test';
import assert from 'node:assert/strict';
import { getVersionData } from '../server/data.js';
import { Match } from '../server/match/Match.js';
import { pieceBonds } from '../server/match/bondsMeta.js';
import { makeCtx } from '../server/match/effectsMeta.js';
import { VirtualScheduler } from '../server/match/scheduler.js';
import { aggregateMods } from '../server/sim/buffs.js';
import { setGameData } from '../server/sim/content/support/index.js';
import { buildBattleSpec } from '../server/sim/spec.js';
import { ERR, PHASE } from '../shared/constants.js';
import { CEOBE_BOND, CEOBE_CARD, CEOBE_ID } from '../shared/diy.js';
import { canEquipCeobeFood, ceobeFoodLevel, ceobeFoodRecord, ceobeFoodSlotCount } from '../shared/ceobeFood.js';
import { chessRec, enemyRec, makeBattle } from './helpers/battleHarness.js';

const VERSION = 'act3autochess@V3_1_1';
const CANNED = 'item_hex_ceobe_food_1';
const SEAWEED = 'item_hex_ceobe_food_1_seaweed';
const ORANGE = 'item_hex_ceobe_food_1_orange';
const COFFEE = 'item_hex_ceobe_food_2';
const CHERRY = 'item_hex_ceobe_food_2_cherry';
const FRUIT = 'item_hex_ceobe_food_2_fruit';
const BEANS = 'item_hex_ceobe_food_3';
const FISH = 'item_hex_ceobe_food_3_fish';
const SODA = 'item_hex_ceobe_food_3_soda';
const PATE = 'item_hex_ceobe_food_4';
const MORGAN = 'item_hex_ceobe_food_4_morgan';
const WATER = 'item_hex_ceobe_food_4_water';
const LIQUEUR = 'item_hex_ceobe_food_5';
const SIRACUSA_FOOD = 'item_hex_ceobe_food_5_siracusa';
const STIR_FRY = 'item_hex_ceobe_food_5_stir_fry';
const MEAL = 'item_hex_ceobe_food_6';
const COCOA = 'item_hex_ceobe_food_6_cocoa';
const SNACK_BOX = 'item_hex_ceobe_food_6_snack_box';
const log = { warn() {}, error() {} };

function fixture(t, rules) {
  const match = new Match({
    mode: 'coop', difficulty: 'FUNNY', seed: 392, scheduler: new VirtualScheduler(),
    seats: [{ seat: 0, playerId: 'p1', name: '甲', connected: true }, { seat: 1, playerId: 'p2', name: '乙', connected: true }],
    data: getVersionData(VERSION, { log }), rules, send() {}, broadcast() {}, onEnd() {},
  });
  t.after(() => match.dispose());
  match.round = 1;
  match.phase = PHASE.PREP;
  const ps = match.players.get('p1');
  const other = match.players.get('p2');
  const opId = ps.gd.visibleChess.find(id => id !== CEOBE_ID && !ps.gd.chess(id).isDiy && ps.gd.equipSlots(id) > 0);
  const ceobe = ps.newPiece('chess', CEOBE_ID);
  const op = ps.newPiece('chess', opId);
  ps.board.set('9,2', ceobe);
  ps.board.set('9,3', op);
  const food = (id = CANNED) => {
    const item = ps.newPiece('item', id);
    assert.ok(ps.stow(item, { allowTemp: true }));
    return item;
  };
  const feed = (item, target, replaceUid) => match.handle('p1', { t: 'g.equip', itemUid: item.uid, targetUid: target.uid, replaceUid });
  const ordinary = Object.values(ps.gd.raw.items).filter(rec => rec.itemType === 'EQUIP' && !rec.canGiveBond
    && !rec.kind?.startsWith('consume_on_equip') && !rec.isGolden);
  const fill = (piece) => ordinary.slice(0, ps.gd.equipSlots(piece.id)).map(rec => ps.newPiece('item', rec.id));
  return { match, ps, other, ceobe, op, food, feed, fill, ordinary };
}

function fedProgress(ps, piece) {
  const { exp, tasted } = ps.pieceView(piece).ceobeFood;
  return { exp, tasted };
}

test('食物经验达阈值即升级，七阶封顶而等级每 45 经验继续提高', () => {
  const thresholds = [0, 5, 15, 30, 50, 75, 105, 150, 195, 240];
  for (const [i, threshold] of thresholds.slice(0, -1).entries()) {
    const level = i + 1;
    const nextExp = thresholds[i + 1] - threshold;
    for (const levelExp of [0, 1, nextExp - 1]) {
      assert.deepEqual(ceobeFoodLevel(threshold + levelExp), {
        level, tier: Math.min(level, 7), levelExp, nextExp,
        futureBonus: level >= 6 ? 0.20 : level >= 3 ? 0.10 : 0,
        allBonus: level >= 7 ? (level - 2) / 10 : 0,
      });
    }
  }
  assert.deepEqual(ceobeFoodLevel(240), {
    level: 10, tier: 7, levelExp: 0, nextExp: 45, futureBonus: 0.20, allBonus: 0.80,
  });
});

test('实喂升级在四、五、六阶依次叠加盟约，保留原盟约及棋子', t => {
  const { ps, ceobe, op, food, feed } = fixture(t);
  const originalBonds = ps.gd.chess(ceobe.id).bonds;
  const extraBonds = ['skillfulShip', 'swiftShip', 'indomShip', 'steadShip', 'preciShip', 'arcaneShip'];
  ps.recompute();
  const baseline = Object.fromEntries(extraBonds.map(id => [id, ps.bonds[id]?.count ?? 0]));
  const assertStage = (tier, count) => {
    const view = ps.pieceView(ceobe);
    assert.equal(view.uid, ceobe.uid);
    assert.equal(view.id, ceobe.id);
    assert.equal(view.tier, tier, '棋子显示当前成长等阶');
    assert.equal(view.ceobeFood.tier, tier);
    assert.deepEqual(new Set(pieceBonds(ps.gd, ceobe)), new Set([...originalBonds, ...extraBonds.slice(0, count)]));
    for (const [i, id] of extraBonds.entries()) {
      assert.equal(ps.bonds[id]?.count ?? 0, baseline[id] + (i < count ? 1 : 0), `${tier} 阶 ${id}`);
    }
  };
  let exp = 0;
  const feedTo = total => {
    while (exp + 6 <= total) {
      assert.equal(feed(food(MEAL), ceobe).ok, true);
      exp += 6;
    }
    while (exp < total) {
      assert.equal(feed(food(CANNED), ceobe).ok, true);
      exp++;
    }
    assert.equal(ps.pieceView(ceobe).ceobeFood.exp, total);
  };
  for (const [total, tier, count] of [[29, 3, 0], [30, 4, 2], [49, 4, 2], [50, 5, 4], [74, 5, 4], [75, 6, 6], [105, 7, 6], [150, 7, 6]]) {
    feedTo(total);
    assertStage(tier, count);
  }
  assert.equal(ps.pieceView(ceobe).ceobeFood.level, 8);
  const ordinaryBonds = pieceBonds(ps.gd, op);
  for (let i = 0; i < 23; i++) assert.equal(feed(food(MEAL), op).ok, true);
  assert.deepEqual(pieceBonds(ps.gd, op), ordinaryBonds);
  const ordinaryView = ps.pieceView(op);
  assert.equal(ordinaryView.tier, ps.gd.tierOf(op.id));
  assert.equal(ordinaryView.ceobeFood, undefined, '普通干员即便吃下足够的食物也不累计经验或等级');
  near(ordinaryView.ceobeFoodStats.hpPct, 2.3, '普通干员食物属性依旧逐份累加');
});

test('实喂升至五级保留满栏装备与累计食物属性，盟约在私有和公开视图显示成长', t => {
  const { match, ps, ceobe, food, feed, fill } = fixture(t);
  ps.hexPicks = [{ name: CEOBE_CARD }];
  const equipped = ceobe.items = fill(ceobe);
  const equipmentUids = equipped.map(item => item.uid);
  assert.equal(equipmentUids.length, ps.gd.equipSlots(ceobe.id));
  assert.ok(equipmentUids.length > 0);
  const assertBondProgress = (tier, tasted) => {
    const views = [ps.privateView(), match.publicView().players.find(p => p.playerId === ps.playerId)];
    for (const { bonds } of views) {
      const row = bonds.find(bond => bond.bondId === CEOBE_BOND);
      assert.equal(row?.tier, 1, '盟约激活档位不随成长变化');
      assert.equal(row?.ceobeFoodTier, tier);
      assert.equal(row?.ceobeFoodTasted, tasted);
    }
  };
  assertBondProgress(1, 0);
  for (let i = 0; i < 8; i++) assert.equal(feed(food(MEAL), ceobe).ok, true);
  assert.equal(feed(food(CANNED), ceobe).ok, true);
  assert.deepEqual(fedProgress(ps, ceobe), { exp: 49, tasted: [MEAL, CANNED] });
  assertBondProgress(4, 2);
  const before = ps.pieceView(ceobe).ceobeFoodStats;
  near(before.hpPct, 3 * 0.20 + 5 * 0.22, '累计生命加成按食用当时等级计算');
  near(before.hpRegenRatio, 0.011, '四级食用的生命回复');

  for (const [id, exp] of [[CANNED, 50], [ORANGE, 51]]) {
    const snack = food(id);
    assert.equal(feed(snack, ceobe).ok, true);
    assert.equal(ps.find(snack.uid), null);
    const view = ps.pieceView(ceobe);
    assert.equal(view.uid, ceobe.uid);
    assert.equal(view.ceobeFood.level, 5);
    assert.equal(view.ceobeFood.exp, exp);
    assert.equal(ceobe.items, equipped);
    assert.deepEqual(ceobe.items.map(item => item.uid), equipmentUids);
  }
  assertBondProgress(5, 3);
  const expected = { ...before, hpRegenRatio: 0.022, atkPct: 0.022 };
  const input = ps.battleInput().units.find(u => u.uid === ceobe.uid);
  for (const stats of [ps.pieceView(ceobe).ceobeFoodStats, input.ceobeFoodStats]) {
    assert.deepEqual(Object.keys(stats).sort(), Object.keys(expected).sort());
    for (const [key, value] of Object.entries(expected)) near(stats[key], value, `保留并累积 ${key}`);
  }
});

test('专属刻俄伯满装备仍能吃，食物栏不接受普通装备且每份只结算一次', t => {
  const { match, ps, other, ceobe, op, food, feed, fill, ordinary } = fixture(t);
  const ceobeItems = ceobe.items = fill(ceobe);
  const opItems = op.items = fill(op);
  assert.equal(ceobeItems.length, ps.gd.equipSlots(ceobe.id));
  assert.equal(ceobeFoodSlotCount(ceobe), 1);
  assert.equal(ceobeFoodSlotCount(op), 0);
  assert.equal(canEquipCeobeFood(ceobe, ceobeItems.length, ps.gd.equipSlots(ceobe.id)), true);
  assert.equal(canEquipCeobeFood(op, opItems.length, ps.gd.equipSlots(op.id)), false);
  const stranger = other.newPiece('chess', ceobe.id);
  other.hand[0] = stranger;
  let hooks = 0;
  const dispatch = match.dispatchItem.bind(match);
  match.dispatchItem = (...args) => { hooks++; return dispatch(...args); };
  const snack = food();
  const priorCount = ps.stats.itemsEquipped;
  assert.equal(makeCtx(match, ps, {}, 'onEquip').equipDirect(snack.uid, ceobe.uid), false, '装备恢复入口不应占格或绕开食用结算');
  assert.equal(feed(snack, op).error, ERR.BAD_TARGET);
  assert.equal(feed(snack, op, opItems[0].uid).error, ERR.BAD_TARGET);
  assert.equal(feed(snack, ceobe, ceobeItems[0].uid).error, ERR.BAD_TARGET);
  assert.equal(feed(snack, stranger).error, ERR.BAD_TARGET);
  assert.equal(ps.find(snack.uid).piece, snack);
  assert.equal(ps.stats.itemsEquipped, priorCount);
  assert.equal(feed(snack, ceobe).ok, true);
  assert.equal(ps.find(snack.uid), null);
  assert.equal(feed(snack, ceobe).error, ERR.BAD_TARGET);
  assert.equal(feed(food(), ceobe).ok, true);
  assert.equal(feed(food(), ceobe).ok, true);
  assert.equal(ceobe.items, ceobeItems);
  assert.equal(op.items, opItems);
  assert.deepEqual(fedProgress(ps, ceobe), { exp: 3, tasted: [CANNED] });
  near(ps.pieceView(ceobe).ceobeFoodStats.hpRegenRatio, 0.03, '三份食物双倍叠加');
  assert.equal(ps.stats.itemsEquipped, priorCount + 3);
  assert.equal(hooks, 0, '食用不触发常规装备效果');

  // Avoid duplicate equipment across carriers triggering the ordinary automatic merge check.
  op.items = [];
  const before = ceobeItems.map(it => it.uid);
  const extra = food(ordinary.find(rec => !ceobeItems.some(it => it.id === rec.id)).id);
  assert.equal(feed(extra, ceobe, before[0]).ok, true);
  assert.equal(ceobe.items.length, ps.gd.equipSlots(ceobe.id));
  assert.equal(ps.find(before[0]), null, '普通装备依旧要替换，不能占食物栏');
  assert.equal(ps.find(extra.uid).area, 'equipped');
});

test('普通干员有空装备栏可食用，不占格、不获得经验，计入规则的实际占格数', t => {
  const { ps, op, food, feed, fill } = fixture(t, { morphPairing: 'plus' });
  const morph = Object.values(ps.gd.raw.items).find(rec => rec.canGiveBond);
  assert.ok(morph);
  op.items = fill(op);
  op.items.pop();
  op.items.push(ps.newPiece('item', morph.id));
  assert.equal(op.items.length, ps.gd.equipSlots(op.id), '外观件数已满，但同构体不占格');
  const before = op.items.slice();
  const snack = food();
  assert.equal(feed(snack, op).ok, true);
  assert.equal(ps.find(snack.uid), null);
  assert.deepEqual(op.items, before);
  assert.equal(ps.pieceView(op).ceobeFood, undefined);
  assert.deepEqual(ps.pieceView(op).ceobeFoodStats, { hpRegenRatio: 0.005 });
});

test('普通干员得到标注属性，刻俄伯得到双倍；只有合法的属性字段进入战斗', t => {
  const { match, ps, ceobe, op, food, feed } = fixture(t);
  const id = CANNED;
  const stats = { atkFlat: 7, defFlat: -5, hpPct: 0.25, atkMul: 1.5, blockCnt: 3, stunned: 1 };
  const originalItem = ps.gd.item.bind(ps.gd);
  ps.gd.item = itemId => itemId === id ? {
    ...ceobeFoodRecord(id), benefits: { stats, exp: 99, special: { funds: 99, status: 'stun' } },
  } : originalItem(itemId);
  const funds = ps.funds;
  assert.equal(feed(food(id), ceobe).ok, true);
  assert.equal(feed(food(id), op).ok, true);
  assert.equal(ps.funds, funds);
  const full = { atkFlat: 7, defFlat: -5, hpPct: 0.25 };
  const doubled = { atkFlat: 14, defFlat: -10, hpPct: 0.5 };
  assert.deepEqual(ps.pieceView(ceobe).ceobeFoodStats, doubled);
  assert.deepEqual(ps.pieceView(op).ceobeFoodStats, full);
  assert.deepEqual(fedProgress(ps, ceobe), { exp: 1, tasted: [id] });
  assert.equal(ps.pieceView(op).ceobeFood, undefined);

  const field = { version: VERSION, content: 'none', players: [ps.battleInput()] };
  const spec = buildBattleSpec(field);
  assert.deepEqual(spec.players[0].units.find(u => u.uid === ceobe.uid)?.ceobeFoodStats, doubled);
  assert.deepEqual(spec.players[0].units.find(u => u.uid === op.uid)?.ceobeFoodStats, full);
  const control = structuredClone(spec);
  for (const u of control.players[0].units) delete u.ceobeFoodStats;
  const base = match._specBattle(control);
  const fed = match._specBattle(JSON.parse(JSON.stringify(spec)));
  for (const [piece, gain] of [[op, full], [ceobe, doubled]]) {
    const u = fed.allyUnits.find(x => x.uid === piece.uid);
    const b = base.allyUnits.find(x => x.uid === piece.uid);
    assert.ok(u && b);
    const buff = u.buffs.find(x => x.key === 'item:ceobeFood:stats');
    assert.deepEqual(buff?.mods, gain);
    assert.equal(buff?.status, null);
    assert.ok(Math.abs((u.s.atk - b.s.atk) - gain.atkFlat * (b.cultMul?.atk ?? 1)) < 1e-8);
    assert.ok(Math.abs(u.s.maxHp / b.s.maxHp - (1 + gain.hpPct)) < 1e-8);
  }
});

function near(actual, expected, label) {
  assert.ok(Math.abs(actual - expected) < 1e-8, `${label}: ${actual} != ${expected}`);
}

test('二阶食物分别叠加，水果的攻速和法抗按百分比结算', t => {
  const { match, ps, ceobe, op, food, feed } = fixture(t);
  const makeSpec = () => buildBattleSpec({ version: VERSION, content: 'none', players: [ps.battleInput()] });
  const baseSpec = makeSpec();
  for (const [piece, scale] of [[op, 1], [ceobe, 2]]) {
    for (const id of [COFFEE, CHERRY, FRUIT, FRUIT]) assert.equal(feed(food(id), piece).ok, true);
    const gain = ps.pieceView(piece).ceobeFoodStats;
    near(gain.atkPct, 0.065 * scale, '攻击');
    near(gain.aspd, 3 * scale, '固定攻速');
    for (const key of ['hpPct', 'aspdPct', 'defPct', 'resPct']) near(gain[key], 0.02 * scale, key);
  }
  assert.equal(ps.pieceView(op).ceobeFood, undefined);
  assert.deepEqual(fedProgress(ps, ceobe), { exp: 8, tasted: [COFFEE, CHERRY, FRUIT] });
  const baseline = match._specBattle(baseSpec);
  const fed = match._specBattle(JSON.parse(JSON.stringify(makeSpec())));
  for (const [piece, scale] of [[op, 1], [ceobe, 2]]) {
    const b = baseline.allyUnits.find(u => u.uid === piece.uid);
    const u = fed.allyUnits.find(u => u.uid === piece.uid);
    for (const [battle, unit] of [[baseline, b], [fed, u]]) battle.addBuff(unit, { key: 'test:res', mods: { resFlat: 20 } });
    near(u.s.atk, b.s.atk * (1 + 0.065 * scale), '实战攻击');
    near(u.s.maxHp, b.s.maxHp * (1 + 0.02 * scale), '实战生命');
    near(u.s.def, b.s.def * (1 + 0.02 * scale), '实战防御');
    near(u.s.res, b.s.res * (1 + 0.02 * scale), '实战法抗');
    near(u.s.aspd, (b.s.aspd + 3 * scale) * (1 + 0.02 * scale), '实战攻速');
  }
});

test('三阶属性叠加；两种干员真实部署才获得护盾，零食盒增幅不重复解锁', t => {
  const { match, ps, ceobe, op, food, feed } = fixture(t);
  const makeSpec = () => buildBattleSpec({ version: VERSION, players: [ps.battleInput()], spawns: [{ enemyKey: 'enemy_1000_gopro_2', time: 10 }] });
  const control = makeSpec();
  for (const piece of [ceobe, op]) {
    for (const id of [BEANS, BEANS, FISH, SODA]) assert.equal(feed(food(id), piece).ok, true);
  }
  assert.deepEqual(fedProgress(ps, ceobe), { exp: 12, tasted: [BEANS, FISH, SODA] });
  assert.equal(ps.pieceView(op).ceobeFood, undefined);
  const spec = JSON.parse(JSON.stringify(makeSpec()));
  for (const piece of [ceobe, op]) {
    assert.equal(spec.players[0].units.find(u => u.uid === piece.uid).ceobeFoodDeployShield, 1);
  }
  const battle = match._specBattle(spec);
  const base = match._specBattle(control);
  const key = 'item:ceobeFood:deployShield';
  const unit = (b, piece) => b.allyUnits.find(u => u.uid === piece.uid);
  for (const piece of [ceobe, op]) assert.equal(unit(battle, piece).findBuff(key), null);
  battle.start();
  base.start();
  for (const [piece, scale] of [[ceobe, 2], [op, 1]]) {
    const u = unit(battle, piece), b = unit(base, piece);
    const stats = u.findBuff('item:ceobeFood:stats').mods;
    for (const k of ['hpPct', 'defPct', 'resPct']) near(stats[k], 0.04 * scale, k);
    near(u.s.defIgnorePct - b.s.defIgnorePct, 0.005 * scale, '防御穿透');
    near(u.s.resIgnorePct - b.s.resIgnorePct, 0.005 * scale, '法抗穿透');
    near(u.s.spRecovery - b.s.spRecovery, 0.3 * scale, '自然回技');
    assert.equal(u.findBuff(key)?.shieldHits, 1);
    battle.removeBuff(u, u.findBuff(key));
    battle.emit('deploy', { unit: u, initial: false, move: true });
    assert.equal(u.findBuff(key), null);
    battle.emit('deploy', { unit: u, initial: false });
    assert.equal(u.findBuff(key)?.shieldHits, 1);
    // Isolate the box effect from LV7's separate retroactive boost, exercised below.
    const progress = piece.meta.ceobeFood;
    for (let i = 0; i < 20; i++) assert.equal(feed(food(SNACK_BOX), piece).ok, true);
    if (piece === ceobe) piece.meta.ceobeFood = progress;
  }
  const boostedSpec = JSON.parse(JSON.stringify(makeSpec()));
  const boosted = match._specBattle(boostedSpec);
  boosted.start();
  for (const piece of [ceobe, op]) {
    const input = boostedSpec.players[0].units.find(u => u.uid === piece.uid);
    assert.equal(input.ceobeFoodDeployShield, 1, '护盾解锁标记不变');
    near(input.ceobeFoodBoost, 1, '二十盒加算为 +100%');
    near(unit(boosted, piece).findBuff(key)?.shieldHits, 2, '战斗中的护盾层数翻倍');
  }
});

test('三阶护盾的小数增幅只在真实部署时判定一层额外护盾', t => {
  const { ps, op, food, feed } = fixture(t);
  for (const id of [SNACK_BOX, BEANS, BEANS]) assert.equal(feed(food(id), op).ok, true);
  const input = ps.battleInput().units.find(u => u.uid === op.uid);
  const id = 'test_food_fractional_shield';
  const h = makeBattle({ content: 'none', defs: { chess: { [id]: chessRec({ id, skill: null }) } },
    players: [{ playerId: 'p1', seat: 0, side: 'L', units: [{ ...input, chessId: id }] }] });
  const battle = h.b, key = 'item:ceobeFood:deployShield';
  const unit = h.unit(op.uid);
  let draws = 0;
  let roll = 0.049;
  battle.rng = () => { draws++; return roll; };
  battle.start();
  assert.equal(draws, 1);
  assert.equal(unit.findBuff(key)?.shieldHits, 2);
  battle.removeBuff(unit, unit.findBuff(key));
  battle.emit('deploy', { unit, move: true });
  assert.equal(unit.findBuff(key), null);
  assert.equal(draws, 1);
  roll = 0.051;
  battle.emit('deploy', { unit });
  assert.equal(draws, 2);
  assert.equal(unit.findBuff(key)?.shieldHits, 1);
});

test('四阶食物：原技能仅免费重放一次，攻击成长仅由技能期间的攻击触发', t => {
  const { match, ps, ceobe, op, food, feed } = fixture(t);
  for (const piece of [ceobe, op]) {
    for (const id of [PATE, MORGAN, WATER, PATE, MORGAN]) assert.equal(feed(food(id), piece).ok, true);
  }
  assert.deepEqual(ps.pieceView(op).ceobeFoodStats, { atkPct: 0.05, aspd: -2 });
  assert.deepEqual(ps.pieceView(ceobe).ceobeFoodStats, { atkPct: 0.10, aspd: -4 });
  assert.deepEqual(fedProgress(ps, ceobe), { exp: 20, tasted: [PATE, MORGAN, WATER] });
  const spec = buildBattleSpec({ version: VERSION, players: [ps.battleInput()], spawns: [{ enemyKey: 'enemy_1000_gopro_2', time: 10 }] });
  const entry = p => spec.players[0].units.find(u => u.uid === p.uid);
  for (const piece of [ceobe, op]) {
    assert.equal(entry(piece).ceobeFoodRepeatSkill, true);
    assert.equal(entry(piece).ceobeFoodSkillAttack, true);
  }
  const battle = match._specBattle(JSON.parse(JSON.stringify(spec)));
  battle.start();
  const dog = battle.allyUnits.find(u => u.uid === ceobe.uid);
  const target = battle.allyUnits.find(u => u.uid === op.uid);
  const skill = dog.skill, key = 'item:ceobeFood:skillAttack';
  const castAttack = (u, isSkill) => battle.emit('attack', { attacker: u, targets: [target], isSkill });
  const finishAxe = () => { castAttack(dog, true); skill.onAttackReleased(); skill.onAttackPerformed([target], true); };
  let draws = 0;
  battle.rng = () => { draws++; return 0.0199; };
  castAttack(dog, false);
  assert.equal(dog.findBuff(key), null);
  const first = skill.id;
  assert.ok(skill.activate('fixture', { free: true }));
  finishAxe();
  assert.equal(skill.id, first);
  assert.equal(skill.pending, true);
  assert.equal(skill.activations, 2);
  finishAxe();
  assert.equal(draws, 1, '重放结束不得再次掷骰');
  assert.equal(skill.def.index, 1);
  near(dog.findBuff(key)?.mods.atkPct, 0.02, '两次攻击各叠一层');
  battle.rng = () => { draws++; return 0.02; };
  assert.ok(skill.activate('fixture', { free: true }));
  castAttack(dog, false); // A duration skill can buff a normal attack without changing its damage profile.
  skill.tick(skill.timeLeft);
  assert.equal(draws, 2);
  assert.equal(skill.def.index, 2, '刚好 2% 不重放');
  near(dog.findBuff(key)?.mods.atkPct, 0.03, '持续技能中的攻击也计入');
  assert.ok(skill.activate('fixture', { free: true }));
  skill.end('death');
  assert.equal(draws, 2, '中断不掷骰');
});

test('普通干员的非轮换技能自然结束可重放；零食盒增幅重放概率和摩根攻击成长', t => {
  const { ps, op, food, feed } = fixture(t);
  for (const id of [PATE, MORGAN, SNACK_BOX, SNACK_BOX]) assert.equal(feed(food(id), op).ok, true);
  const input = ps.battleInput().units.find(u => u.uid === op.uid);
  assert.equal(input.ceobeFoodRepeatSkill, true);
  assert.equal(input.ceobeFoodSkillAttack, true);
  near(input.ceobeFoodBoost, 0.10, '两盒共 +10%');

  const cases = [
    { kind: 'duration', spec: { kind: 'duration', duration: 1 }, finish: skill => skill.tick(skill.timeLeft) },
    { kind: 'instant', spec: { kind: 'instant' }, finish: () => {} },
    { kind: 'ammo', spec: { kind: 'ammo', ammo: 2 }, finish: skill => {
      skill.onAttackPerformed([], true);
      assert.equal(skill.ammoLeft, 1);
      skill.onAttackPerformed([], true);
    } },
  ];
  for (const { kind, spec, finish } of cases) {
    const id = `test_food_${kind}`;
    const h = makeBattle({
      content: 'generic', kits: { [id]: () => ({ skill: spec }) }, hooks: ['skillStart', 'skillEnd'],
      defs: { chess: { [id]: chessRec({ id }) }, enemies: { target: enemyRec({ key: 'target' }) } },
      players: [{ playerId: 'p1', seat: 0, side: 'L', units: [{ ...input, chessId: id }] }],
    });
    const battle = h.b;
    battle.start();
    const unit = h.unit(op.uid), skill = unit.skill;
    assert.equal(unit.kit?.skillRotation, undefined);
    assert.equal(skill.kind, kind);
    const skillId = skill.id;
    const target = h.spawn('target', { pos: [9, 6] });
    const attack = () => battle.emit('attack', { attacker: unit, targets: [target], isSkill: false });
    const key = 'item:ceobeFood:skillAttack';
    attack();
    assert.equal(unit.findBuff(key), null, `${kind}: 普通攻击无攻击成长`);
    let draws = 0;
    battle.rng = () => { draws++; return 0.021; }; // Above 2%, below 2.2% after two boxes.
    skill.gainSp(skill.spCost, 'init', true);
    assert.ok(skill.ready);
    assert.ok(skill.activate('fixture'));
    if (kind !== 'instant') attack();
    finish(skill);
    assert.equal(skill.id, skillId);
    assert.equal(skill.activations, 2, `${kind}: 自然结束后免费重放一次`);
    assert.equal(skill.charges, 0, `${kind}: 原技能已耗尽唯一充能`);
    if (kind !== 'instant') {
      assert.equal(skill.active, true);
      attack();
      near(unit.findBuff(key)?.mods.atkPct, 0.022, `${kind}: 两次技能攻击各加 1.1%`);
      finish(skill);
    }
    assert.equal(skill.active, false);
    assert.equal(draws, 1, `${kind}: 重放结束不再掷骰`);
    assert.deepEqual(h.hooksOf('skillStart').map(e => e.reason), ['fixture', 'foodRepeat']);
    assert.deepEqual(h.hooksOf('skillEnd').map(e => e.reason), [kind, kind]);
    if (kind !== 'instant') {
      for (const reason of ['withdrawn', 'death']) {
        assert.ok(skill.activate('fixture', { free: true }));
        skill.end(reason);
        assert.equal(skill.active, false);
      }
      assert.equal(draws, 1, `${kind}: 撤回或阵亡中断时不掷骰`);
    }
    assert.equal(battle.errorCount, 0);
  }
});

test('五阶：装备和技能条件属性可叠加；两种干员的炎国小炒均附加灼燃损伤', t => {
  const { match, ps, ceobe, op, food, feed, ordinary } = fixture(t);
  // Feed before equipping so the ordinary operator always has a free slot.
  for (const piece of [ceobe, op]) {
    for (const id of [LIQUEUR, SIRACUSA_FOOD, STIR_FRY, LIQUEUR, SIRACUSA_FOOD, STIR_FRY]) {
      assert.equal(feed(food(id), piece).ok, true);
    }
  }
  for (const id of [SNACK_BOX, SNACK_BOX]) assert.equal(feed(food(id), op).ok, true);
  ceobe.items = [ps.newPiece('item', ordinary[0].id), ps.newPiece('item', ordinary[1].id)];
  op.items = [ps.newPiece('item', ordinary[2].id)];
  assert.deepEqual(ps.pieceView(op).ceobeFoodStats, { atkPctPerEquip: 0.10, atkPctDuringSkill: 0.20 });
  const ceobeStats = ps.pieceView(ceobe).ceobeFoodStats;
  near(ceobeStats.atkPctPerEquip, 0.21, '第 2 份装备加成在三级食用');
  near(ceobeStats.atkPctDuringSkill, 0.42, '第 2 份技能加成在三级食用');
  assert.deepEqual(fedProgress(ps, ceobe), { exp: 30, tasted: [LIQUEUR, SIRACUSA_FOOD, STIR_FRY] });
  const spec = buildBattleSpec({ version: VERSION, players: [ps.battleInput()], spawns: [{ enemyKey: 'enemy_1000_gopro_2', time: 10 }] });
  const entry = p => spec.players[0].units.find(u => u.uid === p.uid);
  for (const piece of [ceobe, op]) assert.equal(entry(piece).ceobeFoodBurn, true);
  const battle = match._specBattle(JSON.parse(JSON.stringify(spec)));
  battle.start();
  const dog = battle.allyUnits.find(u => u.uid === ceobe.uid);
  const other = battle.allyUnits.find(u => u.uid === op.uid);
  const passive = 'item:ceobeFood:stats', active = 'item:ceobeFood:skillAtkPct';
  near(dog.findBuff(passive).mods.atkPct, 0.42, '刻俄伯两件装备');
  near(other.findBuff(passive).mods.atkPct, 0.11, '普通干员一件装备，零食盒提高 10%');
  assert.equal(dog.findBuff(active), null);
  assert.ok(dog.skill.activate('fixture', { free: true }));
  near(dog.findBuff(active).mods.atkPct, 0.42, '刻俄伯技能期间');
  dog.skill.end('withdrawn');
  assert.equal(dog.findBuff(active), null);
  const enemy = battle.spawnEnemy('enemy_1000_gopro_2');
  const hits = [];
  const settled = new Map();
  battle.on('damageApplied', event => { if (event.target === enemy) settled.set(event.source, event.amount); });
  battle.on('damaged', event => { if (event.target === enemy && event.type === 'element') hits.push(event); });
  for (const [unit, ratio] of [[dog, 0.02], [other, 0.022]]) {
    const gauge = enemy.elem.burn;
    battle.dealDamage({ source: unit, target: enemy, amount: 100, type: 'true' });
    assert.ok(settled.get(unit) > 0);
    assert.equal(hits.length, 1, '重复食用只附加一次灼燃损伤');
    const [hit] = hits.splice(0);
    assert.equal(hit.source, unit);
    assert.equal(hit.dmg.element, 'burn');
    near(hit.dmg.amount, settled.get(unit) * ratio, '灼燃按实际结算伤害及零食盒增幅计算');
    assert.ok(enemy.elem.burn > gauge, '叠加灼燃槽而非附加生命伤害');
  }
});

test('六阶零食盒前后通用、每盒加算 5%，不改食用时属性、经验及免疫标志', t => {
  const { ps, ceobe, op, food, feed } = fixture(t);
  const battleInput = piece => ps.battleInput().units.find(u => u.uid === piece.uid);
  const give = (id, piece) => assert.equal(feed(food(id), piece).ok, true);
  for (const [piece, scale] of [[ceobe, 2], [op, 1]]) {
    give(WATER, piece);
    const alreadyFed = { atkPct: 0.05 * scale, aspd: -2 * scale };
    assert.deepEqual(battleInput(piece).ceobeFoodStats, alreadyFed);
    give(SNACK_BOX, piece);
    assert.deepEqual(ps.pieceView(piece).ceobeFoodStats, alreadyFed);
    const afterBox = battleInput(piece);
    assert.equal(afterBox.ceobeFoodBoost, 0.05, '一盒增加数值 0.05，刻俄伯也不翻倍');
    if (piece === ceobe) assert.equal(battleInput(op).ceobeFoodBoost, undefined, '只增幅食用者');
    for (const [key, value] of Object.entries(alreadyFed)) near(afterBox.ceobeFoodStats[key], value * 1.05, `先食用的 ${key}`);

    give(COCOA, piece);
    give(MEAL, piece);
    near(battleInput(piece).ceobeFoodStats.lowHpDamagePct, 0.10 * scale * 1.05, '后食用的低血增伤也受第一盒增幅');
    near(battleInput(piece).ceobeFoodStats.hpPct, 0.10 * scale * (piece === ceobe ? 1.10 : 1) * 1.05, '后食用的生命属性也受第一盒增幅');
    give(SNACK_BOX, piece);
    give(COCOA, piece);
    give(MEAL, piece);
    const raw = {
      ...alreadyFed, lowHpDamagePct: (piece === ceobe ? 0.42 : 0.20), defIgnorePct: (piece === ceobe ? 0.042 : 0.020), resIgnorePct: (piece === ceobe ? 0.042 : 0.020),
      hpPct: (piece === ceobe ? 0.44 : 0.20), defPct: (piece === ceobe ? 0.44 : 0.20), resPct: (piece === ceobe ? 0.44 : 0.20),
    };
    for (const [key, value] of Object.entries(raw)) near(ps.pieceView(piece).ceobeFoodStats[key], value, `原始属性 ${key}`);
    const input = battleInput(piece);
    const totalBoost = 0.10;
    near(input.ceobeFoodBoost, totalBoost, '两盒对现有和之后获得的效果均加算 +10%');
    assert.equal(input.ceobeFoodElementImmune, true, '重复食用和增幅不改变布尔标志');
    for (const [key, value] of Object.entries(raw)) near(input.ceobeFoodStats[key], value * (1 + totalBoost), `乘算增幅 ${key}`);
    const spec = JSON.parse(JSON.stringify(buildBattleSpec({ version: VERSION, players: [ps.battleInput()] })));
    const serialized = spec.players[0].units.find(u => u.uid === piece.uid);
    assert.equal(serialized.ceobeFoodBoost, input.ceobeFoodBoost);
    assert.equal(serialized.ceobeFoodElementImmune, true);
    assert.deepEqual(serialized.ceobeFoodStats, input.ceobeFoodStats);
  }
  assert.deepEqual(fedProgress(ps, ceobe), { exp: 40, tasted: [WATER, SNACK_BOX, COCOA, MEAL] });
  assert.equal(ps.pieceView(op).ceobeFood, undefined, '普通干员食用六阶食物也不记录经验');
});

test('升级前锁定一次性效果增幅；七阶以后全食物增幅增长并与零食盒乘算', t => {
  const { ps, ceobe, food, feed } = fixture(t);
  const skillFood = 'item_hex_ceobe_food_4_morgan';
  const box = id => assert.equal(feed(food(id), ceobe).ok, true);
  const feedTo = total => {
    let exp = ps.pieceView(ceobe).ceobeFood.exp;
    while (exp + 6 <= total) { box(MEAL); exp += 6; }
    while (exp < total) { box(CANNED); exp++; }
    assert.equal(ps.pieceView(ceobe).ceobeFood.exp, total);
  };
  feedTo(11);
  assert.equal(ps.pieceView(ceobe).ceobeFood.level, 2);
  box(skillFood);
  let effective = ps.battleInput().units.find(unit => unit.uid === ceobe.uid);
  assert.equal(effective.ceobeFoodSkillAttack, true);
  assert.equal(effective.ceobeFoodSpecialBonuses?.ceobeFoodSkillAttack, undefined, '二级时解锁的不追溯未来增幅');
  assert.equal(ps.pieceView(ceobe).ceobeFood.exp, 15);
  assert.equal(ps.pieceView(ceobe).ceobeFood.level, 3);
  box('item_hex_ceobe_food_3'); // 特级馥郁咖啡豆首次解锁部署护盾。
  effective = ps.battleInput().units.find(unit => unit.uid === ceobe.uid);
  near(effective.ceobeFoodSpecialBonuses?.ceobeFoodDeployShield, 0.10, '三级食用时锁定 10%');
  feedTo(30);
  assert.equal(ps.pieceView(ceobe).ceobeFood.level, 4);
  feedTo(50);
  box('item_hex_ceobe_food_4'); // A new, distinct special first eaten at level 5 captures +10%.
  effective = ps.battleInput().units.find(unit => unit.uid === ceobe.uid);
  near(effective.ceobeFoodSpecialBonuses.ceobeFoodRepeatSkill, 0.10, '五级新效果仍为 10%');
  feedTo(75);
  assert.equal(ps.pieceView(ceobe).ceobeFood.level, 6);
  box('item_hex_ceobe_food_5_stir_fry');
  effective = ps.battleInput().units.find(unit => unit.uid === ceobe.uid);
  near(effective.ceobeFoodSpecialBonuses.ceobeFoodBurn, 0.20, '六级起新效果提升为 20%');
  box(SNACK_BOX);
  feedTo(105);
  assert.equal(ps.pieceView(ceobe).ceobeFood.level, 7);
  const rawAtLevel7 = ps.pieceView(ceobe).ceobeFoodStats;
  effective = ps.battleInput().units.find(unit => unit.uid === ceobe.uid);
  const boost7 = (1.05 * 1.5) - 1;
  near(effective.ceobeFoodBoost, boost7, '七阶全体 +50% 与零食箱 +5% 乘算');
  for (const [key, value] of Object.entries(rawAtLevel7)) near(effective.ceobeFoodStats[key], value * (1 + boost7), `七阶追溯 ${key}`);
  const rawBonusBeforeFutureFood = ps.pieceView(ceobe).ceobeFoodStats?.atkPctPerEquip ?? 0;
  box(LIQUEUR); // LV7 future stat gain is captured at +20%, then retroactively multiplied by 1.5.
  effective = ps.battleInput().units.find(unit => unit.uid === ceobe.uid);
  const newRawBonus = ps.pieceView(ceobe).ceobeFoodStats.atkPctPerEquip - rawBonusBeforeFutureFood;
  near(newRawBonus, 0.05 * 2 * 1.20, '七阶之后食用的新属性先享 20% 未来加成');
  near(effective.ceobeFoodStats.atkPctPerEquip, ps.pieceView(ceobe).ceobeFoodStats.atkPctPerEquip * (1 + boost7), '七阶新食物再追溯乘以 1.5');
  box('item_hex_ceobe_food_6_snack_box');
  effective = ps.battleInput().units.find(unit => unit.uid === ceobe.uid);
  const boost8 = (1.10 * 1.5) - 1;
  near(effective.ceobeFoodBoost, boost8, '新增零食箱仍独立叠加于七阶全体加成');
  for (const [key, value] of Object.entries(ps.pieceView(ceobe).ceobeFoodStats)) near(effective.ceobeFoodStats[key], value * (1 + boost8), `七阶与箱乘算 ${key}`);
  feedTo(144);
  box(MEAL); // LV8 / 150 exp; +60% retroactive
  assert.equal(ps.pieceView(ceobe).ceobeFood.level, 8);
  effective = ps.battleInput().units.find(unit => unit.uid === ceobe.uid);
  near(effective.ceobeFoodBoost, (1.10 * 1.6) - 1, '每超过 7 级后再 +10%');
});

test('六阶实战：餐只免疫元素槽，可可仅对结算前严格低于半血的敌人增伤', t => {
  const { match, ps, ceobe, op, food, feed } = fixture(t);
  const makeSpec = () => buildBattleSpec({ version: VERSION, content: 'none', players: [ps.battleInput()],
    spawns: [{ enemyKey: 'enemy_1000_gopro_2', time: 10 }] });
  const baseline = match._specBattle(makeSpec());
  for (const piece of [ceobe, op]) {
    for (const id of [MEAL, COCOA, MEAL, COCOA, SNACK_BOX, SNACK_BOX]) assert.equal(feed(food(id), piece).ok, true);
  }
  const battle = match._specBattle(JSON.parse(JSON.stringify(makeSpec())));
  for (const b of [baseline, battle]) b.start();
  const enemy = battle.spawnEnemy('enemy_1000_gopro_2');
  const baseEnemy = baseline.spawnEnemy('enemy_1000_gopro_2');
  const unit = (b, piece) => b.allyUnits.find(u => u.uid === piece.uid);
  const hpDamage = (b, source, target, type = 'true') => {
    const before = target.hp;
    b.dealDamage({ source, target, type, amount: 100, element: 'burn' });
    return before - target.hp;
  };
  for (const [piece, scale] of [[ceobe, 2], [op, 1]]) {
    const fed = unit(battle, piece), unfed = unit(baseline, piece);
    for (const [b, u] of [[battle, fed], [baseline, unfed]]) b.addBuff(u, { key: 'test:baseRes', mods: { resFlat: 20 } });
    const mealBonus = 0.20 * scale * 1.10;
    const cocoaPortions = piece === ceobe ? 1 + 1.10 : 2; // Second cocoa is eaten after Ceobe reaches LV3.
    const cocoaBonus = 0.10 * scale * cocoaPortions * 1.10;
    for (const k of ['maxHp', 'def', 'res']) near(fed.s[k], unfed.s[k] * (1 + mealBonus), `实战三维 ${k}`);
    for (const stat of ['defIgnorePct', 'resIgnorePct']) near(fed.s[stat] - unfed.s[stat], 0.01 * scale * cocoaPortions * 1.10, `全能穿透 ${stat}`);

    const applyGauge = (b, source, target) => b.dealElementDamage({ source, target, element: 'burn', amount: 100 });
    const gauge = fed.elem.burn, hp = fed.hp;
    assert.ok(applyGauge(baseline, baseEnemy, unfed) > 0, '未食用者正常积累元素损伤');
    assert.equal(applyGauge(battle, enemy, fed), 0);
    assert.equal(fed.elem.burn, gauge);
    assert.equal(fed.hp, hp);
    assert.ok(hpDamage(battle, enemy, fed, 'elemental') > 0, '元素类生命伤害仍可命中');
    assert.equal(fed.elem.burn, gauge, '元素类生命伤害不是元素槽损伤');

    for (const delta of [1, 0, -1]) {
      enemy.hp = enemy.s.maxHp / 2 + delta;
      baseEnemy.hp = baseEnemy.s.maxHp / 2 + delta;
      const ordinaryDamage = hpDamage(baseline, unfed, baseEnemy);
      near(hpDamage(battle, fed, enemy), ordinaryDamage * (delta < 0 ? 1 + cocoaBonus : 1), `攻击前距半血 ${delta}`);
    }
    enemy.hp = enemy.s.maxHp / 2 - 1;
    baseEnemy.hp = baseEnemy.s.maxHp / 2 - 1;
    near(applyGauge(battle, fed, enemy), applyGauge(baseline, unfed, baseEnemy), '可可增伤不作用于敌人的元素槽');
  }
});

test('真实一阶食物可叠加，普通干员原值，刻俄伯双倍；按实战生命上限回复', t => {
  const { match, ps, ceobe, op, food, feed } = fixture(t);
  setGameData(ps.gd.raw); // The local sim content registry otherwise reads the default season's item IDs.
  t.after(() => setGameData(null));
  const pegasus = 'chess_item_6_12_e_a'; // 天马之耀：+50% 攻击、+60% 最大生命、8% 最大生命/秒。
  const rainbow = 'chess_item_1_06_e_a'; // 虹彩活血饮料：75 生命/秒，无法被其他单位治疗。
  assert.equal(feed(food(pegasus), ceobe).ok, true);
  assert.equal(feed(food(rainbow), op).ok, true);
  const makeSpec = () => buildBattleSpec({ version: VERSION, players: [ps.battleInput()],
    // Leave the field running without attacks or incoming damage during the recovery measurement.
    spawns: [{ enemyKey: 'enemy_1000_gopro_2', time: 10 }] });
  const controlSpec = makeSpec();
  for (const piece of [ceobe, op]) {
    for (let count = 1; count <= 2; count++) {
      for (const id of [CANNED, SEAWEED, ORANGE]) {
        const item = food(id);
        assert.equal(feed(item, piece).ok, true);
        assert.equal(ps.find(item.uid), null);
      }
      const scale = count * (piece === ceobe ? 2 : 1);
      assert.deepEqual(ps.pieceView(piece).ceobeFoodStats, {
        hpRegenRatio: 0.005 * scale, aspd: scale, atkPct: 0.01 * scale,
      });
    }
  }
  assert.deepEqual(fedProgress(ps, ceobe), { exp: 6, tasted: [CANNED, SEAWEED, ORANGE] });
  assert.equal(ps.pieceView(op).ceobeFood, undefined);
  assert.deepEqual(ceobe.items.map(it => it.id), [pegasus]);
  assert.deepEqual(op.items.map(it => it.id), [rainbow]);

  const spec = JSON.parse(JSON.stringify(makeSpec()));
  const control = match._specBattle(controlSpec);
  const fed = match._specBattle(spec);
  const cases = [
    { piece: ceobe, gain: { hpRegenRatio: 0.02, aspd: 4, atkPct: 0.04 }, gearRegen: hp => 0.08 * hp },
    { piece: op, gain: { hpRegenRatio: 0.01, aspd: 2, atkPct: 0.02 }, gearRegen: () => 75 },
  ];
  control.start();
  fed.start();
  for (const { piece, gain, gearRegen } of cases) {
    const u = fed.allyUnits.find(x => x.uid === piece.uid);
    const b = control.allyUnits.find(x => x.uid === piece.uid);
    assert.ok(u?.deployed && b?.deployed);
    assert.deepEqual(spec.players[0].units.find(x => x.uid === piece.uid)?.ceobeFoodStats, gain);
    assert.deepEqual(u.findBuff('item:ceobeFood:stats')?.mods, gain);
    assert.equal(b.findBuff('item:ceobeFood:stats'), null);
    const { add, mul } = aggregateMods(b.buffs);
    if (piece === ceobe) assert.ok(add.atkPct >= 0.5, '普通装备已有攻击加成');
    const atkGain = (b.base.atk + (add.atkFlat ?? 0)) * gain.atkPct * (mul.atkMul ?? 1) * (b.cultMul?.atk ?? 1);
    near(u.s.atk - b.s.atk, atkGain, '攻击加算不乘已有攻击百分比');
    near(u.s.aspd - b.s.aspd, gain.aspd, '攻速');
    near(u.s.maxHp, b.s.maxHp, '食物不提高生命上限');
    if (piece === ceobe) assert.ok(u.s.maxHp > u.base.maxHp, '装备已修改实战生命上限');
    near(b.s.hpRegen, gearRegen(b.s.maxHp), '普通装备回复不变');
    near(u.s.hpRegen - b.s.hpRegen, gain.hpRegenRatio * u.s.maxHp, '食物按实战生命上限回复');
    for (const [battle, unit] of [[fed, u], [control, b]]) {
      battle.addBuff(unit, { key: 'test:maxHpAndAntiHeal', mods: { hpPct: 0.25, healingTakenMul: 0.25 }, flags: { healFree: true } });
      unit.hp = unit.s.maxHp / 2;
    }
  }

  for (const battle of [control, fed]) {
    let events = 0;
    battle.on('hpChanged', ({ source, target, kind }) => {
      if (!cases.some(({ piece }) => piece.uid === target.uid)) return;
      assert.equal(source, target, '生命回复是自身回复');
      assert.equal(kind, 'regen');
      events++;
    });
    const seconds = 1;
    for (let i = 0; i < Math.round(seconds / battle.dt); i++) battle.step();
    assert.equal(battle.errorCount, 0);
    assert.ok(events >= cases.length);
    near(battle.time, seconds, '实际战斗时长');
    for (const { piece, gain, gearRegen } of cases) {
      const u = battle.allyUnits.find(x => x.uid === piece.uid);
      const expected = gearRegen(u.s.maxHp) + (battle === fed ? gain.hpRegenRatio * u.s.maxHp : 0);
      near(u.hp - u.s.maxHp / 2, expected * seconds, '禁疗且受疗倍率下降时，按新生命上限实际回复');
    }
  }
});
