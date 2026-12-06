// Container agents: the docker plan for one turn (containerplan.mjs) and the model proxy that keeps the real token on
// this computer (modelproxy.mjs). Ported from personal-bots' sandbox-plan and model-proxy tests. Run: npm test
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { SANDBOX, TOOLS, agentNetworkCreateArgs, containerPlan, gateRunArgs, turnName } from '../containerplan.mjs';
import { MODEL_PATHS, createModelProxy, parseModelUrl, placeholderToken } from '../modelproxy.mjs';

// ---------- the plan ----------
const base = { agentId: 'ab12', dir: '/Users/ken/Jarvis/Agents/2026-12-06 Report', image: 'jarvis-agent:abc', uid: 501, gid: 20, modelToken: 'sk-ant-oat01-jarvis-placeholder', name: 'jarvis-agent-ab12-1234abcd', tz: 'Europe/Madrid', prompt: 'Write the report', sessionId: '00000000-0000-4000-8000-000000000000', resume: false, model: null, userName: 'Ken' };
const plan = containerPlan(base);
const flag = (args, name) => args.filter((_, i) => args[i - 1] === name);
const envIn = Object.fromEntries(flag(plan.args, '-e').map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]));
const cli = plan.args.slice(plan.args.indexOf('claude') + 1);

// A fresh container on the agent's own network, as this user, with limits and no privileges.
assert.deepEqual(plan.args.slice(0, 4), ['run', '--rm', '-i', '--init']);
assert.deepEqual(flag(plan.args, '--name'), ['jarvis-agent-ab12-1234abcd']);
assert.deepEqual(flag(plan.args, '--network'), ['jarvis-agent-net-ab12']);
assert.deepEqual(flag(plan.args, '--user'), ['501:20']);
assert.deepEqual([flag(plan.args, '--memory'), flag(plan.args, '--cpus'), flag(plan.args, '--pids-limit')], [['2g'], ['2'], ['512']]);
assert.deepEqual(flag(plan.args, '--cap-drop'), ['ALL']);
assert.deepEqual(flag(plan.args, '--security-opt'), ['no-new-privileges']);
assert.ok(flag(plan.args, '--label').includes('jarvis.agent.turn=ab12'));
assert.equal(plan.args[plan.args.indexOf('jarvis-agent:abc') + 1], 'claude');
assert.equal(plan.stdin, 'Write the report', 'the brief goes in on stdin, not the command line');
// Jarvis running as root: the container still runs as the image's unprivileged user.
assert.deepEqual(flag(containerPlan({ ...base, uid: 0, gid: 0 }).args, '--user'), [`${SANDBOX.uid}:${SANDBOX.uid}`]);

// Only the agent's folder: read-only, with files/, work/ and Claude Code's state writable.
assert.deepEqual(flag(plan.args, '-v'), [
  '/Users/ken/Jarvis/Agents/2026-12-06 Report:/agent:ro',
  // The writable folders use this OS's own separators (Docker Desktop on Windows takes them).
  `${path.join(base.dir, 'files')}:/agent/files`,
  `${path.join(base.dir, 'work')}:/agent/work`,
  `${path.join(base.dir, '.claude')}:/agent/.claude`,
]);
assert.deepEqual(flag(plan.args, '-w'), ['/agent/work']);
assert.ok(flag(plan.args, '--tmpfs').includes('/tmp'));

// No credential of this computer goes in: a placeholder token, and the gate for the model and the web.
assert.deepEqual(envIn, {
  HOME: '/agent/.claude', CLAUDE_CONFIG_DIR: '/agent/.claude',
  ANTHROPIC_BASE_URL: 'http://gate:8787/cli-model/ab12',
  CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-jarvis-placeholder',
  HTTP_PROXY: 'http://gate:3128', HTTPS_PROXY: 'http://gate:3128', http_proxy: 'http://gate:3128', https_proxy: 'http://gate:3128',
  NO_PROXY: 'gate', no_proxy: 'gate',
  GIT_CEILING_DIRECTORIES: '/agent', TZ: 'Europe/Madrid', LANG: 'C.UTF-8',
});
assert.ok(!plan.args.some((a) => /ANTHROPIC_API_KEY/.test(a)));

// Claude Code: streamed JSON, none of this computer's setup, its own tools, no permission prompts (the container is the
// boundary), a session it can resume, and where to put things.
assert.deepEqual(cli.slice(0, 4), ['-p', '--output-format', 'stream-json', '--verbose']);
assert.equal(cli[cli.indexOf('--setting-sources') + 1], '');
assert.ok(cli.includes('--strict-mcp-config'));
assert.equal(cli[cli.indexOf('--tools') + 1], TOOLS.join(','));
assert.equal(cli[cli.indexOf('--permission-mode') + 1], 'bypassPermissions');
assert.match(cli[cli.indexOf('--append-system-prompt') + 1], /working for Ken[^]*\/agent\/files/);
assert.equal(cli[cli.indexOf('--session-id') + 1], base.sessionId);
assert.ok(!cli.includes('--resume'));
const again = containerPlan({ ...base, resume: true, model: 'sonnet' }).args;
assert.equal(again[again.indexOf('--resume') + 1], base.sessionId, 'a follow-up resumes the same session');
assert.equal(again[again.indexOf('--model') + 1], 'sonnet');

// Names, the internal network with no host address, and the gate's own container.
assert.notEqual(turnName('ab12'), turnName('ab12'));
assert.match(turnName('ab12'), /^jarvis-agent-ab12-[0-9a-f]{8}$/);
assert.deepEqual(agentNetworkCreateArgs('ab12'), ['network', 'create', '--internal', '-o', 'com.docker.network.bridge.inhibit_ipv4=true', '--label', 'jarvis.agent=1', 'jarvis-agent-net-ab12']);
const gate = gateRunArgs({ image: 'jarvis-agent:abc', proxyPort: 51234, internet: false });
assert.ok(gate.includes('GATE_APP=host.docker.internal:51234'));
assert.ok(gate.includes('GATE_INTERNET=off'));
assert.deepEqual(gate.slice(-3), ['jarvis-agent:abc', 'node', '/opt/jarvis/gate.mjs']);
assert.ok(gate.includes('ALL') && gate.includes('no-new-privileges') && !gate.some((a) => /TOKEN|KEY/.test(a)), 'no secrets in the gate');

// ---------- the model proxy ----------
assert.deepEqual([...MODEL_PATHS].sort(), ['/api/hello', '/v1/messages', '/v1/messages/count_tokens']);
assert.deepEqual(parseModelUrl('/cli-model/ab12/v1/messages?beta=true'), { agentId: 'ab12', path: '/v1/messages', query: '?beta=true' });
for (const u of ['/cli-model/', '/cli-model/ab12', '/mcp/ab12/x', '/cli-model/AB!/v1/messages', '/x']) assert.equal(parseModelUrl(u), null, u);
const secret = 'test-secret', real = 'sk-ant-oat01-REAL-TOKEN-ON-THIS-COMPUTER';
assert.notEqual(placeholderToken(secret, 'ab12'), placeholderToken(secret, 'cd34'));
assert.match(placeholderToken(secret, 'ab12'), /^sk-ant-oat01-jarvis-[0-9a-f]{64}$/);
{
  // A stand-in provider that records what reached it and streams two chunks back.
  const seen = [];
  const up = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', () => { seen.push({ method: req.method, url: req.url, headers: req.headers, body }); res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('event: a\ndata: 1\n\n'); setTimeout(() => res.end('event: b\ndata: 2\n\n'), 20); });
  });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  let saved = real;
  const proxy = createModelProxy({ secret, token: async () => saved, upstream: `http://127.0.0.1:${up.address().port}` });
  const port = await proxy.listen();
  const call = (path, headers, body = '{"model":"x"}') => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'POST', headers: { 'content-type': 'application/json', ...headers } }, (res) => {
      let text = ''; res.setEncoding('utf8'); res.on('data', (c) => (text += c)); res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject); req.end(body);
  });
  try {
    const ok = await call('/cli-model/ab12/v1/messages?beta=true', { authorization: `Bearer ${placeholderToken(secret, 'ab12')}`, 'anthropic-beta': 'oauth-2025-04-20', cookie: 'x=1', 'x-api-key': 'leak' });
    assert.equal(ok.status, 200);
    assert.equal(ok.text, 'event: a\ndata: 1\n\nevent: b\ndata: 2\n\n', 'the stream comes back as it is');
    const got = seen[0];
    assert.equal(got.url, '/v1/messages?beta=true');
    assert.equal(got.body, '{"model":"x"}');
    assert.equal(got.headers.authorization, `Bearer ${real}`, 'the real token is added here');
    assert.equal(got.headers['anthropic-beta'], 'oauth-2025-04-20');
    assert.equal(got.headers.cookie, undefined);
    assert.equal(got.headers['x-api-key'], undefined);
    // Refused before the provider: a wrong token, another agent's, a path agents don't use, or no saved token.
    const before = seen.length;
    assert.equal((await call('/cli-model/ab12/v1/messages', { authorization: 'Bearer nope' })).status, 401);
    assert.equal((await call('/cli-model/ab12/v1/messages', { authorization: `Bearer ${placeholderToken(secret, 'cd34')}` })).status, 401);
    assert.equal((await call('/cli-model/ab12/v1/messages', {})).status, 401);
    assert.equal((await call('/cli-model/ab12/v1/files', { authorization: `Bearer ${placeholderToken(secret, 'ab12')}` })).status, 403);
    assert.equal((await call('/cli-model/ab12/v1/messages/../files', { authorization: `Bearer ${placeholderToken(secret, 'ab12')}` })).status, 403);
    assert.equal((await call('/mcp/ab12/x', { authorization: `Bearer ${placeholderToken(secret, 'ab12')}` })).status, 404);
    saved = '';
    const none = await call('/cli-model/ab12/v1/messages', { authorization: `Bearer ${placeholderToken(secret, 'ab12')}` });
    assert.equal(none.status, 503);
    assert.match(none.text, /claude setup-token/);
    assert.equal(seen.length, before, 'none of those reached the provider');
  } finally { await proxy.close(); await new Promise((r) => up.close(r)); }
}
console.log('container plan tests: passed');
