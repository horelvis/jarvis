// Container agents: a background agent whose turns run Claude Code, with its own tools, inside a Docker container that
// sees only the agent's folder. Its only way out is the gate (box/container/gate.mjs): the model through the sidecar's
// proxy (modelproxy.mjs, which adds the real token) and the public web. Adapted from personal-bots
// (server/src/agent/cli/sandbox.ts and claude.ts, MIT, see THIRD_PARTY_NOTICES.md).
//
// containerRun() returns an object shaped like the child process agentrun.mjs runs in (send, kill, connected, 'message'
// and 'close' events), so agents.mjs drives it with the same code as every other agent:
//   out: 'beat', 'tick', { t: 'tool', name }, { t: 'plan', text }, { t: 'finish', result }, { t: 'end', ok, error }
//   kill() removes the container, so nothing it started lives on.
import { spawn as nodeSpawn } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { SANDBOX, agentNetwork, agentNetworkCreateArgs, containerPlan, gateRunArgs, turnName } from './containerplan.mjs';
import { placeholderToken } from './modelproxy.mjs';

// Next to this file in development (sidecar/box/container) and in the app (dist/box/container, bundle.sh).
export const IMAGE_DIR = fileURLToPath(new URL('./box/container/', import.meta.url));
const BEAT_MS = 15_000, last = (s) => String(s ?? '').trim().split('\n').pop()?.slice(0, 300) ?? '';
const short = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

// Claude Code's tools, shown with the glyphs Jarvis's own use (agents.mjs GLYPH).
const TOOL_NAMES = { Bash: 'run_command', Write: 'write_file', Edit: 'write_file', Read: 'read_file', Glob: 'list_files', Grep: 'search_files', WebSearch: 'web_search', WebFetch: 'web_fetch' };

/** Runs the docker client: → { code, stdout, stderr }. A missing client is code 127. */
export function dockerCli(bin = process.env.JARVIS_DOCKER || 'docker', spawn = nodeSpawn) {
  return (args, { timeoutMs = 60_000, input = null } = {}) => new Promise((resolve) => {
    let out = '', err = '', done = false;
    const finish = (code) => { if (!done) { done = true; clearTimeout(timer); resolve({ code, stdout: out, stderr: err }); } };
    const child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'], env: dockerEnv() });
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} finish(124); }, timeoutMs);
    child.stdout?.on('data', (c) => { out += c; });
    child.stderr?.on('data', (c) => { err = (err + c).slice(-4000); });
    child.on('error', (e) => { err = String(e.message); finish(e.code === 'ENOENT' ? 127 : 1); });
    child.on('close', (code) => finish(code ?? 1));
    child.stdin?.on('error', () => {});
    child.stdin?.end(input ?? undefined);
  });
}
// The docker client needs only to find its daemon (and Colima's or Docker Desktop's tools on PATH): nothing else of
// Jarvis's environment.
export function dockerEnv(from = process.env) {
  const env = {};
  for (const k of ['PATH', 'HOME', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_CERT_PATH', 'DOCKER_TLS_VERIFY']) if (from[k]) env[k] = from[k];
  // An app opened from the Dock has a short PATH: add where Homebrew, Docker Desktop and Colima put the client.
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', `${from.HOME ?? ''}/.docker/bin`].filter(Boolean);
  env.PATH = [...new Set([...(env.PATH ?? '').split(path.delimiter).filter(Boolean), ...extra])].join(path.delimiter);
  return env;
}

/** Why Docker can't be used, in words the user can act on; null when it's there and running. */
export async function dockerProblem(docker) {
  const r = await docker(['version', '--format', '{{.Server.Version}}'], { timeoutMs: 15_000 });
  if (r.code === 0 && r.stdout.trim()) return null;
  if (r.code === 127) return "Docker isn't installed on this Mac. Install Colima (`brew install colima docker`, then `colima start`) or Docker Desktop, then ask again.";
  return "Docker isn't running. Start Colima (`colima start`) or Docker Desktop, then ask again.";
}

/** The image is named after its sources, so editing them builds a new one (and replaces the gate). */
export function imageTag(dir = IMAGE_DIR) {
  const h = crypto.createHash('sha256');
  for (const f of ['Dockerfile', 'gate.mjs']) h.update(`${f}\0`).update(fs.readFileSync(path.join(dir, f)));
  return `jarvis-agent:${h.digest('hex').slice(0, 12)}`;
}

/**
 * The shared parts (image, egress network, gate) and each agent's network, made on first use and checked again.
 * → { ensureFor(agentId, onStep) → image tag, removeStale() }
 */
export function createContainerHost({ docker, proxyPort, internet = true, imageDir = IMAGE_DIR, log = () => {} }) {
  let building = null, ready = null, checking = null;
  async function ensureImage(onStep) {
    const tag = imageTag(imageDir);
    building ??= (async () => {
      if ((await docker(['image', 'inspect', tag])).code === 0) return tag;
      onStep?.("Building the agents' container (the first time takes a few minutes)");
      log('container_build', { tag });
      const built = await docker(['build', '-t', tag, imageDir], { timeoutMs: 20 * 60_000 });
      if (built.code !== 0) throw new Error(`Couldn't build the agents' container: ${last(built.stderr)}`);
      return tag;
    })().finally(() => { building = null; });
    return building;
  }
  async function ensureNetwork(name) {
    if ((await docker(['network', 'inspect', name])).code === 0) return;
    const made = await docker(['network', 'create', '--label', 'jarvis.agent=1', name]);
    if (made.code !== 0 && !/already exists/i.test(made.stderr)) throw new Error(`Couldn't create network ${name}: ${last(made.stderr)}`);
  }
  // The gate is replaced when its settings change (the proxy's port changes with each start of Jarvis).
  async function ensureGate(tag) {
    const args = gateRunArgs({ image: tag, proxyPort, internet });
    const spec = crypto.createHash('sha256').update(args.join('\0')).digest('hex').slice(0, 12);
    const info = await docker(['inspect', '-f', '{{.State.Running}} {{index .Config.Labels "jarvis.spec"}}', SANDBOX.gate]);
    const [running, had] = info.code === 0 ? info.stdout.trim().split(' ') : [];
    if (info.code === 0 && had !== spec) await docker(['rm', '-f', SANDBOX.gate]);
    if (info.code !== 0 || had !== spec) {
      const run = await docker(['run', '-d', '--name', SANDBOX.gate, '--label', `jarvis.spec=${spec}`, '--label', 'jarvis.agent=1', ...args]);
      if (run.code !== 0) throw new Error(`Couldn't start the agents' gate: ${last(run.stderr)}`);
    } else if (running !== 'true') {
      const started = await docker(['start', SANDBOX.gate]);
      if (started.code !== 0) throw new Error(`Couldn't start the agents' gate: ${last(started.stderr)}`);
    }
  }
  async function shared(onStep) {
    if (ready && Date.now() - ready.at <= 30_000 && ready.tag === imageTag(imageDir)) return ready.tag;
    checking ??= (async () => {
      const tag = await ensureImage(onStep);
      await ensureNetwork(SANDBOX.egress);
      await ensureGate(tag);
      ready = { at: Date.now(), tag };
      return tag;
    })().finally(() => { checking = null; });
    return checking;
  }
  async function joinGate(agentId) {
    const net = agentNetwork(agentId);
    if ((await docker(['network', 'inspect', net])).code !== 0) {
      const made = await docker(agentNetworkCreateArgs(agentId));
      if (made.code !== 0 && !/already exists/i.test(made.stderr)) throw new Error(`Couldn't create network ${net}: ${last(made.stderr)}`);
    }
    const joined = await docker(['network', 'connect', '--alias', SANDBOX.gateAlias, net, SANDBOX.gate]);
    if (joined.code !== 0 && !/already exists|already attached|endpoint with name/i.test(joined.stderr)) throw new Error(`Couldn't connect the agents' gate to ${net}: ${last(joined.stderr)}`);
  }
  return {
    async ensureFor(agentId, onStep) { const tag = await shared(onStep); await joinGate(agentId); return tag; },
    // Turns still there from an earlier run of Jarvis (it closed while they worked): theirs are gone, so are they.
    async removeStale() {
      const list = await docker(['ps', '-aq', '--filter', 'label=jarvis.agent.turn']);
      const ids = list.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
      if (ids.length) await docker(['rm', '-f', ...ids]);
    },
  };
}

/** Claude Code's stream-json lines → what the run cares about. */
export function parseLine(line) {
  if (!line || typeof line !== 'object' || line.parent_tool_use_id) return [];
  // Claude Code has made its session file by now (before the model answers): a later turn must resume it.
  if (line.type === 'system' && line.subtype === 'init') return [{ type: 'init' }];
  if (line.type === 'assistant') {
    const out = [];
    for (const b of Array.isArray(line.message?.content) ? line.message.content : []) {
      if (b?.type === 'text' && typeof b.text === 'string' && b.text.trim()) out.push({ type: 'text', text: b.text });
      else if (b?.type === 'tool_use') out.push({ type: 'tool', name: String(b.name ?? '') });
    }
    return out;
  }
  if (line.type === 'result') {
    if (!line.is_error && line.subtype === 'success') return [{ type: 'done', text: typeof line.result === 'string' ? line.result : '' }];
    const said = typeof line.result === 'string' && line.result.trim() ? line.result.trim() : String(line.subtype ?? 'the run failed').replace(/_/g, ' ');
    return [{ type: 'error', message: said.slice(0, 300) }];
  }
  return [];
}

/** Files under files/ changed since the run started, as paths from the agent's folder (at most 20). */
export function madeSince(dir, since) {
  const out = [], walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (out.length >= 20) return;
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) { if (!e.name.startsWith('.')) walk(r); continue; }
      if (e.isFile() && fs.statSync(path.join(dir, r)).mtimeMs >= since - 1000) out.push(r);
    }
  };
  try { walk('files'); } catch {}
  return out;
}

/**
 * One turn. opts: agentId, dir, text (the brief), sessionId, resume, model, userName, host (createContainerHost),
 * docker, proxy: { secret } (the placeholder's key), finish(text, files) → result, spawn (for tests), log.
 */
export function containerRun(opts) {
  const { agentId, dir, text, sessionId, resume = false, model = null, userName, host, docker, proxy, finish, log = () => {} } = opts;
  const spawn = opts.spawn ?? nodeSpawn;
  const child = new EventEmitter();
  const name = turnName(agentId), started = Date.now();
  let closed = false, proc = null, stopping = false, result = null, error = null;
  const emit = (m) => { if (!closed) child.emit('message', m); };
  const beat = setInterval(() => emit({ t: 'beat' }), BEAT_MS); beat.unref?.();
  const close = () => { if (closed) return; closed = true; child.connected = false; clearInterval(beat); setImmediate(() => child.emit('close', 0, null)); };
  const end = (ok, err) => { emit(ok ? { t: 'end', ok: true } : { t: 'end', ok: false, error: err }); close(); };
  child.connected = true;
  child.send = () => {}; // a turn takes its brief on stdin; more words make a new turn (agents.mjs continues it)
  child.kill = (signal = 'SIGTERM') => {
    if (closed) return true;
    stopping = true;
    docker(['rm', '-f', name]).catch(() => {});
    if (signal === 'SIGKILL' || !proc) end(false, 'Stopped');
    return true;
  };

  (async () => {
    try {
      const problem = await dockerProblem(docker);
      if (problem) return end(false, problem);
      for (const sub of ['files', 'work', 'inputs', '.claude']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
      const image = await host.ensureFor(agentId, (step) => emit({ t: 'plan', text: short(step, 60) }));
      if (stopping) return end(false, 'Stopped');
      const plan = containerPlan({
        agentId, dir, image, name, prompt: text, sessionId, resume, model, userName,
        uid: process.getuid?.() ?? SANDBOX.uid, gid: process.getgid?.() ?? SANDBOX.uid,
        modelToken: placeholderToken(proxy.secret, agentId),
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      });
      proc = spawn(opts.dockerBin ?? (process.env.JARVIS_DOCKER || 'docker'), plan.args, { stdio: ['pipe', 'pipe', 'pipe'], env: dockerEnv() });
      let stderr = '';
      proc.stderr?.on('data', (c) => { stderr = (stderr + c).slice(-2000); });
      proc.stdin?.on('error', () => {});
      proc.stdin?.end(plan.stdin);
      const exited = new Promise((r) => { proc.on('error', (e) => r({ code: null, e })); proc.on('close', (code) => r({ code })); });
      for await (const raw of readline.createInterface({ input: proc.stdout })) {
        let line; try { line = JSON.parse(raw); } catch { continue; }
        for (const ev of parseLine(line)) {
          if (ev.type === 'text') emit({ t: 'plan', text: short(ev.text.split('\n').find((l) => l.trim()) ?? ev.text, 60) });
          else if (ev.type === 'tool') emit({ t: 'tool', name: TOOL_NAMES[ev.name] ?? ev.name });
          else if (ev.type === 'done') result = ev.text;
          else if (ev.type === 'error') error = ev.message;
          emit({ t: 'tick' });
        }
      }
      const { code, e } = await exited;
      if (stopping) return end(false, 'Stopped');
      if (e) return end(false, `Couldn't start Docker: ${short(e.message, 100)}`);
      if (result != null) {
        emit({ t: 'finish', result: finish(result, madeSince(dir, started)) });
        return end(true);
      }
      log('container_turn', { id: agentId, code, stderr: last(stderr) });
      end(false, error ?? (last(stderr) || `The container stopped without an answer (exit code ${code}).`));
    } catch (e) {
      end(false, short(e?.message ?? e, 200));
    }
  })();
  return child;
}
