/**
 * A fake settings-block writer for the kinds review's tests and preview states, until the engine's block tool is wired
 * to the onboarding window. It keeps every write and can refuse them all.
 */
import type { BlockWriteResult, SettingsBlockWrite, SettingsBlockWriter } from './blocks';

export interface FakeBlockWriter extends SettingsBlockWriter {
  readonly writes: SettingsBlockWrite[];
}

export function createFakeBlockWriter(
  options: { readonly refuse?: boolean } = {},
): FakeBlockWriter {
  const writes: SettingsBlockWrite[] = [];
  return {
    writes,
    write: async (write): Promise<BlockWriteResult> => {
      if (options.refuse) return { ok: false, reason: 'refused by the fake writer' };
      writes.push(write);
      return { ok: true };
    },
  };
}
