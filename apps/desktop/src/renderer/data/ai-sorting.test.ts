import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { aiSortingStatus, isAiSortingActive } from './ai-sorting';
import type { AiProvider, Consent, Settings } from './contract-shapes';
import { topPlaces } from '../shell/nav';
import { sectionLabel } from '../screens/home/panel/homeSections';
import { createHomeStore, receivePage, setSectionLabels } from '../screens/home/panel/homeStore';
import { buildLayout } from '../screens/home/panel/homeLayout';
import { homeAiNoticeCopy, sortingBackfillCopy } from '../screens/home/HomeAiNotice';
import { createHomeFeed, type HomeFeedPage } from '../screens/home/live/homeFeed';

const baseSettings = (over?: Partial<Settings['ai']>): Pick<Settings, 'ai'> => ({
  ai: {
    features: {
      ask: { provider: 'groq', model: 'openai/gpt-oss-120b' },
      summaries: { provider: 'groq', model: 'openai/gpt-oss-120b' },
      sorting: { provider: 'groq', model: 'openai/gpt-oss-20b' },
      drafts: { provider: 'groq', model: 'openai/gpt-oss-120b' },
      plans: { provider: 'groq', model: 'openai/gpt-oss-120b' },
      voice: { provider: 'groq', model: 'whisper-large-v3-turbo' },
    },
    providers: {},
    agent: 'aplos',
    background: true,
    dailyCap: { enabled: true, tokens: 150_000 },
    ...over,
  },
});

const baseConsent = (over?: Partial<Consent>): Consent => ({
  scope: 'background',
  granted: true,
  version: 1,
  currentVersion: 1,
  needsReconsent: false,
  provider: 'groq',
  model: 'openai/gpt-oss-120b',
  ...over,
});

const groqProvider = (over?: Partial<AiProvider>): AiProvider => ({
  id: 'groq',
  label: 'Groq',
  group: 'hosted',
  status: 'ready',
  keySource: 'env',
  envVar: 'GROQ_API_KEY',
  keyOptional: false,
  trainsOnInputs: false,
  sttCapable: true,
  local: false,
  ...over,
});

describe('aiSortingStatus and Inbox naming', () => {
  test('loading until settings, consent and providers arrive; active when consented and keyed', () => {
    const loading = aiSortingStatus(undefined, undefined, undefined);
    assert.deepEqual(loading, { state: 'loading' });
    assert.equal(isAiSortingActive(loading), true);

    const waitingProviders = aiSortingStatus(baseSettings(), baseConsent(), undefined);
    assert.deepEqual(waitingProviders, { state: 'loading' });
    assert.equal(isAiSortingActive(waitingProviders), true);
    assert.equal(homeAiNoticeCopy(waitingProviders), null);

    const active = aiSortingStatus(baseSettings(), baseConsent(), [groqProvider()]);
    assert.deepEqual(active, { state: 'active' });
    assert.equal(isAiSortingActive(active), true);
    assert.equal(homeAiNoticeCopy(active), null);
  });

  test('explicitly disabled background AI is quiet and uses Inbox naming', () => {
    const off = aiSortingStatus(baseSettings({ background: false }), baseConsent(), [
      groqProvider(),
    ]);
    assert.deepEqual(off, { state: 'off' });
    assert.equal(isAiSortingActive(off), false);
    assert.equal(homeAiNoticeCopy(off), null);
    assert.equal(topPlaces(false).find(p => p.id === 'home')?.label, 'Inbox');
    assert.equal(topPlaces(true).find(p => p.id === 'home')?.label, 'Home');
    assert.equal(sectionLabel('needsYou', { needsYou: 'Inbox' }), 'Inbox');
    assert.equal(sectionLabel('needsYou'), 'Needs you');
    assert.equal(sectionLabel('toString', { needsYou: 'Inbox' }), 'To string');
  });

  test('setSectionLabels bumps store version and updates Home layout headers', () => {
    const store = createHomeStore();
    receivePage(
      store,
      'needsYou',
      [
        {
          conversationId: 'c1',
          accountId: 'a1',
          decidedFrom: 'm1',
          job: 'ask',
          section: 'needsYou',
          treatment: 'full',
          why: 'Plain facts.',
          sure: false,
          decidedBy: 'facts',
          decidedAt: 1,
          headers: {
            from: { address: 'a@test.example' },
            subject: 'Hi',
            date: 1,
            unread: true,
            messageCount: 1,
          },
        },
      ],
      true,
    );
    const metrics = {
      row: 40,
      header: 32,
      briefShort: 20,
      fact: 18,
      briefEnd: 8,
      notice: 36,
      letter: 180,
      letterFit: 140,
    };
    const vBefore = store.version;
    assert.equal(buildLayout(store, metrics).items[0]?.kind, 'header');
    setSectionLabels(store, { needsYou: 'Inbox' });
    assert.ok(store.version > vBefore, 'setSectionLabels increments store.version');
    const header = buildLayout(store, metrics).items[0];
    assert.equal(header?.kind === 'header' ? header.label : '', 'Inbox');
  });

  test('missing consent, reconsent, missing key and training provider surface clear notices', () => {
    const noConsent = aiSortingStatus(baseSettings(), baseConsent({ granted: false }), [
      groqProvider(),
    ]);
    assert.deepEqual(noConsent, { state: 'needsConsent' });
    assert.equal(isAiSortingActive(noConsent), false);
    assert.match(homeAiNoticeCopy(noConsent)?.text ?? '', /allow background AI/);

    const reconsent = aiSortingStatus(baseSettings(), baseConsent({ needsReconsent: true }), [
      groqProvider(),
    ]);
    assert.deepEqual(reconsent, { state: 'needsReconsent' });
    assert.match(homeAiNoticeCopy(reconsent)?.text ?? '', /review your updated AI provider/);

    const missingKey = aiSortingStatus(baseSettings(), baseConsent(), [
      groqProvider({ keySource: 'none', status: 'missingKey' }),
    ]);
    assert.deepEqual(missingKey, { state: 'needsKey', provider: 'groq', label: 'Groq' });
    assert.match(homeAiNoticeCopy(missingKey)?.text ?? '', /Groq API key/);

    const trains = aiSortingStatus(baseSettings(), baseConsent(), [
      groqProvider({ trainsOnInputs: true }),
    ]);
    assert.deepEqual(trains, { state: 'providerTrains', provider: 'groq', label: 'Groq' });
    assert.match(homeAiNoticeCopy(trains)?.text ?? '', /paused for Groq/);
  });

  test('HomeFeed hides unsorted facts records while sorting backfill runs and reveals them once sorted', async () => {
    const unsorted = {
      conversationId: 'c1',
      accountId: 'a1',
      decidedFrom: 'm1',
      job: 'ask' as const,
      section: 'needsYou',
      treatment: 'full' as const,
      why: 'Plain facts.',
      sure: false,
      decidedBy: 'facts' as const,
      decidedAt: 1,
      headers: {
        from: { address: 'a@test.example' },
        subject: 'Unsorted',
        date: 2,
        unread: true,
        messageCount: 1,
      },
    };
    const sorted = {
      ...unsorted,
      conversationId: 'c2',
      sure: true,
      decidedBy: 'decisions' as const,
      model: 'openai/gpt-oss-20b',
      headers: { ...unsorted.headers, subject: 'Sorted', date: 1 },
    };
    let page: HomeFeedPage = { order: ['needsYou'], records: [unsorted, sorted] };
    const feed = createHomeFeed(
      {
        home: async () => page,
        get: async id => page.records.find(r => r.conversationId === id),
        correct: async () => ({ ok: true }),
      },
      0,
    );
    const changes: unknown[] = [];
    feed.onChange(c => changes.push(...c));

    feed.setHideUnsorted(true);
    const initial = await feed.readSection('needsYou', undefined, 50);
    assert.deepEqual(
      initial.records.map(r => r.conversationId),
      ['c2'],
    );
    assert.deepEqual(feed.stats(), { total: 2, visible: 1, unsorted: 1 });
    assert.equal(
      sortingBackfillCopy(1, true),
      'Sorting 1 email… Unsorted mail is hidden until it finishes.',
    );
    assert.equal(sortingBackfillCopy(3, true, true), 'Sorting paused — 3 emails waiting to retry.');

    feed.setHideUnsorted(false);
    assert.deepEqual(feed.stats(), { total: 2, visible: 2, unsorted: 1 });
    assert.equal(changes.length, 1);

    feed.setHideUnsorted(true);
    page = {
      order: ['needsYou'],
      records: [
        { ...unsorted, decidedBy: 'decisions', sure: true, model: 'openai/gpt-oss-20b' },
        sorted,
      ],
    };
    feed.changed({ conversationIds: ['c1'], accountIds: [] });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(feed.stats(), { total: 2, visible: 2, unsorted: 0 });
    const after = await feed.readSection('needsYou', undefined, 50);
    assert.deepEqual(
      after.records.map(r => r.conversationId),
      ['c1', 'c2'],
    );

    // Excluded accounts (aiAllowed === false) are never hidden or counted as unsorted.
    const excluded = { ...unsorted, conversationId: 'c3', accountId: 'a-excluded' };
    page = { order: ['needsYou'], records: [unsorted, excluded] };
    feed.setHideUnsorted(true, new Set(['a1']));
    feed.changed({ conversationIds: [], accountIds: ['a1'] });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(feed.stats(), { total: 2, visible: 1, unsorted: 1 });
    const scoped = await feed.readSection('needsYou', undefined, 50);
    assert.deepEqual(
      scoped.records.map(r => r.conversationId),
      ['c3'],
    );
  });
});
