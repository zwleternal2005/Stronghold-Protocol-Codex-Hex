import test from 'node:test';
import assert from 'node:assert/strict';
import { ENDLESS_GIFTS } from '../server/match/endlessGift.js';
import { getData, getVersionData } from '../server/data.js';
import { LOBBY_DEFAULT_VERSION } from '../shared/versions.js';
import { Match } from '../server/match/Match.js';
import { VirtualScheduler } from '../server/match/scheduler.js';
import { PHASE } from '../shared/constants.js';
import { morphBodyId } from '../server/match/player/morphShop.js';

test('无尽同构转职恩赐按当前版本数据解析本体', () => {
  const log = { warn() {}, error() {} };
  for (const data of [getData({ log }), getVersionData(LOBBY_DEFAULT_VERSION, { log })]) {
    const scheduler = new VirtualScheduler();
    const match = new Match({ roomCode: 'TEST', mode: 'solo', difficulty: 'FUNNY', modeId: 'mode_single_funny', seed: 1,
      seats: [{ seat: 0, playerId: 'p1', name: '测试', isBot: false, connected: true }], globalSettings: { endlessEnabled: true },
      scheduler, clientCombat: false, data, send() {}, broadcast() {}, onEnd() {} });
    match.phase = PHASE.PREP;
    const ps = match.players.get('p1');
    const acquired = [];
    ps.acquireItem = (id) => { acquired.push(id); return true; };
    const gift = ENDLESS_GIFTS.find(({ id }) => id === 'morphAndBond');
    try {
      assert.equal(gift.apply(match, ps), true);
      assert.equal(acquired.filter((id) => id === morphBodyId(match.gd)).length, 3);
      assert.ok(acquired.length >= 3);
    } finally { match.dispose(); }
  }
});
