/**
 * Tests for Track S8 (Check my work + Block preview on open).
 * Covers the panel manifest, core <-> panel protocol round-trip, synchronous optimistic keydown state,
 * refusal rollback + Retry with stable OpId, Block preview Keep/Undo/Add/Cancel/two-speed copy/invalid state,
 * real PaperKit (#630) integration, and SSR rendering of every state.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PanelManifest } from '@aplos/contract/panels/manifest';
import { PANEL_PROTOCOL_VERSION } from '@aplos/contract/panels/protocol';
import {
  PAPER_COLOR_TOKENS,
  type PaperColorToken,
  type ThemeTokens,
} from '@aplos/contract/panels/kit';
import { createPaperKit } from '../../ui/kit';
import { fakeDocument, find } from '../../ui/kit/fakeDom.test';
import { CHECK_PANEL_MANIFEST } from './manifest';
import {
  checkKindLabel,
  describeBlockOrigin,
  describeBlockPreview,
  describePreviewSpeed,
  formatConversationCount,
  suggestedCorrectionFor,
} from './ports';
import { correctionToPanelAction, createCheckProtocolClient } from './protocolAdapter';
import {
  applyOptimisticCorrection,
  applyRecordChanges,
  confirmCheckOp,
  correctionForIntent,
  createCheckState,
  focusedItem,
  interpretCheckKey,
  moveFocus,
  refuseCheckOp,
  retryRefusedRow,
} from './checkModel';
import {
  confirmKeepBlock,
  createBlockPreviewState,
  interpretPreviewKey,
  markBlockUndone,
  refuseKeepBlock,
  startKeepBlock,
} from './blockPreviewModel';
import {
  createFakeBlockPreviewPort,
  createFakeCheckPort,
  createFakePanelHost,
  createSampleBlockPreviews,
  createSampleCheckItems,
} from './fakeHost';
import { CheckPanel } from './CheckPanel';
import { BlockPreviewCard } from './BlockPreviewCard';

test('CHECK_PANEL_MANIFEST parses against PanelManifest with record-only depth and no irreversible actions', () => {
  const parsed = PanelManifest.parse(CHECK_PANEL_MANIFEST);
  assert.equal(parsed.name, 'check');
  assert.equal(parsed.mail, 'all');
  assert.equal(parsed.depth, 'record');
  assert.deepEqual(parsed.irreversible, []);
  assert.ok(parsed.commands.length >= 6);
});

test('protocol adapter handshakes hello/init, reads sections, proposes corrections, retries with same OpId, opens and forwards keys', async () => {
  const items = createSampleCheckItems();
  const host = createFakePanelHost({
    everythingElse: items.map(i => i.record),
  });

  let initReceived = false;
  const confirmed: string[] = [];
  const refused: Array<{ id: string; reason: string }> = [];
  const pushedChanges: number[] = [];

  const client = createCheckProtocolClient(host.transport, {
    onInit(init) {
      initReceived = true;
      assert.equal(init.grant.depth, 'record');
      assert.equal(init.density, 'comfortable');
    },
    onConfirmed(opId) {
      confirmed.push(opId);
    },
    onRefused(opId, reason) {
      refused.push({ id: opId, reason });
    },
    onChanged(changes) {
      pushedChanges.push(changes.length);
    },
  });

  client.start();
  assert.equal(initReceived, true);

  const records = await client.readSection('everythingElse', 10);
  assert.equal(records.length, items.length);

  await assert.rejects(() => client.readSection('missingSection', 10), /not available/);

  // First propose refuses; retry replays the exact same OpId and confirms.
  host.refuseNext("Couldn't move it to Home.");
  const action = correctionToPanelAction('conv-check-1', {
    kind: 'showOnHome',
    section: 'needsYou',
    treatment: 'full',
  });
  client.propose('op-same-1', action);
  assert.deepEqual(refused, [{ id: 'op-same-1', reason: "Couldn't move it to Home." }]);

  client.propose('op-same-1', action);
  assert.deepEqual(confirmed, ['op-same-1']);
  assert.equal(host.proposals[0]?.id, 'op-same-1');
  assert.equal(host.proposals[1]?.id, 'op-same-1');

  client.open('conv-check-2');
  assert.deepEqual(host.opened, ['conv-check-2']);

  client.forwardKey('c');
  assert.deepEqual(host.forwardedKeys, ['c']);

  host.pushToPanel({
    v: PANEL_PROTOCOL_VERSION,
    type: 'changed',
    changes: [{ change: 'removed', conversationId: 'conv-check-1', section: 'everythingElse' }],
  });
  assert.deepEqual(pushedChanges, [1]);

  client.dispose();
});

test('Check my work model: synchronous focus movement, optimistic correction, refusal rollback and Retry', () => {
  const items = createSampleCheckItems();
  let state = createCheckState(items);
  assert.equal(state.focusIndex, 0);
  assert.equal(focusedItem(state)?.record.conversationId, 'conv-check-1');

  // Move down and up, clamped at edges.
  state = moveFocus(state, 1);
  assert.equal(state.focusIndex, 1);
  state = moveFocus(state, -5);
  assert.equal(state.focusIndex, 0);

  // Suggested correction differs for hidden vs shortened items.
  assert.equal(suggestedCorrectionFor(items[0]!).kind, 'showOnHome');
  assert.equal(suggestedCorrectionFor(items[1]!).kind, 'showFull');
  assert.equal(checkKindLabel(items[0]!), 'Hidden · Everything else');
  assert.equal(checkKindLabel(items[1]!), 'Shortened · Brief');

  // Optimistic correction removes row synchronously and keeps focus on the next row.
  const opt = applyOptimisticCorrection(state, 0, suggestedCorrectionFor(items[0]!), 'chk-1');
  state = opt.state;
  assert.equal(state.items.length, items.length - 1);
  assert.equal(state.focusIndex, 0);
  assert.equal(focusedItem(state)?.record.conversationId, 'conv-check-2');
  assert.match(state.announcement, /Show on Home/);

  // Core refusal restores the row to index 0 with inline error.
  state = refuseCheckOp(state, 'chk-1', "Couldn't move it to Home.");
  assert.equal(state.items.length, items.length);
  assert.equal(state.items[0]?.record.conversationId, 'conv-check-1');
  assert.equal(state.errors.get('conv-check-1')?.reason, "Couldn't move it to Home.");

  // Retry reuses exact same opId ('chk-1') and removes optimistically again.
  const retry = retryRefusedRow(state, 'conv-check-1');
  assert.equal(retry.op?.opId, 'chk-1');
  state = confirmCheckOp(retry.state, 'chk-1');
  assert.equal(state.pending.size, 0);
  assert.equal(state.errors.size, 0);
  assert.equal(state.items.length, items.length - 1);

  // Live core change removes an item decided by `you`.
  const target = items[1]!.record;
  state = applyRecordChanges(state, [
    { change: 'moved', record: { ...target, decidedBy: 'you' }, from: 'updates' },
  ]);
  assert.equal(
    state.items.some(i => i.record.conversationId === target.conversationId),
    false,
  );
});

test('Check my work keyboard interpreter is IME-safe, respects Esc/⌘K core ownership, and forwards unbound keys', () => {
  assert.equal(interpretCheckKey({ key: 'j', isComposing: true }), null);
  assert.equal(interpretCheckKey({ key: 'j', inTextInput: true }), null);
  assert.equal(interpretCheckKey({ key: 'Escape' }), null);
  assert.equal(interpretCheckKey({ key: 'k', metaKey: true }), null);
  assert.equal(interpretCheckKey({ key: 'k', ctrlKey: true }), null);

  assert.deepEqual(interpretCheckKey({ key: 'j' }), { kind: 'next' });
  assert.deepEqual(interpretCheckKey({ key: 'ArrowDown' }), { kind: 'next' });
  assert.deepEqual(interpretCheckKey({ key: 'k' }), { kind: 'prev' });
  assert.deepEqual(interpretCheckKey({ key: 'Enter' }), { kind: 'open' });
  assert.deepEqual(interpretCheckKey({ key: ' ' }), { kind: 'suggested' });
  assert.deepEqual(interpretCheckKey({ key: 'h' }), { kind: 'showOnHome' });
  assert.deepEqual(interpretCheckKey({ key: 'f' }), { kind: 'showFull' });
  assert.deepEqual(interpretCheckKey({ key: 'e' }), { kind: 'looksRight' });
  assert.deepEqual(interpretCheckKey({ key: 'c' }), { kind: 'forward', chord: 'c' });

  const hiddenItem = createSampleCheckItems()[0]!;
  assert.equal(correctionForIntent({ kind: 'suggested' }, hiddenItem)?.kind, 'showOnHome');
  assert.equal(correctionForIntent({ kind: 'looksRight' }, hiddenItem)?.kind, 'looksRight');
});

test('Block preview formatters and state machine: Keep, refusal + Retry with stable OpId, Undo, invalid block', () => {
  const previews = createSampleBlockPreviews();
  assert.equal(formatConversationCount(0), 'no conversations now');
  assert.equal(formatConversationCount(1), '1 conversation now');
  assert.equal(formatConversationCount(12), '12 conversations now');

  assert.equal(
    describeBlockPreview(previews.ruleNew!),
    'Archives mail from shop.example, 12 conversations now.',
  );
  assert.equal(describeBlockOrigin(previews.ruleNew!), 'New rule · rules/shop-archive.json');
  assert.match(describePreviewSpeed('immediate') ?? '', /fixed fields/);
  assert.match(describePreviewSpeed('batched') ?? '', /last two weeks/);
  assert.equal(describePreviewSpeed('none'), undefined);

  // Ready -> applying -> refused -> Retry reuses opId -> kept.
  let state = createBlockPreviewState(previews.ruleNew!);
  assert.equal(state.status, 'ready');
  const first = startKeepBlock(state, 'blk-1');
  assert.equal(first.opId, 'blk-1');
  state = refuseKeepBlock(first.state, "Couldn't apply this block. Nothing changed.");
  assert.equal(state.status, 'refused');

  const second = startKeepBlock(state, 'blk-2');
  assert.equal(second.opId, 'blk-1');
  state = confirmKeepBlock(second.state);
  assert.equal(state.status, 'kept');

  // Undo path.
  const undone = markBlockUndone(createBlockPreviewState(previews.sectionChanged!));
  assert.equal(undone.status, 'undone');

  // Shared block: once adding or added, markBlockUndone must not flip to canceled.
  const sharedStart = startKeepBlock(createBlockPreviewState(previews.sharedRule!), 'blk-shared-1');
  assert.equal(sharedStart.state.status, 'applying');
  assert.equal(markBlockUndone(sharedStart.state).status, 'applying');
  const sharedAdded = confirmKeepBlock(sharedStart.state);
  assert.equal(sharedAdded.status, 'kept');
  assert.equal(sharedAdded.announcement, 'Block added.');
  assert.equal(markBlockUndone(sharedAdded).status, 'kept');
  assert.equal(markBlockUndone(sharedAdded).announcement, 'Block added.');

  // Invalid block cannot be kept.
  const invalid = createBlockPreviewState(previews.invalidTheme!);
  assert.equal(invalid.status, 'invalid');
  const blocked = startKeepBlock(invalid, 'blk-3');
  assert.equal(blocked.opId, undefined);
  assert.equal(blocked.state.status, 'invalid');

  // Keyboard intents.
  assert.equal(interpretPreviewKey({ key: 'Enter' }), 'keep');
  assert.equal(interpretPreviewKey({ key: 'z' }), 'undo');
  assert.equal(interpretPreviewKey({ key: 'Escape' }), null);
  assert.equal(interpretPreviewKey({ key: 'Enter', isComposing: true }), null);
});

test('real PaperKit renders Check rows, list, buttons, key hints, and theme tokens', () => {
  const { doc, fake } = fakeDocument();
  const kit = createPaperKit(doc);

  const row = kit.row({
    id: 'r1',
    primary: 'Northwind Outfitters',
    secondary: 'Your member credit expires Friday',
    unread: true,
    focused: true,
  });
  assert.equal(row.element.id, 'r1');
  assert.equal(row.element.getAttribute('aria-selected'), 'true');
  assert.equal(row.element.getAttribute('data-cursor'), 'true');
  row.update({ focused: false });
  assert.equal(row.element.getAttribute('aria-selected'), 'false');
  assert.equal(row.element.getAttribute('data-cursor'), null);
  row.destroy();

  const items = createSampleCheckItems();
  const list = kit.list({
    items,
    key: item => item.record.conversationId,
    row: item => ({
      id: item.record.conversationId,
      primary: item.record.headers.from.name ?? item.record.headers.from.address ?? '',
      secondary: item.record.headers.subject,
      muted: item.record.why,
    }),
    focusIndex: 0,
    density: 'comfortable',
    label: 'Recently hidden or shortened mail',
  });
  const listbox = find(list.element, 'kit-list__viewport');
  assert.equal(listbox.getAttribute('role'), 'listbox');
  assert.equal(listbox.getAttribute('aria-activedescendant'), items[0]?.record.conversationId);
  list.destroy();

  const btn = kit.button({ label: 'Add', variant: 'primary', onPress: () => {} });
  assert.match(btn.element.textContent ?? '', /Add/);
  btn.update({ disabled: true });
  assert.equal((btn.element as HTMLButtonElement).disabled, true);
  btn.destroy();

  const hint = kit.keyHint({ keys: ['Space'], label: 'Show on Home' });
  assert.equal(find(hint.element, 'kit-key-hint__label').textContent, 'Show on Home');
  assert.equal(hint.element.getAttribute('aria-keyshortcuts'), 'Space');
  hint.destroy();

  const colors = {} as Record<PaperColorToken, string>;
  for (const token of PAPER_COLOR_TOKENS) {
    colors[token] = '#101010';
  }
  const theme: ThemeTokens = { scheme: 'night', colors };
  kit.applyTheme(theme);
  assert.equal(fake.documentElement.getAttribute('data-theme'), 'dark');
});

test('SSR renders CheckPanel and BlockPreviewCard across all states with accessible roles and .example/.test data only', () => {
  const items = createSampleCheckItems();
  const previews = createSampleBlockPreviews();
  const checkPort = createFakeCheckPort({ items });
  const previewPort = createFakeBlockPreviewPort(previews);

  // Every fixture email address uses .example or .test only.
  for (const item of items) {
    const addr = item.record.headers.from.address ?? '';
    assert.ok(/\.(example|test)$/.test(addr), `non-reserved domain in fixture: ${addr}`);
  }

  const checkHtml = renderToStaticMarkup(createElement(CheckPanel, { items, port: checkPort }));
  assert.match(checkHtml, /role="listbox" tabindex="0"[^>]*aria-activedescendant="chk-row-/);
  assert.match(checkHtml, /Check my work/);
  assert.match(checkHtml, /Show on Home/);
  assert.match(checkHtml, /Looks right/);
  assert.match(checkHtml, /Hidden · Everything else/);
  assert.match(checkHtml, /Shortened · Brief/);

  const emptyHtml = renderToStaticMarkup(createElement(CheckPanel, { items: [], port: checkPort }));
  assert.match(emptyHtml, /Nothing to check right now/);

  const opt = applyOptimisticCorrection(
    createCheckState(items),
    0,
    suggestedCorrectionFor(items[0]!),
    'chk-err',
  );
  const refusedState = refuseCheckOp(opt.state, 'chk-err', "Couldn't move it to Home.");
  const refusedHtml = renderToStaticMarkup(
    createElement(CheckPanel, { items, port: checkPort, initialState: refusedState }),
  );
  assert.match(refusedHtml, /role="alert"/);
  assert.match(refusedHtml, /Retry/);

  const ruleHtml = renderToStaticMarkup(
    createElement(BlockPreviewCard, { preview: previews.ruleNew!, port: previewPort }),
  );
  assert.match(ruleHtml, /Archives mail from shop\.example, 12 conversations now\./);
  assert.match(ruleHtml, /Keep/);
  assert.match(ruleHtml, /Undo/);

  const sharedRuleHtml = renderToStaticMarkup(
    createElement(BlockPreviewCard, { preview: previews.sharedRule!, port: previewPort }),
  );
  assert.match(sharedRuleHtml, /Shared rule · shop-archive\.json/);
  assert.match(sharedRuleHtml, /Archives mail from shop\.example, 12 conversations now\./);
  assert.match(sharedRuleHtml, />Add</);
  assert.match(sharedRuleHtml, />Cancel</);
  assert.doesNotMatch(sharedRuleHtml, />Keep</);
  assert.equal(previewPort.added.length, 0);

  const sharedKeysHtml = renderToStaticMarkup(
    createElement(BlockPreviewCard, { preview: previews.sharedKeys!, port: previewPort }),
  );
  assert.match(sharedKeysHtml, /Shared keys · fast-triage\.json/);
  assert.match(sharedKeysHtml, /Done: E in home/);
  assert.match(sharedKeysHtml, /Nothing is added until you press Add\./);
  assert.match(sharedKeysHtml, />Add</);
  assert.match(sharedKeysHtml, />Cancel</);

  const sectionHtml = renderToStaticMarkup(
    createElement(BlockPreviewCard, { preview: previews.sectionChanged!, port: previewPort }),
  );
  assert.match(sectionHtml, /last two weeks in batches/);

  const panelHtml = renderToStaticMarkup(
    createElement(BlockPreviewCard, { preview: previews.panelNew!, port: previewPort }),
  );
  assert.match(panelHtml, /A panel that wants: the Soccer section, record only\./);
  assert.match(panelHtml, />Add</);
  assert.match(panelHtml, />Cancel</);

  const invalidHtml = renderToStaticMarkup(
    createElement(BlockPreviewCard, { preview: previews.invalidTheme!, port: previewPort }),
  );
  assert.match(invalidHtml, /role="alert"/);
  assert.match(invalidHtml, /Dismiss/);
  assert.doesNotMatch(invalidHtml, />Keep</);
  assert.doesNotMatch(invalidHtml, />Add</);
});
