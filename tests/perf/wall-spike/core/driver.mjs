// Drives one version of the panel with real input events and collects its numbers per phase.
import { ask } from './core.mjs';

const KEY_GAP_MS = 30;
const E_GAP_MS = 200;
const SETTLE_MS = 400;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function pressAll(target, keys, gap) {
  for (const key of keys) {
    target.press(key);
    await sleep(gap);
  }
}

async function phase(core, name, act) {
  await ask(core, 'begin', 'begun', { phase: name });
  await act();
  await sleep(SETTLE_MS);
  const { report } = await ask(core, 'end', 'report');
  return report;
}

function snapshot(core) {
  return ask(core, 'snapshot', 'snapshot').then(reply => reply.snapshot);
}

async function checkRefusal(core, target, clickRetry) {
  const before = await snapshot(core);
  core.refuseNext = 1;
  target.press('e');
  await sleep(SETTLE_MS);
  const refused = await snapshot(core);
  await clickRetry();
  await sleep(SETTLE_MS);
  const retried = await snapshot(core);
  const back =
    refused.rowCount === before.rowCount &&
    refused.focusedId === before.focusedId &&
    refused.errorIds.includes(before.focusedId) &&
    refused.retryShown === 1;
  const gone = retried.rowCount === before.rowCount - 1 && retried.errorIds.length === 0;
  return { pass: back && gone, before, refused, retried };
}

// Esc, Cmd+K and Ctrl+K must reach the core and never the panel. A plain J sent the same way
// afterwards must reach the panel, which shows the keys really were aimed at it.
async function checkCoreKeys(core, keys) {
  core.caught.length = 0;
  const report = await phase(core, 'core-keys', async () => {
    for (const [name, modifiers] of [['escape'], ['k', ['meta']], ['k', ['control']], ['j']]) {
      keys.press(name, modifiers);
      await sleep(KEY_GAP_MS * 3);
    }
  });
  const caught = [...core.caught];
  const aimedAtPanel = report.handled.next === 1;
  const pass = caught.length === 3 && report.coreKeysSeen === 0 && aimedAtPanel;
  return { pass, how: keys.how, caught, panelSaw: report.coreKeysSeen, aimedAtPanel };
}

const repeat = (key, count) => Array.from({ length: count }, () => key);

export async function drive(core, target, clickRetry, coreKeys) {
  await phase(core, 'warmup', () =>
    pressAll(target, [...repeat('j', 20), ...repeat('k', 20)], KEY_GAP_MS),
  );
  const jk = await phase(core, 'jk200', () =>
    pressAll(target, [...repeat('j', 120), ...repeat('k', 80)], KEY_GAP_MS),
  );
  const e10 = await phase(core, 'e10', () => pressAll(target, repeat('e', 10), E_GAP_MS));
  const refusal = await checkRefusal(core, target, clickRetry);
  const coreKeysResult = await coreKeys.prepare().then(() => checkCoreKeys(core, coreKeys));
  return { jk, e10, refusal, coreKeys: coreKeysResult };
}
