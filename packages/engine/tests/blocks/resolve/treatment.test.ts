import assert from 'node:assert/strict';
import test from 'node:test';
import type { Treatment } from '../../../src/ai/record';
import { compileBlocks, treatmentFor } from '../../../src/blocks/resolve';
import type { BlockOrigin } from '../../../src/blocks/resolve';
import type { TreatmentBlock } from '../../../src/blocks/types';
import { AI_OFF, AI_ON, blocks, conv, loaded } from './fixtures';

const SHIPPING_FACTS = ['arrival date', 'carrier', 'tracking number'];

function treatment(shape: Treatment, match: TreatmentBlock['match'] = {}): TreatmentBlock {
  return shape === 'brief' ? { match, shape, facts: SHIPPING_FACTS } : { match, shape };
}

type Spec = [name: string, origin: BlockOrigin, shape: Treatment];
type Row = [label: string, specs: readonly Spec[], want: string | null];

const ROWS: Row[] = [
  ['none loaded', [], null],
  ['one', [['a', 'ours', 'line']], 'a'],
  [
    'full beats brief',
    [
      ['brief', 'ours', 'brief'],
      ['full', 'ours', 'full'],
    ],
    'full',
  ],
  [
    'brief beats line',
    [
      ['line', 'ours', 'line'],
      ['brief', 'ours', 'brief'],
    ],
    'brief',
  ],
  [
    'line beats hidden',
    [
      ['hidden', 'ours', 'hidden'],
      ['line', 'ours', 'line'],
    ],
    'line',
  ],
  [
    'full beats hidden',
    [
      ['hidden', 'ours', 'hidden'],
      ['full', 'ours', 'full'],
    ],
    'full',
  ],
  [
    'yours beats ours, even less visible',
    [
      ['ourFull', 'ours', 'full'],
      ['myHidden', 'yours', 'hidden'],
    ],
    'myHidden',
  ],
  [
    'among yours the more visible wins',
    [
      ['myLine', 'yours', 'line'],
      ['myBrief', 'yours', 'brief'],
      ['ourFull', 'ours', 'full'],
    ],
    'myBrief',
  ],
  [
    'a tie goes to the first by name',
    [
      ['b', 'ours', 'line'],
      ['a', 'ours', 'line'],
    ],
    'a',
  ],
];

for (const [label, specs, want] of ROWS) {
  test(`treatment: ${label}`, () => {
    const treatments = specs.map(([name, origin, shape]) => loaded(name, treatment(shape), origin));
    const compiled = compileBlocks(blocks({ treatments }));
    assert.equal(treatmentFor(compiled, conv(), AI_ON)?.name ?? null, want);
  });
}

test('treatment: only matching treatments take part', () => {
  const treatments = [
    loaded('mine', treatment('hidden', { sender: 'other.test' }), 'yours'),
    loaded('shipping', treatment('brief', { kind: 'shipping' })),
    loaded('flights', treatment('full', { kind: 'flights' })),
  ];
  const compiled = compileBlocks(blocks({ treatments }));
  assert.deepEqual(treatmentFor(compiled, conv({ mailKind: 'shipping' }), AI_ON), {
    name: 'shipping',
    origin: 'ours',
    shape: 'brief',
    facts: SHIPPING_FACTS,
  });
});

test('treatment: a topic treatment counts only once the record holds the topic, never with AI off', () => {
  const treatments = [
    loaded('soccer', treatment('full', { topic: 'soccer' }), 'yours'),
    loaded('line', treatment('line')),
  ];
  const compiled = compileBlocks(blocks({ treatments }));
  assert.equal(treatmentFor(compiled, conv(), AI_ON)?.name, 'line');
  assert.equal(
    treatmentFor(compiled, conv({ topics: [{ topic: 'soccer', sure: true }] }), AI_ON)?.name,
    'soccer',
  );
  const checked = conv({ topics: [{ topic: 'soccer', sure: true }] });
  assert.equal(treatmentFor(compiled, checked, AI_OFF)?.name, 'line');
});

test('treatment: with AI off mail is never hidden for a topic, even with fixed fields', () => {
  const treatments = [
    loaded('hideSoccer', treatment('hidden', { topic: 'soccer', job: 'update' })),
  ];
  const compiled = compileBlocks(blocks({ treatments }));
  const c = conv({ topics: [{ topic: 'soccer', sure: true }] });
  assert.equal(treatmentFor(compiled, c, AI_ON)?.shape, 'hidden');
  assert.equal(treatmentFor(compiled, c, AI_OFF), null);
});
