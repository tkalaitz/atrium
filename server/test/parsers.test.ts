import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseMentions } from '../src/mentions.js';
import { extractHandoffLines } from '../src/handoffs.js';

test('parseMentions: plain mentions', () => {
  assert.deepEqual(parseMentions('hey @claude and @codex, thoughts?').sort(), ['@claude', '@codex']);
});

test('parseMentions: code, quotes and blockquotes do not count', () => {
  assert.deepEqual(parseMentions('`@claude` ``@codex`` and ```\n@antigravity\n```'), []);
  assert.deepEqual(parseMentions('> @claude said so\n"ask @codex"'), []);
});

test('parseMentions: Handoff lines address a working session, not the room agent', () => {
  assert.deepEqual(parseMentions('Handoff @claude: fix it'), []);
  assert.deepEqual(parseMentions('**Handoff @claude**: fix it'), []);
});

test('handoffs: plain, list and bold forms', () => {
  assert.deepEqual(extractHandoffLines('Handoff @claude: add the retry test'), [
    { agent: 'claude', content: 'add the retry test' },
  ]);
  assert.deepEqual(extractHandoffLines('- Handoff @codex — review the diff'), [
    { agent: 'codex', content: 'review the diff' },
  ]);
  assert.deepEqual(extractHandoffLines('**Handoff @claude**: do X'), [{ agent: 'claude', content: 'do X' }]);
  assert.deepEqual(extractHandoffLines('**Handoff @claude:** do X'), [{ agent: 'claude', content: 'do X' }]);
  assert.deepEqual(extractHandoffLines('**Handoff @antigravity: do X**'), [{ agent: 'antigravity', content: 'do X' }]);
});

test('handoffs: glob patterns survive', () => {
  assert.deepEqual(extractHandoffLines('Handoff @claude: lint web/src/**/*.tsx'), [
    { agent: 'claude', content: 'lint web/src/**/*.tsx' },
  ]);
  assert.deepEqual(extractHandoffLines('**Handoff @claude**: format src/**'), [
    { agent: 'claude', content: 'format src/**' },
  ]);
});

test('handoffs: ignored inside code blocks and quotes', () => {
  assert.deepEqual(extractHandoffLines('```\nHandoff @claude: nope\n```'), []);
  assert.deepEqual(extractHandoffLines('> Handoff @claude: nope'), []);
});
