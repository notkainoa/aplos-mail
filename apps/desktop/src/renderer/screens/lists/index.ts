// The shared mail list (lane ui-home). The shell's screen slot renders `ListScreen` for All mail, Drafts, Sent, Trash,
// Spam and labels; Later and Done build on the same pieces. `RecordScreen` lists a record section (Newsletters,
// Receipts and records, Everything else).
export { ListScreen, type ListScreenProps } from './ListScreen';
export type { ListWhich } from './listKinds';
export type { OpenKind } from './listRows';
export { RecordScreen, type RecordScreenProps } from './RecordScreen';
export { isRecordView, type RecordViewId } from './recordRows';
