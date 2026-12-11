/**
 * The reader panel's side of the wall (packages/contract/src/panels/protocol.ts). It says hello, and on each `show`
 * asks for that conversation's record (dropping one outside its grant), applies each key to its own copy at once and proposes the change; the core confirms or
 * refuses. Every message from the core is checked against the contract before it is used.
 */
import {
  CoreToPanel,
  PANEL_PROTOCOL_VERSION,
  type PanelAction,
  type PanelGrant,
  type PanelKeys,
  type PanelTheme,
  type PanelToCore,
} from '@aplos/contract/panels/protocol';
import { READER_PANEL_NAME } from './manifest';
import { chordFor, commandFor } from './readerKeys';
import {
  EMPTY_READER,
  correction,
  propose,
  receive,
  retry,
  sectionStep,
  seeFull,
  suggestion,
  toggleWhy,
  type ReaderModel,
  type ReaderState,
  type Step,
  type Treatment,
} from './readerPanelModel';

/** The two ends of a MessageChannel look alike; the panel only needs these. */
export interface PanelPort {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  start?(): void;
}

export interface ReaderPanelOptions {
  readonly onState: (state: ReaderState) => void;
  readonly onTheme?: (theme: PanelTheme) => void;
  /** A fresh change id; Retry reuses the refused change's id. */
  readonly newId?: () => string;
}

export interface ReaderPanelClient {
  /**
   * A chord in keys-file syntax. A bound chord runs here or goes to the core, and returns true (the page's default
   * must not run too); an unbound one goes to the core and returns false, so Tab and Return keep working in the panel.
   */
  press(chord: string): boolean;
  /** A command, as a button runs it: the reader's own run here, the core's go to the core as their key. */
  run(command: string): boolean;
  state(): ReaderState;
  destroy(): void;
}

const v = PANEL_PROTOCOL_VERSION;

const TREATMENT_COMMANDS: Readonly<Record<string, Treatment>> = {
  'reader.showAsLine': 'line',
  'reader.showAsBrief': 'brief',
  'reader.showInFull': 'full',
  'reader.dontShow': 'hidden',
};

function counter(): () => string {
  let next = 0;
  return () => {
    next += 1;
    return `reader-${Date.now().toString(36)}-${next}`;
  };
}

export function connectReaderPanel(
  port: PanelPort,
  options: ReaderPanelOptions,
): ReaderPanelClient {
  const newId = options.newId ?? counter();
  let model: ReaderModel = EMPTY_READER;
  let keys: PanelKeys = { bindings: [] };
  let grant: PanelGrant | null = null;
  let shown: string | null = null;
  let req = 0;

  const send = (message: PanelToCore) => port.postMessage(message);
  const apply = (step: Step) => {
    model = step.model;
    step.send.forEach(send);
    options.onState(model.state);
  };
  const proposeNow = (action: PanelAction | null) => {
    if (action) apply(propose(model, newId(), action));
  };

  const onInit = (message: Extract<CoreToPanel, { type: 'init' }>) => {
    keys = message.keys;
    grant = message.grant;
    options.onTheme?.(message.theme);
  };

  /** A new conversation starts from a clean copy; the same one again changes nothing. */
  const onShow = (conversationId: string) => {
    if (conversationId === shown) return;
    shown = conversationId;
    model = EMPTY_READER;
    options.onState(model.state);
    req += 1;
    send({ v, type: 'readConversation', req: `r${req}`, conversationId });
  };

  /** Only the answer to the latest show counts, and never a record outside the grant. */
  const stale = (message: CoreToPanel): boolean => {
    if (message.type === 'readRefused') return message.req !== `r${req}`;
    if (message.type !== 'conversation') return false;
    return message.req !== `r${req}` || !grant || !granted(grant, message.record.section);
  };

  const onMessage = (event: { data: unknown }) => {
    const parsed = CoreToPanel.safeParse(event.data);
    if (!parsed.success) return;
    const message = parsed.data;
    if (message.type === 'init') onInit(message);
    else if (message.type === 'show') onShow(message.conversationId);
    else if (stale(message)) return;
    else if (message.type === 'keys') keys = message.keys;
    else if (message.type === 'theme') options.onTheme?.(message.theme);
    else if (message.type === 'command') run(`${READER_PANEL_NAME}.${message.command}`);
    else apply(receive(model, message));
  };

  const moveSection = (direction: 'up' | 'down') => {
    const section = model.state.record && sectionStep(model.state.record.section, direction);
    if (section) proposeNow(correction(model, { section }));
  };

  const runCore = (command: string): boolean => {
    const record = model.state.record;
    if (!record) return false;
    const id = record.conversationId;
    switch (command) {
      case 'mail.done':
        proposeNow({ op: 'done', conversationId: id });
        return true;
      case 'mail.later':
        proposeNow({ op: 'later', conversationId: id });
        return true;
      case 'mail.trash':
        proposeNow({ op: 'trash', conversationId: id });
        return true;
      case 'mail.toggleRead':
        proposeNow({ op: 'read', conversationId: id, read: record.headers.unread });
        return true;
      case 'mail.suggested':
        if (suggestion(record) !== 'done') return false;
        proposeNow({ op: 'done', conversationId: id });
        return true;
      default:
        return runView(command);
    }
  };

  const runView = (command: string): boolean => {
    switch (command) {
      case 'mail.why':
        apply(toggleWhy(model));
        return true;
      case 'mail.laneUp':
        moveSection('up');
        return true;
      case 'mail.laneDown':
        moveSection('down');
        return true;
      case 'reader.expand':
        if (model.state.mailOpen) return false;
        apply(seeFull(model));
        return true;
      default:
        return runOwn(command);
    }
  };

  const runOwn = (command: string): boolean => {
    if (command === 'reader.seeFull') {
      apply(seeFull(model));
      return true;
    }
    if (command === 'reader.retry') {
      apply(retry(model));
      return true;
    }
    const treatment = TREATMENT_COMMANDS[command];
    if (!treatment) return false;
    proposeNow(correction(model, { treatment }));
    return true;
  };

  const handOn = (chord: string) => send({ v, type: 'key', chord });

  function run(command: string): boolean {
    if (runCore(command)) return true;
    const chord = chordFor(keys, command);
    if (chord) handOn(chord);
    return chord !== null;
  }

  const press = (chord: string): boolean => {
    if (chord === 'Tab' || chord === 'shift+Tab') return false;
    const command = commandFor(keys, chord);
    if (command && runCore(command)) return true;
    handOn(chord);
    return command !== null;
  };

  port.addEventListener('message', onMessage);
  port.start?.();
  send({ v, type: 'hello', panel: READER_PANEL_NAME });

  return {
    press,
    run,
    state: () => model.state,
    destroy: () => port.removeEventListener('message', onMessage),
  };
}

function granted(grant: PanelGrant, section: string): boolean {
  return grant.mail === 'all' || grant.mail.includes(section);
}
