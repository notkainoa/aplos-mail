/**
 * Development preview gallery for Track S8 (Check my work + Block preview on open).
 * Served by Vite at `/src/renderer/screens/check/preview/index.html?state=<name>&theme=light|dark`.
 * Uses fake ports and `.example`/`.test` data from `../fakeHost.ts`.
 */
import { StrictMode, useEffect, type JSX } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../ui/styles.css';
import '../check.css';
import { CommandKeysProvider } from '../../../ui/buttons-keys';
import { Pane } from '../../../ui/surfaces';
import { BlockPreviewCard } from '../BlockPreviewCard';
import { CheckPanel } from '../CheckPanel';
import { applyOptimisticCorrection, createCheckState, refuseCheckOp } from '../checkModel';
import { createBlockPreviewState, refuseKeepBlock, startKeepBlock } from '../blockPreviewModel';
import {
  createFakeBlockPreviewPort,
  createFakeCheckPort,
  createSampleBlockPreviews,
  createSampleCheckItems,
} from '../fakeHost';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') === 'dark' ? 'dark' : 'light';
const stateName = params.get('state');

const sampleItems = createSampleCheckItems();
const samplePreviews = createSampleBlockPreviews();
const checkPort = createFakeCheckPort({ items: sampleItems });
const previewPort = createFakeBlockPreviewPort(samplePreviews);

function refusedCheckState() {
  const base = createCheckState(sampleItems);
  const { state: afterOpt, op } = applyOptimisticCorrection(
    base,
    0,
    { kind: 'showOnHome', section: 'needsYou', treatment: 'full' },
    'chk-refused-1',
  );
  return op ? refuseCheckOp(afterOpt, op.opId, "Couldn't move it to Home.") : afterOpt;
}

function refusedBlockState() {
  const base = createBlockPreviewState(samplePreviews.ruleNew!);
  const { state: applying } = startKeepBlock(base, 'blk-refused-1');
  return refuseKeepBlock(applying, "Couldn't apply this block. Nothing changed.");
}

interface StateEntry {
  readonly title: string;
  readonly render: () => JSX.Element;
}

const STATES: Readonly<Record<string, StateEntry>> = {
  'check-default': {
    title: 'Check my work — recent hidden and shortened mail',
    render: () => <CheckPanel items={sampleItems} port={checkPort} />,
  },
  'check-refused': {
    title: 'Check my work — refused correction with Retry',
    render: () => (
      <CheckPanel items={sampleItems} port={checkPort} initialState={refusedCheckState()} />
    ),
  },
  'check-empty': {
    title: 'Check my work — empty state',
    render: () => <CheckPanel items={[]} port={checkPort} />,
  },
  'block-rule-new': {
    title: 'Block preview — new rule (immediate speed)',
    render: () => <BlockPreviewCard preview={samplePreviews.ruleNew!} port={previewPort} />,
  },
  'block-shared-rule': {
    title: 'Shared block consent — rule (Add / Cancel)',
    render: () => <BlockPreviewCard preview={samplePreviews.sharedRule!} port={previewPort} />,
  },
  'block-shared-keys': {
    title: 'Shared block consent — keys with details (Add / Cancel)',
    render: () => <BlockPreviewCard preview={samplePreviews.sharedKeys!} port={previewPort} />,
  },
  'block-section-changed': {
    title: 'Block preview — changed topic section (batched speed)',
    render: () => <BlockPreviewCard preview={samplePreviews.sectionChanged!} port={previewPort} />,
  },
  'block-panel-new': {
    title: 'Shared block consent — panel permissions (Add / Cancel)',
    render: () => <BlockPreviewCard preview={samplePreviews.panelNew!} port={previewPort} />,
  },
  'block-refused': {
    title: 'Block preview — refused Keep with Retry',
    render: () => (
      <BlockPreviewCard
        preview={samplePreviews.ruleNew!}
        port={previewPort}
        initialState={refusedBlockState()}
      />
    ),
  },
  'block-invalid': {
    title: 'Block preview — invalid theme file',
    render: () => <BlockPreviewCard preview={samplePreviews.invalidTheme!} port={previewPort} />,
  },
};

function Ready({ children }: { readonly children: JSX.Element }) {
  useEffect(() => {
    void document.fonts.ready.then(() => {
      requestAnimationFrame(() => {
        document.documentElement.dataset.previewReady = 'true';
      });
    });
  }, []);
  return children;
}

const noop = () => {};

const PREVIEW_KEYS: Readonly<Record<string, string>> = {
  'mail.suggested': 'Space',
  'mail.done': 'E',
  'app.undo': 'Z',
};

function Frame({ entry }: { readonly entry: StateEntry }) {
  return (
    <CommandKeysProvider describe={id => PREVIEW_KEYS[id] ?? ''}>
      <div className="chk-frame" data-state={stateName ?? undefined}>
        <div className="chk-frame__side" aria-hidden="true" />
        <Pane
          kind="main"
          label="Check my work"
          header={{
            ask: { pressed: false, scope: 'mail', onPress: noop },
            today: { pressed: false, onPress: noop },
          }}
        >
          {entry.render()}
        </Pane>
      </div>
    </CommandKeysProvider>
  );
}

function Index() {
  return (
    <div className="chk-index">
      <ul>
        {Object.entries(STATES).map(([name, entry]) => (
          <li key={name}>
            <a href={`?state=${encodeURIComponent(name)}&theme=light`}>{name}</a>
            {' · '}
            <a href={`?state=${encodeURIComponent(name)}&theme=dark`}>dark</a>
            {' · '}
            {entry.title}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Gallery() {
  const entry = stateName ? STATES[stateName] : undefined;
  return <Ready>{entry ? <Frame entry={entry} /> : <Index />}</Ready>;
}

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <Gallery />
    </StrictMode>,
  );
}
