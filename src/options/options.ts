// Extension options page: feature toggles, editor look, page buttons, SLM model, AI assistant and clangd compile
// flags. Every change is saved immediately; the toast in #status confirms it.

import { API_FORMATS, listModels, originPattern, type ApiFormat } from '../assistant/api';
import { DEFAULT_PROMPT, PROMPT_VARIABLES } from '../assistant/template';
import {
  DEFAULT_ASSISTANT_CONFIG,
  loadAssistantConfig,
  saveAssistantConfig,
  type AssistantConfig,
} from '../shared/assistant-config';
import { isBundled } from '../shared/bundle';
import { getLocale, localeFor, setLocale, t, type LanguageSetting, type MessageKey } from '../shared/i18n';
import { SLM_CONTEXT_SIZES, SLM_MODELS, type SlmContextTokens, type SlmModelId } from '../shared/protocol';
import { DEFAULT_SETTINGS, loadSettings, saveSettings, type FeatureId, type Settings } from '../shared/settings';
import type { EditorThemeSetting, ThemeSetting } from '../shared/theme';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const form = $<HTMLFormElement>('form');
const featuresEl = $<HTMLElement>('features');
const useMonaco = $<HTMLInputElement>('useMonaco');
const minimap = $<HTMLInputElement>('minimap');
const vimMode = $<HTMLInputElement>('vimMode');
const editorTheme = $<HTMLSelectElement>('editorTheme');
const fontFamily = $<HTMLInputElement>('fontFamily');
const showClangdBadge = $<HTMLInputElement>('showClangdBadge');
const showSlmBadge = $<HTMLInputElement>('showSlmBadge');
const showFormatButton = $<HTMLInputElement>('showFormatButton');
const showCopyButton = $<HTMLInputElement>('showCopyButton');
const showAssistantButton = $<HTMLInputElement>('showAssistantButton');
const assistantSection = $<HTMLElement>('assistant');
const assistantUrl = $<HTMLInputElement>('assistantUrl');
const assistantKey = $<HTMLInputElement>('assistantKey');
const assistantModel = $<HTMLInputElement>('assistantModel');
const assistantPrompt = $<HTMLTextAreaElement>('assistantPrompt');
const assistantAccess = $<HTMLDivElement>('assistantAccess');
const assistantAccessText = $<HTMLSpanElement>('assistantAccessText');
const assistantGrant = $<HTMLButtonElement>('assistantGrant');
const assistantModels = $<HTMLDataListElement>('assistantModels');
const assistantModelsStatus = $<HTMLDivElement>('assistantModelsStatus');
const slmModel = $<HTMLDivElement>('slmModel');
const slmContext = $<HTMLSpanElement>('slmContext');
const compileFlags = $<HTMLTextAreaElement>('compileFlags');
const statusEl = $<HTMLDivElement>('status');

const featureIds = Object.keys(DEFAULT_SETTINGS.features) as FeatureId[];
const boxes = new Map<FeatureId, HTMLInputElement>();
const modelIds = Object.keys(SLM_MODELS) as SlmModelId[];
const radios = new Map<SlmModelId, HTMLInputElement>();

function sizeText(id: SlmModelId): string {
  const mb = SLM_MODELS[id].approxMB;
  return mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${mb} MB`;
}

function confirmDownload(id: SlmModelId): boolean {
  if (isBundled(id)) return true;
  const m = SLM_MODELS[id];
  return confirm(t('options.slmConfirm', m.label, sizeText(id), m.repo));
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function setStatus(text: string, error = false): void {
  statusEl.textContent = text;
  statusEl.classList.toggle('error', error);
  statusEl.classList.add('show');
  clearTimeout(toastTimer);
  if (!error) toastTimer = setTimeout(() => statusEl.classList.remove('show'), 1600);
}

const selectedModel = (): SlmModelId => modelIds.find((id) => radios.get(id)!.checked) ?? DEFAULT_SETTINGS.slmModel;

function syncModelState(): void {
  slmModel.classList.toggle('off', !boxes.get('inlineCompletion')!.checked);
}

function render(s: Settings): void {
  $<HTMLInputElement>(`language-${s.language}`).checked = true;
  useMonaco.checked = s.useMonaco;
  $<HTMLInputElement>(`theme-${s.theme}`).checked = true;
  editorTheme.value = s.editorTheme;
  minimap.checked = s.minimap;
  vimMode.checked = s.vimMode;
  if (document.activeElement !== fontFamily) fontFamily.value = s.fontFamily;
  showClangdBadge.checked = s.showClangdBadge;
  showSlmBadge.checked = s.showSlmBadge;
  showFormatButton.checked = s.showFormatButton;
  showCopyButton.checked = s.showCopyButton;
  showAssistantButton.checked = s.showAssistantButton;
  radios.get(s.slmModel)!.checked = true;
  $<HTMLInputElement>(`slmContext-${s.slmContextTokens}`).checked = true;
  if (document.activeElement !== compileFlags) compileFlags.value = s.compileFlags.join('\n');
  for (const id of featureIds) boxes.get(id)!.checked = s.features[id];
  syncModelState();
}

function read(): Partial<Settings> {
  const features = {} as Record<FeatureId, boolean>;
  for (const id of featureIds) features[id] = boxes.get(id)!.checked;
  return {
    language: (form.querySelector<HTMLInputElement>('input[name=language]:checked')?.value ??
      DEFAULT_SETTINGS.language) as LanguageSetting,
    useMonaco: useMonaco.checked,
    theme: (form.querySelector<HTMLInputElement>('input[name=theme]:checked')?.value ??
      DEFAULT_SETTINGS.theme) as ThemeSetting,
    editorTheme: editorTheme.value as EditorThemeSetting,
    minimap: minimap.checked,
    vimMode: vimMode.checked,
    fontFamily: fontFamily.value.trim(),
    showClangdBadge: showClangdBadge.checked,
    showSlmBadge: showSlmBadge.checked,
    showFormatButton: showFormatButton.checked,
    showCopyButton: showCopyButton.checked,
    showAssistantButton: showAssistantButton.checked,
    slmModel: selectedModel(),
    slmContextTokens: Number(
      slmContext.querySelector<HTMLInputElement>('input:checked')?.value ?? DEFAULT_SETTINGS.slmContextTokens,
    ) as SlmContextTokens,
    compileFlags: compileFlags.value
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean),
    features,
  };
}

async function save(): Promise<void> {
  try {
    render(await saveSettings(read()));
    setStatus(t('options.saved'));
  } catch (err) {
    setStatus(t('options.saveFailed', err instanceof Error ? err.message : String(err)), true);
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// AI assistant: its own record in chrome.storage.local (the API key isn't synced), saved apart from Settings.

const assistantTextFields = [assistantUrl, assistantKey, assistantModel, assistantPrompt];

function renderAssistant(c: AssistantConfig): void {
  $<HTMLInputElement>(`assistantFormat-${c.format}`).checked = true;
  if (document.activeElement !== assistantUrl) assistantUrl.value = c.baseUrl;
  if (document.activeElement !== assistantKey) assistantKey.value = c.apiKey;
  if (document.activeElement !== assistantModel) assistantModel.value = c.model;
  if (document.activeElement !== assistantPrompt) assistantPrompt.value = c.prompt;
}

function readAssistant(): AssistantConfig {
  const format = assistantSection.querySelector<HTMLInputElement>('input[name=assistantFormat]:checked')?.value;
  return {
    format: API_FORMATS.includes(format as ApiFormat) ? (format as ApiFormat) : DEFAULT_ASSISTANT_CONFIG.format,
    baseUrl: assistantUrl.value.trim(),
    apiKey: assistantKey.value.trim(),
    model: assistantModel.value.trim(),
    prompt: assistantPrompt.value,
  };
}

async function saveAssistant(): Promise<void> {
  try {
    renderAssistant(await saveAssistantConfig(readAssistant()));
    setStatus(t('options.saved'));
  } catch (err) {
    setStatus(t('options.saveFailed', err instanceof Error ? err.message : String(err)), true);
  }
  void syncAccess();
}

function inlineStatus(target: HTMLElement, text: string, error = false): void {
  target.textContent = text;
  target.classList.toggle('error', error);
  target.hidden = !text;
}

/** Shows whether the API's host is granted. Requests to it come from the background, which needs the permission. */
async function syncAccess(): Promise<boolean> {
  const url = assistantUrl.value.trim();
  const origin = originPattern(url);
  assistantAccess.hidden = !url;
  assistantGrant.hidden = true;
  assistantAccess.classList.remove('error');
  if (!url) return false;
  if (!origin) {
    assistantAccessText.textContent = t('options.assistantBadUrl');
    assistantAccess.classList.add('error');
    return false;
  }
  let granted = false;
  try {
    granted = await chrome.permissions.contains({ origins: [origin] });
  } catch {
    /* not running as an extension page */
  }
  const host = new URL(url).host;
  assistantAccessText.textContent = t(granted ? 'options.assistantHasAccess' : 'options.assistantNeedsAccess', host);
  assistantGrant.hidden = granted;
  return granted;
}

/** Asks for the API's host; must run in a click handler (a user gesture). */
async function requestAccess(): Promise<boolean> {
  const origin = originPattern(assistantUrl.value);
  if (!origin) return false;
  try {
    const ok = await chrome.permissions.request({ origins: [origin] });
    if (!ok) setStatus(t('options.assistantDenied'), true);
    return ok;
  } catch (err) {
    setStatus(String(err), true);
    return false;
  } finally {
    void syncAccess();
  }
}

// Settings pick the UI language, so load them before rendering any text.
let initial = DEFAULT_SETTINGS;
let initialAssistant = DEFAULT_ASSISTANT_CONFIG;
let loadError: unknown;
try {
  [initial, initialAssistant] = await Promise.all([loadSettings(), loadAssistantConfig()]);
} catch (err) {
  loadError = err;
}
setLocale(localeFor(initial.language));

// Before the static text below, which moves this element into its message.
$('assistantVariables').replaceChildren(
  ...PROMPT_VARIABLES.flatMap((v, i) => {
    const code = el('code', '', `{{${v}}}`);
    return i ? [', ', code] : [code];
  }),
);

// Static text: data-i18n sets an element's text, data-i18n-<attr> one of its attributes. A {name} in the message is
// replaced with the element's [data-i18n-slot=name] child, which keeps its markup.
document.documentElement.lang = getLocale();
for (const e of document.querySelectorAll<HTMLElement>('[data-i18n]')) {
  const slots = new Map([...e.querySelectorAll<HTMLElement>('[data-i18n-slot]')].map((c) => [c.dataset.i18nSlot, c]));
  e.replaceChildren(
    ...t(e.dataset.i18n as MessageKey)
      .split(/(\{\w+\})/)
      .map((part) => slots.get(part.slice(1, -1)) ?? part),
  );
}
for (const e of document.querySelectorAll<HTMLElement>('[data-i18n-aria-label], [data-i18n-placeholder]')) {
  for (const attr of ['aria-label', 'placeholder']) {
    const key = e.getAttribute(`data-i18n-${attr}`);
    if (key) e.setAttribute(attr, t(key as MessageKey));
  }
}

// Build controls. Inline completion lives in the AI section, next to its model picker.
for (const id of featureIds) {
  const row = el('label', 'row');
  const text = el('span', 'text');
  text.append(el('span', 'title', t(`feature.${id}`)), el('span', 'desc', t(`featureHint.${id}`)));
  const box = el('input', 'switch');
  box.type = 'checkbox';
  box.id = `feature-${id}`;
  box.dataset.feature = id;
  row.append(text, box);
  (id === 'inlineCompletion' ? $('slmToggle') : featuresEl).append(row);
  boxes.set(id, box);
}
for (const id of modelIds) {
  const m = SLM_MODELS[id];
  const [name, quant] = m.label.split(/ (?=\()/);
  const row = el('label', 'model');
  const radio = el('input', '');
  radio.type = 'radio';
  radio.name = 'slmModel';
  radio.value = id;
  const title = el('span', 'name', name);
  if (quant) title.append(el('span', 'quant', quant));
  const badge = isBundled(id)
    ? el('span', 'badge included', t('options.slmIncluded', sizeText(id)))
    : el('span', 'badge', t('options.slmDownload', sizeText(id)));
  row.append(radio, title, badge);
  slmModel.append(row);
  radios.set(id, radio);
}
for (const size of SLM_CONTEXT_SIZES) {
  const radio = el('input', '');
  radio.type = 'radio';
  radio.name = 'slmContext';
  radio.id = `slmContext-${size}`;
  radio.value = String(size);
  const label = el('label', '', `${size / 1024}K`);
  label.htmlFor = radio.id;
  slmContext.append(radio, label);
}
try {
  $('version').textContent = `v${chrome.runtime.getManifest().version}`;
} catch {
  /* not running as an extension page */
}

// Enabling inline completion (or switching to another model while enabled) downloads weights: ask first.
const slmBox = boxes.get('inlineCompletion')!;
let lastModel = initial.slmModel;
form.addEventListener('change', (e) => {
  const target = e.target;
  if (target === compileFlags || target === fontFamily) return; // saved while typing
  if (target instanceof HTMLElement && assistantSection.contains(target) && target !== showAssistantButton) {
    if (target instanceof HTMLInputElement && target.name === 'assistantFormat') void saveAssistant();
    return; // text fields are saved while typing
  }
  if (target === slmBox && slmBox.checked && !confirmDownload(selectedModel())) slmBox.checked = false;
  if (target instanceof HTMLInputElement && target.name === 'slmModel') {
    if (slmBox.checked && !confirmDownload(selectedModel())) radios.get(lastModel)!.checked = true;
    lastModel = selectedModel();
  }
  syncModelState();
  // A new language re-renders the page in it.
  if (target instanceof HTMLInputElement && target.name === 'language') void save().then(() => location.reload());
  else void save();
});

let typingTimer: ReturnType<typeof setTimeout> | undefined;
for (const field of [compileFlags, fontFamily]) {
  field.addEventListener('input', () => {
    clearTimeout(typingTimer);
    typingTimer = setTimeout(save, 600);
  });
}

let assistantTimer: ReturnType<typeof setTimeout> | undefined;
for (const field of assistantTextFields) {
  field.addEventListener('input', () => {
    clearTimeout(assistantTimer);
    assistantTimer = setTimeout(saveAssistant, 600);
  });
}

assistantGrant.addEventListener('click', () => void requestAccess());

$<HTMLButtonElement>('assistantLoadModels').addEventListener('click', async () => {
  // permissions.request needs the click's user gesture, so it comes before any other await. It resolves right away,
  // without a prompt, when the host is already granted.
  if (!(await requestAccess())) return;
  inlineStatus(assistantModelsStatus, '…');
  try {
    const ids = await listModels(assistantUrl.value, assistantKey.value);
    assistantModels.replaceChildren(...ids.map((id) => Object.assign(document.createElement('option'), { value: id })));
    inlineStatus(assistantModelsStatus, t('options.assistantModelsLoaded', ids.length));
    if (!assistantModel.value && ids.length) {
      assistantModel.value = ids[0];
      void saveAssistant();
    }
    assistantModel.focus();
  } catch (err) {
    inlineStatus(
      assistantModelsStatus,
      t('options.assistantModelsFailed', String((err as Error)?.message ?? err)),
      true,
    );
  }
});

$<HTMLButtonElement>('assistantResetPrompt').addEventListener('click', () => {
  assistantPrompt.value = DEFAULT_PROMPT;
  void saveAssistant();
});

$<HTMLButtonElement>('resetFlags').addEventListener('click', () => {
  compileFlags.value = DEFAULT_SETTINGS.compileFlags.join('\n');
  void save();
});

render(initial);
renderAssistant(initialAssistant);
void syncAccess();
if (loadError) setStatus(t('options.loadFailed', String(loadError)), true);
