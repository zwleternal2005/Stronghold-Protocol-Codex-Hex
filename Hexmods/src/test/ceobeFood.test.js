import test from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../server/match/Match.js';
import { getVersionData } from '../server/data.js';
import { VirtualScheduler } from '../server/match/scheduler.js';
import { MetaRegistry } from '../server/match/effectsMeta.js';
import { registerBuiltins } from '../server/match/builtinMeta.js';
import { ERR, GEO, PHASE } from '../shared/constants.js';
import { CEOBE_ID } from '../shared/diy.js';
import { CEOBE_FOOD_CONFIG, CEOBE_FOOD_IDS, ceobeFoodRecord, ceobeFoodState } from '../shared/ceobeFood.js';
import { canPlace, equipReplaces } from '../public/js/ui/gameLogic/placement.js';

function fixture(t) {
  const data = getVersionData('act3autochess@V3_1_1', { log: { warn() {}, error() {} } });
  const match = new Match({
    mode: 'coop', difficulty: 'FUNNY', seed: 392, scheduler: new VirtualScheduler(),
    seats: [{ seat: 0, playerId: 'p1', name: '甲', connected: true }, { seat: 1, playerId: 'p2', name: '乙', connected: true }],
    data, registry: registerBuiltins(new MetaRegistry(), data), globalSettings: { infiniteFunds: false },
    send() {}, broadcast() {}, onEnd() {},
  });
  t.after(() => match.dispose());
  match.round = 1;
  match.phase = PHASE.PREP;
  const ps = match.players.get('p1'), other = match.players.get('p2');
  ps.startRound(1);
  other.startRound(1);
  ps.funds = 50;
  const ceobe = ps.newPiece('chess', CEOBE_ID);
  const rolls = [];
  let nextRoll = () => 0;
  ps._ceobeFoodRng = () => {
    const roll = nextRoll();
    rolls.push(roll);
    return roll;
  };
  const deploy = () => ps.board.set('9,2', ceobe);
  const setRoll = (...values) => {
    let i = 0;
    nextRoll = () => values[Math.min(i++, values.length - 1)];
  };
  return { match, ps, other, ceobe, rolls, deploy, setRoll };
}

const foods = ps => ps.shop.slots.filter(s => s && !s.sold && ceobeFoodRecord(s.id));
const slotOf = ps => ps.shop.slots.findIndex(s => s && !s.sold && ceobeFoodRecord(s.id));
const chessAtTier = (ps, tier) => [...ps.m.pool.entries.keys()].find(id => ps.gd.tierOf(id) === tier);
const rolledCard = (ps, tier, price) => {
  const id = chessAtTier(ps, tier);
  assert.ok(id, `fixture needs a ${tier}-tier chess`);
  return { kind: 'chess', id, basePrice: price ?? ps.gd.chessPrice(id), sold: false, frozen: false };
};

// Commands are tested through the public dispatch; setup uses server records to isolate the food chain.
test('食物不进装备池，只有己方上阵专属棋时才按新干员位独立掷骰并继承阶数', t => {
  const { match, ps, other, ceobe, rolls, deploy, setRoll } = fixture(t);
  const tiers = [1, 2, 3, 4, 5, 6].flatMap(tier => [tier, tier, tier]);
  assert.equal(CEOBE_FOOD_IDS.length, tiers.length);
  assert.equal(new Set(CEOBE_FOOD_IDS).size, tiers.length);
  assert.deepEqual(CEOBE_FOOD_IDS.slice(-3), [
    'item_hex_ceobe_food_6', 'item_hex_ceobe_food_6_cocoa', 'item_hex_ceobe_food_6_snack_box',
  ]);
  for (const [i, id] of CEOBE_FOOD_IDS.entries()) {
    const rec = ps.gd.item(id);
    assert.equal(rec, ceobeFoodRecord(id));
    assert.equal(rec.tier, tiers[i]);
    assert.equal(rec.exp, rec.tier);
    assert.equal(rec.price, rec.tier);
    assert.equal(rec.mergeable, false);
    assert.equal(ps.gd.itemPoolCopies(id), null);
    assert.ok(!Object.values(ps.gd.shopItemsByTier).flat().includes(id));
    assert.ok(!ps.gd.raw.items[id]);
  }
  ps.hand[0] = ceobe;
  other.board.set('0,0', other.newPiece('chess', CEOBE_ID));
  ps.board.set('0,0', ps.newPiece('chess', 'diy_ceobe'));
  const prevChess = ps._rollChessSlot.bind(ps), prevItem = ps._rollItemSlot.bind(ps);
  ps.rollShop();
  assert.equal(rolls.length, 0);
  assert.equal(foods(ps).length, 0);
  ps.hand[0] = null;
  deploy();

  ps.shop.level = ps.gd.maxShopLevel;
  const { chess, item } = ps.gd.shopSlots(ps.shop.level);
  assert.ok(chess >= 3 && item > 0);
  const cards = [1, 2, 3, 4, 5, 6].map(tier => rolledCard(ps, tier));
  let next = 0;
  ps._rollChessSlot = () => cards[next++] ?? prevChess();
  const equipment = [];
  ps._rollItemSlot = () => { const slot = prevItem(); equipment.push(slot); return slot; };
  const chance = CEOBE_FOOD_CONFIG.chance;
  assert.equal(chance, 0.15);
  setRoll(0, chance, chance - 0.0001, 0.6);
  assert.equal(match.handle('p1', { t: 'g.refresh' }).ok, true);
  assert.equal(rolls.length, chess, '每个新干员位各掷一次，装备位不掷骰');
  assert.deepEqual(foods(ps).map(s => s.id), [CEOBE_FOOD_IDS[0], 'item_hex_ceobe_food_3_soda']);
  for (let i = 0; i < Math.min(chess, cards.length); i++) {
    if (rolls[i] < chance) assert.equal(ps.shop.slots[i].ceobeFoodOriginal, cards[i]);
    else assert.equal(ps.shop.slots[i], cards[i]);
  }
  for (let i = 0; i < item; i++) assert.equal(ps.shop.slots[chess + i], equipment[i]);
  for (const [i, card] of cards.entries()) {
    let first = true;
    ps._rollChessSlot = () => {
      if (!first) return prevChess();
      first = false;
      return card;
    };
    // Restart the per-slot sequence so only the first card is covered each time.
    setRoll(0, chance);
    ps.rollShop();
    assert.deepEqual(foods(ps).map(s => s.id), [`item_hex_ceobe_food_${i + 1}`]);
  }
});

test('1–6 阶食物按同阶三选一，平分同一个 15% 判定区间，不额外掷骰', t => {
  const { ps, deploy, rolls, setRoll } = fixture(t);
  deploy();
  for (const tier of [1, 2, 3, 4, 5, 6]) {
    const ids = CEOBE_FOOD_IDS.filter(id => ceobeFoodRecord(id).tier === tier);
    ps._rollChessSlot = () => rolledCard(ps, tier);
    for (const [roll, expected] of [[0, 0], [0.0499, 0], [0.05, 1], [0.0999, 1], [0.10, 2], [0.1499, 2], [0.15, null]]) {
      setRoll(roll, 0.9);
      const before = rolls.length;
      ps.rollShop();
      assert.equal(rolls.length - before, ps.shop.layout.chess);
      assert.deepEqual(foods(ps).map(s => s.id), expected === null ? [] : [ids[expected]]);
    }
  }
});

test('六阶零食盒按 6 金购买，揭示原卡而不消耗其牌池副本', t => {
  const { match, ps, deploy, setRoll } = fixture(t);
  deploy();
  const original = rolledCard(ps, 6);
  ps._rollChessSlot = () => original;
  setRoll(0.125, 0.9);
  ps.rollShop();
  const slot = slotOf(ps);
  assert.equal(slot, 0);
  const offer = ps.privateView().shop.slots[slot];
  assert.equal(offer.id, 'item_hex_ceobe_food_6_snack_box');
  assert.equal(offer.price, 6);
  ps.funds = 5;
  assert.equal(match.handle('p1', { t: 'g.buy', slot }).error, ERR.NO_FUNDS);
  ps.funds = 6;
  const copies = match.pool.left(original.id);
  assert.equal(match.handle('p1', { t: 'g.buy', slot }).ok, true);
  assert.equal(ps.funds, 0);
  assert.equal(ps.shop.slots[slot], original);
  assert.equal(match.pool.left(original.id), copies);
  assert.equal(ps.itemCards().filter(item => item.id === offer.id).length, 1);
});

test('两份同款 1 阶食物购买后仍是独立消耗品，不进行装备进阶', t => {
  const { match, ps, deploy } = fixture(t);
  deploy();
  ps._rollChessSlot = () => rolledCard(ps, 1);
  ps.rollShop();
  const funds = ps.funds;
  for (const slot of [0, 1]) assert.equal(match.handle('p1', { t: 'g.buy', slot }).ok, true);
  const bought = ps.itemCards().filter(item => item.id === CEOBE_FOOD_IDS[0]);
  assert.equal(bought.length, 2);
  assert.notEqual(bought[0].uid, bought[1].uid);
  assert.equal(ps.funds, funds - 2);
});

test('二级刻俄伯每轮首份成功购买的食物减 1，降至 0 也只用一次', t => {
  const { match, ps, ceobe, deploy } = fixture(t);
  deploy();
  let tier = 2;
  ps._rollChessSlot = () => rolledCard(ps, tier);
  const buy = slot => match.handle('p1', { t: 'g.buy', slot });
  const viewPrice = slot => ps.privateView().shop.slots[slot].price;
  ps.rollShop();
  assert.equal(viewPrice(0), 2, '一级无折扣');
  for (const id of ['item_hex_ceobe_food_2', 'item_hex_ceobe_food_2', CEOBE_FOOD_IDS[0]]) {
    const snack = ps.newPiece('item', id);
    assert.ok(ps.stow(snack, { allowTemp: true }));
    assert.equal(match.handle('p1', { t: 'g.equip', itemUid: snack.uid, targetUid: ceobe.uid }).ok, true);
  }
  assert.equal(ps.pieceView(ceobe).ceobeFood.exp, 5);
  assert.equal(ps.pieceView(ceobe).ceobeFood.level, 2);
  assert.equal(viewPrice(0), 1);
  assert.equal(viewPrice(1), 1, '未购买时两格都显示可用折扣');
  ps.funds = 0;
  assert.equal(buy(0).error, ERR.NO_FUNDS);
  assert.equal(viewPrice(0), 1, '失败不消耗折扣');
  ps.funds = 4;
  assert.equal(buy(0).ok, true);
  assert.equal(ps.funds, 3);
  assert.equal(viewPrice(1), 2);
  assert.equal(buy(1).ok, true);
  assert.equal(ps.funds, 1);
  ps.rollShop();
  assert.equal(viewPrice(0), 2, '同轮刷新不恢复折扣');

  match.round = 2;
  tier = 1;
  ps.rollShop();
  ps.funds = 0;
  assert.equal(viewPrice(0), 0);
  assert.equal(buy(0).ok, true);
  assert.equal(ps.funds, 0);
  assert.equal(viewPrice(1), 1, '免费买到一阶食物也消耗折扣');
});

test('四级解锁本局所有食物减 1，已免费的食物不消耗每轮首购优惠', t => {
  const { match, ps, ceobe, deploy } = fixture(t);
  deploy();
  let tiers = [2, 2];
  let i = 0;
  ps._rollChessSlot = () => rolledCard(ps, tiers[i++] ?? 2);
  const roll = (...newTiers) => { tiers = newTiers; i = 0; ps.rollShop(); };
  const viewPrice = slot => ps.privateView().shop.slots[slot].price;
  const buy = slot => match.handle('p1', { t: 'g.buy', slot });
  const give = id => {
    const snack = ps.newPiece('item', id);
    assert.ok(ps.stow(snack, { allowTemp: true }));
    assert.equal(match.handle('p1', { t: 'g.equip', itemUid: snack.uid, targetUid: ceobe.uid }).ok, true);
  };
  for (let n = 0; n < 4; n++) give('item_hex_ceobe_food_6');
  give('item_hex_ceobe_food_5');
  assert.equal(ps.pieceView(ceobe).ceobeFood.exp, 29);
  roll(2, 2);
  assert.equal(viewPrice(0), 1, '三级仅首购减 1');
  assert.equal(buy(0).ok, true);
  assert.equal(viewPrice(1), 2);
  give(CEOBE_FOOD_IDS[0]);
  assert.equal(ps.pieceView(ceobe).ceobeFood.exp, 30);
  assert.equal(viewPrice(1), 1, '达到四级立即降低同轮剩余食物价格');

  match.round = 2;
  roll(1, 3);
  ps.funds = 0;
  assert.equal(viewPrice(0), 0, '永久减免与首购叠加时价格不为负');
  assert.equal(viewPrice(1), 1, '尚可叠加首购和永久减免');
  assert.equal(buy(0).ok, true);
  assert.equal(ps.funds, 0);
  assert.equal(viewPrice(1), 1, '永久减免已免费时不消耗首购');
  ps.funds = 10;
  assert.equal(buy(1).ok, true);
  assert.equal(ps.funds, 9);
  for (let tier = 1; tier <= 6; tier++) {
    roll(tier);
    assert.equal(viewPrice(0), tier - 1, `${tier} 阶食物同轮刷新后仍有永久减免`);
  }
  assert.equal(match.handle('p1', { t: 'g.sell', uid: ceobe.uid }).ok, true);
  match.round = 3;
  assert.equal(viewPrice(0), 5, '出售后永久减免仍保留，首购减免要求持有刻俄伯');
});

test('休整开始时持有七级刻俄伯每轮赠两份食物，未上阵也有效', t => {
  const { match, ps, other, ceobe, deploy } = fixture(t);
  deploy();
  const give = id => {
    const snack = ps.newPiece('item', id);
    assert.ok(ps.stow(snack, { allowTemp: true }));
    assert.equal(match.handle('p1', { t: 'g.equip', itemUid: snack.uid, targetUid: ceobe.uid }).ok, true);
  };
  for (let i = 0; i < 17; i++) give('item_hex_ceobe_food_6');
  give(CEOBE_FOOD_IDS[0]);
  assert.equal(ps.pieceView(ceobe).ceobeFood.exp, 103);
  const gifts = player => player.itemCards().filter(item => ceobeFoodRecord(item.id));
  let draws = 0;
  ps._ceobeFoodGiftRng = () => draws++ % 2 ? 0.9999 : 0;
  match.enterPrep();
  assert.equal(ps.pieceView(ceobe).ceobeFood.exp, 104, '第一回合休整开始加 1 经验，仍未到七级');
  assert.deepEqual(gifts(ps), []);
  give(CEOBE_FOOD_IDS[0]);
  assert.equal(ps.pieceView(ceobe).ceobeFood.level, 7);
  ps.board.delete('9,2');
  assert.ok(ps.stow(ceobe, { allowTemp: true }));
  ps.grantCeobePrepFood(1);
  assert.deepEqual(gifts(ps), [], '休整开始后才升级，不补发同轮赠品');

  const funds = ps.funds;
  for (const round of [2, 3]) {
    match.round = round;
    match.enterPrep();
    const received = gifts(ps);
    assert.equal(received.length, 2 * (round - 1));
    for (const id of [CEOBE_FOOD_IDS[0], CEOBE_FOOD_IDS.at(-1)]) assert.equal(received.filter(item => item.id === id).length, round - 1);
    assert.equal(new Set(received.map(item => item.uid)).size, received.length);
    ps.grantCeobePrepFood(round);
    assert.deepEqual(gifts(ps), received, '同轮重复入口不再赠送');
    assert.deepEqual(gifts(other), [], '不赠给没有刻俄伯的队友');
    assert.equal(draws, received.length);
    assert.equal(ps.funds, funds);
  }
});

test('冻结保留多份食物及其原卡的位置；下一回合仅新干员位掷骰并解除冻结', t => {
  const { match, ps, deploy, rolls } = fixture(t);
  deploy();
  const refresh = () => match.handle('p1', { t: 'g.refresh' });
  assert.equal(refresh().ok, true);
  const chess = ps.shop.layout.chess;
  const hidden = ps.shop.slots.slice(0, chess).map(s => s.ceobeFoodOriginal);
  assert.ok(hidden.length >= 2 && hidden.every(Boolean));
  assert.equal(rolls.length, chess);
  assert.equal(match.handle('p1', { t: 'g.freeze' }).ok, true);
  // Simulate one non-frozen slot next to the retained, frozen overlays.
  ps.shop.slots[0].frozen = false;
  ps.clearUnfrozenShop();
  match.round = 2;
  ps.startRound(2);
  assert.equal(rolls.length, chess + 1);
  assert.notEqual(ps.shop.slots[0].ceobeFoodOriginal, hidden[0]);
  for (let i = 1; i < chess; i++) {
    assert.equal(ps.shop.slots[i].ceobeFoodOriginal, hidden[i]);
    assert.equal(ps.shop.slots[i].frozen, false);
  }
  assert.equal(match.handle('p1', { t: 'g.buy', slot: 1 }).ok, true);
  assert.equal(ps.shop.slots[1], hidden[1]);
  assert.equal(ps.shop.slots[1].frozen, false);
  assert.equal(match.handle('p1', { t: 'g.freeze' }).ok, true);
  assert.equal(refresh().ok, true);
  assert.equal(ps.shop.frozen, false);
  assert.equal(rolls.length, chess * 2 + 1);
});

test('充能特殊、幸运、定向和全店改写都不掷食物；普通局部改写仅剩余干员位掷骰', t => {
  const { match, ps, deploy, rolls } = fixture(t);
  deploy();
  const refresh = () => assert.equal(match.handle('p1', { t: 'g.refresh' }).ok, true);
  ps.shop.bondRefresh = [{ bond: ps.gd.bondIds[0], count: 1 }];
  refresh();
  assert.equal(ps.shop.specialRefresh, true);
  assert.equal(foods(ps).length, 0);
  ps.shop.lucky = 1;
  const rng = match.rngShop, dispatch = match.dispatch.bind(match);
  // The dedicated food outcome is tested separately; this tests that other lucky kinds never get overlays.
  let chooseOutcome = true;
  match.rngShop = Object.assign(() => {
    if (!chooseOutcome) return rng();
    chooseOutcome = false;
    return 0;
  }, rng);
  refresh();
  match.rngShop = rng;
  assert.equal(ps.shop.luckyKind, 'free3');
  assert.equal(foods(ps).length, 0);
  assert.equal(ps.shop.slots.length, ps.shop.layout.chess + ps.shop.layout.item);
  const settings = match.globalSettings;
  match.globalSettings = { ...settings, targetedDraft: true };
  ps._targetedBondFilter = () => () => true;
  match.rngShop = () => 0;
  refresh();
  assert.equal(foods(ps).length, 0);
  match.rngShop = rng;
  match.globalSettings = settings;
  ps.hexPicks = [{ name: '老实赚钱很枯燥吧' }];
  refresh();
  assert.equal(foods(ps).length, 0);
  assert.equal(ps.shop.slots.slice(0, 5).filter(s => s.kind === 'item').length, 5);
  ps.hexPicks = [];
  match.dispatch = (p, hook, ...args) => {
    if (p === ps && hook === 'onRefresh') ps.shop.specialRefresh = true;
    return dispatch(p, hook, ...args);
  };
  refresh();
  assert.equal(foods(ps).length, 0);
  assert.equal(rolls.length, 0);
  const forced = rolledCard(ps, 3);
  match.dispatch = (p, hook, ...args) => {
    if (p === ps && hook === 'onRefresh') ps.shop.slots[0] = forced;
    return dispatch(p, hook, ...args);
  };
  refresh();
  const chess = ps.shop.layout.chess;
  assert.equal(ps.shop.slots[0], forced);
  assert.equal(rolls.length, chess - 1);
  assert.equal(foods(ps).length, chess - 1);
});

test('指挥重刷入口、人事部记录及定值测试商店不会重复抽食物', t => {
  const { match, ps, deploy, rolls } = fixture(t);
  deploy();
  ps.rollShop({ skipBondRefresh: true });
  assert.equal(rolls.length, 0);
  assert.equal(foods(ps).length, 0);
  const itemId = Object.values(ps.gd.raw.items).find(it => it.name === '人事部记录' && !it.isGolden)?.id;
  const item = ps.acquireItem(itemId);
  assert.ok(item);
  const target = [...ps.board.values()][0];
  assert.deepEqual(match.handle('p1', { t: 'g.equip', itemUid: item.uid, targetUid: target.uid }), { ok: true });
  assert.equal(rolls.length, 0);
  assert.equal(foods(ps).length, 0);
  match.test = true;
  const { chess, item: nItem } = ps.gd.shopSlots(ps.shop.level);
  const chessId = ps.gd.visibleChess.find(id => ps.gd.tierOf(id) === 1);
  ps._testShopNext = [...Array.from({ length: chess }, () => ({ kind: 'chess', id: chessId })),
    ...Array.from({ length: nItem }, () => ({ kind: 'item', id: itemId }))];
  ps.rollShop();
  assert.equal(rolls.length, 0, '定值测试商店不消耗概率');
  assert.equal(foods(ps).length, 0);
});

test('购买食物原位揭示同一张原卡，保留价格与冻结；只有购买原卡才消费副本', t => {
  const { match, ps, deploy, rolls } = fixture(t);
  deploy();
  const original = rolledCard(ps, 1, 13);
  let next = true;
  const rollChess = ps._rollChessSlot.bind(ps);
  ps._rollChessSlot = () => {
    if (!next) return rollChess();
    next = false;
    return original;
  };
  const basePrice = ps.priceOf(original);
  ps.rollShop();
  const index = slotOf(ps);
  assert.equal(index, 0);
  const overlay = ps.shop.slots[index];
  const beforeView = ps.privateView().shop.slots[index];
  assert.equal(beforeView.id, CEOBE_FOOD_IDS[0]);
  assert.equal(beforeView.price, 1);
  assert.ok(!JSON.stringify(beforeView).includes(original.id));
  assert.equal(match.handle('p1', { t: 'g.freeze' }).ok, true);
  const left = match.pool.left(original.id), funds = ps.funds, draws = rolls.length;
  const shopRng = match.rngShop.state();
  ps.funds = 0;
  assert.equal(match.handle('p1', { t: 'g.buy', slot: index }).error, ERR.NO_FUNDS);
  assert.equal(ps.shop.slots[index], overlay, '付不起时保留食物覆盖');
  assert.equal(overlay.sold, false);
  ps.funds = funds;
  assert.equal(match.handle('p1', { t: 'g.buy', slot: index }).ok, true);
  assert.equal(overlay.sold, true);
  assert.equal(ps.shop.slots[index], original);
  assert.equal(original.frozen, true);
  assert.equal(original.sold, false);
  assert.equal(match.pool.left(original.id), left);
  assert.equal(rolls.length, draws);
  assert.equal(match.rngShop.state(), shopRng);
  const afterView = ps.privateView().shop.slots[index];
  assert.equal(afterView.id, original.id);
  assert.equal(afterView.price, basePrice);
  assert.equal(afterView.basePrice, 13);
  assert.equal(ps.funds, funds - 1);
  assert.equal(match.handle('p1', { t: 'g.buy', slot: index }).ok, true);
  assert.equal(match.pool.left(original.id), left - 1);
  assert.equal(ps.funds, funds - 1 - basePrice);
  assert.equal(match.handle('p1', { t: 'g.buy', slot: index }).error, ERR.SOLD_OUT);
});

test('购买、丢弃和喂养均由服务器验证；经验累计、品种去重，不改已有装备', t => {
  const { match, ps, other, ceobe, deploy } = fixture(t);
  deploy();
  const stranger = other.newPiece('chess', CEOBE_ID);
  other.hand[0] = stranger;
  let tier = 1;
  ps._rollChessSlot = () => rolledCard(ps, tier);
  const items = [{ uid: 881, kind: 'item', id: 'fake-1' }, { uid: 882, kind: 'item', id: 'fake-2' }];
  ceobe.items = items;
  const buy = (slot) => match.handle('p1', { t: 'g.buy', slot });
  const feed = (uid, targetUid, replaceUid) => match.handle('p1', { t: 'g.equip', itemUid: uid, targetUid, ...(replaceUid != null ? { replaceUid } : {}) });
  const beforeFunds = ps.funds;
  ps.rollShop();
  const slot = slotOf(ps);
  ps.funds = 0;
  assert.deepEqual(buy(slot), { error: ERR.NO_FUNDS });
  ps.funds = beforeFunds;
  const row = ps.equipHand ? ps.temp : ps.hand, limit = ps.equipHand ? GEO.TEMP_SIZE : row.length;
  const oldRow = row.slice();
  for (let i = 0; i < limit; i++) row[i] ||= { uid: 981 + i, kind: 'item', id: 'dummy' };
  assert.equal(buy(slot).error, ERR.HAND_FULL);
  for (let i = 0; i < limit; i++) row[i] = oldRow[i] ?? null;
  assert.equal(buy(slot).ok, true);
  assert.equal(ps.funds, beforeFunds - 1);
  assert.equal(ps.shop.slots[slot].kind, 'chess');
  const p = ps.itemCards().find(it => it.id === CEOBE_FOOD_IDS[0]);
  assert.equal(p.poolCopies, 0);
  assert.equal(feed(p.uid, stranger.uid).error, ERR.BAD_TARGET);
  assert.equal(feed(p.uid, ceobe.uid, items[0].uid).error, ERR.BAD_TARGET);
  assert.equal(match.handle('p1', { t: 'g.art', itemUid: p.uid, row: 0, col: 1 }).error, ERR.BAD_TARGET);
  assert.equal(feed(p.uid, ceobe.uid).ok, true);
  assert.equal(feed(p.uid, ceobe.uid).error, ERR.BAD_TARGET);
  for (tier of [1, 2]) {
    ps.rollShop();
    assert.equal(buy(slotOf(ps)).ok, true);
    const purchased = ps.itemCards().find(it => ceobeFoodRecord(it.id));
    assert.equal(feed(purchased.uid, ceobe.uid).ok, true);
  }
  assert.equal(ceobe.items, items);
  assert.equal(ps.funds, beforeFunds - 4, '两份一阶各扣 1，二阶扣 2');
  assert.deepEqual(ceobeFoodState(ceobe.meta), { exp: 4, tasted: [CEOBE_FOOD_IDS[0], 'item_hex_ceobe_food_2'] });
  const { exp, tasted } = ps.pieceView(ceobe).ceobeFood;
  assert.deepEqual({ exp, tasted }, ceobeFoodState(ceobe.meta));
  ps.rollShop();
  assert.equal(buy(slotOf(ps)).ok, true);
  const unused = ps.itemCards().find(it => ceobeFoodRecord(it.id));
  const balance = ps.funds;
  assert.equal(match.handle('p1', { t: 'g.destroy', uid: unused.uid }).ok, true);
  assert.equal(ps.find(unused.uid), null);
  assert.equal(ps.funds, balance);
});

test('前端喂食：专属食物栏不占装备栏，普通干员只在有空位时接收，均不弹替换', () => {
  const item = { uid: 2, kind: 'item', id: CEOBE_FOOD_IDS[0] };
  const ceobe = { uid: 1, kind: 'chess', id: CEOBE_ID, items: [{ uid: 3 }, { uid: 4 }] };
  const full = { ...ceobe, uid: 5, id: 'diy_ceobe' };
  const hasSpace = { ...full, uid: 6, items: [] };
  const ctx = {
    editable: true, pieces: new Map([[item.uid, { area: 'temp', piece: item }]]),
    getItem: ceobeFoodRecord, getChess: () => ({ equipSlotNum: 2 }),
    handAt: new Map([[0, { piece: ceobe }], [1, { piece: full }], [2, { piece: hasSpace }]]),
  };
  assert.deepEqual(canPlace(ctx, item.uid, { area: 'hand', idx: 0 }), { ok: true, action: 'equip' });
  assert.equal(canPlace(ctx, item.uid, { area: 'hand', idx: 1 }).ok, false);
  assert.deepEqual(canPlace(ctx, item.uid, { area: 'hand', idx: 2 }), { ok: true, action: 'equip' });
  for (const target of [ceobe, full, hasSpace]) assert.equal(equipReplaces(ctx, item.uid, target), false);
});
