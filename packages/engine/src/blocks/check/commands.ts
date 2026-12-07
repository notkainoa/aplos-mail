/**
 * Core command registry as data (DESIGN.md §8, RETHINK.md Part 3 item 19).
 * Holds the core's own commands only; panels add their declared commands on top when checking keys.
 */
import type { CommandName, KeyContext } from '../types';

export interface CommandEntry {
  readonly id: CommandName;
  readonly label: string;
  readonly contexts: readonly KeyContext[];
}

export type CommandRegistry = ReadonlyMap<CommandName, CommandEntry> | readonly CommandEntry[];

export const CORE_COMMANDS: readonly CommandEntry[] = [
  // Global
  { id: 'app.palette', label: 'Show commands', contexts: ['global'] },
  { id: 'nav.search', label: 'Search', contexts: ['global'] },
  { id: 'mail.compose', label: 'New message', contexts: ['global'] },
  { id: 'ask.open', label: 'Ask', contexts: ['global', 'ask'] },
  { id: 'ask.dictate', label: 'Dictate to Ask', contexts: ['global', 'ask'] },
  { id: 'ask.toggleDock', label: 'Show or hide the Ask pane', contexts: ['global'] },
  { id: 'nav.today', label: 'Today', contexts: ['global'] },
  { id: 'app.settings', label: 'Open Settings', contexts: ['global'] },
  { id: 'app.sidebar', label: 'Show or hide the sidebar', contexts: ['global'] },
  { id: 'app.shortcuts', label: 'See all shortcuts', contexts: ['global'] },
  { id: 'app.undo', label: 'Undo', contexts: ['global'] },
  { id: 'nav.home', label: 'Home', contexts: ['global'] },
  { id: 'nav.later', label: 'Later list', contexts: ['global'] },
  { id: 'nav.allMail', label: 'All mail', contexts: ['global'] },
  { id: 'nav.drafts', label: 'Drafts', contexts: ['global'] },
  { id: 'nav.sent', label: 'Sent', contexts: ['global'] },
  { id: 'nav.calendar', label: 'Calendar', contexts: ['global'] },
  { id: 'nav.trash', label: 'Trash', contexts: ['global'] },
  { id: 'nav.spam', label: 'Spam', contexts: ['global'] },
  { id: 'nav.done', label: 'Done', contexts: ['global'] },
  { id: 'nav.check', label: 'Check my work', contexts: ['global'] },
  { id: 'nav.skipToList', label: 'Skip to the list', contexts: ['global'] },
  { id: 'nav.skipToReader', label: 'Skip to the reader', contexts: ['global'] },
  { id: 'nav.back', label: 'Go back', contexts: ['global'] },

  // Search
  { id: 'search.remote', label: 'Search all mail on Google', contexts: ['search'] },

  // Lists, Home, Done
  { id: 'list.down', label: 'Next row', contexts: ['list'] },
  { id: 'list.up', label: 'Previous row', contexts: ['list'] },
  { id: 'mail.open', label: 'Open', contexts: ['list'] },
  { id: 'mail.suggested', label: 'Run the suggested action', contexts: ['list'] },
  { id: 'mail.reply', label: 'Reply', contexts: ['list'] },
  { id: 'mail.dictateReply', label: 'Dictate a reply', contexts: ['list'] },
  { id: 'mail.done', label: 'Done', contexts: ['list', 'home', 'oneByOne', 'reader'] },
  { id: 'mail.later', label: 'Later', contexts: ['list', 'home', 'oneByOne', 'reader'] },
  { id: 'mail.setDate', label: 'Set a date', contexts: ['list'] },
  { id: 'mail.bookmark', label: 'Bookmark', contexts: ['list'] },
  { id: 'mail.toggleRead', label: 'Mark read or unread', contexts: ['list'] },
  { id: 'mail.trash', label: 'Move to Trash', contexts: ['list'] },
  { id: 'mail.replyAll', label: 'Reply all', contexts: ['list'] },
  { id: 'mail.forward', label: 'Forward', contexts: ['list'] },
  { id: 'list.select', label: 'Select', contexts: ['list'] },
  { id: 'list.selectRange', label: 'Select a range', contexts: ['list'] },
  { id: 'list.selectAll', label: 'Select all', contexts: ['list'] },
  { id: 'list.clearSelection', label: 'Clear the selection', contexts: ['list'] },
  { id: 'list.more', label: 'More actions', contexts: ['list'] },
  { id: 'mail.why', label: 'Why it’s here', contexts: ['list'] },
  { id: 'mail.laneDown', label: 'Move down a lane', contexts: ['list'] },
  { id: 'mail.laneUp', label: 'Move up a lane', contexts: ['list'] },
  { id: 'list.nextSection', label: 'Next section', contexts: ['list'] },
  { id: 'list.previousSection', label: 'Previous section', contexts: ['list'] },
  { id: 'home.oneByOne', label: 'Go one by one', contexts: ['list'] },
  { id: 'mail.remindIfNoReply', label: 'Remind me if no reply', contexts: ['list'] },
  { id: 'home.clearFromHome', label: 'Clear from Home', contexts: ['home'] },
  { id: 'mail.restore', label: 'Restore', contexts: ['list', 'reader'] },
  { id: 'mail.moveToLabel', label: 'Move to label…', contexts: ['list'] },
  { id: 'mail.laterUntil', label: 'Later until…', contexts: ['list'] },
  { id: 'mail.setDueDate', label: 'Set due date…', contexts: ['list'] },
  { id: 'done.moveToHome', label: 'Move to Home', contexts: ['done'] },

  // Reader
  { id: 'reader.nextThread', label: 'Next email', contexts: ['reader'] },
  { id: 'reader.previousThread', label: 'Previous email', contexts: ['reader'] },
  { id: 'reader.nextMessage', label: 'Next message', contexts: ['reader'] },
  { id: 'reader.previousMessage', label: 'Previous message', contexts: ['reader'] },
  { id: 'reader.expand', label: 'Show earlier messages and quoted text', contexts: ['reader'] },
  { id: 'reader.find', label: 'Find in this email', contexts: ['reader'] },

  // Compose
  { id: 'compose.send', label: 'Send', contexts: ['compose'] },
  { id: 'compose.sendAndDone', label: 'Send and mark Done', contexts: ['compose'] },
  { id: 'compose.dictate', label: 'Dictate the message', contexts: ['compose'] },
  { id: 'compose.keepSuggestion', label: 'Keep the suggestion', contexts: ['compose'] },
  { id: 'compose.dismissSuggestion', label: 'Dismiss the suggestion', contexts: ['compose'] },
  { id: 'compose.close', label: 'Close the message', contexts: ['compose'] },
  { id: 'compose.bold', label: 'Bold', contexts: ['compose'] },
  { id: 'compose.italic', label: 'Italic', contexts: ['compose'] },
  { id: 'compose.underline', label: 'Underline', contexts: ['compose'] },
  { id: 'compose.ccBcc', label: 'Show Cc and Bcc', contexts: ['compose'] },
  { id: 'compose.attach', label: 'Attach a file', contexts: ['compose'] },
  { id: 'compose.format', label: 'Show the format menu', contexts: ['compose'] },
  { id: 'compose.more', label: 'More', contexts: ['compose'] },
  { id: 'compose.popOut', label: 'Pop out the reply', contexts: ['compose'] },
  { id: 'compose.discard', label: 'Discard the draft', contexts: ['compose'] },

  // Ask
  { id: 'ask.submit', label: 'Send the question', contexts: ['ask'] },
  { id: 'ask.searchAllMail', label: 'Search all mail', contexts: ['ask'] },
  { id: 'ask.sendNow', label: 'Send a queued follow-up now', contexts: ['ask'] },
  { id: 'ask.newChat', label: 'New chat', contexts: ['ask'] },
  { id: 'ask.stop', label: 'Stop the answer', contexts: ['ask'] },
  { id: 'ask.clear', label: 'Clear the question', contexts: ['ask'] },
  { id: 'ask.close', label: 'Close Ask', contexts: ['ask'] },
  { id: 'ask.useAnotherProvider', label: 'Use another provider…', contexts: ['ask'] },
  { id: 'ask.previousSuggestion', label: 'Previous suggestion', contexts: ['ask'] },
  { id: 'ask.nextSuggestion', label: 'Next suggestion', contexts: ['ask'] },
  { id: 'ask.acceptProposal', label: 'Accept the proposal', contexts: ['ask'] },
  { id: 'ask.declineProposal', label: 'Not now', contexts: ['ask'] },

  // Calendar
  { id: 'calendar.today', label: 'Go to today', contexts: ['calendar'] },
  { id: 'calendar.dayView', label: 'Day view', contexts: ['calendar'] },
  { id: 'calendar.weekView', label: 'Week view', contexts: ['calendar'] },
  { id: 'calendar.monthView', label: 'Month view', contexts: ['calendar'] },
  { id: 'calendar.nextPeriod', label: 'Next period', contexts: ['calendar'] },
  { id: 'calendar.previousPeriod', label: 'Previous period', contexts: ['calendar'] },
  { id: 'calendar.newEvent', label: 'New event', contexts: ['calendar'] },
  { id: 'calendar.open', label: 'Open the event', contexts: ['calendar'] },
  { id: 'calendar.edit', label: 'Edit the event', contexts: ['calendar'] },
  { id: 'calendar.delete', label: 'Delete the event', contexts: ['calendar'] },
  { id: 'calendar.answerYes', label: 'Answer yes', contexts: ['calendar'] },
  { id: 'calendar.answerMaybe', label: 'Answer maybe', contexts: ['calendar'] },
  { id: 'calendar.answerNo', label: 'Answer no', contexts: ['calendar'] },

  // Palette, menus, date picker, dialogs, sheets, onboarding, drill
  { id: 'palette.next', label: 'Next result', contexts: ['palette'] },
  { id: 'palette.previous', label: 'Previous result', contexts: ['palette'] },
  { id: 'palette.choose', label: 'Run the command', contexts: ['palette'] },
  { id: 'palette.pickNumber', label: 'Run that result', contexts: ['palette'] },
  {
    id: 'palette.confirmDestructive',
    label: 'Confirm a destructive command',
    contexts: ['palette'],
  },
  { id: 'palette.back', label: 'Go up a level, then close', contexts: ['palette'] },
  { id: 'menu.next', label: 'Next item', contexts: ['menu'] },
  { id: 'menu.previous', label: 'Previous item', contexts: ['menu'] },
  { id: 'menu.choose', label: 'Choose the item', contexts: ['menu'] },
  { id: 'menu.pickNumber', label: 'Choose that item', contexts: ['menu'] },
  { id: 'menu.close', label: 'Close the menu', contexts: ['menu'] },
  { id: 'datePicker.next', label: 'Next date', contexts: ['datePicker'] },
  { id: 'datePicker.previous', label: 'Previous date', contexts: ['datePicker'] },
  { id: 'datePicker.preset', label: 'Choose a preset', contexts: ['datePicker'] },
  { id: 'datePicker.confirm', label: 'Set the date', contexts: ['datePicker'] },
  { id: 'datePicker.close', label: 'Close the date picker', contexts: ['datePicker'] },
  { id: 'dialog.default', label: 'Choose the highlighted button', contexts: ['dialog'] },
  { id: 'dialog.confirmDestructive', label: 'Confirm', contexts: ['dialog'] },
  { id: 'dialog.cancel', label: 'Cancel', contexts: ['dialog'] },
  { id: 'lowImportance.next', label: 'Next sender', contexts: ['lowImportance'] },
  { id: 'lowImportance.previous', label: 'Previous sender', contexts: ['lowImportance'] },
  {
    id: 'lowImportance.markAllDone',
    label: 'Mark done (hold to mark all)',
    contexts: ['lowImportance'],
  },
  { id: 'lowImportance.close', label: 'Close the sheet', contexts: ['lowImportance'] },
  { id: 'onboarding.continue', label: 'Continue', contexts: ['onboarding'] },
  { id: 'onboarding.back', label: 'Go back a step', contexts: ['onboarding'] },
  { id: 'onboarding.skipSetup', label: 'Skip setup', contexts: ['onboarding'] },
  { id: 'onboarding.openAplos', label: 'Open Aplos', contexts: ['firstSync'] },
  { id: 'onboarding.change', label: 'Change it', contexts: ['firstSync'] },
  { id: 'drill.next', label: 'Next practice letter', contexts: ['drill'] },
  { id: 'drill.previous', label: 'Previous practice letter', contexts: ['drill'] },
  { id: 'drill.suggested', label: 'Run the suggestion', contexts: ['drill'] },
  { id: 'drill.done', label: 'Mark it Done', contexts: ['drill'] },
  { id: 'drill.ask', label: 'Ask about it', contexts: ['drill'] },
  { id: 'drill.undo', label: 'Bring it back', contexts: ['drill'] },
  { id: 'drill.leave', label: 'Back to progress', contexts: ['drill'] },
  { id: 'sheet.default', label: 'Choose the highlighted button', contexts: ['sheet'] },
  { id: 'sheet.cancel', label: 'Cancel', contexts: ['sheet'] },
];

/** Turns an array or map of command entries into a lookup map by command id. */
export function toCommandMap(registry: CommandRegistry): ReadonlyMap<CommandName, CommandEntry> {
  if (registry instanceof Map) {
    return registry;
  }
  const map = new Map<CommandName, CommandEntry>();
  for (const entry of registry as readonly CommandEntry[]) {
    map.set(entry.id, entry);
  }
  return map;
}

export const CORE_COMMAND_MAP: ReadonlyMap<CommandName, CommandEntry> = toCommandMap(CORE_COMMANDS);
