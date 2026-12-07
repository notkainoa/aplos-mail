/**
 * The access sheet (RETHINK.md Part 3 items 14, 20 and 27): before a panel of yours loads, it says in plain words what
 * the panel asks for and lets you give it less: fewer of the sections it names, and the record only instead of the full
 * text. Nothing loads until you press Add panel; main keeps the answer in the data folder.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PanelDepth, PanelManifest } from '@aplos/contract/panels/manifest';
import { Button } from '../../ui/buttons-keys';
import { Checkbox } from '../../ui/controls';
import { ChoiceGroup, ChoiceRow } from '../../ui/onboarding';
import { Dialog } from '../../ui/surfaces';
import { SAVE_FAILED_COPY } from '../failure-copy';
import { closeSheet, pushToast, useRegisterCommands, type SheetArgs } from '../index';
import { actionsLine, askLine, grantOf, grantPanel, needsAccess, usePanels } from './installs';

export const ADD_PANEL_ID = 'panel-access-add';

export interface AccessSheetViewProps {
  readonly manifest: PanelManifest;
  readonly sections: readonly string[];
  readonly depth: PanelDepth;
  onSection(section: string, on: boolean): void;
  onDepth(depth: PanelDepth): void;
  onAdd(): void;
  onNotNow(): void;
}

function MailChoice({ manifest, sections, onSection }: AccessSheetViewProps) {
  if (manifest.mail === 'all') return <p className="panel-access__line">All mail</p>;
  return (
    <div className="panel-access__sections" role="group" aria-label="Sections it may see">
      {manifest.mail.map(section => (
        <Checkbox
          key={section}
          label={section}
          checked={sections.includes(section)}
          onChange={on => onSection(section, on)}
        />
      ))}
    </div>
  );
}

function DepthChoice({ manifest, depth, onDepth }: AccessSheetViewProps) {
  return (
    <ChoiceGroup
      label="How much it sees"
      value={depth}
      onChange={id => onDepth(id === 'fullText' ? 'fullText' : 'record')}
    >
      <ChoiceRow
        id="record"
        role="radio"
        label="Record only"
        detail="Sender, subject, dates and labels. Never the text of an email."
        selected={depth === 'record'}
      />
      {manifest.depth === 'fullText' ? (
        <ChoiceRow
          id="fullText"
          role="radio"
          label="Full text"
          detail="The text of each email too."
          selected={depth === 'fullText'}
        />
      ) : null}
    </ChoiceGroup>
  );
}

export function AccessSheetView(props: AccessSheetViewProps) {
  const { manifest, sections, onAdd, onNotNow } = props;
  const none = manifest.mail !== 'all' && sections.length === 0;
  const actions = actionsLine(manifest);
  const footer = (
    <>
      <Button variant="text" label="Not now" keys="Esc" keyHint="always" onPress={onNotNow} />
      <Button
        id={ADD_PANEL_ID}
        variant="filled"
        label="Add panel"
        keys="Return"
        keyHint="always"
        disabled={none}
        disabledReason={none ? 'Choose at least one section.' : undefined}
        onPress={onAdd}
      />
    </>
  );
  return (
    <Dialog
      open
      title={`Add ${manifest.title}?`}
      description={askLine(manifest)}
      size="md"
      footer={footer}
      initialFocusId={ADD_PANEL_ID}
      onClose={onNotNow}
    >
      <div className="panel-access">
        <MailChoice {...props} />
        <DepthChoice {...props} />
        {actions ? <p className="panel-access__line">{actions}</p> : null}
      </div>
    </Dialog>
  );
}

const askedSections = (manifest: PanelManifest | undefined) =>
  manifest && manifest.mail !== 'all' ? manifest.mail : [];

export function PanelAccessHost({ args }: { readonly args: SheetArgs['panelAccess'] }) {
  const panel = usePanels().find(p => p.manifest.name === args.name);
  const manifest = panel?.manifest;
  const [sections, setSections] = useState<readonly string[]>(() => askedSections(manifest));
  const [depth, setDepth] = useState<PanelDepth>(manifest?.depth ?? 'record');
  useEffect(() => {
    if (!panel || !needsAccess(panel)) closeSheet();
  }, [panel]);
  const add = () => {
    const grant = manifest && grantOf(manifest, sections, depth);
    if (!grant) return;
    grantPanel(args.name, grant).then(closeSheet, () =>
      pushToast({
        id: 'panel-grant-failed',
        kind: 'info',
        message: SAVE_FAILED_COPY,
        undoable: false,
      }),
    );
  };
  const addRef = useRef(add);
  addRef.current = add;
  const handlers = useMemo(() => ({ 'sheet.default': { run: () => addRef.current() } }), []);
  useRegisterCommands(handlers);
  if (!manifest) return null;
  return (
    <AccessSheetView
      manifest={manifest}
      sections={sections}
      depth={depth}
      onSection={(section, on) =>
        setSections(now => (on ? [...now, section] : now.filter(s => s !== section)))
      }
      onDepth={setDepth}
      onAdd={add}
      onNotNow={closeSheet}
    />
  );
}
