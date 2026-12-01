/**
 * `JSON.parse` keeps only the last of two equal names in one object, so `{ "e": "mail.done", "e": "mail.reply" }`
 * would lose a binding without a word. This finds the first such name in text that is already valid JSON.
 */

interface Frame {
  names: Set<string> | undefined;
}

/** The end index (exclusive) of the JSON string that starts at `start`. */
function stringEnd(text: string, start: number): number {
  let i = start + 1;
  while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
  return i + 1;
}

function nextSolid(text: string, from: number): string | undefined {
  const rest = /\S/.exec(text.slice(from));
  return rest?.[0];
}

/** The first name written twice in one object, or undefined. */
export function duplicateName(text: string): string | undefined {
  const stack: Frame[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '{') stack.push({ names: new Set() });
    else if (c === '[') stack.push({ names: undefined });
    else if (c === '}' || c === ']') stack.pop();
    else if (c === '"') {
      const end = stringEnd(text, i);
      const names = stack.at(-1)?.names;
      if (names && nextSolid(text, end) === ':') {
        const name = JSON.parse(text.slice(i, end)) as string;
        if (names.has(name)) return name;
        names.add(name);
      }
      i = end - 1;
    }
  }
  return undefined;
}
