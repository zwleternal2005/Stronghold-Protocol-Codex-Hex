// test/morphShop.test.js — 转职商店（morph shop）：按盟约列出的「能借盟约」装备按货架价 2 倍出售，另可平价买变形同构体本体。
// 列表一律从数据里解析（不硬编码 id），默认版本与规程版本共用同一套期望。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../server/match/Match.js';
import { getData, getVersionData } from '../server/data.js';
import { LOBBY_DEFAULT_VERSION } from '../shared/versions.js';
import { VirtualScheduler } from '../server/match/scheduler.js';
import { PHASE, ERR } from '../shared/constants.js';
import { MORPH_BODY_PRICE, MORPH_MARKUP, morphBodyId, PlayerMorphShop } from '../server/match/player/morphShop.js';

const log = { warn() {}, error() {} };

/** 一个已开局、停在 PREP 的单人对局（规程数据）。 */
function fixture({ data = getVersionData(LOBBY_DEFAULT_VERSION, { log }), funds = 40 } = {}) {
  const scheduler = new VirtualScheduler();
  const match = new Match({
    roomCode: 'TEST', mode: 'solo', difficulty: 'FUNNY', modeId: 'mode_single_funny', seed: 17,
    seats: [{ seat: 0, playerId: 'p1', name: '测试博士', isBot: false, connected: true }],
    globalSettings: { hexEnabled: false },
    scheduler, clientCombat: false, botRehearsal: 0,
    data, send() {}, broadcast() {}, onEnd() {},
  });
  match.phase = PHASE.PREP;
  match.round = 3;
  const ps = match.players.get('p1');
  ps.funds = funds;
  return { match, ps };
}

/** 只带 gd 的容器实例：morphShopView 只读 gd 与 morphPriceOf。 */
const viewOf = (gd) => {
  const holder = { gd, morphPriceOf: PlayerMorphShop.prototype.morphPriceOf };
  return PlayerMorphShop.prototype.morphShopView.call(holder);
};

test('变形同构体按数据解析：规程与默认版本各自命中 BOND_GRANT 装备', () => {
  for (const [label, data] of [
    ['规程', getVersionData(LOBBY_DEFAULT_VERSION, { log })],
    ['默认', getData({ log })],
  ]) {
    const id = morphBodyId({ raw: data });
    assert.ok(id, `${label} 应能解析出变形同构体`);
    const rec = data.items[id];
    assert.equal(rec.name, '变形同构体', label);
    assert.equal(rec.canGiveBond, true, `${label}：本体是 canGiveBond`);
    assert.ok(!rec.giveBondId, `${label}：本体自身不授予盟约`);
  }
});

test('列表：只收能借盟约的普通装备，按盟约分组，价格是货架价的两倍', () => {
  const data = getVersionData(LOBBY_DEFAULT_VERSION, { log });
  const { match, ps } = fixture({ data });
  const view = viewOf(ps.gd);
  match.dispose();
  assert.equal(view.bodyPrice, MORPH_BODY_PRICE);
  assert.ok(view.groups.length > 0, '至少有一个盟约分组');
  const seen = new Set();
  let sawKnife = false;
  for (const g of view.groups) {
    assert.ok(g.bondName, `${g.bondId} 应有盟约名`);
    assert.ok(g.items.length > 0, `${g.bondId} 应有装备`);
    for (const it of g.items) {
      const rec = data.items[it.id];
      assert.ok(!rec.canGiveBond, `${it.id} 本体不该出现在列表`);
      assert.ok(!rec.isGolden, `${it.id} 金色件不该出现在列表`);
      assert.equal(rec.giveBondId, g.bondId, `${it.id} 应归入它授予的盟约`);
      assert.equal(it.price, (rec.price | 0) * MORPH_MARKUP, `${it.id} 应为货架价两倍`);
      assert.ok(!seen.has(it.id), `${it.id} 不该重复`);
      seen.add(it.id);
      if (it.id === 'chess_item_3_03_e_a') {
        sawKnife = true;
        assert.equal(it.name, '炎国短刀');
        assert.equal(it.price, 4, '炎国短刀货架价 2 → 转职商店 4');
      }
    }
  }
  assert.ok(sawKnife, '炎国短刀必须在架');
  // 与数据里 giveBondId 非空的普通装备数量一致（不遗漏、不多收）
  const expected = Object.values(data.items)
    .filter((r) => r.itemType === 'EQUIP' && r.giveBondId && !r.canGiveBond && !r.isGolden).length;
  assert.equal(seen.size, expected);
});
test('买本体：扣 10 资金，包里多一件变形同构体', () => {
  const data = getVersionData(LOBBY_DEFAULT_VERSION, { log });
  const { match, ps } = fixture({ data });
  const before = ps.funds;
  const held = ps.itemCards().length;
  assert.equal(ps.buyMorphBody().ok, true);
  assert.equal(ps.funds, before - MORPH_BODY_PRICE);
  const bodyId = morphBodyId({ raw: data });
  assert.equal(ps.itemCards().length, held + 1);
  assert.ok(ps.itemCards().some((p) => p.id === bodyId), '包里应有变形同构体');
  match.dispose();
});

test('买列表装备：按两倍价扣款；本体、金色件、不给盟约的装备一律拒收', () => {
  const data = getVersionData(LOBBY_DEFAULT_VERSION, { log });
  const { match, ps } = fixture({ data });
  const before = ps.funds;
  const knife = data.items.chess_item_3_03_e_a;
  assert.equal(ps.buyMorphItem('chess_item_3_03_e_a').ok, true);
  assert.equal(ps.funds, before - (knife.price | 0) * MORPH_MARKUP);
  assert.equal(ps.buyMorphItem(morphBodyId({ raw: data })).error, ERR.BAD_TARGET);
  const golden = Object.entries(data.items).find(([, r]) => r.itemType === 'EQUIP' && r.isGolden && r.giveBondId);
  if (golden) assert.equal(ps.buyMorphItem(golden[0]).error, ERR.BAD_TARGET);
  const plain = Object.entries(data.items).find(([, r]) => r.itemType === 'EQUIP' && !r.giveBondId && !r.canGiveBond);
  if (plain) assert.equal(ps.buyMorphItem(plain[0]).error, ERR.BAD_TARGET);
  assert.equal(ps.buyMorphItem('不存在').error, ERR.BAD_TARGET);
  assert.equal(ps.buyMorphItem(null).error, ERR.BAD_TARGET);
  match.dispose();
});

test('清仓大促销：转职商店给本体和可借盟约装备的最终售价各减 1', () => {
  const { match, ps } = fixture();
  const id = 'chess_item_3_03_e_a';
  const initial = ps.morphShopView();
  const initialPrice = initial.groups.flatMap(group => group.items).find(item => item.id === id).price;
  ps.hexPicks = [{ name: '清仓大促销' }];
  const discounted = ps.morphShopView();
  const discountedPrice = discounted.groups.flatMap(group => group.items).find(item => item.id === id).price;
  assert.equal(discounted.bodyPrice, initial.bodyPrice - 1);
  assert.equal(discountedPrice, initialPrice - 1);
  ps.funds = discounted.bodyPrice;
  assert.equal(ps.buyMorphBody().ok, true);
  assert.equal(ps.funds, 0);
  ps.funds = discountedPrice;
  assert.equal(ps.buyMorphItem(id).ok, true);
  assert.equal(ps.funds, 0);
  match.dispose();
});

test('资金不足与整备区已满都拒绝，且不扣款', () => {
  const data = getVersionData(LOBBY_DEFAULT_VERSION, { log });
  const poor = fixture({ data, funds: 0 });
  assert.equal(poor.ps.buyMorphBody().error, ERR.NO_FUNDS);
  assert.equal(poor.ps.buyMorphItem('chess_item_3_03_e_a').error, ERR.NO_FUNDS);
  assert.equal(poor.ps.funds, 0);
  poor.match.dispose();

  const full = fixture({ data, funds: 40 });
  // 把整备区塞满（按该局实际的整备手牌容量）
  const cap = full.ps.equipHand ? 99 : 10;
  while (!full.ps._morphHandFull('item') && full.ps.hand.length < cap + 12) {
    full.ps.hand.push({ uid: `fill${full.ps.hand.length}`, kind: 'item', itemId: 'chess_item_3_03_e_a' });
  }
  if (full.ps._morphHandFull('item')) {
    assert.equal(full.ps.buyMorphBody().error, ERR.HAND_FULL);
    assert.equal(full.ps.funds, 40, '整备区满不该扣钱');
  }
  full.match.dispose();
});

test('非购买阶段的调用被 _gate 挡住', () => {
  const data = getVersionData(LOBBY_DEFAULT_VERSION, { log });
  const { match, ps } = fixture({ data });
  match.phase = PHASE.COMBAT;
  assert.equal(ps.buyMorphBody().error, ERR.WRONG_PHASE);
  assert.equal(ps.buyMorphItem('chess_item_3_03_e_a').error, ERR.WRONG_PHASE);
  match.dispose();
});
