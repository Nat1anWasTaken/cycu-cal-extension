# AGENTS.md

This file provides guidance to coding agents working with code in this repository.

## What this is

A Manifest V3 Chrome/Brave extension that replaces the Ace code editor on CYCU CAL topic pages (`*://*/cal/topic/*`) with Monaco, adding C language support from clangd compiled to WebAssembly and optional local AI ghost-text completion (Qwen2.5-Coder via wllama). Everything runs inside the browser.

## Commands

Requires Node 24+ and pnpm.

```sh
pnpm dev            # build to dist/ and rebuild on change (load dist/ as an unpacked extension)
pnpm build          # build to dist/ (first run downloads clangd into vendor/, ~127 MB)
pnpm package        # build + zip to release/
pnpm package:offline-0.5b / package:offline-1.5b   # zip with model weights bundled
pnpm package:all    # all three zips above
pnpm typecheck      # tsc --noEmit
pnpm format         # prettier --write (format:check runs in CI)
pnpm test           # node --test src/**/__tests__/*.test.ts
node --test src/lsp/__tests__/convert.test.ts       # single test file
```

CI (`.github/workflows/build.yml`) runs `format:check`, `typecheck` and the three package builds. Every push to `main` publishes a GitHub release tagged `<UTC date>-<short sha>`.

`OUT_DIR=<dir>` redirects the build output, so parallel builds or e2e runs don't clobber `dist/`. `HARNESS=1` also injects the content scripts into the local test harness.

### Unit tests

Unit tests run in plain Node with type stripping, with no bundler. Any module a test imports must have no runtime imports of Monaco, `chrome.*` or other browser-only code, and relative imports between such modules use explicit `.ts` extensions (for example `src/shared/i18n.ts`). Pure logic is kept in modules like this on purpose: `lsp/client.ts`, `lsp/features/convert.ts`, `content/markdown.ts`, `slm/fim.ts`, `shared/i18n.ts` and `assistant/{api,edit,template}.ts`.

### E2E tests (macOS, Brave)

The `scripts/e2e-*.mjs` scripts each build into their own `/tmp/cal-dist-*` directory, launch a separate headless Brave with a fresh profile and drive it over CDP. They print PASS/FAIL lines. `SKIP_BUILD=1` reuses an existing build, and `BRAVE=` / `BROWSER=` overrides the browser path.

- `e2e-page.mjs`: Monaco-over-Ace integration against the local harness (`test/harness/serve.mjs` mocks a topic page at `http://localhost:5179/cal/topic/1001`, plus HTTPS on 5443).
- `e2e-lsp.mjs`: LSP providers against real clangd.
- `e2e-runtime.mjs`: background → offscreen → clangd worker.
- `e2e-slm.mjs`: real model inference (`MODEL=`, `OFFLINE=1`).

The e2e scripts never touch the real site or port 9222.

## Architecture

All cross-context message types live in `src/shared/protocol.ts`, so read that file first. The contexts are:

1. **MAIN-world content script** (`src/content/main-world.ts`) talks to the page's own Ace instance. **Ace stays the source of truth**, because the site's RUN button, draft autosave, reset and locked lines all read or write Ace. The page declares top-level `let editor, Range, arr2, arrE`. These are global lexical bindings that are referenced by bare name, so never declare locals with those names in that file.
2. **ISOLATED-world content script** (`src/content/index.ts`) loads settings and sets the UI locale, then dynamically imports `src/content/app.ts`, which mounts Monaco over the hidden Ace and wires up the toolbar, the lock guard, LSP and SLM. It talks to MAIN through `window.postMessage` envelopes tagged `BRIDGE_TAG`. If anything fails (no Ace, a timeout, Monaco fails to mount), it leaves the page untouched.
   - **Monaco → Ace sync** (`content/ace-sync.ts`) is debounced while typing, but it must be _synchronous_ before RUN, because the page reads `editor.getValue()` in the same task as the click. It dispatches a `FLUSH_EVENT` CustomEvent on `document` for this, since DOM events dispatch synchronously across worlds.
   - **Copy question** (`content/copy-question.ts`) adds a "Copy" button to the question (`#ins`, the scrolling child of `#instruction`) that copies the title and statement as Markdown (`content/markdown.ts`). The formulas are MathJax output, so it first dispatches `MATH_TEX_EVENT`, and main-world tags each `mjx-container` with its TeX source.
   - **AI assistant** (`content/assistant.ts`) adds an "AI" button at the top right of the Monaco host and a panel for the streamed reply. It collects the prompt variables (`PromptVars` in `assistant/template.ts`: code, the `#theResult` output, the question, selection, locked lines, UI language) and sends them to the background over an `ASSISTANT_PORT` Port. When the reply carries a program between `<new_code>` and `</new_code>` (`assistant/edit.ts`), `app.ts` diffs it against the editor line by line and applies only the changed hunks as one undo step. If any hunk touches a lock, the whole edit is refused.
   - **Locks** (`editor/locks.ts`) copy the site's Ace rule for locked regions exactly. Key events are intercepted, and as a safety net, content changes that touch a lock are reverted.
   - **Page theme** (`content/theme.ts` + `theme.css`) is a separate content script that runs at `document_start` on every `/cal/*` page (and the change-password page), not just topic pages. It sets `html[data-cal-theme]`, and in dark mode also `data-bs-theme="dark"` so Bootstrap 5.3's own dark rules apply. `theme.css` overrides the colors the site hardcodes outside Bootstrap, with every rule scoped under `html[data-cal-theme='dark']`. `chrome.storage` is async-only, so the last resolved theme is cached in the site's `localStorage` (`THEME_CACHE_KEY`) and applied synchronously, so there is no light flash. Because the matches cover any host, nothing is applied or cached until the page is confirmed to be CAL (`#left` + `MarkDownStyle.css`, or the editor). The page `theme` setting is `'light' | 'dark' | 'auto'`. Monaco has its own `editorTheme`: one of its built-in themes (`vs`, `vs-dark`, `hc-light`, `hc-black`), or `'page'` to follow the page theme. Both are resolved in `shared/theme.ts`, and `monaco-setup.ts` defines a `cal-<built-in>` theme for each one, which only adds clangd's semantic token colors.
3. **Background service worker** (`src/background.ts`) creates the offscreen document on request (`ensureOffscreen`), opens the options page, and runs AI assistant requests. It reads `AssistantConfig` (`shared/assistant-config.ts`, kept in `chrome.storage.local` so the API key isn't synced and long prompts fit), fills in the user's prompt template and streams the reply from the OpenAI-compatible API (`assistant/api.ts`, Chat Completions or Responses). The API's host is an `optional_host_permissions` grant that the options page requests (it needs a click). Requests come from the background because extension host permissions skip CORS.
4. **Offscreen document** (`src/offscreen/`) is cross-origin isolated (the manifest sets COOP/COEP) so that clangd can use pthreads. Content scripts connect to it directly over `chrome.runtime` Ports (`LSP_PORT`, `SLM_PORT`).
   - `lsp-host.ts` multiplexes every tab onto **one shared clangd worker**. It rewrites request ids, sends only the first `initialize` to clangd, routes diagnostics to the port that owns the URI, serves the custom `cal/readFile` method from the Emscripten FS, and shuts clangd down when idle.
   - `slm/host.ts` runs one wllama instance for all tabs. Models are downloaded from Hugging Face (pinned revision and SHA-256 in `protocol.ts`) and cached in OPFS, or read from the package in offline builds (`__BUNDLED_MODELS__`, see `shared/bundle.ts`).
5. **Options page** (`src/options/`) edits `Settings` (`shared/settings.ts`), which are stored in `chrome.storage.sync`.

**LSP layer (`src/lsp/`).** `monaco-bridge.ts` owns the connection: it reconnects with backoff, keeps document sync full and debounced, and gives each document its own `file:///workspace/<topic>-<random>.c` URI. Each file in `features/` exports `register(ctx: FeatureContext)` and maps to a toggleable `FeatureId` in settings. `lsp/index.ts` wires them together. LSP↔Monaco type conversion lives in `features/convert.ts`.

**SLM product rule.** The FIM prompt (`slm/fim.ts`) is built **only** from the editor text before and after the cursor. Never send the problem statement or any other page content to the model.

**AI assistant product rule.** The user's prompt is sent **exactly as written**, as a single user message with only its `{{variables}}` filled in. Never add a system prompt, a wrapper or restrictions around it. Letting experienced students have the model solve the exercise is intended. The edit protocol (`<new_code>`) lives in the editable default prompt, not in hidden text. The one hard rule is in the code: edits that touch locked lines are never applied.

**Build (`scripts/build.mjs`).** Content scripts can't be ES modules, so `main-world`, `content` and the Monaco `editor.worker` are built as self-contained IIFE bundles, with assets inlined because content-script CSS resolves URLs against the page. Background, offscreen and options are a normal multi-page Vite ES build. The build also copies the clangd and wllama wasm, writes `dist/manifest.json` with the version taken from `package.json`, and generates `_locales/` from the TypeScript locale tables. Heavy binaries are fetched by `scripts/fetch-vendor.mjs` into the gitignored `vendor/`, pinned by SHA-256.

**i18n.** UI strings live in `src/shared/locales/{en,zh-TW}.ts` and are read through `t()` from `shared/i18n.ts`. `en.ts` defines the `Messages` type, so both files must define every key. Manifest strings (`extName`, `extDescription`) come from the same tables. Monaco's own strings are switched in `editor/nls.ts`, which must be imported before any Monaco module. The locale comes from the `language` setting (`'auto'` follows the browser's UI language), and settings load asynchronously: the content script sets the locale before it imports Monaco, and the options page before it renders. The offscreen document and workers can't read settings, so content scripts send the locale in the LSP `hello` and SLM `load` messages, and the LSP host passes it to the clangd worker in `start`.

## Style

The repo is formatted with Prettier (single quotes, `printWidth` 120). Commits follow Conventional Commits (`feat(i18n): …`, `test(e2e): …`, `build: …`).
