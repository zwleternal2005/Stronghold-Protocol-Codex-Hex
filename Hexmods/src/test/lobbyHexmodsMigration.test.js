import assert from 'node:assert/strict';
import test from 'node:test';
import { Lobby } from '../server/lobby.js';
import { wireOptions } from '../server/match/host/proxy.js';
import { SessionRegistry } from '../server/net.js';
import { normalizeGlobalSettings } from '../shared/globalSettings.js';
import { validateC2S } from '../shared/protocol.js';
import { LOBBY_DEFAULT_VERSION } from '../shared/versions.js';

const version = LOBBY_DEFAULT_VERSION;
const vanilla = { cs: 'a'.repeat(64), vanilla: true };
const official = { cs: 'b'.repeat(64), vanilla: true, version };
const pluginCs = 'c'.repeat(64);
const plugin = { id: 'example-plugin', settings: { enabled: true } };
const modes = [
  { id: 'mode_single_1', difficulty: 'FUNNY' },
  { id: 'mode_single_funny', difficulty: 'FAST' },
];

for (const { label, mode, modeId, withPlugin } of [
  { label: 'co-op with a gameplay plugin', mode: 'coop', withPlugin: true },
  { label: 'solo ladder with a gameplay plugin', mode: 'solo', modeId: 'mode_single_1', withPlugin: true },
  { label: 'fast solo with official content', mode: 'solo', modeId: 'mode_single_funny', withPlugin: false },
]) {
  test(`${label} carries Hexmods settings into the match host`, async (t) => {
    const registry = new SessionRegistry();
    const creator = registry.create('创建者');
    const joiner = registry.create('加入者');
    const observer = registry.create('旁观者');
    const extraObserver = registry.create('候补旁观者');
    for (const session of [creator, joiner, observer, extraObserver]) session.connected = true;
    const versions = {
      defaultId: version,
      isEnabled: (id) => id === version,
      content: () => official,
      offered: () => ['FUNNY'],
      laddered: (_id, roomMode) => roomMode === 'solo',
      modesOf: (_id, roomMode) => roomMode === 'solo' ? modes : [],
      data: () => ({ config: { version: { rules: { soloTimed: true } } } }),
    };
    const pluginRequests = [];
    const plugins = {
      resolve(ids, opts) {
        pluginRequests.push({ ids, settings: opts.settings, version: opts.version });
        return { ok: true, set: { cs: pluginCs, plugins: [{ id: plugin.id }] } };
      },
    };
    const created = [];
    const host = (type) => ({ create(cs, options) {
      created.push({ type, cs, options: wireOptions(options) });
      return { hosted: true, start() {}, dispose() {} };
    } });
    const lobby = new Lobby({
      registry, versions, content: vanilla, plugins,
      hosts: host('plugin'), versionHosts: host('version'), options: { maxSpectators: 1 },
    });
    t.after(() => lobby.shutdown());

    const globalSettings = { hexRounds: [2, 4] };
    const send = (session, t, payload = {}) => {
      const msg = { t, ...payload };
      assert.equal(validateC2S(msg), null);
      return lobby.onMessage(session, msg);
    };
    assert.equal((await send(creator, 'room.create', {
      mode, globalSettings, plugins: withPlugin ? [plugin] : [],
      ...(modeId && { modeId, soloUnlimited: true }),
    })).ok, true);
    const room = lobby.rooms.get(creator.roomCode);
    const cs = withPlugin ? pluginCs : official.cs;
    assert.equal(room.version, version);
    assert.equal(room.modeId ?? undefined, modeId);
    assert.equal(room.soloUnlimited === true, mode === 'solo');
    assert.equal(room.content.cs, cs);
    assert.deepEqual(pluginRequests, withPlugin ? [{ ids: [plugin.id], settings: { [plugin.id]: plugin.settings }, version }] : []);
    assert.deepEqual(room.globalSettings, normalizeGlobalSettings(globalSettings));
    assert.equal(lobby.welcomeInfo().maxSpectators, 1);

    const creatorPicks = { 1: '血多不疼' };
    const joinerPicks = { 1: '奇迹！' };
    assert.equal((await send(creator, 'room.hexSelection', { picks: creatorPicks })).ok, true);
    assert.equal((await send(creator, 'room.contentReady', { cs })).ok, true);
    if (mode === 'coop') {
      assert.equal((await send(joiner, 'room.join', { code: room.code })).ok, true);
      assert.equal((await send(joiner, 'room.contentReady', { cs })).ok, true);
      assert.equal((await send(joiner, 'room.hexSelection', { picks: joinerPicks })).ok, true);
      assert.equal((await send(joiner, 'room.ready', { ready: true })).ok, true);
      assert.equal((await send(observer, 'room.spectate', { code: room.code })).ok, true);
      assert.equal((await send(extraObserver, 'room.spectate', { code: room.code })).error, 'ROOM_FULL');
      assert.equal((await send(observer, 'room.hexSelection', { picks: joinerPicks })).error, 'SPECTATOR');
    }

    assert.equal((await send(creator, 'room.start')).ok, true);
    assert.equal(created.length, 1);
    assert.equal(created[0].type, withPlugin ? 'plugin' : 'version');
    assert.equal(created[0].cs, cs);
    if (modeId) assert.equal(created[0].options.modeId, modeId);
    assert.deepEqual(created[0].options.globalSettings, normalizeGlobalSettings(globalSettings));
    assert.deepEqual(created[0].options.hexSelections, {
      [creator.playerId]: creatorPicks,
      ...(mode === 'coop' && { [joiner.playerId]: joinerPicks }),
    });
  });
}
