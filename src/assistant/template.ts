// The AI assistant's prompt template. The user's template is sent to the model as is, with only its
// {{variables}} filled in: no hidden system prompt, no wrapper. Even the edit protocol (<new_code>, see edit.ts)
// lives in the editable default below, so whatever the user writes is exactly what the model reads.
// Pure (no browser APIs), so unit tests can import it.

/** Values for the template's {{variables}}, collected from the page by the content script. */
export interface PromptVars {
  /** The full editor text. */
  code: string;
  /** The page's result area (output of the last RUN). */
  console: string;
  /** The problem statement as Markdown. */
  question: string;
  /** The problem title. */
  title: string;
  /** The selected text, or empty. */
  selection: string;
  /** 1-based line ranges the exercise locks, e.g. "1-3, 10", or "none". */
  lockedLines: string;
  /** The UI language, e.g. "English". */
  language: string;
}

export const PROMPT_VARIABLES = [
  'code',
  'console',
  'question',
  'title',
  'selection',
  'lockedLines',
  'language',
] as const satisfies readonly (keyof PromptVars)[];

/** Replaces each {{name}} (spaces allowed inside the braces) with its value; unknown names are left as written. */
export function renderPrompt(template: string, vars: PromptVars): string {
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, name: string) =>
    Object.hasOwn(vars, name) ? vars[name as keyof PromptVars] : whole,
  );
}

/** Formats locked line ranges (1-based, inclusive) for {{lockedLines}}. */
export function formatLockedLines(ranges: readonly { from: number; to: number }[]): string {
  if (!ranges.length) return 'none';
  return ranges.map((r) => (r.from === r.to ? `${r.from}` : `${r.from}-${r.to}`)).join(', ');
}

export const DEFAULT_PROMPT = `You are a C programming tutor helping a student with an exercise on CYCU CAL, a C programming judge.

The student may have left comments in the code that are meant for you: questions ("why does this loop never end?"), requests ("finish this function", "make this faster") or notes. Answer every such comment. When the student asks for a change, edit the code directly.

To edit the code, write the complete updated program between a <new_code> line and a </new_code> line, after your explanation. It replaces the whole editor content, so include every line, not just the changed part. Keep the student's code and comments that don't need to change. Only include <new_code> if you change something.

The exercise locks some lines (locked lines: {{lockedLines}}). Keep those lines exactly as they are, character for character, and on the same line numbers, or the edit is rejected.

Keep explanations short and to the point. Reply in {{language}}.

# Problem: {{title}}

{{question}}

# Current code

\`\`\`c
{{code}}
\`\`\`

# Selected code

{{selection}}

# Output of the last run

\`\`\`
{{console}}
\`\`\`
`;
