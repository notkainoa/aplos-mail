import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle } from 'lucide-react';
import type { PanelManifest } from '@aplos/contract/panels/manifest';
import { dataClient, undoStack } from '../data';
import { BlockPreviewCard, createLiveBlockPreviewPort, type BlockPreview } from '../screens/check';
import { Button } from '../ui/buttons-keys';
import { Dialog } from '../ui/surfaces';
import {
  closeSheet,
  dismissToast,
  openSheet,
  pushToast,
  useRegisterCommands,
  type SheetArgs,
} from './index';
import { actionsLine, askLine, needsAccess, usePanels } from './panels/installs';

type BlockPreviewArgs = SheetArgs['blockPreview'];
type SettingsBlockArgs = Extract<BlockPreviewArgs, { readonly ref: unknown }>;

export const REVIEW_PANEL_ACCESS_ID = 'panel-preview-review-access';
export const PANEL_PREVIEW_CLOSE_ID = 'panel-preview-close';
export const INVALID_PREVIEW_CLOSE_ID = 'invalid-preview-close';

let nextBlockPreviewId = 0;
const previewIds = new WeakMap<object, number>();

/** Monotonic identity per opened preview sheet so switching files resets state without embedding file text in React keys. */
export function blockPreviewKey(args: BlockPreviewArgs): string {
  let id = previewIds.get(args);
  if (id === undefined) {
    nextBlockPreviewId += 1;
    id = nextBlockPreviewId;
    previewIds.set(args, id);
  }
  return `block-preview-${id}`;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`;
}

/** True only when two validated panel manifests declare the exact same fields and permissions. */
export function manifestsMatch(a: PanelManifest, b: PanelManifest): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

export function PanelFilePreview({ manifest }: { readonly manifest: PanelManifest }) {
  const installed = usePanels().find(p => p.manifest.name === manifest.name);
  const matchesInstalled = Boolean(installed && manifestsMatch(manifest, installed.manifest));
  const manifestMismatch = Boolean(installed && !matchesInstalled);
  const canGrant = Boolean(installed && matchesInstalled && needsAccess(installed));
  const actions = actionsLine(manifest);
  const commandLabels = manifest.commands.map(c => c.label);

  const review = () => {
    if (canGrant) openSheet('panelAccess', { name: manifest.name });
  };
  const reviewRef = useRef(review);
  reviewRef.current = review;
  const handlers = useMemo(() => ({ 'sheet.default': { run: () => reviewRef.current() } }), []);
  useRegisterCommands(handlers);

  const footer = (
    <>
      <Button
        id={PANEL_PREVIEW_CLOSE_ID}
        variant="text"
        label="Close"
        keys="Esc"
        keyHint="always"
        onPress={closeSheet}
      />
      {canGrant ? (
        <Button
          id={REVIEW_PANEL_ACCESS_ID}
          variant="filled"
          label="Review access"
          keys="Return"
          keyHint="always"
          onPress={review}
        />
      ) : null}
    </>
  );

  return (
    <Dialog
      open
      title={`Panel: ${manifest.title}`}
      description={askLine(manifest)}
      size="md"
      footer={footer}
      initialFocusId={canGrant ? REVIEW_PANEL_ACCESS_ID : PANEL_PREVIEW_CLOSE_ID}
      onClose={closeSheet}
    >
      <div className="panel-access">
        {actions ? <p className="panel-access__line">{actions}</p> : null}
        {commandLabels.length > 0 ? (
          <p className="panel-access__line">Commands: {commandLabels.join(', ')}.</p>
        ) : null}
        {manifestMismatch ? (
          <div className="chk-preview-card__error" role="alert">
            <AlertCircle className="chk-row__error-icon" aria-hidden="true" />
            <span>
              {installed?.source === 'default'
                ? `Aplos already includes a panel named ${manifest.name} with a different manifest. Nothing was changed.`
                : `A panel named ${manifest.name} is already in your panels folder with a different manifest. Nothing was changed.`}
            </span>
          </div>
        ) : (
          <p className="panel-access__line">
            {canGrant
              ? 'This panel is in your panels folder and waiting for your access choice.'
              : matchesInstalled
                ? 'This panel is already in Aplos. Nothing is added from opening this file.'
                : 'Nothing is added from opening this file. To install a panel, place its folder in Aplos’s panels folder.'}
          </p>
        )}
      </div>
    </Dialog>
  );
}

export function InvalidFilePreview({
  name,
  reason,
}: {
  readonly name: string;
  readonly reason: string;
}) {
  const fileName = /\.json$/i.test(name) ? name : `${name}.json`;
  const footer = (
    <Button
      id={INVALID_PREVIEW_CLOSE_ID}
      variant="text"
      label="Close"
      keys="Esc"
      keyHint="always"
      onPress={closeSheet}
    />
  );

  return (
    <Dialog
      open
      title={fileName}
      description="Nothing was added or changed."
      size="md"
      footer={footer}
      initialFocusId={INVALID_PREVIEW_CLOSE_ID}
      onClose={closeSheet}
    >
      <div className="panel-access">
        <div className="chk-preview-card__error" role="alert">
          <AlertCircle className="chk-row__error-icon" aria-hidden="true" />
          <span>{reason}</span>
        </div>
      </div>
    </Dialog>
  );
}

function SettingsBlockPreview({ args }: { readonly args: SettingsBlockArgs }) {
  const client = dataClient();
  const port = useMemo(() => {
    if (!client) return null;
    return createLiveBlockPreviewPort(client, args, {
      onUndoable: ({ label, undo }) => {
        const toastId = `block-preview-${args.ref.kind}-${args.ref.name}-${Date.now()}`;
        let spent = false;
        const run = () => {
          if (spent) return;
          spent = true;
          dismissToast(toastId);
          return undo();
        };
        const handle = undoStack.push({ label, undo: run });
        pushToast({
          id: toastId,
          kind: 'info',
          message: label,
          undoable: true,
          actions: [{ id: 'undo', label: 'Undo' }],
          onAction: () => {
            handle.forget();
            void run();
          },
        });
      },
      onClose: closeSheet,
    });
  }, [client, args]);

  const [preview, setPreview] = useState<BlockPreview | null>(null);

  useEffect(() => {
    if (!port) return;
    let active = true;
    const blockId = `${args.ref.kind}:${args.ref.name}`;
    void port.preview(blockId).then(result => {
      if (active) setPreview(result);
    });
    return () => {
      active = false;
    };
  }, [port, args.ref.kind, args.ref.name]);

  const title = args.change === 'shared' ? 'Add shared block' : 'Block preview';

  return (
    <Dialog open title={title} size="md" onClose={closeSheet}>
      {port && preview ? (
        <BlockPreviewCard preview={preview} port={port} />
      ) : (
        <p className="t-body-2">Checking block file…</p>
      )}
    </Dialog>
  );
}

/**
 * Hosts Block preview on open (RETHINK.md Part 3 items 20 and 33) inside a Dialog sheet:
 * runs the real loader's schema check through `Blocks/preview`, writes on Add / Keep via
 * `Blocks/save`, and pushes the kept `.history/` version onto the app's Undo stack.
 * Also displays panel manifest access and plain-words refusals for invalid `.json` files.
 */
export function BlockPreviewHost({ args }: { readonly args: BlockPreviewArgs }) {
  if ('kind' in args && args.kind === 'panel') {
    return <PanelFilePreview manifest={args.manifest} />;
  }
  if ('kind' in args && args.kind === 'invalid') {
    return <InvalidFilePreview name={args.name} reason={args.reason} />;
  }
  return <SettingsBlockPreview args={args} />;
}
