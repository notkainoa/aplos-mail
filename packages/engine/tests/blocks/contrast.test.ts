import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  CONTRAST_MINIMUMS,
  CONTRAST_PAIRS,
  checkThemeContrast,
  contrastRatio,
  parseHexRgba,
} from '../../src/blocks/check/contrast';
import type { ThemeBlock } from '../../src/blocks/types';

test('default Paper light and night colours pass every contrast pair', () => {
  const empty: ThemeBlock = { light: {}, night: {} };
  const result = checkThemeContrast(empty);
  assert.equal(result.ok, true, result.reasons.join('\n'));
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.reasons, []);
});

test('contrast pair list covers both text (4.5:1) and non-text (3:1) pairs from tokens.json', () => {
  const textPairs = CONTRAST_PAIRS.filter(p => p.kind === 'text');
  const nontextPairs = CONTRAST_PAIRS.filter(p => p.kind === 'nontext');
  assert.ok(textPairs.length > 0);
  assert.ok(nontextPairs.length > 0);
  assert.equal(CONTRAST_MINIMUMS.text, 4.5);
  assert.equal(CONTRAST_MINIMUMS.nontext, 3);

  const tokensPath = join(
    import.meta.dirname,
    '../../../../apps/desktop/src/renderer/ui/tokens.json',
  );
  const tokens = JSON.parse(readFileSync(tokensPath, 'utf8')) as {
    $extensions: {
      aplos: {
        contrastPairs: {
          fg: string;
          bg: string | { mix: string; percent: number | string };
          over?: string;
          kind: 'text' | 'nontext';
          modes?: string[];
          exception?: unknown;
        }[];
      };
    };
  };

  const toCss = (ref: string) => `--${ref.slice('{color.'.length, -1)}`;
  const colorPairs = tokens.$extensions.aplos.contrastPairs.filter(p => {
    if (p.exception) {
      return false;
    }
    if (p.modes && !p.modes.includes('light') && !p.modes.includes('dark')) {
      return false;
    }
    const bgRef = typeof p.bg === 'string' ? p.bg : p.bg.mix;
    return p.fg.startsWith('{color.') && bgRef.startsWith('{color.');
  });

  for (const expected of colorPairs) {
    const fg = toCss(expected.fg);
    const bg = toCss(typeof expected.bg === 'string' ? expected.bg : expected.bg.mix);
    const over = expected.over ? toCss(expected.over) : undefined;
    const found = CONTRAST_PAIRS.some(
      p => p.fg === fg && p.bg === bg && p.over === over && p.kind === expected.kind,
    );
    assert.ok(found, `missing contrast pair from tokens.json: ${fg} on ${bg} (${expected.kind})`);
  }
});

test('low-contrast light text fails with a plain reason naming mode, tokens and ratio', () => {
  const theme: ThemeBlock = {
    light: { '--ink': '#cccccc', '--canvas': '#ffffff' },
    night: {},
  };
  const result = checkThemeContrast(theme);
  assert.equal(result.ok, false);
  const failure = result.failures.find(
    f => f.mode === 'light' && f.fg === '--ink' && f.bg === '--canvas',
  );
  assert.ok(failure);
  assert.equal(failure.kind, 'text');
  assert.equal(failure.minimum, 4.5);
  assert.ok(failure.ratio < 4.5);
  assert.match(
    failure.reason,
    /^Light: --ink on --canvas has \d+\.\d{2}:1 contrast \(needs at least 4\.5:1 for text/,
  );
});

test('low-contrast night text fails in night only, including 70% dark swipe underlays', () => {
  const theme: ThemeBlock = {
    light: {},
    night: { '--fill-ink': '#777777', '--accent': '#88aee0' },
  };
  const result = checkThemeContrast(theme);
  assert.equal(result.ok, false);
  assert.ok(result.failures.every(f => f.mode === 'night'));
  const swipeFailure = result.failures.find(
    f => f.mode === 'night' && f.fg === '--fill-ink' && f.bg === '--accent' && f.over === '--paper',
  );
  assert.ok(swipeFailure);
  assert.match(swipeFailure.reason, /^Night: --fill-ink on --accent over --paper/);
});

test('non-text pairs require 3:1 (not 4.5:1)', () => {
  // #949494 on #ffffff is ~3.03:1 (passes 3:1 for --faint, even though below 4.5:1)
  const passing: ThemeBlock = {
    light: { '--faint': '#949494' },
    night: {},
  };
  assert.equal(checkThemeContrast(passing).ok, true);

  // #b5b5b5 on #ffffff is ~2.06:1 (fails 3:1 for --faint)
  const failing: ThemeBlock = {
    light: { '--faint': '#b5b5b5' },
    night: {},
  };
  const result = checkThemeContrast(failing);
  assert.equal(result.ok, false);
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0].kind, 'nontext');
  assert.equal(result.failures[0].minimum, 3);
  assert.match(result.failures[0].reason, /needs at least 3:1 for non-text/);
});

test('translucent hex values composite over their underlying surface', () => {
  // #00000033 is black at 20% alpha over #ffffff -> #cccccc -> ~1.6:1 (fails 3:1 for --control-edge)
  const weakEdge: ThemeBlock = {
    light: { '--control-edge': '#00000033' },
    night: {},
  };
  const result = checkThemeContrast(weakEdge);
  assert.equal(result.ok, false);
  assert.ok(result.failures.some(f => f.fg === '--control-edge' && f.bg === '--canvas'));

  // #00000099 is black at 60% alpha over #ffffff -> #666666 -> ~5.74:1 (passes 3:1)
  const strongEdge: ThemeBlock = {
    light: { '--control-edge': '#00000099' },
    night: {},
  };
  assert.equal(checkThemeContrast(strongEdge).ok, true);
});

test('parseHexRgba parses 3, 4, 6 and 8 digit hex colours and contrastRatio matches WCAG', () => {
  assert.deepEqual(parseHexRgba('#fff'), [1, 1, 1, 1]);
  assert.deepEqual(parseHexRgba('#0000'), [0, 0, 0, 0]);
  assert.deepEqual(parseHexRgba('#000000'), [0, 0, 0, 1]);
  assert.deepEqual(parseHexRgba('#ff000080')[3], 128 / 255);
  assert.equal(Math.round(contrastRatio([0, 0, 0], [1, 1, 1])), 21);
});

test('a valid custom theme with high contrast passes in both light and night', () => {
  const custom: ThemeBlock = {
    light: {
      '--canvas': '#fcfcfb',
      '--paper': '#ffffff',
      '--ink': '#141517',
      '--accent': '#114b8a',
      '--accent-ink': '#ffffff',
    },
    night: {
      '--canvas': '#151618',
      '--paper': '#202226',
      '--ink': '#f2f2f3',
      '--accent': '#90b8e8',
      '--accent-ink': '#08111a',
    },
  };
  const result = checkThemeContrast(custom);
  assert.equal(result.ok, true, result.reasons.join('\n'));
});
