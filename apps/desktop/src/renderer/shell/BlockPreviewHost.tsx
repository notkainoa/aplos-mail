import { useEffect, useMemo, useState } from 'react';
import { dataClient, undoStack } from '../data';
import { BlockPreviewCard, createLiveBlockPreviewPort, type BlockPreview } from '../screens/check';
import { Dialog } from '../ui/surfaces';
import { closeSheet, pushToast, type SheetArgs } from './index';

type BlockPreviewArgs = SheetArgs['blockPreview'];

/** Identity of a block preview sheet so opening another block file resets its state. */
export function blockPreviewKey(args: BlockPreviewArgs): string {
  return `${args.change}:${args.ref.kind}:${args.ref.name}:${args.text}`;
}

/**
 * Hosts Block preview on open (RETHINK.md Part 3 items 20 and 33) inside a Dialog sheet:
 * runs the real loader's schema check through `Blocks/preview`, writes on Add / Keep via
 * `Blocks/save`, and pushes the kept `.history/` version onto the app's Undo stack.
 */
export function BlockPreviewHost({ args }: { readonly args: BlockPreviewArgs }) {
  const client = dataClient();
  const port = useMemo(() => {
    if (!client) return null;
    return createLiveBlockPreviewPort(client, args, {
      onUndoable: ({ label, undo }) => {
        undoStack.push({ label, undo });
        pushToast({
          id: `block-preview-${args.ref.kind}-${args.ref.name}`,
          kind: 'info',
          message: label,
          undoable: true,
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
