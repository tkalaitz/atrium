import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { resolveStrictlyInsideVault } from '../src/vault.js';
import { claudeSteps, codexSteps, jsonLines } from '../src/turnDetails.js';

test('vault: paths inside resolve, escapes are refused', () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'atrium-vault-')));
  const outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'atrium-outside-')));
  mkdirSync(path.join(root, 'Notes'));
  symlinkSync(outside, path.join(root, 'link'));

  assert.equal(resolveStrictlyInsideVault(root, 'Notes/a.md'), path.join(root, 'Notes/a.md'));
  assert.equal(resolveStrictlyInsideVault(root, 'new/dir/b.md'), path.join(root, 'new/dir/b.md'));
  assert.throws(() => resolveStrictlyInsideVault(root, '../x.md'), /outside/);
  assert.throws(() => resolveStrictlyInsideVault(root, 'Notes/../../x.md'), /outside/);
  assert.throws(() => resolveStrictlyInsideVault(root, '/etc/passwd'), /relative/);
  assert.throws(() => resolveStrictlyInsideVault(root, 'a\0.md'), /null byte/);
  assert.throws(() => resolveStrictlyInsideVault(root, 'link/secret.md'), /Symlink/);
});

test('jsonLines keeps whole JSON lines only', () => {
  assert.deepEqual(jsonLines('{"a":1}\nnoise\n{"b":\n{"c":3}'), [{ a: 1 }, { c: 3 }]);
});

test('claudeSteps: tool calls, with failed ones marked', () => {
  const lines = [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/p/src/a.ts' } }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't2', name: 'Grep', input: { pattern: 'x' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't2', is_error: true }] } },
  ];
  const steps = claudeSteps(lines, '/p');
  assert.equal(steps.length, 2);
  assert.equal(steps[0].ok, true);
  assert.match(steps[0].detail, /src\/a\.ts/);
  assert.equal(steps[1].ok, false);
});

test('codexSteps: unwraps shell commands and reads exit codes', () => {
  const steps = codexSteps(
    [
      { type: 'item.completed', item: { type: 'command_execution', command: '/bin/zsh -lc "rg foo"', exit_code: 0 } },
      { type: 'item.completed', item: { type: 'command_execution', command: 'false', exit_code: 1 } },
      { type: 'item.started', item: { type: 'command_execution', command: 'ignored' } },
    ],
    '/p',
  );
  assert.deepEqual(
    steps.map((s) => [s.tool, s.detail, s.ok]),
    [
      ['command', 'rg foo', true],
      ['command', 'false', false],
    ],
  );
});
