/** The card for a panel's send, forward or delete forever, above the frame at --z-dialog (the frame is isolated). */
import { Confirm } from '../../ui/surfaces';
import { answerOwner, panelAskCopy, usePanelAsk } from './confirm';

export function PanelConfirm() {
  const open = usePanelAsk();
  if (!open) return null;
  return (
    <Confirm
      key={open.id}
      presentation="dialog"
      {...panelAskCopy(open.ask)}
      onConfirm={() => answerOwner(true, open.id)}
      onCancel={() => answerOwner(false, open.id)}
    />
  );
}
