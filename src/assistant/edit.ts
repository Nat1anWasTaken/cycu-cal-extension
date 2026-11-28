// Turning the model's reply into an editor change. The reply carries the whole new program between
// <new_code> and </new_code> (the protocol the default prompt describes). Applying it as one full-text replace
// would touch the exercise's locked lines even when they are unchanged, so the new program is diffed against the
// current one line by line and only the changed hunks are applied: locked lines the model kept intact are never
// touched, and a hunk that does touch them is caught by the lock check before anything is applied.
// Pure (no browser APIs), so unit tests can import it.

const OPEN = '<new_code>';
const CLOSE = '</new_code>';

export interface ParsedReply {
  /** The reply without the code block, for display. */
  text: string;
  /** The new program, once its block is complete; null when the reply has none (yet). */
  code: string | null;
  /** True while a <new_code> block has been opened but not closed (the model is still writing code). */
  writingCode: boolean;
}

/** Splits a (possibly still streaming) reply into display text and the new program. The last block wins. */
export function parseReply(reply: string): ParsedReply {
  const open = reply.lastIndexOf(OPEN);
  if (open < 0) return { text: reply.trim(), code: null, writingCode: false };
  const before = reply.slice(0, open);
  const close = reply.indexOf(CLOSE, open + OPEN.length);
  if (close < 0) return { text: before.trim(), code: null, writingCode: true };
  const code = stripFence(reply.slice(open + OPEN.length, close));
  const after = reply.slice(close + CLOSE.length);
  return { text: `${before.trim()}\n\n${after.trim()}`.trim(), code, writingCode: false };
}

/** Removes the newline after the opening tag and an optional ``` fence models like to add inside the block. */
function stripFence(block: string): string {
  let s = block.replace(/^[ \t]*\r?\n/, '').replace(/\r?\n[ \t]*$/, '');
  const fenced = s.match(/^[ \t]*(`{3,})[^\n`]*\r?\n([\s\S]*?)\r?\n[ \t]*\1[ \t]*$/);
  if (fenced) s = fenced[2];
  return s.replace(/\r\n/g, '\n');
}

/** A replacement of `old.slice(start, end)` with `text`, in offsets into the old text. */
export interface Hunk {
  start: number;
  end: number;
  text: string;
}

/** Lines with their terminators, so joining them gives back the text exactly. */
function splitLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/**
 * The line hunks that turn `oldText` into `newText`, from a longest-common-subsequence diff. The hunks are in
 * order and don't overlap, so applying them all at once (as one Monaco edit batch) gives `newText`.
 */
export function diffLines(oldText: string, newText: string): Hunk[] {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  // Trim the common head and tail first: typical edits change a few lines, so the LCS table stays small.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const am = a.slice(head, a.length - tail);
  const bm = b.slice(head, b.length - tail);

  // lcs[i][j] = LCS length of am[i..] and bm[j..]
  const n = am.length;
  const m = bm.length;
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      lcs[i][j] = am[i] === bm[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);

  const offsets = [0];
  for (const line of a) offsets.push(offsets[offsets.length - 1] + line.length);

  const hunks: Hunk[] = [];
  let i = 0;
  let j = 0;
  let pending: { from: number; text: string } | null = null;
  const flush = (to: number) => {
    if (pending) hunks.push({ start: offsets[head + pending.from], end: offsets[head + to], text: pending.text });
    pending = null;
  };
  while (i < n || j < m) {
    if (i < n && j < m && am[i] === bm[j]) {
      flush(i);
      i++;
      j++;
    } else if (j < m && (i === n || lcs[i][j + 1] >= lcs[i + 1][j])) {
      pending ??= { from: i, text: '' };
      pending.text += bm[j++];
    } else {
      pending ??= { from: i, text: '' };
      i++;
    }
  }
  flush(i);
  return hunks.map((h) => tighten(oldText, h));
}

/**
 * Keeps a whole-line hunk off the lines around it. Locks use Ace's rule where touching counts, so a hunk that
 * replaces line 4 *including its newline* ends at the start of line 5 and would count as touching a lock that starts
 * there. Both texts end in a newline then, so it is dropped from both. A pure insertion or deletion of whole lines
 * is moved one character left instead (inserting "x\n" at the start of a line is the same as inserting "\nx" at the
 * end of the line before), which also keeps it off a lock that starts right below.
 */
function tighten(old: string, h: Hunk): Hunk {
  const removed = old.slice(h.start, h.end);
  if (removed.endsWith('\n') && h.text.endsWith('\n'))
    return { start: h.start, end: h.end - 1, text: h.text.slice(0, -1) };
  const insertOrDelete = (!removed && h.text.endsWith('\n')) || (!h.text && removed.endsWith('\n'));
  if (insertOrDelete && h.start > 0 && old[h.start - 1] === '\n')
    return { start: h.start - 1, end: h.end - 1, text: h.text && `\n${h.text.slice(0, -1)}` };
  return h;
}

/** Applies hunks from diffLines to the old text (what Monaco does with the same edits). */
export function applyHunks(oldText: string, hunks: readonly Hunk[]): string {
  let out = '';
  let at = 0;
  for (const h of hunks) {
    out += oldText.slice(at, h.start) + h.text;
    at = h.end;
  }
  return out + oldText.slice(at);
}

/** Gives `code` the same trailing newline as `current`, so a model dropping or adding one doesn't count as an edit. */
export function matchTrailingNewline(current: string, code: string): string {
  const body = code.replace(/(\r?\n)+$/, '');
  const trail = current.match(/(\r?\n)*$/)?.[0] ?? '';
  return body + trail;
}
