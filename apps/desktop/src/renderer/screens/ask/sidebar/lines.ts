/** The sidebar agent's plain lines (DESIGN §10): what a write did, what a grant card asks, what powers the agent. */
import type { PanelGrant } from '@aplos/contract/panels/protocol';
import type { AgentPower, BlockKind, BlockWrite, IrreversibleRequest } from './ports';

const NOUN: Readonly<Record<Exclude<BlockKind, 'home'>, string>> = {
  section: 'section',
  treatment: 'treatment',
  rule: 'rule',
  theme: 'theme',
  keys: 'key set',
  panel: 'panel',
};

const DONE: Readonly<Record<BlockWrite['change'], string>> = {
  create: 'New',
  update: 'Changed',
  delete: 'Removed',
};

const FAILED: Readonly<Record<BlockWrite['change'], string>> = {
  create: 'add',
  update: 'change',
  delete: 'remove',
};

/** `Soccer`: the title, else the file name. */
export function blockLabel(write: BlockWrite): string {
  return write.title ?? write.name;
}

function subject(write: BlockWrite): string {
  if (write.kind === 'home') return 'the order of Home';
  return `${NOUN[write.kind]} ${blockLabel(write)}`;
}

function sentence(text: string): string {
  return /[.?]$/.test(text) ? text : `${text}.`;
}

/** `New section Soccer.` */
export function writtenLine(write: BlockWrite): string {
  if (write.kind === 'home') return 'Changed the order of Home.';
  return `${DONE[write.change]} ${subject(write)}.`;
}

/** `Undone: new section Soccer.` */
export function undoneLine(write: BlockWrite): string {
  const line = writtenLine(write);
  return `Undone: ${line.charAt(0).toLowerCase()}${line.slice(1)}`;
}

/** `Couldn't add section Soccer. A section named Soccer already exists.` */
export function refusedLine(write: BlockWrite, reason: string): string {
  const verb = write.kind === 'home' ? 'change' : FAILED[write.change];
  return `Couldn't ${verb} ${subject(write)}. ${sentence(reason)}`;
}

/** Why the built-in agent cannot write a panel. */
export const PANEL_NEEDS_CODING_AGENT = 'Panels need your Claude Code or Codex.';

const ACTION_COPY = {
  send: { kicker: 'Send', confirm: 'Send', done: 'Sent', declined: 'Not sent', failed: 'send' },
  forward: {
    kicker: 'Forward',
    confirm: 'Forward',
    done: 'Forwarded',
    declined: 'Not forwarded',
    failed: 'forward',
  },
  deleteForever: {
    kicker: 'Delete forever',
    confirm: 'Delete forever',
    done: 'Deleted forever',
    declined: 'Not deleted',
    failed: 'delete',
  },
} as const;

/** The words a confirmation card shows. */
export interface CardCopy {
  kicker: string;
  title: string;
  consequence: string;
  confirmLabel: string;
  appliedText: string;
  declinedText: string;
}

/** The card for send, forward or delete forever. */
export function actionCopy(request: IrreversibleRequest): CardCopy {
  const copy = ACTION_COPY[request.action.op];
  return {
    kicker: copy.kicker,
    title: request.target,
    consequence: `${request.detail} · Can't be undone`,
    confirmLabel: copy.confirm,
    appliedText: `${copy.done} · ${request.target}`,
    declinedText: `${copy.declined} · ${request.target}`,
  };
}

/** `Couldn't send. The draft has no recipient.` */
export function actionRefusedLine(request: IrreversibleRequest, reason: string): string {
  return `Couldn't ${ACTION_COPY[request.action.op].failed} ${request.target}. ${sentence(reason)}`;
}

function list(items: readonly string[]): string {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

const MAY_ASK: Readonly<Record<IrreversibleRequest['action']['op'], string>> = {
  send: 'send',
  forward: 'forward',
  deleteForever: 'delete forever',
};

/** `Reads the soccer section, record only. May ask to send.` */
export function accessLine(asked: PanelGrant): string {
  const mail =
    asked.mail === 'all'
      ? 'all mail'
      : `the ${list(asked.mail)} ${asked.mail.length > 1 ? 'sections' : 'section'}`;
  const depth = asked.depth === 'record' ? 'record only' : 'full text';
  const base = `Reads ${mail}, ${depth}.`;
  if (asked.irreversible.length === 0) return base;
  return `${base} May ask to ${list(asked.irreversible.map(op => MAY_ASK[op]))}, asking you each time.`;
}

/** The card for a settings change the agent asks for after reading your mail: `Add section Soccer`. */
export function writeCopy(write: BlockWrite, preview: readonly string[] = []): CardCopy {
  const verb = write.kind === 'home' ? 'change' : FAILED[write.change];
  const title = `${verb.charAt(0).toUpperCase()}${verb.slice(1)} ${subject(write)}`;
  return {
    kicker: 'Change settings',
    title,
    consequence: [...preview.map(sentence), 'Asked after reading your mail. You can undo it.'].join(
      ' ',
    ),
    confirmLabel: 'Apply',
    appliedText: `Applied · ${title}`,
    declinedText: `Not changed · ${title}`,
  };
}

/** The card for adding a panel: what it may read is the grant you give it. */
export function panelCopy(title: string, asked: PanelGrant): CardCopy {
  return {
    kicker: 'Add panel',
    title,
    consequence: accessLine(asked),
    confirmLabel: 'Add panel',
    appliedText: `Allowed · ${title}`,
    declinedText: `Not added · ${title}`,
  };
}

/** `Using your Claude Code`; for Aplos's agent with no key for its model, what to do instead. */
export function powerLine(power: AgentPower, keyMissing = false): string {
  if (power.kind === 'claudeCode') return 'Using your Claude Code';
  if (power.kind === 'codex') return 'Using your Codex';
  if (keyMissing)
    return "Aplos's agent needs an AI key. Add one in Settings → AI, or pick Claude Code or Codex.";
  const model = power.model ? ` · ${power.model}` : '';
  return `Using Aplos with your ${power.provider} key${model}`;
}

export type AgentKind = AgentPower['kind'];

/** The sidebar's agent picker, in order. */
export const AGENT_CHOICES: readonly { kind: AgentKind; label: string; hint: string }[] = [
  { kind: 'aplos', label: 'Aplos', hint: "Aplos's agent with your API key" },
  { kind: 'claudeCode', label: 'Claude Code', hint: 'Your Claude Code, on your subscription' },
  { kind: 'codex', label: 'Codex', hint: 'Your Codex, on your subscription' },
];

/** The picker's neighbour for ← and →, wrapping at the ends. */
export function nextAgent(kind: AgentKind, step: 1 | -1): AgentKind {
  const at = AGENT_CHOICES.findIndex(choice => choice.kind === kind);
  const next = (at + step + AGENT_CHOICES.length) % AGENT_CHOICES.length;
  return AGENT_CHOICES[next]!.kind;
}

/** The provider name a turn shows. */
export function powerName(power: AgentPower): string {
  if (power.kind === 'claudeCode') return 'Claude Code';
  if (power.kind === 'codex') return 'Codex';
  return power.provider;
}
