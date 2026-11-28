import test from 'node:test';
import assert from 'node:assert/strict';
import { applyHunks, diffLines, matchTrailingNewline, parseReply } from '../edit.ts';

test('parseReply: plain answer without code', () => {
  assert.deepEqual(parseReply('  Because i is never incremented.\n'), {
    text: 'Because i is never incremented.',
    code: null,
    writingCode: false,
  });
});

test('parseReply: splits out the code block, strips a fence inside it', () => {
  const r = parseReply('Fixed it.\n<new_code>\n```c\nint main(void) {\n}\n```\n</new_code>\nDone.');
  assert.equal(r.code, 'int main(void) {\n}');
  assert.equal(r.text, 'Fixed it.\n\nDone.');
  assert.equal(r.writingCode, false);
});

test('parseReply: an unclosed block is still being written', () => {
  const r = parseReply('Here:\n<new_code>\nint ma');
  assert.deepEqual(r, { text: 'Here:', code: null, writingCode: true });
});

test('parseReply: the last block wins', () => {
  assert.equal(parseReply('<new_code>\na\n</new_code> then <new_code>\nb\n</new_code>').code, 'b');
});

const LOCKED = '#include <stdio.h>\n#include <stdlib.h>\n// locked\nint main(void) {\n\t\n\treturn 0;\n}\n';

function roundTrip(a: string, b: string) {
  const hunks = diffLines(a, b);
  assert.equal(applyHunks(a, hunks), b, JSON.stringify(hunks));
  return hunks;
}

test('diffLines: round-trips assorted edits', () => {
  const cases: [string, string][] = [
    ['', ''],
    ['', 'a\n'],
    ['a\n', ''],
    ['a\nb\nc\n', 'a\nx\nc\n'],
    ['a\nb\nc', 'a\nb\nc\nd'],
    ['a\nb\nc\n', 'b\nc\n'],
    ['a\nb\nc\n', 'z\na\nb\nc\n'],
    ['a\nb\nc\nd\ne\n', 'a\nB\nc\nD\ne\nf\n'],
    [LOCKED, LOCKED.replace('\t\n', '\tint a, b;\n\tscanf("%d %d", &a, &b);\n\tprintf("%d\\n", a + b);\n')],
  ];
  for (const [a, b] of cases) roundTrip(a, b);
  assert.deepEqual(diffLines('a\nb\n', 'a\nb\n'), []);
});

test('diffLines: unchanged locked head is left out of the hunks', () => {
  const next = LOCKED.replace('\t\n', '\tputs("hi");\n');
  const hunks = roundTrip(LOCKED, next);
  const lockEnd = LOCKED.indexOf('\nint main');
  assert.ok(
    hunks.every((h) => h.start > lockEnd),
    JSON.stringify(hunks),
  );
});

test('diffLines: a changed line keeps off the next line', () => {
  // Line 2 changes; the hunk must end before line 3 starts (a lock there would count as touched otherwise).
  const [h] = roundTrip('a\nb\nc\n', 'a\nB\nc\n');
  assert.deepEqual(h, { start: 2, end: 3, text: 'B' });
});

test('diffLines: inserted lines attach to the end of the line above', () => {
  const [h] = roundTrip('a\nc\n', 'a\nb\nc\n');
  assert.deepEqual(h, { start: 1, end: 1, text: '\nb' });
  const [d] = roundTrip('a\nb\nc\n', 'a\nc\n');
  assert.deepEqual(d, { start: 1, end: 3, text: '' });
});

test('matchTrailingNewline: follows the current text', () => {
  assert.equal(matchTrailingNewline('x\n', 'y'), 'y\n');
  assert.equal(matchTrailingNewline('x', 'y\n\n'), 'y');
  assert.equal(matchTrailingNewline('x\r\n', 'y\r\n'), 'y\r\n');
});
