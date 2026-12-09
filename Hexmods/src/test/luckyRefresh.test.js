// v0.1.6 幸运刷新：库存、触发来源、七种商店档位与精锐化购买奖励。
import test from 'node:test';
import assert from 'node:assert/strict';
import { Match } from '../server/match/Match.js';
import { getVersionData } from '../server/data.js';
import { VirtualScheduler } from '../server/match/scheduler.js';
import { PHASE } from '../shared/constants.js';
import { CEOBE_FOOD_IDS, ceobeFoodRecord } from '../shared/ceobeFood.js';
import { HEX_CATALOG } from '../shared/hexCatalog.js';
import { applyHexEffect, advanceHexEffects, luckyRefreshStatus, LUCKY_BULK_BASE } from '../server/match/hexEffects.js';

const card = name => HEX_CATALOG.find(c => c.name === name);

function fixture(version = 'act3autochess@V3_1') {
  const log = { warn() {}, error() {} };
  const match = new Match({
    mode: 'coop', difficulty: 'FUNNY', seed: 7, scheduler: new VirtualScheduler(),
    seats: [{ seat: 0, playerId: 'p1', name: '一', connected: true }],
    data: getVersionData(version, { log }),
    send() {}, broadcast() {}, onEnd() {},
  });
  match.round = 1;
  match.phase = PHASE.PREP;
  const ps = match.players.get('p1');
  ps.startRound(1);
  ps.funds = 50;
  return { match, ps };
}

/** 固定前几次随机值，其余落在 fallback（足够稳地驱动档位与抽卡）。 */
function stubRng(match, head = [], fallback = 0.1) {
  const original = match.rngShop;
  let i = 0;
  const next = () => (i < head.length ? head[i++] : fallback);
  const fn = () => next();
  fn.int = n => Math.min(Math.max(0, n - 1), Math.floor(next() * Math.max(0, n)));
  fn.chance = p => next() < p;
  fn.pick = arr => (arr && arr.length ? arr[Math.min(arr.length - 1, Math.floor(next() * arr.length))] : undefined);
  fn.shuffle = arr => arr;
  fn.weighted = arr => arr[0];
  match.rngShop = fn;
  return () => { match.rngShop = original; };
}

/** 走真实持有路径：先记入 hexPicks，再结算效果（hexOwned 依赖 hexPicks）。 */
function give(match, ps, name) {
  (ps.hexPicks ||= []).push({ name, rarity: card(name).rarity });
  return applyHexEffect(match, ps, card(name));
}

const LUCKY_KINDS = new Set(['free3', 'elite', 'morph', 'tier5', 'tier6', 'piggy', 'food', 'glitch']);

test('四条幸运刷新海克斯进入目录且只写「幸运刷新」', () => {
  for (const name of ['幸运币', '奇迹中的幸运', '量贩式幸运', '幸运儿！']) {
    const entry = card(name);
    assert.ok(entry, `${name} 缺失`);
    assert.equal(entry.presentation, 'lucky');
    assert.deepEqual(entry.tags, ['幸运刷新', '经济']);
    assert.match(entry.effect, /幸运刷新/);
    // 用户口径：具体结果与概率不在任何文案公示
    assert.doesNotMatch(entry.effect, /20%|15%的.*3阶|变形同构体|驮兽储蓄罐|暴躁铁皮|优等生/);
  }
  assert.equal(card('幸运币').rarity, '银');
  assert.equal(card('奇迹中的幸运').rarity, '金');
  assert.equal(card('量贩式幸运').rarity, '金');
  assert.equal(card('幸运儿！').rarity, '彩');
  assert.equal(card('奇迹中的幸运').bond, undefined, '不绑定奇迹盟约');
});

test('幸运币获得一次，2 回合后再获得一次', () => {
  const { match, ps } = fixture();
  assert.equal(give(match, ps, '幸运币').status, 'applied');
  assert.equal(ps.shop.lucky, 1);
  match.round = 2;
  advanceHexEffects(match, ps, 'prepStart');
  assert.equal(ps.shop.lucky, 1, '第 2 回合不发');
  match.round = 3;
  const results = advanceHexEffects(match, ps, 'prepStart');
  assert.equal(ps.shop.lucky, 2, '第 3 回合补发一次');
  assert.ok(results.some(r => r.name === '幸运币'));
  match.dispose();
});

test('幸运刷新库存消耗时不花资金、不扣免费刷新次数', () => {
  const { match, ps } = fixture();
  ps.shop.lucky = 1;
  ps.shop.freeRefreshes = 2;
  ps.funds = 9;
  assert.equal(ps.refresh().ok, true);
  assert.equal(ps.funds, 9);
  assert.equal(ps.shop.freeRefreshes, 2);
  assert.equal(ps.shop.lucky, 0);
  assert.ok(LUCKY_KINDS.has(ps.shop.luckyKind));
  assert.equal(ps.shop.slots.length, 4, '1 级商店 3 干员位 + 1 装备位合成一个格子池');
  assert.ok(ps.shop.slots.every(Boolean));
  match.dispose();
});

test('幸运儿：每个休整阶段的前三次刷新必定幸运，第四次恢复普通', () => {
  const { match, ps } = fixture();
  give(match, ps, '幸运儿！');
  assert.deepEqual(luckyRefreshStatus(ps, 1), { charges: 0, forced: 3 });
  for (const remaining of [2, 1, 0]) {
    assert.equal(ps.refresh().ok, true);
    assert.ok(LUCKY_KINDS.has(ps.shop.luckyKind));
    assert.equal(luckyRefreshStatus(ps, 1).forced, remaining);
  }
  assert.equal(ps.refresh().ok, true);
  assert.equal(ps.shop.luckyKind, null);
  assert.equal(ps.funds, 50, '选卡给 4 资金，四次刷新各花 1');
  match.round = 2;
  ps.startRound(2);
  assert.equal(luckyRefreshStatus(ps, 2).forced, 3);
  match.dispose();
});

test('名刀司命触发后的次轮补发 12 资金和两次免费幸运刷新，只发一次', () => {
  const { match, ps } = fixture();
  const selected = card('名刀司命！');
  const offer = { round: 1, options: new Map([[ps.playerId, [selected]]]) };
  assert.equal(match.applyHex(ps, offer, 0), true);
  ps.lp = 1;
  match.lastResults.set(ps.playerId, { leaked: [{ counted: true }], perfect: false });
  match.settle(null, null);
  assert.equal(ps.lp, 1);
  assert.equal(ps.hexEffectState.lastStand.used, true);
  advanceHexEffects(match, ps, 'prepStart');
  assert.equal(ps.shop.lucky, 0);
  match.round = 2;
  match.enterPrep();
  advanceHexEffects(match, ps, 'prepStart');
  assert.equal(ps.shop.lucky, 2);
  assert.equal(ps.shop.freeRefreshes, 0);
  assert.equal(ps.funds, 62);
  for (let i = 0; i < 2; i++) {
    assert.equal(ps.refresh().ok, true);
    assert.ok(LUCKY_KINDS.has(ps.shop.luckyKind));
  }
  assert.equal(ps.shop.lucky, 0);
  assert.equal(ps.funds, 62);
  match.dispose();
});

test('量贩式幸运：刷新费用 +1，未触发时概率累计 10%，触发后重置', () => {
  const { match, ps } = fixture();
  give(match, ps, '量贩式幸运');
  assert.equal(ps.refreshPriceOf(), ps.gd.refreshPrice + 1);
  const restore = stubRng(match, [], 0.99); // 永远不触发
  try {
    ps.refresh();
    assert.equal(ps.shop.luckyKind, null);
    assert.equal(ps.hexEffectState.luckyBulk.chance, LUCKY_BULK_BASE + 0.1);
    ps.refresh();
    assert.equal(ps.hexEffectState.luckyBulk.chance, LUCKY_BULK_BASE + 0.2);
  } finally { restore(); }
  const restore2 = stubRng(match, [0.01], 0.1); // 第一骰触发
  try {
    ps.refresh();
    assert.ok(LUCKY_KINDS.has(ps.shop.luckyKind));
    assert.equal(ps.hexEffectState.luckyBulk.chance, LUCKY_BULK_BASE, '触发后重置');
  } finally { restore2(); }
  assert.equal(ps.funds, 50 - 3 * 2, '每次刷新 2 资金');
  match.dispose();
});

test('奇迹中的幸运：获得时 1 次幸运刷新 + 5 次免费刷新，免费刷新有 1/6 概率变幸运', () => {
  const { match, ps } = fixture();
  give(match, ps, '奇迹中的幸运');
  assert.equal(ps.shop.lucky, 1);
  assert.equal(ps.shop.freeRefreshes, 5);
  ps.refresh(); // 先消耗库存
  assert.equal(ps.shop.lucky, 0);
  assert.equal(ps.shop.freeRefreshes, 5, '库存不占免费刷新');
  const restore = stubRng(match, [0.05], 0.1); // 1/6 判定命中
  try {
    ps.refresh();
    assert.ok(LUCKY_KINDS.has(ps.shop.luckyKind));
  } finally { restore(); }
  assert.equal(ps.shop.freeRefreshes, 4);
  match.dispose();
});

test('精锐化商店：全部为精锐干员，显示 3 倍划掉、实收 2 倍，购买照常给精锐化奖励', () => {
  const { match, ps } = fixture();
  ps.shop.lucky = 1;
  const restore = stubRng(match, [0.25], 0.1); //
  try { ps.refresh(); } finally { restore(); }
  assert.equal(ps.shop.luckyKind, 'elite');
  const gd = match.gd;
  for (const s of ps.shop.slots) {
    assert.equal(s.kind, 'chess');
    assert.ok(gd.isGolden(s.id), `${s.id} 应为精锐`);
    assert.ok(s.strikePrice > s.basePrice, '显示价高于实收价');
  }
  const slot = ps.shop.slots[0];
  assert.equal(slot.basePrice, gd.chessPrice(gd.baseIdOf(slot.id)) * 2);
  assert.equal(slot.strikePrice, gd.chessPrice(gd.baseIdOf(slot.id)) * 3);
  const offers = ps.offers.length;
  const funds = ps.funds;
  ps.buy(0);
  assert.equal(ps.funds, funds - slot.basePrice);
  assert.ok(ps.offers.length > offers, '精锐化奖励应入队');
  match.dispose();
});

test('3 阶免费档：全部 3 阶及以上，干员免费', () => {
  const { match, ps } = fixture();
  ps.shop.lucky = 1;
  const restore = stubRng(match, [0.1], 0.5); //
  try { ps.refresh(); } finally { restore(); }
  assert.equal(ps.shop.luckyKind, 'free3');
  const gd = match.gd;
  for (const s of ps.shop.slots) assert.ok(gd.tierOf(s.id) >= 3, `${s.id} 应为 3 阶以上`);
  assert.ok(ps.shop.slots.filter(s => s.kind === 'chess').every(s => s.basePrice === 0), '干员免费');
  match.dispose();
});

test('变形同构体档：第一格变形同构体，其余为可组合装备', () => {
  const { match, ps } = fixture();
  ps.shop.lucky = 1;
  const restore = stubRng(match, [0.5], 0.2); //
  try { ps.refresh(); } finally { restore(); }
  assert.equal(ps.shop.luckyKind, 'morph');
  const gd = match.gd;
  assert.equal(gd.item(ps.shop.slots[0].id)?.name, '变形同构体');
  for (const s of ps.shop.slots.slice(1)) {
    assert.equal(s.kind, 'item');
    const rec = gd.item(s.id);
    assert.ok(rec?.giveBondId, `${s.id} 应可组合盟约`);
  }
  match.dispose();
});

test('变形同构体档：已激活盟约有装备库存时也能抽到未激活盟约装备', () => {
  const { match, ps } = fixture();
  try {
    const gd = match.gd;
    const bondId = gd.bondIds.find(id => ps._luckyItemIds({ bondId: id }).length
      && gd.visibleChess.filter(cid => gd.chess(cid)?.bonds?.includes(id) && match.pool.has(cid)).length >= 3);
    assert.ok(bondId);
    gd.visibleChess.filter(cid => gd.chess(cid)?.bonds?.includes(bondId) && match.pool.has(cid)).slice(0, 3)
      .forEach((id, i) => ps.board.set(`9,${2 + i}`, { uid: 900 + i, kind: 'chess', id, items: [] }));
    ps.recompute();
    const active = ps._luckyBondRank();
    assert.ok(active.includes(bondId));
    const candidate = ps._luckyItemIds({ bondId: null }).find(id => !active.includes(gd.item(id).giveBondId));
    assert.ok(candidate, '需要未激活盟约的可售装备');
    const pick = match.itemPool.pick.bind(match.itemPool);
    match.itemPool.pick = (rng, ids) => ids.includes(candidate) ? candidate : pick(rng, ids);
    ps.shop.lucky = 1;
    const restore = stubRng(match, [0.5], 0.2);
    try { assert.equal(ps.refresh().ok, true); } finally { restore(); }
    assert.equal(ps.shop.luckyKind, 'morph');
    assert.equal(gd.item(ps.shop.slots[0].id)?.name, '变形同构体');
    for (const slot of ps.shop.slots.slice(1)) {
      assert.equal(slot.kind, 'item');
      assert.equal(slot.id, candidate, '后续格子不应被已激活盟约优先规则排除');
      assert.equal(slot.basePrice, gd.itemPrice(candidate));
    }
  } finally { match.dispose(); }
});

test('5 阶 / 6 阶档：全为该阶干员，前两格优先激活最多的盟约', () => {
  const { match, ps } = fixture();
  // 场上摆 3 名同盟约干员，制造一个激活盟约
  const gd = match.gd;
  const bondId = gd.bondIds.find(id => gd.visibleChess.filter(cid => (gd.chess(cid)?.bonds || []).includes(id) && match.pool.has(cid)).length >= 3);
  if (bondId) {
    const members = gd.visibleChess.filter(cid => (gd.chess(cid)?.bonds || []).includes(bondId) && match.pool.has(cid)).slice(0, 3);
    members.forEach((cid, i) => ps.board.set(`9,${2 + i}`, { uid: 700 + i, kind: 'chess', id: cid, items: [] }));
    ps.recompute();
  }
  ps.shop.lucky = 1;
  const restore = stubRng(match, [0.65], 0.3); //
  try { ps.refresh(); } finally { restore(); }
  assert.equal(ps.shop.luckyKind, 'tier5');
  for (const s of ps.shop.slots) assert.equal(gd.tierOf(s.id), 5);
  if (bondId && ps.bonds[bondId]?.active) {
    for (const s of ps.shop.slots.slice(0, 2)) {
      assert.ok((gd.chess(s.id)?.bonds || []).includes(bondId), `${s.id} 应优先 ${bondId}`);
    }
  }
  ps.shop.lucky = 1;
  const restore6 = stubRng(match, [0.75], 0.3); // 70–80 段 = 6 阶
  try { ps.refresh(); } finally { restore6(); }
  assert.equal(ps.shop.luckyKind, 'tier6');
  for (const s of ps.shop.slots) assert.equal(gd.tierOf(s.id), 6);
  match.dispose();
});

test('驮兽储蓄罐档：首位 0 资金，之后每格 +2', () => {
  const { match, ps } = fixture();
  ps.shop.lucky = 1;
  const restore = stubRng(match, [0.82], 0.2); //
  try { ps.refresh(); } finally { restore(); }
  assert.equal(ps.shop.luckyKind, 'piggy');
  const gd = match.gd;
  ps.shop.slots.forEach((s, i) => {
    assert.equal(gd.item(s.id)?.name, '驮兽储蓄罐');
    assert.equal(s.basePrice, i * 2);
  });
  match.dispose();
});

test('错误商店：暴躁铁皮 10 资金、优等生 6 资金，其余随机', () => {
  const { match, ps } = fixture();
  ps.shop.lucky = 1;
  const restore = stubRng(match, [0.97], 0.2); //
  try { ps.refresh(); } finally { restore(); }
  assert.equal(ps.shop.luckyKind, 'glitch');
  const gd = match.gd;
  assert.equal(ps.shop.slots[0].id, 'chess_char_5_22_a');
  assert.equal(ps.shop.slots[0].basePrice, 10);
  assert.equal(ps.shop.slots[1].id, 'chess_char_3_23_a');
  assert.equal(ps.shop.slots[1].basePrice, 6);
  assert.ok(ps.shop.slots.slice(2).every(Boolean));
  // 固定干员可买（不受抽签禁用影响）
  const before = ps.funds;
  assert.equal(ps.buy(1).ok, true);
  assert.equal(ps.funds, before - 6);
  assert.ok([...ps.hand, ...ps.temp].some(p => p && p.id === 'chess_char_3_23_a'));
  match.dispose();
});

test('第三期下半：奇迹改写普通格时，错误商店保留两张固定卡', () => {
  const { match, ps } = fixture('act3autochess@V3_1_1');
  try {
    ps.shop.level = 4;
    ps.layers.miraShip = 1000;
    ps.bonds.miraShip = { active: true, tier: 1, count: 2 };
    ps.shop.lucky = 1;
    const restore = stubRng(match, [0.97], 0.2);
    try { assert.equal(ps.refresh().ok, true); } finally { restore(); }
    assert.equal(ps.shop.luckyKind, 'glitch');
    assert.deepEqual(ps.shop.slots.slice(0, 2).map(s => [s.id, s.basePrice]), [
      ['chess_char_5_22_a', 10], ['chess_char_3_22_a', 6],
    ]);
    assert.equal(match.gd.tierOf(ps.shop.slots[2].id), ps.shop.level);
    const funds = ps.funds;
    assert.equal(ps.buy(0).ok, true);
    assert.equal(ps.funds, funds - 10);
    assert.ok([...ps.hand, ...ps.temp].some(p => p?.id === 'chess_char_5_22_a'));
  } finally { match.dispose(); }
});

test('幸运刷新不影响没有相关海克斯的普通刷新', () => {
  const { match, ps } = fixture();
  ps.shop.lucky = 0;
  ps.refresh();
  assert.equal(ps.shop.luckyKind, null);
  assert.equal(ps.shop.slots.length, 4);
  assert.equal(ps.funds, 49, '照常花 1 资金');
  match.dispose();
});

test('幸运食物档：固定六格、每阶一份随机食物、按各自半价向上取整且无需刻俄伯', () => {
  const { match, ps } = fixture('act3autochess@V3_1_1');
  try {
    ps.shop.lucky = 1;
    const restore = stubRng(match, [0.92], 0.9999); // 90–95% is the food outcome; all variant draws select last item.
    try { assert.equal(ps.refresh().ok, true); } finally { restore(); }
    assert.equal(ps.shop.luckyKind, 'food');
    assert.equal(ps.shop.slots.length, 6);
    assert.equal(new Set(ps.shop.slots.map(s => s.id)).size, 6, '每格单独抽取一个食物');
    assert.ok(ps.shop.slots.every(s => CEOBE_FOOD_IDS.includes(s.id)), '六份均为有效食物');
    assert.deepEqual(ps.shop.slots.map(s => ceobeFoodRecord(s.id)?.tier), [1, 2, 3, 4, 5, 6]);
    for (const slot of ps.shop.slots) {
      const food = ceobeFoodRecord(slot.id);
      assert.ok(food);
      assert.equal(slot.kind, 'item');
      assert.equal(slot.luckyFood, true);
      assert.equal(slot.strikePrice, food.price);
      assert.equal(ps.priceOf(slot), Math.ceil(food.price / 2));
    }
    assert.equal(ps.board.size, 0, '商店无需持有或部署刻俄伯');
    const slot = ps.shop.slots[5], funds = ps.funds;
    assert.equal(ps.buy(5).ok, true);
    assert.equal(ps.funds, funds - Math.ceil(ceobeFoodRecord(slot.id).price / 2));
    assert.ok(ps.itemCards().some(item => item.id === slot.id));
  } finally { match.dispose(); }
});

test('新增幸运档概率阈值：旧档保持区间，新食物为 90–95%，错误商店从 95% 开始', () => {
  for (const [roll, kind] of [
    [0, 'free3'], [0.1799, 'free3'], [0.18, 'elite'], [0.3599, 'elite'], [0.36, 'morph'],
    [0.5499, 'morph'], [0.55, 'tier5'], [0.6999, 'tier5'], [0.70, 'tier6'], [0.7999, 'tier6'],
    [0.80, 'piggy'], [0.8999, 'piggy'], [0.90, 'food'], [0.9499, 'food'], [0.95, 'glitch'], [0.9999, 'glitch'],
  ]) {
    const { match, ps } = fixture('act3autochess@V3_1_1');
    ps.shop.lucky = 1;
    const restore = stubRng(match, [roll], 0.2);
    try {
      assert.equal(ps.refresh().ok, true);
      assert.equal(ps.shop.luckyKind, kind, `${roll} → ${kind}`);
    } finally { restore(); match.dispose(); }
  }
});

test('错误商店的暴躁铁皮保留原版特性：四个装备槽，精锐形态六个', () => {
  const { match, ps } = fixture();
  const gd = match.gd;
  // 数据层：同一 chess 记录的 equipSlotNum（普通 4、精锐 6）
  assert.equal(gd.equipSlots('chess_char_5_22_a'), 4);
  assert.equal(gd.equipSlots('chess_char_5_22_b'), 6);

  ps.shop.lucky = 1;
  const restore = stubRng(match, [0.97], 0.2); // 错误商店
  try { ps.refresh(); } finally { restore(); }
  assert.equal(ps.shop.luckyKind, 'glitch');
  assert.equal(ps.buy(0).ok, true);

  const piece = [...ps.hand, ...ps.temp].find((p) => p && p.id === 'chess_char_5_22_a');
  assert.ok(piece, '暴躁铁皮应已入手');
  assert.equal(piece.items.length, 0);

  // 选 5 件不会在装备时被消耗的装备（passive、非变形同构体）
  const items = Object.values(gd.raw.items)
    .filter((it) => it && it.itemType === 'EQUIP' && it.tier >= 1 && it.tier <= 3 && !it.isGolden && it.kind === 'passive' && !it.canGiveBond)
    .map((it) => it.id).filter((id) => match.itemPool.canGain(id)).slice(0, 5);
  assert.equal(items.length, 5, '需要五件可获得的普通装备');
  for (const id of items) assert.ok(ps.acquireItem(id, { source: 'test' }), `应获得 ${id}`);
  const uids = items.map((id) => [...ps.hand, ...ps.temp].find((p) => p && p.id === id && !p.mergeInto)?.uid);
  for (let i = 0; i < 4; i++) assert.equal(ps.equip(uids[i], piece.uid).ok, true, `第 ${i + 1} 件装备`);
  assert.equal(piece.items.length, 4, '四个槽全部可用');
  // 第 5 件替换最旧的一件，槽位仍为 4
  assert.equal(ps.equip(uids[4], piece.uid).ok, true);
  assert.equal(piece.items.length, 4);
  match.dispose();
});
