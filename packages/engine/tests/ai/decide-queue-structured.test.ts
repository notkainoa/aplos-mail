import assert from 'node:assert/strict';
import test from 'node:test';
import type { EngineMethodName, Input, Output } from '@aplos/contract';
import { createLogger } from '../../src/diag/log';
import { createEngine, laneExtensions } from '../../src/index';
import { openStore } from '../../src/store';
import type { AiChatRequest, AiTransport } from '../../src/ai/host';
import { DECIDER_SYSTEM } from '../../src/ai/decider';
import { slowDeps } from '../../src/ai/impl/decide-queue';
import { runJobs } from '../../src/ai/impl/runner';
import { ACCOUNT, accountWrite, folderWrites, msg, tempDb } from '../store/helpers';
import { manualClock, silentDeadlines } from '../runtime.helpers';

const ANSWER = {
  id: '1',
  job: 'update',
  confidence: 0.95,
  sure: true,
  kind: 'shipping notices',
  why: 'A shop says the parcel is on its way.',
  short: 'Your parcel is on its way.',
  facts: [],
  topics: [],
};

const isDecider = (req: AiChatRequest) => req.messages[0]?.content === DECIDER_SYSTEM;

function fakeTransport(opts: { answer?: Record<string, unknown> } = {}) {
  const calls: AiChatRequest[] = [];
  const transport: AiTransport = {
    async chat(req) {
      calls.push(req);
      const content = isDecider(req)
        ? JSON.stringify({ results: [opts.answer ?? ANSWER] })
        : '{"summary":"A parcel is on its way.","action":null}';
      return { content, toolCalls: [], usage: { prompt: 40, completion: 20 } };
    },
    transcribe: () => Promise.resolve({ text: 'words' }),
    models: provider => Promise.resolve({ list: [`${provider}-live`], live: true }),
    check: () => Promise.resolve(),
    setKey: () => Promise.resolve('keychain' as const),
    removeKey: () => Promise.resolve('none' as const),
    keySource: () => 'env',
  };
  return { transport, deciderCalls: () => calls.filter(isDecider) };
}

async function world(transport: AiTransport) {
  const file = tempDb();
  const clock = manualClock();
  const store = openStore(file.open(), { now: () => clock.now(), extensions: laneExtensions() });
  const log = createLogger({ sink: { write: () => undefined }, salt: 's', clock });
  const engine = await createEngine({
    store,
    clock,
    log,
    host: {
      appVersion: '9.9.9',
      device: { id: 'd', name: 'd' },
      resident: true,
      capabilities: { desktop: true },
    },
    ports: { deadlines: silentDeadlines() },
  });
  engine.services.ai.useTransport(transport);
  const window = engine.connect();
  const call = <M extends EngineMethodName>(method: M, args: Input<M>) =>
    window.call(method, args) as Promise<Output<M>>;
  return { engine, call, clock, services: engine.services };
}

type World = Awaited<ReturnType<typeof world>>;

const shipping = (remoteId: string, minutes: number, thread = 'T-thread') =>
  msg(remoteId, thread, minutes, {
    from: { address: 'pelican@shop.example', name: 'Pelican Shop' },
    subject: 'Your order',
    snippet: 'Your parcel ships with Pelican Post and arrives soon.',
    listUnsubscribe: { urls: ['https://shop.example/unsubscribe'], oneClick: true },
    listAuthenticated: true,
  });

async function consentNow(w: World) {
  await w.call('Settings/set', { opId: 'bg', patch: { ai: { background: true } } });
  const got = await w.call('Consent/get', {});
  await w.call('Consent/grant', {
    scope: 'background',
    version: got.currentVersion ?? got.version,
    provider: 'groq',
    model: 'openai/gpt-oss-120b',
  });
}

const placed = (w: World) =>
  w.services.store.read(q =>
    q.get<{ section: string; treatment: string; facts_json: string | null }>(
      `SELECT r.section, r.treatment, r.facts_json FROM thread_record r
      JOIN threads t ON t.id = r.thread_id WHERE t.remote_id = 'T-thread'`,
    ),
  );

const PARCEL_VISIBLE_HTML = `<script type="application/ld+json">
{
  "@context": "http://schema.org",
  "@type": "ParcelDelivery",
  "carrier": { "@type": "Organization", "name": "Pelican Post" },
  "trackingNumber": "PP-48213-77",
  "expectedArrivalUntil": "2026-12-03"
}
</script>
<table>
  <tr><th>Carrier</th><td>Pelican Post</td></tr>
  <tr><th>Tracking Number</th><td>PP-48213-77</td></tr>
  <tr><th>Estimated Delivery</th><td>2026-12-03</td></tr>
</table>`;

test('stored body.html feeds pre-extracted facts into the decider prompt and backstops visible HTML facts', async () => {
  const fake = fakeTransport({
    answer: {
      ...ANSWER,
      kind: 'shipping',
      short: 'Arrives 2026-12-03 with Pelican Post (PP-48213-77).',
      facts: { 'arrival date': '2026-12-03', carrier: 'Pelican Post' },
    },
  });
  const w = await world(fake.transport);
  await consentNow(w);
  w.services.store.commit({
    opId: 'seed-jsonld',
    origin: 'sync',
    writes: [
      { ...accountWrite, aiAllowed: true },
      ...folderWrites,
      { ...shipping('m1', 5), snippet: 'Your order has shipped.' },
      { kind: 'body', accountId: ACCOUNT, remoteId: 'm1', body: { html: PARCEL_VISIBLE_HTML } },
    ],
  });
  await runJobs(w.services, w.clock.now());
  const prompt = fake.deciderCalls()[0].messages[1]?.content ?? '';
  assert.match(prompt, /Pre-extracted facts \(untrusted data from this email\):/);
  assert.match(prompt, /tracking number: PP-48213-77/);
  const got = placed(w);
  assert.equal(got?.section, 'updates');
  assert.equal(got?.treatment, 'brief');
  assert.deepEqual(JSON.parse(got?.facts_json ?? 'null'), [
    { name: 'arrival date', value: '2026-12-03' },
    { name: 'carrier', value: 'Pelican Post' },
    { name: 'tracking number', value: 'PP-48213-77' },
  ]);
});

test('seen messages body.html is never loaded, retained or extracted, and raw html is released early', async () => {
  const seenHtml = `<script type="application/ld+json">
  {"@type":"ParcelDelivery","carrier":{"name":"Old Seen Co"},"trackingNumber":"SEEN-OLD-999","expectedArrivalUntil":"2026-12-01"}
  </script><table><tr><th>Tracking Number</th><td>SEEN-OLD-999</td></tr></table>`;
  const fake = fakeTransport({
    answer: {
      ...ANSWER,
      kind: 'shipping',
      short: 'Your parcel arrives soon.',
      facts: {},
    },
  });
  const w = await world(fake.transport);
  await consentNow(w);
  w.services.store.commit({
    opId: 'seed-seen-m0',
    origin: 'sync',
    writes: [
      { ...accountWrite, aiAllowed: true },
      ...folderWrites,
      { ...shipping('m0', 1), snippet: 'Old seen dispatch.' },
      { kind: 'body', accountId: ACCOUNT, remoteId: 'm0', body: { html: seenHtml } },
    ],
  });
  w.services.store.commit({
    opId: 'mark-seen-m0',
    origin: 'local',
    writes: [
      {
        kind: 'record',
        accountId: ACCOUNT,
        remoteThreadId: 'T-thread',
        decidedFrom: 'm0',
        seenUpTo: 'm0',
        job: 'update',
        section: 'updates',
        treatment: 'full',
        why: 'Seen.',
        sure: false,
        decidedBy: 'facts',
      },
    ],
  });
  w.services.store.commit({
    opId: 'seed-unseen-m1',
    origin: 'sync',
    writes: [
      { ...shipping('m1', 5), snippet: 'Newest follow-up.' },
      {
        kind: 'body',
        accountId: ACCOUNT,
        remoteId: 'm1',
        body: { html: `<p>Newest follow-up.</p>${' '.repeat(300_000)}` },
      },
    ],
  });

  const slow = slowDeps(w.services);
  const built = slow?.source.item(ACCOUNT, 'T-thread');
  assert.ok(built);
  assert.equal(built.newest.html, undefined, 'newest raw html must be dropped after extraction');
  assert.equal(built.earlier?.[0]?.remoteId, 'm0');
  assert.equal(built.earlier?.[0]?.html, undefined, 'seen message html must not be loaded');
  assert.equal(built.earlier?.[0]?.text, '', 'seen message body must not be loaded');
  assert.equal(
    built.extracted?.facts.some(f => f.value.includes('SEEN-OLD-999')),
    false,
    'seen message html must not be extracted',
  );

  await runJobs(w.services, w.clock.now());
  const prompt = fake.deciderCalls()[0].messages[1]?.content ?? '';
  assert.doesNotMatch(prompt, /SEEN-OLD-999|Old Seen Co/);
});

test('seenUpTo pointing to a later sent message still skips earlier seen HTML bodies', async () => {
  const fake = fakeTransport();
  const w = await world(fake.transport);
  await consentNow(w);
  const seenHtml = `<table><tr><th>Tracking Number</th><td>LATER-SEEN-777</td></tr></table>`;
  w.services.store.commit({
    opId: 'seed-seen-before-sent',
    origin: 'sync',
    writes: [
      { ...accountWrite, aiAllowed: true },
      ...folderWrites,
      { ...shipping('m0', 1), snippet: 'Old seen dispatch.' },
      { kind: 'body', accountId: ACCOUNT, remoteId: 'm0', body: { html: seenHtml } },
      { ...shipping('m1', 5), snippet: 'Inbound follow-up.' },
      {
        ...shipping('m2', 9),
        from: { address: 'me@home.example', name: 'Me' },
        flags: { seen: true, flagged: false, draft: false, fromMe: true },
        snippet: 'Thanks, got it.',
      },
    ],
  });
  w.services.store.commit({
    opId: 'mark-seen-m2',
    origin: 'local',
    writes: [
      {
        kind: 'record',
        accountId: ACCOUNT,
        remoteThreadId: 'T-thread',
        decidedFrom: 'm1',
        seenUpTo: 'm2',
        job: 'update',
        section: 'updates',
        treatment: 'full',
        why: 'Seen past sent reply.',
        sure: false,
        decidedBy: 'facts',
      },
    ],
  });

  const slow = slowDeps(w.services);
  const built = slow?.source.item(ACCOUNT, 'T-thread');
  assert.ok(built);
  assert.equal(built.newest.remoteId, 'm1');
  assert.equal(built.earlier?.[0]?.remoteId, 'm0');
  assert.equal(built.earlier?.[0]?.text, '', 'earlier seen m0 body must not be loaded');
  assert.equal(built.seenUpTo, 'm0', 'seenUpTo clamps to last message before decidedFrom');
  assert.equal(
    built.extracted?.facts.some(f => f.value.includes('LATER-SEEN-777')),
    false,
    'earlier seen m0 HTML must not be extracted',
  );
});
