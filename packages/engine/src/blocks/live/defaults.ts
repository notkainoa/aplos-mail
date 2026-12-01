/**
 * Our default blocks (B5, `blocks/defaults/`) bundled into the engine, as a read-only `BlockFiles`: they ship inside
 * the app, and a file of yours with the same name replaces one (RETHINK.md Part 3 item 28).
 */
import home from '../defaults/home.json' with { type: 'json' };
import keys from '../defaults/keys/default.json' with { type: 'json' };
import everythingElse from '../defaults/sections/everythingElse.json' with { type: 'json' };
import needsYou from '../defaults/sections/needsYou.json' with { type: 'json' };
import newPeople from '../defaults/sections/newPeople.json' with { type: 'json' };
import newsletters from '../defaults/sections/newsletters.json' with { type: 'json' };
import records from '../defaults/sections/records.json' with { type: 'json' };
import updates from '../defaults/sections/updates.json' with { type: 'json' };
import waitingOn from '../defaults/sections/waitingOn.json' with { type: 'json' };
import paper from '../defaults/themes/paper.json' with { type: 'json' };
import bills from '../defaults/treatments/bills.json' with { type: 'json' };
import everythingElseT from '../defaults/treatments/everythingElse.json' with { type: 'json' };
import needsYouT from '../defaults/treatments/needsYou.json' with { type: 'json' };
import newPeopleT from '../defaults/treatments/newPeople.json' with { type: 'json' };
import newslettersT from '../defaults/treatments/newsletters.json' with { type: 'json' };
import recordsT from '../defaults/treatments/records.json' with { type: 'json' };
import shipping from '../defaults/treatments/shipping.json' with { type: 'json' };
import signInCodes from '../defaults/treatments/signInCodes.json' with { type: 'json' };
import travel from '../defaults/treatments/travel.json' with { type: 'json' };
import updatesT from '../defaults/treatments/updates.json' with { type: 'json' };
import { BlockFilesError, isBlockFolder, type BlockFiles } from '../loader/files';

const FILES: Readonly<Record<string, unknown>> = {
  'home.json': home,
  'keys/default.json': keys,
  'sections/everythingElse.json': everythingElse,
  'sections/needsYou.json': needsYou,
  'sections/newPeople.json': newPeople,
  'sections/newsletters.json': newsletters,
  'sections/records.json': records,
  'sections/updates.json': updates,
  'sections/waitingOn.json': waitingOn,
  'themes/paper.json': paper,
  'treatments/bills.json': bills,
  'treatments/everythingElse.json': everythingElseT,
  'treatments/needsYou.json': needsYouT,
  'treatments/newPeople.json': newPeopleT,
  'treatments/newsletters.json': newslettersT,
  'treatments/records.json': recordsT,
  'treatments/shipping.json': shipping,
  'treatments/signInCodes.json': signInCodes,
  'treatments/travel.json': travel,
  'treatments/updates.json': updatesT,
};

/** Every bundled path, for the test that keeps this list equal to the folder. */
export const BUNDLED_DEFAULT_PATHS: readonly string[] = Object.keys(FILES);

const asText = (json: unknown) => `${JSON.stringify(json, null, 2)}\n`;

function inFolder(path: string, folder: string): boolean {
  return path.startsWith(folder) && !path.slice(folder.length).includes('/');
}

export function bundledDefaults(): BlockFiles {
  const texts = new Map(Object.entries(FILES).map(([path, json]) => [path, asText(json)]));
  const refuse = () => Promise.reject(new BlockFilesError('readOnly'));
  return {
    async list(folder) {
      if (!isBlockFolder(folder)) throw new BlockFilesError('path');
      const paths = [...texts.keys()].filter(path => inFolder(path, folder));
      return paths.map(path => path.slice(folder.length));
    },
    read: async path => texts.get(path),
    write: refuse,
    remove: refuse,
    watch: () => () => undefined,
  };
}
