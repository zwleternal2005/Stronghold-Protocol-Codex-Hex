import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { GLOBAL_SETTINGS_DEFAULTS, normalizeGlobalSettings, TARGETED_DRAFT_CHANCES } from '../shared/globalSettings.js';
import { validateC2S } from '../shared/protocol.js';
import { Match } from '../server/match/Match.js';
import { getData, getVersionData } from '../server/data.js';
import { VirtualScheduler } from '../server/match/scheduler.js';
import { PHASE } from '../shared/constants.js';
import { computeBonds } from '../server/match/bondsMeta.js';
import { SharedPool, bannedChessForBonds } from '../server/match/pool.js';
import { MetaRegistry } from '../server/match/effectsMeta.js';
import { registerBuiltins } from '../server/match/builtinMeta.js';

function matchFixture(settings = {}, version) {
  const log = { warn() {}, error() {} };
  const scheduler = new VirtualScheduler();
  const data = version ? getVersionData(version, { log }) : getData({ log });
  const match = new Match({
    roomCode: 'TEST', mode: 'solo', difficulty: 'FUNNY', modeId: 'mode_single_funny', seed: 7,
    seats: [{ seat: 0, playerId: 'p1', name: '测试博士', isBot: false, connected: true }],
    globalSettings: settings,
    scheduler,
    clientCombat: false,
    botRehearsal: 0,
    data,
    ...(version ? { registry: registerBuiltins(new MetaRegistry(), data) } : {}),
    send() {}, broadcast() {}, onEnd() {},
  });
  const player = match.players.get('p1');
  match.phase = PHASE.PREP;
  match.round = 1;
  return { match, player, scheduler };
}

/** 在棋盘上摆出两个真实可激活的盟约（各 3 名、池里还有副本），返回它们。 */
function seedTwoBonds(match, player) {
  const gd = match.gd;
  const found = [];
  for (const bondId of gd.bondIds) {
    const members = gd.visibleChess.filter((cid) => (gd.chess(cid)?.bonds || []).includes(bondId) && match.pool.has(cid));
    if (members.length < 3) continue;
    const keys = [0, 1, 2].map((i) => `9,${2 + found.length * 4 + i}`);
    keys.forEach((key, i) => player.board.set(key, { uid: 900 + found.length * 10 + i, kind: 'chess', id: members[i], items: [] }));
    if (computeBonds(gd, player)[bondId]?.active) found.push({ bondId, members });
    else for (const key of keys) player.board.delete(key);
    if (found.length === 2) return found;
  }
  return found;
}

for (const name of ['简易通讯机', '寻呼模块', '人事部记录', '拟态物质']) {
  test(`${name}能从被禁盟约定向获得干员`, () => {
    const { match, player } = matchFixture({}, 'act3autochess@V3_1_1');
    try {
      if (match.bondChoice) match.bondChoice.picked = 0;
      player.startRound(1);
      player.offers.length = 0;
      match.rngMeta = () => 0.99;
      player.shop.level = 6;
      player.funds = 50;
      const { gd } = match;
      const first = 'yanShip';
      match.disabledBonds = [first];
      match.pool = new SharedPool(gd, { banned: bannedChessForBonds(gd, match.disabledBonds, match.staticInactiveBonds) });
      const candidates = gd.visibleChess.filter(id => gd.chess(id).bonds[0] === first && match.pool.banned.includes(id));
      assert.ok(candidates.length >= 3);
      const carrier = player.acquireChess(candidates[0], { ignoreBan: true });
      assert.ok(carrier);
      if (name === '拟态物质') assert.ok(player.acquireChess(carrier.id, { ignoreBan: true }));
      const itemId = Object.values(gd.raw.items).find(it => it.name === name && !it.isGolden)?.id;
      const item = player.acquireItem(itemId);
      assert.ok(item);
      assert.equal(player.equip(item.uid, carrier.uid).ok, true);
      if (name === '寻呼模块') {
        const offer = player.offers[0];
        const bannedIndex = offer.slots.findIndex(slot => candidates.includes(slot.id));
        assert.notEqual(bannedIndex, -1);
        assert.equal(player.pickReward(bannedIndex).ok, true);
      }
      if (name === '人事部记录') {
        assert.ok(candidates.includes(player.shop.slots[0].id));
        assert.equal(player.buy(0).ok, true);
      }
      const pieces = [...player.hand, ...player.temp].filter(piece => piece?.kind === 'chess' && candidates.includes(gd.baseIdOf(piece.id)));
      assert.ok(pieces.some(piece => piece.uid !== carrier.uid || piece.golden));
      assert.ok(pieces.every(piece => piece.poolCopies === 0));
      player.rollShop();
      assert.equal(player.shop.slots.some(slot => slot?.kind === 'chess' && candidates.includes(slot.id)), false);
    } finally { match.dispose(); }
  });
}

test('定向甄选默认关闭，协议只接受布尔值，玩法设置里有该开关', async () => {
  assert.equal(GLOBAL_SETTINGS_DEFAULTS.targetedDraft, false);
  assert.equal(normalizeGlobalSettings({}).targetedDraft, false);
  assert.equal(normalizeGlobalSettings({ targetedDraft: true }).targetedDraft, true);
  assert.equal(validateC2S({ t: 'room.setGlobalSettings', settings: { targetedDraft: true } }), null);
  assert.match(validateC2S({ t: 'room.setGlobalSettings', settings: { targetedDraft: 1 } }), /bad field settings/);
  assert.deepEqual(TARGETED_DRAFT_CHANCES, { topBond: 0.15, secondBond: 0.05, deployed: 0.01 });
  const ui = await readFile(new URL('../public/js/ui/globalSettings.js', import.meta.url), 'utf8');
  assert.match(ui, /id="targetedDraft" label="定向甄选"/);
  assert.match(ui, /patch\('targetedDraft', v\)/);
});

test('定向甄选：一次刷新掷一次骰，命中后整店干员位按档定向；关闭时不消耗 rng', () => {
  const { match, player } = matchFixture({ targetedDraft: true });
  player.startRound(1);
  const gd = match.gd;
  const bonds = seedTwoBonds(match, player);
  assert.equal(bonds.length, 2, '需要两个可激活盟约');
  const [top, second] = bonds;
  player.layers = { [top.bondId]: 7, [second.bondId]: 3 };
  player.shop.level = 6;

  const original = match.rngShop;
  let head = null;
  let calls = 0;
  match.rngShop = (...args) => (calls++ === 0 && head != null ? head : original(...args));
  // 每档都先普通铺满一次商店，再单独调一次定向判定，避免上一档的替换残留
  const applyBand = (r) => {
    head = null;
    player.rollShop();
    const nChess = player.shop.layout.chess;
    head = r;
    calls = 0;
    player._applyTargetedDraft(new Set(player.shop.slots.map((_, i) => i)), nChess);
    return player.shop.slots.slice(0, nChess).filter(Boolean);
  };

  const topSlots = applyBand(0.05);
  assert.ok(topSlots.length > 0);
  for (const s of topSlots) {
    assert.equal(s.kind, 'chess');
    assert.ok((gd.chess(s.id)?.bonds || []).includes(top.bondId), `最多盟约 ${top.bondId}：${s.id}`);
  }

  const secondSlots = applyBand(TARGETED_DRAFT_CHANCES.topBond + 0.02);
  assert.ok(secondSlots.length > 0);
  for (const s of secondSlots) {
    assert.ok((gd.chess(s.id)?.bonds || []).includes(second.bondId), `第二多盟约 ${second.bondId}：${s.id}`);
  }

  const deployed = new Set([...player.board.values()].map((p) => gd.baseIdOf(p.id)));
  const deployedSlots = applyBand(TARGETED_DRAFT_CHANCES.topBond + TARGETED_DRAFT_CHANCES.secondBond + 0.005);
  assert.ok(deployedSlots.length > 0);
  for (const s of deployedSlots) assert.ok(deployed.has(gd.baseIdOf(s.id)), `已上场干员：${s.id}`);

  // 落在 79% 那段：一格都不替换，且只多花一次骰子
  head = null;
  player.rollShop();
  const snapshot = player.shop.slots.slice();
  head = 0.5;
  calls = 0;
  player._applyTargetedDraft(new Set(player.shop.slots.map((_, i) => i)), player.shop.layout.chess);
  assert.equal(calls, 1);
  assert.ok(player.shop.slots.every((s, i) => s === snapshot[i]));

  // 默认关闭：判定点直接返回，不取任何 rng、不动商店
  const off = matchFixture();
  off.player.startRound(1);
  let drawn = 0;
  const offOriginal = off.match.rngShop;
  off.match.rngShop = (...args) => { drawn++; return offOriginal(...args); };
  const keep = off.player.shop.slots.slice();
  off.player._applyTargetedDraft(new Set(keep.map((_, i) => i)), off.player.shop.layout.chess);
  assert.equal(drawn, 0);
  assert.ok(off.player.shop.slots.every((s, i) => s === keep[i]));
  match.dispose();
  off.match.dispose();
});
