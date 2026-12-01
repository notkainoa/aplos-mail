# REQUESTS (ui-ask track S7, the sidebar agent → other lanes)

What the sidebar agent needs from files it does not own. Until each lands, the stand-in named here is used.

## engine (block writer, being built)

- **`BlockWriter`** in `ports.ts`: `write(BlockWrite) → { ok, undoId } | { ok: false, reason }` and
  `undo(undoId) → { ok } | { ok: false, reason }`. `reason` is one plain sentence the line shows after
  "Couldn't add section Soccer.". A panel write carries its `PanelManifest` and the `PanelGrant` you said yes to.
  Stand-in: `fakeBlockWriter()` in `fakes.ts`, an in-memory folder with Undo.

## panel host / core

- **`IrreversibleCore.perform(action)`** in `ports.ts`, with `action` the protocol's own `send`, `forward` or
  `deleteForever` `PanelAction`. The sidebar calls it only after your yes. Stand-in: `fakeCore()`.
- **Agent runners.** One `AgentRunner` each for Claude Code, Codex (your subscription) and Aplos's agent (your API
  key, read in the backend; the renderer never sees it). Stand-in: `scriptedAgent()`.

## ui-ask package A (the dock, same lane)

- The dock's no-provider line names only an AI key; the sidebar agent can also use your Claude Code or Codex.
- A turn that only changed settings still shows "No source in your mail" under its answer.

## ui-shell

- **Mount.** `<SidebarAgentHost agent={createSidebarAgent(...)} />` in the dock slot in place of `AskDockHost`
  once the runners land. ⌘Z stays the shell's; the newest line's Undo carries its keycap.
