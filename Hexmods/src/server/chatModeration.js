// Private game moderation. The caller authenticates every action before handing it here.
import { randomUUID } from 'node:crypto';
import { open, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { normalizePeerIp } from './net.js';

function normalizeBanAddress(address) {
  return typeof address === 'string' && !address.includes('%') ? normalizePeerIp(address) : '';
}

async function loadBans(file) {
  let raw;
  try {
    raw = await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return new Map();
    throw error;
  }
  const saved = JSON.parse(raw);
  if (!Array.isArray(saved)) throw new Error('Invalid game IP ban file');
  const bans = new Map();
  for (const entry of saved) {
    const address = normalizeBanAddress(entry?.address);
    if (!address || !Number.isSafeInteger(entry?.at) || entry.at <= 0 || bans.has(address)) {
      throw new Error('Invalid game IP ban entry');
    }
    bans.set(address, entry.at);
  }
  return bans;
}

function banEntries(bans) {
  return Array.from(bans, ([address, at]) => ({ address, at }));
}

async function writeBans(file, bans) {
  // Use the same directory so a successful rename atomically replaces the file.
  const tmp = path.join(path.dirname(file), `.chat-bans-${randomUUID()}.tmp`);
  const handle = await open(tmp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(`${JSON.stringify(banEntries(bans))}\n`, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(tmp, file);
  } catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
}

/** Load the persistent peer bans before opening the game listener. */
export async function createChatModeration({ lobby, network, banFile }) {
  if (typeof banFile !== 'string' || !banFile.trim()) throw new Error('A game IP ban file is required');
  const file = path.resolve(banFile);
  let bans = await loadBans(file);
  let pendingWrite = Promise.resolve();
  network.isPeerBanned = (address) => bans.has(address);

  function snapshot() {
    const players = Array.from(network.onlineConnections(), (conn) => ({
      id: conn.id,
      name: conn.session.name,
      address: conn.peerIp,
      roomCode: lobby.roomOf(conn.session)?.code ?? null,
    }));
    const rooms = Array.from(lobby.rooms.values(), (room) => ({
      id: room.moderationId,
      code: room.code,
      name: room.lobbyTitle,
      players: room.activeHumans().length,
      inMatch: !!room.match,
    }));
    return { players, rooms, banned: banEntries(bans) };
  }

  function getConnection(id) {
    for (const conn of network.onlineConnections()) if (conn.id === id) return conn;
    return null;
  }

  function disconnect(conn, reason) {
    try {
      const session = conn.session;
      if (session?.connected && session.ws === conn.ws) lobby.removeForModeration(session);
    } finally {
      network.closeForModeration(conn, reason);
    }
  }

  /** @returns {Promise<boolean>} Whether the selected action had an applicable target. */
  async function act({ action, target } = {}) {
    if (typeof target !== 'string' || !target) return false;
    if (action === 'close-room') return lobby.closeForModeration(target);
    if (action === 'kick-player') {
      const conn = getConnection(target);
      if (!conn) return false;
      disconnect(conn, 'kicked by administrator');
      return true;
    }
    if (action !== 'ban-ip' && action !== 'unban-ip') return false;

    const operation = pendingWrite.then(async () => {
      const ban = action === 'ban-ip';
      const address = ban ? getConnection(target)?.peerIp : normalizeBanAddress(target);
      if (!address || bans.has(address) === ban) return false;

      const next = new Map(bans);
      if (ban) next.set(address, Date.now());
      else next.delete(address);
      await writeBans(file, next);
      bans = next;

      if (ban) {
        for (const conn of network.conns.values()) {
          if (conn.peerIp === address) disconnect(conn, 'address banned');
        }
      }
      return true;
    });
    pendingWrite = operation.then(() => {}, () => {});
    return operation;
  }

  return { snapshot, act };
}
