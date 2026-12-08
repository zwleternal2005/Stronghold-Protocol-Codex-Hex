import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

// Run from any directory with Node 22+ and the unpacked APK game payload.
// node smoke-v024-multiplayer.mjs --android-runtime PATH
// node smoke-v024-multiplayer.mjs --pc-only
const { values } = parseArgs({ options: {
  'android-runtime': { type: 'string' },
  'pc-root': { type: 'string' },
  'pc-only': { type: 'boolean' },
} });
assert.notEqual(Boolean(values['android-runtime']), Boolean(values['pc-only']),
  'Specify exactly one of --android-runtime PATH and --pc-only');

const root = fileURLToPath(new URL('../../', import.meta.url));
const pcRoot = path.resolve(values['pc-root'] ?? path.join(root, '..', '卫戍协议：规程 海克斯模组-v0.2.3'));
const version = 'act3autochess@V3_1_1';
const loopback = '127.0.0.1';
const cloudOrigin = `http://${loopback}:33948`;
const controlPath = '/_android/session';
const timeoutMs = 10_000;
const pcOnly = values['pc-only'] === true;
const label = pcOnly ? 'v024-pc-baseline' : 'v024-pc-android';
const started = performance.now();
const progressFile = path.join(homedir(), '.dsh', 'script-progress', 'progress.mjs');
const { Progress } = await import(pathToFileURL(progressFile)).catch((error) => {
  if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  return { Progress: null };
});
const progress = Progress && new Progress({ total: 10, label, unit: 'stage' });
const completed = [];
let stage = 'initializing';
function checkpoint(message) {
  completed.push(message);
  progress?.tick(message);
  console.log(`PASS ${completed.length}/10 ${message}`);
}

function loopbackOrigin(address) {
  const url = new URL(address);
  assert.equal(url.protocol, 'http:');
  assert.equal(url.hostname, loopback);
  assert.ok(url.port, `Expected an explicitly bound port in ${address}`);
  assert.equal(url.href, `${url.origin}/`);
  return url.origin;
}

async function get(origin, route, expectedStatus = 200, options) {
  const result = await fetch(loopbackOrigin(origin) + route, {
    ...options, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
  });
  if (result.status !== expectedStatus) {
    const detail = (await result.text()).slice(0, 300);
    assert.equal(result.status, expectedStatus, `${origin}${route} (${detail})`);
  }
  return result;
}

// Keep the packaged entry point and assets intact. Only the disposable launcher JSON
// gets a different cloud URL, with junctions/symlinks avoiding a full asset copy.
async function stageAndroidRuntime(source, scratch, authoritativeOrigin) {
  const runtime = path.join(scratch, 'android-runtime');
  const launcher = path.join(runtime, 'launcher');
  await mkdir(launcher, { recursive: true });
  await copyFile(path.join(source, 'android-start.mjs'), path.join(runtime, 'android-start.mjs'));
  await copyFile(path.join(source, 'package.json'), path.join(runtime, 'package.json'));
  for (const dir of ['server', 'shared', 'data', 'public', 'packs', 'node_modules', 'tools']) {
    await symlink(path.join(source, dir), path.join(runtime, dir), 'junction');
  }
  const configPath = path.join(source, 'launcher', 'content.json');
  const config = JSON.parse((await readFile(configPath, 'utf8')).replace(/^\uFEFF/, ''));
  assert.equal(typeof config.cloudUrl, 'string', 'Expected Android v0.2.4 launcher content.json with cloudUrl');
  config.cloudUrl = loopbackOrigin(authoritativeOrigin);
  await writeFile(path.join(launcher, 'content.json'), `${JSON.stringify(config, null, 2)}\n`);
  for (const file of await readdir(path.dirname(configPath), { withFileTypes: true })) {
    if (file.isFile() && file.name !== 'content.json') {
      await copyFile(path.join(path.dirname(configPath), file.name), path.join(launcher, file.name));
    }
  }
  return runtime;
}

async function readActiveRuntime() {
  const state = JSON.parse(await readFile(path.join(pcRoot, 'Hexmods', 'state.json'), 'utf8'));
  const active = state.active?.on;
  assert.match(active?.dir ?? '', /^runs\/[a-z0-9-]+$/);
  assert.equal(active.revision, state.revision);
  const runtime = await realpath(path.join(pcRoot, 'Hexmods', active.dir));
  const metadata = JSON.parse(await readFile(path.join(runtime, 'hexmods-build.json'), 'utf8'));
  assert.equal(metadata.mode, 'on');
  assert.equal(metadata.revision, active.revision);
  return { runtime, revision: metadata.revision };
}

function isolatedEnvironment() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^(SP_.*|PORT|HOST|NODE_OPTIONS|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY)$/i.test(key)) env[key] = value;
  }
  env.SP_P2P = 'off';
  env.SP_PLUGIN_SCRIPTS = 'off';
  env.SP_TEST_MODE = 'off';
  return env;
}

// Windows child.kill() skips JS signal handlers. IPC invokes the real launcher's shutdown handler.
const shutdownPreload = `import { isMainThread } from 'node:worker_threads';
  if (isMainThread) process.on('message', (message) => {
    if (message === 'shutdown') { process.disconnect(); process.emit('SIGTERM'); }
  });`;

function launchAndroid(runtime, profile, commonEnv, controlToken) {
  const child = spawn(process.execPath, [
    '--import', `data:text/javascript,${encodeURIComponent(shutdownPreload)}`,
    path.join(runtime, 'android-start.mjs'), '--port', '0', '--profile-dir', profile,
  ], {
    cwd: runtime,
    env: { ...commonEnv, SP_ANDROID_CONTROL: controlToken, SP_LOCAL_PROFILE_DIR: profile },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const diagnostics = [];
  function capture(line) {
    diagnostics.push(line);
    if (diagnostics.length > 20) diagnostics.shift();
  }
  const stdout = createInterface({ input: child.stdout });
  const stderr = createInterface({ input: child.stderr });
  stdout.on('line', capture);
  stderr.on('line', capture);
  const exit = new Promise((resolve) => {
    child.once('error', (error) => { capture(error.message); });
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  const ready = new Promise((resolve, reject) => {
    const finish = (error, origin) => {
      clearTimeout(timer);
      stdout.off('line', onLine);
      if (error) reject(error);
      else resolve(origin);
    };
    const onLine = (line) => {
      if (!line.startsWith('@@ANDROID_READY ')) return;
      try { finish(null, loopbackOrigin(line.split(/\s+/, 2)[1])); }
      catch (error) { finish(error); }
    };
    const timer = setTimeout(() => finish(new Error('Android readiness deadline expired')), 18_000);
    stdout.on('line', onLine);
    exit.then(({ code, signal }) => finish(new Error(`Android exited before readiness (${code ?? signal})`)));
  });
  return { child, ready, exit, diagnostics };
}

let WebSocket;
const sockets = new Set();
class Player {
  constructor(origin, name) {
    this.name = name;
    this.frames = [];
    this.changed = new Set();
    this.sequence = 0;
    this.origin = loopbackOrigin(origin);
    this.socket = new WebSocket(this.origin.replace('http:', 'ws:') + '/ws', { origin: this.origin });
    sockets.add(this.socket);
    this.socket.on('message', (data) => {
      try { this.frames.push(JSON.parse(data.toString())); }
      catch (error) { this.problem = error; }
      for (const wake of this.changed) wake();
    });
    this.socket.on('error', (error) => {
      this.problem = error;
      for (const wake of this.changed) wake();
    });
    this.socket.once('close', (code) => {
      sockets.delete(this.socket);
      this.problem ??= new Error(`socket closed (${code})`);
      for (const wake of this.changed) wake();
    });
  }

  async connect(protocol, token) {
    await once(this.socket, 'open', { signal: AbortSignal.timeout(timeoutMs) });
    const welcome = await this.request('hello', {
      name: this.name, version: protocol, ...(token ? { token, noReplace: true } : {}),
    }, 'welcome');
    assert.equal(welcome.name, this.name);
    assert.equal(welcome.version, protocol);
    assert.equal(welcome.features?.roomLobby, true);
    assert.equal(welcome.features?.channelChat, true);
    assert.equal(welcome.resumed, Boolean(token));
    this.playerId = welcome.playerId;
    this.token = welcome.token;
    assert.ok(this.playerId && this.token, 'welcome omitted player identity');
    return this;
  }

  waitFor(predicate, description, from = 0) {
    return new Promise((resolve, reject) => {
      const finish = (error, frame) => {
        clearTimeout(timer);
        this.changed.delete(wake);
        if (error) reject(error);
        else resolve(frame);
      };
      const wake = () => {
        try {
          const frame = this.frames.find((frame, index) => index >= from && predicate(frame));
          if (frame) finish(null, frame);
          else if (this.problem) finish(this.problem);
        } catch (error) { finish(error); }
      };
      const timer = setTimeout(() => finish(new Error(`${this.name}: timed out waiting for ${description}. Recent frame types: ${this.frames.slice(-14).map((frame) => frame.t).join(', ')}`)), timeoutMs);
      this.changed.add(wake);
      wake();
    });
  }

  async request(t, fields = {}, expected = 'ok', code) {
    const rid = ++this.sequence;
    this.socket.send(JSON.stringify({ t, ...fields, rid }));
    const reply = await this.waitFor((frame) => frame.rid === rid, `${t} reply`);
    const detail = `${this.name} ${t}: ${reply.t}${reply.code ? ` ${reply.code}` : ''}${reply.detail ? ` (${reply.detail})` : ''}`;
    assert.equal(reply.t, expected, detail);
    if (code) assert.equal(reply.code, code, detail);
    return reply;
  }

  room(predicate = () => true, from = 0) {
    return this.waitFor((frame) => frame.t === 'room.state' && predicate(frame), 'room state', from);
  }

  async close() {
    const closed = once(this.socket, 'close', { signal: AbortSignal.timeout(timeoutMs) });
    this.socket.close(1000, 'smoke reconnect');
    const [code] = await closed;
    assert.equal(code, 1000);
  }
}

async function newPlayer(origin, name, protocol, token) {
  return new Player(origin, name).connect(protocol, token);
}

async function list(player, season = version) {
  return (await player.request('room.list', { version: season }, 'room.list')).rooms;
}

async function chat(player, scope, expected = []) {
  const { chat: channel } = await player.request('chat.state', { scope });
  assert.equal(channel.scope, scope);
  assert.ok(channel.key, `${scope} channel key`);
  assert.deepEqual(channel.messages.map(({ name, text }) => [name, text]), expected, `${scope} chat history`);
  return channel.key;
}

async function readyContent(player, room) {
  if (!room.content?.cs) return;
  await player.request('room.contentReady', { cs: room.content.cs, ok: true });
}

const scratch = await mkdtemp(path.join(root, '.tmp-upstream', `${label}-`));
const updateTrap = createServer((_request, response) => response.writeHead(503).end());
let pc;
let android;
let failed = true;
try {
  stage = 'start isolated v0.2.4 PC server';
  await new Promise((resolve, reject) => {
    updateTrap.once('error', reject);
    updateTrap.listen(0, loopback, resolve);
  });
  const env = {
    ...isolatedEnvironment(),
    SP_MOD_UPDATE_URL: `http://${loopback}:${updateTrap.address().port}/update-unavailable`,
  };
  for (const key of Object.keys(process.env)) {
    if (/^(SP_.*|PORT|HOST)$/i.test(key)) delete process.env[key];
  }
  Object.assign(process.env, env, { SP_LOCAL_PROFILE_DIR: path.join(scratch, 'pc-profile') });
  const { runtime: pcRuntime, revision } = await readActiveRuntime();
  WebSocket = createRequire(path.join(pcRuntime, 'package.json'))('ws');
  const { startServer } = await import(pathToFileURL(path.join(pcRuntime, 'server', 'index.js')));
  pc = await startServer({
    host: loopback, port: 0, trustProxy: false, studio: false, assetIndex: false, quiet: true,
    versions: { enabled: [version], default: version },
  });
  const pcOrigin = loopbackOrigin(pc.url);
  const pcHealth = await (await get(pcOrigin, '/healthz')).json();
  assert.equal(pcHealth.ok, true);
  assert.equal(pcHealth.mod, '0.2.4');
  assert.ok(!pcHealth.cloudRelay);
  assert.deepEqual(pcHealth.versions.enabled, [version]);
  assert.equal(pcHealth.versions.default, version);
  assert.ok(pcHealth.versions.content?.[version]);
  checkpoint(`PC authority ${pcOrigin} build=${pcHealth.build} revision=${revision} app=${pcHealth.app} protocol=${pcHealth.version}`);

  stage = 'validate Android relay and installed assets';
  let guestOrigin = pcOrigin;
  let androidLocalOrigin;
  let controlHeaders;
  if (!pcOnly) {
    const controlToken = randomUUID();
    controlHeaders = { 'x-sp-android-control': controlToken };
    const source = await realpath(values['android-runtime']);
    const runtime = await stageAndroidRuntime(source, scratch, pcOrigin);
    android = launchAndroid(runtime, path.join(scratch, 'android-profile'), env, controlToken);
    androidLocalOrigin = await android.ready;
    assert.notEqual(androidLocalOrigin, pcOrigin);
    await get(androidLocalOrigin, controlPath, 404, { method: 'POST' });
    await get(androidLocalOrigin, controlPath, 404, { method: 'POST', headers: { ...controlHeaders, Origin: androidLocalOrigin } });
    await get(androidLocalOrigin, controlPath, 200, { method: 'POST', headers: controlHeaders });
    guestOrigin = cloudOrigin;
    assert.notEqual(guestOrigin, pcOrigin);
    assert.notEqual(guestOrigin, androidLocalOrigin);
    for (const origin of [androidLocalOrigin, guestOrigin]) {
      const health = await (await get(origin, '/healthz')).json();
      assert.equal(health.mod, '0.2.4');
      assert.equal(health.app, pcHealth.app);
      assert.equal(health.version, pcHealth.version);
      assert.equal(health.content.vanilla, pcHealth.content.vanilla);
      assert.deepEqual(health.versions.content, pcHealth.versions.content);
      assert.deepEqual(health.versions.enabled, [version]);
    }
    const html = await (await get(guestOrigin, '/')).text();
    assert.match(html, /\/css\/android-fit\.css/);
    const assets = [
      ['/css/android-fit.css', 'text/css'], ['/js/main.js', 'text/javascript'],
      ['/fonts/fonts.css', 'text/css'], ['/assets/bond/docShip.png', 'image/png'],
      ['/data/versions/act3autochess-v3_1_1/config.json', 'application/json'],
    ];
    await Promise.all(assets.map(async ([asset, mime]) => {
      const response = await get(guestOrigin, asset);
      assert.equal(response.headers.get('content-type')?.split(';')[0], mime, asset);
      assert.ok((await response.arrayBuffer()).byteLength > 0, asset);
    }));
    await get(guestOrigin, '/studio/', 404);
    const localPlayer = await newPlayer(androidLocalOrigin, '隔离本机', pcHealth.version);
    assert.deepEqual((await localPlayer.request('chat.players')).players, [localPlayer.name]);
    await localPlayer.close();
    checkpoint(`Android control opens relay ${guestOrigin}; local mode is isolated, fingerprints match, and ${assets.length} installed asset routes respond`);
  } else {
    checkpoint('PC-only baseline with two direct-PC player connections and one observer');
  }

  stage = 'handshake and lobby chat';
  const guestName = pcOnly ? 'PC来宾' : '安卓来宾';
  const host = await newPlayer(pcOrigin, 'PC房主', pcHealth.version);
  let guest = await newPlayer(guestOrigin, guestName, pcHealth.version);
  const observer = await newPlayer(pcOrigin, 'PC大厅验证', pcHealth.version);
  const { players, onlineCount } = await guest.request('chat.players');
  assert.deepEqual([...players].sort(), [host.name, guest.name, observer.name].sort());
  assert.equal(onlineCount, 3);
  const lobbyMessage = [[guest.name, '大厅频道验收']];
  await guest.request('chat.send', { scope: 'lobby', text: lobbyMessage[0][1] });
  const lobbyKey = await chat(host, 'lobby', lobbyMessage);
  assert.equal(await chat(observer, 'lobby', lobbyMessage), lobbyKey);
  checkpoint('Three named WebSocket humans share the PC authority and its lobby chat');

  stage = 'create and join private room';
  await guest.request('room.create', { mode: 'coop', difficulty: 'FUNNY', version });
  const privateRoom = await guest.room();
  assert.equal(privateRoom.hostId, guest.playerId);
  assert.deepEqual(privateRoom.lobby, { name: '标准模拟', public: false, customName: false });
  assert.deepEqual(await list(host), []);
  await host.request('room.join', { code: privateRoom.code, publicOnly: true, version }, 'error', 'ROOM_NOT_FOUND');
  await host.request('room.join', { code: privateRoom.code });
  const joined = await host.room((room) => room.code === privateRoom.code);
  assert.equal(joined.seats.filter((seat) => seat && !seat.isBot).length, 2);
  await host.request('room.setLobby', { public: true, name: '访客不能公开' }, 'error', 'NOT_HOST');
  await host.request('room.leave');
  await guest.request('room.leave');
  checkpoint(`${guest.name} hosted a private room: omitted from discovery, public-only join rejected, code join honored, guest rename rejected`);

  stage = 'publish, rename and recheck visibility';
  const from = host.frames.length;
  await host.request('room.create', { mode: 'coop', difficulty: 'FUNNY', version });
  const room = await host.room(() => true, from);
  assert.equal(room.lobby.public, false);
  assert.deepEqual(await list(guest), []);
  const name = '跨端联机房间';
  await host.request('room.setLobby', { public: true, name: `  ${name}  ` });
  assert.deepEqual(await list(guest), [{
    code: room.code, name, difficulty: 'FUNNY', endless: false, hexChoice: false,
    players: 1, capacity: room.seats.length, joinable: true, version, inMatch: false,
  }]);
  assert.deepEqual(await list(observer, 'act3autochess@V3_1'), []);
  await host.request('room.setLobby', { public: false });
  assert.deepEqual(await list(guest), []);
  await guest.request('room.join', { code: room.code, publicOnly: true, version }, 'error', 'ROOM_NOT_FOUND');
  await host.request('room.setLobby', { name: '', public: true });
  assert.equal((await host.room((state) => state.code === room.code && state.lobby.public && !state.lobby.customName)).lobby.name, '标准模拟');
  assert.equal((await list(guest))[0].name, '标准模拟');
  checkpoint('PC room publish, trimmed name, season filter, stale-list rejection, and default-name restoration');

  stage = 'join publicly and test room chat isolation';
  const guestFrom = guest.frames.length;
  await guest.request('room.join', { code: room.code, publicOnly: true, version });
  const guestRoom = await guest.room((state) => state.code === room.code, guestFrom);
  assert.equal(guestRoom.seats.filter((seat) => seat && !seat.isBot).length, 2);
  assert.equal((await list(observer))[0].players, 2);
  const roomKey = await chat(guest, 'room');
  assert.notEqual(roomKey, lobbyKey);
  const roomMessage = [[host.name, '房间频道验收']];
  await host.request('chat.send', { scope: 'room', text: roomMessage[0][1] });
  assert.equal(await chat(guest, 'room', roomMessage), roomKey);
  await guest.request('chat.state', { scope: 'lobby' }, 'error', 'WRONG_PHASE');
  await observer.request('chat.send', { scope: 'room', text: '非成员消息' }, 'error', 'WRONG_PHASE');
  assert.equal(await chat(observer, 'lobby', lobbyMessage), lobbyKey);
  checkpoint('Public join updates the roster and room chat stays isolated from lobby users');

  stage = 'ready and start an authoritative match';
  await Promise.all([readyContent(host, room), readyContent(guest, guestRoom)]);
  await guest.request('room.start', {}, 'error', 'NOT_HOST');
  await host.request('room.start', {}, 'error', 'NOT_READY');
  await guest.request('room.ready', { ready: true });
  await host.room((state) => state.code === room.code && state.seats.some((seat) => seat?.playerId === guest.playerId && seat.ready));
  await host.request('room.start');
  const running = (player) => player.room((state) => state.code === room.code && state.inMatch);
  await Promise.all([running(host), running(guest)]);
  const publicFrames = await Promise.all([host, guest].map((player) => player.waitFor((frame) => frame.t === 'm.public', 'public match state')));
  for (const frame of publicFrames) {
    assert.deepEqual(frame.players.filter((seat) => !seat.isBot).map((seat) => seat.playerId).sort(), [host.playerId, guest.playerId].sort());
  }
  const matchSignature = ({ phase, round, stageId, setupRevision, factions, players }) => ({
    phase, round, stageId, setupRevision, factions,
    seats: players.map(({ playerId, seat }) => [playerId, seat]),
  });
  assert.deepEqual(matchSignature(publicFrames[0]), matchSignature(publicFrames[1]));
  await Promise.all([host, guest].map(async (player) => {
    const frame = await player.waitFor((frame) => frame.t === 'm.private', 'private match state');
    assert.equal(frame.playerId, player.playerId);
  }));
  const listed = (await list(observer))[0];
  assert.equal(listed.code, room.code);
  assert.equal(listed.inMatch, true);
  assert.equal(listed.joinable, false);
  await observer.request('room.join', { code: room.code, publicOnly: true, version }, 'error', 'ROOM_STARTED');
  checkpoint(`Ready and host-only start gates, public/private authoritative match state, started listing (phase=${publicFrames[0].phase})`);

  stage = 'test match chat isolation';
  const matchKey = await chat(guest, 'match');
  assert.notEqual(matchKey, lobbyKey);
  assert.notEqual(matchKey, roomKey);
  await guest.request('chat.state', { scope: 'room' }, 'error', 'WRONG_PHASE');
  // This same player sent the lobby line; honor the 1.2-second per-player interval.
  await delay(1_250);
  const matchMessage = [[guest.name, '对局频道验收']];
  await guest.request('chat.send', { scope: 'match', text: matchMessage[0][1] });
  assert.equal(await chat(host, 'match', matchMessage), matchKey);
  await observer.request('chat.state', { scope: 'match' }, 'error', 'WRONG_PHASE');
  assert.equal(await chat(observer, 'lobby', lobbyMessage), lobbyKey);
  checkpoint('Match chat uses a fresh channel, reaches the PC teammate, and is invisible to lobby users');

  stage = 'reconnect the same guest identity and match seat';
  const prior = { playerId: guest.playerId, token: guest.token, from: host.frames.length };
  await guest.close();
  await host.room((state) => state.inMatch && state.seats.some((seat) => seat?.playerId === prior.playerId && !seat.connected), prior.from);
  const afterDisconnect = host.frames.length;
  guest = await newPlayer(guestOrigin, guestName, pcHealth.version, prior.token);
  assert.equal(guest.playerId, prior.playerId);
  assert.equal(guest.token, prior.token);
  await running(guest);
  await readyContent(guest, guestRoom);
  await host.room((state) => state.inMatch && state.seats.some((seat) => seat?.playerId === prior.playerId && seat.connected), afterDisconnect);
  const recovered = await guest.waitFor((frame) => frame.t === 'm.public', 'restored public state');
  assert.deepEqual(matchSignature(recovered), matchSignature(publicFrames[0]));
  const recoveredPrivate = await guest.waitFor((frame) => frame.t === 'm.private', 'restored private state');
  assert.equal(recoveredPrivate.playerId, prior.playerId);
  assert.equal(await chat(guest, 'match', matchMessage), matchKey);
  const newMessage = [host.name, '重连后联机正常'];
  await host.request('chat.send', { scope: 'match', text: newMessage[1] });
  assert.equal(await chat(guest, 'match', [...matchMessage, newMessage]), matchKey);
  checkpoint('WebSocket disconnect and token resume retain the seat, authoritative match state, and match chat history');

  stage = 'shut down both local listeners';
  if (android) {
    const guestClosed = once(guest.socket, 'close', { signal: AbortSignal.timeout(timeoutMs) });
    await get(androidLocalOrigin, controlPath, 200, { method: 'DELETE', headers: controlHeaders });
    await guestClosed;
    await assert.rejects(get(guestOrigin, '/healthz'), TypeError);
    await get(androidLocalOrigin, '/healthz');
    android.child.send('shutdown');
    const { code, signal } = await Promise.race([android.exit, delay(5_000, { code: null, signal: 'timeout' }, { ref: false })]);
    assert.equal(code, 0, `Android shutdown: ${signal}`);
    await assert.rejects(get(androidLocalOrigin, '/healthz'), TypeError);
  }
  await pc.close();
  await assert.rejects(get(pcOrigin, '/healthz'), TypeError);
  checkpoint('Isolated listeners stopped');
  failed = false;
} catch (error) {
  console.error(`FAIL ${stage}`);
  if (android?.diagnostics.length) console.error(android.diagnostics.join('\n'));
  throw error;
} finally {
  for (const socket of sockets) socket.terminate();
  if (android) {
    if (android.child.exitCode === null && android.child.signalCode === null) android.child.kill();
    await android.exit;
  }
  await pc?.close();
  updateTrap.closeAllConnections();
  await new Promise((resolve) => updateTrap.close(resolve));
  // The only recursively removed directory is what this process created under the workspace scratch root.
  assert.equal(path.dirname(scratch), path.join(root, '.tmp-upstream'));
  await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
  progress?.close('', failed ? 'failed' : 'done');
}

const seconds = (performance.now() - started) / 1000;
console.log(`PASS ${label} ${completed.length} stages in ${seconds.toFixed(2)}s (${(completed.length / seconds).toFixed(2)} stage/s)`);
