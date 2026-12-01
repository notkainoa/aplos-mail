/**
 * The sidebar agent's keys through the command registry: Return on a card says yes, Esc says not now (and otherwise
 * stops, clears or closes, in that order), Enter asks. ⌘Z is the shell's; the newest line's Undo shows its keycap.
 */
import type { CommandHandlers } from '../../../commands';
import type { SidebarAgent } from './controller';
import { isWorking, pendingGrant } from './sidebar.model';

export type SidebarCommandTable = Readonly<Record<string, CommandHandlers>>;

/** Esc: decline the open card, else stop, else clear the field, else close. */
export function escape(agent: SidebarAgent, onClose: () => void): void {
  const state = agent.get();
  const card = pendingGrant(state);
  if (card) agent.decide(card.id, false);
  else if (isWorking(state)) agent.stop();
  else if (state.field) agent.setField('');
  else onClose();
}

export function acceptPending(agent: SidebarAgent): void {
  const card = pendingGrant(agent.get());
  if (card) agent.decide(card.id, true);
}

export function sidebarCommands(agent: SidebarAgent, onClose: () => void): SidebarCommandTable {
  const esc = { run: () => escape(agent, onClose) };
  return {
    'ask.submit': { run: () => void agent.ask() },
    'ask.searchAllMail': { run: () => void agent.ask() },
    'ask.acceptProposal': { run: () => acceptPending(agent) },
    'ask.declineProposal': esc,
    'ask.stop': esc,
    'ask.clear': esc,
    'ask.close': esc,
  };
}
