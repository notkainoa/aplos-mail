import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CommandSpec } from './types';
import { context, wiredRegistry } from './testing';
import { DEFAULT_KEY_PREFS } from './types';

const markSeen: CommandSpec = {
  id: 'triage.markSeen',
  label: 'Mark seen',
  keys: [],
  contexts: ['global'],
  group: 'Actions',
};

test('a panel command is listed in the palette while its panel attaches a handler', () => {
  const registry = wiredRegistry();
  registry.setPanelCommands('triage', [markSeen]);
  const ids = () => registry.commandsForPalette(context(['global', 'list'])).map(e => e.id);
  assert.ok(!ids().includes('triage.markSeen'));
  const detach = registry.attach('triage.markSeen', { run: () => undefined });
  assert.ok(ids().includes('triage.markSeen'));
  detach();
  assert.ok(!ids().includes('triage.markSeen'));
});

test('the keymap binds a panel command once it is installed, and flags it once it is gone', () => {
  const registry = wiredRegistry();
  const prefs = { ...DEFAULT_KEY_PREFS, keymap: { 'triage.markSeen': ['alt+m'] } };
  assert.deepEqual(
    registry.configure(prefs).map(i => [i.commandId, i.reason]),
    [['triage.markSeen', 'unknownCommand']],
  );
  assert.deepEqual(registry.setPanelCommands('triage', [markSeen]), []);
  assert.equal(registry.describeKeys('triage.markSeen'), '⌥M');
  const issues = registry.setPanelCommands('triage', []);
  assert.deepEqual(
    issues.map(i => [i.commandId, i.reason]),
    [['triage.markSeen', 'unknownCommand']],
  );
  assert.equal(registry.get('triage.markSeen'), undefined);
});

test('a panel command must carry its panel prefix and never take a core id or key', () => {
  const registry = wiredRegistry();
  assert.throws(() => registry.setPanelCommands('triage', [{ ...markSeen, id: 'other.markSeen' }]));
  assert.throws(() => registry.setPanelCommands('mail', [{ ...markSeen, id: 'mail.done' }]));
  assert.throws(() => registry.setPanelCommands('triage', [{ ...markSeen, keys: ['meta+k'] }]));
  assert.equal(registry.get('triage.markSeen'), undefined);
});
