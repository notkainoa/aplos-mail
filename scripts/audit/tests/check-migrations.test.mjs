import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  checkMigrations,
  parseArgs,
  parsePhaseOutput,
  resolveBaseRef,
} from '../check-migrations.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');

function runGit(cwd, args) {
  const res = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test Author',
      GIT_AUTHOR_EMAIL: 'test@mail.example',
      GIT_COMMITTER_NAME: 'Test Author',
      GIT_COMMITTER_EMAIL: 'test@mail.example',
    },
  });
  assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
  return res.stdout.trim();
}

/** Creates a disposable git repo containing a copy of the real store + contract + sqlite adapter. */
function makeTempStoreRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'aplos-mig-test-repo-'));
  mkdirSync(join(dir, 'packages/engine'), { recursive: true });
  mkdirSync(join(dir, 'packages/contract'), { recursive: true });
  mkdirSync(join(dir, 'apps/desktop/src/host'), { recursive: true });
  cpSync(
    join(REPO_ROOT, 'packages/engine/package.json'),
    join(dir, 'packages/engine/package.json'),
  );
  cpSync(join(REPO_ROOT, 'packages/engine/src'), join(dir, 'packages/engine/src'), {
    recursive: true,
  });
  cpSync(
    join(REPO_ROOT, 'packages/contract/package.json'),
    join(dir, 'packages/contract/package.json'),
  );
  cpSync(join(REPO_ROOT, 'packages/contract/src'), join(dir, 'packages/contract/src'), {
    recursive: true,
  });
  cpSync(
    join(REPO_ROOT, 'apps/desktop/src/host/sqlite.ts'),
    join(dir, 'apps/desktop/src/host/sqlite.ts'),
  );
  const scopeDir = join(dir, 'node_modules', '@aplos');
  mkdirSync(scopeDir, { recursive: true });
  symlinkSync(join(dir, 'packages', 'contract'), join(scopeDir, 'contract'), 'dir');
  symlinkSync(join(dir, 'packages', 'engine'), join(scopeDir, 'engine'), 'dir');
  // Note: node_modules is untracked (omitted from git add) and recreated in extracted base trees.
  runGit(dir, ['init', '-b', 'next']);
  runGit(dir, ['add', 'packages', 'apps']);
  runGit(dir, ['commit', '-m', 'base store']);
  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function appendMigration(repoDir, version, name, sql) {
  const padded = String(version).padStart(4, '0');
  const modName = `${padded}_${name}`;
  const exportName = `migration${padded}`;
  const migrationsDir = join(repoDir, 'packages/engine/src/store/migrations');
  writeFileSync(
    join(migrationsDir, `${modName}.ts`),
    `import type { Migration } from '../migrate';\n\nexport const ${exportName}: Migration = {\n  version: ${version},\n  name: '${name}',\n  sql: ${JSON.stringify(sql)},\n};\n`,
  );
  const indexPath = join(migrationsDir, 'index.ts');
  const current = readFileSync(indexPath, 'utf8');
  const next = current
    .replace(
      '\n/** Every migration in order.',
      `import { ${exportName} } from './${modName}';\n\n/** Every migration in order.`,
    )
    .replace(/\n\];\s*$/, `\n  ${exportName},\n];\n`);
  writeFileSync(indexPath, next);
}

describe('check-migrations arguments', () => {
  it('parses defaults and explicit flags', () => {
    const defaults = parseArgs([]);
    assert.equal(defaults.base, null);
    assert.equal(defaults.runtime, 'electron');

    const explicit = parseArgs(['--base', 'origin/next', '--runtime', 'node', '--repo', REPO_ROOT]);
    assert.equal(explicit.base, 'origin/next');
    assert.equal(explicit.runtime, 'node');
    assert.equal(explicit.repo, REPO_ROOT);
  });

  it('rejects unknown flags and bad runtime values', () => {
    assert.throws(() => parseArgs(['--nope']), /unknown argument/);
    assert.throws(() => parseArgs(['--runtime', 'bun']), /--runtime must be one of/);
    assert.throws(() => parseArgs(['--base']), /--base requires a value/);
  });

  it('extracts the last JSON line from phase stdout', () => {
    assert.deepEqual(parsePhaseOutput('Downloading Electron...\n{"ok":true}\n'), { ok: true });
    assert.throws(() => parsePhaseOutput('no json here'), /printed no JSON line/);
  });
});

describe('check-migrations base ref resolution', () => {
  const fakeGit =
    (map, mergeBases = {}) =>
    (_repo, args) => {
      if (args[0] === 'merge-base') {
        const key = `${args[1]}..${args[2]}`;
        const sha = mergeBases[key];
        return sha
          ? { ok: true, stdout: sha, stderr: '', status: 0 }
          : { ok: false, stdout: '', stderr: 'no common ancestor', status: 1 };
      }
      const ref = args.at(-1).replace(/\^\{commit\}$/, '');
      const sha = map[ref];
      return sha
        ? { ok: true, stdout: sha, stderr: '', status: 0 }
        : { ok: false, stdout: '', stderr: 'not found', status: 128 };
    };

  it('prefers explicit --base, then GITHUB_BASE_REF, then origin/next, then HEAD^', () => {
    const git = fakeGit({
      HEAD: 'aaa',
      'origin/next': 'bbb',
      'origin/revamp': 'ccc',
      'HEAD^': 'ddd',
      custom: 'eee',
    });
    assert.deepEqual(resolveBaseRef('/r', { explicitBase: 'custom', env: {}, git }), {
      ref: 'custom',
      sha: 'eee',
    });
    assert.deepEqual(
      resolveBaseRef('/r', {
        env: { GITHUB_BASE_SHA: 'ddd', GITHUB_BASE_REF: 'revamp' },
        git: fakeGit({ HEAD: 'aaa', ddd: 'ddd', 'origin/revamp': 'ccc' }),
      }),
      {
        ref: 'ddd',
        sha: 'ddd',
      },
    );
    assert.deepEqual(resolveBaseRef('/r', { env: { GITHUB_BASE_REF: 'revamp' }, git }), {
      ref: 'origin/revamp',
      sha: 'ccc',
    });
    assert.deepEqual(resolveBaseRef('/r', { env: {}, git }), {
      ref: 'origin/next',
      sha: 'bbb',
    });
  });

  it('uses merge-base when a local branch is behind origin/next, and falls back to HEAD^ if merge-base equals HEAD', () => {
    const diverged = fakeGit(
      { HEAD: 'aaa', 'origin/next': 'bbb', 'HEAD^': 'ddd' },
      { 'bbb..aaa': 'anc' },
    );
    assert.deepEqual(resolveBaseRef('/r', { env: {}, git: diverged }), {
      ref: 'origin/next',
      sha: 'anc',
    });

    const behind = fakeGit(
      { HEAD: 'aaa', 'origin/next': 'bbb', 'HEAD^': 'ddd' },
      { 'bbb..aaa': 'aaa' },
    );
    assert.deepEqual(resolveBaseRef('/r', { env: {}, git: behind }), {
      ref: 'HEAD^',
      sha: 'ddd',
    });
  });

  it('falls back to HEAD^ when HEAD is already at origin/next', () => {
    const git = fakeGit({ HEAD: 'aaa', 'origin/next': 'aaa', 'HEAD^': 'bbb' });
    assert.deepEqual(resolveBaseRef('/r', { env: {}, git }), { ref: 'HEAD^', sha: 'bbb' });
  });

  it('errors clearly when no base revision resolves', () => {
    const git = fakeGit({ HEAD: 'aaa' });
    assert.throws(() => resolveBaseRef('/r', { env: {}, git }), /cannot resolve a base revision/);
  });
});

describe('check-migrations end-to-end (system Node runtime)', () => {
  it('passes when HEAD adds a valid forward migration on top of a seeded base DB', () => {
    const repo = makeTempStoreRepo();
    try {
      const indexText = readFileSync(
        join(repo.dir, 'packages/engine/src/store/migrations/index.ts'),
        'utf8',
      );
      const baseCount = (indexText.match(/migration\d{4}/g) ?? []).length / 2;
      appendMigration(
        repo.dir,
        baseCount + 1,
        'ci_smoke_table',
        'CREATE TABLE ci_smoke_table(id INTEGER PRIMARY KEY, label TEXT NOT NULL) STRICT;',
      );
      runGit(repo.dir, ['add', 'packages', 'apps']);
      runGit(repo.dir, ['commit', '-m', 'add valid forward migration']);

      const result = checkMigrations({ repo: repo.dir, base: 'HEAD^', runtime: 'node' });
      assert.equal(result.verified.fromSchemaVersion, baseCount);
      assert.equal(result.verified.toSchemaVersion, baseCount + 1);
      assert.equal(result.verified.applied, 1);
    } finally {
      repo.cleanup();
    }
  });

  it('fails when an already-shipped migration is edited in place', () => {
    const repo = makeTempStoreRepo();
    try {
      const firstPath = join(repo.dir, 'packages/engine/src/store/migrations/0001_initial.ts');
      const original = readFileSync(firstPath, 'utf8');
      const edited = original.replace('CREATE TABLE meta', '-- edited in place\nCREATE TABLE meta');
      assert.notEqual(edited, original, 'fixture edit must modify migration 0001');
      writeFileSync(firstPath, edited);
      runGit(repo.dir, ['add', 'packages', 'apps']);
      runGit(repo.dir, ['commit', '-m', 'edit shipped migration']);

      assert.throws(
        () => checkMigrations({ repo: repo.dir, base: 'HEAD^', runtime: 'node' }),
        /edited after it shipped/,
      );
    } finally {
      repo.cleanup();
    }
  });

  it('fails when a new forward migration has broken SQL', () => {
    const repo = makeTempStoreRepo();
    try {
      const indexText = readFileSync(
        join(repo.dir, 'packages/engine/src/store/migrations/index.ts'),
        'utf8',
      );
      const baseCount = (indexText.match(/migration\d{4}/g) ?? []).length / 2;
      appendMigration(
        repo.dir,
        baseCount + 1,
        'broken_forward',
        'INSERT INTO table_that_does_not_exist(a) VALUES(1);',
      );
      runGit(repo.dir, ['add', 'packages', 'apps']);
      runGit(repo.dir, ['commit', '-m', 'add broken migration']);

      assert.throws(
        () => checkMigrations({ repo: repo.dir, base: 'HEAD^', runtime: 'node' }),
        /Migration .* failed/,
      );
    } finally {
      repo.cleanup();
    }
  });

  it('fails when a migration corrupts seeded row contents without changing counts', () => {
    const repo = makeTempStoreRepo();
    try {
      const indexText = readFileSync(
        join(repo.dir, 'packages/engine/src/store/migrations/index.ts'),
        'utf8',
      );
      const baseCount = (indexText.match(/migration\d{4}/g) ?? []).length / 2;
      appendMigration(
        repo.dir,
        baseCount + 1,
        'corrupt_message',
        "UPDATE messages SET subject = 'corrupted' WHERE remote_id = 'msg-mig-1';",
      );
      runGit(repo.dir, ['add', 'packages', 'apps']);
      runGit(repo.dir, ['commit', '-m', 'add row-corrupting migration']);

      assert.throws(
        () => checkMigrations({ repo: repo.dir, base: 'HEAD^', runtime: 'node' }),
        /seeded messages preserved/,
      );
    } finally {
      repo.cleanup();
    }
  });

  it('fails when a migration drops message_folders placements while keeping core row counts', () => {
    const repo = makeTempStoreRepo();
    try {
      const indexText = readFileSync(
        join(repo.dir, 'packages/engine/src/store/migrations/index.ts'),
        'utf8',
      );
      const baseCount = (indexText.match(/migration\d{4}/g) ?? []).length / 2;
      appendMigration(repo.dir, baseCount + 1, 'drop_placements', 'DELETE FROM message_folders;');
      runGit(repo.dir, ['add', 'packages', 'apps']);
      runGit(repo.dir, ['commit', '-m', 'add placement-dropping migration']);

      assert.throws(
        () => checkMigrations({ repo: repo.dir, base: 'HEAD^', runtime: 'node' }),
        /seeded messageFolders preserved/,
      );
    } finally {
      repo.cleanup();
    }
  });

  it('passes against the real repository HEAD', () => {
    const result = checkMigrations({ repo: REPO_ROOT, base: 'HEAD', runtime: 'node' });
    assert.equal(result.verified.applied, 0);
    assert.equal(result.verified.fromSchemaVersion, result.verified.toSchemaVersion);
  });
});
