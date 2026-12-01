# Job 6, Part A: the speed experiment

## In plain English

Every code panel, ours included, will run behind a wall that keeps it away from your mail (RETHINK.md Part 3 item 13). Before any real panel is built, we check that a panel behind a wall can still keep up with the keyboard. This job builds a throwaway panel three ways, measures them, and reports the numbers. Nothing from it ships.

## What to build

A throwaway Home-like panel: one list of 10,000 made-up conversations (reserved domains only), with J and K to move and E to mark Done. Build it three ways, in the same Electron app and with the same list code:

1. **Inside**: rendered in the app window as today (the baseline).
2. **Frame**: a sandboxed frame inside the window, with its own origin.
3. **View**: a separate view in its own process.

For the two walled versions (RETHINK.md Part 3 item 30):

- A key lands in the panel first. The panel changes its own copy at once, then tells the core, and the core confirms. A change the core refuses goes back, with Retry (DESIGN.md §5 rules 1 and 11 across the wall).
- The panel reads its keys itself, from a keys file the core hands it. The core always catches Esc and ⌘K first, even while the panel has focus.
- The panel never gets an email body. The core is the only side that holds the data.

## What to measure

DESIGN.md §5's budgets for the three versions side by side: key to state (8 ms or less p95), key to next paint with focus moved (16.7 ms or less p95, 50 ms hard cap), 10 E presses in 2 s (no dropped key, no frame over 33 ms), and J/K across 200 presses. Also check that Esc and ⌘K reach the core from inside each wall.

## Where it lives

`tests/perf/wall-spike/`, next to `tests/perf/timing-spike/` (read its RESULT.md first; it shows how to get trustworthy timing from a hidden window). Write `RESULT.md` there with the setup, a table of the numbers per version, and a verdict per wall. Add one npm script that runs it, so the owner can rerun it on his Mac. Nothing in `apps/` or `packages/` may import it.

## Rules

- Your numbers come from Linux and are rough. Say so in RESULT.md. The run that counts is the owner's, on his Mac, in a packaged build. Write the exact command for that run in the pull request and in RESULT.md. If a packaged build is needed for the Mac run, the command must build it.
- If both walls miss the budgets, stop and report the numbers. Job 6 is decided again from them.
- Load the `aplos-design` skill only if you touch `apps/desktop/src/renderer`. The panel is throwaway and needs no Paper styling.

## Done when

- RESULT.md has the Linux numbers for all three versions and the Mac command.
- The Esc and ⌘K check passes for both walls.
- `npm run check` passes, and CI is green including the macOS job.
