import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PanelManifest } from '@aplos/contract/panels/manifest';
import type { PanelRecord, RecordChange } from '@aplos/contract/panels/protocol';
import type { Draft, DraftFields, Message, ThreadAction } from '../../data';
import { attachmentsFit, panelAskCopy, type PanelAsk } from './confirm';
import {
  createAppPanelCore,
  FAILED,
  MAX_PANEL_OP_IDS,
  newestIds,
  NOT_YET,
  type AppPanelPorts,
  type HomePage,
} from './core';
import { DECLINED, NO_DELETE_YET, NO_DRAFT, TOO_MANY, TOO_MANY_ATTACHMENTS } from './irreversible';
import { createPanelWall, REFUSALS } from './wall';

function message(id: string): Message {
  return {
    id,
    threadId: 't1',
    accountId: 'acct-1',
    from: { name: 'Jordan Park', address: 'jordan@school.example' },
    to: [{ address: 'me@aplos.example' }],
    cc: [],
    subject: 'Field trip',
    snippet: `Snippet of ${id}`,
    date: 1_800_000_000_000,
  } as unknown as Message;
}

function draft(id: string): Draft {
  return {
    id,
    revision: 4,
    accountId: 'acct-1',
    mode: 'new',
    subject: 'Launch plan',
    to: [{ address: 'sam@team.example' }],
    cc: [{ address: 'kit@team.example' }],
    bcc: [{ address: 'lee@team.example' }],
  } as Draft;
}

function rec(id: string, section: string, short = 'A note from test.example'): PanelRecord {
  return {
    conversationId: id,
    accountId: 'acct-1',
    decidedFrom: `${id}-m1`,
    job: 'update',
    section,
    treatment: 'line',
    short,
  } as PanelRecord;
}

interface Fake extends AppPanelPorts {
  pages: HomePage[];
  records: Map<string, PanelRecord>;
  acts: [string, string, ThreadAction][];
  corrections: unknown[];
  homeCalls: unknown[];
  threads: Map<string, string[]>;
  bodies: Map<string, string>;
  drafts: Map<string, Draft>;
  asked: PanelAsk[];
  answer: boolean;
  saved: [string, DraftFields][];
  sent: [string, string, number][];
  fail?: Error;
  fire(): void;
}

function fakePorts(): Fake {
  let listener: (() => void) | undefined;
  const fake: Fake = {
    pages: [],
    records: new Map(),
    acts: [],
    corrections: [],
    homeCalls: [],
    threads: new Map(),
    bodies: new Map(),
    drafts: new Map(),
    asked: [],
    answer: true,
    saved: [],
    sent: [],
    async home(args) {
      fake.homeCalls.push(args);
      const index = args.after === undefined ? 0 : Number(args.after);
      return fake.pages[index] ?? { records: [] };
    },
    async get(id) {
      const found = fake.records.get(id);
      if (!found) throw new Error('not found');
      return found;
    },
    async correct(args) {
      fake.corrections.push(args);
    },
    async act(opId, id, action) {
      if (fake.fail) throw fake.fail;
      fake.acts.push([opId, id, action]);
    },
    subscribe(next) {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
    open: () => undefined,
    messageIds: async id => fake.threads.get(id) ?? [],
    messages: async ids => ids.map(message),
    async body(id) {
      const text = fake.bodies.get(id);
      if (text === undefined) throw new Error('no body');
      return text;
    },
    draft: async id => fake.drafts.get(id),
    async saveDraft(opId, fields) {
      fake.saved.push([opId, fields]);
      return { ...draft('d-fwd'), ...fields, revision: 1 } as Draft;
    },
    async send(opId, draftId, revision) {
      fake.sent.push([opId, draftId, revision]);
    },
    async ask(ask) {
      fake.asked.push(ask);
      return fake.answer;
    },
    fire: () => listener?.(),
  };
  return fake;
}

test('a section reads Home pages and keeps only that section, behind a cursor that names nothing', async () => {
  const ports = fakePorts();
  ports.pages = [
    { records: [rec('c1', 'Updates')], next: '1' },
    { records: [rec('c2', 'Receipts'), rec('c3', 'Receipts')], next: '2' },
    { records: [rec('c4', 'Updates')] },
  ];
  const core = createAppPanelCore(ports);
  const first = await core.readSection('Receipts', undefined, 5_000);
  assert.deepEqual(
    first.records.map(r => r.conversationId),
    ['c2', 'c3'],
  );
  assert.ok(first.next !== undefined && first.next !== '2', 'the panel never sees Home’s cursor');
  const last = await core.readSection('Receipts', first.next, 50);
  assert.deepEqual(last, { records: [] });
  assert.deepEqual(ports.homeCalls, [
    { limit: 1_000 },
    { after: '1', limit: 1_000 },
    { after: '2', limit: 50 },
  ]);
  assert.deepEqual(await core.readSection('Receipts', 'Updates|1|c4', 50), { records: [] });
  assert.equal(ports.homeCalls.length, 3, 'a made-up cursor reads nothing');
});

test('a proposed change goes through Thread/act with the panel’s id; a refusal carries the reason', async () => {
  const ports = fakePorts();
  const core = createAppPanelCore(ports);
  assert.deepEqual(await core.apply('op-1', { op: 'done', conversationId: 'c1' }), { ok: true });
  assert.deepEqual(await core.apply('op-2', { op: 'home', conversationId: 'c1' }), { ok: true });
  assert.deepEqual(await core.apply('op-3', { op: 'read', conversationId: 'c1', read: false }), {
    ok: true,
  });
  assert.deepEqual(
    ports.acts.map(([, id, action]) => [id, action]),
    [
      ['c1', { type: 'done' }],
      ['c1', { type: 'restore' }],
      ['c1', { type: 'unread' }],
    ],
  );
  ports.fail = new Error('The provider said no.');
  assert.deepEqual(await core.apply('op-4', { op: 'trash', conversationId: 'c1' }), {
    ok: false,
    reason: 'The provider said no.',
  });
});

test('each frame’s proposals get fresh engine ids, so a reloaded panel’s op-1 is a new change', async () => {
  const ports = fakePorts();
  const first = createAppPanelCore(ports);
  await first.apply('op-1', { op: 'done', conversationId: 'c1' });
  await first.apply('op-1', { op: 'done', conversationId: 'c1' });
  await createAppPanelCore(ports).apply('op-1', { op: 'done', conversationId: 'c1' });
  const [a, retry, reloaded] = ports.acts.map(([opId]) => opId);
  assert.equal(a, retry, 'a retry keeps its id');
  assert.notEqual(a, reloaded);
  assert.notEqual(a, 'op-1');
});

test('full text is each message’s plain text, oldest first, with its snippet when the body can’t be read', async () => {
  const ports = fakePorts();
  ports.threads.set('c1', ['m1', 'm2']);
  ports.bodies.set('m1', 'See you at nine.');
  const text = await createAppPanelCore(ports).text('c1');
  assert.deepEqual(text, [
    {
      messageId: 'm1',
      from: { name: 'Jordan Park', address: 'jordan@school.example' },
      date: 1_800_000_000_000,
      text: 'See you at nine.',
    },
    {
      messageId: 'm2',
      from: { name: 'Jordan Park', address: 'jordan@school.example' },
      date: 1_800_000_000_000,
      text: 'Snippet of m2',
    },
  ]);
});

const EVERYONE = ['sam@team.example', 'kit@team.example', 'lee@team.example'];

test('a send asks you first and sends the draft’s revision only after your yes', async () => {
  const ports = fakePorts();
  ports.drafts.set('d1', draft('d1'));
  const core = createAppPanelCore(ports, 'Test board');
  ports.answer = false;
  assert.deepEqual(await core.apply('op-1', { op: 'send', draftId: 'd1' }), {
    ok: false,
    reason: DECLINED.send,
  });
  assert.equal(ports.sent.length, 0, 'no is nothing sent');
  ports.answer = true;
  assert.deepEqual(await core.apply('op-1', { op: 'send', draftId: 'd1' }), { ok: true });
  assert.deepEqual(ports.asked, [
    { op: 'send', panel: 'Test board', subject: 'Launch plan', to: EVERYONE },
    { op: 'send', panel: 'Test board', subject: 'Launch plan', to: EVERYONE },
  ]);
  assert.equal(ports.sent.length, 1);
  assert.deepEqual(ports.sent[0]!.slice(1), ['d1', 4]);
  assert.deepEqual(await core.apply('op-2', { op: 'send', draftId: 'gone' }), {
    ok: false,
    reason: NO_DRAFT,
  });
  assert.equal(ports.asked.length, 2, 'a missing draft never asks');
});

test('a forward asks, then writes a forward of the newest message and sends it', async () => {
  const ports = fakePorts();
  ports.threads.set('c1', ['m1', 'm2']);
  ports.bodies.set('m2', 'The bus leaves at nine.');
  const core = createAppPanelCore(ports, 'Test board');
  const to = [{ address: 'parent@home.example' }];
  assert.deepEqual(await core.apply('op-1', { op: 'forward', conversationId: 'c1', to }), {
    ok: true,
  });
  assert.deepEqual(ports.asked, [
    { op: 'forward', panel: 'Test board', subject: 'Field trip', to: ['parent@home.example'] },
  ]);
  const [[, fields]] = ports.saved as [[string, DraftFields]];
  assert.equal(fields.mode, 'forward');
  assert.equal(fields.replyToMessageId, 'm2');
  assert.equal(fields.subject, 'Fwd: Field trip');
  assert.deepEqual(fields.to, to);
  assert.match(fields.html, /The bus leaves at nine\./);
  assert.deepEqual(ports.sent[0]!.slice(1), ['d-fwd', 1]);
});

test('a Retry that changes the recipients never replays the earlier forward’s draft or send', async () => {
  const ports = fakePorts();
  ports.threads.set('c1', ['m1']);
  const core = createAppPanelCore(ports, 'Test board');
  await core.apply('op-1', {
    op: 'forward',
    conversationId: 'c1',
    to: [{ address: 'a@x.example' }],
  });
  await core.apply('op-1', {
    op: 'forward',
    conversationId: 'c1',
    to: [{ address: 'b@x.example' }],
  });
  await core.apply('op-1', {
    op: 'forward',
    conversationId: 'c1',
    to: [{ address: 'b@x.example' }],
  });
  const [first, second, again] = ports.saved.map(([opId]) => opId);
  assert.notEqual(first, second, 'other recipients are another engine write');
  assert.equal(
    second,
    again,
    'the same approval keeps its id, so the engine never writes it twice',
  );
  assert.notEqual(ports.sent[0]![0], ports.sent[1]![0]);
});

test('full text reads a long thread’s newest messages, not its oldest page', async () => {
  const all = Array.from({ length: 450 }, (_, i) => `m${i}`);
  const calls: unknown[] = [];
  const ids = await newestIds(async args => {
    calls.push(args.anchor);
    const position = args.anchor?.position ?? 0;
    return { ids: all.slice(position, position + args.limit), position, total: all.length };
  }, 't1');
  assert.deepEqual(calls, [undefined, { position: 250 }]);
  assert.equal(ids[0], 'm250');
  assert.equal(ids.at(-1), 'm449');
});

test('a send to more recipients than the card can show is refused without a card', async () => {
  const ports = fakePorts();
  const crowd = Array.from({ length: 40 }, (_, i) => ({ address: `person${i}@team.example` }));
  ports.drafts.set('d1', { ...draft('d1'), cc: crowd });
  const core = createAppPanelCore(ports, 'Test board');
  const answer = await core.apply('op-9', { op: 'send', draftId: 'd1' });
  assert.deepEqual(answer, { ok: false, reason: TOO_MANY.send });
  assert.equal(ports.asked.length, 0);
  assert.equal(ports.sent.length, 0);
});

test('delete forever asks; no says so, and yes deletes nothing because the engine can’t yet', async () => {
  const ports = fakePorts();
  ports.records.set('c1', {
    ...rec('c1', 'Updates'),
    headers: { subject: 'Old receipt' },
  } as never);
  const core = createAppPanelCore(ports, 'Test board');
  ports.answer = false;
  assert.deepEqual(await core.apply('op-1', { op: 'deleteForever', conversationId: 'c1' }), {
    ok: false,
    reason: DECLINED.deleteForever,
  });
  ports.answer = true;
  assert.deepEqual(await core.apply('op-2', { op: 'deleteForever', conversationId: 'c1' }), {
    ok: false,
    reason: NO_DELETE_YET,
  });
  assert.equal(ports.asked[0]!.subject, 'Old receipt');
  assert.equal(ports.acts.length, 0);
});

test('a correction keeps the record’s current treatment when the panel names only a section', async () => {
  const ports = fakePorts();
  ports.records.set('c1', rec('c1', 'Updates'));
  const core = createAppPanelCore(ports);
  const answer = await core.apply('op-1', {
    op: 'correct',
    conversationId: 'c1',
    section: 'Receipts',
  });
  assert.deepEqual(answer, { ok: true });
  assert.deepEqual(
    ports.corrections.map(c => ({ ...(c as object), opId: undefined })),
    [{ opId: undefined, conversationId: 'c1', section: 'Receipts', treatment: 'line' }],
  );
});

test('a Record change pushes what moved or went among the records the panel has seen', async () => {
  const ports = fakePorts();
  ports.pages = [{ records: [rec('c1', 'Updates'), rec('c2', 'Updates'), rec('c3', 'Updates')] }];
  const core = createAppPanelCore(ports);
  await core.readSection('Updates', undefined, 50);
  const heard: RecordChange[][] = [];
  const stop = core.onChange(changes => heard.push(changes));
  ports.records.set('c1', rec('c1', 'Receipts'));
  ports.records.set('c2', rec('c2', 'Updates'));
  ports.fire();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(heard, [
    [
      { change: 'moved', record: rec('c1', 'Receipts'), from: 'Updates' },
      { change: 'removed', conversationId: 'c3', section: 'Updates' },
    ],
  ]);
  stop();
});

test('engineOpIds refuses overflow instead of evicting earlier id mappings', async () => {
  const ports = fakePorts();
  const core = createAppPanelCore(ports);
  for (let i = 0; i < MAX_PANEL_OP_IDS; i++) {
    assert.deepEqual(await core.apply(`op-${i}`, { op: 'done', conversationId: 'c1' }), {
      ok: true,
    });
  }
  const firstEngineId = ports.acts[0]![0];
  assert.deepEqual(await core.apply('op-overflow', { op: 'done', conversationId: 'c1' }), {
    ok: false,
    reason: FAILED,
  });
  assert.deepEqual(await core.apply('op-0', { op: 'done', conversationId: 'c1' }), { ok: true });
  assert.equal(ports.acts.at(-1)![0], firstEngineId);
});

test('send without panel draft ownership returns NOT_YET at core and wall, while unscoped draftScope works', async () => {
  const ports = fakePorts();
  ports.records.set('c1', rec('c1', 'soccer'));
  ports.drafts.set('d1', { ...draft('d1'), threadId: 'c1' });
  const manifest = PanelManifest.parse({
    name: 'soccer-board',
    title: 'Soccer board',
    mail: ['soccer'],
    depth: 'record',
    commands: [],
    irreversible: ['send'],
  });
  const grant = { mail: ['soccer'], depth: 'record', irreversible: ['send'] } as const;

  const prodCore = createAppPanelCore(ports, 'Soccer board', {
    grant: { mail: [...grant.mail], depth: grant.depth, irreversible: [...grant.irreversible] },
    panelId: 'soccer-board',
  });
  assert.deepEqual(await prodCore.apply('op-1', { op: 'send', draftId: 'd1' }), {
    ok: false,
    reason: NOT_YET,
  });
  assert.deepEqual(ports.asked, []);
  assert.deepEqual(ports.sent, []);

  const posted: unknown[] = [];
  const wall = createPanelWall({
    manifest,
    grant: { mail: [...grant.mail], depth: grant.depth, irreversible: [...grant.irreversible] },
    core: prodCore,
    post: m => posted.push(m),
  });
  await wall.receive({ v: 1, type: 'hello', panel: manifest.name });
  await wall.receive({
    v: 1,
    type: 'propose',
    id: 'op-send',
    action: { op: 'send', draftId: 'd1' },
  });
  assert.deepEqual(posted.at(-1), {
    v: 1,
    type: 'refused',
    id: 'op-send',
    reason: REFUSALS.notYet,
  });

  // Unscoped core (enforceDraftOwnership === false) lets draftScope resolve existing drafts.
  const openCore = createAppPanelCore(ports, 'Test board');
  assert.deepEqual(await openCore.draftScope?.('d1'), { owned: true, conversationId: 'c1' });
  assert.equal(await openCore.draftScope?.('missing'), undefined);
});

test('too many or oversized attachments are bounded on the card and refused before asking', async () => {
  const copy = panelAskCopy({
    op: 'send',
    panel: 'Board',
    subject: 'Files',
    to: ['a@b.example'],
    attachments: Array.from({ length: 50 }, (_, i) => `file-${i}-${'a'.repeat(500)}.pdf`),
  });
  assert.ok(copy.consequence.length < 500, 'attachment clause stays bounded');
  assert.match(copy.consequence, /and \d+ more\./);
  assert.equal(attachmentsFit(['roster.pdf']), true);
  assert.equal(attachmentsFit(Array.from({ length: 11 }, (_, i) => `f${i}.pdf`)), false);
  const longNamesUnderCountCap = Array.from(
    { length: 7 },
    (_, i) => `long-attachment-${i}-${'x'.repeat(40)}.pdf`,
  );
  assert.equal(
    attachmentsFit(longNamesUnderCountCap),
    false,
    'at most 10 attachments whose rendered names exceed the card-length limit must fail attachmentsFit',
  );

  const ports = fakePorts();
  ports.records.set('c1', rec('c1', 'soccer'));
  ports.drafts.set('d-many', {
    ...draft('d-many'),
    threadId: 'c1',
    attachments: Array.from({ length: 12 }, (_, i) => ({
      id: `a${i}`,
      name: `attachment-${i}.pdf`,
      mime: 'application/pdf',
      size: 100,
    })),
  });
  ports.drafts.set('d-long', {
    ...draft('d-long'),
    threadId: 'c1',
    attachments: longNamesUnderCountCap.map((name, i) => ({
      id: `l${i}`,
      name,
      mime: 'application/pdf',
      size: 100,
    })),
  });
  const core = createAppPanelCore(ports, 'Soccer board', {
    grant: { mail: ['soccer'], depth: 'record', irreversible: ['send'] },
    panelId: 'soccer-board',
    ownedDrafts: new Set(['d-many', 'd-long']),
  });
  assert.deepEqual(await core.apply('op-attach', { op: 'send', draftId: 'd-many' }), {
    ok: false,
    reason: TOO_MANY_ATTACHMENTS,
  });
  assert.deepEqual(await core.apply('op-attach-long', { op: 'send', draftId: 'd-long' }), {
    ok: false,
    reason: TOO_MANY_ATTACHMENTS,
  });
  assert.equal(ports.asked.length, 0);
  assert.equal(ports.sent.length, 0);
});
