import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { commandDisplayEffects } from '../shared/commandDisplay.js';
import { bandProgressView } from '../server/match/bandProgress.js';
import { strategyProgressModel } from '../public/js/ui/strategyProgress.js';
import { Match } from '../server/match/Match.js';
import { getVersionData } from '../server/data.js';
import { VirtualScheduler } from '../server/match/scheduler.js';
import { ERR, GEO, PHASE } from '../shared/constants.js';
import { underframeActions } from '../public/js/ui/facing.js';
import { shopBlockReason } from '../public/js/ui/gameLogic/shop.js';

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const bands = JSON.parse(read('data/versions/act3autochess-v3_1/bands.json'));
const band = Object.values(bands).find(b => b.skills?.some(s => s.buffs?.some(x => x.key === 'refresh_shop_count_gain_coin_bond_char_chess')));
const skill = band.skills.find(s => s.buffs?.some(x => x.key === 'refresh_shop_count_gain_coin_bond_char_chess'));
const rows = progress => commandDisplayEffects({ bands, originalBandId: band.bandId, commandEffectId: skill.effectId, commandType: skill.type, progress });
const rewardLimit = band.buffs.find(b => b.key === 'refresh_shop_count_gain_coin_bond_char_chess').bb.max_count;

test('装备在原销毁操作下显示 +1 出售，包含已配发装备', () => {
  const item = { uid: 10, kind: 'item', id: 'ordinary' };
  const equipped = { uid: 11, kind: 'item', id: 'elite' };
  const chess = { uid: 12, kind: 'chess', id: 'operator', items: [equipped] };
  const ctx = { pieces: new Map([
    [10, { piece: item, area: 'hand' }],
    [11, { piece: equipped, area: 'equipped', equipped: true }],
    [12, { piece: chess, area: 'board' }],
  ]) };
  assert.deepEqual(underframeActions(ctx, item.uid), { retreat: false, sell: 1, destroy: true });
  assert.deepEqual(underframeActions(ctx, equipped.uid), { retreat: false, sell: 1, destroy: true });
  assert.match(read('public/js/ui/underframe.js'), /actions\.destroy \? onDestroy : onSell/);
  assert.match(read('public/js/ui/detailPanel.js'), /出售.*\+1/s);
  const game = read('public/js/screens/game.js');
  assert.match(game, /if \(piece\.kind === 'item'\) \{\s*if \(await actions\.destroy\(piece\.uid\)\) \{ closeIt\(\); return true; \}/);
  assert.doesNotMatch(game, /已配发的装备无法销毁|道具无法出售/);
});

function itemSellFixture(t, version = 'act3autochess@V3_1') {
  const sent = [];
  const errors = [];
  const match = new Match({ mode: 'coop', difficulty: 'FUNNY', seed: 11, scheduler: new VirtualScheduler(),
    seats: [{ seat: 0, playerId: 'p1', name: '一', connected: true },
      { seat: 1, playerId: 'p2', name: '二', connected: true }],
    data: getVersionData(version, { log: { warn() {}, error() {} } }),
    log: { warn() {}, error(...args) { errors.push(args); } },
    send(playerId, message) { sent.push({ playerId, message: structuredClone(message) }); },
    broadcast() {}, onEnd() {} });
  t.after(() => {
    match.dispose();
    assert.deepEqual(errors, [], '真实 Match 不应吞掉执行或消息序列化异常');
  });
  match.round = 1;
  match.phase = PHASE.PREP;
  match.disabledBonds = [];
  match.staticInactiveBonds = [];
  match.bondChoice = null;
  const ps = match.players.get('p1');
  ps.recompute();
  return { match, ps, other: match.players.get('p2'), sent };
}

const readyOverflowItems = [
  { label: '普通装备', id: 'chess_item_1_02_e_a', copies: 1 },
  { label: '精锐装备', id: 'chess_item_1_01_e_b', copies: 2 },
  { label: '消耗装备', id: 'chess_item_1_04_e_a', copies: 1 },
  { label: '精锐消耗装备', id: 'chess_item_1_03_e_b', copies: 2 },
];

function fillReadyEquipment(ps) {
  assert.equal(ps.equipHand, true);
  assert.equal(ps.gd.tempSize, 5);
  const excluded = new Set(readyOverflowItems.map(({ id }) => ps.gd.item(id).baseId));
  const bases = new Set();
  const fillers = Object.keys(ps.gd.raw.items).map(id => ps.gd.item(id)).filter(rec => {
    if (rec.itemType !== 'EQUIP' || rec.isGolden || rec.kind !== 'passive' || rec.canFuse ||
        excluded.has(rec.baseId) || bases.has(rec.baseId)) return false;
    bases.add(rec.baseId);
    return true;
  });
  assert.ok(fillers.length >= ps.gd.tempSize);
  const items = fillers.slice(0, ps.gd.tempSize).map(rec => ps.acquireItem(rec.id, { silent: true }));
  assert.ok(items.every(Boolean));
  assert.equal(new Set(items.map(item => ps.gd.item(item.id).baseId)).size, 5);
  assert.equal(ps.handSlot('item'), -1);
  assert.equal(ps.tempPieces().length, 0);
  return items;
}

function acquireReadyOverflow(ps, id = readyOverflowItems[0].id) {
  const item = ps.acquireItem(id, { silent: true });
  assert.ok(item);
  assert.equal(ps.find(item.uid).area, 'temp');
  assert.ok(ps.find(item.uid).idx >= ps.gd.tempSize);
  assert.ok(ps.tempPieces().includes(item));
  return item;
}

function watchReadyDestroy(t, match) {
  const calls = [];
  const dispatchItem = match.dispatchItem;
  const dispatch = match.dispatch;
  t.mock.method(match, 'dispatchItem', function (...args) {
    if (args[3] === 'onDestroy') calls.push(args);
    return dispatchItem.apply(this, args);
  });
  t.mock.method(match, 'dispatch', function (...args) {
    if (args[1] === 'onDestroy') calls.push(args);
    return dispatch.apply(this, args);
  });
  return calls;
}

for (const sample of readyOverflowItems) {
  test(`真实 Match 准备立即清理暂存${sample.label}，不入账、不销毁触发且保留常驻栏和配发`, t => {
    const { match, ps, other, sent } = itemSellFixture(t);
    const carrier = ps.acquireChess('chess_char_1_01_a', { silent: true });
    const equipped = ps.acquireItem('chess_item_6_03_e_a', { silent: true });
    assert.ok(carrier && equipped);
    assert.deepEqual(match.handle('p1', { t: 'g.equip', itemUid: equipped.uid, targetUid: carrier.uid }), { ok: true });
    const permanent = fillReadyEquipment(ps);
    const stockBefore = match.itemPool.left(sample.id);
    assert.ok(Number.isFinite(stockBefore) && stockBefore >= sample.copies);
    const item = acquireReadyOverflow(ps, sample.id);
    const rec = ps.gd.item(item.id);
    assert.equal(rec.isGolden, sample.copies === 2);
    assert.equal(rec.kind === 'consume_on_equip', sample.label.includes('消耗'));
    assert.equal(match.itemPool.left(sample.id), stockBefore - sample.copies);
    assert.equal(ps.tempEmpty, false);
    assert.equal(ps.tempBlocksReady, false);
    const before = ps.privateView();
    assert.equal(before.canReady, true);
    assert.equal(before.stashCount, 1);
    assert.equal(before.stashItemCount, 1);
    const funds = ps.funds;
    const stats = structuredClone(ps.stats);
    const layers = structuredClone(ps.layers);
    const otherBefore = other.privateView();
    const stock = permanent.map(p => match.itemPool.left(p.id));
    const destroyCalls = watchReadyDestroy(t, match);
    match.flush();
    sent.length = 0;
    assert.deepEqual(match.handle('p1', { t: 'g.ready', ready: true }), { ok: true });
    assert.equal(match.phase, PHASE.PREP, '队友未就绪，必须在准备请求中立即完成清理');
    assert.equal(ps.ready, true);
    assert.equal(ps.find(item.uid), null);
    assert.equal(ps._tempDue.has(item.uid), false);
    assert.equal(match.itemPool.left(sample.id), stockBefore, '普通归还一份、精锐归还两份库存');
    assert.equal(ps.funds, funds);
    assert.equal(ps.stats.fundsGained, stats.fundsGained);
    assert.deepEqual(ps.stats, stats, '清理不计出售、合成或装备等统计');
    assert.deepEqual(ps.layers, layers, '清理消耗品不执行使用效果');
    assert.deepEqual(destroyCalls, []);
    assert.deepEqual(other.privateView(), otherBefore);
    assert.deepEqual(permanent.map(p => ps.find(p.uid)?.piece), permanent);
    assert.ok(permanent.every(p => ps.find(p.uid).idx < ps.gd.tempSize && ps.tempDue(p) === Infinity));
    assert.deepEqual(permanent.map(p => match.itemPool.left(p.id)), stock);
    assert.equal(ps.find(equipped.uid).area, 'equipped');
    assert.deepEqual(carrier.items, [equipped]);
    const view = sent.findLast(s => s.playerId === 'p1' && s.message.t === 'm.private')?.message;
    assert.ok(view);
    assert.equal(view.ready, true);
    assert.equal(view.funds, funds);
    assert.equal(view.stashCount, 0);
    assert.equal(view.stashItemCount, 0);
    assert.deepEqual(view.temp.filter(Boolean).map(p => p.uid).sort((a, b) => a - b), permanent.map(p => p.uid).sort((a, b) => a - b));
    for (const ready of [true, false, false, true, true]) {
      assert.deepEqual(match.handle('p1', { t: 'g.ready', ready }), { ok: true });
      assert.equal(ps.funds, funds);
      assert.deepEqual(ps.stats, stats);
      assert.equal(match.itemPool.left(sample.id), stockBefore, '重复就绪与取消不重复归还库存');
      assert.equal(ps._tempDue.has(item.uid), false);
    }
    assert.deepEqual(destroyCalls, []);
  });
}

for (const kind of ['chess', 'token']) {
  test(`真实 Match 混合 ${kind} 与装备溢出拒绝准备且不清理装备`, t => {
    const { match, ps } = itemSellFixture(t);
    fillReadyEquipment(ps);
    const item = acquireReadyOverflow(ps);
    for (let i = 0; i < ps.hand.length; i++) ps.hand[i] = ps.newPiece('chess', ps.gd.visibleChess[i]);
    const blocker = kind === 'chess'
      ? ps.acquireChess('chess_char_1_01_a', { silent: true })
      : ps.newPiece('token', Object.keys(ps.gd.raw.tokens)[0]);
    assert.ok(blocker);
    if (kind === 'token') ps.stow(blocker);
    ps.recompute();
    assert.ok(ps.tempPieces().includes(blocker));
    assert.equal(ps.tempBlocksReady, true);
    const before = ps.privateView();
    assert.equal(before.canReady, false);
    assert.equal(before.stashCount, 2);
    assert.equal(before.stashItemCount, 1);
    const stats = structuredClone(ps.stats);
    const due = [...ps._tempDue];
    const stock = match.itemPool.left(item.id);
    const destroyCalls = watchReadyDestroy(t, match);
    assert.equal(match.handle('p1', { t: 'g.ready', ready: true }).error, ERR.TEMP_NOT_EMPTY);
    assert.deepEqual(ps.privateView(), before);
    assert.deepEqual(ps.stats, stats);
    assert.deepEqual([...ps._tempDue], due);
    assert.equal(match.itemPool.left(item.id), stock);
    assert.deepEqual(destroyCalls, []);
  });
}

for (const state of ['choice', 'command', 'phase', 'eliminated']) {
  test(`真实 Match 在 ${state} 拒绝准备且溢出装备、库存和收益无副作用`, t => {
    const { match, ps, sent } = itemSellFixture(t);
    fillReadyEquipment(ps);
    const item = acquireReadyOverflow(ps);
    if (state === 'choice') ps.personalChoice = { id: 'ready-choice', round: 1, cards: [] };
    if (state === 'command') ps.commandDrafts = [{ id: 'ready-command', cards: [] }];
    if (state === 'phase') match.phase = PHASE.COMBAT;
    if (state === 'eliminated') ps.alive = false;
    const before = ps.privateView();
    assert.equal(before.canReady, false);
    const stats = structuredClone(ps.stats);
    const due = [...ps._tempDue];
    const stock = match.itemPool.left(item.id);
    const destroyCalls = watchReadyDestroy(t, match);
    match.flush();
    sent.length = 0;
    const error = state === 'eliminated' ? ERR.ELIMINATED : state === 'phase' ? ERR.WRONG_PHASE : ERR.BAD_TARGET;
    assert.equal(match.handle('p1', { t: 'g.ready', ready: true }).error, error);
    assert.deepEqual(ps.privateView(), before);
    assert.equal(ps.find(item.uid).piece, item);
    assert.deepEqual(ps.stats, stats);
    assert.deepEqual([...ps._tempDue], due);
    assert.equal(match.itemPool.left(item.id), stock);
    assert.deepEqual(destroyCalls, []);
    assert.equal(sent.some(s => s.message.t === 'm.private'), false);
  });
}

for (const cancel of [false, true]) {
  test(`真实 Match 就绪后新溢出装备${cancel ? '取消再就绪立即清理' : '重复就绪仍保留至原截止休整期'}`, t => {
    const { match, ps } = itemSellFixture(t);
    fillReadyEquipment(ps);
    assert.deepEqual(match.handle('p1', { t: 'g.ready', ready: true }), { ok: true });
    const stockBefore = match.itemPool.left(readyOverflowItems[0].id);
    const item = acquireReadyOverflow(ps);
    const due = ps.prepsEnded + 1;
    assert.equal(ps.tempDue(item), due);
    const stats = structuredClone(ps.stats);
    const funds = ps.funds;
    const destroyCalls = watchReadyDestroy(t, match);
    assert.deepEqual(match.handle('p1', { t: 'g.ready', ready: true }), { ok: true });
    assert.equal(ps.find(item.uid).piece, item, '幂等 ready 不清理已经就绪后收到的装备');
    assert.equal(ps.tempDue(item), due);
    if (cancel) {
      assert.deepEqual(match.handle('p1', { t: 'g.ready', ready: false }), { ok: true });
      assert.equal(ps.find(item.uid).piece, item, '仅取消准备不清理');
      assert.equal(ps.tempDue(item), ps.prepsEnded);
      assert.deepEqual(match.handle('p1', { t: 'g.ready', ready: true }), { ok: true });
      assert.equal(ps.find(item.uid), null);
    } else {
      ps.endPrep();
      assert.equal(ps.prepsEnded, due);
      assert.equal(ps.find(item.uid).piece, item, '当前休整截止不提前清理就绪后获得的装备');
      assert.equal(ps.tempDue(item), due);
      ps.ready = false;
      ps.resolveTemp();
      assert.equal(ps.find(item.uid), null, '抵达最初记录的下一休整截止才清理');
    }
    assert.equal(ps._tempDue.has(item.uid), false);
    assert.equal(match.itemPool.left(item.id), stockBefore);
    if (cancel) assert.equal(ps.funds, funds);
    assert.deepEqual(ps.stats, stats);
    assert.deepEqual(destroyCalls, []);
  });
}

for (const refill of ['equip', 'ready']) {
  test(`真实 Match ${refill === 'equip' ? '配发腾位自动回填' : '准备前存在空位先回填'}不误删原溢出装备`, t => {
    const { match, ps } = itemSellFixture(t);
    const carrier = ps.acquireChess('chess_char_1_01_a', { silent: true });
    const permanent = fillReadyEquipment(ps);
    const item = acquireReadyOverflow(ps);
    const moved = permanent[0];
    if (refill === 'equip') {
      assert.deepEqual(match.handle('p1', { t: 'g.equip', itemUid: moved.uid, targetUid: carrier.uid }), { ok: true });
      assert.ok(ps.find(item.uid).idx < ps.gd.tempSize);
    } else {
      ps._detach(ps.find(moved.uid));
      carrier.items.push(moved);
      assert.ok(ps.find(item.uid).idx >= ps.gd.tempSize, '保留尚未 recompute 的空位供准备入口回填');
    }
    const stock = match.itemPool.left(item.id);
    const funds = ps.funds;
    const stats = structuredClone(ps.stats);
    const destroyCalls = watchReadyDestroy(t, match);
    assert.deepEqual(match.handle('p1', { t: 'g.ready', ready: true }), { ok: true });
    assert.equal(ps.find(item.uid).piece, item);
    assert.ok(ps.find(item.uid).idx < ps.gd.tempSize);
    assert.equal(ps.tempDue(item), Infinity);
    assert.equal(ps._tempDue.has(item.uid), false);
    assert.equal(ps.tempPieces().length, 0);
    assert.equal(ps.find(moved.uid).area, 'equipped');
    assert.equal(match.itemPool.left(item.id), stock);
    assert.equal(ps.funds, funds);
    assert.deepEqual(ps.stats, stats);
    assert.deepEqual(destroyCalls, []);
  });
}

test('真实 Match 双人装备溢出均可准备，虚拟调度结束休整且只启动一次战斗', t => {
  const { match, ps, other } = itemSellFixture(t);
  const items = [ps, other].map(player => {
    fillReadyEquipment(player);
    return acquireReadyOverflow(player);
  });
  const destroyCalls = watchReadyDestroy(t, match);
  const startCombat = t.mock.method(match, 'startCombat', function () { this.phase = PHASE.COMBAT; });
  for (const player of [ps, other]) {
    assert.deepEqual(match.handle(player.playerId, { t: 'g.ready', ready: true }), { ok: true });
  }
  assert.equal(match.phase, PHASE.PREP, '全员就绪后由调度器结束休整');
  assert.equal(startCombat.mock.callCount(), 0);
  assert.equal(ps.find(items[0].uid), null);
  assert.equal(other.find(items[1].uid), null);
  assert.equal(match.sched.runUntil(() => match.phase !== PHASE.PREP, { maxSteps: 20, maxTime: 1 }), true);
  assert.equal(match.phase, PHASE.COMBAT);
  assert.equal(startCombat.mock.callCount(), 1);
  assert.equal(ps.prepsEnded, 1);
  assert.equal(other.prepsEnded, 1);
  match.sched.advance(0);
  assert.equal(startCombat.mock.callCount(), 1);
  assert.deepEqual(match.sched.errors, []);
  assert.deepEqual(destroyCalls, []);
});

test('准备商店阻塞纯函数区分装备与非装备溢出，遵守服务端许可和选择锁', () => {
  const config = { version: { rules: { equipHand: true } } };
  for (const split of [false, true]) {
    const cfg = split ? config : null;
    const item = { kind: 'item', uid: 1 };
    const chess = { kind: 'chess', uid: 2 };
    const priv = { alive: true, temp: [item], stashCount: 1, stashItemCount: 1 };
    const reason = view => shopBlockReason('ready', { priv: view, editable: true, config: cfg });
    assert.equal(reason(priv), null);
    assert.equal(reason({ ...priv, canReady: true }), null);
    const mixed = { ...priv, temp: [item, chess], stashCount: 2, canReady: false };
    assert.match(reason(mixed), /1 个非装备单位/);
    assert.equal(reason({ ...mixed, canReady: true }), null, '明确的服务端许可优先于本地暂存计数');
    assert.match(reason({ ...priv, canReady: true, personalChoice: {} }), /教鞭选择/);
    assert.match(reason({ ...priv, canReady: true, commandDraft: {} }), /指令选择/);
    assert.match(reason({ ...priv, canReady: true, alive: false }), /淘汰/);
    assert.match(reason({ ...priv, temp: [], stashCount: 0, stashItemCount: 0, canReady: false }), /当前无法准备/);
  }
});

const sellItemCases = [
  { label: '普通装备', id: 'chess_item_1_01_e_a' },
  { label: '精锐装备', id: 'chess_item_1_01_e_b' },
  { label: '消耗装备', id: 'chess_item_1_04_e_a' },
  { label: '精锐消耗装备', id: 'chess_item_1_03_e_b' },
  { label: '非商店装备', id: 'chess_item_2_03_e_a' },
];
const sellAreas = [
  { label: '普通手牌', version: 'act2autochess', area: 'hand' },
  { label: '装备手牌', version: 'act3autochess@V3_1', area: 'temp' },
  { label: '临时区', version: 'act2autochess', area: 'temp' },
  { label: '规程暂存区', version: 'act3autochess@V3_1', area: 'temp', stash: true },
];

for (const sample of sellItemCases) {
  for (const region of sellAreas) {
    test(`真实 Match 出售${region.label}的${sample.label}固定 +1 并下发私有状态`, t => {
      const { match, ps, sent } = itemSellFixture(t, region.version);
      const rec = ps.gd.item(sample.id);
      assert.equal(rec.itemType, 'EQUIP');
      if (sample.label === '普通装备') assert.equal(rec.isGolden, false);
      if (sample.label === '精锐装备') assert.equal(rec.isGolden, true);
      if (sample.label === '消耗装备') assert.equal(rec.kind, 'consume_on_equip');
      if (sample.label === '精锐消耗装备') {
        assert.equal(rec.kind, 'consume_on_equip');
        assert.equal(rec.params.min, 2, '用装备时收益为 2 的消耗品区分出售收益');
      }
      if (sample.label === '非商店装备') assert.equal(rec.shopExcluded, true);
      if (region.area === 'temp' && (!ps.equipHand || region.stash)) {
        if (ps.equipHand) {
          const fillers = Object.keys(ps.gd.raw.items).map(id => ps.gd.item(id)).filter(r =>
            r.itemType === 'EQUIP' && !r.isGolden && r.kind === 'passive' && r.baseId !== rec.baseId);
          assert.ok(fillers.length >= ps.gd.tempSize);
          for (const filler of fillers.slice(0, ps.gd.tempSize)) {
            assert.ok(ps.acquireItem(filler.id, { silent: true }));
          }
          assert.equal(ps.handSlot('item'), -1);
        } else {
          for (let i = 0; i < ps.hand.length; i++) ps.hand[i] = ps.newPiece('chess', ps.gd.visibleChess[i]);
        }
      }
      const stockBefore = match.itemPool.left(sample.id);
      const item = ps.acquireItem(sample.id, { silent: true });
      assert.ok(item);
      const loc = ps.find(item.uid);
      assert.equal(loc.area, region.area);
      if (region.stash) {
        assert.ok(loc.idx >= ps.gd.tempSize);
        assert.ok(ps.tempPieces().includes(item));
      } else if (ps.equipHand) {
        assert.ok(loc.idx < ps.gd.tempSize);
        assert.equal(ps.tempDue(item), Infinity);
      }
      if (Number.isFinite(stockBefore)) {
        assert.equal(match.itemPool.left(sample.id), stockBefore - (rec.isGolden ? 2 : 1));
      }
      const funds = ps.funds;
      const gained = ps.stats.fundsGained;
      const layers = { ...ps.layers };
      const otherFunds = match.players.get('p2').funds;
      match.flush();
      sent.length = 0;
      assert.deepEqual(match.handle('p1', { t: 'g.destroy', uid: item.uid }), { ok: true });
      assert.equal(ps.funds, funds + 1);
      assert.equal(ps.stats.fundsGained, gained + 1, '资金收益统计走真实入账入口');
      assert.deepEqual(ps.layers, layers, '出售消耗品不执行其装备效果');
      assert.equal(ps.find(item.uid), null);
      assert.equal(ps._tempDue.has(item.uid), false);
      assert.equal(match.itemPool.left(sample.id), stockBefore, '正常归还普通 1 份 / 精锐 2 份库存');
      assert.equal(match.players.get('p2').funds, otherFunds);
      const views = sent.filter(s => s.playerId === 'p1' && s.message.t === 'm.private');
      assert.equal(views.length, 1);
      const view = views[0].message;
      assert.equal(view.funds, funds + 1);
      for (const piece of [...view.hand, ...view.temp, ...view.board].filter(Boolean)) {
        assert.notEqual(piece.uid, item.uid);
        assert.ok(piece.items.every(it => it.uid !== item.uid));
      }
      if (region.stash) assert.equal(view.stashCount, 0);
      sent.length = 0;
      assert.equal(match.handle('p1', { t: 'g.destroy', uid: item.uid }).error, ERR.BAD_TARGET);
      assert.equal(ps.funds, funds + 1, '重复 UID 不重复发钱');
      assert.equal(ps.stats.fundsGained, gained + 1);
      assert.equal(match.itemPool.left(sample.id), stockBefore);
      assert.equal(sent.filter(s => s.playerId === 'p1' && s.message.t === 'm.private').length, 0);
    });
  }
}

for (const { label, id: hammerId, area } of sellItemCases.slice(0, 2).flatMap(sample =>
  ['hand', 'temp', 'board'].map(area => ({ ...sample, area })))) {
  test(`真实 Match 出售${area}干员的配发${label} +1，并重算盟约能力`, t => {
    const { match, ps, sent } = itemSellFixture(t);
    const carrier = ps.acquireChess('chess_char_1_01_a', { silent: true });
    assert.ok(carrier);
    if (area === 'board') {
      let target;
      for (let row = 0; row < GEO.ROWS && !target; row++) {
        for (let col = 0; col < GEO.COLS && !target; col++) {
          if (ps._legal(carrier, row, col)) target = { area: 'board', row, col };
        }
      }
      assert.ok(target, '真实地图应存在合法部署格');
      assert.deepEqual(match.handle('p1', { t: 'g.move', uid: carrier.uid, to: target }), { ok: true });
    } else if (area === 'temp') {
      ps._detach(ps.find(carrier.uid));
      for (let i = 0; i < ps.hand.length; i++) ps.hand[i] = ps.newPiece('chess', ps.gd.visibleChess[i + 1]);
      ps.stow(carrier, { allowTemp: true });
    }
    const morph = ps.acquireItem('chess_item_6_03_e_a', { silent: true });
    const hammer = ps.acquireItem(hammerId, { silent: true });
    assert.ok(morph && hammer);
    assert.deepEqual(match.handle('p1', { t: 'g.equip', itemUid: morph.uid, targetUid: carrier.uid }), { ok: true });
    assert.deepEqual(match.handle('p1', { t: 'g.equip', itemUid: hammer.uid, targetUid: carrier.uid }), { ok: true });
    assert.equal(ps.find(carrier.uid).area, area);
    assert.equal(ps.find(hammer.uid).area, 'equipped');
    assert.equal(carrier.items.length, 2);
    assert.equal(ps.bonds.victoriaShip?.count || 0, area === 'board' ? 1 : 0);
    const funds = ps.funds;
    const stock = match.itemPool.left(hammer.id);
    match.flush();
    sent.length = 0;
    assert.deepEqual(match.handle('p1', { t: 'g.destroy', uid: hammer.uid }), { ok: true });
    assert.equal(ps.funds, funds + 1);
    assert.equal(ps.find(hammer.uid), null);
    assert.equal(ps.find(carrier.uid).piece, carrier);
    assert.deepEqual(carrier.items, [morph], '仅移除出售的装备，保留干员及另一件装备');
    assert.equal(match.itemPool.left(hammer.id), stock + (ps.gd.item(hammer.id).isGolden ? 2 : 1));
    assert.equal(ps.bonds.victoriaShip?.count || 0, 0, '移除重锤后失去变形同构体赋予的维多利亚成员资格');
    const view = sent.find(s => s.playerId === 'p1' && s.message.t === 'm.private')?.message;
    assert.ok(view);
    assert.equal(view.funds, funds + 1);
    assert.equal(view.bonds.find(b => b.bondId === 'victoriaShip')?.count || 0, 0);
    if (area !== 'temp') {
      const holder = [...view.hand, ...view.board].find(p => p?.uid === carrier.uid);
      assert.deepEqual(holder.items.map(it => it.uid), [morph.uid]);
    }
  });
}

for (const id of ['chess_item_1_01_e_a', 'chess_item_1_01_e_b']) {
  test(`真实 Match 出售 ${id} 偿还共享库存透支且重复请求不再偿还`, t => {
    const { match, ps } = itemSellFixture(t);
    const base = 'chess_item_1_01_e_a';
    const cap = match.itemPool.cap(base);
    assert.ok(Number.isInteger(cap) && cap > 0);
    for (let i = 0; i < cap; i++) assert.ok(ps.acquireItem(base, { silent: true, deferMerge: true }));
    assert.equal(match.itemPool.left(base), 0);
    const item = ps.acquireItem(id, { silent: true, deferMerge: true, displayed: true });
    assert.ok(item);
    const debt = id === base ? 1 : 2;
    assert.equal(match.itemPool.debtOf(base), debt);
    const funds = ps.funds;
    assert.deepEqual(match.handle('p1', { t: 'g.destroy', uid: item.uid }), { ok: true });
    assert.equal(ps.funds, funds + 1, '精锐归还两份库存仍只获得 1 资金');
    assert.equal(match.itemPool.debtOf(base), 0);
    assert.equal(match.itemPool.left(base), 0, '透支已还但原库存仍被全部持有');
    assert.ok(ps.acquireItem(base, { silent: true, deferMerge: true, displayed: true }));
    assert.equal(match.itemPool.debtOf(base), 1);
    assert.equal(match.handle('p1', { t: 'g.destroy', uid: item.uid }).error, ERR.BAD_TARGET);
    assert.equal(ps.funds, funds + 1);
    assert.equal(match.itemPool.debtOf(base), 1, '重复出售不能偿还其他装备的债务');
  });
}

test('真实 Match 拒绝失效、非法及非装备 UID，资金和物件保持不变', t => {
  const { match, ps } = itemSellFixture(t);
  const item = ps.acquireItem('chess_item_1_01_e_a', { silent: true });
  const chess = ps.acquireChess('chess_char_1_01_a', { silent: true });
  const tokenId = Object.keys(ps.gd.raw.tokens)[0];
  assert.ok(tokenId);
  const token = ps.newPiece('token', tokenId);
  ps.stow(token);
  const before = ps.privateView();
  const gained = ps.stats.fundsGained;
  const stock = match.itemPool.left(item.id);
  for (const uid of [999999999, -1, 0, undefined, null, NaN, 1.5, String(item.uid), chess.uid, token.uid]) {
    assert.equal(match.handle('p1', { t: 'g.destroy', uid }).error, ERR.BAD_TARGET);
    assert.deepEqual(ps.privateView(), before);
    assert.equal(ps.stats.fundsGained, gained);
    assert.equal(match.itemPool.left(item.id), stock);
  }
});

for (const state of ['ready', 'combat']) {
  test(`真实 Match 在 ${state} 拒绝出售并保留资金、装备和库存`, t => {
    const { match, ps, sent } = itemSellFixture(t);
    const item = ps.acquireItem('chess_item_1_01_e_a', { silent: true });
    if (state === 'ready') assert.deepEqual(match.handle('p1', { t: 'g.ready', ready: true }), { ok: true });
    else match.phase = PHASE.COMBAT;
    const before = ps.privateView();
    const stock = match.itemPool.left(item.id);
    const gained = ps.stats.fundsGained;
    match.flush();
    sent.length = 0;
    assert.equal(match.handle('p1', { t: 'g.destroy', uid: item.uid }).error, ERR.WRONG_PHASE);
    assert.deepEqual(ps.privateView(), before);
    assert.equal(ps.find(item.uid).piece, item);
    assert.equal(match.itemPool.left(item.id), stock);
    assert.equal(ps.stats.fundsGained, gained);
    assert.equal(sent.some(s => s.message.t === 'm.private'), false);
  });
}

test('真实 Match 拒绝出售其他玩家的手牌与配发装备 UID', t => {
  const { match, ps, other } = itemSellFixture(t);
  const carrier = other.acquireChess('chess_char_1_01_a', { silent: true });
  const equipped = other.acquireItem('chess_item_1_01_e_a', { silent: true });
  const handItem = other.acquireItem('chess_item_1_02_e_a', { silent: true });
  assert.deepEqual(match.handle('p2', { t: 'g.equip', itemUid: equipped.uid, targetUid: carrier.uid }), { ok: true });
  const before = [ps.privateView(), other.privateView()];
  const stock = match.itemPool.left(equipped.id);
  for (const uid of [handItem.uid, equipped.uid]) {
    assert.equal(match.handle('p1', { t: 'g.destroy', uid }).error, ERR.BAD_TARGET);
    assert.deepEqual([ps.privateView(), other.privateView()], before);
    assert.equal(match.itemPool.left(equipped.id), stock);
  }
});

for (const name of ['花到上头', '花到上头++']) {
  test(`真实 Match 的${name}拦截干员出售资金但不拦装备 +1`, t => {
    const { match, ps } = itemSellFixture(t);
    ps.hexPicks = [{ name }];
    const chess = ps.acquireChess('chess_char_1_01_a', { silent: true });
    assert.ok(ps.sellPriceOf(chess) > 0);
    const item = ps.acquireItem('chess_item_1_01_e_b', { silent: true });
    const funds = ps.funds;
    const gained = ps.stats.fundsGained;
    assert.deepEqual(match.handle('p1', { t: 'g.sell', uid: chess.uid }), { ok: true });
    assert.equal(ps.funds, funds, '先验证海克斯出售拦截已真实生效');
    assert.deepEqual(match.handle('p1', { t: 'g.destroy', uid: item.uid }), { ok: true });
    assert.equal(ps.funds, funds + 1);
    assert.equal(ps.stats.fundsGained, gained + 1);
    assert.equal(ps.find(item.uid), null);
  });
}

test('真实 Match 出售保留原有 player 销毁钩子的收益与队友转交', t => {
  const { match, ps, other, sent } = itemSellFixture(t, 'act2autochess');
  const id = 'chess_item_6_01_m';
  const rec = ps.gd.item(id);
  assert.equal(rec.name, '“神秘顾客”');
  const bonus = rec.buffs.find(b => b.key === 'trap_disney_special').bb.count;
  assert.ok(bonus > 0);
  const item = ps.acquireItem(id, { silent: true });
  assert.ok(item);
  const funds = ps.funds;
  const gained = ps.stats.fundsGained;
  const otherFunds = other.funds;
  assert.equal(other.itemCards().some(p => p.id === id), false);
  match.flush();
  sent.length = 0;
  assert.deepEqual(match.handle('p1', { t: 'g.destroy', uid: item.uid }), { ok: true });
  assert.equal(ps.find(item.uid), null);
  assert.equal(ps.funds, funds + 1 + bonus, '固定出售收益与原有销毁钩子收益均保留');
  assert.equal(ps.stats.fundsGained, gained + 1 + bonus);
  const passed = other.itemCards().filter(p => p.id === id);
  assert.equal(passed.length, 1, '原 player 钩子向下一位队友转交一件神秘顾客');
  assert.notEqual(passed[0].uid, item.uid);
  assert.equal(other.funds, otherFunds);
  assert.equal(sent.find(s => s.playerId === 'p1' && s.message.t === 'm.private')?.message.funds, funds + 1 + bonus);
  assert.equal(match.handle('p1', { t: 'g.destroy', uid: item.uid }).error, ERR.BAD_TARGET);
  assert.equal(ps.funds, funds + 1 + bonus);
  assert.equal(other.itemCards().filter(p => p.id === id).length, 1);
});

test('非规程版本保留累计刷新语义，下一奖励距离跟随本回合奖励上限', () => {
  const ps = { bandId: band.bandId, gd: { band: () => band }, m: { round: 2 }, round: { refreshes: 1 }, counters: {
    'band:chiave:refreshes': 6, 'band:chiave:r': 2, 'band:chiave': 2,
  } };
  const before = JSON.stringify(ps.counters);
  const effect = rows(bandProgressView(ps))[0];
  assert.equal(effect.command, true);
  assert.equal(effect.commandType, 'PASSIVE');
  assert.deepEqual(effect.progress, { current: 2, total: 4 });
  const maxCount = band.buffs.find(b => b.key === 'refresh_shop_count_gain_coin_bond_char_chess').bb.max_count;
  assert.deepEqual(effect.roundProgress, { current: 2, total: maxCount });
  assert.equal(effect.nextRewardRefreshes, null);
  assert.equal(strategyProgressModel(effect).lines[0][1], '2 / 4');
  assert.equal(strategyProgressModel(effect).badge, '本回合已满');
  ps.m.round = 3;
  ps.round.refreshes = 0;
  const next = rows(bandProgressView(ps))[0];
  assert.deepEqual(next.progress, { current: 2, total: 4 });
  assert.equal(next.roundProgress.current, 0);
  assert.equal(next.nextRewardRefreshes, 2);
  assert.equal(JSON.stringify(ps.counters), before, '展示读取不能重置判定计数');
});

test('规程读取本回合刷新数，整倍数后的下一奖励需完整一组刷新', () => {
  const ps = { bandId: band.bandId, gd: { band: () => band, config: { version: { family: 'regulation' } } },
    m: { round: 2 }, round: { refreshes: 3 }, counters: {
      'band:chiave:refreshes': 6, 'band:chiave:r': 1, 'band:chiave': 2,
    } };
  const before = JSON.stringify(ps.counters);
  assert.deepEqual(bandProgressView(ps), {
    progress: { current: 3, total: 4 }, nextRewardRefreshes: 1,
    roundProgress: { current: 0, total: rewardLimit },
  });
  assert.equal(JSON.stringify(ps.counters), before, '展示读取不能重置旧回合的奖励计数');
  ps.round.refreshes = 4;
  assert.deepEqual(bandProgressView(ps), {
    progress: { current: 0, total: 4 }, nextRewardRefreshes: 4,
    roundProgress: { current: 0, total: rewardLimit },
  });
  ps.counters['band:chiave:r'] = 2;
  ps.counters['band:chiave'] = rewardLimit;
  ps.round.refreshes = 9;
  const full = rows(bandProgressView(ps))[0];
  assert.equal(full.nextRewardRefreshes, null);
  assert.equal(strategyProgressModel(full).badge, '本回合已满');
  ps.m.round = 3;
  ps.round.refreshes = 0;
  const fullCounters = JSON.stringify(ps.counters);
  const next = bandProgressView(ps);
  assert.deepEqual(next.progress, { current: 0, total: 4 });
  assert.equal(next.roundProgress.current, 0);
  assert.equal(next.nextRewardRefreshes, 4);
  assert.equal(JSON.stringify(ps.counters), fullCounters, '展示读取不能重置判定计数');
});

test('贾维进度缺失或非法计数归零，无有效刷新阈值时不展示', () => {
  const ps = { bandId: band.bandId, gd: { band: () => band, config: { version: { family: 'regulation' } } },
    m: { round: 1 }, counters: { 'band:chiave:r': 1, 'band:chiave': NaN } };
  for (const refreshes of [undefined, NaN, Infinity, -2]) {
    ps.round = { refreshes };
    const progress = bandProgressView(ps);
    assert.deepEqual(progress.progress, { current: 0, total: 4 });
    assert.equal(progress.roundProgress.current, 0);
    assert.equal(progress.nextRewardRefreshes, 4);
  }
  ps.gd.band = () => ({ buffs: [{ key: 'refresh_shop_count_gain_coin_bond_char_chess', bb: { refresh_count: 0 } }] });
  assert.equal(bandProgressView(ps), null);
  ps.gd.band = () => null;
  assert.equal(bandProgressView(ps), null);
});

test('规程真实刷新发奖、重连与跨回合的服务端进度一致', t => {
  const sent = [];
  const match = new Match({ mode: 'coop', difficulty: 'FUNNY', seed: 11, scheduler: new VirtualScheduler(),
    seats: [{ seat: 0, playerId: 'p1', name: '一', connected: true },
      { seat: 1, playerId: 'p2', name: '二', connected: true }],
    data: getVersionData('act3autochess@V3_1', { log: { warn() {}, error() {} } }),
    send(playerId, message) { sent.push({ playerId, message }); }, broadcast() {}, onEnd() {} });
  t.after(() => match.dispose());
  match.round = 1;
  match.phase = PHASE.PREP;
  match.disabledBonds = [];
  match.staticInactiveBonds = [];
  match.bondChoice = null;
  const ps = match.players.get('p1');
  ps.bandId = band.bandId;
  ps.recompute();
  ps.shop.freeRefreshes = 20;
  ps.counters['band:chiave:refreshes'] = 17;
  const total = 4;
  const assertProgress = (current, rewards, remaining) => {
    const expected = { progress: { current, total }, nextRewardRefreshes: remaining,
      roundProgress: { current: rewards, total: rewardLimit } };
    assert.deepEqual(ps.bandProgressView(), expected);
    assert.deepEqual(ps.battleInput().bandProgress, expected);
    const effect = ps.privateView().effects.find(e => e.command);
    assert.ok(effect);
    assert.deepEqual(effect.progress, expected.progress);
    assert.deepEqual(effect.roundProgress, expected.roundProgress);
    assert.equal(effect.nextRewardRefreshes, remaining);
  };
  const refresh = () => assert.deepEqual(match.handle('p1', { t: 'g.refresh' }), { ok: true });
  assertProgress(0, 0, 4);
  for (let i = 1; i < 4; i++) {
    refresh();
    assertProgress(i, 0, 4 - i);
  }
  assert.equal(ps.round.gainedChess, 0);
  refresh();
  assertProgress(0, 1, null);
  assert.equal(ps.round.gainedChess, 1);
  for (let i = 0; i < 4; i++) refresh();
  assertProgress(0, 1, null);
  assert.equal(ps.round.gainedChess, 1);
  refresh();
  assertProgress(1, 1, null);
  for (let i = 0; i < 3; i++) refresh();
  assertProgress(0, 1, null);
  assert.equal(ps.round.gainedChess, 1, '本轮满额后不再发奖');
  match.onDisconnect('p1');
  sent.length = 0;
  const counters = { ...ps.counters };
  match.onReconnect('p1');
  const view = sent.findLast(s => s.playerId === 'p1' && s.message.t === 'm.private')?.message;
  assert.ok(view);
  const effect = view.effects.find(e => e.command);
  assert.deepEqual(effect.progress, { current: 0, total: 4 });
  assert.deepEqual(effect.roundProgress, { current: 1, total: rewardLimit });
  assert.equal(effect.nextRewardRefreshes, null);
  assert.deepEqual(ps.counters, counters);
  match.round = 2;
  ps.startRound(2);
  assertProgress(0, 0, 4);
  assert.deepEqual(ps.counters, counters, '回合开始只复位刷新数，奖励计数延迟复位');
  for (let i = 0; i < 4; i++) refresh();
  assertProgress(0, 1, null);
  assert.equal(ps.round.gainedChess, 1);
  assert.equal(ps.counters['band:chiave:refreshes'], 17, '规程不使用旧的累计刷新计数');
});

test('没有服务端进度时不编造计数或分母', () => {
  assert.equal(strategyProgressModel(rows(null)[0]), null);
  assert.equal(strategyProgressModel({ progress: { current: -1, total: 4 } }), null);
});

test('自己的指令进入商店工具网格，观战仍读取远端效果', () => {
  const game = read('public/js/screens/game.js');
  assert.match(game, /watchingOther && field \? \(field.effects \?\? null\) : priv\?\.effects/);
  assert.match(game, /const commandTile = showShop && !barCollapsed && priv\?\.command && !spectator && !watchingOther && !pen/);
  assert.match(game, /<\$\{BandCommand\}/);
  assert.equal((game.match(/commandTile=\$\{commandTile\}/g) || []).length, 2);
  assert.match(read('public/js/ui/shop/ShopCanvas.js'), /<\$\{ModShopTools\}/);
  assert.match(game, /ownCommandId=\$\{commandTile \? priv\.command\.effectId : null\}/);
  assert.doesNotMatch(read('public/js/ui/effectsList.js'), /commandControl|<\$\{BandCommand\}/);
  assert.match(read('public/js/ui/effectsList.js'), /ownCommandId && e.iconKind === 'band' && e.command !== false && e.id === ownCommandId/);
});

test('DPS入口位于全屏后，现有统计面板和切换回调继续接线', () => {
  const game = read('public/js/screens/game.js');
  const corner = game.slice(game.indexOf('<div class="gm__corner">'));
  assert.ok(corner.indexOf('<${FullscreenButton}') < corner.indexOf('class="gm__gear gm__metrics"'));
  assert.equal((game.match(/class="gm__gear gm__metrics"/g) || []).length, 1);
  assert.match(corner, /CombatMetricsPanel/);
  assert.match(corner, /setMetricsOpen\(!metricsOpen\)/);
});

test('五块按钮使用同一等比网格并显示次数而非费用', () => {
  const css = read('public/css/screens/game-shop.css');
  const regHud = read('public/css/screens/game-reghud.css');
  const shop = read('public/js/ui/shopBar.js');
  const command = read('public/js/ui/bandCommand.js');
  assert.ok(css.includes('grid-template-columns: repeat(3, var(--compact-w))'));
  assert.ok(css.includes('--compact-w: calc(1.58rem / var(--compact-divisor))'));
  assert.ok(css.includes('--compact-h: calc(.64rem / var(--compact-divisor))'));
  assert.ok(regHud.includes('--compact-divisor: 1.3'));
  assert.ok(shop.includes('<div class="shopbar__command">${commandTile}</div>'));
  // 转职商店占最左一列的下格，其余四块各让一格：不挤掉任何一块，尺寸与相邻块共用同一个 --compact-w/-h。
  assert.ok(shop.includes('<${MorphTile} editable=${editable} funds=${funds}'));
  assert.ok(css.includes('> .toolbtn--morph { grid-column: 1; grid-row: 2; }'));
  assert.ok(css.includes('> .shopbar__command {') && css.includes('grid-column: 2; grid-row: 1;'));
  assert.ok(command.includes('c.usesLeft != null ? c.usesLeft'));
  assert.ok(command.includes('progress?.buttonText'));
  assert.ok(command.includes('delay=${800}'));
});

test('费用仅在顶栏生命值右侧渲染一份，保留未知值隐藏与零值', () => {
  const hud = read('public/js/ui/hud.js');
  assert.match(hud, /<\$\{DpCounter\} dp=\$\{isCombatPhase\(phase\) \|\| phase === PHASE.SETTLE \? hud\?\.dp : null\}/);
  assert.ok(hud.indexOf('<${DpCounter}') > hud.indexOf('<${LpTower} value=${lp}'));
  assert.match(hud, /if \(!Number.isFinite\(dp\)\) return null/);
  assert.doesNotMatch(read('public/js/ui/combatHud.js'), /DpCounter/);
  const css = read('public/css/screens/game.css');
  assert.match(css, /\.dpbox \{[^}]*flex-direction: row/);
  assert.match(css, /\.band-command\.toolbtn[^}]*font-family: var\(--command-font-family, inherit\)/s);
});
