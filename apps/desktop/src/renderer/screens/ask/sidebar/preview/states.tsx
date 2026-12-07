/**
 * Preview fixtures for the sidebar agent (track S7): every state the harness captures, built from the real model
 * and drawn by the real screen. A fake block writer and core stand in for the engine and the panel host. Original
 * demo data only: invented people on example domains, no real mail, addresses or keys.
 */
import type { JSX } from 'react';
import type { PanelManifest } from '@aplos/contract/panels/manifest';
import { SidebarAgent, type SidebarHandlers } from '../SidebarAgent';
import type { AgentPower, BlockWrite, IrreversibleRequest } from '../ports';
import {
  addGrant,
  addStep,
  addText,
  addWrite,
  finishTurn,
  initialSidebar,
  setField,
  startTurn,
  type SidebarState,
} from '../sidebar.model';

export interface StateEntry {
  title: string;
  render: () => JSX.Element;
}

const noop = () => undefined;

const handlers: SidebarHandlers = {
  onTabChange: noop,
  onClose: noop,
  onWidthChange: noop,
  onOpenSettings: noop,
  onFieldChange: noop,
  onSubmit: noop,
  onStop: noop,
  onToggleSteps: noop,
  onUndo: noop,
  onRetryWrite: noop,
  onDecide: noop,
  onRetryGrant: noop,
  onRetryTurn: noop,
  onPickSuggestion: noop,
  onPowerChange: noop,
};

const CLAUDE: AgentPower = { kind: 'claudeCode' };
const CODEX: AgentPower = { kind: 'codex' };
const APLOS: AgentPower = { kind: 'aplos', provider: 'Groq', model: 'llama-3.3-70b' };

const SUGGESTIONS = [
  "Make a section for my kid's soccer",
  'Show shipping emails as one line',
  'Move receipts from shop.example out of Home',
];

const SOCCER: BlockWrite = {
  kind: 'section',
  name: 'soccer',
  title: 'Soccer',
  change: 'create',
  body: { match: { from: ['coach@league.example', 'team@league.example'] } },
};
const SHIPPING: BlockWrite = {
  kind: 'treatment',
  name: 'shipping',
  title: 'Shipping',
  change: 'update',
  body: { match: { topic: 'shipping' }, treatment: 'line' },
};
const RECEIPTS: BlockWrite = {
  kind: 'rule',
  name: 'receipts',
  title: 'Receipts',
  change: 'create',
  body: { match: { from: ['orders@shop.example'] }, action: 'done' },
};
const SEND: IrreversibleRequest = {
  action: { op: 'send', draftId: 'draft-1' },
  target: 'Reply to Jordan Park',
  detail: 'To jordan@school.example',
};
const BOARD: PanelManifest = {
  name: 'soccerBoard',
  title: 'Soccer board',
  mail: ['soccer'],
  depth: 'record',
  commands: [],
  irreversible: [],
};

function draw(state: SidebarState, expanded: readonly string[] = []): JSX.Element {
  return (
    <SidebarAgent
      state={state}
      tab="ask"
      width={360}
      today={null}
      expandedSteps={expanded}
      suggestions={SUGGESTIONS}
      handlers={handlers}
    />
  );
}

function asked(power: AgentPower, question: string): SidebarState {
  return startTurn(initialSidebar(power), 'turn-1', question);
}

function wrote(): SidebarState {
  let state = asked(CLAUDE, "Make a section for my kid's soccer");
  state = addStep(state, 'turn-1', 'Read your sections');
  state = addStep(state, 'turn-1', 'Found 14 emails from league.example');
  state = addWrite(state, 'turn-1', {
    id: 'w-1',
    write: SOCCER,
    state: 'applied',
    undoId: 'u-1',
    retryable: true,
  });
  state = addText(
    state,
    'turn-1',
    'Mail from the league now goes to Soccer, under Needs you on Home.',
  );
  return finishTurn(state, 'turn-1', 'answered');
}

function twoWrites(): SidebarState {
  let state = wrote();
  state = startTurn(state, 'turn-2', 'Show shipping emails as one line');
  state = addWrite(state, 'turn-2', {
    id: 'w-2',
    write: SHIPPING,
    state: 'applied',
    undoId: 'u-2',
    retryable: true,
  });
  state = addText(state, 'turn-2', 'Shipping updates now show as one line.');
  return finishTurn(state, 'turn-2', 'answered');
}

function undone(): SidebarState {
  let state = asked(CODEX, "Make a section for my kid's soccer");
  state = addWrite(state, 'turn-1', {
    id: 'w-1',
    write: SOCCER,
    state: 'undone',
    undoId: 'u-1',
    retryable: true,
  });
  state = addText(state, 'turn-1', 'Mail from the league now goes to Soccer.');
  return finishTurn(state, 'turn-1', 'answered');
}

function refused(): SidebarState {
  let state = asked(APLOS, 'Move receipts from shop.example out of Home');
  state = addWrite(state, 'turn-1', {
    id: 'w-1',
    write: RECEIPTS,
    state: 'refused',
    reason: 'There is already one called Receipts.',
    retryable: true,
  });
  state = addText(state, 'turn-1', 'I tried to add a rule for receipts.');
  return finishTurn(state, 'turn-1', 'answered');
}

function send(): SidebarState {
  let state = asked(CLAUDE, 'Send my reply to Jordan');
  state = addStep(state, 'turn-1', 'Opened your draft to Jordan Park');
  state = addText(state, 'turn-1', 'Your reply is ready. It says you can drive on Saturday.');
  return addGrant(state, 'turn-1', {
    id: 'g-1',
    request: { kind: 'action', ...SEND },
    state: 'pending',
  });
}

function sent(): SidebarState {
  let state = asked(CLAUDE, 'Send my reply to Jordan');
  state = addGrant(state, 'turn-1', {
    id: 'g-1',
    request: { kind: 'action', ...SEND },
    state: 'granted',
  });
  state = addText(state, 'turn-1', 'Your reply is ready. It says you can drive on Saturday.');
  return finishTurn(state, 'turn-1', 'answered');
}

function declined(): SidebarState {
  let state = asked(CLAUDE, 'Delete the old invoices forever');
  state = addGrant(state, 'turn-1', {
    id: 'g-1',
    request: {
      kind: 'action',
      action: { op: 'deleteForever', conversationId: 'c-1' },
      target: 'Old invoices',
      detail: '12 emails from billing@utility.example',
    },
    state: 'declined',
  });
  state = addText(state, 'turn-1', 'I left the old invoices where they are.');
  return finishTurn(state, 'turn-1', 'answered');
}

function confirm(): SidebarState {
  let state = asked(APLOS, 'What did the league send this week?');
  state = addStep(state, 'turn-1', 'Read 3 emails from league.example');
  state = addText(
    state,
    'turn-1',
    'Practice moved to Saturday at 9. I can give the league its own section.',
  );
  return addGrant(state, 'turn-1', {
    id: 'g-1',
    request: {
      kind: 'write',
      write: SOCCER,
      preview: ['Section "Soccer": shows mail from coach@league.example or team@league.example'],
    },
    state: 'pending',
  });
}

function panel(): SidebarState {
  let state = asked(CODEX, 'Make a board for soccer games');
  state = addStep(state, 'turn-1', 'Wrote panels/soccerBoard');
  state = addText(state, 'turn-1', 'The board lists each game with its time and place.');
  return addGrant(state, 'turn-1', {
    id: 'g-1',
    request: {
      kind: 'panel',
      manifest: BOARD,
      asked: { mail: ['soccer'], depth: 'record', irreversible: [] },
    },
    state: 'pending',
  });
}

function working(): SidebarState {
  let state = asked(CLAUDE, "Make a section for my kid's soccer");
  state = addStep(state, 'turn-1', 'Reading your sections');
  return state;
}

export const states: Record<string, StateEntry> = {
  empty: { title: 'Nothing asked yet: suggestions', render: () => draw(initialSidebar(CLAUDE)) },
  'no-agent': {
    title: 'No agent set up: the setup line',
    render: () => draw(initialSidebar(null)),
  },
  working: { title: 'Working: the step line and Stop', render: () => draw(working()) },
  wrote: { title: 'Wrote a section: "New section Soccer. Undo"', render: () => draw(wrote()) },
  'two-writes': { title: 'Two writes: Undo keycap on the newest', render: () => draw(twoWrites()) },
  undone: { title: 'After Undo (Codex)', render: () => draw(undone()) },
  refused: {
    title: 'The engine refused a write: reason and Retry (Aplos agent)',
    render: () => draw(refused()),
  },
  send: { title: 'Send waits for your yes', render: () => draw(send()) },
  sent: { title: 'Sent after your yes', render: () => draw(sent()) },
  declined: { title: 'Delete forever: you said not now', render: () => draw(declined()) },
  confirm: {
    title: 'After reading your mail, a settings change waits for your yes',
    render: () => draw(confirm()),
  },
  panel: { title: 'A new panel asks for its access first', render: () => draw(panel()) },
  typing: {
    title: 'A question in the field',
    render: () => draw(setField(wrote(), 'Also move the league newsletter there')),
  },
};
