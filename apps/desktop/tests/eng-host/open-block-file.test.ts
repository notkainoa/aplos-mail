/**
 * Host integration test for S8c (sharing a block or panel by `.json` file; RETHINK.md Part 3 item 20).
 * Exercises:
 * - electron-builder `fileAssociations` config in `apps/desktop/package.json`
 * - `blockFileArgs` (first-launch & second-instance argv filtering)
 * - `readBlockFile` + `createEventHub` cold-start buffering + `listenOpenBlockFile` -> `openBlockPreview`
 * - Valid block file -> real engine `Blocks/preview` -> nothing written before Add -> `Add` writes via `Blocks/save` -> Undo removes it via `Blocks/restore`
 * - Cancel writes nothing
 * - Broken files (invalid JSON, unrecognised JSON, and schema-invalid block) show plain reasons and write nothing
 * - Panel manifest `.json` file opens its manifest access preview (`askLine` / `actionsLine`) and writes nothing
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@aplos/contract/client';
import { createEngine, laneExtensions } from '../../../../packages/engine/src/index';
import { fakeClock } from '../../../../packages/engine/src/clock/module';
import { createLogger } from '../../../../packages/engine/src/diag/log';
import { openStore } from '../../../../packages/engine/src/store';
import { T0 } from '../../../../packages/engine/tests/store/helpers';
import { nodeBlockFiles } from '../../src/host/blocks/files';
import { openSqlite } from '../../src/host/sqlite';
import {
  BLOCK_FILE_EVENT,
  MAX_BLOCK_FILE_BYTES,
  blockFileArgs,
  classifyBlockFile,
  readBlockFile,
} from '../../src/main/block-file';
import { createEventHub } from '../../src/shared/event-hub';
import { createLiveBlockPreviewPort } from '../../src/renderer/screens/check/livePorts';
import {
  MAX_OPEN_BLOCK_CHARS,
  listenOpenBlockFile,
  parseOpenBlockFile,
} from '../../src/renderer/shell/openBlockFile';
import { closeSheet, openBlockPreview, openSheet } from '../../src/renderer/shell';
import { getSheet } from '../../src/renderer/shell/store-sheet';
import { actionsLine, askLine } from '../../src/renderer/shell/panels/installs';

async function startLiveEngine(t: test.TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'aplos-s8c-host-'));
  const blocksDir = join(dir, 'blocks');
  const incomingDir = join(dir, 'incoming');
  await mkdir(blocksDir, { recursive: true });
  await mkdir(incomingDir, { recursive: true });

  const clock = fakeClock(T0);
  const log = createLogger({ sink: { write: () => undefined }, salt: 's8c', clock });
  const store = openStore(openSqlite(join(dir, 'mail.db')), {
    now: () => clock.now(),
    extensions: laneExtensions(),
  });
  const engine = await createEngine({
    store,
    clock,
    log,
    ports: { blockFiles: { user: nodeBlockFiles(blocksDir) } },
  });
  const session = engine.connect();
  const client = createClient(session);

  t.after(async () => {
    closeSheet();
    session.close();
    await engine.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  });

  return { client, blocksDir, incomingDir };
}

test('packaged app config registers .json block file association', async () => {
  const pkgPath = join(import.meta.dirname, '../../package.json');
  const pkg = JSON.parse(await readFile(pkgPath, 'utf8')) as {
    build?: { fileAssociations?: Array<{ ext?: string; role?: string; rank?: string }> };
  };
  const jsonAssoc = pkg.build?.fileAssociations?.find(a => a.ext === 'json');
  assert.ok(jsonAssoc, 'build.fileAssociations must include ext: "json"');
  assert.equal(jsonAssoc.role, 'Viewer');
  assert.equal(jsonAssoc.rank, 'Alternate');
});

test('blockFileArgs extracts .json paths from first-launch and second-instance argv', () => {
  const argv = [
    '/Applications/Aplos Mail.app/Contents/MacOS/Aplos Mail',
    '--enable-logging',
    '--config=ignored.json',
    'aplos://oauth-return?code=1',
    'mailto:coach@club.example',
    '/Users/alex/Downloads/archive-shop.json',
    '/Users/alex/Downloads/SOCCER.JSON',
    '/Users/alex/Downloads/notes.txt',
  ];
  assert.deepEqual(blockFileArgs(argv), [
    '/Users/alex/Downloads/archive-shop.json',
    '/Users/alex/Downloads/SOCCER.JSON',
  ]);
  assert.deepEqual(
    blockFileArgs(['aplos', './archive-shop.json', '/abs/other.json'], '/Users/alex/Downloads'),
    ['/Users/alex/Downloads/archive-shop.json', '/abs/other.json'],
  );
});

test('opening a shared block file shows preview, Add writes it, and Undo removes it', async t => {
  const { client, blocksDir, incomingDir } = await startLiveEngine(t);
  const sharedPath = join(incomingDir, 'archive-shop.json');
  const ruleText = JSON.stringify({
    match: { sender: 'shop.example' },
    actions: [{ do: 'archive' }],
  });
  await writeFile(sharedPath, ruleText, 'utf8');

  // Simulate cold-start delivery: main emits before renderer subscribes.
  const hub = createEventHub();
  hub.emit({ type: BLOCK_FILE_EVENT, payload: await readBlockFile(sharedPath) });

  const off = listenOpenBlockFile(hub, openBlockPreview);
  t.after(off);

  const sheet = getSheet();
  assert.equal(sheet?.name, 'blockPreview');
  assert.ok(sheet && sheet.name === 'blockPreview' && 'ref' in sheet.args);
  assert.deepEqual(sheet.args.ref, { kind: 'rule', name: 'archive-shop' });
  assert.equal(sheet.args.change, 'shared');

  const undoEntries: Array<{ label: string; undo: () => Promise<void> }> = [];
  let closed = false;
  const port = createLiveBlockPreviewPort(client, sheet.args, {
    onUndoable: entry => undoEntries.push(entry),
    onClose: () => {
      closed = true;
      closeSheet();
    },
  });

  // Preview checks through real loader without writing.
  const preview = await port.preview('rule:archive-shop');
  assert.equal(preview.invalidReason, undefined);
  assert.match(preview.summary, /shop\.example/i);
  assert.match(preview.summary, /archive/i);
  assert.equal(existsSync(join(blocksDir, 'rules', 'archive-shop.json')), false);

  // Add writes the block through Blocks/save with history and Undo.
  const added = await port.add!('rule:archive-shop', 's8c-add-1');
  assert.equal(added.ok, true);
  assert.equal(existsSync(join(blocksDir, 'rules', 'archive-shop.json')), true);
  assert.equal(undoEntries.length, 1);

  // Undo restores the prior (.absent) version, removing the newly-added block file.
  await undoEntries[0]!.undo();
  assert.equal(existsSync(join(blocksDir, 'rules', 'archive-shop.json')), false);
  assert.equal(closed, false);
});

test('canceling a shared block preview writes nothing', async t => {
  const { client, blocksDir, incomingDir } = await startLiveEngine(t);
  const sharedPath = join(incomingDir, 'soccer.json');
  await writeFile(
    sharedPath,
    JSON.stringify({ title: 'Soccer', match: { sender: 'coach@club.example' } }),
    'utf8',
  );

  const hub = createEventHub();
  const off = listenOpenBlockFile(hub, openBlockPreview);
  t.after(off);
  hub.emit({ type: BLOCK_FILE_EVENT, payload: await readBlockFile(sharedPath) });

  const sheet = getSheet();
  assert.ok(sheet && sheet.name === 'blockPreview' && 'ref' in sheet.args);

  let closed = false;
  const port = createLiveBlockPreviewPort(client, sheet.args, {
    onClose: () => {
      closed = true;
      closeSheet();
    },
  });

  const preview = await port.preview('section:soccer');
  assert.equal(preview.invalidReason, undefined);

  const canceled = await port.cancel!('section:soccer');
  assert.equal(canceled.ok, true);
  assert.equal(closed, true);
  assert.equal(getSheet(), null);
  assert.equal(existsSync(join(blocksDir, 'sections', 'soccer.json')), false);
});

test('broken files show plain reasons and write nothing', async t => {
  const { client, blocksDir, incomingDir } = await startLiveEngine(t);

  // 1) Schema-invalid rule (forbidden "delete" action) caught by real loader schema check.
  const badRulePath = join(incomingDir, 'bad-rule.json');
  await writeFile(
    badRulePath,
    JSON.stringify({ match: { sender: 'shop.example' }, actions: [{ do: 'delete' }] }),
    'utf8',
  );
  const hub = createEventHub();
  const off = listenOpenBlockFile(hub, openBlockPreview);
  t.after(off);
  hub.emit({ type: BLOCK_FILE_EVENT, payload: await readBlockFile(badRulePath) });

  const badRuleSheet = getSheet();
  assert.ok(badRuleSheet && badRuleSheet.name === 'blockPreview' && 'ref' in badRuleSheet.args);
  const port = createLiveBlockPreviewPort(client, badRuleSheet.args);
  const preview = await port.preview('rule:bad-rule');
  assert.ok((preview.invalidReason ?? '').length > 0);
  assert.equal(existsSync(join(blocksDir, 'rules', 'bad-rule.json')), false);
  closeSheet();

  // 2) Malformed JSON shows plain reason immediately via invalid sheet.
  const badJsonPath = join(incomingDir, 'broken.json');
  await writeFile(badJsonPath, '{ not json', 'utf8');
  hub.emit({ type: BLOCK_FILE_EVENT, payload: await readBlockFile(badJsonPath) });
  const badJsonSheet = getSheet();
  assert.ok(
    badJsonSheet &&
      badJsonSheet.name === 'blockPreview' &&
      'kind' in badJsonSheet.args &&
      badJsonSheet.args.kind === 'invalid',
  );
  assert.match(badJsonSheet.args.reason, /JSON/i);
});

test('opening a panel manifest file routes its access preview and writes nothing', async t => {
  const { blocksDir, incomingDir } = await startLiveEngine(t);
  const manifestPath = join(incomingDir, 'manifest.json');
  await writeFile(
    manifestPath,
    JSON.stringify({
      name: 'soccer-board',
      title: 'Soccer board',
      mail: ['soccer'],
      depth: 'record',
      commands: [{ id: 'refresh', label: 'Refresh schedule' }],
      irreversible: ['send'],
    }),
    'utf8',
  );

  const hub = createEventHub();
  const off = listenOpenBlockFile(hub, openBlockPreview);
  t.after(off);
  hub.emit({ type: BLOCK_FILE_EVENT, payload: await readBlockFile(manifestPath) });

  const sheet = getSheet();
  assert.ok(
    sheet && sheet.name === 'blockPreview' && 'kind' in sheet.args && sheet.args.kind === 'panel',
  );
  assert.equal(sheet.args.manifest.name, 'soccer-board');
  assert.equal(askLine(sheet.args.manifest), 'It asks for the soccer section, record only.');
  assert.equal(actionsLine(sheet.args.manifest), 'It may ask to send. Aplos asks you each time.');
  assert.equal(existsSync(join(blocksDir, 'panels')), false);
});

test('classifyBlockFile prefers object shape over misleading filename or folder hints', () => {
  const ruleText = JSON.stringify({
    match: { sender: 'shop.example' },
    actions: [{ do: 'archive' }],
  });
  const namedManifest = classifyBlockFile('/Users/alex/Downloads/manifest.json', ruleText);
  assert.equal(namedManifest.kind, 'block');
  assert.deepEqual(namedManifest.ref, { kind: 'rule', name: 'manifest' });

  const inSectionsFolder = classifyBlockFile('/Users/alex/sections/archive-shop.json', ruleText);
  assert.equal(inSectionsFolder.kind, 'block');
  assert.deepEqual(inSectionsFolder.ref, { kind: 'rule', name: 'archive-shop' });

  const incompleteRule = classifyBlockFile(
    '/Users/alex/rules/missing-actions.json',
    JSON.stringify({ match: { sender: 'shop.example' } }),
  );
  assert.equal(incompleteRule.kind, 'block');
  assert.deepEqual(incompleteRule.ref, { kind: 'rule', name: 'missing-actions' });
});

test('opening multiple block files queues them in FIFO order without dropping earlier previews', async t => {
  const { incomingDir } = await startLiveEngine(t);
  const firstPath = join(incomingDir, 'first.json');
  const secondPath = join(incomingDir, 'second.json');
  await writeFile(
    firstPath,
    JSON.stringify({ match: { sender: 'first.example' }, actions: [{ do: 'archive' }] }),
    'utf8',
  );
  await writeFile(
    secondPath,
    JSON.stringify({ match: { sender: 'second.example' }, actions: [{ do: 'archive' }] }),
    'utf8',
  );

  const hub = createEventHub();
  hub.emit({ type: BLOCK_FILE_EVENT, payload: await readBlockFile(firstPath) });
  hub.emit({ type: BLOCK_FILE_EVENT, payload: await readBlockFile(secondPath) });

  const off = listenOpenBlockFile(hub, openBlockPreview);
  t.after(off);

  const firstSheet = getSheet();
  assert.ok(firstSheet && firstSheet.name === 'blockPreview' && 'ref' in firstSheet.args);
  assert.equal(firstSheet.args.ref.name, 'first');

  // Switching to another sheet (such as panelAccess) must not be clobbered by the queued preview.
  openSheet('panelAccess', { name: 'soccer-board' });
  assert.equal(getSheet()?.name, 'panelAccess');

  closeSheet();

  const secondSheet = getSheet();
  assert.ok(secondSheet && secondSheet.name === 'blockPreview' && 'ref' in secondSheet.args);
  assert.equal(secondSheet.args.ref.name, 'second');

  closeSheet();
  assert.equal(getSheet(), null);
});

test('blockFileArgs rejects URI deep links ending in .json and NUL-byte arguments', () => {
  const argv = [
    'aplos',
    'aplos://open/foo.json',
    'APLOS://blocks/rule.json',
    'mailto:coach@club.example?subject=plan.json',
    'https://evil.example/block.json',
    'file:///tmp/rule.json',
    '/tmp/bad\0name.json',
    './safe-rule.json',
  ];
  assert.deepEqual(blockFileArgs(argv, '/Users/alex/Downloads'), [
    '/Users/alex/Downloads/safe-rule.json',
  ]);
});

test('readBlockFile rejects non-.json paths, NUL bytes, missing files, directories, symlinks, and oversized files', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'aplos-s8c-sec-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  assert.equal(MAX_BLOCK_FILE_BYTES, 64 * 1024);
  assert.equal(MAX_OPEN_BLOCK_CHARS, 64 * 1024);

  // Non-.json file
  const txtPath = join(dir, 'secret.txt');
  await writeFile(txtPath, '{"match":{"sender":"a.example"},"actions":[{"do":"archive"}]}', 'utf8');
  const txtResult = await readBlockFile(txtPath);
  assert.equal(txtResult.kind, 'invalid');
  assert.match(txtResult.reason, /\.json/i);

  // NUL byte in path
  const nulResult = await readBlockFile(`${join(dir, 'rule.json')}\0.json`);
  assert.equal(nulResult.kind, 'invalid');
  assert.match(nulResult.reason, /could not read/i);

  // Missing file
  const missingResult = await readBlockFile(join(dir, 'missing.json'));
  assert.equal(missingResult.kind, 'invalid');
  assert.match(missingResult.reason, /could not read/i);

  // Directory named *.json
  const dirPath = join(dir, 'folder.json');
  await mkdir(dirPath);
  const dirResult = await readBlockFile(dirPath);
  assert.equal(dirResult.kind, 'invalid');
  assert.match(dirResult.reason, /could not read/i);

  // Symlink pointing to a valid .json file must be rejected (O_NOFOLLOW)
  const targetPath = join(dir, 'real-rule.json');
  await writeFile(
    targetPath,
    JSON.stringify({ match: { sender: 'shop.example' }, actions: [{ do: 'archive' }] }),
    'utf8',
  );
  const linkPath = join(dir, 'link-rule.json');
  await symlink(targetPath, linkPath);
  const linkResult = await readBlockFile(linkPath);
  assert.equal(linkResult.kind, 'invalid');
  assert.match(linkResult.reason, /could not read/i);

  // Exactly 64 KB succeeds
  const prefix = '{"match":{"sender":"';
  const suffix = '"},"actions":[{"do":"archive"}]}';
  const exactPad = 'a'.repeat(MAX_BLOCK_FILE_BYTES - prefix.length - suffix.length);
  const exactPath = join(dir, 'exact-limit.json');
  await writeFile(exactPath, `${prefix}${exactPad}${suffix}`, 'utf8');
  const exactResult = await readBlockFile(exactPath);
  assert.equal(exactResult.kind, 'block');

  // 64 KB + 1 byte is rejected
  const overPath = join(dir, 'over-limit.json');
  await writeFile(overPath, `${prefix}${exactPad}a${suffix}`, 'utf8');
  const overResult = await readBlockFile(overPath);
  assert.equal(overResult.kind, 'invalid');
  assert.match(overResult.reason, /too large/i);
});

test('classifyBlockFile handles hostile JSON: non-objects, prototype keys, path traversal, and invalid panel manifests', () => {
  for (const raw of ['[]', '"hello"', 'null', '42', 'true']) {
    const res = classifyBlockFile('/tmp/non-obj.json', raw);
    assert.equal(res.kind, 'invalid');
    assert.match(res.reason, /JSON object/i);
  }

  // Prototype-pollution shaped payloads must not classify as rule/treatment or pollute Object.prototype
  const protoPayload = classifyBlockFile(
    '/tmp/evil.json',
    '{"__proto__":{"actions":[{"do":"archive"}]},"constructor":{"prototype":{"shape":"card"}}}',
  );
  assert.equal(protoPayload.kind, 'invalid');
  assert.equal(protoPayload.reason, 'Aplos does not recognize this file as a block or panel.');
  assert.equal(Object.hasOwn(Object.prototype, 'actions'), false);
  assert.equal(Object.hasOwn(Object.prototype, 'shape'), false);

  // Path-traversal filenames are sanitized to safe block names
  const traversal = classifyBlockFile(
    '../../rules/../../..weird name!.json',
    JSON.stringify({ match: { sender: 'shop.example' }, actions: [{ do: 'archive' }] }),
  );
  assert.equal(traversal.kind, 'block');
  assert.match(traversal.ref.name, /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
  assert.equal(traversal.ref.name.includes('..'), false);
  assert.equal(traversal.ref.name.includes('/'), false);

  const dotOnly = classifyBlockFile(
    '../../...json',
    JSON.stringify({ match: { sender: 'shop.example' }, actions: [{ do: 'archive' }] }),
  );
  assert.equal(dotOnly.kind, 'block');
  assert.equal(dotOnly.ref.name, 'block');

  // Panel manifest with $schema is refused with a plain error (consistent with PanelStore strict schema)
  const schemaPanel = classifyBlockFile(
    '/tmp/manifest.json',
    JSON.stringify({
      $schema: 'https://aplos.example/panel.schema.json',
      name: 'soccer-board',
      title: 'Soccer board',
      mail: ['soccer'],
      depth: 'record',
      commands: [],
      irreversible: [],
    }),
  );
  assert.equal(schemaPanel.kind, 'invalid');
  assert.match(schemaPanel.reason, /\$schema/i);

  // Broken panel manifest without $schema is refused cleanly
  const brokenPanel = classifyBlockFile(
    '/tmp/panels/manifest.json',
    JSON.stringify({ name: 'bad', title: 'Bad', mail: ['soccer'], depth: 'everything' }),
  );
  assert.equal(brokenPanel.kind, 'invalid');
  assert.match(brokenPanel.reason, /Invalid panel manifest/i);
});

test('parseOpenBlockFile rejects malformed, oversized, and path-traversal IPC payloads', () => {
  assert.equal(parseOpenBlockFile(null), undefined);
  assert.equal(parseOpenBlockFile('string'), undefined);
  assert.equal(parseOpenBlockFile([]), undefined);
  assert.equal(parseOpenBlockFile({ kind: 'unknown' }), undefined);

  // Oversized text > 64 KB
  assert.equal(
    parseOpenBlockFile({
      kind: 'block',
      ref: { kind: 'rule', name: 'ok-rule' },
      text: 'x'.repeat(MAX_OPEN_BLOCK_CHARS + 1),
    }),
    undefined,
  );

  // Invalid block names (path traversal, spaces, >64 chars, wrong home name)
  for (const badName of ['../evil', 'a/b', 'bad name', '', 'a'.repeat(65), '-starts-dash']) {
    assert.equal(
      parseOpenBlockFile({
        kind: 'block',
        ref: { kind: 'rule', name: badName },
        text: '{}',
      }),
      undefined,
    );
  }
  assert.equal(
    parseOpenBlockFile({
      kind: 'block',
      ref: { kind: 'home', name: 'not-home' },
      text: '{}',
    }),
    undefined,
  );

  // Valid home block and exact 64 KB block pass
  const validHome = parseOpenBlockFile({
    kind: 'block',
    ref: { kind: 'home', name: 'home' },
    text: '{"sections":[]}',
  });
  assert.ok(validHome && 'ref' in validHome);
  assert.deepEqual(validHome.ref, { kind: 'home', name: 'home' });

  const exactBlock = parseOpenBlockFile({
    kind: 'block',
    ref: { kind: 'rule', name: 'valid_rule-1' },
    text: 'x'.repeat(MAX_OPEN_BLOCK_CHARS),
  });
  assert.ok(exactBlock && 'ref' in exactBlock);

  // Invalid panel manifest payload degrades to invalid sheet args
  const badPanel = parseOpenBlockFile({
    kind: 'panel',
    name: 'broken-panel',
    manifest: { name: 'broken-panel' },
  });
  assert.ok(badPanel && 'kind' in badPanel && badPanel.kind === 'invalid');
  assert.equal(badPanel.name, 'broken-panel');
});
