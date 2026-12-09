// What the Live adapters share that needs nothing from Node, so the phone's page can bundle realtime.mjs
// (live.mjs re-exports these for the desktop).

export function reasonFor(text) {
  const s = String(text ?? '');
  if (/api[ _-]?key|permission[ _-]?denied|unauthori[sz]ed|response: 40[13]\b/i.test(s)) return 'key';
  // Out of credit before quota: a prepaid project that ran dry also says RESOURCE_EXHAUSTED. Kept specific, because
  // Google's usual quota message mentions "plan and billing details" too.
  if (/credits? (are |is )?depleted|prepayment credit|out of credits?|insufficient[ _-]?(quota|credit|balance|funds)|credit balance|payment[ _-]?required|\b402\b/i.test(s)) return 'credit';
  if (/quota|resource[ _-]?exhausted|rate[ -]?limit/i.test(s)) return 'quota';
  return null;
}

/** A value, or a function returning it (read each time). */
export const val = (x) => (typeof x === 'function' ? x() : x);
