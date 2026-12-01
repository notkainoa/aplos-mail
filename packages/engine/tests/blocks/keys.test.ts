import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  CORE_COMMANDS,
  CORE_COMMAND_MAP,
  canonicalChord,
  checkKeys,
  formatChord,
  type CommandEntry,
} from '../../src/blocks/check';
import type { KeysBlock } from '../../src/blocks/types';

const BASE_GLOBAL = {
  Escape: 'nav.back',
  'meta+k': 'app.palette',
} as const;

test('CORE_COMMANDS stays in sync with the desktop command catalog', () => {
  const catalogDir = join(
    import.meta.dirname,
    '../../../../apps/desktop/src/renderer/commands/catalog',
  );
  const catalogIds: string[] = [];
  for (const file of readdirSync(catalogDir).filter(f => f.endsWith('.ts'))) {
    const src = readFileSync(join(catalogDir, file), 'utf8');
    for (const match of src.matchAll(/\bid:\s*'([^']+)'/g)) {
      catalogIds.push(match[1]);
    }
  }
  assert.deepEqual(CORE_COMMANDS.map(c => c.id).sort(), [...new Set(catalogIds)].sort());
  assert.equal(CORE_COMMAND_MAP.size, CORE_COMMANDS.length);
});

test('a valid keys block with Esc, ⌘K, tap and hold bindings passes', () => {
  const block: KeysBlock = {
    bindings: {
      global: { ...BASE_GLOBAL, c: 'mail.compose', '/': 'nav.search' },
      list: { e: 'mail.done', r: 'mail.reply', 'hold r': 'mail.dictateReply' },
      calendar: { e: 'calendar.edit' },
      compose: { Escape: 'compose.close', 'meta+Enter': 'compose.send' },
    },
  };
  const result = checkKeys(block);
  assert.equal(result.ok, true, result.reasons.join('\n'));
  assert.deepEqual(result.issues, []);
  assert.equal(result.bindings.list?.['r'], 'mail.reply');
  assert.equal(result.bindings.list?.['hold r'], 'mail.dictateReply');
  assert.equal(result.bindings.calendar?.['e'], 'calendar.edit');
});

test('unknown commands are skipped and named in plain reasons', () => {
  const block: KeysBlock = {
    bindings: {
      global: { ...BASE_GLOBAL },
      list: { e: 'mail.done', q: 'mail.teleport' },
    },
  };
  const result = checkKeys(block);
  assert.equal(result.ok, false);
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0].kind, 'unknownCommand');
  assert.equal(result.issues[0].context, 'list');
  assert.equal(result.issues[0].key, 'q');
  assert.match(result.reasons[0], /unknown command "mail\.teleport"/);
  assert.equal(result.bindings.list?.['e'], 'mail.done');
  assert.equal(result.bindings.list?.['q'], undefined);
});

test('a key used twice in one context (different spellings) is skipped and named', () => {
  const block: KeysBlock = {
    bindings: {
      global: { ...BASE_GLOBAL },
      compose: {
        'meta+shift+c': 'compose.ccBcc',
        'shift+meta+c': 'compose.attach',
        'meta+b': 'compose.bold',
      },
      list: {
        e: 'mail.done',
        E: 'mail.later',
      },
    },
  };
  const result = checkKeys(block);
  assert.equal(result.ok, false);
  assert.equal(result.issues.length, 2);

  const composeDup = result.issues.find(i => i.context === 'compose');
  assert.ok(composeDup);
  assert.equal(composeDup.kind, 'duplicateKey');
  assert.equal(composeDup.key, 'shift+meta+c');
  assert.deepEqual(composeDup.commands, ['compose.ccBcc', 'compose.attach']);
  assert.match(composeDup.reason, /In compose, ⌘⇧C is used twice/);
  assert.equal(result.bindings.compose?.['shift+meta+c'], undefined);
  assert.equal(result.bindings.compose?.['meta+b'], 'compose.bold');

  const listDup = result.issues.find(i => i.context === 'list');
  assert.ok(listDup);
  assert.equal(listDup.kind, 'duplicateKey');
  assert.equal(listDup.key, 'e');
  assert.match(listDup.reason, /In list, E is used twice/);
  assert.equal(result.bindings.list, undefined);
});

test('Esc and ⌘K can never be unbound or rebound', () => {
  const missingBoth: KeysBlock = {
    bindings: { list: { e: 'mail.done' } },
  };
  const missingResult = checkKeys(missingBoth);
  assert.equal(missingResult.ok, false);
  assert.equal(missingResult.issues.length, 2);
  assert.ok(missingResult.reasons.some(r => r.includes('Esc can never be unbound')));
  assert.ok(missingResult.reasons.some(r => r.includes('⌘K can never be unbound')));

  const rebound: KeysBlock = {
    bindings: {
      global: { Escape: 'mail.compose', 'meta+k': 'mail.compose' },
      list: { 'meta+k': 'mail.done' },
    },
  };
  const reboundResult = checkKeys(rebound);
  assert.equal(reboundResult.ok, false);
  assert.equal(reboundResult.issues.length, 3);
  assert.ok(reboundResult.issues.every(i => i.kind === 'protectedKey'));
  assert.equal(reboundResult.bindings.global, undefined);
  assert.equal(reboundResult.bindings.list, undefined);
});

test('requireProtected: false allows partial overlays while still blocking protected rebinds', () => {
  const partial: KeysBlock = {
    bindings: { list: { e: 'mail.done' } },
  };
  assert.equal(checkKeys(partial, { requireProtected: false }).ok, true);

  const stealsPalette: KeysBlock = {
    bindings: { list: { 'meta+k': 'mail.done' } },
  };
  const res = checkKeys(stealsPalette, { requireProtected: false });
  assert.equal(res.ok, false);
  assert.equal(res.issues[0].kind, 'protectedKey');
});

test('panel commands added to the registry data are accepted', () => {
  const panelCommands: readonly CommandEntry[] = [
    ...CORE_COMMANDS,
    { id: 'soccer.schedule', label: 'Show soccer schedule', contexts: ['list'] },
  ];
  const block: KeysBlock = {
    bindings: {
      global: { ...BASE_GLOBAL },
      list: { g: 'soccer.schedule' },
    },
  };
  assert.equal(checkKeys(block).ok, false);
  const withPanel = checkKeys(block, { commands: panelCommands });
  assert.equal(withPanel.ok, true, withPanel.reasons.join('\n'));
  assert.equal(withPanel.bindings.list?.['g'], 'soccer.schedule');
});

test('canonicalChord and formatChord normalize and display chords cleanly', () => {
  assert.equal(canonicalChord('meta+alt+L'), 'alt+meta+l');
  assert.equal(canonicalChord('hold R'), 'hold r');
  assert.equal(canonicalChord('Esc'), 'Escape');
  assert.equal(formatChord('meta+k'), '⌘K');
  assert.equal(formatChord('alt+meta+l'), '⌘⌥L');
  assert.equal(formatChord('hold r'), 'Hold R');
  assert.equal(formatChord('Escape'), 'Esc');
  assert.equal(formatChord('ArrowDown'), '↓');
});
