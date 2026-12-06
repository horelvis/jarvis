// Container agents (containerrun.mjs): Docker checks in plain words, the shared image, networks and gate, Claude Code's
// stream read into agent messages, and stopping a turn. With a fake docker and spawn: no Docker needed. Run: npm test
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { SANDBOX } from '../containerplan.mjs';
import { containerRun, createContainerHost, dockerEnv, dockerProblem, imageTag, madeSince, parseLine } from '../containerrun.mjs';

const until = async (ok, ms = 5000) => { for (const t0 = Date.now(); !ok() && Date.now() - t0 < ms;) await new Promise((r) => setTimeout(r, 10)); };
const tmp = (tag) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `jarvis-container-${tag}-`)));

// A fake docker client: answers by the command, and records every call.
function fakeDocker(answer = () => null) {
  const calls = [];
  const docker = async (args) => { calls.push(args); return answer(args, calls) ?? { code: 0, stdout: '', stderr: '' }; };
  docker.calls = calls;
  return docker;
}
const running = (args) => (args[0] === 'version' ? { code: 0, stdout: '27.3.1\n', stderr: '' } : null);

// ---------- Docker, in words the user can act on ----------
assert.equal(await dockerProblem(fakeDocker(running)), null);
assert.match(await dockerProblem(fakeDocker(() => ({ code: 127, stdout: '', stderr: 'spawn docker ENOENT' }))), /isn't installed[^]*brew install colima docker/);
assert.match(await dockerProblem(fakeDocker(() => ({ code: 1, stdout: '', stderr: 'Cannot connect to the Docker daemon' }))), /isn't running\. Start Colima \(`colima start`\)/);
// The client gets only what it needs to find its daemon, plus the usual places it's installed.
{
  const env = dockerEnv({ PATH: '/usr/bin', HOME: '/Users/ken', DOCKER_CONTEXT: 'colima', ANTHROPIC_API_KEY: 'secret', CLAUDE_CODE_OAUTH_TOKEN: 'secret' });
  assert.equal(env.DOCKER_CONTEXT, 'colima');
  assert.ok(!('ANTHROPIC_API_KEY' in env) && !('CLAUDE_CODE_OAUTH_TOKEN' in env), 'no secrets');
  assert.deepEqual(env.PATH.split(path.delimiter), ['/usr/bin', '/opt/homebrew/bin', '/usr/local/bin', '/Users/ken/.docker/bin']);
}

// ---------- the image, the networks and the gate ----------
{
  const dir = tmp('img');
  fs.writeFileSync(path.join(dir, 'Dockerfile'), 'FROM node'); fs.writeFileSync(path.join(dir, 'gate.mjs'), '//');
  const tag = imageTag(dir);
  assert.match(tag, /^jarvis-agent:[0-9a-f]{12}$/);
  assert.equal(imageTag(dir), tag, 'stable');
  fs.writeFileSync(path.join(dir, 'gate.mjs'), '// changed');
  assert.notEqual(imageTag(dir), tag, 'a changed source builds a new image');

  const docker = fakeDocker((args) => (args[0] === 'image' || args[0] === 'inspect' || (args[0] === 'network' && args[1] === 'inspect') ? { code: 1, stdout: '', stderr: 'No such' } : null));
  const steps = [];
  const host = createContainerHost({ docker, proxyPort: 51000, imageDir: dir });
  const got = await host.ensureFor('ab12', (s) => steps.push(s));
  assert.equal(got, imageTag(dir));
  const cmd = (a) => a.slice(0, 2).join(' ');
  assert.ok(docker.calls.some((a) => a[0] === 'build' && a.includes(dir)), 'built when missing');
  assert.match(steps[0], /Building the agents' container/);
  assert.ok(docker.calls.some((a) => cmd(a) === 'network create' && a.includes(SANDBOX.egress)));
  const run = docker.calls.find((a) => a[0] === 'run');
  assert.ok(run.includes(SANDBOX.gate) && run.includes('GATE_APP=host.docker.internal:51000'), 'the gate reaches the proxy');
  assert.ok(docker.calls.some((a) => a.join(' ') === 'network create --internal -o com.docker.network.bridge.inhibit_ipv4=true --label jarvis.agent=1 jarvis-agent-net-ab12'), "the agent's own network");
  assert.ok(docker.calls.some((a) => a.join(' ') === `network connect --alias gate jarvis-agent-net-ab12 ${SANDBOX.gate}`), 'the gate joins it');
  // Checked again within 30 seconds: no new build or gate, only the agent's network.
  const before = docker.calls.length;
  await host.ensureFor('cd34');
  assert.ok(!docker.calls.slice(before).some((a) => a[0] === 'build' || a[0] === 'run'));
  // A gate started with other settings (a new proxy port) is replaced.
  const spec = (docker2) => docker2.calls.find((a) => a[0] === 'run')?.find((x) => /^jarvis\.spec=/.test(x));
  const d2 = fakeDocker((args) => (args[0] === 'inspect' ? { code: 0, stdout: 'true oldspec\n', stderr: '' } : null));
  await createContainerHost({ docker: d2, proxyPort: 52000, imageDir: dir }).ensureFor('ab12');
  assert.ok(d2.calls.some((a) => a.join(' ') === `rm -f ${SANDBOX.gate}`) && spec(d2), 'old gate out, new one in');
  // Leftover turns from an earlier run of Jarvis are removed.
  const d3 = fakeDocker((args) => (args[0] === 'ps' ? { code: 0, stdout: 'c1\nc2\n', stderr: '' } : null));
  await createContainerHost({ docker: d3, proxyPort: 1, imageDir: dir }).removeStale();
  assert.deepEqual(d3.calls.at(-1), ['rm', '-f', 'c1', 'c2']);
}

// ---------- Claude Code's stream ----------
assert.deepEqual(parseLine({ type: 'assistant', message: { content: [{ type: 'text', text: 'Looking at the data' }, { type: 'tool_use', name: 'Bash', id: 't1' }] } }), [{ type: 'text', text: 'Looking at the data' }, { type: 'tool', name: 'Bash' }]);
assert.deepEqual(parseLine({ type: 'assistant', parent_tool_use_id: 'x', message: { content: [{ type: 'text', text: 'sub-agent' }] } }), [], "a sub-agent's words aren't the agent's");
assert.deepEqual(parseLine({ type: 'result', subtype: 'success', is_error: false, result: 'Done: report.md' }), [{ type: 'done', text: 'Done: report.md' }]);
assert.deepEqual(parseLine({ type: 'result', subtype: 'error_max_turns', is_error: true }), [{ type: 'error', message: 'error max turns' }]);
assert.deepEqual(parseLine('nope'), []);

// ---------- a turn ----------
// A fake `docker run`: writes the given stream-json lines, records stdin and the args.
function fakeSpawn(lines, { code = 0, hold = false } = {}) {
  const procs = [];
  const spawn = (bin, args) => {
    const p = new EventEmitter();
    p.args = args; p.stdout = new PassThrough(); p.stderr = new PassThrough(); p.input = '';
    p.stdin = new PassThrough(); p.stdin.on('data', (c) => { p.input += c; });
    p.finish = () => { p.stdout.end(); p.stderr.end(); setImmediate(() => p.emit('close', code)); };
    setImmediate(() => { for (const l of lines) p.stdout.write(`${typeof l === 'string' ? l : JSON.stringify(l)}\n`); if (!hold) p.finish(); });
    procs.push(p);
    return p;
  };
  spawn.procs = procs;
  return spawn;
}
const host = { ensureFor: async () => 'jarvis-agent:abc' };
const collect = (child) => { const got = []; child.on('message', (m) => got.push(m)); child.closed = false; child.on('close', () => { child.closed = true; }); return got; };
{
  const dir = tmp('turn');
  const spawn = fakeSpawn([
    { type: 'system', subtype: 'init' },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Reading the sales file\nthen more' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Write' }] } },
    'not json',
    { type: 'result', subtype: 'success', is_error: false, result: 'The report is in files/report.md.' },
  ]);
  // What the agent writes in files/ during the turn is its result's files.
  setTimeout(() => { fs.mkdirSync(path.join(dir, 'files'), { recursive: true }); fs.writeFileSync(path.join(dir, 'files', 'report.md'), '# Report'); }, 5);
  const child = containerRun({ agentId: 'ab12', dir, text: 'Write the sales report', sessionId: 's-1', userName: 'Ken', host, docker: fakeDocker(running), proxy: { secret: 'k' }, spawn, finish: (text, files) => ({ text, files }) });
  const got = collect(child);
  await until(() => child.closed);
  for (const sub of ['files', 'work', 'inputs', '.claude']) assert.ok(fs.statSync(path.join(dir, sub)).isDirectory(), `${sub}/ made`);
  const p = spawn.procs[0];
  assert.equal(p.input, 'Write the sales report', 'the brief goes in on stdin');
  assert.equal(p.args[0], 'run');
  assert.ok(p.args.includes('jarvis-agent:abc') && p.args.includes('--session-id'));
  assert.ok(!p.args.join(' ').includes('Write the sales report'), 'not on the command line');
  assert.deepEqual(got.find((m) => m.t === 'plan'), { t: 'plan', text: 'Reading the sales file' });
  assert.deepEqual(got.find((m) => m.t === 'tool'), { t: 'tool', name: 'write_file' });
  assert.deepEqual(got.find((m) => m.t === 'finish').result, { text: 'The report is in files/report.md.', files: ['files/report.md'] });
  assert.deepEqual(got.at(-1), { t: 'end', ok: true });
}
// A failed turn says why; Docker down says what to do and starts nothing; stopping removes the container.
{
  const child = containerRun({ agentId: 'ab12', dir: tmp('err'), text: 'x', sessionId: 's', host, docker: fakeDocker(running), proxy: { secret: 'k' }, spawn: fakeSpawn([{ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Credit balance is too low' }], { code: 1 }), finish: () => ({}) });
  const got = collect(child);
  await until(() => child.closed);
  assert.deepEqual(got.at(-1), { t: 'end', ok: false, error: 'Credit balance is too low' });

  const spawn = fakeSpawn([]);
  const down = containerRun({ agentId: 'ab12', dir: tmp('down'), text: 'x', sessionId: 's', host, docker: fakeDocker(() => ({ code: 1, stdout: '', stderr: 'daemon' })), proxy: { secret: 'k' }, spawn, finish: () => ({}) });
  const got2 = collect(down);
  await until(() => down.closed);
  assert.match(got2.at(-1).error, /Docker isn't running/);
  assert.equal(spawn.procs.length, 0, 'nothing started');

  const docker = fakeDocker(running), slow = fakeSpawn([{ type: 'assistant', message: { content: [{ type: 'text', text: 'Working' }] } }], { hold: true });
  const stop = containerRun({ agentId: 'ab12', dir: tmp('stop'), text: 'x', sessionId: 's', host, docker, proxy: { secret: 'k' }, spawn: slow, finish: () => ({}) });
  const got3 = collect(stop);
  await until(() => got3.some((m) => m.t === 'plan'));
  stop.kill('SIGTERM');
  const name = slow.procs[0].args[slow.procs[0].args.indexOf('--name') + 1];
  assert.ok(docker.calls.some((a) => a.join(' ') === `rm -f ${name}`), 'its container is removed, so nothing it started lives on');
  slow.procs[0].finish();
  await until(() => stop.closed);
  assert.deepEqual(got3.at(-1), { t: 'end', ok: false, error: 'Stopped' });
}
// Files made before the run aren't its result.
{
  const dir = tmp('since');
  fs.mkdirSync(path.join(dir, 'files', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'files', 'old.txt'), 'old');
  fs.utimesSync(path.join(dir, 'files', 'old.txt'), new Date(2020, 0, 1), new Date(2020, 0, 1));
  fs.writeFileSync(path.join(dir, 'files', 'sub', 'new.txt'), 'new');
  assert.deepEqual(madeSince(dir, Date.now() - 5000), ['files/sub/new.txt']);
  assert.deepEqual(madeSince(path.join(dir, 'missing'), 0), []);
}
console.log('container run tests: passed');
