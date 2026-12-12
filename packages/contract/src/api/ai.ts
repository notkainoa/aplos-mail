import * as z from 'zod/mini';
import { area } from '../registry/define';
import {
  Address,
  bool,
  choice,
  Count,
  DurationMs,
  Empty,
  getResult,
  GetInput,
  Id,
  Ids,
  line,
  Ok,
  OpId,
  Receipt,
  text,
  TimeZone,
} from '../schemas/common';
import {
  AiFeatureStatus,
  AiJob,
  AiModel,
  AiProvider,
  AiUsage,
  Consent,
  Conversation,
  FollowupSuggestion,
  ModelRef,
} from '../schemas/ai';
import { SetupStatus } from '../schemas/session';
import { SectionName } from '../panels/manifest';
import { BlockOffer, PanelRecord, RsvpAnswer } from '../panels/protocol';

const provider = choice([
  'groq',
  'openai',
  'anthropic',
  'gemini',
  'openrouter',
  'opencode-go',
  'ollama',
  'lmstudio',
  'custom',
]);
const requestId = Id;
/** Where the provider's key now comes from; never any of its characters. */
const keySource = z.object({
  keySource: z.union([z.enum(['env', 'keychain', 'none']), z.string()]),
});

const RecordJob = choice(['ask', 'update', 'read', 'newPerson', 'record', 'other']);
const RecordTreatment = choice(['line', 'brief', 'full', 'hidden']);
/**
 * What `Record/undo` needs: the record the correction replaced (`historyId` null: the plain facts decide again), and the
 * newest history row once it landed, so an undo after a later decision is a `conflict`, not an overwrite.
 */
const RecordUndo = z.object({
  conversationId: Id,
  historyId: z.nullable(Count),
  newest: z.nullable(Count),
});

export const ai = area('ai', {
  'Ai/request': {
    summary:
      "Queue AI work for a thread ahead of the background order (today's `ai.summarize`); the result arrives as a Summary change. Without `force`, a thread with a summary is left alone. `forbidden` (`ai.accountExcluded`) for an account left out of AI.",
    kind: 'command',
    scope: 'ai',
    input: z.object({
      opId: OpId,
      kind: choice(['summary', 'classify', 'plan', 'suggestAction']),
      threadId: Id,
      force: z.optional(bool()),
    }),
    output: z.object({ job: AiJob, receipt: Receipt }),
  },
  'Ai/jobs': {
    summary: "AI jobs, e.g. which threads are being summarized (today's `ai.summarizing`).",
    kind: 'query',
    scope: 'read',
    input: z.object({
      threadIds: z.optional(Ids(500)),
      states: z.optional(
        z.array(choice(['queued', 'running', 'failed', 'dead'])).check(z.maxLength(4)),
      ),
    }),
    output: z.object({ list: z.array(AiJob) }),
  },
  'Ai/polish': {
    summary:
      "Suggest edits to a draft's text; the user's text stays until they choose. A `draftId` in an account left out of AI, or answering a thread there, is `forbidden` (`ai.accountExcluded`). Pasted text with no draft names the composing account in `accountId`, and one left out of AI is `forbidden` the same way; with neither, only the provider rule applies.",
    kind: 'command',
    scope: 'ai',
    input: z.object({
      requestId,
      html: text(1_000_000),
      instruction: z.optional(text(10_000)),
      draftId: z.optional(Id),
      /** The account the text is being written in, for pasted text with no `draftId`. */
      accountId: z.optional(Id),
    }),
    output: z.object({ html: text(1_000_000), changes: Count }),
  },
  'Ai/draft': {
    summary:
      'Write a draft or reply from an instruction, as a suggestion at the caret; a `threadId` or `draftId` in an account left out of AI (or a draft answering a thread there) is `forbidden` (`ai.accountExcluded`).',
    kind: 'command',
    scope: 'ai',
    input: z.object({
      requestId,
      instruction: text(20_000),
      threadId: z.optional(Id),
      draftId: z.optional(Id),
    }),
    output: z.object({ html: text(1_000_000), subject: z.optional(text(2_000)) }),
  },
  'Ai/transcribe': {
    summary:
      'Speech to text for dictation, from audio uploaded with `Blob/put` (25 MB at most) on the Voice provider.',
    kind: 'command',
    scope: 'ai',
    input: z.object({ requestId, blobId: Id, language: z.optional(line(20)) }),
    output: z.object({ text: text(1_000_000) }),
  },
  'Ai/cancel': {
    summary: 'Cancel an interactive AI request, or all of them when `requestId` is absent.',
    kind: 'command',
    scope: 'ai',
    input: z.object({ requestId: z.optional(Id) }),
    output: z.object({ cancelled: z.boolean() }),
  },
  'Ai/followup': {
    summary:
      'The Follow up nudge for a thread, if the background job wrote one (absent with AI off or without consent).',
    kind: 'query',
    scope: 'read',
    input: z.object({ threadId: Id }),
    output: z.object({ suggestion: z.optional(FollowupSuggestion) }),
  },
  'Ai/dismissFollowup': {
    summary: 'Dismiss a Follow up nudge.',
    kind: 'command',
    scope: 'triage',
    input: z.object({ opId: OpId, threadId: Id }),
    output: Receipt,
  },
  'Ai/providers': {
    summary: "Settings → AI's provider table: status, where each key comes from, never the key.",
    kind: 'query',
    scope: 'read',
    input: Empty,
    output: z.object({ list: z.array(AiProvider) }),
  },
  'Ai/models': {
    summary:
      "A provider's models; local servers are asked live, hosted providers fall back to the curated list offline.",
    kind: 'query',
    scope: 'read',
    input: z.object({ provider }),
    output: z.object({ list: z.array(AiModel), live: z.boolean() }),
  },
  'Ai/status': {
    summary: 'Whether each AI feature is ready, and why not.',
    kind: 'query',
    scope: 'read',
    input: Empty,
    output: z.object({ features: z.array(AiFeatureStatus) }),
  },
  'Ai/usage': {
    summary: "Today's AI use against the daily background cap.",
    kind: 'query',
    scope: 'read',
    input: Empty,
    output: AiUsage,
  },
  'Ai/setKey': {
    summary: 'Save a provider key to the Keychain-backed vault; never echoed back.',
    kind: 'command',
    scope: 'admin',
    secret: true,
    audit: true,
    input: z.object({ provider, key: line(2_000).check(z.minLength(1, 'Paste a key first.')) }),
    output: keySource,
  },
  'Ai/removeKey': {
    summary: 'Remove a saved key; refused for a key from the backend environment.',
    kind: 'command',
    scope: 'admin',
    secret: true,
    audit: true,
    input: z.object({ provider }),
    output: keySource,
  },
  'Ai/testKey': {
    summary:
      "One cheap request with the provider's current key (usually its model list). No mail is sent. `message` is Aplos's own sentence for `reasonCode`, never the provider's text (FR-33).",
    kind: 'command',
    scope: 'admin',
    input: z.object({ provider }),
    output: z.object({
      ok: z.boolean(),
      ms: z.optional(DurationMs),
      reasonCode: z.optional(line(60)),
      message: z.optional(line(500)),
    }),
  },
  'Ai/test': {
    summary:
      "One tiny request asking a model to call a tool, so a pass means Ask's tools work too. No mail is sent. A failure's message is Aplos's own sentence for its `reasonCode`, never the provider's text (FR-33).",
    kind: 'command',
    scope: 'admin',
    input: z.object({ model: ModelRef }),
    output: z.object({ ms: DurationMs, tools: z.boolean() }),
  },
  'Record/get': {
    summary:
      "One conversation's record (RETHINK.md Part 3 item 31): its job, section, treatment, short version, facts and reason. A change arrives as a `Record` state change.",
    kind: 'query',
    scope: 'read',
    input: z.object({ conversationId: Id }),
    output: z.object({ record: PanelRecord }),
  },
  'Record/home': {
    summary:
      "Home's records, in the `home` file's section order and newest first within a section, one page at a time. Pass `next` back as `after`; a `Record` state change means re-read. Optional `scope: 'all'` includes filed, Done and Later visible conversations; optional `section` and `accountId` narrow the page; `counts` reports the sidebar's Needs you and unread Everything else counts on the first page.",
    kind: 'query',
    scope: 'read',
    input: z.object({
      after: z.optional(line(500)),
      limit: z.optional(z.int().check(z.minimum(1), z.maximum(1_000))),
      scope: z.optional(choice(['home', 'all'])),
      section: z.optional(SectionName),
      accountId: z.optional(Id),
    }),
    output: z.object({
      /** Every section, in the order Home shows them. */
      order: z.array(SectionName),
      records: z.array(PanelRecord),
      /** Absent on the last page. */
      next: z.optional(line(500)),
      /** Sidebar counts computed in SQL for `accountId` (or all active accounts) on the first page. */
      counts: z.optional(
        z.object({
          needsYou: Count,
          everythingElse: Count,
        }),
      ),
    }),
  },
  'Record/correct': {
    summary:
      'Fix one conversation (item 32): its section and treatment, decided by you, in one commit. Returns the undo and the "do this for all" offers as block files; nothing is written to your blocks.',
    kind: 'command',
    scope: 'triage',
    input: z.object({
      opId: OpId,
      conversationId: Id,
      job: z.optional(RecordJob),
      section: SectionName,
      treatment: RecordTreatment,
    }),
    output: z.object({
      receipt: Receipt,
      /** Null when nothing changed (a replayed `opId`, or the record already said so). */
      undo: z.nullable(RecordUndo),
      offers: z.array(BlockOffer),
    }),
  },
  'Record/learn': {
    summary:
      'Tell Aplos what you did with one conversation (RETHINK.md Part 1 item 8): `seeFull` when you pressed "See full email", `clearedUnread` when you cleared it without reading it. Every press is counted per kind (or per sender for mail from a person). After about three, the answer carries one offer, asked once, to always show that mail in full or to shorten it; offers change only how mail is shown, never where it goes. Nothing is written to your blocks.',
    kind: 'command',
    scope: 'triage',
    input: z.object({
      opId: OpId,
      conversationId: Id,
      signal: choice(['seeFull', 'clearedUnread']),
    }),
    output: z.object({ receipt: Receipt, offers: z.array(BlockOffer) }),
  },
  'Record/undo': {
    summary: 'Undo a correction: puts back exactly the record it replaced, in one write.',
    kind: 'command',
    scope: 'triage',
    input: z.object({ opId: OpId, undo: RecordUndo }),
    output: z.object({ receipt: Receipt }),
  },
  'Record/rsvp': {
    summary:
      'Answer the calendar invitation linked to a conversation (Yes, Maybe or No); resolves the event by its local ICS UID and holds the reply through the calendar undo window like Event/rsvp.',
    kind: 'command',
    scope: 'send',
    audit: true,
    input: z.object({
      opId: OpId,
      conversationId: Id,
      answer: RsvpAnswer,
      notify: z.optional(bool()),
    }),
    output: Receipt,
  },
});

export const ask = area('ask', {
  'Ask/run': {
    summary:
      'Ask about your mail; returns at once with a run id, streams `progress` frames, and the answer lands in the Conversation. `scope.accountIds` and `context` only narrow the accounts whose "Use this account\'s mail for AI" is on; they never widen past them. A `context.draft.accountId` left out of AI is `forbidden` (`ai.accountExcluded`).',
    kind: 'command',
    scope: 'ai',
    input: z.object({
      question: text(20_000).check(z.refine(v => v.trim().length > 0, 'Write a question first.')),
      conversationId: z.optional(Id),
      scope: z.optional(
        z.object({ accountIds: z.optional(Ids(50)), searchAllMail: z.optional(bool()) }),
      ),
      /** What the user is looking at, so "summarize this" and "reply to this" need no tool call. */
      context: z.optional(
        z.object({
          view: z.optional(line(40)),
          threadId: z.optional(Id),
          eventId: z.optional(Id),
          selectedIds: z.optional(Ids(50)),
          draft: z.optional(
            z.object({
              to: z.optional(z.array(Address)),
              cc: z.optional(z.array(Address)),
              subject: z.optional(text(2_000)),
              html: z.optional(text(40_000)),
              /** The account the draft is being written in; one left out of AI makes the run `forbidden` (`ai.accountExcluded`). */
              accountId: z.optional(Id),
            }),
          ),
        }),
      ),
      timeZone: z.optional(TimeZone),
    }),
    output: z.object({ runId: Id, conversationId: Id }),
  },
  'Ask/cancel': {
    summary: 'Stop a run, keeping the partial answer.',
    kind: 'command',
    scope: 'ai',
    input: z.object({ runId: Id }),
    output: z.object({ cancelled: z.boolean() }),
  },
  'Ask/decide': {
    summary:
      'Accept or dismiss something Ask proposed (a reply, an event, a triage); accepting returns the receipt for Undo. Accepting an event with a guest other than you also needs `send`, and invites go out only then.',
    kind: 'command',
    scope: 'triage',
    audit: true,
    scopeRule: 'guests',
    input: z.object({ opId: OpId, conversationId: Id, turnId: Id, proposalId: Id, accept: bool() }),
    output: z.object({ receipt: Receipt, draftId: z.optional(Id), eventId: z.optional(Id) }),
  },
  'Ask/suggestions': {
    summary: 'Three plain suggested questions.',
    kind: 'query',
    scope: 'read',
    input: Empty,
    output: z.object({ list: z.array(line(200)) }),
  },
  'Agent/run': {
    summary:
      "Ask the sidebar agent (RETHINK Part 4 items 1 and 2) on Aplos's own agent with your key, or your own Claude Code or Codex. Returns a run id at once and streams `progress` frames with `source: 'agent'`: `step`, `text`, `wrote` (a settings block it changed, with its Undo id), `confirm` (a block write held for your yes because the run read an email; `Agent/write` applies it) and `request` (a send, forward or delete forever it asks for, which nothing performs). A missing key or CLI ends the run with one `error` frame whose `problem.message` says why.",
    kind: 'command',
    scope: 'ai',
    input: z.object({
      question: text(20_000).check(z.refine(v => v.trim().length > 0, 'Write a question first.')),
      power: choice(['aplos', 'claudeCode', 'codex']),
    }),
    output: z.object({ runId: Id }),
  },
  'Agent/stop': {
    summary: 'Stop a sidebar agent run; nothing it had not started yet runs.',
    kind: 'command',
    scope: 'ai',
    input: z.object({ runId: Id }),
    output: z.object({ stopped: z.boolean() }),
  },
  'Agent/write': {
    summary:
      'Write one settings block with the block tool, as the agent would (a Retry after a refusal). `ok: false` carries the plain reason; never a panel.',
    kind: 'command',
    scope: 'ai',
    input: z.object({
      action: choice(['create', 'edit', 'delete']),
      kind: line(20),
      name: z.optional(line(100)),
      block: z.optional(z.unknown()),
    }),
    output: z.object({
      ok: z.boolean(),
      line: z.optional(line(500)),
      undoId: z.optional(Id),
      reason: z.optional(line(500)),
    }),
  },
  'Agent/undo': {
    summary:
      'Undo one block write by the `undoId` its `wrote` frame or `Agent/write` gave. A file changed since is not overwritten: `ok: false` says so.',
    kind: 'command',
    scope: 'ai',
    input: z.object({ undoId: Id }),
    output: z.object({
      ok: z.boolean(),
      line: z.optional(line(500)),
      reason: z.optional(line(500)),
    }),
  },
  'Conversation/get': {
    summary: 'Ask conversations.',
    kind: 'query',
    scope: 'read',
    input: GetInput,
    output: getResult(Conversation),
  },
  'Conversation/destroy': {
    summary: 'Delete a conversation.',
    kind: 'command',
    scope: 'ai',
    audit: true,
    input: z.object({ opId: OpId, id: Id }),
    output: Receipt,
  },
});

export const setup = area('setup', {
  'Setup/begin': {
    summary:
      'Start a setup session (onboarding, or "Show welcome" from Settings); background AI waits for its end.',
    kind: 'command',
    scope: 'admin',
    input: z.object({ origin: choice(['onboarding', 'settings']) }),
    output: z.object({ setupId: Id }),
  },
  'Setup/end': {
    summary:
      'End setup; idempotent, called by the renderer and by main on any window close, and always queues the one-shot backfill of unsummarised threads.',
    kind: 'command',
    scope: 'admin',
    input: z.object({
      setupId: z.optional(Id),
      reason: choice(['finished', 'closed', 'skipped', 'demo']),
    }),
    output: Ok,
  },
  'Setup/retry': {
    summary:
      'First sync\'s "Try again" for one account: resume from its checkpoint; idempotent while a run is going.',
    kind: 'command',
    scope: 'admin',
    input: z.object({ accountId: Id, setupId: z.optional(Id) }),
    output: Ok,
  },
  'Setup/status': {
    summary:
      'First-sync progress per account for the loading screen; also pushed as `Setup` state changes.',
    kind: 'query',
    scope: 'read',
    input: z.object({ setupId: z.optional(Id) }),
    output: SetupStatus,
  },
});

export const demo = area('demo', {
  'Demo/load': {
    summary:
      'Add the demo accounts and their original demo mail; idempotent, never touches real accounts.',
    kind: 'command',
    scope: 'admin',
    uiOnly: true,
    input: Empty,
    output: z.object({ accountIds: z.array(Id), receipt: Receipt }),
  },
  'Demo/reset': {
    summary: 'Put the demo accounts back to their starting mail; refused while sending.',
    kind: 'command',
    scope: 'admin',
    audit: true,
    uiOnly: true,
    input: Empty,
    output: z.object({ accountIds: z.array(Id), receipt: Receipt }),
  },
  'Demo/remove': {
    summary: 'Remove the demo accounts and their mail.',
    kind: 'command',
    scope: 'admin',
    audit: true,
    uiOnly: true,
    input: Empty,
    output: Receipt,
  },
});

export const consent = area('consent', {
  'Consent/get': {
    summary:
      'The stored consent for background AI and whether a provider or scope change needs it again.',
    kind: 'query',
    scope: 'read',
    input: z.object({ scope: z.optional(choice(['background'])) }),
    output: Consent,
  },
  'Consent/grant': {
    summary:
      'Agree to background AI for the version shown, naming the provider and model on the card. Electron windows only: the owner must see the card (ARCH 8.3).',
    kind: 'command',
    scope: 'admin',
    uiOnly: true,
    audit: true,
    input: z.object({ scope: choice(['background']), version: Count, provider, model: line(200) }),
    output: Consent,
  },
  'Consent/revoke': {
    summary: 'Withdraw consent; background AI stops.',
    kind: 'command',
    scope: 'admin',
    audit: true,
    input: z.object({ scope: choice(['background']) }),
    output: Consent,
  },
});
