// The container agents' gate (box/container/gate.mjs, from personal-bots): only public addresses out, only the model
// and MCP paths through to the app, and nothing out at all with the internet off. Ported from personal-bots'
// box-cli-gate.test.ts. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { allowedAppPath, isPublicAddress, startGate } from '../box/container/gate.mjs';

const notPublic = [
  // IPv4 ranges
  '0.0.0.0', '0.255.255.255',
  '10.0.0.1', '10.255.255.255',
  '100.64.0.1', '100.127.255.255',
  '127.0.0.1', '127.255.255.254',
  '169.254.169.254', '169.254.0.1',
  '172.16.0.0', '172.31.255.255',
  '192.0.0.1', '192.0.0.255',
  '192.0.2.1',
  '192.168.0.1', '192.168.255.255',
  '198.18.0.1', '198.19.255.255',
  '198.51.100.7',
  '203.0.113.9',
  '224.0.0.1', '239.255.255.255',
  '240.0.0.1', '255.255.255.255',
  // IPv6 ranges
  '::', '::1', '0:0:0:0:0:0:0:1',
  'fc00::1', 'fd12:3456::1',
  'fe80::1', 'fe80::1%eth0', 'febf::1',
  'ff02::1',
  '2001:db8::1', '2001:0db8:ffff::1',
  // embedded IPv4
  '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::ffff:a9fe:a9fe',
  '64:ff9b::a00:1', '64:ff9b::127.0.0.1',
  // garbage
  '', 'localhost', 'not an ip', '1.2.3', '1.2.3.4.5', '256.1.1.1', '::g', 'fe80::1%', '1.2.3.4%eth0',
];

const isPublic = [
  '8.8.8.8', '1.1.1.1',
  '9.255.255.255', '11.0.0.0',
  '100.63.255.255', '100.128.0.0',
  '126.255.255.255', '128.0.0.0',
  '169.253.255.255', '169.255.0.0',
  '172.15.255.255', '172.32.0.0',
  '192.0.1.0', '192.0.3.0',
  '192.167.255.255', '192.169.0.0',
  '198.17.255.255', '198.20.0.0',
  '198.51.99.255', '198.51.101.0',
  '203.0.112.255', '203.0.114.0',
  '223.255.255.255',
  '2606:4700:4700::1111', '2001:4860:4860::8888',
  'fbff::1', 'fec0::1', '2001:db9::1',
  '::ffff:8.8.8.8', '::ffff:808:808', '64:ff9b::808:808',
];

for (const ip of notPublic) assert.equal(isPublicAddress(ip), false, `${JSON.stringify(ip)} should not be public`);
for (const ip of isPublic) assert.equal(isPublicAddress(ip), true, `${ip} should be public`);

for (const p of ['/mcp/bot_1', '/cli-model/bot_1/v1/messages?beta=true']) assert.equal(allowedAppPath(p), true, p);
for (const p of ['/api/auth/dev', '/', '/mcpx', '/mcp', '/cli-model', '/mcp/../api/x', '/mcp/%2e%2e/api', '/cli-model/..%2fapi',
  '/mcp/%2E%2E/api', '/mcp/a%2fb', '/mcp/%zz', 'http://evil/mcp/x', '', '/mcp/x/..']) assert.equal(allowedAppPath(p), false, p);

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const get = (port, path) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path, method: 'GET', agent: false }, (res) => {
    let body = ''; res.setEncoding('utf8'); res.on('data', (c) => (body += c)); res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
  });
  req.on('error', reject); req.end();
});
const connect = (port, target) => new Promise((resolve, reject) => {
  const sock = net.connect(port, '127.0.0.1', () => sock.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
  let data = ''; sock.setEncoding('utf8'); sock.on('data', (c) => (data += c)); sock.on('end', () => resolve(data)); sock.on('close', () => resolve(data)); sock.on('error', reject);
});

// It relays the app's paths, refuses the rest, and refuses private egress.
{
  const app = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(`app saw ${req.url} host=${req.headers.host}`); });
  const appPort = await listen(app);
  const gate = await startGate({ app: `127.0.0.1:${appPort}`, appPort: 0, proxyPort: 0, host: '127.0.0.1' });
  try {
    const relayed = await get(gate.appPort, '/mcp/x?y=1');
    assert.equal(relayed.status, 200);
    assert.equal(relayed.body, `app saw /mcp/x?y=1 host=127.0.0.1:${appPort}`);
    assert.equal((await get(gate.appPort, '/api/x')).status, 403);
    assert.match(await connect(gate.proxyPort, `127.0.0.1:${appPort}`), /^HTTP\/1\.1 403 /);
    assert.match(await connect(gate.proxyPort, 'localhost:80'), /^HTTP\/1\.1 403 /);
    assert.match(await connect(gate.proxyPort, '8.8.8.8:0'), /^HTTP\/1\.1 403 /);
    assert.equal((await get(gate.proxyPort, `http://127.0.0.1:${appPort}/mcp/x`)).status, 403);
  } finally { await gate.close(); await new Promise((r) => app.close(r)); }
}
// With the internet off it refuses every egress target but still relays the app.
{
  const app = http.createServer((req, res) => { res.writeHead(200); res.end('app'); });
  const appPort = await listen(app);
  const gate = await startGate({ app: `127.0.0.1:${appPort}`, appPort: 0, proxyPort: 0, host: '127.0.0.1', internet: false });
  try {
    assert.match(await connect(gate.proxyPort, '8.8.8.8:443'), /^HTTP\/1\.1 403 /);
    assert.match(await connect(gate.proxyPort, 'example.com:443'), /^HTTP\/1\.1 403 /);
    assert.equal((await get(gate.proxyPort, 'http://8.8.8.8/')).status, 403);
    assert.equal((await get(gate.appPort, '/mcp/x')).status, 200);
  } finally { await gate.close(); await new Promise((r) => app.close(r)); }
}

// The image runs the gate and pins Claude Code; the app ships both; the credit and the license are kept.
{
  const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const docker = read('../box/container/Dockerfile');
  assert.match(docker, /COPY gate\.mjs \/opt\/jarvis\/gate\.mjs/);
  assert.match(docker, /ARG CLAUDE_CODE_VERSION=\d+\.\d+\.\d+/, 'Claude Code pinned');
  assert.match(docker, /^USER agent$/m, 'not root');
  assert.match(read('../bundle.sh'), /cp -R box\/container dist\/box\//, 'bundled with the app');
  assert.match(read('../box/container/gate.mjs'), /^\/\/ From personal-bots[^]*MIT License/);
  const notices = read('../../../../THIRD_PARTY_NOTICES.md');
  assert.match(notices, /\[personal-bots\]\(https:\/\/github\.com\/horelvis\/personal-bots\)/);
  assert.match(notices, /## personal-bots \(MIT\)[^]*Copyright \(c\) 2026 Nick Vasilescu[^]*Permission is hereby granted/);
}
console.log('container gate tests: passed');
