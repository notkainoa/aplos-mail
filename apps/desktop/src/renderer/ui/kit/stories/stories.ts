// The Paper kit's story page: every part in every state, light and night, on the fake host (fakeHost.ts) until the
// panel host lands. Open /apps/desktop/src/renderer/ui/kit/stories/index.html?piece=<piece>&theme=<light|night>.
import type {
  Density,
  ListProps,
  PaperKit,
  RowProps,
  ThemeScheme,
} from '@aplos/contract/panels/kit';
import { PAPER_COLOR_TOKENS } from '@aplos/contract/panels/kit';
import { chordsFor, createPaperKit, themeTokensFrom } from '../panel';
import { FAKE_KEYS, chordOf, fakeCore, fakeThemeMessage } from './fakeHost';
import './stories.css';

const PIECES = ['row', 'list', 'button', 'keyHint', 'theme'] as const;
type Piece = (typeof PIECES)[number];

interface Person {
  readonly id: string;
  readonly who: string;
  readonly about: string;
  readonly gist: string;
  readonly when: string;
  readonly unread: boolean;
}

const PEOPLE: readonly Person[] = [
  {
    id: 'p1',
    who: 'Ada Park',
    about: 'Thursday’s walk',
    gist: 'Meet at the north gate at nine',
    when: '9:41 AM',
    unread: true,
  },
  {
    id: 'p2',
    who: 'Lumen Bank',
    about: 'Your statement is ready',
    gist: 'November, account ending 0142',
    when: '8:02 AM',
    unread: true,
  },
  {
    id: 'p3',
    who: 'Rafe Ortiz',
    about: 'Re: the cabin',
    gist: 'Keys are under the blue pot',
    when: 'Yesterday',
    unread: false,
  },
  {
    id: 'p4',
    who: 'Mina Sato',
    about: 'Draft for review',
    gist: 'Second pass on the intro, shorter now',
    when: 'Yesterday',
    unread: false,
  },
  {
    id: 'p5',
    who: 'Field Notes',
    about: 'Issue 41',
    gist: 'Moss, lichens and a slow river',
    when: 'Mon',
    unread: false,
  },
  {
    id: 'p6',
    who: 'Theo Grant',
    about: 'Lunch?',
    gist: 'The noodle place on 4th, around one',
    when: 'Mon',
    unread: true,
  },
  {
    id: 'p7',
    who: 'Harbor Gym',
    about: 'Class moved',
    gist: 'Saturday yoga is at ten this week',
    when: 'Sun',
    unread: false,
  },
  {
    id: 'p8',
    who: 'Iris Bell',
    about: 'Photos',
    gist: 'From the lake, the good ones',
    when: 'Sat',
    unread: false,
  },
];

function toRow(person: Person): RowProps {
  return {
    id: `row-${person.id}`,
    primary: person.who,
    secondary: person.about,
    muted: person.gist,
    meta: person.when,
    unread: person.unread,
  };
}

function el(tag: string, className: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function state(parent: HTMLElement, name: string, ...children: HTMLElement[]): HTMLElement {
  const box = el('section', 'story__state');
  box.setAttribute('data-state-name', name);
  box.appendChild(el('h2', 'story__state-name', name));
  box.append(...children);
  parent.appendChild(box);
  return box;
}

function line(...children: HTMLElement[]): HTMLElement {
  const box = el('div', 'story__line');
  box.append(...children);
  return box;
}

function rowBox(label: string, ...rows: HTMLElement[]): HTMLElement {
  const box = el('div', 'story__rows');
  box.setAttribute('role', 'listbox');
  box.setAttribute('aria-label', label);
  box.append(...rows);
  return box;
}

function rowStories(kit: PaperKit, root: HTMLElement): void {
  const [ada, bank, rafe] = PEOPLE as [Person, Person, Person];
  state(root, 'Read', rowBox('Read', kit.row({ ...toRow(rafe), onOpen() {} }).element));
  state(root, 'Unread', rowBox('Unread', kit.row({ ...toRow(ada), onOpen() {} }).element));
  state(root, 'Focused', rowBox('Focused', kit.row({ ...toRow(bank), focused: true }).element));
  const refused = kit.row({
    ...toRow(ada),
    id: 'row-refused',
    error: { reason: 'Couldn’t mark done.', onRetry() {} },
  });
  state(root, 'Refused, with Retry', rowBox('Refused', refused.element));
  const plain = kit.row({ id: 'row-plain', primary: 'Rafe Ortiz', meta: 'Mon' });
  state(root, 'Primary and meta only', rowBox('Primary only', plain.element));
}

function framedList<T>(kit: PaperKit, props: ListProps<T>): HTMLElement {
  const frame = el('div', 'story__frame');
  frame.appendChild(kit.list(props).element);
  return frame;
}

/** The live state: keys land in the panel first, the change shows at once, the fake core confirms or refuses. */
function liveList(kit: PaperKit, root: HTMLElement): void {
  let items = [...PEOPLE];
  let focus = 0;
  const errors = new Map<string, string>();
  const core = fakeCore(new Set(['p2']), 400);
  const rowOf = (person: Person): RowProps => {
    const reason = errors.get(person.id);
    return {
      ...toRow(person),
      error: reason ? { reason, onRetry: () => done(person, items.indexOf(person)) } : undefined,
    };
  };
  const list = kit.list({
    items,
    key: person => person.id,
    row: rowOf,
    density: 'comfortable',
    focusIndex: focus,
    label: 'Today',
    onFocusChange: index => (focus = index),
  });
  const redraw = () => list.update({ items, focusIndex: focus });
  const done = (person: Person, at: number) => {
    errors.delete(person.id);
    items = items.filter(other => other !== person);
    focus = Math.min(at, items.length - 1);
    redraw();
    void core.propose(person.id).then(verdict => {
      if (verdict.ok) return;
      items = [...items.slice(0, at), person, ...items.slice(at)];
      errors.set(person.id, verdict.reason);
      focus = at;
      redraw();
    });
  };
  const commands: Record<string, () => void> = {
    next: () => (focus = Math.min(items.length - 1, focus + 1)),
    previous: () => (focus = Math.max(0, focus - 1)),
    done: () => {
      const person = items[focus];
      if (person) done(person, focus);
    },
  };
  document.addEventListener('keydown', event => {
    const chord = chordOf(event);
    const binding = FAKE_KEYS.find(key => key.chord === chord && key.context === 'list');
    const run = binding && commands[binding.command];
    if (!run) return;
    event.preventDefault();
    run();
    if (binding.command !== 'done') redraw();
  });
  const frame = el('div', 'story__frame');
  frame.appendChild(list.element);
  const hints = line(
    kit.keyHint({ keys: chordsFor(FAKE_KEYS, 'next'), label: 'Next' }).element,
    kit.keyHint({ keys: chordsFor(FAKE_KEYS, 'done'), label: 'Done' }).element,
  );
  state(root, 'Live: J, K and E on the fake core (refuses Lumen Bank once)', hints, frame);
}

function listStories(kit: PaperKit, root: HTMLElement): void {
  liveList(kit, root);
  const densities: Density[] = ['roomy', 'compact'];
  for (const density of densities) {
    state(
      root,
      `Density: ${density}`,
      framedList(kit, {
        items: PEOPLE.slice(0, 5),
        key: (person: Person) => person.id,
        row: (person: Person) => ({ ...toRow(person), id: `${density}-${person.id}` }),
        density,
        focusIndex: 2,
        label: 'Earlier',
      }),
    );
  }
  const many = Array.from({ length: 10000 }, (_, index) => ({
    ...PEOPLE[index % PEOPLE.length]!,
    id: `m${index}`,
  }));
  state(
    root,
    'Virtualised: 10,000 rows',
    framedList(kit, {
      items: many,
      key: (person: Person) => person.id,
      row: (person: Person) => ({ ...toRow(person), id: `many-${person.id}` }),
      density: 'comfortable',
      focusIndex: 0,
      label: 'Everything',
    }),
  );
  state(
    root,
    'Empty: the label stays, showing 0',
    framedList(kit, {
      items: [] as Person[],
      key: (person: Person) => person.id,
      row: toRow,
      density: 'comfortable',
      focusIndex: 0,
      label: 'Today',
    }),
  );
}

function buttonStories(kit: PaperKit, root: HTMLElement): void {
  const noop = () => {};
  state(
    root,
    'Primary, with its keys',
    line(
      kit.button({
        label: 'Send',
        variant: 'primary',
        keyHint: { keys: ['cmd+Enter'] },
        onPress: noop,
      }).element,
    ),
  );
  state(
    root,
    'Plain and quiet',
    line(
      kit.button({ label: 'Reply', keyHint: { keys: ['r'] }, onPress: noop }).element,
      kit.button({ label: 'Later', variant: 'quiet', keyHint: { keys: ['h'] }, onPress: noop })
        .element,
    ),
  );
  state(
    root,
    'Disabled',
    line(
      kit.button({
        label: 'Send',
        variant: 'primary',
        keyHint: { keys: ['cmd+Enter'] },
        disabled: true,
        onPress: noop,
      }).element,
      kit.button({ label: 'Reply', disabled: true, onPress: noop }).element,
    ),
  );
  const tipped = kit.button({ label: 'Mark done', keyHint: { keys: ['e'] }, onPress: noop });
  tipped.element.setAttribute('data-story-tooltip', 'true');
  state(root, 'Plain, focused: keys in the tooltip', line(tipped.element));
}

function keyHintStories(kit: PaperKit, root: HTMLElement): void {
  state(root, 'One key', line(kit.keyHint({ keys: ['e'] }).element));
  state(
    root,
    'With modifiers',
    line(
      kit.keyHint({ keys: ['shift+r'] }).element,
      kit.keyHint({ keys: ['alt+ArrowDown'] }).element,
      kit.keyHint({ keys: ['cmd+Enter'] }).element,
    ),
  );
  state(
    root,
    'Two chords, with a label',
    line(kit.keyHint({ keys: chordsFor(FAKE_KEYS, 'next'), label: 'Next' }).element),
  );
}

function themeStories(root: HTMLElement): void {
  const grid = el('div', 'story__swatches');
  for (const token of PAPER_COLOR_TOKENS) {
    const swatch = el('div', 'story__swatch');
    const chip = el('span', 'story__chip');
    chip.style.setProperty('--chip', `var(${token})`);
    swatch.append(chip, el('span', 'story__swatch-name', token));
    grid.appendChild(swatch);
  }
  state(root, 'Every token the theme message sets, applied by applyTheme', grid);
}

function pieceOf(value: string | null): Piece {
  return PIECES.find(piece => piece === value) ?? 'row';
}

function mount(): void {
  const params = new URLSearchParams(location.search);
  const piece = pieceOf(params.get('piece'));
  const scheme: ThemeScheme = params.get('theme') === 'night' ? 'night' : 'light';
  const kit = createPaperKit(document);
  kit.applyTheme(themeTokensFrom(fakeThemeMessage(document, scheme)));
  const root = document.getElementById('root') as HTMLElement;
  const story = el('div', 'story');
  story.append(
    el('h1', 'story__title', `Paper kit: ${piece}`),
    el(
      'p',
      'story__note',
      `${scheme === 'night' ? 'Night' : 'Light'}. Fake host: the core side is simulated until the panel host lands.`,
    ),
  );
  root.appendChild(story);
  if (piece === 'row') rowStories(kit, story);
  if (piece === 'list') listStories(kit, story);
  if (piece === 'button') buttonStories(kit, story);
  if (piece === 'keyHint') keyHintStories(kit, story);
  if (piece === 'theme') themeStories(story);
  document.documentElement.setAttribute('data-ready', 'true');
}

mount();
