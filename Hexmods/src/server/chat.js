// Channel chat lives on the public WebSocket connection, outside the gameplay protocol.
import { randomUUID } from 'node:crypto';
import { open, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { ERR } from '../shared/constants.js';

const CHAT_TYPES = new Set(['chat.state', 'chat.send', 'chat.players']);
const SCOPES = new Set(['lobby', 'room', 'match']);
const MESSAGE_MAX = 200;
const ANNOUNCEMENT_MAX = 800;
const HISTORY_MAX = 30;
const SEND_GAP_MS = 1200;

export function isChatMessage(msg) { return CHAT_TYPES.has(msg?.t); }

function cleanText(value, max, multiline = false) {
  if (typeof value !== 'string' || value.length > max * 2 || Array.from(value).length > max || !value.isWellFormed()) return null;
  const text = value.replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(multiline ? /\t/g : /[\t\n\u2028\u2029]/g, ' ')
    .trim();
  return text || null;
}

export function validateChatMessage(msg, validRid) {
  if (typeof msg !== 'object' || Array.isArray(msg)) return 'not an object';
  if (!validRid(msg.rid)) return 'bad rid';
  if (msg.t === 'chat.players') return msg.countOnly === undefined || typeof msg.countOnly === 'boolean' ? null : 'bad field countOnly';
  if (!SCOPES.has(msg.scope)) return 'bad field scope';
  if (msg.t === 'chat.send' && !cleanText(msg.text, MESSAGE_MAX)) return 'bad field text';
  return null;
}

export function normalizeAnnouncement(value) {
  if (value?.role !== 'creator' && value?.role !== 'system') return null;
  const text = cleanText(value.text, ANNOUNCEMENT_MAX, true);
  return text ? { role: value.role, text } : null;
}

async function writeAnnouncement(file, value) {
  // The temporary file must be in the same directory for the rename to be atomic.
  const tmp = path.join(path.dirname(file), `.chat-announcement-${randomUUID()}.tmp`);
  const handle = await open(tmp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(`${JSON.stringify(value)}\n`, 'utf8');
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

export async function loadAnnouncement(file) {
  if (!file) return null;
  let raw;
  try {
    raw = await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const saved = JSON.parse(raw);
  if (saved === null) return null;
  const announcement = normalizeAnnouncement(saved);
  if (!announcement || !Number.isSafeInteger(saved.at) || saved.at <= 0) {
    throw new Error('Invalid announcement in SP_CHAT_ANNOUNCEMENT_FILE');
  }
  return { ...announcement, at: saved.at };
}

function newChannel() { return { key: randomUUID(), messages: [] }; }

export class ChannelChat {
  constructor({ lobby, network, file, announcement }) {
    this.lobby = lobby;
    this.network = network;
    this.file = file;
    this.announcement = announcement;
    this.publicChannel = newChannel();
    // These keys are the actual lobby objects. A reused alliance code or the next match gets a new channel,
    // and the server can collect each channel when its room or match context leaves the lobby.
    this.channels = new WeakMap();
    this.lastSend = new WeakMap();
    this.pendingWrite = Promise.resolve();
  }

  handle(session, msg, now) {
    if (msg.t === 'chat.players') {
      if (msg.countOnly === true) return { reply: { onlineCount: this.network.onlineCount } };
      const players = Array.from(this.network.onlineSessions(), (player) => player.name);
      return { reply: { players, onlineCount: players.length } };
    }

    const room = this.lobby.roomOf(session);
    const match = room?.matchCtx;
    const scope = match ? 'match' : room ? 'room' : 'lobby';
    if (msg.scope !== scope) return { error: ERR.WRONG_PHASE };
    const owner = match || room;
    let channel = owner ? this.channels.get(owner) : this.publicChannel;
    if (!channel) {
      channel = newChannel();
      this.channels.set(owner, channel);
    }
    const { key, messages } = channel;
    if (msg.t === 'chat.state') {
      return { reply: { chat: { scope, key, messages, announcement: this.announcement, onlineCount: this.network.onlineCount } } };
    }

    if (now - (this.lastSend.get(session) ?? -Infinity) < SEND_GAP_MS) return { error: ERR.RATE };
    this.lastSend.set(session, now);
    messages.push({ id: randomUUID(), name: session.name, text: cleanText(msg.text, MESSAGE_MAX), at: now });
    if (messages.length > HISTORY_MAX) messages.shift();
    return { ok: true };
  }

  setAnnouncement(value) {
    if (!this.file) throw new Error('SP_CHAT_ANNOUNCEMENT_FILE is required');
    const operation = this.pendingWrite.then(async () => {
      const next = value === null ? null : { ...value, at: Date.now() };
      await writeAnnouncement(this.file, next);
      this.announcement = next;
      this.network.broadcastChatAnnouncement(next);
      return next;
    });
    this.pendingWrite = operation.catch(() => {});
    return operation;
  }
}
