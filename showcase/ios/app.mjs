// Jarvis on iOS: the one screen, a spoken conversation. Tap Talk once and just speak: when you go quiet your words go
// to your Claude Managed Agent (cloudchat.mjs, the same logic as the desktop's cloud agents), the answer is read aloud
// sentence by sentence while it is still being written, and then the phone listens again. Talking over Jarvis stops
// her. Speech and the Keychain are the native voice plugin; requests leave through Rust (native-fetch.mjs), which
// holds the API key.
//   idle → listening (Talk) → thinking (you went quiet) → speaking → listening → …; the button ends it.
// With a key for live voice saved (it comes in the setup code), Talk places a live call instead (live.mjs): speech
// to speech with the voice provider, who decides the turns. The agent conversation stays for what is typed.
import { checkCloud, cloudSettings, listNamed, makeClient, short } from '../tauri/sidecar/cloudcore.mjs';
import { attachmentKind, cloudChat } from '../tauri/sidecar/cloudchat.mjs';
import { personName, readLink } from '../tauri/sidecar/cloudlink.mjs';
import { listTalks, readTalk, talkTitle } from '../tauri/sidecar/cloudtalks.mjs';
import { GROK_CARD } from '../tauri/sidecar/livecards.mjs';
import { avatar } from './avatar.mjs';
import { liveCall } from './live.mjs';
import { speakable, speaker, wave, callClock, device, areaOf, SPEECH_LANGS } from './logic.mjs';
import { nativeFetch } from './native-fetch.mjs';

const { invoke, Channel } = window.__TAURI__.core;
const $ = (id) => document.getElementById(id);
const voice = (cmd, args = {}) => invoke(`plugin:voice|${cmd}`, args);
const clientOptions = { fetch: nativeFetch({ invoke, Channel }), dangerouslyAllowBrowser: true };
// The key stays in the Keychain: Rust replaces this stand-in on every request.
const KEY = 'keychain';
const FIELDS = ['agent', 'environment', 'vaults', 'cap', 'locale', 'name'];
const store = {
  get(name) { try { return localStorage.getItem(`jarvis.${name}`) ?? ''; } catch { return ''; } },
  set(name, value) { try { value ? localStorage.setItem(`jarvis.${name}`, value) : localStorage.removeItem(`jarvis.${name}`); } catch {} },
};

// The words for this device, where the page names it.
const DEVICE = device();
// What the agent is told when a conversation begins (a system message, see cloudchat.mjs).
const VOICE = `The user is talking to you by voice on their ${DEVICE}, and your reply is read aloud to them. Answer the way people speak: plain sentences, the answer first, a few sentences at most unless they ask for more. No Markdown, lists, tables, code blocks or web addresses unless they ask for them. Reply in the language they speak.`;
// What she is told at the start of a live call.
const CALL = `You are Jarvis, on a live voice call with the user on their ${DEVICE}: everything you say is heard out loud, the moment you say it, and they can cut in any time. Talk like on the phone: one to three short sentences, plain words, contractions. No markdown, lists, emoji, links or code: they would be read aloud. Reply in the language they are speaking and keep to it; only switch when they clearly do. You can search the web and X: do it for anything recent or that you are not sure of (news, weather, prices, scores, facts), say in a few words that you are looking it up, then give the answer, not the sources.`;
// Added when the user's agent is set up on this phone: the call can hand it work.
const CALL_AGENT = ' You can also hand work to the user\'s own agent with ask_agent: it knows them and can use their accounts and tools (mail, calendar, files, whatever they connected). Use it for anything about their own things or that needs doing for them, never for small talk or what a search answers. It can take a minute: first say in a few words that you are asking their agent, and when its answer comes back, tell it in your own short spoken words.';
const ASK_AGENT = {
  type: 'function', name: 'ask_agent',
  description: "Hand a question or a task to the user's own agent, which knows them and can use their connected accounts and tools. It may take a minute. Returns the agent's answer as text.",
  parameters: {
    type: 'object', required: ['request'],
    properties: { request: { type: 'string', description: "What to ask or do, whole and in the user's language: the agent has not heard the call, so include every detail it needs." } },
  },
};
const LABEL = { idle: 'Talk', listening: 'Done', thinking: 'Stop', speaking: 'Stop', connecting: 'End' };
const STATUS = { idle: 'Ready', listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking', connecting: 'Calling' };
let state = 'idle', chat = null, hasKey = false, hasVoiceKey = false, allowed = null, talking = false, asking = null;
// live: a spoken conversation is going on (Talk began it), so after each answer the phone listens again.
// running: the turn in flight. muted: that turn was stopped or talked over, and nothing more of it is shown or said.
let live = false, running = null, muted = false;
// Each thing sent, counted: a send that finds a newer one (or a Stop) after waiting leaves the screen to it.
let sends = 0;
const feed = speaker(), shown = new Map(); // what to say next of each message, and its line on the screen

function setState(next, status) {
  state = next;
  document.body.dataset.state = next;
  $('mic').textContent = call.on ? 'End' : LABEL[next];
  $('status').textContent = status ?? STATUS[next];
}
function line(kind, text) {
  $('hint')?.remove();
  const p = document.createElement('p');
  if (kind) p.className = kind;
  p.textContent = text;
  $('log').append(p);
  $('log').scrollTop = $('log').scrollHeight;
  return p;
}
const locale = () => store.get('locale') || navigator.language || null;
// Two switches in Settings, both on until turned off: replies are read aloud, and she can be talked over.
const aloud = () => store.get('speak') !== 'off', cutIn = () => store.get('barge') !== 'off';
// Who this phone is for, told to her and to the agent when a conversation begins: '' when the settings name nobody.
const person = () => personName(store.get('name')) || '';
const who = () => (person() ? ` The user's name is ${person()}.` : '');
const settings = () => cloudSettings(Object.fromEntries(FIELDS.map((f) => [f, store.get(f)])), hasKey ? KEY : '');

// ---------- the agent ----------
function onChat(m) {
  if (m.t === 'session') store.set('session', m.id);
  else if (handed) { if (m.t === 'text') { handed.push(m.text); line('', m.text); } else if (m.t === 'tool') line('tool', `Using ${m.name.replace(/_/g, ' ')}`); else if (m.t === 'ask') { asking = m.id; $('ask-text').textContent = m.question; $('ask').hidden = false; } else if (m.t === 'ask_cancel' && asking === m.id) closeAsk(); }
  else if (m.t === 'delta' || m.t === 'text') { if (!muted) answer(m); }
  else if (m.t === 'tool') { if (!muted) line('tool', `Using ${m.name.replace(/_/g, ' ')}`); }
  else if (m.t === 'ask') { asking = m.id; $('ask-text').textContent = m.question; $('ask').hidden = false; }
  else if (m.t === 'ask_cancel' && asking === m.id) closeAsk();
  else if (m.t === 'state' && m.state === 'connecting' && state === 'thinking') $('status').textContent = 'Connecting';
  else if (m.t === 'state' && m.state === 'thinking' && state === 'thinking') $('status').textContent = STATUS.thinking;
}
function closeAsk() { asking = null; $('ask').hidden = true; }
// In a call she hands the agent a task: its answer is kept for her to say (and written to History), never read
// aloud by the phone itself. One at a time: the agent has one conversation.
// calls counts the calls ended: a request still waiting its turn when its call ends is dropped, even if another
// call is on by then.
let handed = null, handing = Promise.resolve(), calls = 0;
function askAgent(request) {
  const mine = calls;
  const run = async () => {
    const s = settings();
    if (s.error) return { error: 'Their agent is not set up on this phone.' };
    if (!call.on || mine !== calls) return { error: 'The call is over.' };
    line('tool', `Asking your agent: ${request}`);
    $('status').textContent = 'Asking agent'; // until the call's next change of state says otherwise
    chat ??= cloudChat({ settings: s, clientOptions, session: store.get('session') || null, title: talkTitle(request, `Jarvis on ${DEVICE}`), system: VOICE + who(), on: onChat });
    const turn = chat, texts = handed = [];
    const result = await turn.say(request).catch((err) => ({ ok: false, error: String(err?.message ?? err) }));
    if (handed === texts) handed = null;
    closeAsk();
    if (!result.ok) {
      if (/session (is gone|ended|failed)|spend cap/i.test(result.error ?? '') && turn === chat) forget();
      return { error: result.error || 'The agent could not answer.' };
    }
    return texts.join('\n') || 'Done.';
  };
  return handing = handing.then(run, run);
}
// What the agent is saying: on the screen as it is written, and aloud a sentence at a time.
function answer(m) {
  const ready = m.t === 'delta' ? feed.delta(m.id, m.text) : feed.text(m.id, m.text);
  let p = shown.get(m.id);
  if (!p) shown.set(m.id, p = line('', ''));
  p.textContent = feed.shown(m.id);
  $('log').scrollTop = $('log').scrollHeight;
  for (const sentence of ready) say(sentence);
}
function say(text) {
  const words = aloud() ? speakable(text) : ''; // text only: it is on the page, and that is all
  if (!words) return;
  talking = true;
  if (state === 'thinking') setState('speaking');
  voice('speak', { text: words, locale: locale() }).catch(() => { talking = false; settle(); });
}
// The answer is over, in the session and aloud: listen again in a conversation, else rest.
function settle() {
  if (running || talking || state === 'listening' || state === 'idle') return;
  if (live) hear(); else setState('idle');
}

async function send(text, files = []) {
  text = String(text ?? '').trim();
  if (!text && !files.length) return;
  const s = settings();
  if (s.error) { addFiles(files); live = false; openSettings(`Before talking: ${s.error.replace(/ \(Settings[^)]*\)/, '')}.`); return setState('idle'); }
  const mine = ++sends;
  if (text) line('you', text);
  if (files.length) line('tool', `Sending ${files.map((f) => f.name).join(', ')}`);
  setState('thinking');
  if (running) await running.catch(() => {}); // the turn you talked over: let it finish stopping
  if (mine !== sends) return; // stopped meanwhile
  // A conversation that begins here is named by its first words, for the list of them.
  chat ??= cloudChat({ settings: s, clientOptions, session: store.get('session') || null, title: talkTitle(text, `Jarvis on ${DEVICE}`), system: VOICE + who(), on: onChat });
  muted = false; feed.reset(); shown.clear();
  if (live) overhear();
  const turn = chat, said = running = turn.say(text, { files }), result = await said;
  if (running === said) running = null;
  if (turn !== chat || mine !== sends) return; // a new conversation began meanwhile, or this turn was talked over or stopped
  closeAsk();
  if (!result.ok && result.error !== 'Stopped' && result.error !== 'Closed') {
    live = false; // something is wrong: don't go on listening as if it weren't
    line('error', result.error);
    if (/^Couldn't send /.test(result.error)) addFiles(files); // they never left: there to try again
    // The session can't go on (gone, ended, over its cap): the next thing said starts another.
    if (/session (is gone|ended|failed)|spend cap/i.test(result.error)) forget();
  }
  settle();
}
// ---------- pictures and documents for the agent: picked, pasted or dropped, they wait for the next message ----------
const MAX_FILE = 30 * 1024 * 1024; // a file crosses to Rust in one piece: more than this is too much to hold twice
let pending = [];
function showPending() {
  const box = $('pending');
  box.replaceChildren();
  for (const f of pending) {
    const chip = document.createElement('button');
    const pic = isPicture(f); // a picture opens, to mark an area of it (and to remove it there); anything else just leaves
    chip.type = 'button'; chip.className = pic ? 'chip pic' : 'chip'; chip.textContent = f.name; chip.title = pic ? `Open ${f.name}` : `Remove ${f.name}`;
    chip.onclick = pic ? () => openMark(f) : () => unpend(f);
    box.append(chip);
  }
  box.hidden = !pending.length;
  document.body.dataset.files = pending.length ? 'on' : ''; // with a file waiting there is something to send
}
const unpend = (f) => { pending = pending.filter((p) => p !== f); showPending(); };
/** What is waiting, taken to go with a message. */
function takePending() { const files = pending; pending = []; showPending(); return files; }
function addFiles(list) {
  for (const f of list ?? []) {
    if (f.size > MAX_FILE) line('error', `${f.name} is too large to send (30 MB at most).`);
    else pending.push(f);
  }
  showPending();
}
$('attach').addEventListener('click', () => $('files').click());
// Asked from Home (Ask about an area): the picture chosen next opens by itself, to be drawn on.
let areaNext = false;
$('files').addEventListener('change', () => {
  const picked = [...($('files').files ?? [])], open = areaNext;
  areaNext = false;
  addFiles(picked);
  $('files').value = '';
  const pic = open && picked.find((f) => pending.includes(f) && isPicture(f));
  if (pic) openMark(pic);
});
document.addEventListener?.('paste', (e) => { const files = [...(e.clipboardData?.files ?? [])]; if (files.length && !call.on) { e.preventDefault(); addFiles(files); } });
document.addEventListener?.('dragover', (e) => e.preventDefault());
document.addEventListener?.('drop', (e) => { e.preventDefault(); if (!call.on) addFiles(e.dataTransfer?.files); });

// ---------- asking about an area: a waiting picture opens over the page; a line drawn round part of it, with a finger
// or the Pencil, makes that part a second picture, which waits beside the first and is told to the agent as its area ----------
const SIDE = 2048; // the longest side, in pixels, of what is drawn on and of what is cut out
const isPicture = (f) => attachmentKind(f) === 'image' && !f.note;
let marking = null; // the picture that is open: { file, img, points (fractions of it), drawing }
function paintMark() {
  const c = $('mark-pic'), g = c.getContext('2d'), { img, points } = marking;
  g.drawImage(img, 0, 0, c.width, c.height);
  if (points.length < 2) return;
  g.lineWidth = Math.max(3, c.width / 160); g.lineJoin = g.lineCap = 'round'; g.strokeStyle = '#78ffe2';
  g.beginPath();
  points.forEach((p, i) => g[i ? 'lineTo' : 'moveTo'](p.x * c.width, p.y * c.height));
  g.stroke();
}
async function openMark(file) {
  const img = await createImageBitmap(file).catch(() => null);
  if (!img) return line('error', `Couldn't open ${file.name}.`);
  if (!pending.includes(file)) return void img.close?.(); // sent meanwhile
  marking = { file, img, points: [], drawing: false };
  const c = $('mark-pic'), k = Math.min(1, SIDE / Math.max(img.width, img.height));
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  $('mark-ask').disabled = true;
  $('mark').hidden = false;
  paintMark();
}
function closeMark() { marking?.img.close?.(); marking = null; $('mark').hidden = true; }
const spot = (e) => { const r = $('mark-pic').getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }; };
$('mark-pic').addEventListener('pointerdown', (e) => {
  if (!marking) return;
  e.preventDefault();
  $('mark-pic').setPointerCapture?.(e.pointerId);
  Object.assign(marking, { drawing: true, points: [spot(e)] }); // a new line takes the last one's place
  $('mark-ask').disabled = true;
  paintMark();
});
$('mark-pic').addEventListener('pointermove', (e) => { if (marking?.drawing) { marking.points.push(spot(e)); paintMark(); } });
const lift = (e) => {
  if (!marking?.drawing) return;
  marking.drawing = false; marking.points.push(spot(e));
  $('mark-ask').disabled = !areaOf(marking.points, marking.img);
  paintMark();
};
$('mark-pic').addEventListener('pointerup', lift);
$('mark-pic').addEventListener('pointercancel', lift);
$('mark-close').addEventListener('click', closeMark);
$('mark-remove').addEventListener('click', () => { const f = marking?.file; closeMark(); if (f) unpend(f); });
$('mark-ask').addEventListener('click', async () => {
  const m = marking, a = m && areaOf(m.points, m.img);
  if (!a) return;
  const c = document.createElement('canvas'), k = Math.min(1, SIDE / Math.max(a.w, a.h));
  c.width = Math.round(a.w * k); c.height = Math.round(a.h * k);
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); // a see-through picture gets paper behind it, not black
  g.drawImage(m.img, a.x, a.y, a.w, a.h, 0, 0, c.width, c.height);
  const cut = await new Promise((done) => c.toBlob(done, 'image/jpeg', 0.9));
  closeMark();
  if (!cut) return line('error', `Couldn't mark an area of ${m.file.name}.`);
  const at = pending.indexOf(m.file);
  if (at < 0) return;
  const area = new File([cut], `${m.file.name.replace(/\.[^.]+$/, '')} (area).jpg`, { type: 'image/jpeg' });
  area.note = `The area I marked in ${m.file.name}:`;
  pending.splice(at + 1, 0, area); // beside its picture, so the agent sees the whole and then the part
  showPending();
});

// Everything stops: her voice, the microphone, the turn. Talk begins again.
function halt() {
  live = false; muted = true; talking = false; sends++;
  voice('hush').catch(() => {});
  voice('stop_listening', { discard: true }).catch(() => {});
  chat?.stop();
  $('hearing').textContent = '';
  setState('idle');
}
// Let go of the conversation's connection. A turn under way ends with it, and send() no longer speaks for that
// turn (it sees another chat), so everything is stopped here.
function drop() {
  const busy = state !== 'idle';
  chat?.close();
  chat = null;
  closeAsk();
  if (busy) halt();
}
function forget() { drop(); store.set('session', ''); }

// ---------- a live call ----------
// What each of you is saying, a line per turn, rewritten as it grows.
const turnLine = { you: null, jarvis: null };
const call = liveCall({
  voice, card: GROK_CARD, language: store.get('locale') || null,
  // Read as the call is placed: the agent may have been set up since the page opened.
  instructions: () => CALL + who() + (settings().error ? '' : CALL_AGENT),
  tools: () => (settings().error ? [] : [ASK_AGENT]),
  onTool: ({ name, args }) => (name === 'ask_agent' ? askAgent(String(args.request ?? '')) : { error: 'No such tool.' }),
  on(m) {
    if (m.t === 'state') {
      if (m.state === 'idle') { calls++; turnLine.you = turnLine.jarvis = null; if (handed) { handed = null; chat?.stop(); closeAsk(); } }
      // In a call the words are out of sight (History shows them); once it ends they are the screen again.
      document.body.dataset.call = call.on ? 'on' : '';
      $('history').hidden = !call.on;
      if (!call.on) showHistory(false);
      // The clock counts from when she can hear you, not from the ringing.
      if (!call.on) answered = 0;
      else if (!answered && m.state !== 'connecting') {
        answered = clock();
        // Whether she can reach your agent in this call: said once, in History.
        line('tool', settings().error ? 'Your agent is not set up on this phone: scan the code again to add it' : `Your agent is on the call${person() ? `, as ${person()}` : ''}`);
      }
      if (call.on !== !!drawing) animate(call.on);
      setState(m.state);
      // She is on the screen for as long as the call is, doing what it does.
      face?.show(call.on); face?.state(m.state);
    }
    else if (m.t === 'error') line('error', m.message);
    else if (m.t === 'note') line('tool', m.text);
    else if (m.t === 'level') { voiceWave.push(m.v, clock()); face?.voice(m.v); }
    else if (m.t === 'caption') {
      const p = turnLine[m.who] ??= line(m.who === 'you' ? 'you' : '', '');
      p.textContent = m.text;
      $('log').scrollTop = $('log').scrollHeight;
      if (m.done) turnLine[m.who] = null;
    }
  },
});
// Her voice in the message bar, in the same dots as the page's lettering: a row of dots through the middle, dim
// while she is quiet, and columns of dots that rise and fall from it with what she says. Each sound starts at the
// centre and travels to both sides, like a ripple (logic.mjs wave() keeps the marks and how far each has gone).
// Drawn every frame while a call is on.
const voiceWave = wave();
const DOT = { cell: 5, size: 3, rows: 4 }; // rows: how many dots a column may rise above the middle, and fall below
let drawing = 0, answered = 0, face = null, drawn = 0;
const clock = () => (globalThis.performance?.now?.() ?? Date.now());
function draw() {
  const canvas = $('eq'), ctx = canvas.getContext?.('2d');
  if (!ctx) return;
  const ratio = globalThis.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) { canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio); }
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = getComputedStyle(document.body).getPropertyValue('--accent').trim() || '#78ffe2';
  const { cell, size, rows } = DOT;
  const mid = w / 2, marks = voiceWave.marks(clock(), mid).map((m) => ({ out: mid - m.x, h: m.h }));
  const columns = Math.floor((mid - size / 2) / cell); // either side of the middle one
  const dot = (column, row, alpha) => {
    ctx.globalAlpha = alpha;
    ctx.fillRect(Math.round(mid + column * cell - size / 2), Math.round(h / 2 + row * cell - size / 2), size, size);
  };
  for (let c = -columns; c <= columns; c++) {
    // How tall this column stands: the loudest sound passing it, lower the further from the centre.
    const d = Math.abs(c) * cell;
    let loud = 0;
    for (const m of marks) { const off = (d - m.out) / 6; loud = Math.max(loud, m.h * Math.exp(-off * off)); }
    const tall = Math.round(loud * (1 - 0.5 * d / mid) * rows);
    dot(c, 0, tall ? 1 : 0.4);
    for (let r = 1; r <= tall; r++) { const a = r === tall ? 0.55 : 1; dot(c, -r, a); dot(c, r, a); }
  }
  ctx.globalAlpha = 1;
}
function tick() {
  const text = answered ? callClock(clock() - answered) : '';
  if ($('clock').textContent !== text) $('clock').textContent = text;
}
function animate(on) {
  globalThis.cancelAnimationFrame?.(drawing);
  drawing = 0;
  if (!on) { voiceWave.reset(); tick(); return draw(); }
  face ??= avatar($('avatar'));
  drawn = clock();
  const frame = () => {
    const now = clock();
    draw(); tick(); face?.step(Math.min(1 / 30, (now - drawn) / 1000)); drawn = now;
    drawing = globalThis.requestAnimationFrame?.(frame) ?? 0;
  };
  frame();
}
function showHistory(yes) {
  document.body.dataset.history = yes ? 'on' : '';
  $('history').textContent = yes ? 'Hide history' : 'History';
  if (yes) $('log').scrollTop = $('log').scrollHeight;
}
$('history').addEventListener('click', () => showHistory(document.body.dataset.history !== 'on'));
async function placeCall() {
  allowed ??= await voice('authorize').catch(() => null);
  if (!allowed?.mic) {
    allowed = null;
    return line('error', 'Jarvis needs the microphone. Turn it on in the ' + DEVICE + '\'s Settings, under Jarvis.');
  }
  await call.start();
}

// ---------- the voice ----------
function onVoice(m) {
  if (m.t === 'live') return call.feed(m);
  if (m.t === 'partial') $('hearing').textContent = m.text;
  else if (m.t === 'barge') { // you talked over her: she's quiet already, and this turn is over
    muted = true; talking = false;
    chat?.stop();
    setState('listening');
  } else if (m.t === 'final') {
    $('hearing').textContent = '';
    const text = m.text.trim();
    if (state === 'listening') {
      if (text) send(text, takePending()); // what was waiting goes with what was said
      else { const was = live; live = false; setState('idle', was ? 'Tap Talk to go on' : "I didn't hear anything"); }
    } else if (live && state !== 'idle') overhear(); // the recording under her voice ran out: keep an ear open
  } else if (m.t === 'spoken') { talking = false; settle(); }
  else if (m.t === 'error') { line('error', m.message); if (state === 'listening') { live = false; setState('idle'); } }
}

// Your turn to talk: the recording ends by itself when you go quiet.
async function hear() {
  allowed ??= await voice('authorize').catch(() => null);
  if (!allowed?.mic || !allowed?.speech) {
    allowed = null; live = false; setState('idle');
    return line('error', 'Jarvis needs the microphone and speech recognition. Turn them on in the ' + DEVICE + '\'s Settings, under Jarvis, or type instead.');
  }
  try {
    await voice('listen', { locale: locale(), auto: true });
    // Stop was tapped while the phone was starting to listen: nothing must be left recording, or showing that it is.
    if (!live) return void voice('stop_listening', { discard: true }).catch(() => {});
    setState('listening');
  }
  catch (e) { live = false; line('error', String(e?.message ?? e)); setState('idle'); }
}
// While Jarvis thinks and talks, the phone listens for you talking over her.
const overhear = () => { if (cutIn()) voice('listen', { locale: locale(), auto: true, barge: true }).catch(() => {}); };

$('mic').addEventListener('click', talk);
function talk() {
  if (call.on) return call.stop();
  // With a file waiting, Talk hears the question about it: a call has nowhere to put a file.
  if (state === 'idle' && hasVoiceKey && !pending.length) return void placeCall();
  if (state === 'idle') { live = true; hear(); }
  // Done talking, without waiting for the pause to be noticed. With nothing said, the conversation ends.
  else if (state === 'listening') { $('status').textContent = 'Sending'; voice('stop_listening').catch(() => halt()); }
  else halt();
}
$('type').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('typed').value;
  $('typed').value = '';
  $('typed').blur();
  // In a call, what you type is handed to her as a line to answer.
  if (call.on) { if (text.trim()) { line('you', text.trim()); call.note(text.trim()); } }
  else if (state === 'idle') send(text, takePending());
});
$('ask-yes').addEventListener('click', () => { if (asking) chat?.answer(asking, true); closeAsk(); });
$('ask-no').addEventListener('click', () => { if (asking) chat?.answer(asking, false); closeAsk(); });

// ---------- conversations: the agent's sessions, wherever they began (this device, another, a cloud agent sent from the
// desktop). One opens with what was said in it, and the next thing said goes there ----------
let talksAsked = 0;
const when = (at) => { const d = new Date(at); return Number.isNaN(+d) ? '' : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }); };
function talkRow(t, here, open) {
  const row = document.createElement('button');
  row.type = 'button'; row.className = t.id === here ? 'talk here' : 'talk'; row.textContent = t.title || 'Untitled';
  row.dataset.when = [t.working ? 'Working' : '', when(t.at)].filter(Boolean).join(' · ');
  row.onclick = open;
  return row;
}
async function openTalks() {
  const s = settings();
  if (s.error) return openSettings(`Before that: ${s.error.replace(/ \(Settings[^)]*\)/, '')}.`);
  const mine = ++talksAsked, list = $('talks-list'), note = $('talks-note');
  list.replaceChildren();
  note.textContent = 'Loading…';
  $('talks').hidden = false;
  try {
    const client = await makeClient(s.apiKey, { ...clientOptions, maxRetries: 1 });
    const talks = await listTalks(client, { agent: s.agent, vaults: s.vaults });
    if (mine !== talksAsked) return; // closed, or asked again
    note.textContent = talks.length ? '' : 'No conversations yet.';
    const here = store.get('session');
    for (const t of talks) list.append(talkRow(t, here, () => openTalk(client, t.id, mine)));
  } catch (e) { if (mine === talksAsked) note.textContent = `Couldn't load your conversations: ${short(e?.message ?? e, 120)}`; }
}
// note: where it says how the opening goes (the list it was chosen from).
async function openTalk(client, id, mine, note = $('talks-note')) {
  note.textContent = 'Opening…';
  let said;
  try { said = await readTalk(client, id); }
  catch (e) { if (mine === talksAsked) note.textContent = `Couldn't open it: ${short(e?.message ?? e, 120)}`; return; }
  if (mine !== talksAsked) return;
  closeTalks();
  $('settings').hidden = true;
  drop();
  store.set('session', id);
  $('log').replaceChildren();
  for (const l of said) line(l.who === 'you' ? 'you' : '', l.text);
}
function closeTalks() { talksAsked++; $('talks').hidden = true; }
$('open-talks').addEventListener('click', openTalks);
$('talks-close').addEventListener('click', closeTalks);
$('talks-new').addEventListener('click', () => { closeTalks(); forget(); $('log').replaceChildren(); });

// ---------- settings ----------
function result(text, kind = '') { $('s-result').textContent = text; $('s-result').className = `result ${kind}`.trim(); }
// The language is chosen from a list; one saved before there was a list (typed by hand) stays in it, to keep.
const langs = new Set();
function addLang(id, name) {
  if (langs.has(id)) return;
  langs.add(id);
  const o = document.createElement('option');
  o.value = id; o.textContent = name;
  $('s-locale').append(o);
}
addLang('', "This device's language");
for (const [id, name] of SPEECH_LANGS) addLang(id, name);
// The two switches are this device's own and need no check: each is kept the moment it is flipped.
$('s-speak').addEventListener('change', () => store.set('speak', $('s-speak').checked ? '' : 'off'));
$('s-barge').addEventListener('change', () => store.set('barge', $('s-barge').checked ? '' : 'off'));
// ---------- the panel: on an iPad, Settings is the computer's panel, opened from its icon: a sidebar of pages (ios.css
// lays it out, from the same width asked here). Home first: who she is connected to and how she talks, each card
// opening its page; what the computer's Home offers that there is here; and the latest conversations ----------
const wideQuery = globalThis.matchMedia?.('(min-width: 900px)');
const wide = () => wideQuery?.matches === true;
const RECENT = 5;
const shutPanel = () => { $('settings').hidden = true; };
async function drawHome() {
  const s = settings(), mine = ++talksAsked, list = $('home-recent'), note = $('home-note');
  $('card-agent-value').textContent = s.error ? 'Not connected' : store.get('agentName') || 'Connected';
  $('card-agent-sub').textContent = s.error ? 'Connect on the Model page' : 'Claude Managed Agents';
  $('card-voice-value').textContent = hasVoiceKey ? `Live · ${GROK_CARD.label}` : aloud() ? 'Spoken replies' : 'Text replies';
  $('card-voice-sub').textContent = hasVoiceKey ? 'Live call' : 'Classic';
  $('card-warn').hidden = !s.error;
  list.replaceChildren();
  if (s.error) { note.textContent = 'Nothing yet…'; return; }
  note.textContent = 'Loading…';
  try {
    const client = await makeClient(s.apiKey, { ...clientOptions, maxRetries: 1 });
    const talks = (await listTalks(client, { agent: s.agent, vaults: s.vaults })).slice(0, RECENT);
    if (mine !== talksAsked) return; // closed, another page, or asked again
    note.textContent = talks.length ? '' : 'Nothing yet…';
    const here = store.get('session');
    for (const t of talks) list.append(talkRow(t, here, () => openTalk(client, t.id, mine, note)));
  } catch (e) { if (mine === talksAsked) note.textContent = `Couldn't load your conversations: ${short(e?.message ?? e, 120)}`; }
}
function showPage(name) {
  $('settings').dataset.page = name;
  if (name === 'home') drawHome(); else talksAsked++; // Home's list is no longer wanted
}
for (const name of ['home', 'model', 'speaking', 'listening']) $(`go-${name}`).addEventListener('click', () => showPage(name));
$('card-agent').addEventListener('click', () => showPage('model'));
$('card-voice').addEventListener('click', () => showPage('speaking'));
$('card-warn-act').addEventListener('click', () => showPage('model'));
$('home-talk').addEventListener('click', () => { shutPanel(); talk(); });
$('home-talks').addEventListener('click', () => { shutPanel(); openTalks(); });
$('home-area').addEventListener('click', () => { shutPanel(); areaNext = true; $('files').click(); });
$('home-new').addEventListener('click', () => { shutPanel(); forget(); $('log').replaceChildren(); });
// A tap beside the panel closes it.
$('settings').addEventListener('click', (e) => { if (e?.target === $('settings')) shutPanel(); });
function openSettings(note = '') {
  addLang(store.get('locale'), store.get('locale'));
  $('s-speak').checked = aloud(); $('s-barge').checked = cutIn();
  for (const f of FIELDS) $(`s-${f}`).value = store.get(f);
  $('s-key').value = '';
  $('s-key').placeholder = hasKey ? 'Saved (type a new one to replace it)' : 'sk-ant-…';
  result(note, note ? 'bad' : '');
  $('settings').hidden = false;
  // Something to set up, or to put right: straight to where that is done.
  if (wide()) showPage(note || settings().error ? 'model' : 'home');
}
$('open-settings').addEventListener('click', () => openSettings());
$('open-panel').addEventListener('click', () => openSettings());
$('close-settings').addEventListener('click', () => { talksAsked++; shutPanel(); });
$('s-new').addEventListener('click', () => {
  forget();
  $('log').replaceChildren();
  result('The next thing you say starts a new conversation.', 'good');
});
// Save what the form holds (and a new key, when one was typed or read from a setup code), then check it with Anthropic.
async function apply(next, key = '', voiceKey = '') {
  $('s-save').disabled = true;
  try {
    call.stop();
    const s = cloudSettings(next, key || hasKey ? KEY : '');
    if (personName(next.name) === null) return result('That name can\'t be used: letters only, up to four words.', 'bad');
    next = { ...next, name: personName(next.name) };
    if (s.error) return result(`${s.error.replace(/ \(Settings[^)]*\)/, '')}.`.replace(/^./, (c) => c.toUpperCase()), 'bad');
    result('Checking…');
    if (key) { await voice('secret_set', { name: 'anthropic', value: key }); hasKey = true; $('s-key').value = ''; }
    // The key for live voice comes only in a setup code: nobody types it here.
    if (voiceKey) { await voice('secret_set', { name: 'xai', value: voiceKey }); hasVoiceKey = true; }
    // Another agent or environment is another conversation; so are other vaults (a session keeps the ones it started
    // with) and another person (the agent was told who it is talking to).
    if (['agent', 'environment', 'vaults', 'name'].some((f) => next[f] !== store.get(f))) forget();
    else drop();
    for (const f of FIELDS) store.set(f, next[f]);
    const check = await checkCloud(s, { client: await makeClient(KEY, clientOptions) });
    result(check.ok ? `Saved. Connected to ${check.name}.` : check.error, check.ok ? 'good' : 'bad');
    store.set('agentName', check.ok ? check.name : ''); // for Home's card
    // Settings that work are done with: back to the conversation, which says who it's with.
    if (check.ok) { $('settings').hidden = true; line('tool', `Connected to ${check.name}.${hasVoiceKey ? ` Talk calls ${GROK_CARD.label}.` : ''}`); }
  } catch (err) { result(String(err?.message ?? err), 'bad'); } finally { $('s-save').disabled = false; }
}
// Choosing the agent or the environment by name, for whoever sets this up without a computer: the workspace's own, asked
// for with the key in the Keychain (one just typed is kept first: the page has no other way to use it). The id goes
// into its field; nothing is saved until Save.
async function pick(field, kind) {
  const list = $('s-pick');
  list.replaceChildren();
  try {
    const key = $('s-key').value.trim();
    if (key) { await voice('secret_set', { name: 'anthropic', value: key }); hasKey = true; $('s-key').value = ''; }
    if (!hasKey) return result('Type your Anthropic API key first.', 'bad');
    result('Loading…');
    const found = await listNamed(await makeClient(KEY, { ...clientOptions, maxRetries: 1 }), kind);
    result(found.length ? `Choose one of your ${kind}.` : `There are no ${kind} in this workspace yet. Make one in the Claude Console.`, found.length ? '' : 'bad');
    for (const x of found) {
      const row = document.createElement('button');
      row.type = 'button'; row.className = 'talk'; row.textContent = `${x.name} · ${x.id}`;
      row.onclick = () => { $(`s-${field}`).value = x.id; list.replaceChildren(); result(''); };
      list.append(row);
    }
  } catch (err) { result(`Couldn't list your ${kind}: ${short(err?.message ?? err, 120)}`, 'bad'); }
}
$('s-pick-agent').addEventListener('click', () => pick('agent', 'agents'));
$('s-pick-environment').addEventListener('click', () => pick('environment', 'environments'));
$('settings-form').addEventListener('submit', (e) => {
  e.preventDefault();
  return apply(Object.fromEntries(FIELDS.map((f) => [f, $(`s-${f}`).value.trim()])), $('s-key').value.trim());
});
// The quick way: the setup code your computer shows (Settings → Model → Cloud & Docker → Connect an iPhone), scanned
// with the camera or pasted. It fills the form and saves it; the language stays as it is. The name is the code's
// too: one made for nobody in particular clears it.
async function useCode(text) {
  const link = readLink(text);
  if (!link.ok) return result(link.error, 'bad');
  const next = { agent: link.agent, environment: link.environment, vaults: link.vaults, cap: link.cap, locale: $('s-locale').value.trim(), name: link.name };
  for (const f of FIELDS) $(`s-${f}`).value = next[f];
  await apply(next, link.key, link.xai);
}
$('s-scan').addEventListener('click', async () => {
  try {
    const { text } = await voice('scan');
    if (text) await useCode(text); // nothing: the camera was closed without a code
  } catch (err) { result(String(err?.message ?? err), 'bad'); }
});
$('s-paste').addEventListener('click', async () => {
  const text = $('s-code').value;
  $('s-code').value = '';
  if (text.trim()) await useCode(text);
});

// ---------- start ----------
(async () => {
  const channel = new Channel();
  channel.onmessage = onVoice;
  await voice('watch', { channel }).catch((e) => line('error', String(e?.message ?? e)));
  hasKey = await voice('secret_has', { name: 'anthropic' }).catch(() => false);
  hasVoiceKey = await voice('secret_has', { name: 'xai' }).catch(() => false);
  if (settings().error) openSettings();
})();
