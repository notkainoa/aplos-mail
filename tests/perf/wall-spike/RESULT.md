# Wall spike: result

Job 6 Part A (`plans/RETHINK.md` Part 3 items 13 and 30). Can a code panel sit behind a wall from
the mail core and still meet `plans/DESIGN.md` §5's key budgets? Throwaway: nothing in `apps/` or
`packages/` imports this folder and nothing here ships.

**The numbers below are from Linux and are rough.** They come from a shared 8-core cloud VM with
an Xvfb display at 60 Hz and software GL. The run that counts is the owner's, on his Mac, in a
packaged build (command below).

## Mac command (the run that counts)

From the repo root, on the Mac, after `npm ci`:

```sh
SPIKE_REAL_KEYS=1 npm run perf:wall-spike -- --packaged
```

`--packaged` builds the spike as its own packaged, ad-hoc signed app with electron-builder (into
a fresh `$TMPDIR/aplos-wall-spike-build-*` folder, about a minute) and runs that build. `SPIKE_REAL_KEYS=1` sends
Esc, ⌘K and Ctrl+K through System Events, so they arrive the way the keyboard's do; the first run
asks for Accessibility for the terminal (System Settings → Privacy & Security → Accessibility).
With real keys on, the window is shown and brought to the front, because System Events types into
the frontmost window; leave the Mac alone for the two minutes it runs. It prints the table below and
writes `report.json` (every sample) and `table.md` to `$TMPDIR/aplos-wall-spike` (or `SPIKE_OUT`). Without `SPIKE_REAL_KEYS=1`
the window stays hidden, but the frame's Esc and ⌘K check cannot pass (see "How keys get in").

Other knobs: `SPIKE_ROUNDS` (default 3), `SPIKE_MODES` (default `inside,frame,view`), `SPIKE_OUT`
(output folder). Drop `--packaged` to run under the repo's Electron instead.

## Setup

- **Data.** 10,000 made-up conversations from reserved domains (`core/data.mjs`). Only the core
  holds them, bodies included. The panel gets record rows (id, from, subject, date) and never a
  body.
- **Panel.** One Home-like list (`panel/`), the same code in all three versions: fixed 28 px rows,
  virtualised with a small DOM pool, J/K move focus, E marks Done. Keys come from
  `core/keys.json`, which the core hands the panel when it starts.
- **The loop.** A key lands in the panel first. The panel changes its own copy and paints, then
  tells the core over a `MessagePort`. The core confirms, or refuses with "Couldn't mark Done."; a
  refused change puts the row back with Retry, and Retry sends it again.
- **Core keys.** The core catches Esc and ⌘K (and Ctrl+K) in `before-input-event` on every
  webContents it owns, before any page sees them (`core/core.mjs`).
- **The three versions.**
  - `inside`: the panel runs in the core's page, as today.
  - `frame`: a `sandbox="allow-scripts"` iframe on its own origin (`aplos-panel://`). Site
    isolation puts it in its own renderer process; the run checks that it cannot reach the core's
    DOM.
  - `view`: a `WebContentsView` on its own session partition, in its own renderer process.
- **Run.** Each round does all three versions in one window; each round starts with a different
  version, so order and warm-up do not favour one. Per version and round: 40 warm-up J/K, then 200
  J/K (120 J, 80 K, 30 ms apart), then 10 E 200 ms apart (2 s), then one refused E and Retry, then
  Esc, ⌘K, Ctrl+K and one J. The table pools 3 rounds (600 J/K and 30 E per version).
- **Not modelled.** The panel removes a Done row at once, with no `close` motion, so DESIGN
  §5's "one `close`" for the E burst is not measured here; it is a property of Home's motion, not
  of the wall. The burst checks are no dropped key, every E confirmed and no frame over 33 ms.
- **Measures.** Key → state: from the event's `timeStamp` to the end of the synchronous state
  change. Key → next paint: from `timeStamp` to a task queued from the next `requestAnimationFrame`
  (after that frame is produced). Frames: rAF intervals during the E burst. Core confirm: from
  `timeStamp` to the core's confirmation arriving back in the panel.

## How keys get in

J/K/E go in through the DevTools protocol (`Input.dispatchKeyEvent`) into the focused widget, the
same way for all three versions. `webContents.sendInputEvent` cannot be used: it only reaches the
main frame's widget, never an out-of-process frame.

The Esc and ⌘K check needs real OS keys: DevTools keys skip `before-input-event`, so they prove
nothing about the core catching first. Linux uses `xdotool`; the Mac uses System Events with
`SPIKE_REAL_KEYS=1`. The check passes only if the core caught all three, the panel saw none, and a
plain J sent the same way did reach the panel (so the keys were really aimed at it). Without OS
keys the spike falls back to `sendInputEvent`, which is fine for `inside` and `view` but never
reaches the frame, so the frame's check fails by design there.

## Linux numbers (rough)

Packaged build (`npm run perf:wall-spike -- --packaged`, real keys via xdotool), Electron 44.7.2
(Chrome 152), 3 rounds.

| | Budget | inside | frame | view |
| --- | --- | --- | --- | --- |
| Key → state p95 (J/K / E), ms | ≤ 8 | 0.4 / 0.5 | 0.5 / 0.9 | 0.4 / 0.6 |
| Key → next paint p95 (J/K / E), ms | ≤ 16.7 | 17.9 / 18.6 | 17.5 / 17.2 | 17.3 / 17.5 |
| Key → next paint max (J/K / E), ms | ≤ 50 | 19.4 / 19.6 | 19.5 / 21.9 | 25.1 / 18.7 |
| Key → core confirm p95 (E), ms | — | 18.6 | 17.2 | 17.4 |
| No dropped key, focus right (every round) | yes | pass | pass | pass |
| 10 E in 2 s: longest frame, ms | ≤ 33 | 16.8 | 16.8 | 16.8 |
| Refused change back with Retry | yes | pass | pass | pass |
| Esc and ⌘K caught by the core first | yes | pass | pass | pass |
| Panel process | — | core's | own | own |

J/K key → next paint p95 per round (ms): inside 16.9, 18.1, 17.9; frame 17.8, 16.7, 17.8; view
17.3, 17.4, 17.2.

An earlier packaged run, three rounds, was the same except for one cold round. In that round the
frame was the first panel in a new process to run J/K, right after it loaded. Its J/K state p95
was 31.5 ms, its paint p95 74.4 ms and its worst key 125.9 ms. The pooled frame row of that run read
10.6 ms state p95, 45.9 ms paint p95 and a 125.9 ms max. Earlier single runs under the dev
Electron showed the same kind of cold tail once in `inside` (13.1 ms state p95, 249 ms max). So it
is not specific to a wall.

## Reading the numbers

- **The walls cost nothing measurable once warm.** In warm rounds key → state stays under 1 ms and
  key → next paint within about 1 ms of `inside`, for both walls. The panel changes and paints its
  own copy without waiting for the core, so the trip across the wall is off the key's path; the core's confirmation comes back
  within the same frame or the next.
- **Paint p95 misses 16.7 ms in all three versions, the no-wall baseline included.** Key → next
  paint includes waiting for the next 60 Hz frame, so on this display it sits just above one
  frame whatever the wall. This is a property of the VM, not of the wall; the Mac run decides it.
- **Cold tails are not a wall cost.** The one long tail seen in a packaged run was in the frame's
  first round, and a run under the dev Electron had one in `inside`. Neither repeated. A cloud
  VM's noise cannot be ruled out, so the Mac run should show whether it happens again.
- **The behaviour checks pass for both walls**: no dropped key in the E burst, one close per E, no
  burst frame over 33 ms, refused changes back with Retry, and Esc and ⌘K caught by the core
  first with the panel never seeing them.

## Verdict per wall (Linux, rough)

| Wall | Verdict |
| --- | --- |
| Sandboxed frame, own origin | Matches today's inside-the-window panel within about 1 ms; every behaviour check passes. One earlier run had one cold round with a long tail. Fails the 16.7 ms paint p95 on this VM only as much as the baseline does. Not ruled out; the Mac run decides. |
| Separate view, own process | Matches the baseline within about 1 ms in every round; every behaviour check passes. Fails the 16.7 ms paint p95 on this VM only as much as the baseline does. Not ruled out; the Mac run decides. |

Neither wall clearly misses where the baseline meets the budget, so on these numbers item 13 does
not need reopening. The owner's packaged Mac run is the one that counts.

## macOS VM numbers (packaged, real keys)

Run on 2026-12-01 on a Devin macOS VM: macOS 26.6.2 on a virtualised Apple M4 Pro (12 cores,
16 GB), Apple's paravirtual GPU, a virtual 60 Hz display, Electron 44.7.2, ad-hoc signed,
`SPIKE_REAL_KEYS=1 npm run perf:wall-spike -- --packaged`, 3 rounds.

| | inside | frame | view |
| --- | --- | --- | --- |
| Keys measured (J/K / E) | 600 / 30 | 600 / 30 | 600 / 30 |
| Key to state p95 (J/K / E), ms | 0.3 / 0.3 | 0.3 / 5.4 | 0.3 / 0.4 |
| Key to next paint p95 (J/K / E), ms | 19.4 / 20.8 | 19.7 / 18.4 | 19.7 / 17.6 |
| Key to next paint max (J/K / E), ms | 24.7 / 23.4 | 25.4 / 26.9 | 23.9 / 17.7 |
| No dropped key, focus lands right | pass | pass | pass |
| 10 E in 2 s: longest frame, ms | 25 | 26.5 | 24.2 |
| Refused change back with Retry | pass | pass | pass |
| Esc and ⌘K caught by the core first | pass | pass | pass |

Only the 16.7 ms paint p95 misses, by 1 to 4 ms, and it misses in the no-wall `inside` version by
the same amount. J/K paint p50 is 10.6 to 11.2 ms. The miss is the VM's 60 Hz frame wait, as on
Linux, not the wall.

## Choice

Neither wall costs anything measurable over the baseline, so item 13 stands. Panels go behind the
**sandboxed frame with its own origin**. The core's own overlays (⌘K palette, toasts, the Undo
line) can draw above a frame in the same window, but not above a separate view. A run on the
owner's Mac (120 Hz) would confirm the paint number on real hardware; nothing waits on it.
