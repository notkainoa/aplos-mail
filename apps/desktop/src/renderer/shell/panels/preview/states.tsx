/**
 * The panel host's preview states (development only): a stand-in panel (fake-panel.ts, with a stand-in kit) behind
 * the real wall and frame, over a fake core, with the core's real palette and toast stack drawn above the frame.
 * The real Paper kit and the engine's panel calls are not on next yet.
 */
import { useEffect, useMemo, type ReactElement } from 'react';
import { PanelManifest } from '@aplos/contract/panels/manifest';
import { createAppRegistry, DEFAULT_KEY_PREFS, type CommandContext } from '../../../commands';
import { openPalette, paletteView } from '../../../screens/palette/palette.model';
import { PaletteScreen } from '../../../screens/palette/PaletteScreen';
import { UNDO_ACTION } from '../../../screens/undoOperation';
import { ToastStack } from '../../../ui/surfaces';
import tokensCss from '../../../ui/generated/tokens.css?raw';
import { createFakeCore, fakeRecord } from '../fake-core';
import { grantFor } from '../grant';
import { PanelFrame } from '../PanelFrame';
import { AccessSheetView } from '../AccessSheet';
import { askOwner, type PanelAsk } from '../confirm';
import { PanelConfirm } from '../PanelConfirm';
import { panelCommandSpecs } from '../installs';
import { PanelsGroupView } from '../../../screens/settings/blocks/PanelsGroup';
import { liveTheme } from '../theme';
import panelCss from './fake-panel.css?raw';
import { fakePanelMain } from './fake-panel';

export const registry = createAppRegistry();
for (const spec of registry.list())
  registry.attach(spec.id, { run: () => undefined, ...(spec.page ? { children: () => [] } : {}) });

const noop = () => undefined;

/** A panel a coding agent just wrote, asking for two sections and the full text. */
const ASKING = PanelManifest.parse({
  name: 'triage',
  title: 'Triage board',
  mail: ['soccer', 'shipping'],
  depth: 'fullText',
  commands: [{ id: 'markSeen', label: 'Mark seen' }],
  irreversible: ['send'],
});
registry.setPanelCommands('triage', panelCommandSpecs(ASKING));
registry.attach('triage.markSeen', { run: noop });

const MANIFEST = PanelManifest.parse({
  name: 'triage',
  title: 'Triage',
  mail: ['home'],
  depth: 'record',
  commands: [],
  irreversible: [],
});
const GRANT = grantFor(MANIFEST)!;

const RECORDS = [
  fakeRecord('c1', 'home', {
    short: 'The October illustrations are ready for review.',
    headers: {
      from: { name: 'Jordan Park', address: 'jordan@studio.example' },
      subject: 'October illustrations',
      date: 1_700_000_000_000,
      unread: true,
      messageCount: 2,
    },
  }),
  fakeRecord('c2', 'home', {
    short: 'Invoice 0412 is due on Friday.',
    headers: {
      from: { name: 'Drew Bell', address: 'drew@bell.example' },
      subject: 'Invoice 0412',
      date: 1_700_000_000_000,
      unread: false,
      messageCount: 1,
    },
  }),
  fakeRecord('c3', 'home', {
    short: 'The site walk moved to Thursday at ten.',
    headers: {
      from: { name: 'Sam Rivera', address: 'sam@hollowcreek.test' },
      subject: 'Hollow Creek site walk',
      date: 1_700_000_000_000,
      unread: false,
      messageCount: 3,
    },
  }),
];

function panelDoc(script: string): string {
  const run = `(${fakePanelMain.toString()})(${JSON.stringify(script)});`;
  return `<!doctype html><html><head><style>${tokensCss}${panelCss}</style></head><body><div id="list"></div><script>${run}</script></body></html>`;
}

function Panel({ script }: { script: string }) {
  const core = useMemo(() => {
    const fake = createFakeCore(RECORDS);
    fake.refuse.set('c2', "The server didn't take that change. Try again.");
    fake.theme = () => liveTheme();
    return fake;
  }, []);
  return (
    <PanelFrame
      manifest={MANIFEST}
      grant={GRANT}
      core={core}
      srcDoc={panelDoc(script)}
      subscribeChords={null}
    />
  );
}

const CTX: CommandContext = {
  stack: ['global', 'list'],
  target: { kind: 'thread', id: 'c1', title: 'Jordan Park', detail: 'October illustrations' },
  selection: [],
  conditions: {},
  prefs: DEFAULT_KEY_PREFS,
  focus: 'control',
};

function Palette({ query = '' }: { query?: string }) {
  const state = openPalette(query);
  const view = paletteView(state, {
    ctx: CTX,
    entries: registry.commandsForPalette(CTX),
    recents: [],
  });
  const handlers = {
    onQueryChange: noop,
    onActiveChange: noop,
    onRun: noop,
    onBack: noop,
    onClose: noop,
    onConfirm: noop,
    onCancelConfirm: noop,
  };
  return <PaletteScreen state={state} view={view} handlers={handlers} />;
}

const UNDO_TOAST = {
  id: 'done-1',
  kind: 'done' as const,
  message: 'Marked done',
  actions: [UNDO_ACTION],
  undoable: true,
  persistent: true,
};

/** The panel's request, waiting on the core's card above the frame. */
function Asking({ ask }: { ask: PanelAsk }) {
  useEffect(() => {
    void askOwner(ask);
  }, [ask]);
  return (
    <>
      <Panel script="list" />
      <PanelConfirm />
    </>
  );
}

const FORWARD: PanelAsk = {
  op: 'forward',
  panel: 'Triage',
  subject: 'October illustrations',
  to: ['sam@team.example'],
};
const DELETE: PanelAsk = { op: 'deleteForever', panel: 'Triage', subject: 'Invoice 0412', to: [] };

export interface StateEntry {
  readonly title: string;
  readonly render: () => ReactElement;
}

export const states: Record<string, StateEntry> = {
  'panel-list': {
    title: 'A panel behind the wall: its rows, read within its grant',
    render: () => <Panel script="list" />,
  },
  'panel-refused': {
    title: 'The core refused a change: the row is back with the reason and Retry',
    render: () => <Panel script="refused" />,
  },
  'panel-palette': {
    title: 'The core palette (⌘K) drawn above the panel frame',
    render: () => (
      <>
        <Panel script="list" />
        <Palette />
      </>
    ),
  },
  'panel-access': {
    title: 'A panel an agent wrote asks first: the access sheet, nothing loaded until Add panel',
    render: () => (
      <AccessSheetView
        manifest={ASKING}
        sections={['soccer']}
        depth="record"
        onSection={noop}
        onDepth={noop}
        onAdd={noop}
        onNotNow={noop}
      />
    ),
  },
  'panel-command': {
    title: "The panel's own command in the core palette, as triage.markSeen",
    render: () => (
      <>
        <Panel script="list" />
        <Palette query="mark seen" />
      </>
    ),
  },
  'panel-revoke': {
    title: 'Settings → Blocks: the panel you added, what it may see, and Revoke',
    render: () => (
      <PanelsGroupView
        rows={[
          { name: 'triage', title: 'Triage board', access: 'The soccer section, record only.' },
        ]}
        failed={null}
        onRevoke={noop}
      />
    ),
  },
  'panel-forward': {
    title: "A panel asks to forward: the core's own card above the frame, nothing sent until yes",
    render: () => <Asking ask={FORWARD} />,
  },
  'panel-delete': {
    title: 'A panel asks to delete forever: the card defaults to Keep it',
    render: () => <Asking ask={DELETE} />,
  },
  'panel-toast': {
    title: 'The core Undo toast drawn above the panel frame',
    render: () => (
      <>
        <Panel script="list" />
        <ToastStack toasts={[UNDO_TOAST]} onAction={noop} onDismiss={noop} />
      </>
    ),
  },
};
