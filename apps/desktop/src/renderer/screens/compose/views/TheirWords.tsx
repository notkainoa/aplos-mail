/**
 * The words you are answering (RETHINK.md Part 1 item 7): on the compose page a reply shows the message it replies
 * to as the person wrote it, never Aplos's short version, in the quiet quote style under the text. Their own words
 * only: the quoted history in it is left out, and until the body is in, the message's snippet stands in.
 */
import { useMessageBody, useRow, type Message, type MessageBody } from '../../../data';

/** The body's text without its quoted history; the snippet when there is no body (yet). */
export function theirText(body: MessageBody | undefined, snippet: string): string {
  if (!body) return snippet.trim();
  const ranges = [...body.quoted].sort((a, b) => a.start - b.start);
  let kept = '';
  let at = 0;
  for (const range of ranges) {
    if (range.start > at) kept += body.text.slice(at, range.start);
    at = Math.max(at, range.end);
  }
  kept += body.text.slice(at);
  return kept.trim() || body.text.trim() || snippet.trim();
}

/** "Jordan Park wrote". */
export function theirCaption(message: Pick<Message, 'from'>): string {
  const from = message.from;
  const name = from?.name?.trim() || from?.address || '';
  return name ? `${name} wrote` : 'They wrote';
}

export function TheirWordsView({
  caption,
  text,
}: {
  readonly caption: string;
  readonly text: string;
}) {
  if (!text) return null;
  return (
    <section className="aplos-compose-quote aplos-compose-their" aria-label={caption}>
      <p className="aplos-compose-quote__caption">{caption}</p>
      <p className="aplos-compose-their__text" dir="auto">
        {text}
      </p>
    </section>
  );
}

/** The replied-to message's own words; nothing for a message of your own. */
export function TheirWords({ messageId }: { readonly messageId: string }) {
  const message = useRow('Message', messageId);
  const body = useMessageBody(messageId);
  if (!message || message.fromMe) return null;
  const ready = body.status === 'ready' ? body.body : undefined;
  return (
    <TheirWordsView caption={theirCaption(message)} text={theirText(ready, message.snippet)} />
  );
}
