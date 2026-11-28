import test from 'node:test';
import assert from 'node:assert/strict';
import { createSseParser, endpointUrl, errorMessage, listModels, originPattern, streamReply } from '../api.ts';

test('endpointUrl: base URLs and pasted endpoints', () => {
  assert.equal(endpointUrl('https://api.openai.com/v1/', 'chat'), 'https://api.openai.com/v1/chat/completions');
  assert.equal(endpointUrl('https://api.openai.com/v1', 'responses'), 'https://api.openai.com/v1/responses');
  assert.equal(endpointUrl('http://localhost:11434/v1/chat/completions', 'models'), 'http://localhost:11434/v1/models');
});

test('originPattern', () => {
  assert.equal(originPattern('http://localhost:11434/v1'), 'http://localhost/*');
  assert.equal(originPattern('https://openrouter.ai/api/v1'), 'https://openrouter.ai/*');
  assert.equal(originPattern('ftp://x'), null);
  assert.equal(originPattern('not a url'), null);
});

test('errorMessage reads OpenAI-style bodies', () => {
  assert.equal(errorMessage(401, '{"error":{"message":"bad key"}}'), 'HTTP 401: bad key');
  assert.equal(errorMessage(500, 'oops'), 'HTTP 500: oops');
  assert.equal(errorMessage(502, ''), 'HTTP 502');
});

test('createSseParser: payloads split across chunks and CRLF', () => {
  const parse = createSseParser();
  assert.deepEqual(parse('data: {"a"'), []);
  assert.deepEqual(parse(':1}\r\n\r\nevent: x\ndata: b\n'), ['{"a":1}']);
  assert.deepEqual(parse('\n'), ['b']);
});

function sseResponse(events: string[]): Response {
  const body = events.map((e) => `data: ${e}\n\n`).join('');
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

async function collect(it: AsyncIterable<string>): Promise<string> {
  let s = '';
  for await (const x of it) s += x;
  return s;
}

test('streamReply: chat completions', async () => {
  let seen: any;
  const fetch = (async (url: string, init: RequestInit) => {
    seen = { url, body: JSON.parse(String(init.body)), auth: (init.headers as any).Authorization };
    return sseResponse([
      '{"choices":[{"delta":{"role":"assistant"}}]}',
      '{"choices":[{"delta":{"content":"Hel"}}]}',
      '{"choices":[{"delta":{"content":"lo"}}]}',
      '[DONE]',
    ]);
  }) as typeof globalThis.fetch;
  const text = await collect(
    streamReply({ format: 'chat', baseUrl: 'https://x/v1', apiKey: 'k', model: 'm', prompt: 'P', fetch }),
  );
  assert.equal(text, 'Hello');
  assert.equal(seen.url, 'https://x/v1/chat/completions');
  assert.deepEqual(seen.body, { model: 'm', messages: [{ role: 'user', content: 'P' }], stream: true });
  assert.equal(seen.auth, 'Bearer k');
});

test('streamReply: responses API, errors surface', async () => {
  const ok = (async () =>
    sseResponse([
      '{"type":"response.created"}',
      '{"type":"response.output_text.delta","delta":"Hi"}',
      '{"type":"response.completed"}',
    ])) as unknown as typeof globalThis.fetch;
  assert.equal(
    await collect(
      streamReply({ format: 'responses', baseUrl: 'https://x/v1', apiKey: '', model: 'm', prompt: 'P', fetch: ok }),
    ),
    'Hi',
  );
  const failed = (async () =>
    sseResponse([
      '{"type":"response.failed","response":{"error":{"message":"quota"}}}',
    ])) as unknown as typeof globalThis.fetch;
  await assert.rejects(
    collect(
      streamReply({ format: 'responses', baseUrl: 'https://x/v1', apiKey: '', model: 'm', prompt: 'P', fetch: failed }),
    ),
    /quota/,
  );
  const http = (async () =>
    new Response('{"error":{"message":"no such model"}}', { status: 404 })) as unknown as typeof globalThis.fetch;
  await assert.rejects(
    collect(streamReply({ format: 'chat', baseUrl: 'https://x/v1', apiKey: '', model: 'm', prompt: 'P', fetch: http })),
    /HTTP 404: no such model/,
  );
});

test('listModels', async () => {
  const fetch = (async () => new Response('{"data":[{"id":"b"},{"id":"a"}]}')) as unknown as typeof globalThis.fetch;
  assert.deepEqual(await listModels('https://x/v1', '', fetch), ['a', 'b']);
});
