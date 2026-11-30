// Protected apps (the hands helpers' hands-off list: terminals, editors with a terminal, password managers, system
// settings) at the level the user picked. The helpers still refuse every protected app at every step; this decides
// which ones a plan may name in its `allow` list. Per-app grants follow DeepSeek Harness's computer-use consent
// (github.com/deepseek-ai/deepseek-harness, MIT): an app is allowed once, for this session or always, and no answer
// denies.
//   strict  (default) never types or clicks in them.
//   confirm asks before acting in one, unless it's allowed for this session or always.
//   free    lets the hands in everywhere; risky buttons (delete, pay, send) still ask, as they do in any app.

export const HANDS_LEVELS = ['strict', 'confirm', 'free'];

/** The answer chips for an ask about a protected app: the first is the yes (Y key, Enter), the last the no. */
export const GRANT_CHOICES = (name) => ['Allow once', 'This session', `Always for ${name}`, "Don't allow"];

/** What an answer to GRANT_CHOICES grants: 'once' | 'session' | 'always', or null (no, or no answer). The overlay
 *  answers 'yes' for the first chip and 'choice:N' for the ones between the first and the last. */
export function grantFrom(answer) {
  if (answer === 'yes') return 'once';
  if (answer === 'choice:1') return 'session';
  if (answer === 'choice:2') return 'always';
  return null;
}

/** The app ids an act plan may act in: none at Strict (or an unknown level), the session's and the always-allowed
 *  ones at Confirm, every app ("*") at Free. A "*" kept as a grant (a hand-edited config) is not every app. */
export function allowList({ level, session = [], always = [] } = {}) {
  if (level === 'free') return ['*'];
  if (level === 'confirm') return [...new Set([...session, ...always])].filter((id) => id && id !== '*');
  return [];
}
