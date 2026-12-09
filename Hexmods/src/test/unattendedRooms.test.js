import assert from 'node:assert/strict';
import test from 'node:test';
import { Lobby, LOBBY_DEFAULTS } from '../server/lobby.js';
import { SessionRegistry } from '../server/net.js';

function fixture(t) {
  const registry = new SessionRegistry();
  const timers = new Map();
  let id = 0;
  const lobby = new Lobby({
    registry,
    options: { unattendedRoomMs: 60 * 60_000 },
    setTimeoutFn(fn, ms) { const timer = { id: ++id, fn, ms, cleared: false, unref() {} }; timers.set(timer.id, timer); return timer; },
    clearTimeoutFn(timer) { timer.cleared = true; },
  });
  t.after(() => lobby.shutdown());
  const player = registry.create('测试玩家');
  player.connected = true;
  assert.equal(lobby.create(player, { mode: 'solo' }).ok, true);
  const room = lobby.rooms.get(player.roomCode);
  return { lobby, player, room, timers };
}

function disconnect(lobby, player) {
  player.connected = false;
  lobby.onDisconnect(player);
}

test('room stays open before the one-hour unattended threshold and closes at the threshold', (t) => {
  const { lobby, player, room, timers } = fixture(t);
  disconnect(lobby, player);
  const timer = [...timers.values()].find(x => !x.cleared);
  assert.ok(timer);
  assert.equal(timer.ms, 60 * 60_000);
  assert.equal(lobby.rooms.get(room.code), room);
  timer.fn();
  assert.equal(lobby.rooms.has(room.code), false);
  assert.equal(room.disposed, true);
});

test('reconnect cancels the unattended timer and a later disconnect starts a fresh hour', (t) => {
  const { lobby, player, room, timers } = fixture(t);
  disconnect(lobby, player);
  const first = [...timers.values()].find(x => !x.cleared);
  assert.ok(first);
  player.connected = true;
  lobby.onHello(player, { resumed: true, repeat: false });
  assert.equal(first.cleared, true);
  disconnect(lobby, player);
  const active = [...timers.values()].filter(x => !x.cleared);
  assert.equal(active.length, 1);
  assert.notEqual(active[0], first);
  active[0].fn();
  assert.equal(lobby.rooms.has(room.code), false);
});

test('connected player or spectator prevents closure; running matches are closed only after all real sessions vanish', (t) => {
  const { lobby, player, room, timers } = fixture(t);
  room.match = {};
  disconnect(lobby, player);
  const timer = [...timers.values()].find(x => !x.cleared);
  assert.ok(timer);
  const observer = lobby.registry.create('旁观者');
  observer.connected = true;
  observer.roomCode = room.code;
  room.spectators.push({ playerId: observer.playerId, connected: true, left: false, name: observer.name });
  timer.fn();
  assert.equal(lobby.rooms.get(room.code), room);
  observer.connected = false;
  lobby.refreshUnattendedRoomTimer(room);
  const next = [...timers.values()].filter(x => !x.cleared).at(-1);
  assert.ok(next);
  next.fn();
  assert.equal(lobby.rooms.has(room.code), false);
});

test('invalid unattended timeout falls back to exactly one hour', () => {
  for (const value of [0, -1, NaN, Infinity, 1.5]) {
    const lobby = new Lobby({ registry: new SessionRegistry(), options: { unattendedRoomMs: value } });
    assert.equal(lobby.opts.unattendedRoomMs, LOBBY_DEFAULTS.unattendedRoomMs);
    lobby.shutdown();
  }
});
