import { useEffect, useMemo, useState } from 'react';
import type { Density } from '@aplos/contract/panels/kit';
import { CheckPanel } from './CheckPanel';
import { createLiveCheckPort, type LiveCheckEngineClient, type LiveCheckUndo } from './livePorts';
import type { CheckItem } from './ports';

export interface CheckScreenProps {
  readonly client: LiveCheckEngineClient;
  readonly density?: Density;
  readonly onOpenConversation?: (conversationId: string) => void;
  readonly onUndoable?: (entry: LiveCheckUndo) => void;
}

/**
 * Live Check my work screen (RETHINK.md Part 1 item 9, Part 3 item 12): loads recent sorter decisions from
 * `Record/home` and sends one-key corrections through `Record/get` and `Record/correct`.
 */
export function CheckScreen({
  client,
  density = 'comfortable',
  onOpenConversation,
  onUndoable,
}: CheckScreenProps) {
  const port = useMemo(
    () =>
      createLiveCheckPort(client, {
        onOpenConversation,
        onUndoable,
      }),
    [client, onOpenConversation, onUndoable],
  );

  const [items, setItems] = useState<readonly CheckItem[]>([]);

  useEffect(() => {
    let active = true;
    void port.listRecent().then(
      loaded => {
        if (active) setItems(loaded);
      },
      () => {
        if (active) setItems([]);
      },
    );
    return () => {
      active = false;
    };
  }, [port]);

  return <CheckPanel items={items} port={port} density={density} />;
}
