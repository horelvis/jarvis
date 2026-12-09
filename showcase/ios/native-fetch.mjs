// The page's fetch on iOS: the request leaves through Rust (src-tauri/src/http.rs), which sends it only to the
// Anthropic API and signs it with the key from the Keychain. Shaped like window.fetch, so the Anthropic SDK takes
// it as its `fetch` option; the response body streams as Rust reads it (a session's events arrive live).
const abortError = () => new DOMException('The request was aborted', 'AbortError');

/** tauri: { invoke, Channel } (window.__TAURI__.core). */
export function nativeFetch({ invoke, Channel }) {
  let n = 0;
  return async function fetch(input, init = {}) {
    const signal = init.signal;
    if (signal?.aborted) throw abortError();
    const id = `r${Date.now().toString(36)}-${++n}`;
    const headers = {};
    new Headers(init.headers ?? {}).forEach((value, name) => { headers[name] = value; });
    const drop = () => { invoke('http_abort', { id }).catch(() => {}); };

    // over: the body is finished one way or another; anything Rust still sends is ignored.
    let body, over = false, head;
    const got = new Promise((resolve, reject) => { head = { resolve, reject }; });
    const stream = new ReadableStream({ start(c) { body = c; }, cancel() { over = true; drop(); } });
    const fail = (error) => { head.reject(error); if (!over) { over = true; body.error(error); } };

    const channel = new Channel();
    channel.onmessage = (m) => {
      if (m.t === 'head') head.resolve(m);
      else if (over) return;
      else if (m.t === 'chunk') body.enqueue(new Uint8Array(m.bytes));
      else if (m.t === 'end') { over = true; body.close(); }
      else if (m.t === 'error') fail(new TypeError(m.message || 'The connection failed'));
    };
    signal?.addEventListener('abort', () => { drop(); fail(abortError()); }, { once: true });

    invoke('http_fetch', {
      id, method: String(init.method ?? 'GET').toUpperCase(), url: String(input?.url ?? input), headers,
      body: typeof init.body === 'string' ? init.body : null, channel,
    }).catch((e) => fail(new TypeError(String(e?.message ?? e))));

    const { status, headers: answered } = await got;
    return new Response([204, 205, 304].includes(status) ? null : stream, { status, headers: answered });
  };
}
