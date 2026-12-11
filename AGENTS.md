# AGENTS.md

Jarvis (based on Roamies): a Tauri 2 desktop app (Rust shell in `showcase/tauri/src-tauri`), a Node sidecar that runs the
agent (`showcase/tauri/sidecar`), shared browser JS in `showcase/jarvis`, macOS Swift helpers built by
`src-tauri/build.rs`, and two Windows helpers built by `build.sh` for Windows targets: voice
(`src-tauri/voice-win`, Rust + Parakeet; `--transcribe <wav>` and `--test-audio <wav>` test speech without a
Windows PC, see the top of its `main.rs`) and hands (`src-tauri/hands-win`, the twin of `hands/main.swift`: same
commands and JSON, over Win32, UI Automation and Windows OCR). Only hands-win's `logic.rs` builds off Windows, so
`cargo test` there runs its checks anywhere; `jarvis-hands --smoke` drives Notepad on a real Windows desktop (CI).
From a Mac, `cargo xwin check --target x86_64-pc-windows-msvc` type-checks the Windows code with the real SDK.

Linux (beta) uses the same voice helper (`voice-win` builds for Linux too: ALSA mic, talk keys over X11, and a
`toggle` command for `jarvis --talk` on Wayland) and no hands helper. Its shell code is `src-tauri/src/linux.rs`:
every window is an X11 window (`GDK_BACKEND=x11` on Wayland, through XWayland), the overlay lets clicks through by
region (the page reports its click areas, `host.js` → `set_hit_rects`) instead of following the cursor, and
screenshots, copying, Open at Login and AppImage-only updates live there. Debug aids: `JARVIS_TRACE=1` prints the
overlay's click areas, and in debug builds `JARVIS_TEST_AUDIO=<wav>` stands in for the microphone.

iOS (first version) is its own small app, not the desktop shell: `showcase/tauri/ios`. One page (`showcase/ios`)
where you talk to your Claude Managed Agent, the same one the desktop's cloud agents use: Apple's speech recognition
hears you, `sidecar/cloudchat.mjs` holds the conversation (one session, a turn per thing said; it and `cloudcore.mjs`
must stay free of Node built-ins, they are bundled into the page) and Apple's voice reads the reply. It is a
conversation, not a chat: one tap on Talk, then the phone decides when you have finished (a pause), speaks the reply
sentence by sentence as it streams (`speaker()` in `showcase/ios/logic.mjs`), listens again, and goes quiet when you
talk over it (the plugin's `listen` with `auto` and `barge`; none of that Swift has tests, try it on a phone). Speech and the
Keychain are the Swift plugin `ios/plugin-voice`. The page reaches the internet only through `http_fetch`
(`ios/src-tauri/src/http.rs`): the Anthropic API and nothing else, signed in Rust with the key from the Keychain, which
the page can save but never read. A message can carry pictures and documents (the + in the message bar, or pasted or
dropped): `cloudchat.mjs` uploads each one first (the Files API) and names it in the message, a picture, PDF or text for
the agent to read there, anything else put in its sandbox; a file leaves the page as bytes (`bytes` in `http_fetch`). A waiting picture opens when tapped, to ask about an
area of it: a line drawn round a part (a finger or the Pencil; `areaOf` in `logic.mjs` is its box) cuts that part out as a
second picture, sent after the whole one with a note saying what it is, and with a file waiting Talk hears the question
instead of calling. Conversations (the page's header) lists the agent's sessions
(`sidecar/cloudtalks.mjs`, free of Node built-ins too), wherever they began: this device, another, a cloud agent sent
from the desktop. One opens with what was said in it and the next message goes there; a new one is named by its first
words. Only sessions started with the same vaults are listed, so each person's code shows their own. Typing the settings by hand, the agent and the environment can be chosen by name (Choose, beside each
id: `listNamed` in `cloudcore.mjs`), once a key is in the Keychain. Settings also has what the desktop's Speaking and
Listening pages have that a phone can do: the language from a list (`SPEECH_LANGS` in `logic.mjs`), replies read aloud or
only shown, and whether she can be talked over; the two switches are kept in the page's own storage as they are flipped. With an xAI key saved, Talk is a live call instead (`showcase/ios/live.mjs`): speech
to speech with Grok Voice over the desktop's own adapter (`sidecar/realtime.mjs`, with `livecore.mjs` and
`livecards.mjs`, all three free of Node built-ins too). The page speaks the protocol; the plugin's `LiveCall.swift`
carries it: a socket only to the addresses in `LIVE` (`plugin-voice/src/lib.rs`), signed in Rust, the microphone straight
into it and her voice out of the speaker. The card's `search` lists the tools the provider runs by itself (web and X
search); the call asks for them and has nothing to answer. With the agent set up, the call also offers her `ask_agent`
(`showcase/ios/app.mjs`): she hands your agent a task through the same conversation, one at a time, and says its
answer; a request still waiting when the call ends is dropped. While a call fills the screen, Jarvis herself is drawn
in the middle (`showcase/ios/avatar.mjs`, the desktop's globe from `showcase/jarvis`, which `ios/build.sh` copies in). No sidecar, overlay or hands there. The same app runs on an iPad
(the Xcode project is for both): on a wide screen the page keeps its one column in the middle (`ios.css`), and
`device()` in `logic.mjs` says which of the two it is on, for the words the page and the agent use. From 900 points
wide (an iPad, either way up) the header's icon opens Settings as the computer's panel: a sidebar of pages, with Home
first (who she is connected to and how she talks, Talk, Conversations, Ask about an area and New chat, and the latest
conversations) and Model, Speaking and Listening for what a phone shows in one sheet (`wide()` and `drawHome` in
`app.mjs`, and the last block of `ios.css`, which must ask for the same width). Nobody types the settings on the
phone: the desktop panel's Connect an iPhone (Model, Cloud & Docker) shows them as a QR code for the phone to scan
(`sidecar/cloudlink.mjs` is the code's format, shared by both; `cloudqr.mjs` draws it). That code holds the API key (and the xAI key, when one is saved):
the sidecar hands the panel only the picture, does Copy as text itself, and never logs it. When the Keychain asks before
giving the key, its window takes the panel's focus and the panel closes: the sidecar holds the finished code for a few
seconds (`codeHolder` in `cloudlink.mjs`), opens the panel again and shows it there. A code can be made for
someone else in the house (a name and their vault ids, `linkFor` in `cloudlink.mjs`): the same agent and keys, with
their vaults instead of yours, never both, and the name is told to her and to the agent when a conversation begins.
That keeps accounts apart by configuration, not by security: every phone holds the same API key.

## Commands

```sh
cd showcase/tauri/sidecar && npm ci     # install sidecar deps
npm test                                # sidecar tests (reply stream, storage, pointing, safety, voice model download)
npm run build                           # bundle the sidecar into dist/
cd .. && ./build.sh dev                 # web files + sidecar + debug `cargo build`
./build.sh                              # release bundle for this OS (signs on macOS if a Developer ID is in the keychain)
cd ios && ./build.sh dev                # iOS: the page, then run on a simulator or a plugged-in iPhone
(cd ios/src-tauri && cargo test)        # iOS: what http.rs lets through (runs on a Mac)
```

iOS builds need a Mac with Xcode and an iOS simulator runtime, `brew install xcodegen cocoapods` and
`rustup target add aarch64-apple-ios aarch64-apple-ios-sim`. `ios/build.sh init` writes the Xcode project
(`src-tauri/gen/apple`, not committed); a real iPhone needs `APPLE_DEVELOPMENT_TEAM`. The page's own logic is tested
with the sidecar's suite (`test/iosapp.test.mjs`, `test/cloudchat.test.mjs`, and `test/iospage.test.mjs`, which runs
the whole page against a fake Tauri and a fake API).

There is no linter configured yet.

Releases: bump the version in `tauri.conf.json`, `Cargo.toml` and `Cargo.lock`, then push a matching `v*` tag (or run
`.github/workflows/release.yml` by hand). It builds a macOS DMG (Apple silicon and Intel), an unsigned Windows installer
and the Linux beta (AppImage, .deb, .rpm, built on Ubuntu 24.04 because ONNX Runtime needs glibc 2.38) into a draft
GitHub release. Mac builds are signed and notarized only when the Apple secrets are set, and ad-hoc signed otherwise.
The Linux leg may fail without stopping the release. Asset names carry no version (`Jarvis-macos-arm64.dmg`,
`Jarvis-windows-x64-setup.exe`, ...) because the one-line installers `get.sh` (macOS, Linux) and `get.ps1` (Windows,
stock PowerShell 5.1) download `releases/latest/download/<name>`. Keep the names in those scripts and in release.yml
in step. Each asset gets a `<name>.sha256` beside it, which both installers check before installing anything, and
they download from this fork (`horelvis/jarvis`), never upstream. `latest.json` is written only when the updater signing key is set.

## Commits

Subject: `<emoji> [type] scope: subject`, then short bullets in the body, for example `✨ [feat] install: one-line
curl installers`. Types: ✨ feat · 🐛 fix · 🔧 chore · ♻️ refactor · 🧪 test · ⚡ perf · 📝 docs · 👷 ci · 💄 ui ·
🔒 security · ⏪ revert · 🚧 wip.

- `.githooks/commit-msg` rejects other subjects (git's own Merge, Revert and fixup! subjects pass). Enable it once
  per clone: `git config core.hooksPath .githooks`.
- Squash merges use the pull request title, so the title follows the same format; `.github/workflows/pr-title.yml`
  checks it with the same hook.

## Rules

- Every tool that touches files, commands, URLs or other apps goes through `showcase/tauri/sidecar/safety.mjs`
  (tested in `test/safety.test.mjs`); the hands helpers also refuse to type or click in the apps in `HANDS_OFF`
  (by bundle id in `hands/main.swift`, by program name in `hands-win/src/logic.rs`), unless the act plan's `allow`
  list names the app. The sidecar fills `allow` from the user's Protected apps level (`sidecar/handsgate.mjs`:
  Strict by default, Confirm asks once / this session / always, Free sends `*`). Keep both lists naming the same
  apps (`test/handsoff.test.mjs`). Add a test case with every rule change.
- In-app updates read `latest.json` from the newest published release, signed with the key in the
  `TAURI_SIGNING_PRIVATE_KEY` secret. Keep `plugins.updater.pubkey` in `tauri.conf.json` matching it.
  When GitHub's release links fail, the updater falls back to the copy on the `updates` branch, which
  `.github/workflows/update-feed.yml` writes whenever a release is published; downloads go through the API.
  Release builds sign update bundles (`createUpdaterArtifacts`), so `./build.sh` (release) needs
  `TAURI_SIGNING_PRIVATE_KEY` (the key or its path) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` set; `./build.sh dev` doesn't.

- The webviews run under a Content-Security-Policy (`app.security.csp` in `tauri.conf.json`): scripts only from the
  app's own files (no inline `<script>`, no `eval`), images from the app or `data:` URLs. Pages reach the sidecar only
  through `sidecar_send`, which passes on the types in `PAGE_TYPES`/`PAGE_PREFIXES` (`src-tauri/src/main.rs`): add a
  new page message type there (`test/pageipc.test.mjs` and `test/csp.test.mjs` check both).
- CI lives in `.github/workflows/ci.yml` and must stay green.
- Never commit with `--no-verify`.
- Never commit experiments (prototypes, test pages, design tools). They stay local and are listed in `.git/info/exclude`; check `git status` before every commit.
- Never commit secrets (Apple ID passwords, certificates, `~/.gg/auth.json`); signing credentials go in GitHub Actions secrets.
