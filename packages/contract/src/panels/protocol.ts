import * as z from 'zod/mini';
import {
  Address,
  bool,
  choice,
  Count,
  EpochMs,
  Id,
  line,
  LocalDate,
  OpId,
  openEnum,
  text,
} from '../schemas/common';
import { Attendee, EventTime } from '../schemas/calendar';
import { DueSource } from '../schemas/mail';
import { PAPER_COLOR_TOKENS } from './kit';
import {
  HELD_ACTIONS,
  HeldAction,
  IrreversibleAction,
  PanelDepth,
  PanelMail,
  PanelName,
  SectionName,
} from './manifest';

/**
 * The messages between the core and a panel, over the wall (RETHINK.md Part 3 items 13, 14, 19 and 30): a sandboxed
 * frame on its own origin, one MessagePort each way. A key lands in the panel first; the panel changes its own copy at
 * once and proposes the change, and the core confirms it or refuses it with a plain reason, and the panel puts the row
 * back with Retry (DESIGN.md §5 rules 1 and 11). The core catches Esc and ⌘K before any panel sees them. Email bodies
 * render only in the core's safe frame: a panel asks the core to open a conversation and never gets its HTML.
 *
 * Every message carries `v`; a core refuses a version it does not speak. Panel-to-core messages are inputs (closed
 * enums, unknown fields dropped); core-to-panel messages are outputs (open enums, so a newer core can add a value).
 */

export const PANEL_PROTOCOL_VERSION = 1;
const v = z.literal(PANEL_PROTOCOL_VERSION);
/** A panel-made request id; the reply carries it back. */
const Req = line(100).check(z.minLength(1));
/** An opaque place in a section's list; pass it back for the next page. */
const Cursor = line(500);

/** One fact a brief names, with its value copied exactly (item 16). */
export const PanelRecordFact = z.object({ name: line(100), value: text(1_000) });
export const PanelTopicMatch = z.object({ topic: line(200), sure: z.boolean() });

/** One verified primary action the decider picked for a conversation (Reply, Done, safe link CTA, attachment, or calendar). */
export const PanelRecordAction = z.object({
  kind: openEnum(['reply', 'nudge', 'done', 'link', 'attachment', 'calendar']),
  label: line(60),
  url: z.optional(text(2_000)),
});
export type PanelRecordAction = z.infer<typeof PanelRecordAction>;

/** An answer to an invitation, in the words Home's buttons use. */
export const RsvpAnswer = choice(['yes', 'maybe', 'no']);
export type RsvpAnswer = z.infer<typeof RsvpAnswer>;

/** When a conversation is due and where that date came from (DESIGN.md §7.2). */
export const PanelRecordDue = z.object({ date: LocalDate, source: DueSource });
export type PanelRecordDue = z.infer<typeof PanelRecordDue>;

/**
 * The invitation a conversation carries, as the reader's invitation card shows it (DESIGN.md §7.5): enough for the
 * card's words and for Yes, Maybe and No in Needs you. `answer` is yours so far; absent, you haven't answered.
 */
export const PanelInvite = z.object({
  title: text(1_000),
  start: EventTime,
  end: EventTime,
  allDay: z.boolean(),
  location: z.optional(text(2_000)),
  conference: z.optional(z.object({ url: text(2_000), label: z.optional(line(200)) })),
  organizer: z.optional(Attendee),
  attendees: z.array(Attendee).check(z.maxLength(200)),
  answer: z.optional(openEnum(['yes', 'maybe', 'no'])),
  /** False when the calendar won't take an answer (you organised it, or it was cancelled): no buttons. */
  canAnswer: z.boolean(),
});
export type PanelInvite = z.infer<typeof PanelInvite>;

const BlockText = text(10_000).check(z.minLength(1));

/**
 * "Do this for all from this sender / of this kind" (RETHINK.md Part 3 item 32, Part 1 item 8): the block file a yes
 * would write, as JSON text. A correction's and a learning offer's shape alike.
 */
export const BlockOffer = z.object({
  scope: choice(['sender', 'kind']),
  kind: choice(['section', 'treatment']),
  name: SectionName,
  block: BlockText,
});
export type BlockOffer = z.infer<typeof BlockOffer>;

/**
 * A block offer that crosses the panel wall: only treatment blocks, so a panel can offer and accept changes to how mail
 * is shown and never where it goes.
 */
export const PanelOffer = z.object({
  scope: choice(['sender', 'kind']),
  kind: z.literal('treatment'),
  name: SectionName,
  block: BlockText,
});
export type PanelOffer = z.infer<typeof PanelOffer>;

/** Where first sync stands, for "Your first mail is on its way." over an empty Home (DESIGN.md §7.2, §7.12). */
export const PanelStatus = z.object({
  state: openEnum(['ready', 'backfilling', 'paused']),
  /** The status slot's plain reason, when it has one. */
  reason: z.optional(line(300)),
});
export type PanelStatus = z.infer<typeof PanelStatus>;

/**
 * One conversation as a panel sees it with the record grant: item 31's fields plus the headers a row shows. None of it
 * is the email's text; the short version and facts are the decider's.
 */
export const PanelRecord = z.object({
  conversationId: Id,
  accountId: Id,
  /** The email it was decided from (the newest one). */
  decidedFrom: Id,
  /** The last email you saw; the short version covers only what is newer. */
  seenUpTo: z.optional(Id),
  job: openEnum(['ask', 'update', 'read', 'newPerson', 'record', 'other']),
  /** The kind of machine mail ("shipping"); absent for mail from people. */
  kind: z.optional(line(100)),
  section: SectionName,
  treatment: openEnum(['line', 'brief', 'full', 'hidden']),
  short: z.optional(text(2_000)),
  facts: z.optional(z.array(PanelRecordFact)),
  /** The verified main action for this email, when the decider picked a specific one. */
  action: z.optional(PanelRecordAction),
  /** One sentence. */
  why: text(500),
  topics: z.optional(z.array(PanelTopicMatch)),
  /** 0 to 1; absent when the plain facts decided. */
  confidence: z.optional(z.number().check(z.minimum(0), z.maximum(1))),
  sure: z.boolean(),
  decidedBy: openEnum(['you', 'facts', 'kind', 'decisions', 'thinking']),
  /** The model's name, for `decisions` and `thinking`. */
  model: z.optional(line(200)),
  decidedAt: EpochMs,
  /** When it's due (a bill, a reply someone asked for by a date); the core orders Needs you by it. */
  due: z.optional(PanelRecordDue),
  /** When it came back from Later, until you act on it. */
  back: z.optional(EpochMs),
  invite: z.optional(PanelInvite),
  headers: z.object({
    from: z.object({ name: z.optional(line(200)), address: z.optional(line(320)) }),
    subject: line(2_000),
    /** The newest email's date. */
    date: EpochMs,
    unread: z.boolean(),
    messageCount: Count,
  }),
});
export type PanelRecord = z.infer<typeof PanelRecord>;

/** One email's plain text, only with the full-text grant. */
export const PanelMessageText = z.object({
  messageId: Id,
  from: z.object({ name: z.optional(line(200)), address: z.optional(line(320)) }),
  date: EpochMs,
  text: text(1_000_000),
});

/** One binding from the keys file, resolved for this panel: the core's commands and the ones it declared. */
export const PanelBinding = z.object({ context: line(40), chord: line(40), command: line(200) });
export const PanelKeys = z.object({ bindings: z.array(PanelBinding) });
export type PanelKeys = z.infer<typeof PanelKeys>;

export const PanelTheme = z.object({
  scheme: openEnum(['light', 'night']),
  colors: z.record(z.enum(PAPER_COLOR_TOKENS), line(100)),
});
export type PanelTheme = z.infer<typeof PanelTheme>;

/** What the owner granted when the panel was added (item 14); never more than the manifest asked for. */
export const PanelGrant = z.object({
  mail: PanelMail,
  depth: PanelDepth,
  irreversible: z.array(IrreversibleAction),
  held: z.optional(z.array(HeldAction).check(z.maxLength(HELD_ACTIONS.length))),
});
export type PanelGrant = z.infer<typeof PanelGrant>;

const Conversation = { conversationId: Id };

/**
 * A change the panel proposes after applying it to its own copy. Most can be undone, so they just happen (item 8).
 * `rsvp` tells the organiser, so the core refuses it unless the grant holds it, then holds it with Undo like Undo Send.
 * `send`, `forward` and `deleteForever` cannot be undone: the core refuses them unless the grant lists them, and asks
 * you first.
 */
export const PanelAction = z.discriminatedUnion('op', [
  z.object({ op: z.literal('done'), ...Conversation }),
  /** Absent `until` is Someday. */
  z.object({ op: z.literal('later'), ...Conversation, until: z.optional(EpochMs) }),
  /** Back to Home from Done or Later. */
  z.object({ op: z.literal('home'), ...Conversation }),
  z.object({ op: z.literal('read'), ...Conversation, read: bool() }),
  z.object({
    op: z.literal('label'),
    ...Conversation,
    add: z.array(Id).check(z.maxLength(50)),
    remove: z.array(Id).check(z.maxLength(50)),
  }),
  z.object({ op: z.literal('trash'), ...Conversation }),
  /** A correction for this one conversation (item 32); the core writes it to the record as `you`. */
  z.object({
    op: z.literal('correct'),
    ...Conversation,
    section: z.optional(SectionName),
    treatment: z.optional(choice(['line', 'brief', 'full', 'hidden'])),
  }),
  /** Yes to an offer the core sent with `confirmed`: it writes that treatment block file, with history and Undo, and no other. */
  z.object({ op: z.literal('acceptOffer'), offer: PanelOffer }),
  z.object({ op: z.literal('rsvp'), ...Conversation, answer: RsvpAnswer }),
  z.object({ op: z.literal('send'), draftId: Id }),
  z.object({
    op: z.literal('forward'),
    ...Conversation,
    to: z.array(Address).check(z.minLength(1), z.maxLength(50)),
  }),
  z.object({ op: z.literal('deleteForever'), ...Conversation }),
]);
export type PanelAction = z.infer<typeof PanelAction>;

/** Panel to core. */
export const PanelToCore = z.discriminatedUnion('type', [
  /** The first message on the port; the core answers `init`. */
  z.object({ v, type: z.literal('hello'), panel: PanelName }),
  /** One page of a section's records, newest first. Refused for a section outside the grant. */
  z.object({
    v,
    type: z.literal('readSection'),
    req: Req,
    section: SectionName,
    after: z.optional(Cursor),
    limit: z.int().check(z.minimum(1), z.maximum(10_000)),
  }),
  z.object({ v, type: z.literal('readConversation'), req: Req, ...Conversation }),
  z.object({ v, type: z.literal('readKeys'), req: Req }),
  z.object({ v, type: z.literal('readTheme'), req: Req }),
  /** The conversation's plain text. Refused unless the grant is `fullText`. */
  z.object({ v, type: z.literal('readText'), req: Req, ...Conversation }),
  /** `id` is the change's own id: replaying it never applies twice, and Retry sends the same id. */
  z.object({ v, type: z.literal('propose'), id: OpId, action: PanelAction }),
  /** Show this conversation; the core renders its body in its own safe frame. */
  z.object({ v, type: z.literal('open'), ...Conversation }),
  /**
   * A key the panel has no binding for, handed on so the core's own keys (C, /, ⌃1) still work. `conversationId` is the
   * one under the panel's cursor, for the keys about it (R, F, D, B, Space); `selectedIds` is the checked selection for
   * bulk keys such as Trash.
   */
  z.object({
    v,
    type: z.literal('key'),
    chord: line(40),
    conversationId: z.optional(Id),
    selectedIds: z.optional(z.array(Id).check(z.maxLength(10_000))),
  }),
]);
export type PanelToCore = z.infer<typeof PanelToCore>;

/** A change to records the panel can see, from sync, a rule, another window or the decider. */
export const RecordChange = z.discriminatedUnion('change', [
  z.object({ change: z.literal('added'), record: PanelRecord }),
  /** Its section, treatment or any other field changed; `from` is the section it left, when it moved. */
  z.object({ change: z.literal('moved'), record: PanelRecord, from: z.optional(SectionName) }),
  /** Gone from what the panel may see (Done, trashed, or out of the granted sections). */
  z.object({ change: z.literal('removed'), ...Conversation, section: SectionName }),
]);
export type RecordChange = z.infer<typeof RecordChange>;

/** Core to panel. */
export const CoreToPanel = z.discriminatedUnion('type', [
  z.object({
    v,
    type: z.literal('init'),
    grant: PanelGrant,
    keys: PanelKeys,
    theme: PanelTheme,
    density: openEnum(['roomy', 'comfortable', 'compact']),
    /** The granted sections in home order (the `home` block's), when the core knows it; absent, the panel's own. */
    sections: z.optional(z.array(SectionName)),
    /** Optional display labels the core sets for sections (for example, `needsYou: 'Inbox'` when AI sorting is off). */
    sectionLabels: z.optional(z.record(SectionName, line(100))),
    /** Absent when the core has nothing to say: Home shows inbox zero when empty. */
    status: z.optional(PanelStatus),
  }),
  z.object({
    v,
    type: z.literal('section'),
    req: Req,
    section: SectionName,
    records: z.array(PanelRecord),
    /** Absent on the last page. */
    next: z.optional(Cursor),
  }),
  z.object({ v, type: z.literal('conversation'), req: Req, record: PanelRecord }),
  /** A reply to `readKeys`, or, with no `req`, the keys file changed. */
  z.object({ v, type: z.literal('keys'), req: z.optional(Req), keys: PanelKeys }),
  /** A reply to `readTheme`, or, with no `req`, the theme or light/night changed. */
  z.object({ v, type: z.literal('theme'), req: z.optional(Req), theme: PanelTheme }),
  z.object({
    v,
    type: z.literal('text'),
    req: Req,
    ...Conversation,
    messages: z.array(PanelMessageText),
  }),
  /** A read outside the grant, or one that failed. `reason` is a plain sentence. */
  z.object({ v, type: z.literal('readRefused'), req: Req, reason: line(300) }),
  /** `offers`: after a correction, what a yes would do for all such mail (only offers that change how mail is shown). */
  z.object({
    v,
    type: z.literal('confirmed'),
    id: OpId,
    offers: z.optional(z.array(PanelOffer).check(z.maxLength(20))),
  }),
  /** The panel puts its copy back and shows `reason` with Retry ("Couldn't mark Done."). */
  z.object({ v, type: z.literal('refused'), id: OpId, reason: line(300) }),
  z.object({ v, type: z.literal('changed'), changes: z.array(RecordChange) }),
  /** The home order changed (the owner edited the `home` block, or a section gained its first conversation). */
  z.object({ v, type: z.literal('sections'), sections: z.array(SectionName) }),
  /** Display labels for sections changed (for example, `needsYou: 'Inbox'` when AI sorting turns off/on). */
  z.object({
    v,
    type: z.literal('sectionLabels'),
    sectionLabels: z.record(SectionName, line(100)),
  }),
  /** The reader closed this conversation; a panel going one by one (S) opens the next. */
  z.object({ v, type: z.literal('readerClosed'), ...Conversation }),
  /** First sync's state changed. */
  z.object({ v, type: z.literal('status'), status: PanelStatus }),
  /** The palette ran one of the panel's declared commands (its id without the panel prefix). */
  z.object({ v, type: z.literal('command'), command: line(64) }),
  /**
   * The conversation to show: sent when the core opens the panel on one, and again on every J / K, so one frame serves
   * the whole reading. Only ever inside the grant; a panel drops one it was not granted.
   */
  z.object({ v, type: z.literal('show'), ...Conversation }),
]);
export type CoreToPanel = z.infer<typeof CoreToPanel>;
