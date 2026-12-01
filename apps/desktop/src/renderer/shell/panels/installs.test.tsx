import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { context, wiredRegistry } from '../../commands/testing';
import { AccessSheetView, type AccessSheetViewProps } from './AccessSheet';
import {
  actionsLine,
  askLine,
  checkInstalls,
  grantedRows,
  grantLine,
  grantOf,
  needsAccess,
  nextToAsk,
  panelCommandSpecs,
  showPanelsForTest,
  syncPanelCommands,
  type InstalledPanel,
} from './installs';

// A fake panel a coding agent wrote: made-up names only.

const MANIFEST = {
  name: 'triage',
  title: 'Triage board',
  mail: ['soccer', 'shipping'],
  depth: 'fullText',
  commands: [{ id: 'markSeen', label: 'Mark seen', contexts: ['list', 'nowhere'] }],
  irreversible: ['send'],
};
const GRANT = { mail: ['soccer'], depth: 'record', irreversible: [] };
const [PANEL] = checkInstalls({
  panels: [{ manifest: MANIFEST, source: 'user', grant: null, asksMore: false }],
});

test('every manifest and grant from main is checked again; a bad one is dropped', () => {
  const panels = checkInstalls({
    panels: [
      { manifest: MANIFEST, source: 'user', grant: GRANT, asksMore: false },
      { manifest: { ...MANIFEST, name: 'Bad Name' }, source: 'user', grant: null, asksMore: false },
      { manifest: MANIFEST, source: 'user', grant: { mail: 'everything' }, asksMore: false },
    ],
  });
  assert.equal(panels.length, 1);
  assert.deepEqual(panels[0]?.grant, GRANT);
});

test('the sheet asks once per ask: a new panel, then the same one asking for more', () => {
  const asked = new Set<string>();
  assert.equal(needsAccess(PANEL!), true);
  assert.equal(nextToAsk([PANEL!], asked), PANEL);
  assert.equal(nextToAsk([PANEL!], asked), undefined, 'Not now is not asked again this run');
  const granted: InstalledPanel = { ...PANEL!, grant: GRANT as InstalledPanel['grant'] };
  assert.equal(needsAccess(granted), false);
  assert.equal(needsAccess({ ...granted, source: 'default', grant: null }), false);
  const more = {
    ...granted,
    asksMore: true,
    manifest: { ...granted.manifest, depth: 'record' as const },
  };
  assert.equal(nextToAsk([more], asked), more);
});

test('the choices narrow the grant: fewer sections, the record only, never more than asked', () => {
  const manifest = PANEL!.manifest;
  assert.deepEqual(grantOf(manifest, ['soccer'], 'record'), {
    mail: ['soccer'],
    depth: 'record',
    irreversible: ['send'],
  });
  assert.equal(grantOf(manifest, [], 'fullText'), undefined);
  assert.deepEqual(
    grantOf({ ...manifest, depth: 'record' }, ['soccer'], 'fullText')?.depth,
    'record',
  );
  assert.equal(
    askLine(manifest),
    'It asks for the soccer and shipping sections, with the full text.',
  );
  assert.equal(
    askLine({ ...manifest, mail: 'all', depth: 'record' }),
    'It asks for all your mail, record only.',
  );
  assert.equal(actionsLine(manifest), 'It may ask to send. Aplos asks you each time.');
});

const noop = () => undefined;
const view = (over: Partial<AccessSheetViewProps> = {}) =>
  renderToStaticMarkup(
    <AccessSheetView
      manifest={PANEL!.manifest}
      sections={['soccer', 'shipping']}
      depth="fullText"
      onSection={noop}
      onDepth={noop}
      onAdd={noop}
      onNotNow={noop}
      {...over}
    />,
  );

test('the access sheet names what the panel asks for and offers less', () => {
  const html = view();
  assert.match(html, /Add Triage board\?/);
  assert.match(html, /soccer/);
  assert.match(html, /shipping/);
  assert.match(html, /Record only/);
  assert.match(html, /Full text/);
  assert.match(html, /Add panel/);
  assert.doesNotMatch(view({ manifest: { ...PANEL!.manifest, depth: 'record' } }), /Full text/);
  assert.match(view({ sections: [] }), /disabled/);
});

test('a panel that may load lists its commands in the palette; revoked, they go', () => {
  const registry = wiredRegistry();
  const granted: InstalledPanel = { ...PANEL!, grant: GRANT as InstalledPanel['grant'] };
  assert.deepEqual(panelCommandSpecs(granted.manifest)[0]?.contexts, ['list']);
  const listed = () => registry.commandsForPalette(context(['global', 'list'])).map(e => e.id);
  let names = syncPanelCommands(registry, [PANEL!], new Set());
  assert.equal(registry.get('triage.markSeen'), undefined, 'not before you add it');
  names = syncPanelCommands(registry, [granted], names);
  registry.attach('triage.markSeen', { run: noop });
  assert.ok(listed().includes('triage.markSeen'));
  syncPanelCommands(registry, [PANEL!], names);
  assert.equal(registry.get('triage.markSeen'), undefined);
  assert.ok(!listed().includes('triage.markSeen'));
});

test('Settings lists your granted panels in plain words', () => {
  showPanelsForTest({
    panels: [
      { manifest: MANIFEST, source: 'user', grant: GRANT, asksMore: false },
      { manifest: { ...MANIFEST, name: 'waiting' }, source: 'user', grant: null, asksMore: false },
    ],
  });
  const rows = grantedRows();
  assert.deepEqual(rows, [
    { name: 'triage', title: 'Triage board', access: 'The soccer section, record only.' },
  ]);
  assert.equal(grantedRows(), rows, 'the same array until the panels change');
  assert.equal(
    grantLine({ mail: 'all', depth: 'fullText', irreversible: [] }),
    'All mail, with the full text.',
  );
  showPanelsForTest({ panels: [] });
});
