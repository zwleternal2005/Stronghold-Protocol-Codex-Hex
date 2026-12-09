import test from 'node:test';
import assert from 'node:assert/strict';
import { getData } from '../server/data.js';
import { Match } from '../server/match/Match.js';
import { advanceHexEffects, applyHexEffect } from '../server/match/hexEffects.js';
import { VirtualScheduler } from '../server/match/scheduler.js';
import { CEOBE_DELIVERY_CARD, HEX_BY_NAME } from '../shared/hexCatalog.js';
import { CEOBE_FOOD_IDS, ceobeFoodRecord } from '../shared/ceobeFood.js';
import { CEOBE_ID } from '../shared/diy.js';

test('休整开始只结算一次回合经验，可在备战区升阶并立即解锁赠餐', t => {
  const { match, ps } = fixture(t, 5);
  const ceobe = ps.newPiece('chess', CEOBE_ID);
  ceobe.meta = { ceobeFood: { exp: 100, tasted: [CEOBE_FOOD_IDS[0]] }, ceobeFoodStats: { atkPct: .02 } };
  assert.ok(ps.stow(ceobe, { allowTemp: false }));
  const items = ceobe.items;
  match.enterPrep();
  assert.equal(ps.pieceView(ceobe).ceobeFood.level, 7);
  assert.deepEqual(ceobe.meta.ceobeFood, { exp: 105, tasted: [CEOBE_FOOD_IDS[0]] });
  assert.deepEqual(ceobe.meta.ceobeFoodStats, { atkPct: .02 });
  assert.equal(ceobe.items, items);
  assert.equal(ownedFood(ps).length, 2);
  match.enterPrep();
  assert.equal(ceobe.meta.ceobeFood.exp, 105);
  assert.equal(ownedFood(ps).length, 2);
  match.round = 6;
  match.enterPrep();
  assert.equal(ceobe.meta.ceobeFood.exp, 111);
  assert.equal(ownedFood(ps).length, 4);
});

const card = HEX_BY_NAME.get(CEOBE_DELIVERY_CARD);

function fixture(t, round, seed = 7) {
  const match = new Match({ mode: 'coop', difficulty: 'FUNNY', seed, scheduler: new VirtualScheduler(),
    seats: [{ seat: 0, playerId: 'p1', name: '一', connected: true }],
    data: getData({ log: { warn() {}, error() {} } }), send() {}, broadcast() {}, onEnd() {} });
  t.after(() => match.dispose());
  match.round = round;
  return { match, ps: match.players.get('p1') };
}

function pickDelivery(match, ps) {
  return match.applyHex(ps, { round: match.round, options: new Map([[ps.playerId, [card]]]) }, 0);
}

function ownedFood(ps) {
  return ps.itemCards().filter(piece => ceobeFoodRecord(piece.id));
}

function deliverAtPrep(match, ps) {
  return advanceHexEffects(match, ps, 'prepStart').find(result => result.name === CEOBE_DELIVERY_CARD);
}

function checkDelivery(result, tier) {
  assert.equal(result?.status, 'applied');
  assert.equal(result.granted.length, 1);
  assert.equal(ceobeFoodRecord(result.granted[0])?.tier, tier);
  return result.granted[0];
}

test('订餐服务是无需刻俄伯的金色海克斯，选中即免费发放，同回合和重复结算不补发', t => {
  const { match, ps } = fixture(t, 0);
  const counters = { ...ps.round };
  const { funds } = ps;
  assert.equal(card.rarity, '金');
  assert.equal(deliverAtPrep(match, ps), undefined);
  assert.equal(pickDelivery(match, ps), true);
  assert.deepEqual(ps.hexPicks.map(pick => pick.name), [CEOBE_DELIVERY_CARD]);
  assert.deepEqual(ownedFood(ps).map(piece => ceobeFoodRecord(piece.id).tier), [1]);
  assert.equal(deliverAtPrep(match, ps), undefined);
  assert.equal(pickDelivery(match, ps), false);
  assert.equal(applyHexEffect(match, ps, card).status, 'applied');
  assert.equal(ownedFood(ps).length, 1);

  for (const [round, tier] of [[1, 1], [2, 1], [3, 2], [4, 2], [5, 3], [7, 4], [9, 5], [11, 6], [12, 6], [30, 6]]) {
    match.round = round;
    assert.deepEqual(advanceHexEffects(match, ps, 'roundStart'), []);
    checkDelivery(deliverAtPrep(match, ps), tier);
    assert.equal(deliverAtPrep(match, ps), undefined);
  }
  assert.equal(ownedFood(ps).length, 11);
  assert.equal(ps.funds, funds);
  assert.deepEqual(ps.round, counters);
});

test('订餐服务在普通物品栏满时进入原生暂存，不走装备发放和池流水', t => {
  const { match, ps } = fixture(t, 5);
  while (ps.handSlot('item') >= 0) {
    assert.ok(ps.stow(ps.newPiece('item', CEOBE_FOOD_IDS[0]), { allowTemp: false }));
  }
  const old = new Set(ownedFood(ps).map(piece => piece.uid));
  ps.acquireItem = () => { assert.fail('food delivery must not acquire pooled equipment'); };
  assert.equal(pickDelivery(match, ps), true);
  const added = ownedFood(ps).filter(piece => !old.has(piece.uid));
  assert.equal(added.length, 1);
  assert.equal(added[0].poolCopies, 0);
  assert.equal(ceobeFoodRecord(added[0].id).tier, 3);
  assert.ok(ps.temp.includes(added[0]));
  assert.ok(ps._tempDue.has(added[0].uid));
});

test('订餐服务按种子、席位和回合独立取样，不推进商店随机流', t => {
  const early = fixture(t, 1, 528);
  const late = fixture(t, 10, 528);
  assert.equal(pickDelivery(early.match, early.ps), true);
  assert.equal(pickDelivery(late.match, late.ps), true);
  early.match.rngShop();
  early.match.rngShop();
  early.match.rngDraft();
  const earlyShop = early.match.rngShop.state();
  const lateShop = late.match.rngShop.state();
  early.match.round = late.match.round = 11;
  const earlyId = checkDelivery(deliverAtPrep(early.match, early.ps), 6);
  assert.equal(checkDelivery(deliverAtPrep(late.match, late.ps), 6), earlyId);
  assert.equal(early.match.rngShop.state(), earlyShop);
  assert.equal(late.match.rngShop.state(), lateShop);
});
