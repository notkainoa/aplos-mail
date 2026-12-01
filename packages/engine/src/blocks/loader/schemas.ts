import home from '../schemas/home.schema.json' with { type: 'json' };
import keys from '../schemas/keys.schema.json' with { type: 'json' };
import match from '../schemas/match.schema.json' with { type: 'json' };
import rule from '../schemas/rule.schema.json' with { type: 'json' };
import section from '../schemas/section.schema.json' with { type: 'json' };
import theme from '../schemas/theme.schema.json' with { type: 'json' };
import treatment from '../schemas/treatment.schema.json' with { type: 'json' };
import type { BlockFileKind } from '../types';

export type Schema = { readonly [keyword: string]: unknown };

/** Each file kind's published schema, bundled as data so the engine reads no files to check a block. */
export const BLOCK_SCHEMAS: Readonly<Record<BlockFileKind, Schema>> = {
  home,
  keys,
  rule,
  section,
  theme,
  treatment,
};

/** Every schema by its `$id`, for `$ref`s across files (`match.schema.json`). */
export const SCHEMAS_BY_ID: ReadonlyMap<string, Schema> = new Map(
  [home, keys, match, rule, section, theme, treatment].map(s => [s.$id, s as Schema]),
);
