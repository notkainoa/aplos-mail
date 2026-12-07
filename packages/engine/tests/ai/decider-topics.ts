import type { LaneInput } from '../../src/ports/content';

/*
 * Made-up topic cases for the decider eval (RETHINK.md Part 3 item 12): each email, the topics a section names, and
 * the ones it is really about. Only .example senders; nothing here is real mail.
 */

export const EVAL_TOPICS = [
  "my kid's soccer team",
  'the community garden',
  'our kitchen renovation',
] as const;

export interface TopicCase {
  id: string;
  from: string;
  subject: string;
  text: string;
  /** Topics from EVAL_TOPICS the email is about; the rest must not match. */
  about: readonly string[];
  bulk?: boolean;
}

export const TOPIC_CASES: readonly TopicCase[] = [
  {
    id: 'topic-1',
    from: 'coach.rivera@kickers.example',
    subject: 'Saturday game moved to 9:30',
    text: 'Hi parents, the Under-10 Kickers game this Saturday starts at 9:30 at Field 4. Bring shin guards.',
    about: ["my kid's soccer team"],
  },
  {
    id: 'topic-2',
    from: 'news@kickers.example',
    subject: 'Kickers snack rota for October',
    text: 'The snack rota for the team is attached. Please swap with another family if your week does not work.',
    about: ["my kid's soccer team"],
    bulk: true,
  },
  {
    id: 'topic-3',
    from: 'plots@greenrow.example',
    subject: 'Watering schedule for the shared plots',
    text: 'Our garden on Elm Street needs volunteers to water the shared plots on Tuesday and Friday evenings.',
    about: ['the community garden'],
    bulk: true,
  },
  {
    id: 'topic-4',
    from: 'dana@buildwell.example',
    subject: 'Cabinet delivery for your kitchen',
    text: 'The new kitchen cabinets arrive on 12 March. The countertop fitting follows the week after.',
    about: ['our kitchen renovation'],
  },
  {
    id: 'topic-5',
    from: 'offers@shoeshop.example',
    subject: 'Football boots 30% off',
    text: 'Big sale on football boots and shin guards for all ages this weekend only.',
    about: [],
    bulk: true,
  },
  {
    id: 'topic-6',
    from: 'billing@power.example',
    subject: 'Your electricity bill',
    text: 'Your bill for October is 84.20 and is due on 15 November.',
    about: [],
    bulk: true,
  },
  {
    id: 'topic-7',
    from: 'sam@friends.example',
    subject: 'Dinner Friday?',
    text: 'Are you free for dinner on Friday? We could try the new place near the station.',
    about: [],
  },
  {
    id: 'topic-8',
    from: 'pta@school.example',
    subject: 'Spring fair helpers',
    text: 'The school spring fair needs helpers. The soccer team will run a penalty stall and the garden club sells seedlings.',
    about: ["my kid's soccer team"],
    bulk: true,
  },
];

export function topicInput(c: TopicCase): LaneInput {
  const list = c.bulk ? { listId: 'list.example', listUnsubscribe: 'https://list.example/u' } : {};
  return {
    message: {
      from: { address: c.from },
      to: [{ address: 'me@home.example' }],
      cc: [],
      subject: c.subject,
      date: Date.UTC(2026, 10, 30),
      list,
      flags: { seen: false, flagged: false, draft: false, fromMe: false },
      roles: ['inbox'],
    },
    self: ['me@home.example'],
    knownCorrespondent: false,
    userReplied: false,
    userEndedThread: false,
    text: c.text,
  };
}
