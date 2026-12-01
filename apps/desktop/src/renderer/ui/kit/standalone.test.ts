import { strict as assert } from 'node:assert';
import { relative, resolve } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';

const kitDir = resolve(import.meta.dirname);
const repoRoot = resolve(kitDir, '../../../../../..');

// The kit ships as something a panel bundle imports with no core code: bundling its entry reaches only the kit
// itself, the generated design tokens and the contract's kit types, and no framework.
const ALLOWED = [
  'apps/desktop/src/renderer/ui/kit/',
  'apps/desktop/src/renderer/ui/generated/',
  'packages/contract/src/panels/kit.ts',
];

test('the panel entry bundles with nothing from the core, the engine or a framework', async () => {
  const result = await build({
    entryPoints: [resolve(kitDir, 'panel.ts')],
    bundle: true,
    write: false,
    metafile: true,
    format: 'esm',
    outdir: resolve(repoRoot, 'node_modules/.kit-standalone'),
    logLevel: 'silent',
    absWorkingDir: repoRoot,
    alias: { '@aplos/contract': resolve(repoRoot, 'packages/contract/src') },
  });
  const inputs = Object.keys(result.metafile.inputs).map(path =>
    relative(repoRoot, resolve(repoRoot, path)).replaceAll('\\', '/'),
  );
  const stray = inputs.filter(path => !ALLOWED.some(allowed => path.startsWith(allowed)));
  assert.deepEqual(stray, []);
  assert.ok(inputs.some(path => path.endsWith('kit/kit.css')));
  assert.ok(inputs.some(path => path.endsWith('generated/tokens.css')));
});
