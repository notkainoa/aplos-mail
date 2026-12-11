/**
 * Open-at-login toggle flow: calls `System/login` first, then persists macOS's answer via `Settings/set`.
 * If the settings write fails after macOS changed, rolls macOS back to its prior state; if rollback also fails,
 * reports the mismatch honestly with a Retry action.
 */
import type { SettingsPatch } from '../../data';
import type { WriteFailure } from './ports';

export interface OpenAtLoginDeps {
  readonly prior: boolean;
  systemLogin(enabled: boolean): Promise<{ enabled: boolean }>;
  settingsSet(patch: SettingsPatch): Promise<void>;
  pushOverlay(patch: SettingsPatch): number;
  dropOverlay(id: number): void;
  clearFailure(): void;
  writeFailure(failure: WriteFailure): void;
  retry(): void;
  dismiss(): void;
}

const OP = 'change open at login';

function mismatchLine(answered: boolean): string {
  return `macOS set open at login to ${answered ? 'on' : 'off'}, but Aplos could not save it. Retry to match them.`;
}

async function tryRollback(
  systemLogin: OpenAtLoginDeps['systemLogin'],
  prior: boolean,
): Promise<boolean> {
  try {
    return (await systemLogin(prior)).enabled === prior;
  } catch {
    return false;
  }
}

export async function applyOpenAtLogin(deps: OpenAtLoginDeps, enabled: boolean): Promise<boolean> {
  let answered: boolean;
  try {
    answered = (await deps.systemLogin(enabled)).enabled;
  } catch {
    deps.writeFailure({ op: OP, retry: deps.retry, dismiss: deps.dismiss });
    return false;
  }

  const patch: SettingsPatch = { host: { openAtLogin: answered } };
  const overlayId = deps.pushOverlay(patch);
  try {
    await deps.settingsSet(patch);
    deps.clearFailure();
    return true;
  } catch {
    const rolledBack =
      answered === deps.prior ? true : await tryRollback(deps.systemLogin, deps.prior);
    deps.writeFailure({
      op: OP,
      ...(rolledBack ? {} : { line: mismatchLine(answered) }),
      retry: deps.retry,
      dismiss: deps.dismiss,
    });
    return false;
  } finally {
    deps.dropOverlay(overlayId);
  }
}
