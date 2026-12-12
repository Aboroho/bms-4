#!/usr/bin/env node
/**
 * Expo Go relay for HTTPS preview proxies (Arena / e2b-style sandboxes).
 *
 * The phone can only reach the sandbox through the HTTPS preview domain
 * (https://<port>-<sandbox>.e2b.app), which proxies to this relay. Metro
 * behind it speaks plain HTTP on 127.0.0.1 and — without guidance — emits
 * absolute manifest URLs like https://host:8081/... that a phone cannot
 * reach (the preview edge only serves :443).
 *
 * This relay forwards every request and WebSocket upgrade to Metro and
 * injects an RFC 7239 `Forwarded` header. When Metro sees that header it
 * emits *relative* manifest URLs and a port-less debugger host, which the
 * phone resolves against the preview domain it already trusts — so the
 * manifest, JS bundle, and HMR WebSocket all flow through the proxy.
 *
 * Requests under `/api/**` are routed to the Next.js backend instead of
 * Metro, so the phone only ever needs ONE reachable origin (the relay's own
 * preview URL) for both the JS bundle and the REST API.
 *
 * Usage: node scripts/expo-relay.js [listenPort] [metroPort] [apiPort]
 *   default: listen 8082 -> metro 127.0.0.1:8081, api 127.0.0.1:3000
 */
'use strict';

const http = require('http');
const net = require('net');

const LISTEN_PORT = Number(process.argv[2] || 8082);
const METRO_HOST = '127.0.0.1';
const METRO_PORT = Number(process.argv[3] || 8081);
const API_HOST = '127.0.0.1';
const API_PORT = Number(process.argv[4] || 3000);

function isApiPath(url) {
  return url === '/api' || url.startsWith('/api/');
}

function withForwarded(headers, host) {
  const out = { ...headers };
  const entry = `host=${host};proto=https`;
  out.forwarded = out.forwarded ? `${out.forwarded}, ${entry}` : entry;
  out['x-forwarded-host'] = out['x-forwarded-host'] ?? host;
  out['x-forwarded-proto'] = out['x-forwarded-proto'] ?? 'https';
  return out;
}

const server = http.createServer((req, res) => {
  const host = req.headers.host || `localhost:${LISTEN_PORT}`;
  const headers = withForwarded(req.headers, host);
  const target = isApiPath(req.url || '')
    ? { host: API_HOST, port: API_PORT }
    : { host: METRO_HOST, port: METRO_PORT };

  const upstream = http.request(
    {
      ...target,
      method: req.method,
      path: req.url,
      headers,
    },
    (upRes) => {
      res.writeHead(upRes.statusCode || 502, upRes.headers);
      upRes.pipe(res);
    },
  );
  upstream.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'text/plain' });
    }
    res.end(`expo-relay: upstream error: ${err.message}\n`);
  });
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
});

// WebSocket upgrades (Metro HMR / inspector) are piped as raw sockets.
server.on('upgrade', (req, socket, head) => {
  const host = req.headers.host || `localhost:${LISTEN_PORT}`;
  const upstream = net.connect(METRO_PORT, METRO_HOST, () => {
    let raw = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      raw += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
    }
    raw += `Forwarded: host=${host};proto=https\r\n\r\n`;
    upstream.write(raw);
    if (head && head.length) upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
});

server.listen(LISTEN_PORT, '0.0.0.0', () => {
  console.log(
    `expo-relay: listening on 0.0.0.0:${LISTEN_PORT} -> metro ${METRO_HOST}:${METRO_PORT}, api ${API_HOST}:${API_PORT} (/api/*), Forwarded header injected`,
  );
});
