/**
 * The default reader, drawn inside its panel (DESIGN.md §7.5; RETHINK.md Part 1 items 6 and 7). One conversation from
 * the record: who and when, the short version in the serif with its brief facts, the actions, and on request (I) why
 * it is here with the two corrections, its section and how it is shown. The email itself is the core's, drawn in its
 * safe frame under this column after `open`; nothing here ever holds its body.
 */
import type { PanelRecord } from '@aplos/contract/panels/protocol';
import { KitButton } from './KitPart';
import {
  SECTION_NAMES,
  TREATMENT_NAMES,
  sectionStep,
  shortStands,
  suggestion,
  type ReaderState,
  type Treatment,
} from './readerPanelModel';

export interface ReaderPanelProps {
  readonly state: ReaderState;
  /** Runs a reader command (`mail.done`, `reader.showAsLine`, …) as its key would. */
  readonly onCommand: (command: string) => void;
}

const WHEN = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

const DECIDED_BY: Readonly<Record<string, string>> = {
  you: 'You put it here.',
  facts: 'Sorted by what Aplos knows about the sender.',
  kind: 'You put one of this kind here.',
  decisions: 'Sorted like the ones you sorted before.',
  thinking: 'Aplos read it and sorted it.',
};

const LEFT: Readonly<Record<NonNullable<ReaderState['left']>, string>> = {
  done: 'Marked done.',
  later: 'Moved to Later.',
  trash: 'Moved to Trash.',
};

const TREATMENT_COMMAND: Readonly<Record<Treatment, string>> = {
  line: 'reader.showAsLine',
  brief: 'reader.showAsBrief',
  full: 'reader.showInFull',
  hidden: 'reader.dontShow',
};

function senderOf(record: PanelRecord): string {
  const from = record.headers.from;
  return from.name ?? from.address ?? 'Unknown sender';
}

function Head({ record }: { record: PanelRecord }) {
  const count = record.headers.messageCount;
  return (
    <header className="aplos-reader-panel__head">
      <p className="aplos-reader-panel__from" data-unread={record.headers.unread}>
        {senderOf(record)}
        <time dateTime={new Date(record.headers.date).toISOString()}>
          {WHEN.format(record.headers.date)}
        </time>
      </p>
      <p className="aplos-reader-panel__subject">
        {record.headers.subject}
        {count > 1 ? <span> · {count} messages</span> : null}
      </p>
    </header>
  );
}

function Short({ record }: { record: PanelRecord }) {
  if (!shortStands(record)) return null;
  const facts = record.treatment === 'brief' ? (record.facts ?? []) : [];
  return (
    <section className="aplos-reader-panel__short" aria-label="Short version">
      <p className="aplos-reader-panel__summary">{record.short}</p>
      {facts.length > 0 ? (
        <dl className="aplos-reader-panel__facts">
          {facts.map(fact => (
            <div key={fact.name}>
              <dt>{fact.name}</dt>
              <dd>{fact.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </section>
  );
}

function Actions({ state, onCommand }: ReaderPanelProps) {
  const record = state.record as PanelRecord;
  const reply = suggestion(record) === 'reply';
  return (
    <div className="aplos-reader-panel__actions">
      <KitButton
        label={reply ? 'Reply' : 'Done'}
        variant="primary"
        keyHint={{ keys: ['Space'], label: reply ? 'Reply' : 'Done' }}
        onPress={() => onCommand(reply ? 'mail.reply' : 'mail.done')}
      />
      <KitButton label="Later" variant="plain" onPress={() => onCommand('mail.later')} />
      {reply ? (
        <KitButton label="Done" variant="plain" onPress={() => onCommand('mail.done')} />
      ) : null}
      {state.mailOpen ? null : (
        <KitButton
          label="See full email"
          variant="quiet"
          keyHint={{ keys: ['o'] }}
          onPress={() => onCommand('reader.seeFull')}
        />
      )}
      <KitButton
        label={state.whyOpen ? 'Hide why' : 'Why it’s here'}
        variant="quiet"
        keyHint={{ keys: ['i'] }}
        onPress={() => onCommand('mail.why')}
      />
    </div>
  );
}

function SectionMoves({
  record,
  onCommand,
}: {
  record: PanelRecord;
  onCommand: (c: string) => void;
}) {
  const up = sectionStep(record.section, 'up');
  const down = sectionStep(record.section, 'down');
  return (
    <div className="aplos-reader-panel__choices" role="group" aria-label="Move to another section">
      <span>In {SECTION_NAMES[record.section] ?? record.section}</span>
      {up ? (
        <KitButton
          label={`Move up to ${SECTION_NAMES[up]}`}
          variant="quiet"
          keyHint={{ keys: ['alt+ArrowUp'] }}
          onPress={() => onCommand('mail.laneUp')}
        />
      ) : null}
      {down ? (
        <KitButton
          label={`Move down to ${SECTION_NAMES[down]}`}
          variant="quiet"
          keyHint={{ keys: ['alt+ArrowDown'] }}
          onPress={() => onCommand('mail.laneDown')}
        />
      ) : null}
    </div>
  );
}

function ShownAs({ record, onCommand }: { record: PanelRecord; onCommand: (c: string) => void }) {
  const choices = Object.keys(TREATMENT_NAMES) as Treatment[];
  return (
    <div className="aplos-reader-panel__choices" role="group" aria-label="How it’s shown">
      <span>Shown as</span>
      {choices.map(treatment => (
        <KitButton
          key={treatment}
          label={TREATMENT_NAMES[treatment]}
          variant={treatment === record.treatment ? 'plain' : 'quiet'}
          disabled={treatment === record.treatment}
          onPress={() => onCommand(TREATMENT_COMMAND[treatment])}
        />
      ))}
    </div>
  );
}

function Why({ record, onCommand }: { record: PanelRecord; onCommand: (c: string) => void }) {
  return (
    <section className="aplos-reader-panel__why" aria-label="Why it’s here">
      <p className="aplos-reader-panel__reason">{record.why}</p>
      <p className="aplos-reader-panel__by">
        {DECIDED_BY[record.decidedBy] ?? DECIDED_BY.thinking}
        {record.sure ? null : ' Not sure about this one.'}
      </p>
      <SectionMoves record={record} onCommand={onCommand} />
      <ShownAs record={record} onCommand={onCommand} />
    </section>
  );
}

function Refusal({ state, onCommand }: ReaderPanelProps) {
  if (!state.refusal) return null;
  return (
    <p className="aplos-reader-panel__refusal" role="alert">
      {state.refusal.reason}
      <KitButton label="Retry" variant="plain" onPress={() => onCommand('reader.retry')} />
    </p>
  );
}

export function ReaderPanel({ state, onCommand }: ReaderPanelProps) {
  const record = state.record;
  if (!record) {
    return (
      <article className="aplos-reader-panel" aria-busy={!state.unreadable}>
        {state.unreadable ? <p className="aplos-reader-panel__by">{state.unreadable}</p> : null}
      </article>
    );
  }
  return (
    <article className="aplos-reader-panel" data-left={state.left ?? undefined}>
      <Head record={record} />
      <Short record={record} />
      {state.left ? (
        <p className="aplos-reader-panel__by" role="status">
          {LEFT[state.left]}
        </p>
      ) : (
        <Actions state={state} onCommand={onCommand} />
      )}
      <Refusal state={state} onCommand={onCommand} />
      {state.whyOpen ? <Why record={record} onCommand={onCommand} /> : null}
    </article>
  );
}
