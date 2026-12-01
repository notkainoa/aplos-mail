// npm run perf:wall-spike [-- --packaged]: runs the wall spike under the repo's Electron, or with
// --packaged builds it as its own packaged app first (electron-builder, ad-hoc signed on macOS)
// and runs that. Prints the numbers table; the full report is in report.json next to it.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const NAME = 'Aplos Wall Spike';
const packaged = process.argv.includes('--packaged');
const outDir = process.env.SPIKE_OUT || path.join(os.tmpdir(), 'aplos-wall-spike');

function electronDir() {
  return path.dirname(require.resolve('electron/package.json'));
}

function builderConfig(output) {
  const entitlements = path.join(HERE, 'entitlements.plist');
  return {
    appId: 'me.kainoa.aplos.wallspike',
    productName: NAME,
    electronVersion: require('electron/package.json').version,
    electronDist: path.join(electronDir(), 'dist'),
    directories: { app: HERE, output },
    files: ['package.json', 'main.mjs', 'core/**', 'panel/**'],
    asar: true,
    npmRebuild: false,
    mac: {
      identity: '-',
      notarize: false,
      hardenedRuntime: true,
      entitlements,
      entitlementsInherit: entitlements,
    },
    linux: { executableName: 'aplos-wall-spike' },
  };
}

async function buildPackaged() {
  // A fresh private folder each run: nothing of the caller's is deleted, and nothing planted in a
  // shared temp folder can be picked up and run.
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'aplos-wall-spike-build-'));
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
  const builder = require('electron-builder');
  const platform = process.platform === 'darwin' ? builder.Platform.MAC : builder.Platform.LINUX;
  await builder.build({ targets: platform.createTarget('dir'), config: builderConfig(output) });
  return findBinary(output);
}

function findBinary(output) {
  const folder = fs.readdirSync(output).find(name => /^(mac|linux)/.test(name));
  if (!folder) throw new Error(`no packaged app in ${output}`);
  if (process.platform === 'darwin')
    return path.join(output, folder, `${NAME}.app`, 'Contents', 'MacOS', NAME);
  return path.join(output, folder, 'aplos-wall-spike');
}

function run(binary, args) {
  const env = { ...process.env, SPIKE_OUT: outDir };
  delete env.ELECTRON_RUN_AS_NODE;
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { env, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', code =>
      code === 0 ? resolve() : reject(new Error(`spike exited with ${code}`)),
    );
  });
}

async function main() {
  if (packaged) await run(await buildPackaged(), []);
  else await run(require('electron'), [HERE]);
}

main().catch(error => {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
});
