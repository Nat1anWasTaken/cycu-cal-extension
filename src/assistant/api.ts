// OpenAI-compatible HTTP API: endpoints, request bodies and the server-sent-event stream of both the
// Chat Completions (`/v1/chat/completions`, the widely adopted format) and Responses (`/v1/responses`) APIs.
// Uses only fetch and streams, so it runs in the background service worker and in unit tests.

export type ApiFormat = 'chat' | 'responses';

export const API_FORMATS: readonly ApiFormat[] = ['chat', 'responses'];

const PATHS: Record<ApiFormat, string> = { chat: '/chat/completions', responses: '/responses' };

/**
 * The endpoint for `format` under the base URL the user entered (e.g. `https://api.openai.com/v1`). A URL that
 * already ends in an endpoint path is accepted too, so pasting a full endpoint works.
 */
export function endpointUrl(baseUrl: string, format: ApiFormat | 'models'): string {
  let base = baseUrl.trim().replace(/\/+$/, '');
  for (const p of [...Object.values(PATHS), '/models']) if (base.endsWith(p)) base = base.slice(0, -p.length);
  return base + (format === 'models' ? '/models' : PATHS[format]);
}

/** The host permission pattern that covers `baseUrl` (any port), or null for a URL that isn't http(s). */
export function originPattern(baseUrl: string): string | null {
  try {
    const u = new URL(baseUrl.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return `${u.protocol}//${u.hostname}/*`;
  } catch {
    return null;
  }
}

export function requestBody(format: ApiFormat, model: string, prompt: string): unknown {
  return format === 'chat'
    ? { model, messages: [{ role: 'user', content: prompt }], stream: true }
    : { model, input: prompt, stream: true };
}

export function headers(apiKey: string): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'text/event-stream' };
  if (apiKey.trim()) h.Authorization = `Bearer ${apiKey.trim()}`;
  return h;
}

/** An error message from an API error body (`{ error: { message } }`, `{ error: "..." }`, `{ message }`) or text. */
export function errorMessage(status: number, body: string): string {
  let detail = body.trim().slice(0, 500);
  try {
    const j = JSON.parse(body);
    const e = j?.error ?? j;
    detail = typeof e === 'string' ? e : (e?.message ?? detail);
  } catch {
    /* not JSON */
  }
  return detail ? `HTTP ${status}: ${detail}` : `HTTP ${status}`;
}

/**
 * Splits a server-sent-event stream into its `data:` payloads. Feed it decoded text chunks as they arrive; each
 * call returns the payloads completed by that chunk.
 */
export function createSseParser(): (chunk: string) => string[] {
  let buf = '';
  let data: string[] = [];
  return (chunk) => {
    buf += chunk;
    const out: string[] = [];
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).replace(/\r$/, '');
      buf = buf.slice(nl + 1);
      if (line === '') {
        if (data.length) out.push(data.join('\n'));
        data = [];
      } else if (line.startsWith('data:')) {
        data.push(line.slice(5).replace(/^ /, ''));
      }
      // `event:`, `id:`, `retry:` and `:` comments are not needed: every payload names its own type.
    }
    return out;
  };
}

/** What one stream payload means: more text, the end, an error, or nothing of interest. */
export type StreamEvent = { kind: 'text'; text: string } | { kind: 'done' } | { kind: 'error'; message: string } | null;

export function parseStreamEvent(format: ApiFormat, payload: string): StreamEvent {
  if (payload.trim() === '[DONE]') return { kind: 'done' };
  let j: any;
  try {
    j = JSON.parse(payload);
  } catch {
    return null;
  }
  if (j?.error) return { kind: 'error', message: String(j.error.message ?? j.error) };
  if (format === 'chat') {
    const text = j?.choices?.[0]?.delta?.content;
    return typeof text === 'string' && text ? { kind: 'text', text } : null;
  }
  switch (j?.type) {
    case 'response.output_text.delta':
      return typeof j.delta === 'string' ? { kind: 'text', text: j.delta } : null;
    case 'response.completed':
    case 'response.incomplete':
      return { kind: 'done' };
    case 'response.failed':
      return { kind: 'error', message: String(j.response?.error?.message ?? 'response failed') };
    case 'error':
      return { kind: 'error', message: String(j.message ?? 'error') };
  }
  return null;
}

export interface StreamOptions {
  format: ApiFormat;
  baseUrl: string;
  apiKey: string;
  model: string;
  prompt: string;
  signal?: AbortSignal;
  fetch?: typeof fetch;
}

/** Sends the prompt and yields the reply's text as it streams in. Throws with the API's error message. */
export async function* streamReply(o: StreamOptions): AsyncGenerator<string> {
  const res = await (o.fetch ?? fetch)(endpointUrl(o.baseUrl, o.format), {
    method: 'POST',
    headers: headers(o.apiKey),
    body: JSON.stringify(requestBody(o.format, o.model, o.prompt)),
    signal: o.signal,
  });
  if (!res.ok) throw new Error(errorMessage(res.status, await res.text().catch(() => '')));
  if (!res.body) throw new Error('empty response');

  const parse = createSseParser();
  const decoder = new TextDecoder();
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      const payloads = parse(done ? decoder.decode() + '\n\n' : decoder.decode(value, { stream: true }));
      for (const p of payloads) {
        const ev = parseStreamEvent(o.format, p);
        if (!ev) continue;
        if (ev.kind === 'text') yield ev.text;
        else if (ev.kind === 'error') throw new Error(ev.message);
        else return;
      }
      if (done) return;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

/** The model ids `GET /models` lists, sorted. */
export async function listModels(baseUrl: string, apiKey: string, f: typeof fetch = fetch): Promise<string[]> {
  const res = await f(endpointUrl(baseUrl, 'models'), { headers: headers(apiKey) });
  const body = await res.text();
  if (!res.ok) throw new Error(errorMessage(res.status, body));
  const j = JSON.parse(body);
  const list: unknown[] = Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : [];
  return list
    .map((m: any) => (typeof m === 'string' ? m : (m?.id ?? m?.name)))
    .filter((id): id is string => typeof id === 'string')
    .sort((x, y) => x.localeCompare(y));
}
