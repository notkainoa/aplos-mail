import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { promises as fs } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { AiCallError, type AiKeySource } from '@aplos/engine';
import { providerRow } from './providers';

/**
 * The transport's key store (lane eng-ai). Two sources, env first: the provider's environment variable, then a
 * key the owner saved in Settings → AI, kept at `vaultPath` as `{sealed: {providerId: base64}}`, each key sealed with
 * the account keyring's data key (AES-256-GCM, the data key itself protected by the macOS keychain). Without the data
 * key (a locked keychain) nothing is saved and no saved key is read. Keys are write-only: nothing here returns or logs
 * key characters; `keyOf` is for request headers only.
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

/** The saved keys that open, and the sealed entries that do not (kept as they are, never overwritten by a save). */
interface Stored {
  keys: Record<string, string>;
  kept: Record<string, string>;
}

const emptyStore = (): Stored => ({ keys: {}, kept: {} });

/** A sealed vault; a file from before sealing is a flat `{providerId: key}` map, whose values are never objects. */
const sealedEntries = (data: unknown): Record<string, unknown> | undefined => {
  const sealed = (data as { sealed?: unknown } | null)?.sealed;
  return sealed && typeof sealed === 'object' && !Array.isArray(sealed)
    ? (sealed as Record<string, unknown>)
    : undefined;
};

/** Temporary copies a crash left beside `path`; an older version's could hold keys in the clear. */
function removeStaleTemporaries(path: string): void {
  const dir = dirname(path);
  const file = `${basename(path)}.`;
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names)
    if (name.startsWith(file) && name.endsWith('.tmp')) rmSync(join(dir, name), { force: true });
}

/** Flush a folder so a rename in it survives a power cut; where a folder cannot be flushed, the rename is as good. */
function syncFolder(dir: string): void {
  let fd: number | undefined;
  try {
    fd = openSync(dir, 'r');
    fsyncSync(fd);
  } catch {
    /* unsyncable here */
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Replace `path` so that after a crash or power cut it holds the old bytes or the new, never a part: a fresh temp
 * file, flushed, renamed over the target, then the folder flushed. A failed write leaves the old file and no temp.
 */
function replaceDurably(path: string, text: string): void {
  const tmp = `${path}.${randomUUID()}.tmp`;
  let renamed = false;
  try {
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      writeFileSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
    renamed = true;
  } finally {
    if (!renamed) rmSync(tmp, { force: true });
  }
  syncFolder(dirname(path));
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
  let swept = false;
  const sealWith = (seal: KeySeal, stored: Stored): string => {
    const sealed: Record<string, string> = { ...stored.kept };
    for (const [id, key] of Object.entries(stored.keys))
      sealed[id] = seal.encrypt(`${id}\n${key}`).toString('base64');
    return JSON.stringify({ sealed });
  };
  /** Opens each sealed entry; one that will not open (another data key, damage) is kept, not dropped. */
  const openEntries = (seal: KeySeal, entries: Record<string, unknown>): Stored => {
    const stored = emptyStore();
    for (const [id, value] of Object.entries(entries)) {
      if (typeof value !== 'string' || !value) continue;
      try {
        const text = seal.decrypt(Buffer.from(value, 'base64'));
        // The provider is sealed with its key, so an entry moved to another provider's name will not open.
        if (!text.startsWith(`${id}\n`)) throw new Error('Sealed for another provider.');
        stored.keys[id] = text.slice(id.length + 1);
      } catch {
        stored.kept[id] = value;
      }
    }
    return stored;
  };
  /**
   * The vault; a missing, unreadable or (with no data key) locked file is an empty store. A plaintext file from before
   * sealing is sealed in place on first read, replacing the plaintext; an older version's leftover temp files go too.
   */
  const readStore = (): Stored => {
    if (!deps.vaultPath) return emptyStore();
    if (!swept) {
      swept = true;
      removeStaleTemporaries(deps.vaultPath);
    }
    if (!deps.seal || !existsSync(deps.vaultPath)) return emptyStore();
    try {
      const data = JSON.parse(readFileSync(deps.vaultPath, 'utf8')) as unknown;
      const entries = sealedEntries(data);
      if (entries) return openEntries(deps.seal, entries);
      const stored: Stored = { keys: keyMap(data), kept: {} };
      replaceDurably(deps.vaultPath, sealWith(deps.seal, stored));
      return stored;
    } catch {
      return emptyStore();
    }
  };
  const writeStore = async (stored: Stored): Promise<void> => {
    if (!deps.vaultPath)
      throw new AiCallError(
        'unavailable',
        'Keys can only be saved where the sealed store is mounted.',
      );
    if (!deps.seal)
      throw new AiCallError('unavailable', 'Unlock macOS secure credential storage to save keys.');
    await fs.mkdir(dirname(deps.vaultPath), { recursive: true, mode: 0o700 });
    removeStaleTemporaries(deps.vaultPath);
    replaceDurably(deps.vaultPath, sealWith(deps.seal, stored));
  };
  const readVault = (): Record<string, string> => readStore().keys;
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
        const stored = readStore();
        stored.keys[provider] = cleanKey(key);
        delete stored.kept[provider];
        await writeStore(stored);
        return keySource(provider);
      });
    },
    async removeKey(provider) {
      if (!providerRow(provider))
        throw new AiCallError('noProvider', 'That AI provider is not known.');
      await serialize(async () => {
        const stored = readStore();
        if (provider in stored.keys || provider in stored.kept) {
          delete stored.keys[provider];
          delete stored.kept[provider];
          await writeStore(stored);
        }
      });
      // An environment key cannot be removed here; the source stays 'env'.
      return keySource(provider);
    },
  };
}
