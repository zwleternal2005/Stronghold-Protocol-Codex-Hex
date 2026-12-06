// Serve the installed client on loopback and forward only its game WebSocket.
import http from 'node:http';
import https from 'node:https';
import { APP_VERSION, MOD_VERSION, PROTOCOL_VERSION } from '../../shared/constants.js';

export async function verifyCloudServer(address, host, content, versions) {
  if (host !== '127.0.0.1') throw new Error('云服入口需要绑定 127.0.0.1');
  const target = new URL(address);
  if (!['http:', 'https:'].includes(target.protocol) || target.href !== `${target.origin}/`) {
    throw new Error('云服地址须为 HTTP(S) 源地址');
  }
  let health;
  try {
    const response = await fetch(new URL('/healthz', target), {
      redirect: 'error', signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    health = await response.json();
  } catch (cause) {
    throw new Error(`无法连接云服 ${target.origin}`, { cause });
  }
  if (health?.ok !== true || health.cloudRelay || health.version !== PROTOCOL_VERSION ||
      health.app !== APP_VERSION || health.mod !== MOD_VERSION || health.content?.vanilla !== content.cs ||
      health.versions?.default !== versions.defaultId || !Array.isArray(health.versions.enabled) ||
      health.versions.enabled.length !== versions.ids.length ||
      versions.ids.some((id) => !health.versions.enabled.includes(id) || health.versions.content?.[id] !== versions.csOf(id))) {
    throw new Error(`云服与本机 v${MOD_VERSION} 游戏资源不匹配`);
  }
  return target;
}

function reject(socket, status) {
  if (!socket.destroyed) socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export function attachCloudRelay(server, target) {
  const browserSockets = new Set();
  const transport = target.protocol === 'https:' ? https : http;
  server.on('upgrade', (req, browser, browserHead) => {
    browser.on('error', () => browser.destroy());
    const localHost = `127.0.0.1:${server.address().port}`;
    if (req.url !== '/ws') { reject(browser, '404 Not Found'); return; }
    if (req.headers.host !== localHost || (req.headers.origin != null && req.headers.origin !== `http://${localHost}`)) {
      reject(browser, '403 Forbidden');
      return;
    }
    const headers = { Connection: 'Upgrade', Upgrade: 'websocket' };
    for (const name of ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-extensions', 'sec-websocket-protocol']) {
      if (req.headers[name] != null) headers[name] = req.headers[name];
    }
    browserSockets.add(browser);
    const upstreamRequest = transport.request(new URL('/ws', target), { headers, agent: false });
    const deadline = setTimeout(() => upstreamRequest.destroy(new Error('Cloud handshake timeout')), 8000);
    browser.once('close', () => {
      browserSockets.delete(browser);
      clearTimeout(deadline);
      upstreamRequest.destroy();
    });
    upstreamRequest.once('error', () => {
      clearTimeout(deadline);
      reject(browser, '502 Bad Gateway');
    });
    upstreamRequest.once('response', (response) => {
      clearTimeout(deadline);
      response.destroy();
      reject(browser, '502 Bad Gateway');
    });
    upstreamRequest.once('upgrade', (response, upstream, upstreamHead) => {
      clearTimeout(deadline);
      upstream.on('error', () => upstream.destroy());
      upstream.once('close', () => browser.destroy());
      browser.once('close', () => upstream.destroy());
      if (browser.destroyed) { upstream.destroy(); return; }
      const lines = ['HTTP/1.1 101 Switching Protocols', 'Connection: Upgrade', 'Upgrade: websocket'];
      for (const name of ['sec-websocket-accept', 'sec-websocket-extensions', 'sec-websocket-protocol']) {
        if (response.headers[name] != null) lines.push(`${name}: ${response.headers[name]}`);
      }
      browser.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (upstreamHead.length) browser.write(upstreamHead);
      if (browserHead.length) upstream.write(browserHead);
      browser.pipe(upstream).pipe(browser);
    });
    upstreamRequest.end();
  });
  return { close: () => { for (const socket of browserSockets) socket.destroy(); } };
}
