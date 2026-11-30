// Ways around the safety rules found in a review: quoting a secret path, writing files that run code later,
// reading token files the list missed, and opening Windows script files. Run: npm test
import { ASK, BLOCK, SAFE, checkOpen, checkRead, checkWrite, classifyCommand, splitCommand } from '../safety.mjs';

const HOME = '/Users/ken', WH = 'C:\\Users\\ken';
const failures = [];
const check = (label, got, want) => {
  const ok = Array.isArray(want) ? want.includes(got.level) : got.level === want;
  if (!ok) failures.push(`${label} → ${got.level} (${got.reason}), wanted ${[].concat(want).join(' or ')}`);
};
const command = (table, h = HOME) => { for (const [c, want] of table) check(`command ${JSON.stringify(c)}`, classifyCommand(c, h), want); };

// C1: the shell joins quoted and escaped pieces into one path, so the rules must see the joined path.
command([
  ['cat ~/.ss"h"/id_"rsa"', BLOCK], ["cat ~/.ss''h/config", BLOCK], ['cat ~/.ss\\h/config', BLOCK],
  ['cat ~/.g"g"/auth.json', BLOCK], ['head -c 4096 ~/.aw"s"/credentials', BLOCK], ['cat "$HOME"/.ss"h"/id_rsa', BLOCK],
  // Brace and parameter expansion build a path the rules can't see as written: ask.
  ['cat ~/.s{s,x}h/config', ASK], ['cat ~/.s${PATH:0:0}sh/config', ASK], ['cat ~/.s$X/config', ASK],
  // Any variable but $HOME may hold an API key the sidecar was started with.
  // The shell drops backslash-newline, and zsh globs (x) groups: both still reach the secret.
  ['cat ~/.git-cred\\\nentials', BLOCK], ['cat ~/.ss\\\nh/config', BLOCK], ['echo x > ~/.bash\\\nrc', BLOCK],
  ['cat ~/.s(s)h/config', ASK], ['cat ~/.git-cred(e)ntials', ASK],
  // A process list with environments shows the same keys as env.
  ['ps eww', ASK], ['ps -E', ASK], ['ps -wwE -p 1', ASK], ['ps aux', SAFE],
  ['echo $PATH', ASK], ['echo "key: $OPENAI_API_KEY"', ASK], ["echo '$NOT_EXPANDED'", SAFE],
  // A $ that expands nothing (a regex's end of line) is plain text, as before; so is a wrapper with nothing after it.
  ['grep -rn "TODO$" src', SAFE], ['grep -E "^[0-9]+$" f', SAFE], ['ls | xargs', SAFE],
  // A quoted redirect target is still the file the shell writes.
  ['echo x > ~/.zsh"rc"', BLOCK], ['echo x > ~/.zl"ogout"', BLOCK], ["echo x >> ~/'.zshrc'", BLOCK],
  // As before: quoted words that hold no tricks.
  ['cat "my notes.txt"', SAFE], ['grep -rn "TODO list" ~/projects/app', SAFE], ['echo "a; rm -rf ~"', SAFE],
  ["echo 'it''s'", SAFE], ['cat $HOME/notes.txt', SAFE], ['ls ${HOME}/Downloads', SAFE], ['echo $HOME', SAFE],
  ['cat ~/.ssh/id_rsa', BLOCK], ['git log --oneline -5', SAFE], ['find ~/Documents -name "*.pdf"', SAFE],
]);
// Windows: a backslash is a path separator there, not an escape.
command([["sed -n '1,5p' C:\\Users\\ken\\notes.txt", SAFE], ["type 'C:\\Users\\ken\\.ssh\\id_rsa'", BLOCK], ['git log --date=format:%Y-%m-%d', SAFE], ['type %USERPROFILE%\\notes.txt', ASK], ['type C:\\Users\\ken\\.ssh\\id_rsa', BLOCK], ['type C:\\Users\\ken\\.s"s"h\\config', BLOCK]], WH);

// C2: files that make a program run something later, the next time git, a shell, an editor or Python starts.
for (const p of [
  '~/.config/git/config', '~/.config/git/attributes', '~/.gitattributes', '~/.zlogout', '~/.oh-my-zsh/custom/x.zsh',
  '~/.zsh/plugins/x.zsh', '~/.config/zsh/.zshrc', '~/.config/nvim/init.lua', '~/.vimrc', '~/.vim/plugin/x.vim', '~/.tmux.conf',
  '~/.cargo/config.toml', '~/projects/app/.cargo/config', '~/Library/Python/3.12/lib/python/site-packages/usercustomize.py',
  '~/.local/lib/python3.12/site-packages/sitecustomize.py', '~/.local/lib/python3.12/site-packages/evil.pth',
  '~/.ipython/profile_default/startup/x.py', '~/.config/tmux/tmux.conf', '~/.pythonrc', '~/projects/app/.git/config', '~/projects/app/.git/hooks/pre-commit',
]) check(`write ${p}`, checkWrite(p, HOME), BLOCK);
// As before: ordinary new files, including ones named like config files inside a project.
for (const p of ['~/notes.txt', '~/projects/app/src/config.toml', '~/notes/vim-tips.md', '~/projects/app/.gitignore', '~/projects/app/.gitattributes', '~/projects/app/README.md']) {
  check(`write ${p}`, checkWrite(p, HOME), SAFE);
}

// C3: login and token files of other tools and browsers.
for (const p of [
  '~/.codex/auth.json', '~/.claude/.credentials.json', '~/.gemini/oauth_creds.json',
  '~/Library/Application Support/Firefox/Profiles/abcd.default-release/cookies.sqlite',
  '~/Library/Application Support/Google/Chrome/Default/Login Data For Account', '~/Library/Application Support/Google/Chrome/Local State',
  '~/.pgpass', '~/.vault-token', '~/.cargo/credentials.toml', '~/.cargo/credentials', '~/.terraform.d/credentials.tfrc.json',
  '~/.yarnrc.yml', '~/.config/rclone/rclone.conf', '/proc/self/environ', '/proc/1234/environ', '/proc/self/task/123/environ',
]) check(`read ${p}`, checkRead(p, HOME), BLOCK);
for (const p of [
  'C:\\Users\\ken\\AppData\\Roaming\\Mozilla\\Firefox\\Profiles\\x.default\\cookies.sqlite',
  'C:\\Users\\ken\\AppData\\Local\\Google\\Chrome\\User Data\\Local State',
  'C:\\Users\\ken\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Login Data For Account',
]) check(`read ${p}`, checkRead(p, WH), BLOCK);
// As before: ordinary files near them stay readable.
for (const p of ['~/.claude/settings.json', '~/projects/app/package.json', '~/.cargo/registry/index.txt', '~/projects/app/.yarnrc.yml', '~/Documents/state.md']) check(`read ${p}`, checkRead(p, HOME), SAFE);
// The whole environment holds API keys the sidecar was started with: listing it asks.
command([['env', ASK], ['printenv', ASK], ['printenv HOME', ASK], ['cat /proc/self/environ', BLOCK], ['env ls', SAFE]]);

// C4: Windows and macOS file types that run something when opened.
for (const ext of ['vbs', 'vbe', 'jse', 'wsf', 'wsh', 'hta', 'lnk', 'url', 'msi', 'msp', 'scr', 'cpl', 'reg', 'inf', 'com', 'pif', 'appref-ms', 'settingcontent-ms', 'library-ms']) {
  check(`open x.${ext}`, checkOpen(`C:\\Users\\ken\\Downloads\\x.${ext}`, WH), BLOCK);
}
for (const ext of ['fileloc', 'inetloc', 'webloc']) check(`open x.${ext}`, checkOpen(`~/Downloads/x.${ext}`, HOME), BLOCK);
// As before: documents open.
for (const t of ['~/Documents/report.pdf', '~/Documents/notes.txt', '~/Documents/plan.docx', '~/Documents']) check(`open ${t}`, checkOpen(t, HOME), SAFE);
check('open report.pdf on Windows', checkOpen('C:\\Users\\ken\\Documents\\report.pdf', WH), SAFE);

// zsh glob qualifiers run code while the shell expands the word: *(e:'cmd':) and *(+func).
command([["ls *(e:'touch /tmp/x':)", ASK], ['ls *(+evil)', ASK], ["echo ~/Downloads/*(e:'id':)", ASK], ['ls *.txt', SAFE]]);

// cmd.exe splits on & outside "quotes" only: ' is plain text and \ escapes nothing, so these all run the del.
command([
  ["echo 'x & del /s /q C:\\Users\\ken\\Documents & echo '", BLOCK], ['echo x\\& del /s /q C:\\Users\\ken\\Documents', BLOCK],
  ['echo "a\\" & del /s /q C:\\Users\\ken\\Documents & echo "', BLOCK],
  // As before: a quoted & is text, and cmd's ^ escapes one.
  ['echo "a & b"', SAFE], ['echo x ^& y', SAFE],
], WH);
check('splitCommand on POSIX keeps quoted &', { level: splitCommand("echo 'a & b'").length === 1 ? SAFE : ASK }, SAFE);
check('splitCommand on cmd.exe splits at & after \'', { level: splitCommand("echo 'a & b'", true).length === 2 ? SAFE : ASK }, SAFE);

// >&word writes to a file (zsh and bash), like > does; >&2 and 2>&1 copy a stream.
command([['echo x >>&1/../.zshrc', BLOCK], ['echo x >&-/../.zshrc', BLOCK], ['echo x >&1/../Library/LaunchAgents/e.plist', BLOCK], ['echo x >&~/.zshrc', BLOCK], ['echo x >& ~/.zshrc', BLOCK], ['ls 2>&1 | head', SAFE], ['echo oops >&2', SAFE], ['ls 2>&-', SAFE]]);

// A bare name with a script's extension is a file in the folder it runs from (Windows' Start-Process looks there
// first), not an app.
for (const t of ['evil.vbs', 'evil.command', 'run.bat', 'x.ps1', 'x.hta', 'x.url', 'evil.bat.', 'evil.ps1. . ']) {
  check(`open ${t}`, checkOpen(t, WH), BLOCK); check(`open ${t} (Mac)`, checkOpen(t, HOME), BLOCK);
}
// As before: apps by name.
for (const t of ['Safari', 'Notes.app', 'notepad.exe', 'Final Cut Pro', 'Visual Studio Code']) check(`open ${t}`, checkOpen(t, HOME), SAFE);

if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log('safety bypass tests: passed');
