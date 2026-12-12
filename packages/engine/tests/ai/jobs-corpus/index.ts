import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import type { LaneInput } from '../../../src/ports/content';

export type Job = 'ask' | 'update' | 'read' | 'newPerson' | 'record' | 'other';

export const JOBS: readonly Job[] = ['ask', 'update', 'read', 'newPerson', 'record', 'other'];

export interface JobCase {
  id: string;
  job: Job;
  hard: boolean;
  why: string;
  input: LaneInput & { text: string };
}

export function loadOriginalCases(): JobCase[] {
  return JOBS.flatMap(job => {
    const file = new URL(`./${job}.json`, import.meta.url);
    return JSON.parse(readFileSync(file, 'utf8')) as JobCase[];
  });
}

export function loadGrowthCases(): JobCase[] {
  const directory = new URL('./growth/', import.meta.url);
  return readdirSync(directory)
    .filter(file => file.endsWith('.json'))
    .sort()
    .flatMap(file => JSON.parse(readFileSync(new URL(file, directory), 'utf8')) as JobCase[]);
}

export function loadJobCases(): JobCase[] {
  return [...loadOriginalCases(), ...loadGrowthCases()];
}

/** `<case count>:<hash>` of the exact corpus JSON bytes in load order. */
export function corpusVersion(cases: readonly JobCase[] = loadJobCases()): string {
  const hash = createHash('sha256');
  for (const job of JOBS) {
    hash.update(readFileSync(new URL(`./${job}.json`, import.meta.url)));
  }
  const directory = new URL('./growth/', import.meta.url);
  for (const file of readdirSync(directory)
    .filter(name => name.endsWith('.json'))
    .sort()) {
    hash.update(readFileSync(new URL(file, directory)));
  }
  return `${cases.length}:${hash.digest('hex').slice(0, 16)}`;
}
