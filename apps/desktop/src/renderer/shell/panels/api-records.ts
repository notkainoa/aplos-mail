/**
 * The engine's record calls as a panel's `RecordPort` (RETHINK Part 3 items 31 and 32): `api.record.get` for one
 * conversation, `api.record.home` for a section's page and `api.record.correct` for a correction, whose undo the screen
 * offers on its toast. A conversation the engine has no record for yet reads as missing.
 */
import type { Input, Output } from '@aplos/contract';
import type { PanelGrant } from '@aplos/contract/panels/protocol';
import type { DataApi } from '../../data';
import type { Correction, RecordPort } from './api-core';
import { sectionExhausted } from './core';
import { sectionGranted } from './grant';
import { REFUSALS } from './wall';

export type RecordCalls = Pick<DataApi['record'], 'get' | 'home' | 'correct'>;
export type Corrected = Output<'Record/correct'>;

export interface ApiRecordDeps {
  readonly calls: RecordCalls;
  /** Optional panel grant enforced directly on every record read and correction. */
  readonly grant?: PanelGrant;
  /** A correction landed: the screen says so, with Undo when `result.undo` has one. */
  corrected?(correction: Correction, result: Corrected): void;
}

const NOT_CORRECTED = 'Couldn’t change that.';
const MAX_KEPT_CURSORS = 1_000;
const MAX_PAGES = 20;
const HOME_LIMIT = 1_000;
const TREATMENTS = new Set<Input<'Record/correct'>['treatment']>([
  'line',
  'brief',
  'full',
  'hidden',
]);

function keepCursor(
  map: Map<string, { readonly section: string; readonly cursor: string }>,
  token: string,
  section: string,
  cursor: string,
): void {
  map.delete(token);
  map.set(token, { section, cursor });
  for (const old of map.keys()) {
    if (map.size <= MAX_KEPT_CURSORS) break;
    map.delete(old);
  }
}

function treatmentOf(value: string): Input<'Record/correct'>['treatment'] | undefined {
  return TREATMENTS.has(value as Input<'Record/correct'>['treatment'])
    ? (value as Input<'Record/correct'>['treatment'])
    : undefined;
}

export function apiRecordPort(deps: ApiRecordDeps): RecordPort {
  const { calls, grant } = deps;
  const cursors = new Map<string, { readonly section: string; readonly cursor: string }>();
  let minted = 0;

  function mintToken(section: string, cursor: string): string {
    minted += 1;
    const token = `page-${minted}`;
    keepCursor(cursors, token, section, cursor);
    return token;
  }

  function resolveToken(token: string, section: string): string | undefined {
    const entry = cursors.get(token);
    return entry && entry.section === section ? entry.cursor : undefined;
  }

  return {
    record: async conversationId => {
      try {
        const record = (await calls.get({ conversationId })).record;
        if (grant && !sectionGranted(grant, record.section)) return undefined;
        return record;
      } catch {
        return undefined;
      }
    },
    readSection: async (section, after, limit) => {
      if (grant && !sectionGranted(grant, section)) return { records: [] };
      let cursor = after === undefined ? undefined : resolveToken(after, section);
      if (after !== undefined && cursor === undefined) return { records: [] };
      const clamped = Math.min(limit, HOME_LIMIT);
      for (let pageIndex = 0; pageIndex < MAX_PAGES; pageIndex++) {
        const page = await calls.home(
          cursor === undefined ? { limit: clamped } : { after: cursor, limit: clamped },
        );
        const records = page.records.filter(
          record => record.section === section && (!grant || sectionGranted(grant, record.section)),
        );
        const exhausted = sectionExhausted(section, page, records.length);
        cursor = exhausted ? undefined : page.next;
        if (records.length > 0 || cursor === undefined) {
          return cursor === undefined ? { records } : { records, next: mintToken(section, cursor) };
        }
      }
      return cursor === undefined
        ? { records: [] }
        : { records: [], next: mintToken(section, cursor) };
    },
    // The contract has no plain-text call for panels yet; the email itself is the core's safe frame (`open`).
    text: async () => [],
    correct: async correction => {
      if (grant && correction.section !== undefined && !sectionGranted(grant, correction.section)) {
        return { ok: false, reason: REFUSALS.section };
      }
      const { conversationId } = correction;
      try {
        const { record } = await calls.get({ conversationId });
        if (grant && !sectionGranted(grant, record.section)) {
          return { ok: false, reason: REFUSALS.outside };
        }
        const treatment = correction.treatment ?? treatmentOf(record.treatment);
        if (!treatment) return { ok: false, reason: NOT_CORRECTED };
        const result = await calls.correct({
          conversationId,
          section: correction.section ?? record.section,
          treatment,
        });
        deps.corrected?.(correction, result);
        return { ok: true };
      } catch {
        return { ok: false, reason: NOT_CORRECTED };
      }
    },
  };
}
