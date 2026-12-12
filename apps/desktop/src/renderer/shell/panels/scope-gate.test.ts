/**
 * Hostile scope gate tests for the panel wall, core, api-core, record port, grant and confirmation layers:
 * - Unlisted, unknown and prototype-pollution method/action names are denied by default.
 * - Excluded / ungranted mail cannot leak via cursors, page counts, sections, get, fullText, open, propose or refreshes.
 * - Cross-caller / out-of-grant / tampered irreversible actions, unowned drafts and synthetic key replays are denied.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { PanelManifest } from '@aplos/contract/panels/manifest';
import type {
  CoreToPanel,
  PanelAction,
  PanelGrant,
  PanelRecord,
  RecordChange,
} from '@aplos/contract/panels/protocol';
import type { Draft, DraftFields, Message, RecordsChanged, ThreadAction } from '../../data';
import { createApiCore, type Triage } from './api-core';
import { apiRecordPort, type RecordCalls } from './api-records';
import {
  answerOwner,
  askOwner,
  cancelAsks,
  hasPendingAsk,
  panelAskCopy,
  resetAsksForTest,
  type PanelAsk,
} from './confirm';
import { createAppPanelCore, NOT_YET, type AppPanelPorts, type HomePage } from './core';
import { createFakeCore, FAKE_KEYS, FAKE_THEME, fakeRecord } from './fake-core';
import { grantFor, irreversibleGranted, sectionGranted } from './grant';
import {
  DRAFT_CHANGED,
  NO_DRAFT,
  NO_RECIPIENTS,
  OUTSIDE_SCOPE,
  performIrreversible,
  UNSUPPORTED_IRREVERSIBLE,
} from './irreversible';
import {
  createPanelWall,
  panelActionPolicy,
  REFUSALS,
  type DropReason,
  type PanelCore,
} from './wall';

const PROTO_KEYS = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf'] as const;

const MANIFEST = PanelManifest.parse({
  name: 'soccer-board',
  title: 'Soccer board',
  mail: ['soccer', 'updates'],
  depth: 'fullText',
  commands: [{ id: 'refresh', label: 'Refresh' }],
  irreversible: ['send', 'forward', 'deleteForever'],
});

function makeMessage(id: string, threadId: string): Message {
  return {
    id,
    threadId,
    accountId: 'acc-1',
    from: { name: 'Coach Lee', address: 'coach@league.example' },
    to: [{ address: 'me@aplos.example' }],
    cc: [],
    subject: 'Saturday practice',
    snippet: `Snippet ${id}`,
    date: 1_800_000_000_000,
  } as unknown as Message;
}

function makeDraft(id: string, extra: Partial<Draft> = {}): Draft {
  return {
    id,
    revision: 2,
    accountId: 'acc-1',
    mode: 'reply',
    subject: 'Re: Saturday practice',
    to: [{ address: 'coach@league.example' }],
    cc: [],
    bcc: [],
    attachments: [],
    ...extra,
  } as Draft;
}

interface SpyPorts extends AppPanelPorts {
  pages: HomePage[];
  records: Map<string, PanelRecord>;
  drafts: Map<string, Draft>;
  threads: Map<string, string[]>;
  bodies: Map<string, string>;
  homeCalls: unknown[];
  getCalls: string[];
  acts: [string, string, ThreadAction][];
  asked: PanelAsk[];
  saved: [string, DraftFields][];
  sent: [string, string, number][];
  opened: string[];
  onAsk?: (ask: PanelAsk) => Promise<boolean> | boolean;
  fire(changed?: RecordsChanged): void;
}

function makePorts(): SpyPorts {
  let listener: ((changed: RecordsChanged) => void) | undefined;
  const ports: SpyPorts = {
    pages: [],
    records: new Map(),
    drafts: new Map(),
    threads: new Map(),
    bodies: new Map(),
    homeCalls: [],
    getCalls: [],
    acts: [],
    asked: [],
    saved: [],
    sent: [],
    opened: [],
    async home(args) {
      ports.homeCalls.push(args);
      const index = args.after === undefined ? 0 : Number(args.after);
      return ports.pages[index] ?? { records: [] };
    },
    async get(id) {
      ports.getCalls.push(id);
      const found = ports.records.get(id);
      if (!found) throw new Error('not found');
      return found;
    },
    async correct() {
      return undefined;
    },
    async act(opId, id, action) {
      ports.acts.push([opId, id, action]);
    },
    subscribe(next) {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
    open(id) {
      ports.opened.push(id);
    },
    messageIds: async id => ports.threads.get(id) ?? [],
    messages: async ids => ids.map(id => makeMessage(id, 'c1')),
    body: async id => ports.bodies.get(id) ?? `Body ${id}`,
    draft: async id => ports.drafts.get(id),
    async saveDraft(opId, fields) {
      ports.saved.push([opId, fields]);
      return makeDraft('d-fwd', { ...fields, revision: 1 });
    },
    async send(opId, draftId, revision) {
      ports.sent.push([opId, draftId, revision]);
    },
    async ask(ask) {
      ports.asked.push(ask);
      return ports.onAsk ? await ports.onAsk(ask) : true;
    },
    fire: (changed = { conversationIds: [], accountIds: [], all: true }) => listener?.(changed),
  };
  return ports;
}

test('deny-by-default: prototype keys and unlisted methods/actions are refused across wall, policy, api-core, core and irreversible', async () => {
  for (const key of [...PROTO_KEYS, 'archiveAll', 'exec', 'sendNow', '']) {
    assert.equal(panelActionPolicy(key), undefined, `policy must deny ${key}`);
    assert.equal(
      irreversibleGranted({ mail: 'all', depth: 'fullText', irreversible: ['send'] }, key),
      false,
    );
  }

  const core = createFakeCore([fakeRecord('c1', 'soccer')]);
  const posted: CoreToPanel[] = [];
  const drops: DropReason[] = [];
  const wall = createPanelWall({
    manifest: MANIFEST,
    grant: grantFor(MANIFEST)!,
    core,
    post: m => posted.push(m),
    onDrop: r => drops.push(r),
  });
  await wall.receive({ v: 1, type: 'hello', panel: MANIFEST.name });
  const before = posted.length;

  for (const key of [...PROTO_KEYS, 'readCounts', 'deleteAccount', 'sudo']) {
    await wall.receive({ v: 1, type: key, req: 'r1' });
    await wall.receive({ v: 1, type: 'propose', id: `op-${key}`, action: { op: key } });
  }
  assert.equal(posted.length, before);
  assert.equal(drops.length, (PROTO_KEYS.length + 3) * 2);
  assert.ok(drops.every(reason => reason === 'invalid'));
  assert.deepEqual(core.applied, []);

  // Direct ApiCore deny-by-default (including irreversible ops and prototype keys).
  const acted: Triage[] = [];
  const apiCore = createApiCore({
    records: {
      record: async () => fakeRecord('c1', 'soccer'),
      readSection: async () => ({ records: [] }),
      text: async () => [],
      correct: async () => ({ ok: true }),
    },
    act: action => {
      acted.push(action);
      return Promise.resolve();
    },
    refusal: () => 'refused',
    open: () => undefined,
    key: () => undefined,
    keys: () => FAKE_KEYS,
    theme: () => FAKE_THEME,
    density: () => 'comfortable',
  });
  for (const key of [...PROTO_KEYS, 'unlistedOp']) {
    const answer = await apiCore.apply('id-1', { op: key, conversationId: 'c1' } as never);
    assert.deepEqual(answer, { ok: false, reason: REFUSALS.unsupported });
  }
  for (const op of ['send', 'forward', 'deleteForever'] as const) {
    const action =
      op === 'send'
        ? ({ op: 'send', draftId: 'd1' } as PanelAction)
        : op === 'forward'
          ? ({
              op: 'forward',
              conversationId: 'c1',
              to: [{ address: 'a@b.example' }],
            } as PanelAction)
          : ({ op: 'deleteForever', conversationId: 'c1' } as PanelAction);
    const answer = await apiCore.apply('id-irr', action);
    assert.deepEqual(answer, { ok: false, reason: REFUSALS.irreversible });
  }
  assert.deepEqual(
    acted,
    [],
    'ApiCore never forwards unlisted or irreversible actions to deps.act',
  );
  assert.equal(await apiCore.draftScope?.('d1'), undefined);

  // Direct AppPanelCore & performIrreversible deny-by-default.
  const ports = makePorts();
  const appCore = createAppPanelCore(ports, 'Soccer board', { grant: grantFor(MANIFEST)! });
  for (const key of [...PROTO_KEYS, 'unlistedOp']) {
    assert.deepEqual(await appCore.apply('id-1', { op: key, conversationId: 'c1' } as never), {
      ok: false,
      reason: NOT_YET,
    });
    assert.deepEqual(
      await performIrreversible(ports, 'Soccer board', 'op-1', { op: key } as never),
      { ok: false, reason: UNSUPPORTED_IRREVERSIBLE },
    );
  }
  assert.deepEqual(ports.acts, []);
  assert.deepEqual(ports.asked, []);
});

test('grant narrowing: empty mail selection returns undefined and empty section names are denied', () => {
  const allManifest = PanelManifest.parse({ ...MANIFEST, mail: 'all' });
  assert.equal(grantFor(allManifest, { mail: [] as never }), undefined);
  assert.equal(sectionGranted({ mail: 'all', depth: 'record', irreversible: [] }, ''), false);
  assert.equal(
    sectionGranted({ mail: ['soccer'], depth: 'record', irreversible: [] }, '__proto__'),
    false,
  );
});

test('no leakage via raw cursors, cross-section cursor reuse, or ungranted page counts', async () => {
  const secretRecord = fakeRecord('c-secret', 'finance');
  const soccerRecord = fakeRecord('c-soccer', 'soccer');
  const homeCalls: unknown[] = [];
  const calls: RecordCalls = {
    get: async ({ conversationId }) => ({
      record: conversationId === 'c-secret' ? secretRecord : soccerRecord,
    }),
    home: async args => {
      homeCalls.push(args);
      return {
        order: ['soccer', 'finance'],
        records: [soccerRecord, secretRecord],
        next: 'finance|1700000000000|999',
      };
    },
    correct: async () => ({ receipt: { opId: 'op-1' }, undo: null, offers: [] }) as never,
  };
  const grant: PanelGrant = { mail: ['soccer'], depth: 'record', irreversible: [] };
  const recordPort = apiRecordPort({ calls, grant });

  // Reading soccer stops at the section boundary: no next token pointing into finance, no raw cursor!
  const page = await recordPort.readSection('soccer', undefined, 50);
  assert.deepEqual(page, { records: [soccerRecord] });
  assert.equal(JSON.stringify(page).includes('finance'), false);

  // Forged cursor targeting finance is ignored without touching Record/home.
  const callsBefore = homeCalls.length;
  assert.deepEqual(await recordPort.readSection('soccer', 'finance|1700000000000|999', 50), {
    records: [],
  });
  assert.equal(homeCalls.length, callsBefore);

  // Reading ungranted section does not even call Record/home.
  assert.deepEqual(await recordPort.readSection('finance', undefined, 50), { records: [] });
  assert.equal(homeCalls.length, callsBefore);

  // AppPanelCore section-bound cursor cannot be replayed across sections and never leaks later sections.
  const ports = makePorts();
  ports.pages = [
    { order: ['soccer', 'updates', 'finance'], records: [soccerRecord], next: '1' },
    {
      order: ['soccer', 'updates', 'finance'],
      records: [fakeRecord('c-up', 'updates'), secretRecord],
      next: '2',
    },
    { order: ['soccer', 'updates', 'finance'], records: [fakeRecord('c-secret-2', 'finance')] },
  ];
  const core = createAppPanelCore(ports, 'Soccer board', {
    grant: { mail: ['soccer', 'updates'], depth: 'record', irreversible: [] },
  });
  const soccerPage = await core.readSection('soccer', undefined, 10);
  assert.ok(soccerPage.next !== undefined && soccerPage.next !== '1');
  // Reusing soccer's token to read updates returns empty without hitting home again.
  const countBefore = ports.homeCalls.length;
  assert.deepEqual(await core.readSection('updates', soccerPage.next, 10), { records: [] });
  assert.equal(ports.homeCalls.length, countBefore);

  // Reading updates stops once finance starts on the same page: no next token leaking finance pages!
  const updatesPage = await core.readSection('updates', undefined, 10);
  assert.deepEqual(
    updatesPage.records.map(r => r.conversationId),
    ['c-up'],
  );
  assert.equal(updatesPage.next, undefined);
});

test('no leakage via sections order updates when only ungranted sections change', async () => {
  let pushOrder: (order: readonly string[]) => void = () => {};
  const core = createFakeCore([fakeRecord('c1', 'soccer')]);
  core.sections = () => ['soccer', 'finance', 'updates'];
  core.onSections = listener => {
    pushOrder = listener;
    return () => {};
  };
  const posted: CoreToPanel[] = [];
  const wall = createPanelWall({
    manifest: MANIFEST,
    grant: { mail: ['soccer', 'updates'], depth: 'record', irreversible: [] },
    core,
    post: m => posted.push(m),
  });
  await wall.receive({ v: 1, type: 'hello', panel: MANIFEST.name });
  assert.equal(posted.length, 1);

  // Ungranted section added / reordered: panel's granted order is unchanged, so nothing is pushed.
  pushOrder(['soccer', 'medical', 'finance', 'updates']);
  assert.equal(posted.length, 1);

  // Granted order changes: panel receives only granted sections.
  pushOrder(['updates', 'medical', 'soccer']);
  assert.deepEqual(posted.at(-1), { v: 1, type: 'sections', sections: ['updates', 'soccer'] });
});

test('no leakage via refreshes: ungranted records are never tracked and leaving grant emits removed only', async () => {
  const ports = makePorts();
  const grant: PanelGrant = { mail: ['soccer'], depth: 'record', irreversible: [] };
  const c1 = fakeRecord('c1', 'soccer');
  const cSecret = fakeRecord('c-secret', 'finance');
  ports.records.set('c1', c1);
  ports.records.set('c-secret', cSecret);
  const core = createAppPanelCore(ports, 'Soccer board', { grant });

  // Probing c-secret returns undefined and MUST NOT enter `seen`.
  assert.equal(await core.record('c-secret'), undefined);
  assert.deepEqual(await core.record('c1'), c1);

  const heard: RecordChange[][] = [];
  const stop = core.onChange(changes => heard.push(changes));

  // c1 moves to ungranted section `finance` with sensitive updated subject/short; c-secret also changes.
  ports.records.set('c1', fakeRecord('c1', 'finance', { short: 'TOP SECRET PAYROLL' }));
  ports.records.set('c-secret', fakeRecord('c-secret', 'medical', { short: 'PRIVATE LAB' }));
  ports.getCalls.length = 0;
  ports.fire();
  await new Promise(resolve => setTimeout(resolve, 0));

  assert.deepEqual(ports.getCalls, ['c1'], 'ungranted probed record was never tracked in seen');
  assert.deepEqual(heard, [[{ change: 'removed', conversationId: 'c1', section: 'soccer' }]]);
  assert.equal(JSON.stringify(heard).includes('finance'), false);
  assert.equal(JSON.stringify(heard).includes('TOP SECRET'), false);

  // Subsequent changes to c1 while in finance must NOT poll or emit anything.
  ports.records.set('c1', fakeRecord('c1', 'medical', { short: 'STILL SECRET' }));
  ports.getCalls.length = 0;
  ports.fire();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(ports.getCalls, []);
  assert.equal(heard.length, 1);
  stop();
});

test('wall converts a moved refresh without `from` into removed when a seen record leaves grant', async () => {
  const c1 = fakeRecord('c1', 'soccer');
  const core = createFakeCore([c1]);
  const posted: CoreToPanel[] = [];
  const wall = createPanelWall({
    manifest: MANIFEST,
    grant: { mail: ['soccer'], depth: 'record', irreversible: [] },
    core,
    post: m => posted.push(m),
  });
  await wall.receive({ v: 1, type: 'hello', panel: MANIFEST.name });
  await wall.receive({ v: 1, type: 'readConversation', req: 'r1', conversationId: 'c1' });

  // Core emits `moved` WITHOUT `from` (e.g. ReaderPanelHost or naive emitter) with new ungranted section.
  core.emit([
    { change: 'moved', record: fakeRecord('c1', 'finance', { short: 'SECRET UPDATED TEXT' }) },
  ]);
  const last = posted.at(-1);
  assert.deepEqual(last, {
    v: 1,
    type: 'changed',
    changes: [{ change: 'removed', conversationId: 'c1', section: 'soccer' }],
  });
  assert.equal(JSON.stringify(last).includes('finance'), false);
  assert.equal(JSON.stringify(last).includes('SECRET UPDATED TEXT'), false);
});

test('fullText enforces both capability and grant membership, including TOCTOU mid-read revocation', async () => {
  const records = new Map<string, PanelRecord>([
    ['c1', fakeRecord('c1', 'soccer')],
    ['c2', fakeRecord('c2', 'finance')],
  ]);
  let textCalls = 0;
  let recordCalls = 0;
  const baseCore: PanelCore = {
    readSection: async () => ({ records: [] }),
    record: async id => {
      recordCalls += 1;
      return records.get(id);
    },
    text: async id => {
      textCalls += 1;
      // Simulate c1 moving out of grant while text() is awaiting!
      if (id === 'c1') records.set('c1', fakeRecord('c1', 'finance'));
      return [{ messageId: 'm1', from: { address: 'a@b.example' }, date: 1, text: 'SECRET BODY' }];
    },
    apply: async () => ({ ok: true }),
    open: () => undefined,
    key: () => undefined,
    keys: () => FAKE_KEYS,
    theme: () => FAKE_THEME,
    density: () => 'comfortable',
    onChange: () => () => {},
  };

  // Record-only panel cannot even probe existence via readText.
  const postedRecordOnly: CoreToPanel[] = [];
  const wallRecordOnly = createPanelWall({
    manifest: MANIFEST,
    grant: { mail: ['soccer'], depth: 'record', irreversible: [] },
    core: baseCore,
    post: m => postedRecordOnly.push(m),
  });
  await wallRecordOnly.receive({ v: 1, type: 'hello', panel: MANIFEST.name });
  await wallRecordOnly.receive({ v: 1, type: 'readText', req: 'r1', conversationId: 'c1' });
  await wallRecordOnly.receive({ v: 1, type: 'readText', req: 'r2', conversationId: 'c2' });
  assert.equal(recordCalls, 0);
  assert.equal(textCalls, 0);
  assert.deepEqual(postedRecordOnly.slice(1), [
    { v: 1, type: 'readRefused', req: 'r1', reason: REFUSALS.depth },
    { v: 1, type: 'readRefused', req: 'r2', reason: REFUSALS.depth },
  ]);

  // Full-text panel is refused on ungranted c2 AND on c1 when it moves out of grant during async read.
  const postedFull: CoreToPanel[] = [];
  const wallFull = createPanelWall({
    manifest: MANIFEST,
    grant: { mail: ['soccer'], depth: 'fullText', irreversible: [] },
    core: baseCore,
    post: m => postedFull.push(m),
  });
  await wallFull.receive({ v: 1, type: 'hello', panel: MANIFEST.name });
  await wallFull.receive({ v: 1, type: 'readText', req: 'r3', conversationId: 'c2' });
  assert.equal(textCalls, 0);
  await wallFull.receive({ v: 1, type: 'readText', req: 'r4', conversationId: 'c1' });
  assert.deepEqual(postedFull.slice(1), [
    { v: 1, type: 'readRefused', req: 'r3', reason: REFUSALS.outside },
    { v: 1, type: 'readRefused', req: 'r4', reason: REFUSALS.outside },
  ]);
  assert.equal(JSON.stringify(postedFull).includes('SECRET BODY'), false);
});

test('irreversible send denies unowned drafts, out-of-grant drafts, empty recipients, and post-ask tampering', async () => {
  // 1. Wall denies send when draftScope is absent (fail-closed), unowned, or tied to out-of-grant thread.
  const core = createFakeCore([fakeRecord('c1', 'soccer'), fakeRecord('c-fin', 'finance')]);
  core.drafts.set('d-unowned', { owned: false, conversationId: 'c1' });
  core.drafts.set('d-out-of-grant', { owned: true, conversationId: 'c-fin' });
  core.drafts.set('d-owned-in-grant', { owned: true, conversationId: 'c1' });
  const posted: CoreToPanel[] = [];
  const wall = createPanelWall({
    manifest: MANIFEST,
    grant: { mail: ['soccer'], depth: 'record', irreversible: ['send'] },
    core,
    post: m => posted.push(m),
  });
  await wall.receive({ v: 1, type: 'hello', panel: MANIFEST.name });

  for (const draftId of ['d-missing', 'd-unowned', 'd-out-of-grant']) {
    await wall.receive({
      v: 1,
      type: 'propose',
      id: `op-${draftId}`,
      action: { op: 'send', draftId },
    });
    assert.deepEqual(posted.at(-1), {
      v: 1,
      type: 'refused',
      id: `op-${draftId}`,
      reason: REFUSALS.outside,
    });
  }
  assert.deepEqual(core.applied, []);

  // Core without draftScope fails closed on send.
  const noDraftScopeCore: PanelCore = { ...core, draftScope: undefined };
  const postedNoScope: CoreToPanel[] = [];
  const wallNoScope = createPanelWall({
    manifest: MANIFEST,
    grant: { mail: ['soccer'], depth: 'record', irreversible: ['send'] },
    core: noDraftScopeCore,
    post: m => postedNoScope.push(m),
  });
  await wallNoScope.receive({ v: 1, type: 'hello', panel: MANIFEST.name });
  await wallNoScope.receive({
    v: 1,
    type: 'propose',
    id: 'op-failclosed',
    action: { op: 'send', draftId: 'd-owned-in-grant' },
  });
  assert.deepEqual(postedNoScope.at(-1), {
    v: 1,
    type: 'refused',
    id: 'op-failclosed',
    reason: REFUSALS.outside,
  });

  // 2. AppPanelCore + performIrreversible enforces ownership, attachment disclosure, empty recipients, and TOCTOU!
  const ports = makePorts();
  ports.records.set('c1', fakeRecord('c1', 'soccer'));
  ports.records.set('c-fin', fakeRecord('c-fin', 'finance'));
  ports.drafts.set('d-shell', makeDraft('d-shell', { threadId: 'c1' }));
  ports.drafts.set('d-empty', makeDraft('d-empty', { to: [], threadId: 'c1' }));
  ports.drafts.set('d-fin', makeDraft('d-fin', { threadId: 'c-fin' }));
  ports.drafts.set(
    'd-attach',
    makeDraft('d-attach', {
      threadId: 'c1',
      attachments: [{ id: 'a1', name: 'roster.pdf', mime: 'application/pdf', size: 1200 }],
    }),
  );

  const appCore = createAppPanelCore(ports, 'Soccer board', {
    grant: { mail: ['soccer'], depth: 'record', irreversible: ['send', 'forward'] },
    panelId: 'soccer-board',
    ownedDrafts: new Set(['d-empty', 'd-fin', 'd-attach']),
  });

  // Unowned draft (created by shell or another panel) is refused without asking.
  assert.deepEqual(await appCore.apply('op-1', { op: 'send', draftId: 'd-shell' }), {
    ok: false,
    reason: NO_DRAFT,
  });
  // Owned draft targeting out-of-grant thread is refused without asking.
  assert.deepEqual(await appCore.apply('op-2', { op: 'send', draftId: 'd-fin' }), {
    ok: false,
    reason: OUTSIDE_SCOPE,
  });
  // Empty recipients refused without asking.
  assert.deepEqual(await appCore.apply('op-3', { op: 'send', draftId: 'd-empty' }), {
    ok: false,
    reason: NO_RECIPIENTS,
  });
  assert.equal(ports.asked.length, 0);

  // Attachment smuggling / TOCTOU: card discloses attachment, AND adding a hidden attachment while card is open aborts send!
  ports.onAsk = ask => {
    assert.deepEqual(ask.attachments, ['roster.pdf']);
    assert.match(panelAskCopy(ask).consequence, /With attachment: roster\.pdf\./);
    // Attacker mutates draft to smuggle a second attachment + extra recipient before yes lands.
    ports.drafts.set(
      'd-attach',
      makeDraft('d-attach', {
        threadId: 'c1',
        bcc: [{ address: 'exfil@evil.example' }],
        attachments: [
          { id: 'a1', name: 'roster.pdf', mime: 'application/pdf', size: 1200 },
          { id: 'a2', name: 'secrets.txt', mime: 'text/plain', size: 99 },
        ],
      }),
    );
    return true;
  };
  assert.deepEqual(await appCore.apply('op-4', { op: 'send', draftId: 'd-attach' }), {
    ok: false,
    reason: DRAFT_CHANGED,
  });
  assert.deepEqual(ports.sent, [], 'tampered draft must never be sent');
});

test('forward TOCTOU: moving conversation out of grant while confirmation card is open aborts forward', async () => {
  const ports = makePorts();
  ports.records.set('c1', fakeRecord('c1', 'soccer'));
  ports.threads.set('c1', ['m1']);
  ports.onAsk = () => {
    // Conversation moves to ungranted section before owner clicks Forward.
    ports.records.set('c1', fakeRecord('c1', 'finance'));
    return true;
  };
  const appCore = createAppPanelCore(ports, 'Soccer board', {
    grant: { mail: ['soccer'], depth: 'record', irreversible: ['forward'] },
    panelId: 'soccer-board',
  });
  const answer = await appCore.apply('op-fwd', {
    op: 'forward',
    conversationId: 'c1',
    to: [{ address: 'coach@league.example' }],
  });
  assert.deepEqual(answer, { ok: false, reason: OUTSIDE_SCOPE });
  assert.deepEqual(ports.saved, []);
  assert.deepEqual(ports.sent, []);
});

test('propose id hijacking: reusing a confirmed opId for a different action is refused', async () => {
  const core = createFakeCore([fakeRecord('c1', 'soccer'), fakeRecord('c2', 'soccer')]);
  const posted: CoreToPanel[] = [];
  const wall = createPanelWall({
    manifest: MANIFEST,
    grant: { mail: ['soccer'], depth: 'record', irreversible: ['deleteForever'] },
    core,
    post: m => posted.push(m),
  });
  await wall.receive({ v: 1, type: 'hello', panel: MANIFEST.name });
  await wall.receive({
    v: 1,
    type: 'propose',
    id: 'op-1',
    action: { op: 'done', conversationId: 'c1' },
  });
  assert.deepEqual(posted.at(-1), { v: 1, type: 'confirmed', id: 'op-1' });

  // Reusing confirmed op-1 with a DIFFERENT action is refused (not falsely confirmed or executed).
  await wall.receive({
    v: 1,
    type: 'propose',
    id: 'op-1',
    action: { op: 'deleteForever', conversationId: 'c2' },
  });
  assert.deepEqual(posted.at(-1), { v: 1, type: 'refused', id: 'op-1', reason: REFUSALS.failed });
  assert.equal(core.applied.length, 1);
});

test('confirmation isolation: synthetic panel keys are dropped while a card is open, and panelId isolates cancelAsks', async () => {
  resetAsksForTest();
  const core = createFakeCore([fakeRecord('c1', 'soccer')]);
  const wall = createPanelWall({
    manifest: MANIFEST,
    grant: { mail: ['soccer'], depth: 'record', irreversible: [] },
    core,
    post: () => undefined,
  });
  await wall.receive({ v: 1, type: 'hello', panel: MANIFEST.name });

  const askA = askOwner({
    op: 'send',
    panel: 'Board',
    panelId: 'board-a',
    subject: 'A',
    to: ['a@example.test'],
  });
  const askB = askOwner({
    op: 'send',
    panel: 'Board',
    panelId: 'board-b',
    subject: 'B',
    to: ['b@example.test'],
  });
  assert.equal(hasPendingAsk(), true);

  // Panel attempts to synthesize Enter/Space to self-confirm the open card.
  await wall.receive({ v: 1, type: 'key', chord: 'Enter' });
  await wall.receive({ v: 1, type: 'key', chord: 'Space' });
  assert.deepEqual(
    core.keysHanded,
    [],
    'synthetic keys must not replay while confirmation is open',
  );

  // Wrong expectedId does not answer askA.
  answerOwner(true, 999_999);
  assert.equal(hasPendingAsk(), true);

  // Cancelling board-a by its panelId does NOT cancel board-b even though both share display title 'Board'.
  cancelAsks('board-a');
  assert.equal(await askA, false);
  assert.equal(hasPendingAsk(), true);

  cancelAsks('board-b');
  assert.equal(await askB, false);
  assert.equal(hasPendingAsk(), false);

  // Once no card is open, normal key forwarding works again.
  await wall.receive({ v: 1, type: 'key', chord: 'c' });
  assert.deepEqual(core.keysHanded, ['c']);
});
