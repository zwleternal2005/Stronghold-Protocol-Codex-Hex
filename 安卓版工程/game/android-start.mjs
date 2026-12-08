import { lstat, mkdir, readFile, realpath } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const host = '127.0.0.1';
const cloudPort = 33948;
const controlPath = '/_android/session';
const controlHeader = 'x-sp-android-control';

function bind(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

function reply(res, status, message = '') {
  res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(message);
}

function installCloudControl(local, config, controlToken, { attachCloudRelay, verifyCloudServer }, log) {
  // The relay uses the same installed HTTP handlers and doctor store as local play.
  const serveInstalled = local.server.listeners('request')[0];
  let cloud;
  let busy = false;
  let stopping = false;
  async function closeCloud() {
    if (!cloud) return;
    const { listener, relay } = cloud;
    cloud = undefined;
    relay.close();
    const closed = new Promise((resolve) => listener.close(resolve));
    listener.closeAllConnections();
    await closed;
  }
  local.server.removeListener('request', serveInstalled);
  local.server.on('request', async (req, res) => {
    if (req.url !== controlPath) { serveInstalled(req, res); return; }
    if (!['POST', 'DELETE'].includes(req.method) || !controlToken ||
        req.headers[controlHeader] !== controlToken || req.headers.origin != null ||
        req.headers.host !== `${host}:${local.port}` || req.socket.remoteAddress !== host) {
      reply(res, 404);
      return;
    }
    if (stopping) { reply(res, 503, '本机服务正在关闭。'); return; }
    if (busy) { reply(res, 409, '游戏正在切换，请重试。'); return; }
    if (req.method === 'POST' && cloud) { reply(res, 200); return; }
    busy = true;
    try {
      if (req.method === 'DELETE') {
        await closeCloud();
      } else {
        const target = await verifyCloudServer(config.cloudUrl, host, local.content, local.versions);
        if (res.destroyed || stopping) return;
        const listener = http.createServer((request, response) => {
          if (request.headers.host !== `${host}:${cloudPort}`) { reply(response, 403); return; }
          serveInstalled(request, response);
        });
        const relay = attachCloudRelay(listener, target);
        await bind(listener, cloudPort);
        listener.on('error', (error) => log.error('[android] cloud listener error', error));
        cloud = { listener, relay };
        if (res.destroyed || stopping) { await closeCloud(); return; }
      }
      if (!res.destroyed) reply(res, 200);
    } catch (error) {
      log.error('[android] cloud session failed', error);
      if (!res.destroyed) reply(res, 503, error.code === 'EADDRINUSE' ? '本机云服接入端口被占用。' : error.message);
    } finally {
      busy = false;
    }
  });
  return () => {
    stopping = true;
    return closeCloud();
  };
}

function isInside(parent, candidate) {
  const rel = path.relative(parent, candidate);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`));
}

// Resolve existing ancestors before creating anything, including a profile inside a junction.
async function resolveFuturePath(file) {
  try {
    await lstat(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return path.join(await resolveFuturePath(path.dirname(file)), path.basename(file));
  }
  return realpath(file);
}

async function main() {
  const { values } = parseArgs({ options: {
    port: { type: 'string' },
    'profile-dir': { type: 'string' },
  } });
  const portText = values.port ?? (process.env.PORT || '0');
  const port = Number(portText);
  if (!/^\d+$/.test(portText) || !Number.isInteger(port) || port > 65535) {
    throw new RangeError('Port must be an integer from 0 to 65535');
  }

  const runtime = await realpath(fileURLToPath(new URL('.', import.meta.url)));
  const requested = values['profile-dir'] ?? (process.env.SP_LOCAL_PROFILE_DIR || path.join(runtime, '..', 'android-profile'));
  if (!requested.trim()) throw new Error('Profile directory is empty');
  const profile = await resolveFuturePath(path.resolve(requested));
  if (isInside(runtime, profile)) throw new Error('Profile directory must be outside the unpacked runtime');
  await mkdir(profile, { recursive: true, mode: 0o700 });
  const canonicalProfile = await realpath(profile);
  if (isInside(runtime, canonicalProfile)) throw new Error('Profile directory must be outside the unpacked runtime');

  process.env.SP_LOCAL_PROFILE_DIR = canonicalProfile;
  process.env.SP_MATCH_HOST = 'worker';
  process.env.SP_PLUGIN_SCRIPTS = 'off';
  process.env.SP_P2P = 'off';
  const controlToken = process.env.SP_ANDROID_CONTROL;
  for (const name of ['SP_ANDROID_CONTROL', 'SP_CLOUD_URL', 'SP_CHAT_ADMIN_PORT', 'SP_CHAT_ADMIN_TOKEN',
    'SP_CHAT_ANNOUNCEMENT_FILE', 'SP_CHAT_BAN_FILE', 'SP_HEX_ANNOUNCEMENTS', 'SP_BOT_STRATEGY', 'SP_BOT_STRATEGY_SEATS']) {
    delete process.env[name];
  }

  const config = JSON.parse((await readFile(path.join(runtime, 'launcher', 'content.json'), 'utf8')).replace(/^\uFEFF/, ''));
  const { allowedVersions, defaultVersion } = config;
  if (!Array.isArray(allowedVersions) || allowedVersions.length !== 1 || allowedVersions[0] !== defaultVersion ||
      typeof defaultVersion !== 'string' || !defaultVersion) {
    throw new Error('Android payload requires exactly one configured game version');
  }
  const { shutdownHandler } = await import('./server/http/boot.js');
  const cloudRelay = await import('./server/http/cloudRelay.js');
  const { startServer } = await import('./server/index.js');
  const log = { debug() {}, info: console.error, warn: console.error, error: console.error };
  const server = await startServer({
    host,
    port,
    studio: false,
    trustProxy: false,
    modUpdate: false,
    assetIndex: false,
    versions: { enabled: allowedVersions, default: defaultVersion },
    matchHost: { transport: 'worker' },
    log,
  });
  const { address, port: boundPort } = server.server.address();
  if (address !== host || server.versions.ids.length !== 1 || server.versions.defaultId !== defaultVersion) {
    await server.close();
    throw new Error('Server binding or game version does not match the Android configuration');
  }
  const closeCloud = installCloudControl(server, config, controlToken, cloudRelay, log);
  const shutdown = shutdownHandler({ close: () => Promise.all([closeCloud(), server.close()]) }, { out: logWithShutdown });
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.stdout.write(`@@ANDROID_READY http://${host}:${boundPort}\n`);
}

const logWithShutdown = { log: console.error, error: console.error };
main().catch((error) => {
  console.error('[android] startup failed', error);
  process.exit(1);
});
