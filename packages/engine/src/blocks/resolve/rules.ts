import type { RuleAction } from '../types';
import type { CompiledBlocks } from './compile';
import { fold, matches } from './match';
import type { Conversation, ResolveOptions, RuleClash, RuleRun, RulesOutcome } from './types';

/** Two rules asking for the same action run it once: `label` by label name, `snooze` by days. */
export function actionKey(action: RuleAction) {
  if (action.do === 'label') return `label:${fold(action.label)}`;
  if (action.do === 'snooze') return `snooze:${action.days}`;
  return action.do;
}

/** Where the conversation sits: archived, pinned or snoozed. Any two different ones clash. */
const PLACEMENT = new Set(['archive', 'pin', 'snooze']);

/**
 * Whether two different actions undo each other's point (item 25): two placements (archive and pin, archive and
 * snooze, pin and snooze, or two snoozes for different days), and notifying you against marking read, archiving or
 * snoozing, which drop the banner before it shows. Labels never clash.
 */
export function actionsClash(a: RuleAction, b: RuleAction) {
  if (actionKey(a) === actionKey(b)) return false;
  if (PLACEMENT.has(a.do) && PLACEMENT.has(b.do)) return true;
  const pair = new Set([a.do, b.do]);
  return pair.has('notify') && (pair.has('markRead') || pair.has('archive') || pair.has('snooze'));
}

/**
 * Whether an unchecked rule whose match depends on decider output (`topic`, `job` or `kind`) can still clash with
 * this action. The fields the decider cannot rewrite must hold; `job` and `kind` are left open because the pending
 * pass may still rewrite them. A rule that already matches is handled by the ordinary clash filter instead.
 */
export function topicClashPossible(
  compiled: CompiledBlocks,
  c: Conversation,
  options: ResolveOptions,
  action: RuleAction,
) {
  return compiled.rules.some(rule => {
    const deciderField = rule.match.topic !== undefined || rule.match.hasRecordFields;
    if (!deciderField || matches(rule.match, c, options, 'act')) return false;
    if (!rule.match.fixedFacts(c, options.now)) return false;
    return rule.actions.some(other => actionsClash(action, other));
  });
}

function collect(compiled: CompiledBlocks, c: Conversation, options: ResolveOptions) {
  const runs = new Map<string, { action: RuleAction; rules: string[] }>();
  for (const rule of compiled.rules) {
    if (!matches(rule.match, c, options, 'act')) continue;
    for (const action of rule.actions) {
      const key = actionKey(action);
      const run = runs.get(key);
      if (!run) runs.set(key, { action, rules: [rule.name] });
      else if (!run.rules.includes(rule.name)) run.rules.push(rule.name);
    }
  }
  return [...runs.values()];
}

function findClashes(runs: readonly RuleRun[]) {
  const clashes: RuleClash[] = [];
  for (let i = 0; i < runs.length; i++)
    for (let j = i + 1; j < runs.length; j++)
      if (actionsClash(runs[i].action, runs[j].action)) clashes.push({ a: runs[i], b: runs[j] });
  return clashes;
}

/**
 * The rules that run (item 25): every matching rule runs, and an action two rules ask for runs once. A clashing pair
 * of actions is skipped, both sides, and named with the rules that asked for them; the rest of those rules still runs.
 * With AI off a rule with a topic never runs: mail is never acted on for a topic no one checked.
 */
export function rulesFor(
  compiled: CompiledBlocks,
  c: Conversation,
  options: ResolveOptions,
): RulesOutcome {
  const runs = collect(compiled, c, options);
  const clashes = findClashes(runs);
  const skipped = new Set(clashes.flatMap(clash => [clash.a, clash.b]));
  return { run: runs.filter(run => !skipped.has(run)), clashes };
}
