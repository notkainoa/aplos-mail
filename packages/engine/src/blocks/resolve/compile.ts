import type { Treatment } from '../../ai/record';
import type { RuleAction, SectionBlock, TreatmentBlock } from '../types';
import { compileMatch, type CompiledMatch } from './match';
import type { BlockOrigin, Loaded, LoadedBlocks } from './types';

export interface CompiledSection {
  name: string;
  match: CompiledMatch;
}

export interface CompiledTreatment {
  name: string;
  origin: BlockOrigin;
  shape: Treatment;
  facts?: readonly string[];
  match: CompiledMatch;
}

export interface CompiledRule {
  name: string;
  actions: readonly RuleAction[];
  match: CompiledMatch;
}

/** Every block compiled once and put in the order it is tried in. */
export interface CompiledBlocks {
  /** Sections in home order, then any the `home` file does not list, by name. */
  sections: readonly CompiledSection[];
  /** Names the `home` file lists that no section file has: skipped. */
  missingFromHome: readonly string[];
  /** Yours before ours, then the more visible shape, then by name: the first match wins (item 24). */
  treatments: readonly CompiledTreatment[];
  /** By name. */
  rules: readonly CompiledRule[];
}

const byName = <T extends { name: string }>(a: T, b: T) =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

/** Full beats brief, brief beats line, line beats not shown (item 24). */
export const SHAPE_RANK: Readonly<Record<Treatment, number>> = {
  full: 0,
  brief: 1,
  line: 2,
  hidden: 3,
};

const ORIGIN_RANK: Readonly<Record<BlockOrigin, number>> = { yours: 0, ours: 1 };

function orderSections(home: readonly string[], sections: readonly Loaded<SectionBlock>[]) {
  const byKey = new Map(sections.map(s => [s.name, s]));
  const listed = [...new Set(home)];
  const inHome = listed.flatMap(name => byKey.get(name) ?? []);
  const rest = sections.filter(s => !listed.includes(s.name)).sort(byName);
  const missingFromHome = listed.filter(name => !byKey.has(name));
  return { ordered: [...inHome, ...rest], missingFromHome };
}

function compileTreatment({ name, origin, block }: Loaded<TreatmentBlock>): CompiledTreatment {
  const match = compileMatch(block.match);
  if (block.shape === 'brief') return { name, origin, shape: 'brief', facts: block.facts, match };
  return { name, origin, shape: block.shape, match };
}

function treatmentOrder(a: CompiledTreatment, b: CompiledTreatment) {
  const origin = ORIGIN_RANK[a.origin] - ORIGIN_RANK[b.origin];
  if (origin !== 0) return origin;
  const shape = SHAPE_RANK[a.shape] - SHAPE_RANK[b.shape];
  return shape !== 0 ? shape : byName(a, b);
}

/** Compiles the loaded blocks; call once per change of blocks, not per conversation. */
export function compileBlocks(blocks: LoadedBlocks): CompiledBlocks {
  const { ordered, missingFromHome } = orderSections(blocks.home.sections, blocks.sections);
  return {
    sections: ordered.map(s => ({ name: s.name, match: compileMatch(s.block.match) })),
    missingFromHome,
    treatments: blocks.treatments.map(compileTreatment).sort(treatmentOrder),
    rules: blocks.rules
      .map(r => ({ name: r.name, actions: r.block.actions, match: compileMatch(r.block.match) }))
      .sort(byName),
  };
}
