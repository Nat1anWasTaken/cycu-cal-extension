// AI assistant: a button at the top right of the editor that sends the user's prompt template (filled in with the
// code, console output, question, ...) to their OpenAI-compatible API through the background service worker, shows
// the streamed reply in a panel, and applies the code the reply carries in <new_code> (see assistant/edit.ts).
// Edits never touch the exercise's locked lines: they are applied as line hunks, and if any hunk touches a lock the
// whole edit is refused. Styled with the site's Bootstrap + FontAwesome classes; see content.css.

import { parseReply } from '../assistant/edit';
import type { PromptVars } from '../assistant/template';
import { t } from '../shared/i18n';
import {
  ASSISTANT_PORT,
  type AssistantError,
  type AssistantPortIn,
  type AssistantPortOut,
  type ToBackground,
} from '../shared/protocol';

const LOG = '[cycu-cal-ext]';

/** What applying the reply's code did. */
export type ApplyResult = 'applied' | 'unchanged' | 'locked' | 'readOnly';

export interface AssistantOptions {
  /** Element the button and panel are positioned in (the Monaco host). */
  container: HTMLElement;
  collect(): PromptVars;
  apply(code: string): ApplyResult;
}

export interface Assistant {
  setVisible(visible: boolean): void;
  dispose(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function iconButton(iconCls: string, label: string, cls = 'btn btn-sm btn-outline-secondary cal-ext-btn') {
  const b = el('button', cls);
  b.type = 'button';
  const i = el('i', iconCls);
  i.setAttribute('aria-hidden', 'true');
  b.append(i, el('span', 'cal-ext-btn-text', label));
  return b;
}

/** Renders reply text: ``` fences as code blocks, the rest as wrapped text with `code` and **bold**. Never as HTML. */
function renderText(target: HTMLElement, text: string): void {
  const parts = text.split(/^[ \t]*```[^\n]*\n?/m);
  target.replaceChildren(
    ...parts
      .map((p, i) => (i % 2 ? el('pre', 'cal-ai-code', p.replace(/\n$/, '')) : prose(p.trim())))
      .filter((e) => e.textContent),
  );
}

function prose(text: string): HTMLElement {
  const div = el('div', 'cal-ai-prose');
  for (const part of text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/)) {
    if (/^`.+`$/.test(part)) div.append(el('code', '', part.slice(1, -1)));
    else if (/^\*\*.+\*\*$/.test(part)) div.append(el('strong', '', part.slice(2, -2)));
    else if (part) div.append(part);
  }
  return div;
}

export function createAssistant(opts: AssistantOptions): Assistant {
  const button = iconButton(
    'fa-solid fa-robot',
    t('assistant.button'),
    'btn btn-sm btn-outline-secondary cal-ext-btn cal-ai-button',
  );
  button.title = t('assistant.buttonTitle');

  const panel = el('div', 'cal-ai-panel');
  panel.hidden = true;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', t('assistant.title'));
  const header = el('div', 'cal-ai-header');
  const title = el('span', 'cal-ai-title', t('assistant.title'));
  const stop = iconButton('fa-solid fa-stop', t('assistant.stop'));
  const retry = iconButton('fa-solid fa-rotate-right', t('assistant.retry'));
  const close = el('button', 'btn-close cal-ai-close');
  close.type = 'button';
  close.title = close.ariaLabel = t('assistant.close');
  header.append(title, stop, retry, close);
  const body = el('div', 'cal-ai-body');
  const text = el('div', 'cal-ai-text');
  const status = el('div', 'cal-ai-status');
  const settings = iconButton('fa-solid fa-gear', t('assistant.openSettings'));
  settings.hidden = true;
  body.append(text, status, settings);
  panel.append(header, body);
  opts.container.append(button, panel);

  let port: chrome.runtime.Port | null = null;
  let reply = '';

  const setStatus = (msg: string, kind: 'info' | 'ok' | 'error' = 'info') => {
    status.textContent = msg;
    status.dataset.kind = kind;
    status.hidden = !msg;
  };
  const setRunning = (running: boolean) => {
    stop.hidden = !running;
    retry.hidden = running;
    panel.dataset.running = String(running);
  };
  const render = () => {
    const parsed = parseReply(reply);
    renderText(text, parsed.text);
    return parsed;
  };

  const cancel = () => {
    const p = port;
    port = null;
    p?.disconnect();
  };

  const finish = () => {
    port = null;
    setRunning(false);
    const parsed = render();
    if (parsed.writingCode) return setStatus(t('assistant.codeIncomplete'), 'error');
    if (parsed.code === null) return setStatus(parsed.text ? '' : t('assistant.empty'));
    let result: ApplyResult;
    try {
      result = opts.apply(parsed.code);
    } catch (err) {
      console.error(LOG, 'applying the assistant edit failed', err);
      return setStatus(t('assistant.applyFailed', String(err)), 'error');
    }
    if (result === 'applied') setStatus(t('assistant.applied'), 'ok');
    else if (result === 'unchanged') setStatus(t('assistant.unchanged'));
    else setStatus(t(result === 'locked' ? 'assistant.locked' : 'assistant.readOnly'), 'error');
  };

  const fail = (error: AssistantError, detail?: string) => {
    port = null;
    setRunning(false);
    render();
    settings.hidden = error === 'request';
    setStatus(
      error === 'notConfigured'
        ? t('assistant.notConfigured')
        : error === 'noPermission'
          ? t('assistant.noPermission', detail ?? '')
          : t('assistant.requestFailed', detail ?? ''),
      'error',
    );
  };

  const ask = () => {
    cancel();
    reply = '';
    text.replaceChildren();
    settings.hidden = true;
    setStatus(t('assistant.thinking'));
    setRunning(true);
    panel.hidden = false;

    let vars: PromptVars;
    try {
      vars = opts.collect();
    } catch (err) {
      return fail('request', String(err));
    }
    let p: chrome.runtime.Port;
    try {
      p = chrome.runtime.connect({ name: ASSISTANT_PORT });
    } catch {
      return fail('request', t('assistant.extensionReloaded'));
    }
    port = p;
    p.onMessage.addListener((m: AssistantPortOut) => {
      if (port !== p) return;
      if (m.type === 'delta') {
        reply += m.text;
        const parsed = render();
        setStatus(parsed.writingCode ? t('assistant.writingCode') : '');
        if (!parsed.writingCode) body.scrollTop = body.scrollHeight;
      } else if (m.type === 'done') finish();
      else fail(m.error, m.detail);
    });
    p.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (port === p) fail('request', t('assistant.disconnected'));
    });
    p.postMessage({ type: 'ask', vars } satisfies AssistantPortIn);
  };

  button.addEventListener('click', (e) => {
    e.preventDefault();
    ask();
  });
  retry.addEventListener('click', (e) => {
    e.preventDefault();
    ask();
  });
  stop.addEventListener('click', (e) => {
    e.preventDefault();
    cancel();
    setRunning(false);
    setStatus(t('assistant.stopped'));
  });
  close.addEventListener('click', (e) => {
    e.preventDefault();
    cancel();
    panel.hidden = true;
  });
  settings.addEventListener('click', (e) => {
    e.preventDefault();
    chrome.runtime.sendMessage({ type: 'openOptions' } satisfies ToBackground).catch(() => {
      /* background not ready */
    });
  });
  // Keys typed in the panel belong to it, not to Monaco or the page's shortcuts.
  panel.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') close.click();
  });

  setRunning(false);
  return {
    setVisible(visible) {
      button.hidden = !visible;
      if (!visible) {
        cancel();
        panel.hidden = true;
      }
    },
    dispose() {
      cancel();
      button.remove();
      panel.remove();
    },
  };
}
