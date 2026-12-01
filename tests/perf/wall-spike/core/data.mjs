// Made-up conversations for the wall spike. Reserved domains only. The core keeps the bodies;
// the panel gets the record-only rows.
const NAMES = ['Ada Park', 'Ben Ortiz', 'Chloe Lin', 'Dev Rao', 'Eve Moss', 'Finn Hale'];
const DOMAINS = ['mail.example', 'shop.example', 'school.test', 'team.example'];
const SUBJECTS = [
  'Your order has shipped',
  'Can you approve the budget?',
  'Notes from Tuesday',
  'Soccer practice moved to 5pm',
  'Invoice 2041 is ready',
  'Quick question about the draft',
];

function pick(list, index) {
  return list[index % list.length];
}

function makeConversation(index) {
  const name = pick(NAMES, index);
  const domain = pick(DOMAINS, Math.floor(index / NAMES.length));
  const id = `c${String(index + 1).padStart(5, '0')}`;
  const subject = `${pick(SUBJECTS, index * 7)} (${index + 1})`;
  const day = 1 + (index % 28);
  return {
    id,
    from: `${name} <${name.split(' ')[0].toLowerCase()}@${domain}>`,
    subject,
    date: `Nov ${day}`,
    body: `Made-up body for ${id}. Only the core holds this text.`,
  };
}

export function makeConversations(count) {
  return Array.from({ length: count }, (_, index) => makeConversation(index));
}

export function toPanelRow({ id, from, subject, date }) {
  return { id, from, subject, date };
}
