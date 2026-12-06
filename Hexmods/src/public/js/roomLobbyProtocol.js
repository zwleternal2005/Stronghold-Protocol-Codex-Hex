// Lobby and chat extensions do not change the battle content fingerprint.
import { isVersionId, validateC2S } from '../../shared/protocol.js';

export const ROOM_NAME_MAX_LEN = 24;

export function validateLobbyMessage(msg) {
  if (['room.list', 'room.setLobby', 'chat.players', 'chat.state', 'chat.send'].includes(msg?.t)) {
    if (typeof msg !== 'object' || Array.isArray(msg)) return 'not an object';
    const { rid } = msg;
    if (rid != null && (!Number.isInteger(rid) || rid < 0 || rid > 2 ** 31)) return 'bad rid';
    if (msg.t === 'chat.players') return msg.countOnly === undefined || typeof msg.countOnly === 'boolean' ? null : 'bad field countOnly';
    if (msg.t === 'chat.state' || msg.t === 'chat.send') {
      if (!['lobby', 'room', 'match'].includes(msg.scope)) return 'bad field scope';
      if (msg.t === 'chat.send' && typeof msg.text !== 'string') return 'bad field text';
      return null;
    }
    if (msg.t === 'room.list') return validateVersion(msg.version);
    if (msg.name !== undefined && (typeof msg.name !== 'string' || msg.name.length > ROOM_NAME_MAX_LEN)) return 'bad field name';
    if (msg.public !== undefined && typeof msg.public !== 'boolean') return 'bad field public';
    return null;
  }

  const invalid = validateC2S(msg);
  if (invalid || msg.t !== 'room.join') return invalid;
  if (msg.publicOnly !== undefined && typeof msg.publicOnly !== 'boolean') return 'bad field publicOnly';
  return msg.publicOnly === true ? validateVersion(msg.version) : null;
}

function validateVersion(version) {
  return version !== undefined && !isVersionId(version) ? 'bad field version' : null;
}
