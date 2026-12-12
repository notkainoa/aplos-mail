import test from 'node:test';
import assert from 'node:assert/strict';
import { laneExtensions } from '../../src/index';
import type { LaneInput } from '../../src/ports/content';
import { lastOfKind } from '../../src/ai/impl/kind-memory';
import { openStore } from '../../src/store';
import type { RecordWrite } from '../../src/ai/record';
import { ACCOUNT, T0, accountWrite, folderWrites, msg, tempDb } from '../store/helpers';

const ACCOUNT_B = 'acct-b';

function machineInput(subject: string): LaneInput {
  return {
    message: {
      date: T0 + 10_000,
      from: { address: 'deals@shop.example', name: 'Shop' },
      to: [{ address: 'me@home.example' }],
      cc: [],
      subject,
      roles: ['inbox'],
      flags: { seen: false, flagged: false, draft: false, fromMe: false },
      list: { listUnsubscribe: '<https://shop.example/unsub>' },
    },
    self: ['me@home.example'],
    knownCorrespondent: false,
    userReplied: false,
    userEndedThread: false,
  };
}

function seedKindStore(file: ReturnType<typeof tempDb>) {
  let tick = 0;
  const store = openStore(file.open(), {
    now: () => T0 + ++tick * 1000,
    extensions: laneExtensions(),
  });
  store.commit({
    opId: 'setup',
    origin: 'sync',
    writes: [
      accountWrite,
      { ...accountWrite, id: ACCOUNT_B, address: 'work@company.example' },
      ...folderWrites,
      ...folderWrites.map(w => ({ ...w, accountId: ACCOUNT_B })),
    ],
  });
  const baseMsg = msg('m-1', 'T-1', 1, {
    from: { address: 'deals@shop.example', name: 'Shop' },
    subject: 'Save 20% this week',
  });
  const emptySubjectMsg = msg('m-2', 'T-2', 2, {
    from: { address: 'deals@shop.example', name: 'Shop' },
    subject: '',
  });
  store.commit({ opId: 'mail', origin: 'sync', writes: [baseMsg, emptySubjectMsg] });
  const rec = (remoteThreadId: string, decidedFrom: string): RecordWrite => ({
    kind: 'record',
    accountId: ACCOUNT,
    remoteThreadId,
    decidedFrom,
    job: 'read',
    mailKind: 'shop deals',
    section: 'newsletters',
    treatment: 'full',
    why: 'You moved this here.',
    sure: true,
    decidedBy: 'you',
  });
  store.commit({
    opId: 'rec',
    origin: 'local',
    writes: [rec('T-1', 'm-1'), rec('T-2', 'm-2')],
  });
  return store;
}

test('lastOfKind scopes lookups to the active account and excludes removing accounts', () => {
  const file = tempDb();
  const store = seedKindStore(file);
  try {
    const sameAccount = store.read(q =>
      lastOfKind(q, ACCOUNT, machineInput('Save 40% this week'), 999),
    );
    assert.equal(sameAccount?.section, 'newsletters');
    assert.equal(sameAccount?.decidedBy, 'you');

    const otherAccount = store.read(q =>
      lastOfKind(q, ACCOUNT_B, machineInput('Save 40% this week'), 999),
    );
    assert.equal(otherAccount, undefined, 'decisions in Account A must never leak into Account B');

    store.commit({
      opId: 'removing-a',
      origin: 'local',
      writes: [{ ...accountWrite, status: { state: 'removing' } as never }],
    });
    const fromRemoving = store.read(q =>
      lastOfKind(q, ACCOUNT, machineInput('Save 40% this week'), 999),
    );
    assert.equal(fromRemoving, undefined, 'removing account records must be ignored');
  } finally {
    store.close();
    file.cleanup();
  }
});

test('lastOfKind ignores emails with an empty subject shape', () => {
  const file = tempDb();
  const store = seedKindStore(file);
  try {
    const empty = store.read(q => lastOfKind(q, ACCOUNT, machineInput(''), 999));
    assert.equal(empty, undefined, 'empty subject must not group unrelated messages');
    const numericOnly = store.read(q => lastOfKind(q, ACCOUNT, machineInput('   '), 999));
    assert.equal(numericOnly, undefined);
  } finally {
    store.close();
    file.cleanup();
  }
});
