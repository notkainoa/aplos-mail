import test from 'node:test';
import assert from 'node:assert/strict';
import { PanelManifest, SectionName } from '../src/panels/manifest';
import {
  BlockOffer,
  CoreToPanel,
  PANEL_PROTOCOL_VERSION,
  PanelAction,
  PanelGrant,
  PanelOffer,
  PanelRecord,
  PanelToCore,
  RecordChange,
  type RsvpAnswer,
} from '../src/panels/protocol';
import { PAPER_COLOR_TOKENS } from '../src/panels/kit';

const v = PANEL_PROTOCOL_VERSION;

/** Our own Home (RETHINK.md Part 3 item 14): all mail, record only, nothing it can't undo. */
const home = {
  name: 'home',
  title: 'Home',
  mail: 'all',
  depth: 'record',
  commands: [{ id: 'nextSection', label: 'Next section', keys: ['Tab'], contexts: ['list'] }],
  irreversible: [],
};

test("our Home's manifest checks out", () => {
  assert.deepEqual(PanelManifest.parse(home), home);
  const soccer = { ...home, name: 'soccer', mail: ['soccer'], irreversible: ['send'] };
  assert.ok(PanelManifest.safeParse(soccer).success);
});

test('a manifest asking for an unknown access level does not', () => {
  assert.ok(!PanelManifest.safeParse({ ...home, depth: 'everything' }).success);
  assert.ok(!PanelManifest.safeParse({ ...home, mail: 'some' }).success);
  assert.ok(!PanelManifest.safeParse({ ...home, mail: [] }).success);
  assert.ok(!PanelManifest.safeParse({ ...home, irreversible: ['emptyTrash'] }).success);
  assert.ok(!PanelManifest.safeParse({ ...home, network: true }).success, 'unknown fields fail');
});

test('a section name is any name the block loader accepts, and nothing else', () => {
  for (const name of ['needsYou', 'Soccer', '2026', 'my_list', 'a-b', 'x'.repeat(64)])
    assert.ok(SectionName.safeParse(name).success, name);
  for (const name of ['', '_list', '-list', 'a.b', 'a|b', 'a b', 'x'.repeat(65)])
    assert.ok(!SectionName.safeParse(name).success, name);
});

test('a panel command cannot bind Esc or ⌘K', () => {
  for (const key of ['Escape', 'Esc', 'meta+k', 'Ctrl+K', 'cmd+k', 'Command+K', 'control+k']) {
    const commands = [{ id: 'grab', label: 'Grab', keys: [key] }];
    assert.ok(!PanelManifest.safeParse({ ...home, commands }).success, key);
  }
  const shifted = [{ id: 'grab', label: 'Grab', keys: ['meta+shift+k'] }];
  assert.ok(PanelManifest.safeParse({ ...home, commands: shifted }).success, '⌘⇧K is free');
});

test('two panel commands cannot share an id', () => {
  const commands = [
    { id: 'grab', label: 'Grab' },
    { id: 'grab', label: 'Grab again' },
  ];
  assert.ok(!PanelManifest.safeParse({ ...home, commands }).success);
});

const record: PanelRecord = {
  conversationId: 'acct-1:t-1',
  accountId: 'acct-1',
  decidedFrom: 'm-2',
  seenUpTo: 'm-1',
  job: 'update',
  kind: 'shipping',
  section: 'updates',
  treatment: 'brief',
  short: 'Your parcel arrives Thursday.',
  facts: [{ name: 'tracking number', value: 'ZX-0042-TEST' }],
  why: 'It tells you when a parcel arrives.',
  topics: [{ topic: 'soccer team', sure: false }],
  confidence: 0.91,
  sure: true,
  decidedBy: 'decisions',
  model: 'model-a',
  decidedAt: 1_764_000_000_000,
  headers: {
    from: { name: 'Parcel Desk', address: 'notices@shop.example' },
    subject: 'Your order is on its way',
    date: 1_764_000_000_000,
    unread: true,
    messageCount: 2,
  },
};
/** A conversation carrying an invitation, due and back from Later. */
const invited: PanelRecord = {
  ...record,
  conversationId: 'acct-1:t-2',
  job: 'ask',
  section: 'needsYou',
  due: { date: '2025-11-26', source: 'structured' },
  back: 1_764_050_000_000,
  invite: {
    title: 'Design review',
    start: { type: 'utc', utc: 1_764_200_000_000 },
    end: { type: 'utc', utc: 1_764_202_700_000 },
    allDay: false,
    location: 'Room 4',
    conference: { url: 'https://meet.example/abc', label: 'Meet' },
    organizer: {
      address: 'noor@team.example',
      name: 'Noor',
      response: 'accepted',
      organizer: true,
      self: false,
    },
    attendees: [
      { address: 'me@home.example', response: 'needsAction', organizer: false, self: true },
    ],
    answer: 'maybe',
    canAnswer: true,
  },
};
const offer = {
  scope: 'kind',
  kind: 'treatment',
  name: 'full-shipping',
  block: '{"match":{"kind":"shipping"},"show":"full"}',
} as const;
const theme = {
  scheme: 'light',
  colors: Object.fromEntries(PAPER_COLOR_TOKENS.map(token => [token, '#000000'])),
};
const keys = { bindings: [{ context: 'list', chord: 'e', command: 'mail.done' }] };
const id = 'op-1';
const conversationId = record.conversationId;

const panelToCore = [
  { v, type: 'hello', panel: 'home' },
  { v, type: 'readSection', req: 'r1', section: 'needsYou', after: 'c1', limit: 200 },
  { v, type: 'readConversation', req: 'r2', conversationId },
  { v, type: 'readKeys', req: 'r3' },
  { v, type: 'readTheme', req: 'r4' },
  { v, type: 'readText', req: 'r5', conversationId },
  { v, type: 'propose', id, action: { op: 'done', conversationId } },
  { v, type: 'propose', id, action: { op: 'later', conversationId, until: 1 } },
  { v, type: 'propose', id, action: { op: 'home', conversationId } },
  { v, type: 'propose', id, action: { op: 'read', conversationId, read: true } },
  { v, type: 'propose', id, action: { op: 'label', conversationId, add: ['l1'], remove: [] } },
  { v, type: 'propose', id, action: { op: 'trash', conversationId } },
  { v, type: 'propose', id, action: { op: 'correct', conversationId, section: 'needsYou' } },
  { v, type: 'propose', id, action: { op: 'send', draftId: 'd1' } },
  {
    v,
    type: 'propose',
    id,
    action: { op: 'forward', conversationId, to: [{ address: 'pat@team.test' }] },
  },
  { v, type: 'propose', id, action: { op: 'deleteForever', conversationId } },
  { v, type: 'propose', id, action: { op: 'acceptOffer', offer } },
  { v, type: 'propose', id, action: { op: 'rsvp', conversationId, answer: 'yes' } },
  { v, type: 'open', conversationId },
  { v, type: 'key', chord: 'c' },
  { v, type: 'key', chord: 'shift+r', conversationId },
  { v, type: 'key', chord: '#', conversationId, selectedIds: [conversationId, 'acct-1:t-2'] },
];

const coreToPanel = [
  {
    v,
    type: 'init',
    grant: { mail: 'all', depth: 'record', irreversible: [] },
    keys,
    theme,
    density: 'comfortable',
  },
  {
    v,
    type: 'init',
    grant: { mail: 'all', depth: 'record', irreversible: [] },
    keys,
    theme,
    density: 'comfortable',
    sections: ['needsYou', 'updates', 'newPeople', 'waitingOn', 'receipts'],
  },
  {
    v,
    type: 'init',
    grant: { mail: 'all', depth: 'record', irreversible: [], held: ['rsvp'] },
    keys,
    theme,
    density: 'comfortable',
    status: { state: 'backfilling', reason: 'Bringing in older mail.' },
  },
  { v, type: 'section', req: 'r1', section: 'updates', records: [record], next: 'c2' },
  { v, type: 'conversation', req: 'r2', record },
  { v, type: 'conversation', req: 'r2', record: invited },
  { v, type: 'keys', req: 'r3', keys },
  { v, type: 'keys', keys },
  { v, type: 'theme', req: 'r4', theme },
  {
    v,
    type: 'text',
    req: 'r5',
    conversationId,
    messages: [
      { messageId: 'm-2', from: { address: 'notices@shop.example' }, date: 1, text: 'Hi' },
    ],
  },
  { v, type: 'readRefused', req: 'r5', reason: 'This panel can see the record only.' },
  { v, type: 'confirmed', id },
  { v, type: 'confirmed', id, offers: [offer] },
  { v, type: 'refused', id, reason: "Couldn't mark Done." },
  {
    v,
    type: 'changed',
    changes: [
      { change: 'added', record },
      { change: 'moved', record, from: 'needsYou' },
      { change: 'removed', conversationId, section: 'updates' },
    ],
  },
  { v, type: 'command', command: 'nextSection' },
  { v, type: 'show', conversationId },
  { v, type: 'sections', sections: ['updates', 'needsYou'] },
  { v, type: 'sectionLabels', sectionLabels: { needsYou: 'Inbox' } },
  { v, type: 'readerClosed', conversationId },
  { v, type: 'status', status: { state: 'paused', reason: 'Gmail asked Aplos to slow down.' } },
  { v, type: 'status', status: { state: 'ready' } },
];

type Union = {
  _zod: { def: { options: { _zod: { def: { shape: Record<string, unknown> } } }[] } };
};
function kindsOf(union: unknown, key: string) {
  return (union as Union)._zod.def.options.map(option => {
    const literal = option._zod.def.shape[key] as { _zod: { def: { values: string[] } } };
    return literal._zod.def.values[0];
  });
}

function roundTrips(schema: { parse(value: unknown): unknown }, samples: unknown[]) {
  for (const sample of samples) {
    const wire = JSON.parse(JSON.stringify(sample));
    assert.deepEqual(schema.parse(wire), sample, JSON.stringify(sample).slice(0, 80));
  }
}

test('every protocol message kind round-trips through JSON', () => {
  roundTrips(PanelToCore, panelToCore);
  roundTrips(CoreToPanel, coreToPanel);
  const sent = (samples: unknown[], key: string) =>
    new Set(samples.map(s => (s as Record<string, unknown>)[key]));
  assert.deepEqual(new Set(kindsOf(PanelToCore, 'type')), sent(panelToCore, 'type'));
  assert.deepEqual(new Set(kindsOf(CoreToPanel, 'type')), sent(coreToPanel, 'type'));
  const actions = panelToCore.flatMap(m => ('action' in m ? [m.action] : []));
  assert.deepEqual(new Set(kindsOf(PanelAction, 'op')), sent(actions, 'op'));
  const changes = coreToPanel.flatMap(m => ('changes' in m ? m.changes : []));
  assert.deepEqual(new Set(kindsOf(RecordChange, 'change')), sent(changes, 'change'));
});

test('show names one conversation by id and carries nothing else', () => {
  const stray = { v, type: 'show', conversationId, html: '<p>Hi</p>', record };
  assert.deepEqual(CoreToPanel.parse(stray), { v, type: 'show', conversationId });
  assert.ok(!CoreToPanel.safeParse({ v, type: 'show' }).success);
  assert.ok(!CoreToPanel.safeParse({ v, type: 'show', conversationId: '' }).success);
  assert.ok(!CoreToPanel.safeParse({ v, type: 'show', conversationId: 'x'.repeat(5000) }).success);
});

test('the home order names sections, and nothing else', () => {
  assert.ok(!CoreToPanel.safeParse({ v, type: 'sections' }).success);
  assert.ok(!CoreToPanel.safeParse({ v, type: 'sections', sections: [''] }).success);
  assert.ok(!CoreToPanel.safeParse({ v, type: 'sections', sections: 'needsYou' }).success);
});

test('a panel answers an invitation only with Yes, Maybe or No, and holds it only by its manifest', () => {
  const rsvp = (answer: string) =>
    PanelAction.safeParse({ op: 'rsvp', conversationId, answer }).success;
  const answer: RsvpAnswer = 'maybe';
  assert.ok(rsvp(answer));
  assert.ok(!rsvp('accepted'), "the calendar's words are the core's to map");
  assert.ok(PanelManifest.safeParse({ ...home, held: ['rsvp'] }).success);
  assert.ok(!PanelManifest.safeParse({ ...home, held: ['send'] }).success, 'send is irreversible');
});

test('PanelRecord.due carries a LocalDate and DueSource, not an epoch number', () => {
  for (const source of ['user', 'structured', 'ai', 'calendar']) {
    const parsed = PanelRecord.safeParse({ ...record, due: { date: '2025-11-26', source } });
    assert.ok(parsed.success, source);
  }
  assert.ok(!PanelRecord.safeParse({ ...record, due: 1_764_100_000_000 }).success);
  assert.ok(
    !PanelRecord.safeParse({ ...record, due: { date: '2025-02-30', source: 'user' } }).success,
  );
  assert.ok(!PanelRecord.safeParse({ ...record, due: { date: '2025-11-26' } }).success);
});

test('a handed-on key keeps both conversationId and selectedIds within bounds', () => {
  const bulk = {
    v,
    type: 'key',
    chord: '#',
    conversationId,
    selectedIds: [conversationId, 'acct-1:t-2'],
  };
  assert.deepEqual(PanelToCore.parse(bulk), bulk);
  assert.ok(!PanelToCore.safeParse({ ...bulk, selectedIds: [''] }).success);
  const tooMany = Array.from({ length: 10_001 }, (_, i) => `acct-1:t-${i}`);
  assert.ok(!PanelToCore.safeParse({ ...bulk, selectedIds: tooMany }).success);
});

test('an accepted or confirmed panel offer is a non-empty treatment block, never a section move', () => {
  const accept = (o: unknown) => PanelAction.safeParse({ op: 'acceptOffer', offer: o }).success;
  const confirmed = (offers: unknown) =>
    CoreToPanel.safeParse({ v, type: 'confirmed', id, offers }).success;
  const sectionOffer = {
    scope: 'sender',
    kind: 'section',
    name: 'needsYou',
    block: '{"match":{"from":"noor@team.example"}}',
  };
  assert.ok(accept(offer));
  assert.ok(PanelOffer.safeParse(offer).success);
  assert.ok(confirmed([offer]));
  assert.ok(BlockOffer.safeParse(sectionOffer).success, 'Record/correct keeps section offers');
  assert.ok(!accept(sectionOffer), 'panels cannot accept section offers');
  assert.ok(!confirmed([sectionOffer]), 'core never sends section offers over the panel wall');
  assert.ok(!accept({ ...offer, scope: 'everyone' }));
  assert.ok(!accept({ ...offer, name: '../keys' }));
  assert.ok(!accept({ ...offer, block: '' }));
  assert.ok(!BlockOffer.safeParse({ ...sectionOffer, block: '' }).success);
  assert.ok(!confirmed([{ ...offer, block: '' }]));
  assert.ok(!accept({ ...offer, block: 'x'.repeat(10_001) }));
  assert.ok(!confirmed(Array.from({ length: 21 }, () => offer)));
});

test('PanelGrant.held enforces the held action list and length bound', () => {
  const base = { mail: 'all', depth: 'record', irreversible: [] };
  assert.ok(PanelGrant.safeParse({ ...base, held: [] }).success);
  assert.ok(PanelGrant.safeParse({ ...base, held: ['rsvp'] }).success);
  assert.ok(!PanelGrant.safeParse({ ...base, held: ['rsvp', 'rsvp'] }).success);
  assert.ok(!PanelGrant.safeParse({ ...base, held: ['send'] }).success);
});

test('a newer core may add a status state, and a panel still reads it', () => {
  const status = { state: 'resting', reason: 'Later.' };
  assert.ok(CoreToPanel.safeParse({ v, type: 'status', status }).success);
  assert.ok(!CoreToPanel.safeParse({ v, type: 'status' }).success);
});

test('a message with another version is refused', () => {
  assert.ok(!PanelToCore.safeParse({ v: 2, type: 'readKeys', req: 'r' }).success);
  assert.ok(!CoreToPanel.safeParse({ type: 'confirmed', id }).success);
});

test('PanelRecord.action carries a verified per-email primary action', () => {
  const withLink = {
    ...record,
    action: { kind: 'link', label: 'Open invite', url: 'https://invite.example/go' },
  };
  assert.deepEqual(PanelRecord.parse(withLink).action, withLink.action);
  const withCalendar = {
    ...record,
    action: { kind: 'calendar', label: 'Add to calendar' },
  };
  assert.deepEqual(PanelRecord.parse(withCalendar).action, withCalendar.action);
  assert.ok(
    !PanelRecord.safeParse({ ...record, action: { kind: 'link', label: 'x'.repeat(61) } }).success,
  );
});
