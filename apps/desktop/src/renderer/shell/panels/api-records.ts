/**
 * The engine's record calls as a panel's `RecordPort` (RETHINK Part 3 items 31 and 32): `api.record.get` for one
 * conversation, `api.record.home` for a section's page and `api.record.correct` for a correction, whose undo the screen
 * offers on its toast. A conversation the engine has no record for yet reads as missing.
 */
import type { Input, Output } from '@aplos/contract';
import type { DataApi } from '../../data';
import type { Correction, RecordPort } from './api-core';

export type RecordCalls = Pick<DataApi['record'], 'get' | 'home' | 'correct'>;
export type Corrected = Output<'Record/correct'>;

export interface ApiRecordDeps {
  readonly calls: RecordCalls;
  /** A correction landed: the screen says so, with Undo when `result.undo` has one. */
  corrected?(correction: Correction, result: Corrected): void;
}

const NOT_CORRECTED = 'Couldn’t change that.';

export function apiRecordPort(deps: ApiRecordDeps): RecordPort {
  const { calls } = deps;
  return {
    record: async conversationId => {
      try {
        return (await calls.get({ conversationId })).record;
      } catch {
        return undefined;
      }
    },
    readSection: async (section, after, limit) => {
      const page = await calls.home({ after, limit });
      const records = page.records.filter(record => record.section === section);
      return page.next === undefined ? { records } : { records, next: page.next };
    },
    // The contract has no plain-text call for panels yet; the email itself is the core's safe frame (`open`).
    text: async () => [],
    correct: async correction => {
      const { conversationId } = correction;
      try {
        const { record } = await calls.get({ conversationId });
        const result = await calls.correct({
          conversationId,
          section: correction.section ?? record.section,
          // A treatment this build does not know goes back as read; the engine judges it.
          treatment:
            correction.treatment ?? (record.treatment as Input<'Record/correct'>['treatment']),
        });
        deps.corrected?.(correction, result);
        return { ok: true };
      } catch {
        return { ok: false, reason: NOT_CORRECTED };
      }
    },
  };
}
