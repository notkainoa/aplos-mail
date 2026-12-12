import test from 'node:test';
import assert from 'node:assert/strict';
import { openSqlite } from '../../../../apps/desktop/src/host/sqlite';
import { MIGRATIONS, MigrationError, openStore, SchemaTooNewError } from '../../src/store';
import { migrate } from '../../src/store/migrate';
import { accountWrite, tempDb, withStore } from './helpers';

const TABLES = [
  'meta',
  'changes',
  'commits',
  'accounts',
  'folders',
  'threads',
  'messages',
  'message_folders',
  'thread_folders',
  'bodies',
  'attachments',
  'messages_fts',
  'correspondents',
  'thread_workflow',
  'summaries',
  'sender_rules',
  'conversations',
  'settings',
  'ops',
  'drafts',
  'submissions',
  'jobs',
  'notifications',
  'sync_state',
  'sync_failures',
  'governor_state',
  'provider_memory',
  'ai_usage',
  'consent',
  'calendars',
  'events',
  'event_hidden',
  'clients',
  'audit_log',
  'schema_migrations',
];

test('a new mail.db migrates from empty with the ARCH 3.7 pragmas, STRICT tables and a stamped epoch', () => {
  const file = tempDb();
  try {
    const db = file.open();
    const store = openStore(db);
    assert.equal(store.schemaVersion, MIGRATIONS.length);
    assert.equal(store.seq(), 0);
    assert.match(
      store.dbEpoch,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    const names = new Set(
      db
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table'")
        .all()
        .map(r => r.name),
    );
    for (const t of TABLES) assert.ok(names.has(t), `table ${t}`);
    const pragma = (p: string) => Object.values(db.prepare(`PRAGMA ${p}`).get()!)[0];
    assert.equal(pragma('journal_mode'), 'wal');
    assert.equal(pragma('synchronous'), 1);
    assert.equal(pragma('foreign_keys'), 1);
    assert.equal(
      pragma('auto_vacuum'),
      2,
      'INCREMENTAL, which cannot be added later without VACUUM',
    );
    assert.equal(pragma('busy_timeout'), 5000);
    assert.equal(pragma('user_version'), MIGRATIONS.length);
    const strict = db
      .prepare(
        "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND strict = 0 AND name NOT LIKE 'messages_fts%' AND name NOT LIKE 'sqlite_%'",
      )
      .all();
    assert.deepEqual(strict, [], 'every table is STRICT');
    assert.throws(
      () => db.prepare("INSERT INTO consent(scope, version) VALUES('ai', 'one')").run(),
      /cannot store TEXT value in INTEGER column/,
    );
    const history = db.prepare('SELECT version, name, checksum FROM schema_migrations').all();
    assert.deepEqual(
      history.map(h => h.name),
      MIGRATIONS.map(m => m.name),
    );
    store.close();

    // Reopening is a no-op and keeps the epoch: a restart never forces windows to re-snapshot (ARCH 3.5).
    const again = openStore(file.open());
    assert.equal(again.dbEpoch, store.dbEpoch);
    again.close();
  } finally {
    file.cleanup();
  }
});

test('a database from a newer engine is refused with the UI sentence and left untouched', () => {
  const file = tempDb();
  try {
    const db = file.open();
    db.exec('PRAGMA user_version=99');
    assert.throws(
      () => openStore(db),
      (error: unknown) =>
        error instanceof SchemaTooNewError &&
        error.found === 99 &&
        error.supported === MIGRATIONS.length &&
        error.message ===
          'This mailbox was saved by a newer version of Aplos Mail. Update the app to open it.',
    );
    assert.equal(db.prepare('PRAGMA user_version').get()!.user_version, 99, 'never downgraded');
    assert.equal(
      db.prepare('SELECT count(*) AS n FROM sqlite_schema').get()!.n,
      0,
      'nothing created',
    );
    db.close();
  } finally {
    file.cleanup();
  }
});

test('a failing migration rolls back whole and an edited shipped migration is caught', () => {
  const file = tempDb();
  try {
    const db = file.open();
    const top = MIGRATIONS.length,
      next1 = top + 1;
    const broken = [
      ...MIGRATIONS,
      {
        version: next1,
        name: 'broken',
        sql: 'CREATE TABLE half(a INTEGER) STRICT; INSERT INTO nowhere VALUES(1);',
      },
    ];
    assert.throws(
      () => migrate(db, broken),
      (e: unknown) => e instanceof MigrationError && e.version === next1,
    );
    assert.equal(
      db.prepare('PRAGMA user_version').get()!.user_version,
      top,
      'still at the shipped version',
    );
    assert.equal(
      db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name = 'half'").get()!.n,
      0,
      'no half-applied table',
    );

    let upgradedFrom = -1;
    const next = [
      ...MIGRATIONS,
      { version: next1, name: 'extra', sql: 'CREATE TABLE extra(a INTEGER) STRICT;' },
    ];
    assert.deepEqual(
      migrate(db, next, {
        beforeUpgrade: from => {
          upgradedFrom = from;
        },
      }).applied,
      [next1],
    );
    assert.equal(upgradedFrom, top, 'the host gets its chance to copy mail.db.pre-<from>');

    const edited = [...MIGRATIONS, { ...next[top], sql: next[top].sql + ' -- edited' }];
    assert.throws(() => migrate(db, edited), /was edited after it shipped/);
    db.close();
  } finally {
    file.cleanup();
  }
});

test('the host adapter carries BLOBs as Uint8Array and streams rows with iterate()', () => {
  const db = openSqlite(':memory:');
  db.exec('CREATE TABLE b(id INTEGER PRIMARY KEY, data BLOB NOT NULL) STRICT');
  const bytes = new Uint8Array([0, 1, 2, 250, 255]);
  db.prepare('INSERT INTO b(id, data) VALUES(?, ?)').run(1, bytes);
  db.prepare('INSERT INTO b(id, data) VALUES(?, ?)').run(2, new Uint8Array(0));
  const back = db.prepare('SELECT data FROM b WHERE id = 1').get()!.data;
  assert.ok(back instanceof Uint8Array);
  assert.deepEqual([...back], [...bytes]);
  assert.deepEqual(
    [...db.prepare('SELECT id FROM b ORDER BY id').iterate()].map(r => r.id),
    [1, 2],
  );
  db.close();
});

test("this runtime's SQLite is 3.43 or later and FTS5 contentless_delete works", t => {
  const db = openSqlite(':memory:');
  const version = String(db.prepare('SELECT sqlite_version() AS v').get()!.v);
  t.diagnostic(`sqlite_version() = ${version}`);
  const [major, minor] = version.split('.').map(Number);
  assert.ok(
    major > 3 || (major === 3 && minor >= 43),
    `SQLite ${version} lacks contentless_delete`,
  );
  openStore(db);
  const add = db.prepare(
    'INSERT INTO messages_fts(rowid, subject, people, body) VALUES(?, ?, ?, ?)',
  );
  add.run(7, 'Quarterly invoice', 'Ana Example', 'Please find the invoice attached');
  add.run(8, 'Lunch', 'Bo Example', 'Café on Friday?');
  const hits = (q: string) =>
    db
      .prepare('SELECT rowid FROM messages_fts WHERE messages_fts MATCH ? ORDER BY rowid DESC')
      .all(q)
      .map(r => r.rowid);
  assert.deepEqual(hits('invoice'), [7]);
  assert.deepEqual(hits('cafe'), [8], 'remove_diacritics folds é');
  db.prepare('DELETE FROM messages_fts WHERE rowid = ?').run(7);
  assert.deepEqual(hits('invoice'), [], 'deleted by rowid from a contentless table');
  assert.deepEqual(hits('lunch'), [8]);
  db.close();
});

test('correspondents are per account: one address in two accounts, purged with its account (R2G-3)', () => {
  withStore((store, file) => {
    store.commit({
      opId: 'accounts',
      origin: 'sync',
      writes: [accountWrite, { ...accountWrite, id: 'acct-2', address: 'other@mail.example' }],
    });
    const db = file.open();
    try {
      const add = db.prepare(
        'INSERT INTO correspondents(account_id, address, name, sent_to, received_from) VALUES(?, ?, ?, ?, ?)',
      );
      add.run('acct-1', 'friend@mail.example', 'Friend', 3, 1);
      add.run('acct-2', 'friend@mail.example', 'Friend', 1, 4);
      add.run('acct-2', 'shop@mail.example', null, 0, 9);
      // Contact/suggest with an accountId reads that account's rows; without one it sums them per address.
      const total = db
        .prepare(
          `SELECT sum(sent_to) AS sent, sum(received_from) AS received FROM correspondents WHERE address = ?`,
        )
        .get('friend@mail.example');
      assert.deepEqual({ ...total }, { sent: 4, received: 5 });
      assert.throws(() => add.run('acct-9', 'x@mail.example', null, 0, 0), /FOREIGN KEY/);
      // Account/disconnect deletes the account row; its correspondents go with it.
      db.prepare("DELETE FROM accounts WHERE id = 'acct-2'").run();
      const left = db
        .prepare('SELECT account_id AS a, address FROM correspondents ORDER BY a, address')
        .all()
        .map(r => `${r.a} ${r.address}`);
      assert.deepEqual(left, ['acct-1 friend@mail.example']);
    } finally {
      db.close();
    }
  });
});

test('v6 to v7 keeps existing threads and creates plans with the claim columns', () => {
  const file = tempDb();
  try {
    const db = file.open();
    migrate(db, MIGRATIONS.slice(0, 6));
    db.prepare(
      `INSERT INTO accounts(id, provider, address, capabilities, status, created_at, updated_at)
       VALUES('acct-1', 'google', 'a@b.c', '{}', 'ok', 0, 0)`,
    ).run();
    db.prepare(
      `INSERT INTO threads(account_id, remote_id, last_date, msg_count, unread_count, flagged, has_attach, rev)
       VALUES('acct-1', 'T-1', 100, 1, 0, 0, 0, 1)`,
    ).run();
    db.close();

    const db2 = file.open();
    const applied = migrate(db2, MIGRATIONS.slice(0, 7));
    assert.equal(applied.applied[applied.applied.length - 1], 7);
    assert.equal(
      db2.prepare("SELECT count(*) AS n FROM threads WHERE remote_id = 'T-1'").get()!.n,
      1,
      'the existing thread survives',
    );
    const cols = db2
      .prepare('PRAGMA table_info(plans)')
      .all()!
      .map(c => c.name);
    for (const c of ['op_id', 'calendar_id', 'input_hash', 'state'])
      assert.ok(cols.includes(c), `plans.${c} exists`);
    db2.close();
  } finally {
    file.cleanup();
  }
});

test('v7 to v8 keeps existing threads and adds the record and its history, empty', () => {
  const file = tempDb();
  try {
    const db = file.open();
    migrate(db, MIGRATIONS.slice(0, 7));
    db.prepare(
      `INSERT INTO accounts(id, provider, address, capabilities, status, created_at, updated_at)
       VALUES('acct-1', 'google', 'a@b.c', '{}', 'ok', 0, 0)`,
    ).run();
    db.prepare(
      `INSERT INTO threads(account_id, remote_id, last_date, msg_count, unread_count, flagged, has_attach, rev)
       VALUES('acct-1', 'T-1', 100, 1, 0, 0, 0, 1)`,
    ).run();
    db.close();

    const db2 = file.open();
    assert.deepEqual(migrate(db2, MIGRATIONS.slice(0, 8)).applied, [8]);
    assert.equal(
      db2.prepare("SELECT count(*) AS n FROM threads WHERE remote_id = 'T-1'").get()!.n,
      1,
    );
    for (const t of ['thread_record', 'thread_record_history'])
      assert.equal(db2.prepare(`SELECT count(*) AS n FROM ${t}`).get()!.n, 0, `${t} starts empty`);
    db2.close();
  } finally {
    file.cleanup();
  }
});

test("v8 to v9 copies each record its thread's last date and indexes Home by section, newest first", () => {
  const file = tempDb();
  try {
    const db = file.open();
    migrate(db, MIGRATIONS.slice(0, 8));
    db.prepare(
      `INSERT INTO accounts(id, provider, address, capabilities, status, created_at, updated_at)
       VALUES('acct-1', 'google', 'a@b.c', '{}', 'ok', 0, 0)`,
    ).run();
    db.prepare(
      `INSERT INTO threads(id, account_id, remote_id, last_date, msg_count, unread_count, flagged, has_attach, rev)
       VALUES(7, 'acct-1', 'T-1', 4200, 1, 0, 0, 0, 1)`,
    ).run();
    db.prepare(
      `INSERT INTO thread_record(thread_id, account_id, decided_from, job, section, treatment, why, sure, decided_by,
       decided_at) VALUES(7, 'acct-1', 'M-1', 'update', 'updates', 'full', 'A reason.', 1, 'facts', 1)`,
    ).run();
    db.close();

    const db2 = file.open();
    assert.deepEqual(migrate(db2, MIGRATIONS.slice(0, 9)).applied, [9]);
    assert.equal(
      db2.prepare('SELECT last_date FROM thread_record WHERE thread_id = 7').get()!.last_date,
      4200,
    );
    const plan = db2
      .prepare(
        "EXPLAIN QUERY PLAN SELECT thread_id FROM thread_record WHERE section = 'updates' ORDER BY last_date DESC, thread_id DESC LIMIT 5",
      )
      .all()
      .map(r => String(r.detail));
    assert.ok(
      plan.some(d => d.includes('thread_record_home')),
      plan.join('; '),
    );
    assert.ok(!plan.some(d => d.includes('TEMP B-TREE')), plan.join('; '));
    db2.close();
  } finally {
    file.cleanup();
  }
});

test('v9 to v10 indexes dated workflow rows in due order without a sort step', () => {
  const file = tempDb();
  try {
    const db = file.open();
    migrate(db, MIGRATIONS.slice(0, 9));
    db.prepare(
      `INSERT INTO accounts(id, provider, address, capabilities, status, created_at, updated_at)
       VALUES('acct-1', 'google', 'a@b.c', '{}', 'ok', 0, 0)`,
    ).run();
    db.prepare(
      `INSERT INTO threads(id, account_id, remote_id, last_date, msg_count, unread_count, flagged, has_attach, rev)
       VALUES(7, 'acct-1', 'T-1', 4200, 1, 0, 0, 0, 1), (8, 'acct-1', 'T-2', 5000, 1, 0, 0, 0, 1)`,
    ).run();
    db.prepare(
      `INSERT INTO thread_workflow(thread_id, account_id, sync_key, status, due_date, due_source, last_date)
       VALUES(7, 'acct-1', 'T-1', 'new', '2026-12-10', 'user', 4200),
             (8, 'acct-1', 'T-2', 'new', NULL, NULL, 5000)`,
    ).run();
    db.close();

    const db2 = file.open();
    assert.deepEqual(migrate(db2, MIGRATIONS.slice(0, 10)).applied, [10]);
    const index = db2
      .prepare("SELECT sql FROM sqlite_master WHERE name = 'thread_workflow_due_home'")
      .get<{ sql: string }>()!;
    assert.ok(index.sql.includes('WHERE due_date IS NOT NULL'), index.sql);
    const dated = db2
      .prepare(
        `SELECT thread_id FROM thread_workflow WHERE due_date IS NOT NULL
         ORDER BY due_date, last_date DESC, thread_id DESC`,
      )
      .all()
      .map(r => r.thread_id);
    assert.deepEqual(dated, [7]);
    const plan = db2
      .prepare(
        `EXPLAIN QUERY PLAN SELECT thread_id FROM thread_workflow WHERE due_date IS NOT NULL
         ORDER BY due_date, last_date DESC, thread_id DESC LIMIT 5`,
      )
      .all()
      .map(r => String(r.detail));
    assert.ok(
      plan.some(d => d.includes('thread_workflow_due_home')),
      plan.join('; '),
    );
    assert.ok(!plan.some(d => d.includes('TEMP B-TREE')), plan.join('; '));
    db2.close();
  } finally {
    file.cleanup();
  }
});

test('v10 to v11 adds events.ical_uid, backfills Google iCalUID, and indexes (calendar_id, ical_uid)', () => {
  const file = tempDb();
  try {
    const db = file.open();
    migrate(db, MIGRATIONS.slice(0, 10));
    db.prepare(
      `INSERT INTO accounts(id, provider, address, capabilities, status, created_at, updated_at)
       VALUES('acct-1', 'google', 'owner@mail.example', '{}', 'ok', 0, 0)`,
    ).run();
    db.prepare(
      `INSERT INTO calendars(id, account_id, remote_id, name, is_primary, hidden, read_only, selected)
       VALUES(1, 'acct-1', 'primary', 'Primary', 1, 0, 0, 1)`,
    ).run();
    db.prepare(
      `INSERT INTO events(calendar_id, remote_id, recurrence_id, status, all_day, data)
       VALUES(1, 'ev-google', '', 'confirmed', 0, '{"summary":"Sync","iCalUID":"sync-1@cal.example"}')`,
    ).run();
    db.prepare(
      `INSERT INTO events(calendar_id, remote_id, recurrence_id, status, all_day, data)
       VALUES(1, 'ev-nouid', '', 'confirmed', 0, '{"summary":"Plain"}')`,
    ).run();
    db.prepare(
      `INSERT INTO events(calendar_id, remote_id, recurrence_id, status, all_day, data)
       VALUES(1, 'ev-raw', '', 'confirmed', 0, 'not-json')`,
    ).run();
    db.prepare(
      `INSERT INTO events(calendar_id, remote_id, recurrence_id, status, all_day, data)
       VALUES(1, 'ev-badjson', '', 'confirmed', 0, '{"iCalUID":')`,
    ).run();
    db.prepare(
      `INSERT INTO events(calendar_id, remote_id, recurrence_id, status, all_day, data)
       VALUES(1, 'ev-numuid', '', 'confirmed', 0, '{"iCalUID":123}')`,
    ).run();
    db.prepare(
      `INSERT INTO events(calendar_id, remote_id, recurrence_id, status, all_day, data)
       VALUES(1, 'ev-emptyuid', '', 'confirmed', 0, '{"iCalUID":""}')`,
    ).run();
    db.close();

    const db2 = file.open();
    assert.deepEqual(migrate(db2, MIGRATIONS.slice(0, 11)).applied, [11]);
    const rows = (
      db2.prepare('SELECT remote_id, ical_uid FROM events ORDER BY remote_id').all() as {
        remote_id: string;
        ical_uid: string | null;
      }[]
    ).map(r => ({ ...r }));
    assert.deepEqual(rows, [
      { remote_id: 'ev-badjson', ical_uid: null },
      { remote_id: 'ev-emptyuid', ical_uid: null },
      { remote_id: 'ev-google', ical_uid: 'sync-1@cal.example' },
      { remote_id: 'ev-nouid', ical_uid: null },
      { remote_id: 'ev-numuid', ical_uid: null },
      { remote_id: 'ev-raw', ical_uid: null },
    ]);
    const plan = db2
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT e.id FROM events e JOIN calendars c ON c.id = e.calendar_id
         WHERE c.account_id = 'acct-1' AND e.ical_uid = 'sync-1@cal.example'`,
      )
      .all()
      .map(r => String(r.detail));
    assert.ok(
      plan.some(d => d.includes('events_ical_uid')),
      plan.join('; '),
    );
    db2.close();
  } finally {
    file.cleanup();
  }
});

test('v11 to v12 keeps records and marks inherited kind copies', () => {
  const file = tempDb();
  try {
    const db = file.open();
    migrate(db, MIGRATIONS.slice(0, 11));
    db.prepare(
      `INSERT INTO accounts(id, provider, address, capabilities, status, created_at, updated_at)
       VALUES('acct-1', 'google', 'a@b.c', '{}', 'ok', 0, 0)`,
    ).run();
    db.prepare(
      `INSERT INTO threads(id, account_id, remote_id, last_date, msg_count, unread_count, flagged, has_attach, rev)
       VALUES(7, 'acct-1', 'T-1', 4200, 1, 0, 0, 0, 1),
             (8, 'acct-1', 'T-2', 4300, 1, 0, 0, 0, 1)`,
    ).run();
    db.prepare(
      `INSERT INTO thread_record(thread_id, account_id, decided_from, job, section, treatment, why, sure, decided_by,
       decided_at, last_date)
       VALUES(7, 'acct-1', 'M-1', 'read', 'newsletters', 'full', 'You moved one of this kind here.', 1, 'facts', 10, 4200),
             (8, 'acct-1', 'M-2', 'update', 'updates', 'full', 'Plain facts.', 0, 'facts', 11, 4300)`,
    ).run();
    db.prepare(
      `INSERT INTO thread_record_history(id, thread_id, account_id, decided_from, job, section, treatment, why, sure,
       decided_by, decided_at, replaced_at)
       VALUES(11, 7, 'acct-1', 'M-0', 'read', 'newsletters', 'full', 'You moved one of this kind here.', 1, 'facts', 9, 10)`,
    ).run();
    db.close();

    const db2 = file.open();
    assert.deepEqual(migrate(db2, MIGRATIONS.slice(0, 12)).applied, [12]);
    assert.equal(
      db2.prepare('SELECT decided_by FROM thread_record WHERE thread_id = 7').get()!.decided_by,
      'kind',
    );
    assert.equal(
      db2.prepare('SELECT decided_by FROM thread_record WHERE thread_id = 8').get()!.decided_by,
      'facts',
    );
    assert.equal(
      db2.prepare('SELECT last_date FROM thread_record WHERE thread_id = 7').get()!.last_date,
      4200,
    );
    assert.equal(
      db2.prepare('SELECT decided_by FROM thread_record_history WHERE id = 11').get()!.decided_by,
      'kind',
    );
    const plan = db2
      .prepare(
        "EXPLAIN QUERY PLAN SELECT thread_id FROM thread_record WHERE section = 'newsletters' ORDER BY last_date DESC, thread_id DESC LIMIT 5",
      )
      .all()
      .map(r => String(r.detail));
    assert.ok(
      plan.some(d => d.includes('thread_record_home')),
      plan.join('; '),
    );
    db2.prepare('DELETE FROM threads WHERE id = 7').run();
    assert.equal(
      db2.prepare('SELECT count(*) AS n FROM thread_record WHERE thread_id = 7').get()!.n,
      0,
    );
    assert.equal(
      db2.prepare('SELECT count(*) AS n FROM thread_record_history WHERE thread_id = 7').get()!.n,
      0,
    );
    db2.close();
  } finally {
    file.cleanup();
  }
});

test('v12 to v13 adds action_json to thread_record and thread_record_history', () => {
  const file = tempDb();
  try {
    const db = file.open();
    migrate(db, MIGRATIONS.slice(0, 12));
    db.prepare(
      `INSERT INTO accounts(id, provider, address, capabilities, status, created_at, updated_at)
       VALUES('acct-1', 'google', 'a@b.example', '{}', 'ok', 0, 0)`,
    ).run();
    db.prepare(
      `INSERT INTO threads(id, account_id, remote_id, last_date, msg_count, unread_count, flagged, has_attach, rev)
       VALUES(1, 'acct-1', 'T-1', 4200, 1, 0, 0, 0, 1)`,
    ).run();
    db.prepare(
      `INSERT INTO thread_record(thread_id, account_id, decided_from, job, section, treatment, why, sure, decided_by,
       decided_at, last_date)
       VALUES(1, 'acct-1', 'M-1', 'update', 'updates', 'line', 'It notifies you.', 1, 'decisions', 10, 4200)`,
    ).run();
    db.close();

    const db2 = file.open();
    assert.deepEqual(migrate(db2, MIGRATIONS.slice(0, 13)).applied, [13]);
    assert.equal(
      db2.prepare('SELECT action_json FROM thread_record WHERE thread_id = 1').get()!.action_json,
      null,
    );
    db2
      .prepare('UPDATE thread_record SET action_json = ? WHERE thread_id = 1')
      .run(JSON.stringify({ kind: 'link', label: 'Open invite', url: 'https://invite.example/1' }));
    assert.match(
      String(
        db2.prepare('SELECT action_json FROM thread_record WHERE thread_id = 1').get()!.action_json,
      ),
      /Open invite/,
    );
    db2
      .prepare(
        `INSERT INTO thread_record_history(thread_id, account_id, decided_from, job, section, treatment, action_json, why, sure, decided_by, decided_at, replaced_at)
         VALUES(1, 'acct-1', 'M-0', 'update', 'updates', 'line', ?, 'History.', 1, 'decisions', 9, 10)`,
      )
      .run(JSON.stringify({ kind: 'calendar', label: 'Add to calendar' }));
    assert.match(
      String(
        db2.prepare('SELECT action_json FROM thread_record_history WHERE thread_id = 1').get()!
          .action_json,
      ),
      /Add to calendar/,
    );
    db2.close();
  } finally {
    file.cleanup();
  }
});
