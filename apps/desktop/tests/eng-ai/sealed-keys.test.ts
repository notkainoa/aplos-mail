import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCipher, loadDataKey, type Keychain } from '../../src/main/keyring';
import { openVault, sse, stubFetch, testHost } from './rig';

/**
 * Saved AI keys are sealed with the account keyring: a made-up data key behind a fake keychain, the same
 * `loadDataKey` → `createCipher` path main and the utility process take. Every key here is made up.
 */

const SAVED = 'gsk_madeUpSealedKey0000000000000000';
const OLD = 'sk-madeUpPlaintextKey000000000000000';

/** A fake macOS keychain: wraps text reversibly, or refuses everything while locked. */
function fakeKeychain(locked = false): Keychain {
  return {
    available: () => !locked,
    encrypt: text => Buffer.from(`fake-keychain:${text}`),
    decrypt: cipher => {
      if (locked) throw new Error('locked');
      return cipher.toString('utf8').replace(/^fake-keychain:/, '');
    },
  };
}

function profile(t: TestContext): { dir: string; vaultPath: string } {
  const dir = mkdtempSync(join(tmpdir(), 'aplos-ai-sealed-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, vaultPath: join(dir, 'ai-keys.json') };
}

const host = (vaultPath: string, seal?: ReturnType<typeof createCipher>) =>
  testHost(stubFetch(() => sse(['[DONE]'])).fetch, {}, { vaultPath, ...(seal ? { seal } : {}) });

/** Every file in the profile, as bytes, so a key's characters can be looked for anywhere. */
const everyFile = (dir: string): Buffer[] =>
  readdirSync(dir).map(name => readFileSync(join(dir, name)));

test('a saved key is sealed with the keyring: no key characters on disk, and it still reaches the wire', async t => {
  const { dir, vaultPath } = profile(t);
  const seal = createCipher(await loadDataKey(dir, fakeKeychain()));
  const { fetch, calls } = stubFetch(() => sse(['[DONE]']));
  const saved = testHost(fetch, {}, { vaultPath, seal });
  assert.equal(await saved.setKey('groq', SAVED), 'keychain');
  assert.ok(
    everyFile(dir).every(bytes => !bytes.includes(SAVED)),
    'no plaintext key on disk',
  );
  const { sealed } = JSON.parse(readFileSync(vaultPath, 'utf8')) as {
    sealed: Record<string, string>;
  };
  assert.equal(
    Buffer.from(sealed.groq!, 'base64').subarray(0, 4).toString(),
    'APK1',
    'the keyring seal',
  );

  // The next launch unwraps the same data key and reads the key back.
  const again = createCipher(await loadDataKey(dir, fakeKeychain()));
  const next = testHost(fetch, {}, { vaultPath, seal: again });
  assert.equal(next.keySource('groq'), 'keychain');
  await next.chat({
    model: { provider: 'groq', model: 'openai/gpt-oss-120b' },
    messages: [{ role: 'user', content: 'Hi' }],
  });
  const auth = (calls.at(-1)!.init.headers as Record<string, string>)['Authorization'];
  assert.equal(auth, `Bearer ${SAVED}`);
});

test('a plaintext vault from before sealing is sealed on first read and the plaintext is gone', async t => {
  const { dir, vaultPath } = profile(t);
  writeFileSync(vaultPath, JSON.stringify({ openai: OLD }), { mode: 0o600 });
  const seal = createCipher(await loadDataKey(dir, fakeKeychain()));
  const keys = host(vaultPath, seal);
  assert.equal(keys.keySource('openai'), 'keychain');
  assert.ok(
    everyFile(dir).every(bytes => !bytes.includes(OLD)),
    'the plaintext is gone',
  );
  assert.deepEqual(openVault(readFileSync(vaultPath), seal), { openai: OLD });
  assert.deepEqual(
    readdirSync(dir).sort(),
    ['ai-keys.json', 'engine-key.bin'],
    'no temp file left',
  );
  assert.equal(host(vaultPath, seal).keySource('openai'), 'keychain', 'reads sealed after');
});

test('a locked keychain: saving answers unavailable and writes nothing; a plaintext vault is left to seal later', async t => {
  const { dir, vaultPath } = profile(t);
  await loadDataKey(dir, fakeKeychain());
  // The next launch finds the keychain locked: main hands the utility process no data key.
  await assert.rejects(loadDataKey(dir, fakeKeychain(true)), /unavailable/);
  const locked = host(vaultPath);
  await assert.rejects(locked.setKey('groq', SAVED), (e: unknown) => {
    assert.equal((e as { code?: string }).code, 'unavailable');
    assert.ok(!String((e as Error).message).includes(SAVED), 'no key characters in the error');
    return true;
  });
  assert.equal(existsSync(vaultPath), false, 'nothing written');

  writeFileSync(vaultPath, JSON.stringify({ openai: OLD }), { mode: 0o600 });
  assert.equal(locked.keySource('openai'), 'none', 'an unsealed key is not used');
  assert.equal(readFileSync(vaultPath, 'utf8'), JSON.stringify({ openai: OLD }), 'left as it was');
  const unlocked = createCipher(await loadDataKey(dir, fakeKeychain()));
  assert.equal(host(vaultPath, unlocked).keySource('openai'), 'keychain', 'sealed once unlocked');
  assert.ok(!readFileSync(vaultPath).includes(OLD));
});

test('a key sealed with another data key reads as no key, and saving another key keeps it', async t => {
  const { dir, vaultPath } = profile(t);
  const seal = createCipher(await loadDataKey(dir, fakeKeychain()));
  await host(vaultPath, seal).setKey('groq', SAVED);
  const other = createCipher(Buffer.alloc(32, 7));
  const otherHost = host(vaultPath, other);
  assert.equal(otherHost.keySource('groq'), 'none');
  await otherHost.setKey('openai', OLD);
  assert.equal(otherHost.keySource('openai'), 'keychain');
  assert.equal(
    host(vaultPath, seal).keySource('groq'),
    'keychain',
    'the unopened key is still there',
  );
});

test("an older version's leftover temp file, which held keys in the clear, is removed", async t => {
  const { dir, vaultPath } = profile(t);
  writeFileSync(vaultPath, JSON.stringify({ openai: OLD }), { mode: 0o600 });
  writeFileSync(`${vaultPath}.4242.tmp`, JSON.stringify({ openai: OLD, groq: SAVED }), {
    mode: 0o600,
  });
  const seal = createCipher(await loadDataKey(dir, fakeKeychain()));
  assert.equal(host(vaultPath, seal).keySource('openai'), 'keychain');
  assert.deepEqual(readdirSync(dir).sort(), ['ai-keys.json', 'engine-key.bin']);
  assert.ok(everyFile(dir).every(bytes => !bytes.includes(OLD) && !bytes.includes(SAVED)));
});

test("a sealed key moved under another provider's name does not open", async t => {
  const { dir, vaultPath } = profile(t);
  const seal = createCipher(await loadDataKey(dir, fakeKeychain()));
  const keys = host(vaultPath, seal);
  await keys.setKey('groq', SAVED);
  await keys.setKey('openai', OLD);
  const { sealed } = JSON.parse(readFileSync(vaultPath, 'utf8')) as {
    sealed: Record<string, string>;
  };
  writeFileSync(
    vaultPath,
    JSON.stringify({ sealed: { groq: sealed.openai, openai: sealed.groq } }),
  );
  const swapped = host(vaultPath, seal);
  assert.equal(swapped.keySource('groq'), 'none');
  assert.equal(swapped.keySource('openai'), 'none');
});
