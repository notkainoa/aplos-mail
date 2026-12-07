import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';
import { AiCallError, type AiKeySource } from '@aplos/engine';
import { providerRow } from './providers';

/**
 * The transport's key store (lane eng-ai). Two sources, env first: the provider's environment variable, then a
 * key the owner saved in Settings → AI, kept at `vaultPath` sealed with the account keyring's data key (AES-256-GCM,
 * the key itself protected by the macOS keychain). Without the data key (a locked keychain) nothing is saved and
 * no saved key is read. Keys are write-only: nothing here returns or logs key characters; `keyOf` is for request
 * headers only.
 */

export interface AiKeys {
  /** The key a request should use, or `undefined`. Internal to `src/host/ai`. */
  keyOf(provider: string): string | undefined;
  keySource(provider: string): AiKeySource;
  setKey(provider: string, key: string): Promise<AiKeySource>;
  removeKey(provider: string): Promise<AiKeySource>;
}

/** The account keyring's cipher (`main/keyring.ts` `createCipher`), over the data key main unwrapped. */
export interface KeySeal {
  encrypt(text: string): Buffer;
  decrypt(sealed: Buffer): string;
}

export interface KeysDeps {
  env: NodeJS.ProcessEnv;
  /** The saved-keys file. Without it only env keys resolve and saves answer `unavailable`. */
  vaultPath?: string;
  /** The keyring's cipher. Without it (the keychain is locked or unavailable) saves answer `unavailable`. */
  seal?: KeySeal;
}

/** `{providerId: key}` from parsed JSON; anything else is an empty store. */
function keyMap(data: unknown): Record<string, string> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  const out: Record<string, string> = {};
  for (const [id, key] of Object.entries(data)) if (typeof key === 'string' && key) out[id] = key;
  return out;
}

/** A file written before keys were sealed: plain JSON. A sealed file starts with the keyring's magic, never `{`. */
const isPlain = (raw: Buffer): boolean => raw.toString('utf8').trimStart().startsWith('{');

/** Temp file + rename: a crash mid-write never leaves a half-written vault, and the old file is replaced whole. */
function replaceSync(path: string, data: Buffer): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, data, { mode: 0o600 });
  renameSync(tmp, path);
}

/** A pasted key, trimmed; keys are single tokens, so whitespace inside means something else was pasted. */
export function cleanKey(value: unknown): string {
  const key = typeof value === 'string' ? value.trim().replace(/^Bearer\s+/i, '') : '';
  if (
    !key ||
    key.length < 8 ||
    key.length > 512 ||
    [...key].some(c => c.charCodeAt(0) <= 0x1f || c.charCodeAt(0) === 0x7f || /\s/.test(c))
  )
    throw new AiCallError('invalid', 'That does not look like an API key.');
  return key;
}

export function createKeys(deps: KeysDeps): AiKeys {
  // Writes serialize on this chain so a read-modify-write can't lose a just-saved key.
  let writes: Promise<unknown> = Promise.resolve();
  const serialize = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = writes.then(fn, fn);
    writes = run.catch(() => {});
    return run;
  };
  const envKey = (provider: string): string | undefined => {
    const row = providerRow(provider);
    const value = row && deps.env[row.envVar]?.trim();
    return value || undefined;
  };
  /**
   * The vault as `{providerId: key}`; a missing, unreadable or (with no data key) locked file is an empty store. A
   * plaintext file from before sealing is sealed in place on first read, replacing the plaintext.
   */
  const readVault = (): Record<string, string> => {
    if (!deps.vaultPath || !deps.seal || !existsSync(deps.vaultPath)) return {};
    try {
      const raw = readFileSync(deps.vaultPath);
      if (!isPlain(raw)) return keyMap(JSON.parse(deps.seal.decrypt(raw)));
      const map = keyMap(JSON.parse(raw.toString('utf8')));
      replaceSync(deps.vaultPath, deps.seal.encrypt(JSON.stringify(map)));
      return map;
    } catch {
      return {};
    }
  };
  const writeVault = async (map: Record<string, string>): Promise<void> => {
    if (!deps.vaultPath)
      throw new AiCallError(
        'unavailable',
        'Keys can only be saved where the sealed store is mounted.',
      );
    if (!deps.seal)
      throw new AiCallError('unavailable', 'Unlock macOS secure credential storage to save keys.');
    await fs.mkdir(dirname(deps.vaultPath), { recursive: true, mode: 0o700 });
    replaceSync(deps.vaultPath, deps.seal.encrypt(JSON.stringify(map)));
    await fs.chmod(deps.vaultPath, 0o600).catch(() => {});
  };
  const keySource = (provider: string): AiKeySource => {
    if (envKey(provider)) return 'env';
    return readVault()[provider] ? 'keychain' : 'none';
  };
  return {
    keyOf: provider => envKey(provider) ?? readVault()[provider],
    keySource,
    async setKey(provider, key) {
      if (!providerRow(provider))
        throw new AiCallError('noProvider', 'That AI provider is not known.');
      return serialize(async () => {
        const map = readVault();
        map[provider] = cleanKey(key);
        await writeVault(map);
        return keySource(provider);
      });
    },
    async removeKey(provider) {
      if (!providerRow(provider))
        throw new AiCallError('noProvider', 'That AI provider is not known.');
      await serialize(async () => {
        const map = readVault();
        if (provider in map) {
          delete map[provider];
          await writeVault(map);
        }
      });
      // An environment key cannot be removed here; the source stays 'env'.
      return keySource(provider);
    },
  };
}
