import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PROMPT, PROMPT_VARIABLES, formatLockedLines, renderPrompt, type PromptVars } from '../template.ts';

const vars: PromptVars = {
  code: 'int main(void) {}',
  console: 'ok',
  question: 'Add two numbers.',
  title: '1001',
  selection: '',
  lockedLines: '1-3',
  language: 'English',
};

test('renderPrompt: fills known variables, keeps unknown ones', () => {
  assert.equal(renderPrompt('{{ title }}: {{code}} {{nope}}', vars), '1001: int main(void) {} {{nope}}');
});

test('renderPrompt: values are inserted literally', () => {
  assert.equal(renderPrompt('{{code}}', { ...vars, code: '$& $1 {{title}}' }), '$& $1 {{title}}');
});

test('the default prompt uses every variable and leaves none behind', () => {
  for (const v of PROMPT_VARIABLES) assert.ok(DEFAULT_PROMPT.includes(`{{${v}}}`), v);
  assert.doesNotMatch(renderPrompt(DEFAULT_PROMPT, vars), /\{\{/);
});

test('formatLockedLines', () => {
  assert.equal(formatLockedLines([]), 'none');
  assert.equal(
    formatLockedLines([
      { from: 1, to: 3 },
      { from: 9, to: 9 },
    ]),
    '1-3, 9',
  );
});
