/**
 * A stand-in panel with a tiny stand-in Paper kit, for the preview only, until the real kit lands on next. It runs
 * inside the sandboxed frame: `fakePanelMain` is serialised into the frame's page, so it must not close over
 * anything. It speaks the protocol over the port it is handed: hello, one section, J/K to move, E for Done at once
 * (then proposed), a refusal puts the row back with its reason and Retry.
 */
interface Row {
  conversationId: string;
  from: string;
  subject: string;
  short: string;
  error?: string;
}

export function fakePanelMain(script: string): void {
  const list = document.getElementById('list')!;
  const state = { rows: [] as Row[], focus: 0, seq: 0 };
  const pending = new Map<string, { row: Row; at: number }>();
  let port: MessagePort | undefined;
  const send = (message: object) => port?.postMessage({ v: 1, ...message });

  function render() {
    list.replaceChildren(
      ...state.rows.map((row, index) => {
        const item = document.createElement('div');
        item.className = 'row';
        item.dataset.focused = String(index === state.focus);
        const from = document.createElement('span');
        from.className = 'from';
        from.textContent = row.from;
        const subject = document.createElement('span');
        subject.className = 'subject';
        subject.textContent = row.error ?? row.short;
        item.append(from, subject);
        if (row.error) {
          item.dataset.error = 'true';
          const retry = document.createElement('button');
          retry.className = 'retry';
          retry.textContent = 'Retry';
          retry.onclick = () => done(row);
          item.append(retry);
        }
        return item;
      }),
    );
  }

  function done(row: Row) {
    const at = state.rows.indexOf(row);
    if (at < 0) return;
    state.rows.splice(at, 1);
    state.focus = Math.min(state.focus, Math.max(0, state.rows.length - 1));
    state.seq += 1;
    const id = `op-${state.seq}`;
    pending.set(id, { row: { ...row, error: undefined }, at });
    send({ type: 'propose', id, action: { op: 'done', conversationId: row.conversationId } });
    render();
  }

  function onMessage(message: { type: string; [key: string]: unknown }) {
    if (message.type === 'init') {
      const theme = message.theme as { colors: Record<string, string> };
      for (const [name, value] of Object.entries(theme.colors))
        document.documentElement.style.setProperty(name, value);
      send({ type: 'readSection', req: 'home', section: 'home', limit: 50 });
    } else if (message.type === 'section') {
      const records = message.records as {
        conversationId: string;
        short?: string;
        headers: { from: { name?: string }; subject: string };
      }[];
      state.rows = records.map(record => ({
        conversationId: record.conversationId,
        from: record.headers.from.name ?? '',
        subject: record.headers.subject,
        short: record.short ?? record.headers.subject,
      }));
      render();
      if (script === 'refused') done(state.rows[1]);
    } else if (message.type === 'refused') {
      const entry = pending.get(message.id as string);
      if (!entry) return;
      pending.delete(message.id as string);
      state.rows.splice(entry.at, 0, { ...entry.row, error: message.reason as string });
      state.focus = entry.at;
      render();
    } else if (message.type === 'confirmed') pending.delete(message.id as string);
  }

  window.addEventListener('message', event => {
    if (event.data !== 'aplos-panel-port' || port) return;
    port = event.ports[0];
    port.onmessage = inner => onMessage(inner.data);
    send({ type: 'hello', panel: 'triage' });
  });

  window.addEventListener('keydown', event => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.key === 'Escape') return;
    const row = state.rows[state.focus];
    if (event.key === 'j') state.focus = Math.min(state.focus + 1, state.rows.length - 1);
    else if (event.key === 'k') state.focus = Math.max(state.focus - 1, 0);
    else if (event.key === 'e' && row) return done(row);
    else if (event.key === 'Enter' && row)
      return send({ type: 'open', conversationId: row.conversationId });
    else return undefined;
    render();
    return undefined;
  });
}
