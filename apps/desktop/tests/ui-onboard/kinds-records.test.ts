// The kinds review in the app: kinds from Home's records (`Record/home`, page by page) and each answer through the
// block writer. Synthetic `.example` records only.
// Run: cd apps/desktop && npx tsx --test tests/ui-onboard/kinds-records.test.ts
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { PanelRecord } from '@aplos/contract/panels/protocol';
import { promosWrite } from '../../src/renderer/onboarding/kinds/blocks';
import { fakeKindRecords } from '../../src/renderer/onboarding/kinds/fakeKinds';
import { buildKinds } from '../../src/renderer/onboarding/kinds/kinds.model';
import {
  homeKinds,
  readHomeRecords,
  recordKindsPorts,
  type ReadHome,
} from '../../src/renderer/onboarding/kinds/records';

const NOW = Date.UTC(2026, 10, 30, 17, 0);

/** `Record/home` over a fixed list, `size` records a page, recording each call's arguments. */
function pagedHome(records: readonly PanelRecord[], size: number) {
  const calls: { after?: string; limit: number }[] = [];
  const read: ReadHome = async page => {
    calls.push(page);
    const from = page.after === undefined ? 0 : Number(page.after);
    const to = from + size;
    return {
      records: records.slice(from, to),
      ...(to < records.length ? { next: String(to) } : {}),
    };
  };
  return { read, calls };
}

describe('kinds from Home records', () => {
  test('reads every page, passing next back as after', async () => {
    const records = fakeKindRecords(NOW);
    const home = pagedHome(records, 10);
    assert.deepEqual(await readHomeRecords(home.read), records);
    assert.equal(home.calls[0]!.after, undefined);
    assert.equal(home.calls[1]!.after, '10');
    assert.equal(home.calls.length, Math.ceil(records.length / 10));
  });

  test('the kinds match the same records read at once', async () => {
    const records = fakeKindRecords(NOW);
    assert.deepEqual(await homeKinds(pagedHome(records, 7).read)(NOW), buildKinds(records, NOW));
  });

  test('stops after a bounded number of pages', async () => {
    let calls = 0;
    const endless: ReadHome = async () => {
      calls += 1;
      return { records: [], next: 'more' };
    };
    await readHomeRecords(endless);
    assert.ok(calls <= 8, `read ${calls} pages`);
  });

  test('a refused read means no review', async () => {
    const refused: ReadHome = async () => {
      throw new Error('refused');
    };
    assert.equal(await homeKinds(refused)(NOW), null);
  });

  test('Everything else with no kind is not a kind to review', () => {
    const records = fakeKindRecords(NOW).map(r => ({
      ...r,
      kind: undefined,
      job: 'other' as const,
    }));
    assert.deepEqual(buildKinds(records, NOW), []);
  });

  test('a write that throws is a plain refusal, never a raw error', async () => {
    const ports = recordKindsPorts({
      readHome: pagedHome([], 1).read,
      save: async () => {
        throw new Error('engine gone');
      },
    });
    assert.deepEqual(await ports.writer.write(promosWrite(false)), {
      ok: false,
      reason: 'write failed',
    });
  });
});
