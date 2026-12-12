import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { servePanelFile } from '../../src/host/panels/files';
import { createPanelHandler, installPanelProtocol } from '../../src/host/panels/protocol';
import { isPanelDocumentUrl, panelCsp } from '../../src/host/panels/scheme';

// The `aplos-panel://` handler against real folders under a temp dir (made-up panels, no app data).

function roots() {
  const base = mkdtempSync(join(tmpdir(), 'aplos-panels-'));
  const user = join(base, 'user');
  const ours = join(base, 'ours');
  const put = (root: string, path: string, text: string) => {
    const file = join(root, path);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, text);
  };
  put(ours, 'triage/index.html', '<p>ours</p>');
  put(ours, 'triage/app.js', 'ours();');
  put(ours, 'home/index.html', '<p>home</p>');
  put(ours, 'home/.env', 'SECRET=made-up');
  put(ours, 'home/notes.txt', 'plain');
  put(user, 'triage/index.html', '<p>yours</p>');
  put(base, 'outside.js', 'escaped();');
  symlinkSync(join(base, 'outside.js'), join(ours, 'home', 'link.js'));
  return [user, ours];
}

const text = (body: Uint8Array | null) => (body ? Buffer.from(body).toString('utf8') : '');

test('a panel page is served with its own strict CSP; the owner copy replaces ours', async () => {
  const served = await servePanelFile('aplos-panel://triage/index.html', roots());
  assert.equal(served.status, 200);
  assert.equal(text(served.body), '<p>yours</p>');
  assert.equal(served.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(served.headers['content-security-policy'], panelCsp('triage'));
  assert.equal(served.headers['x-content-type-options'], 'nosniff');
  assert.equal(served.headers['x-dns-prefetch-control'], 'off');
  const root = await servePanelFile('aplos-panel://home/', roots());
  assert.equal(text(root.body), '<p>home</p>');
});

test('the CSP lets a panel load only its own files and reach nothing', () => {
  const csp = panelCsp('triage');
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src aplos-panel:\/\/triage(;|$)/);
  for (const directive of ['connect-src', 'frame-src', 'worker-src', 'object-src', 'form-action'])
    assert.match(csp, new RegExp(`${directive} 'none'`));
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|\*|https?:/);
});

test('an unknown panel, or a name the contract refuses, is a 404 that still carries a CSP', async () => {
  for (const url of [
    'aplos-panel://nothing/index.html',
    'aplos-panel://Bad_Name/index.html',
    'aplos-panel://triage:8080/index.html',
    'aplos-mail://m/index.html',
    'not a url',
  ]) {
    const served = await servePanelFile(url, roots());
    assert.equal(served.status, 404, url);
    assert.equal(served.body, null, url);
    assert.match(served.headers['content-security-policy'], /default-src 'none'/, url);
  }
});

test('a path never leaves the panel folder', async () => {
  const where = roots();
  for (const url of [
    'aplos-panel://home/../triage/app.js',
    'aplos-panel://home/%2e%2e/outside.js',
    'aplos-panel://home/%2E%2E%2F%2E%2E%2Foutside.js',
    'aplos-panel://home/..%2Foutside.js',
    'aplos-panel://home/..%5Coutside.js',
    'aplos-panel://home/link.js',
    'aplos-panel://home/.env',
    'aplos-panel://home/notes.txt',
    'aplos-panel://home/missing.js',
    'aplos-panel://home/%00.js',
  ]) {
    const served = await servePanelFile(url, where);
    assert.equal(served.status, 404, url);
    assert.equal(served.body, null, url);
  }
  // `..` is resolved by the URL parser first, so inside one panel it can only name that panel's own files.
  // The owner's triage folder replaces ours whole: our app.js is not served beside their index.html.
  assert.equal((await servePanelFile('aplos-panel://triage/app.js', where)).status, 404);
  assert.equal((await servePanelFile('aplos-panel://home/x/../index.html', where)).status, 200);
});

test('the handler answers GET only and installs once per session', async () => {
  const handler = createPanelHandler({ roots: () => roots() });
  const ok = await handler(new Request('aplos-panel://triage/index.html'));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-security-policy'), panelCsp('triage'));
  const post = await handler(new Request('aplos-panel://triage/index.html', { method: 'POST' }));
  assert.equal(post.status, 405);
  assert.ok(post.headers.get('content-security-policy'));
  const handled: string[] = [];
  const ses = { protocol: { handle: (scheme: string) => void handled.push(scheme) } };
  const asSession = ses as unknown as Parameters<typeof installPanelProtocol>[0];
  assert.equal(
    installPanelProtocol(asSession, async () => null),
    true,
  );
  assert.equal(
    installPanelProtocol(asSession, async () => null),
    false,
  );
  assert.deepEqual(handled, ['aplos-panel']);
});

test('a panel folder symlink escaping its root or pointing to root itself is refused', async () => {
  const base = mkdtempSync(join(tmpdir(), 'aplos-panel-symlink-'));
  const user = join(base, 'user');
  const outside = join(base, 'outside');
  mkdirSync(user, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, 'index.html'), '<p>escaped</p>');
  writeFileSync(join(user, 'index.html'), '<p>root-file</p>');
  // Symlink panel folder pointing outside root.
  symlinkSync(outside, join(user, 'escape'));
  // Symlink panel folder pointing to root itself.
  symlinkSync(user, join(user, 'self-root'));
  // Real folder whose entry index.html symlinks outside.
  mkdirSync(join(user, 'entry-escape'), { recursive: true });
  symlinkSync(join(outside, 'index.html'), join(user, 'entry-escape', 'index.html'));

  for (const url of [
    'aplos-panel://escape/index.html',
    'aplos-panel://self-root/index.html',
    'aplos-panel://entry-escape/index.html',
  ]) {
    const served = await servePanelFile(url, [user]);
    assert.equal(served.status, 404, url);
    assert.equal(served.body, null, url);
  }
});

test('a panel frame may navigate only to exactly its entry page', () => {
  assert.equal(isPanelDocumentUrl('aplos-panel://triage/index.html'), true);
  for (const url of [
    'aplos-panel://triage/',
    'aplos-panel://triage/app.js',
    'aplos-panel://triage/index.html?x=1',
    'aplos-panel://triage/index.html#top',
    'aplos-panel://Triage/index.html',
    'aplos-panel://triage:1/index.html',
    'https://triage.example/index.html',
  ])
    assert.equal(isPanelDocumentUrl(url), false, url);
});
