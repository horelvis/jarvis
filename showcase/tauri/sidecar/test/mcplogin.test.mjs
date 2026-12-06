// Forced OAuth sign-in for a connection with its own OAuth client (mcplogin.mjs): it always goes through the
// provider's consent when there are no tokens, even when the server lists its tools without signing in (Gmail).
// Fakes stand in for the MCP SDK's auth() and gg's provider and store; the loopback callback is real. Run: npm test
import assert from 'node:assert/strict';
import net from 'node:net';
import { forceLogin } from '../mcplogin.mjs';

const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

function fakes({ first = 'REDIRECT', finish = 'AUTHORIZED' } = {}) {
  const calls = [], patches = [];
  class Store { async patch(n, p) { patches.push([n, p]); } }
  class Provider {
    constructor(o) { this.o = o; }
    async state() { return 'st-1'; }
  }
  const auth = async (provider, opts) => {
    calls.push({ clientId: provider.o.clientId, port: provider.o.callbackPort, ...opts });
    if (!opts.authorizationCode) {
      if (first === 'REDIRECT') provider.o.onRedirect(new URL('https://accounts.example/o/oauth2/auth?client_id=cid'));
      return first;
    }
    return finish;
  };
  return { calls, patches, deps: { auth, McpOAuthProvider: Provider, McpOAuthStore: Store } };
}
const visit = async (port, query) => (await fetch(`http://127.0.0.1:${port}/oauth/callback?${query}`)).text();

// No tokens: the consent page opens, the browser comes back with a code, and it's exchanged (with the issuer).
{
  const port = await freePort(), f = fakes(), opened = [];
  const done = forceLogin({ name: 'gmail', url: 'https://gmailmcp.googleapis.com/mcp/v1', clientId: 'cid', callbackPort: port, onUrl: (u) => opened.push(u), deps: f.deps });
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(opened, ['https://accounts.example/o/oauth2/auth?client_id=cid'], 'the consent page opens even though the server lists its tools without sign-in');
  const page = await visit(port, 'code=c-1&state=st-1&iss=https%3A%2F%2Faccounts.google.com');
  assert.match(page, /Signed in/); assert.match(page, /Jarvis/);
  assert.deepEqual(await done, { ok: true });
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.calls[0], { clientId: 'cid', port, serverUrl: 'https://gmailmcp.googleapis.com/mcp/v1' }, 'first: start the authorization (no scope: what the server publishes)');
  assert.deepEqual(f.calls[1], { clientId: 'cid', port, serverUrl: 'https://gmailmcp.googleapis.com/mcp/v1', authorizationCode: 'c-1', iss: 'https://accounts.google.com' }, 'then: exchange the code');
  assert.deepEqual(f.patches.at(0), ['gmail', { codeVerifier: undefined, state: undefined }], 'a fresh attempt');
  assert.deepEqual(f.patches.at(-1), ['gmail', { codeVerifier: undefined, state: undefined }], 'and nothing half-done left behind');
  // The port is free again.
  const again = await freePort(); assert.ok(again > 0);
  const s = net.createServer(); await new Promise((r, j) => { s.once('error', j); s.listen(port, '127.0.0.1', r); }); s.close();
}

// Already signed in (valid tokens): nothing opens, nothing waits.
{
  const port = await freePort(), f = fakes({ first: 'AUTHORIZED' }), opened = [];
  assert.deepEqual(await forceLogin({ name: 'g', url: 'https://x.example/mcp', clientId: 'cid', callbackPort: port, onUrl: (u) => opened.push(u), deps: f.deps }), { ok: true });
  assert.deepEqual(opened, []); assert.equal(f.calls.length, 1);
}

// A callback from another attempt (wrong state), a refusal, no code, a timeout: each fails clearly.
for (const [query, re] of [['code=c&state=other', /state/i], ['error=access_denied&state=st-1', /access_denied/], ['state=st-1', /no authorization code/i]]) {
  const port = await freePort(), f = fakes();
  const done = forceLogin({ name: 'g', url: 'https://x.example/mcp', clientId: 'cid', callbackPort: port, onUrl: () => {}, deps: f.deps });
  done.catch(() => {});
  await new Promise((r) => setTimeout(r, 50));
  const page = await visit(port, query);
  assert.match(page, /didn't finish/);
  await assert.rejects(done, re, query);
  assert.equal(f.calls.length, 1, `${query}: no exchange`);
}
{
  const port = await freePort(), f = fakes();
  await assert.rejects(forceLogin({ name: 'g', url: 'https://x.example/mcp', clientId: 'cid', callbackPort: port, onUrl: () => {}, timeoutMs: 80, deps: f.deps }), /timed out/i);
}
// The exchange doesn't authorize: an error, not a silent success.
{
  const port = await freePort(), f = fakes({ finish: 'REDIRECT' });
  const done = forceLogin({ name: 'g', url: 'https://x.example/mcp', clientId: 'cid', callbackPort: port, onUrl: () => {}, deps: f.deps });
  done.catch(() => {});
  await new Promise((r) => setTimeout(r, 50));
  await visit(port, 'code=c&state=st-1');
  await assert.rejects(done, /didn't finish/);
}
// The callback port is taken: says so.
{
  const port = await freePort(), f = fakes();
  const busy = net.createServer(); await new Promise((r) => busy.listen(port, '127.0.0.1', r));
  await assert.rejects(forceLogin({ name: 'g', url: 'https://x.example/mcp', clientId: 'cid', callbackPort: port, onUrl: () => {}, deps: f.deps }), new RegExp(`port ${port} is in use`, 'i'));
  busy.close();
}
// The error text from the provider is shown as text, never as markup.
{
  const port = await freePort(), f = fakes();
  const done = forceLogin({ name: 'g', url: 'https://x.example/mcp', clientId: 'cid', callbackPort: port, onUrl: () => {}, deps: f.deps });
  done.catch(() => {});
  await new Promise((r) => setTimeout(r, 50));
  const page = await visit(port, 'error=%3Cscript%3Ex%3C%2Fscript%3E&state=st-1');
  assert.ok(!page.includes('<script>') && page.includes('&lt;script&gt;'));
  await assert.rejects(done);
}
// Google only hands over a refresh token with access_type=offline (and prompt=consent on a repeat sign-in), so the
// sign-in lasts beyond an hour; other providers' pages are opened as the SDK built them.
{
  for (const [built, want] of [
    ['https://accounts.google.com/o/oauth2/v2/auth?client_id=c&scope=a', 'https://accounts.google.com/o/oauth2/v2/auth?client_id=c&scope=a&access_type=offline&prompt=consent'],
    ['https://accounts.google.com/o/oauth2/v2/auth?client_id=c&access_type=online', 'https://accounts.google.com/o/oauth2/v2/auth?client_id=c&access_type=offline&prompt=consent'],
    ['https://login.example.com/authorize?client_id=c', 'https://login.example.com/authorize?client_id=c'],
    ['https://accounts.google.com.evil.example/auth?x=1', 'https://accounts.google.com.evil.example/auth?x=1'],
  ]) {
    const port = await freePort(), opened = [];
    const f = fakes();
    f.deps.auth = async (provider, opts) => { if (!opts.authorizationCode) { provider.o.onRedirect(new URL(built)); return 'REDIRECT'; } return 'AUTHORIZED'; };
    const done = forceLogin({ name: 'g', url: 'https://x.example/mcp', clientId: 'cid', callbackPort: port, onUrl: (u) => opened.push(u), deps: f.deps });
    await new Promise((r) => setTimeout(r, 50));
    await visit(port, 'code=c&state=st-1');
    await done;
    assert.deepEqual(opened, [want], built);
  }
}
console.log('mcp forced login ok');
