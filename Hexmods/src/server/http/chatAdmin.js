// Operator-only HTTP listener. Never mount it on the game HTTP server.
import http from 'node:http';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { createHash, timingSafeEqual } from 'node:crypto';
import { normalizeAnnouncement } from '../chat.js';

const HOST = '127.0.0.1';
const MAX_BODY = 8192;
const ACTIONS = new Set(['close-room', 'kick-player', 'ban-ip', 'unban-ip']);
const digestOf = (value) => createHash('sha256').update(value).digest();

export function chatAdminConfig(env = process.env) {
  const file = env.SP_CHAT_ANNOUNCEMENT_FILE?.trim();
  const announcementFile = file ? path.resolve(file) : null;
  const banPath = env.SP_CHAT_BAN_FILE?.trim();
  const banFile = banPath ? path.resolve(banPath) : null;
  const rawPort = env.SP_CHAT_ADMIN_PORT?.trim();
  if (!rawPort) return { announcementFile, banFile, admin: null };
  const port = Number(rawPort);
  if (!/^\d+$/.test(rawPort) || port < 1 || port > 65535) throw new Error('Invalid SP_CHAT_ADMIN_PORT');
  const token = env.SP_CHAT_ADMIN_TOKEN;
  if (!token || !/^[\x21-\x7e]+$/.test(token) || token.length > 1024) {
    throw new Error('SP_CHAT_ADMIN_TOKEN must be a non-empty printable ASCII token without spaces');
  }
  if (!announcementFile) throw new Error('SP_CHAT_ANNOUNCEMENT_FILE is required with SP_CHAT_ADMIN_PORT');
  const confirmation = env.SP_CHAT_ADMIN_CONFIRMATION;
  if (banFile && (typeof confirmation !== 'string' || confirmation.length < 6 || confirmation.length > 128)) {
    throw new Error('SP_CHAT_ADMIN_CONFIRMATION must contain 6 to 128 characters when moderation is enabled');
  }
  return { announcementFile, banFile, admin: { port, digest: digestOf(token), confirmationDigest: banFile ? digestOf(confirmation) : null } };
}

function respond(res, status, body = '', type = 'text/plain; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
  });
  res.end(body);
}

function json(res, value) {
  respond(res, 200, JSON.stringify(value), 'application/json; charset=utf-8');
}

// The browser sees the local port when SSH maps it to a different remote port.
function allowedRequest(req) {
  const host = req.headers.host;
  const match = typeof host === 'string' && /^127\.0\.0\.1(?::([1-9]\d{0,4}))?$/.exec(host);
  if (req.socket.remoteAddress !== HOST || !match || Number(match[1]) > 65535) return false;
  // Allow the standalone HTML to open the login document. Data requests keep the same-origin checks.
  const site = req.headers['sec-fetch-site'];
  if (site === 'cross-site') {
    return req.method === 'GET' && req.url === '/' && req.headers['sec-fetch-mode'] === 'navigate' &&
      req.headers['sec-fetch-dest'] === 'document';
  }
  const origin = req.headers.origin;
  if (req.method !== 'GET' || origin !== undefined) return origin === `http://${host}`;
  return true;
}

async function readBody(req, res) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    respond(res, 415);
    return null;
  }
  if (Number(req.headers['content-length']) > MAX_BODY) {
    res.setHeader('Connection', 'close');
    respond(res, 413);
    return null;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BODY) {
      res.setHeader('Connection', 'close');
      respond(res, 413);
      return null;
    }
    chunks.push(chunk);
  }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { return null; }
}

export async function startChatAdmin({ port, digest, confirmationDigest }, chat, log, moderation = null) {
  const [template, script] = await Promise.all([
    readFile(new URL('./chatAdmin.html', import.meta.url), 'utf8'),
    readFile(new URL('./chatAdminClient.js', import.meta.url), 'utf8'),
  ]);
  const page = template.replace('<!-- admin-client -->', '<script src="/admin.js" defer></script>');
  const server = http.createServer({ maxHeaderSize: 8192, headersTimeout: 5000, requestTimeout: 10_000,
    connectionsCheckingInterval: 1000 }, (req, res) => {
    handle(req, res).catch((error) => {
      log.error('[chat-admin] request failed', error.code || error.name);
      if (!res.headersSent && !res.destroyed) respond(res, 500);
    });
  });

  async function handle(req, res) {
    if (!allowedRequest(req)) return respond(res, 403);
    if (req.method === 'GET' && req.url === '/') return respond(res, 200, page, 'text/html; charset=utf-8');
    if (req.method === 'GET' && req.url === '/admin.js') return respond(res, 200, script, 'text/javascript; charset=utf-8');
    const isModeration = req.url === '/moderation' && moderation && confirmationDigest;
    if (!isModeration && req.url !== '/announcement') return respond(res, 404);
    const methods = isModeration ? ['GET', 'POST'] : ['GET', 'PUT', 'DELETE'];
    if (!methods.includes(req.method)) return respond(res, 405);
    const authorization = req.headers.authorization;
    if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ') ||
        !timingSafeEqual(digest, digestOf(authorization.slice(7)))) return respond(res, 401);

    if (isModeration) {
      if (req.method === 'GET') return json(res, moderation.snapshot());
      const body = await readBody(req, res);
      if (res.headersSent) return;
      if (!ACTIONS.has(body?.action) || typeof body.target !== 'string' || !body.target || body.target.length > 100) return respond(res, 400);
      if (typeof body.confirmation !== 'string' || body.confirmation.length > 128 ||
          !timingSafeEqual(confirmationDigest, digestOf(body.confirmation))) return respond(res, 403);
      if (!await moderation.act({ action: body.action, target: body.target })) return respond(res, 404);
      log.info(`[chat-admin] ${body.action} succeeded`);
      return json(res, moderation.snapshot());
    }

    let announcement = chat.announcement;
    if (req.method === 'PUT') {
      const next = normalizeAnnouncement(await readBody(req, res));
      if (res.headersSent) return;
      if (!next) return respond(res, 400);
      announcement = await chat.setAnnouncement(next);
    } else if (req.method === 'DELETE') {
      announcement = await chat.setAnnouncement(null);
    }
    json(res, { announcement });
  }

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => { server.off('error', reject); resolve(); });
  });
  server.on('error', (error) => log.error('[chat-admin] listener error', error.code || error.name));
  log.info(`[chat-admin] http://${HOST}:${port}/`);
  return {
    async close() {
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
      await chat.pendingWrite;
    },
  };
}
