#!/usr/bin/env node
// Previous-revision SQLite migration check. Usage:
//   node scripts/audit/check-migrations.mjs [--base <ref>] [--runtime electron|node] [--repo <dir>]
//
// Extracts the store + sqlite opener from the previous revision (base branch on a PR, origin/next
// when HEAD is ahead of it, or HEAD^ on a branch push), seeds a realistic fixture mail.db using
// that previous schema, then opens and upgrades the same mail.db with the current working tree's
// migrations. Verifies schema version, history checksums, epoch preservation, PRAGMA integrity_check,
// PRAGMA foreign_key_check, seeded row preservation, post-upgrade writes, and idempotent reopen.
// Runs database phases under Electron's own Node by default (scripts/audit/electron-node.mjs) so
// node:sqlite matches the runtime the app ships.
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const AUDIT_DIR = dirname(SCRIPT_PATH);
const DEFAULT_REPO_ROOT = resolve(AUDIT_DIR, '..', '..');
const ELECTRON_NODE = join(AUDIT_DIR, 'electron-node.mjs');
const ARCHIVE_PATHS = [
  'packages/engine/package.json',
  'packages/engine/src',
  'packages/contract/package.json',
  'packages/contract/src',
  'apps/desktop/src/host/sqlite.ts',
];
const SEED_TIMESTAMP = Date.UTC(2026, 9, 27, 9, 0, 0);
const ACCOUNT_ID = 'acct-mig-1';
const SUBPROCESS_TIMEOUT_MS = 60_000;

export const RUNTIMES = ['electron', 'node'];

/** Parses CLI flags for both the outer runner and internal worker phases. */
export function parseArgs(argv) {
  const options = {
    base: null,
    runtime: 'electron',
    repo: DEFAULT_REPO_ROOT,
    phase: null,
    storeRoot: null,
    db: null,
    expected: null,
  };
  const args = [...argv];
  while (args.length > 0) {
    const flag = args.shift();
    if (flag === '--base') options.base = requireValue(flag, args.shift());
    else if (flag === '--runtime') {
      const value = requireValue(flag, args.shift());
      if (!RUNTIMES.includes(value)) {
        throw new Error(`--runtime must be one of ${RUNTIMES.join(', ')}; got ${value}`);
      }
      options.runtime = value;
    } else if (flag === '--repo') options.repo = resolve(requireValue(flag, args.shift()));
    else if (flag === '--phase') options.phase = requireValue(flag, args.shift());
    else if (flag === '--store-root') options.storeRoot = resolve(requireValue(flag, args.shift()));
    else if (flag === '--db') options.db = resolve(requireValue(flag, args.shift()));
    else if (flag === '--expected') options.expected = JSON.parse(requireValue(flag, args.shift()));
    else if (flag === '--expected-file') {
      options.expected = JSON.parse(
        readFileSync(resolve(requireValue(flag, args.shift())), 'utf8'),
      );
    } else throw new Error(`unknown argument ${flag}`);
  }
  return options;
}

function requireValue(flag, value) {
  if (value === undefined || value === '') throw new Error(`${flag} requires a value`);
  return value;
}

function runGit(repo, args) {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8', timeout: 30_000 });
  return {
    ok: result.status === 0 && !result.error,
    stdout: String(result.stdout ?? '').trim(),
    stderr: String(result.stderr ?? '').trim(),
    status: result.status,
  };
}

/**
 * Resolves the previous revision to seed from:
 * 1. Explicit `--base <ref>`,
 * 2. `origin/${GITHUB_BASE_REF}` on GitHub Actions pull requests (using `merge-base` when available
 *    so a stale local checkout is compared against its true divergence point),
 * 3. `origin/next` (or its `merge-base` with `HEAD`) when distinct from `HEAD`,
 * 4. `HEAD^` (previous commit on the current branch).
 */
export function resolveBaseRef(
  repo,
  { explicitBase = null, env = process.env, git = runGit } = {},
) {
  const revParse = ref => {
    const res = git(repo, ['rev-parse', '--verify', `${ref}^{commit}`]);
    return res.ok && res.stdout ? res.stdout : null;
  };
  const mergeBase = (a, b) => {
    const res = git(repo, ['merge-base', a, b]);
    return res.ok && res.stdout ? res.stdout : null;
  };
  if (explicitBase) {
    const sha = revParse(explicitBase);
    if (!sha) throw new Error(`cannot resolve --base ref "${explicitBase}" in ${repo}`);
    return { ref: explicitBase, sha };
  }
  const headSha = revParse('HEAD');
  const githubBaseSha = env.GITHUB_BASE_SHA?.trim();
  if (githubBaseSha) {
    const resolvedSha = revParse(githubBaseSha);
    if (resolvedSha) return { ref: githubBaseSha, sha: resolvedSha };
  }
  const githubBase = env.GITHUB_BASE_REF?.trim();
  if (githubBase) {
    const remoteRef = `origin/${githubBase}`;
    const remoteSha = revParse(remoteRef);
    if (remoteSha) {
      const baseSha = headSha ? (mergeBase(remoteSha, headSha) ?? remoteSha) : remoteSha;
      return { ref: remoteRef, sha: baseSha };
    }
  }
  const originNext = revParse('origin/next');
  if (originNext) {
    const baseSha = headSha ? (mergeBase(originNext, headSha) ?? originNext) : originNext;
    if (baseSha !== headSha) return { ref: 'origin/next', sha: baseSha };
  }
  const parent = revParse('HEAD^');
  if (parent) return { ref: 'HEAD^', sha: parent };
  throw new Error(
    'cannot resolve a base revision (tried GITHUB_BASE_REF, origin/next, HEAD^); pass --base <ref> or fetch git history',
  );
}

/** Extracts the base revision's store and sqlite adapter into `destDir` without modifying the repo. */
export function extractStoreTree(repo, sha, destDir) {
  mkdirSync(destDir, { recursive: true });
  const archive = spawnSync('git', ['archive', sha, '--', ...ARCHIVE_PATHS], {
    cwd: repo,
    maxBuffer: 50 * 1024 * 1024,
    timeout: 30_000,
  });
  if (archive.status !== 0 || archive.error) {
    const detail = String(archive.stderr ?? archive.error?.message ?? '').trim();
    throw new Error(`git archive failed for ${sha}: ${detail}`);
  }
  const untar = spawnSync('tar', ['-x', '-C', destDir], {
    input: archive.stdout,
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (untar.status !== 0 || untar.error) {
    const detail = String(untar.stderr ?? untar.error?.message ?? '').trim();
    throw new Error(`tar extract failed for ${sha}: ${detail}`);
  }
  for (const rel of ARCHIVE_PATHS) {
    if (!existsSync(join(destDir, rel))) {
      throw new Error(`base revision ${sha} is missing expected path ${rel}`);
    }
  }
  const scopeDir = join(destDir, 'node_modules', '@aplos');
  mkdirSync(scopeDir, { recursive: true });
  symlinkSync(join(destDir, 'packages', 'contract'), join(scopeDir, 'contract'), 'dir');
  symlinkSync(join(destDir, 'packages', 'engine'), join(scopeDir, 'engine'), 'dir');
}

/** Deterministic fixture commits seeded on the base schema before upgrading to HEAD. */
export function buildSeedWrites() {
  return [
    {
      kind: 'account',
      id: ACCOUNT_ID,
      provider: 'google',
      address: 'owner@mail.example',
      capabilities: { labels: true, drafts: true },
      status: { state: 'ok' },
    },
    {
      kind: 'folder',
      accountId: ACCOUNT_ID,
      remoteId: 'INBOX',
      name: 'Inbox',
      role: 'inbox',
      folderKind: 'system',
    },
    {
      kind: 'folder',
      accountId: ACCOUNT_ID,
      remoteId: 'SENT',
      name: 'Sent',
      role: 'sent',
      folderKind: 'system',
    },
    {
      kind: 'folder',
      accountId: ACCOUNT_ID,
      remoteId: 'Label_Receipts',
      name: 'Receipts',
      folderKind: 'label',
    },
    {
      kind: 'message',
      accountId: ACCOUNT_ID,
      remoteId: 'msg-mig-1',
      remoteThreadId: 'thr-mig-1',
      from: { address: 'alice@mail.example', name: 'Alice Example' },
      to: [{ address: 'owner@mail.example' }],
      cc: [],
      subject: 'Migration fixture conversation',
      snippet: 'Checking that existing rows survive schema upgrades.',
      date: SEED_TIMESTAMP,
      internalDate: SEED_TIMESTAMP,
      flags: { seen: false, flagged: false, draft: false, fromMe: false },
      folders: [{ folder: 'INBOX' }],
    },
    {
      kind: 'message',
      accountId: ACCOUNT_ID,
      remoteId: 'msg-mig-2',
      remoteThreadId: 'thr-mig-1',
      from: { address: 'owner@mail.example', name: 'Owner Example' },
      to: [{ address: 'alice@mail.example' }],
      cc: [],
      subject: 'Re: Migration fixture conversation',
      snippet: 'Reply in the same conversation.',
      date: SEED_TIMESTAMP + 60_000,
      internalDate: SEED_TIMESTAMP + 60_000,
      flags: { seen: true, flagged: false, draft: false, fromMe: true },
      folders: [{ folder: 'SENT' }],
    },
    {
      kind: 'message',
      accountId: ACCOUNT_ID,
      remoteId: 'msg-mig-3',
      remoteThreadId: 'thr-mig-2',
      from: { address: 'billing@store.example', name: 'Store Billing' },
      to: [{ address: 'owner@mail.example' }],
      cc: [],
      subject: 'Order receipt #1001',
      snippet: 'Receipt stored in a user label.',
      date: SEED_TIMESTAMP + 120_000,
      internalDate: SEED_TIMESTAMP + 120_000,
      flags: { seen: true, flagged: false, draft: false, fromMe: false },
      folders: [{ folder: 'Label_Receipts' }],
    },
    {
      kind: 'workflow',
      accountId: ACCOUNT_ID,
      remoteThreadId: 'thr-mig-1',
      patch: { dueDate: '2026-12-15', dueSource: 'user' },
    },
    {
      kind: 'calendar',
      accountId: ACCOUNT_ID,
      remoteId: 'cal-mig-primary',
      name: 'Primary',
      primary: true,
      hidden: false,
      selected: true,
      readOnly: false,
      timeZone: 'UTC',
    },
    {
      kind: 'event',
      accountId: ACCOUNT_ID,
      calendarRemoteId: 'cal-mig-primary',
      remoteId: 'evt-mig-1',
      rows: [
        {
          status: 'confirmed',
          startUtc: SEED_TIMESTAMP + 3_600_000,
          endUtc: SEED_TIMESTAMP + 7_200_000,
          allDay: false,
          data: JSON.stringify({ iCalUID: 'evt-mig-1@mail.example', summary: 'Team sync' }),
        },
      ],
    },
    {
      kind: 'meta',
      key: 'migration.fixture',
      value: 'seeded-on-base',
    },
  ];
}

function buildPostUpgradeWrite() {
  return [
    {
      kind: 'message',
      accountId: ACCOUNT_ID,
      remoteId: 'msg-mig-post-upgrade',
      remoteThreadId: 'thr-mig-post',
      from: { address: 'bob@mail.example', name: 'Bob Example' },
      to: [{ address: 'owner@mail.example' }],
      cc: [],
      subject: 'Post-upgrade message',
      snippet: 'Confirms writes work after forward migration.',
      date: SEED_TIMESTAMP + 180_000,
      internalDate: SEED_TIMESTAMP + 180_000,
      flags: { seen: false, flagged: false, draft: false, fromMe: false },
      folders: [{ folder: 'INBOX' }],
    },
  ];
}

async function loadStoreModules(storeRoot) {
  const sqliteUrl = pathToFileURL(join(storeRoot, 'apps/desktop/src/host/sqlite.ts')).href;
  const storeUrl = pathToFileURL(join(storeRoot, 'packages/engine/src/store/index.ts')).href;
  const [{ openSqlite }, { openStore, MIGRATIONS }] = await Promise.all([
    import(sqliteUrl),
    import(storeUrl),
  ]);
  return { openSqlite, openStore, MIGRATIONS };
}

function readCounts(store) {
  return store.read(q => ({
    accounts: Number(q.get('SELECT count(*) AS n FROM accounts')?.n ?? 0),
    folders: Number(q.get('SELECT count(*) AS n FROM folders')?.n ?? 0),
    threads: Number(q.get('SELECT count(*) AS n FROM threads')?.n ?? 0),
    messages: Number(q.get('SELECT count(*) AS n FROM messages')?.n ?? 0),
    metaMarker: q.get('SELECT value FROM meta WHERE key = ?', 'migration.fixture')?.value ?? null,
  }));
}

function readSnapshot(store) {
  return store.read(q => ({
    accounts: q.all('SELECT id, provider, address, capabilities, status FROM accounts ORDER BY id'),
    folders: q.all(
      'SELECT account_id, remote_id, name, role, kind FROM folders ORDER BY account_id, remote_id',
    ),
    threads: q.all(
      `SELECT account_id, remote_id, subject, snippet, first_date, last_date, msg_count, unread_count, flagged
       FROM threads ORDER BY account_id, remote_id`,
    ),
    messages: q.all(
      `SELECT m.account_id, m.remote_id, t.remote_id AS thread_remote_id, m.from_addr, m.from_name,
              m.to_json, m.cc_json, m.subject, m.snippet, m.date, m.internal_date, m.flags
       FROM messages m JOIN threads t ON t.id = m.thread_id
       ORDER BY m.account_id, m.remote_id`,
    ),
    messageFolders: q.all(
      `SELECT m.account_id, m.remote_id AS message_remote_id, f.remote_id AS folder_remote_id
       FROM message_folders mf
       JOIN messages m ON m.id = mf.message_id
       JOIN folders f ON f.id = mf.folder_id
       ORDER BY m.account_id, m.remote_id, f.remote_id`,
    ),
    threadFolders: q.all(
      `SELECT t.account_id, t.remote_id AS thread_remote_id, f.remote_id AS folder_remote_id,
              tf.last_date, tf.unread
       FROM thread_folders tf
       JOIN threads t ON t.id = tf.thread_id
       JOIN folders f ON f.id = tf.folder_id
       ORDER BY t.account_id, t.remote_id, f.remote_id`,
    ),
    workflow: q.all(
      `SELECT t.account_id, t.remote_id AS thread_remote_id, w.status, w.due_date, w.due_source,
              w.later_until, w.hidden_from_home
       FROM thread_workflow w
       JOIN threads t ON t.id = w.thread_id
       ORDER BY t.account_id, t.remote_id`,
    ),
    calendars: q.all(
      `SELECT account_id, remote_id, name, is_primary, hidden, read_only, selected
       FROM calendars ORDER BY account_id, remote_id`,
    ),
    events: q.all(
      `SELECT c.account_id, c.remote_id AS calendar_remote_id, e.remote_id, e.recurrence_id,
              e.status, e.start_utc, e.end_utc, e.all_day, e.data
       FROM events e
       JOIN calendars c ON c.id = e.calendar_id
       ORDER BY c.account_id, c.remote_id, e.remote_id, e.recurrence_id`,
    ),
    metaMarker: q.get('SELECT value FROM meta WHERE key = ?', 'migration.fixture')?.value ?? null,
  }));
}

/** Phase 1 (runs inside the target runtime): seeds a fixture database on the base revision's store. */
export async function seedDatabase(storeRoot, dbPath) {
  const { openSqlite, openStore } = await loadStoreModules(storeRoot);
  const db = openSqlite(dbPath);
  let store = null;
  try {
    store = openStore(db, { now: () => SEED_TIMESTAMP });
    store.commit({ opId: 'mig-check-seed', origin: 'sync', writes: buildSeedWrites() });
    const counts = readCounts(store);
    const snapshot = readSnapshot(store);
    return {
      schemaVersion: store.schemaVersion,
      dbEpoch: store.dbEpoch,
      seq: store.seq(),
      counts,
      snapshot,
    };
  } finally {
    if (store) store.close();
    else db.close();
  }
}

/** Phase 2 (runs inside the target runtime): upgrades the seeded DB to HEAD and verifies invariants. */
export async function verifyUpgrade(storeRoot, dbPath, baseline) {
  const { openSqlite, openStore, MIGRATIONS } = await loadStoreModules(storeRoot);
  let upgradeHook = null;
  const db = openSqlite(dbPath);
  let store = null;
  let postWriteSeq = 0;
  try {
    store = openStore(db, {
      now: () => SEED_TIMESTAMP + 180_000,
      beforeUpgrade: (from, to) => {
        upgradeHook = { from, to };
      },
    });
    assertEqual(store.schemaVersion, MIGRATIONS.length, 'upgraded schemaVersion');
    if (store.schemaVersion < baseline.schemaVersion) {
      throw new Error(
        `schema version regressed from ${baseline.schemaVersion} to ${store.schemaVersion}`,
      );
    }
    const appliedCount = store.schemaVersion - baseline.schemaVersion;
    if (appliedCount > 0) {
      assertEqual(upgradeHook?.from, baseline.schemaVersion, 'beforeUpgrade from');
      assertEqual(upgradeHook?.to, store.schemaVersion, 'beforeUpgrade to');
    } else if (upgradeHook !== null) {
      throw new Error(`unexpected beforeUpgrade call when schema version did not change`);
    }
    assertEqual(store.dbEpoch, baseline.dbEpoch, 'dbEpoch preserved across upgrade');
    assertEqual(store.seq(), baseline.seq, 'seq preserved across upgrade');

    const integrity = db.prepare('PRAGMA integrity_check').all();
    if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok') {
      throw new Error(`PRAGMA integrity_check failed: ${JSON.stringify(integrity)}`);
    }
    const fkErrors = db.prepare('PRAGMA foreign_key_check').all();
    if (fkErrors.length > 0) {
      throw new Error(`PRAGMA foreign_key_check failed: ${JSON.stringify(fkErrors)}`);
    }

    const countsBefore = readCounts(store);
    assertEqual(countsBefore.accounts, baseline.counts.accounts, 'accounts count preserved');
    assertEqual(countsBefore.folders, baseline.counts.folders, 'folders count preserved');
    assertEqual(countsBefore.threads, baseline.counts.threads, 'threads count preserved');
    assertEqual(countsBefore.messages, baseline.counts.messages, 'messages count preserved');
    assertEqual(countsBefore.metaMarker, 'seeded-on-base', 'meta marker preserved');

    if (baseline.snapshot) {
      const snapshotAfter = readSnapshot(store);
      for (const key of Object.keys(baseline.snapshot)) {
        assertDeepEqual(snapshotAfter[key], baseline.snapshot[key], `seeded ${key} preserved`);
      }
    }

    const commit = store.commit({
      opId: 'mig-check-post-upgrade',
      origin: 'sync',
      writes: buildPostUpgradeWrite(),
    });
    postWriteSeq = commit.seq;
    if (postWriteSeq <= baseline.seq) {
      throw new Error(
        `post-upgrade commit did not advance seq (was ${baseline.seq}, got ${postWriteSeq})`,
      );
    }
    const countsAfter = readCounts(store);
    assertEqual(countsAfter.messages, baseline.counts.messages + 1, 'post-upgrade message count');
    assertEqual(countsAfter.threads, baseline.counts.threads + 1, 'post-upgrade thread count');
  } finally {
    if (store) store.close();
    else db.close();
  }

  // Reopening an already-upgraded database must be an idempotent no-op.
  let reopenedUpgrade = false;
  const reopenDb = openSqlite(dbPath);
  let reopened = null;
  try {
    reopened = openStore(reopenDb, {
      beforeUpgrade: () => {
        reopenedUpgrade = true;
      },
    });
    if (reopenedUpgrade) throw new Error('reopening upgraded database triggered beforeUpgrade');
    assertEqual(reopened.dbEpoch, baseline.dbEpoch, 'reopen dbEpoch');
    assertEqual(reopened.seq(), postWriteSeq, 'reopen seq');
    return {
      fromSchemaVersion: baseline.schemaVersion,
      toSchemaVersion: reopened.schemaVersion,
      applied: reopened.schemaVersion - baseline.schemaVersion,
      postWriteSeq,
    };
  } finally {
    if (reopened) reopened.close();
    else reopenDb.close();
  }
}

function assertEqual(actual, expected, label) {
  if (actual !== expected) {
    throw new Error(
      `${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

function assertDeepEqual(actual, expected, label) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

/** Extracts the JSON payload printed by a worker phase (ignoring any preceding runtime notices). */
export function parsePhaseOutput(stdout) {
  const lines = String(stdout ?? '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  const line = lines.findLast(candidate => candidate.startsWith('{'));
  if (!line)
    throw new Error(`migration phase printed no JSON line; stdout was ${JSON.stringify(stdout)}`);
  return JSON.parse(line);
}

function runPhase(runtime, phaseArgs) {
  const tsxEntry = import.meta.resolve('tsx');
  const commandArgs =
    runtime === 'electron'
      ? [ELECTRON_NODE, '--import', tsxEntry, SCRIPT_PATH, ...phaseArgs]
      : ['--import', tsxEntry, SCRIPT_PATH, ...phaseArgs];
  const run = spawnSync(process.execPath, commandArgs, {
    cwd: DEFAULT_REPO_ROOT,
    encoding: 'utf8',
    timeout: SUBPROCESS_TIMEOUT_MS,
  });
  if (run.status !== 0 || run.error) {
    const stderr = String(run.stderr ?? '').trim();
    const stdout = String(run.stdout ?? '').trim();
    const detail = stderr || stdout || String(run.error?.message ?? `exit ${run.status}`);
    throw new Error(detail);
  }
  return parsePhaseOutput(run.stdout);
}

/** Runs the full base-revision seed -> HEAD upgrade verification and cleans up its temp directory. */
export function checkMigrations(options = {}) {
  const repo = resolve(options.repo ?? DEFAULT_REPO_ROOT);
  const runtime = options.runtime ?? 'electron';
  const base = resolveBaseRef(repo, {
    explicitBase: options.base ?? null,
    env: options.env ?? process.env,
  });
  const tempDir = mkdtempSync(join(tmpdir(), 'aplos-mig-check-'));
  try {
    const baseDir = join(tempDir, 'base');
    const dbPath = join(tempDir, 'mail.db');
    extractStoreTree(repo, base.sha, baseDir);
    const baseline = runPhase(runtime, [
      '--phase',
      'seed',
      '--store-root',
      baseDir,
      '--db',
      dbPath,
    ]);
    const baselinePath = join(tempDir, 'baseline.json');
    writeFileSync(baselinePath, JSON.stringify(baseline));
    const verified = runPhase(runtime, [
      '--phase',
      'verify',
      '--store-root',
      repo,
      '--db',
      dbPath,
      '--expected-file',
      baselinePath,
    ]);
    return { base, baseline, verified };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.phase === 'seed') {
    const result = await seedDatabase(options.storeRoot, options.db);
    console.log(JSON.stringify(result));
    return;
  }
  if (options.phase === 'verify') {
    const result = await verifyUpgrade(options.storeRoot, options.db, options.expected);
    console.log(JSON.stringify(result));
    return;
  }
  const { base, verified } = checkMigrations(options);
  console.log(
    `migrations ok: ${base.ref} (${base.sha.slice(0, 9)}, schema v${verified.fromSchemaVersion}) -> HEAD (schema v${verified.toSchemaVersion}, applied ${verified.applied}), integrity_check ok, foreign_key_check ok, post-upgrade write ok`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === SCRIPT_PATH) {
  main().catch(error => {
    console.error(`check-migrations failed: ${error?.message ?? error}`);
    process.exit(1);
  });
}
