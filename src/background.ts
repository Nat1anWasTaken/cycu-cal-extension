// Background service worker: makes sure the offscreen document (clangd / SLM host) exists,
// opens the options page on request, and runs AI assistant requests. Content scripts connect to
// the offscreen document directly with chrome.runtime.connect().

import { originPattern, streamReply } from './assistant/api';
import { renderPrompt } from './assistant/template';
import { loadAssistantConfig } from './shared/assistant-config';
import {
  ASSISTANT_PORT,
  type AssistantPortIn,
  type AssistantPortOut,
  type EnsureOffscreenResponse,
  type ToBackground,
} from './shared/protocol';

const OFFSCREEN_PATH = 'src/offscreen/offscreen.html';

let creating: Promise<void> | null = null;

async function hasOffscreen(): Promise<boolean> {
  const url = chrome.runtime.getURL(OFFSCREEN_PATH);
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [url],
  });
  return contexts.length > 0;
}

/** Creates the offscreen document unless it already exists. Safe to call concurrently. */
export async function ensureOffscreen(): Promise<void> {
  if (creating) return creating;
  if (await hasOffscreen()) return;
  // Re-check after the await: another call may have started creating meanwhile.
  if (creating) return creating;
  creating = (async () => {
    try {
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_PATH,
        reasons: [chrome.offscreen.Reason.WORKERS],
        justification: 'Runs clangd (WebAssembly) and the optional local completion model in workers.',
      });
    } catch (e) {
      // Lost a race with another context: fine as long as the document now exists.
      if (!(await hasOffscreen())) throw e;
    } finally {
      creating = null;
    }
  })();
  return creating;
}

chrome.runtime.onMessage.addListener((msg: ToBackground, _sender, sendResponse) => {
  switch (msg?.type) {
    case 'ensureOffscreen':
      ensureOffscreen().then(
        () => sendResponse({ ok: true } satisfies EnsureOffscreenResponse),
        (e) => sendResponse({ ok: false, error: String(e?.message ?? e) } satisfies EnsureOffscreenResponse),
      );
      return true; // async response
    case 'openOptions':
      void chrome.runtime.openOptionsPage();
      return false;
  }
  return false;
});

// AI assistant: one port per request. The prompt is the user's template with its variables filled in, nothing
// more. Port messages keep the service worker alive while the reply streams.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== ASSISTANT_PORT) return;
  const abort = new AbortController();
  let open = true;
  port.onDisconnect.addListener(() => {
    open = false;
    abort.abort();
  });
  const send = (m: AssistantPortOut) => {
    if (open) port.postMessage(m);
  };
  port.onMessage.addListener(async (msg: AssistantPortIn) => {
    if (msg?.type !== 'ask') return;
    try {
      const config = await loadAssistantConfig();
      const origin = originPattern(config.baseUrl);
      if (!origin || !config.model.trim()) return send({ type: 'error', error: 'notConfigured' });
      if (!(await chrome.permissions.contains({ origins: [origin] })))
        return send({ type: 'error', error: 'noPermission', detail: new URL(config.baseUrl).host });
      for await (const text of streamReply({
        format: config.format,
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        model: config.model.trim(),
        prompt: renderPrompt(config.prompt, msg.vars),
        signal: abort.signal,
      })) {
        if (!open) return;
        send({ type: 'delta', text });
      }
      send({ type: 'done' });
    } catch (e) {
      if (!abort.signal.aborted) send({ type: 'error', error: 'request', detail: String((e as Error)?.message ?? e) });
    } finally {
      if (open) port.disconnect();
    }
  });
});

// Test hook (scripts/e2e-runtime.mjs drives the service worker over CDP).
(globalThis as { __calEnsureOffscreen?: typeof ensureOffscreen }).__calEnsureOffscreen = ensureOffscreen;
