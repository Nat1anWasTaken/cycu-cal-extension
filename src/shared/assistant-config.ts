// AI assistant connection and prompt. Kept in chrome.storage.local, apart from Settings (chrome.storage.sync):
// the API key shouldn't be synced to the browser account, and a long prompt would not fit sync's 8 KB item quota.
// Only the options page and the background service worker read it; content scripts never see the key.

import { API_FORMATS, type ApiFormat } from '../assistant/api';
import { DEFAULT_PROMPT } from '../assistant/template';

export interface AssistantConfig {
  format: ApiFormat;
  /** Base URL of an OpenAI-compatible API, e.g. https://api.openai.com/v1. */
  baseUrl: string;
  apiKey: string;
  model: string;
  /** The whole prompt, sent as is with its {{variables}} filled in. */
  prompt: string;
}

export const DEFAULT_ASSISTANT_CONFIG: AssistantConfig = {
  format: 'chat',
  baseUrl: '',
  apiKey: '',
  model: '',
  prompt: DEFAULT_PROMPT,
};

const KEY = 'assistant';

export async function loadAssistantConfig(): Promise<AssistantConfig> {
  const raw = (await chrome.storage.local.get(KEY))[KEY] as Partial<AssistantConfig> | undefined;
  return mergeAssistantConfig(raw);
}

export async function saveAssistantConfig(patch: Partial<AssistantConfig>): Promise<AssistantConfig> {
  const next = mergeAssistantConfig({ ...(await loadAssistantConfig()), ...patch });
  await chrome.storage.local.set({ [KEY]: next });
  return next;
}

export function mergeAssistantConfig(raw: Partial<AssistantConfig> | undefined): AssistantConfig {
  const c = { ...DEFAULT_ASSISTANT_CONFIG, ...raw };
  if (!API_FORMATS.includes(c.format)) c.format = DEFAULT_ASSISTANT_CONFIG.format;
  for (const k of ['baseUrl', 'apiKey', 'model', 'prompt'] as const)
    if (typeof c[k] !== 'string') c[k] = DEFAULT_ASSISTANT_CONFIG[k];
  return c;
}
