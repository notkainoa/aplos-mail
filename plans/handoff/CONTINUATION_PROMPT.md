# Continuation prompt for the next Aplos Mail agent

You are continuing work on **Aplos Mail**, Kainoa Newton's public TypeScript/Electron npm-workspaces monorepo: <https://github.com/notkainoa/aplos-mail>. Your job is to continue the existing workstreams without collapsing them together. Do not rewrite the product direction. Do not merge everything into one branch. Preserve the existing branch/PR structure unless Kainoa explicitly says otherwise.

This prompt was written on 2026-12-11 as a preservation handoff. Start by fetching every branch and reading `plans/handoff/INVENTORY.md` on branch `next-integrator-handoff-archive`; that file is the detailed map of sessions, branches, pull requests, archived documents, and known lost or partly recovered work.

## First commands on Kainoa's Mac

```sh
git clone https://github.com/notkainoa/aplos-mail.git
cd aplos-mail
git fetch --all --prune
. ~/.nvm/nvm.sh  # or use the machine's normal Node setup
nvm use 24.21.0  # if that version is installed; otherwise install/use the repo's expected modern Node
npm ci
npm run check
```

Run commands from the repo root. Use `git worktree add` when you need several branches at once. Do not copy `.env`, OAuth tokens, real mailbox data, or credentials between machines. The repo is public.

## Rules that are not optional

Read `AGENTS.md`, `SPEC.md`, `TODO.md`, `DECISIONS.md`, `PROGRESS.md`, `plans/RETHINK.md`, `plans/next/README.md`, and `plans/OWNERS.md` before changing code.

- Active integration branch: `next`.
- Never push directly to `main` or `revamp`; never merge your own PR unless Kainoa explicitly tells you to.
- Normal job branches are named `next-<job>-<slug>` because git cannot hold `next/...` beside a branch named `next`.
- Branch from `origin/next`, open PRs into `next`, and before calling a worker PR ready merge the latest `origin/next` into it and re-run `npm run check`.
- Run `npm run check` before every commit. It must pass. If it fails on a clean checkout, report the clean failure instead of fixing unrelated things.
- Commit as `Kainoa Newton <k@kainoa.me>`. No AI credit lines, no `Co-Authored-By` trailers.
- Every new file needs an owner row in `plans/OWNERS.md` or the owners check fails. The integrator owns `plans/**`; job branches matching `next-[^/]+` can otherwise touch non-reserved lanes.
- Never commit keys, tokens, `.env`, real mail, real addresses, reference assets, reference branding, or copied reference code. Made-up mail uses `.example` or `.test` domains only.
- Groq is the default AI provider. Read keys from backend process environment only. Never print or bundle keys.
- Before touching `apps/desktop/src/renderer` or `apps/web`, load the `aplos-design` skill. `plans/DESIGN.md` and `mockups/` are binding.
- Use original demo data or isolated test storage. Do not send real external messages in autonomous verification.
- Full `npm run check` has known flaky hangs in `packages/engine/tests/ai/record-api.test.ts` and `packages/engine/tests/blocks/live.test.ts`; if a run hangs there, inspect rather than assuming the code is broken. The Electron E2E pattern is: `npm run build -w @aplos/desktop`, then `APLOS_E2E_ELECTRON=1 xvfb-run -a npx playwright test -c tests/e2e/playwright.config.ts --project=electron <file-pattern>` on Linux.

## What Aplos is now

`SPEC.md` describes the long-lived product: the owner's own daily mail/calendar app, simple, fast and keyboard-first, unifying providers/calendars, with Groq-powered AI. Implementation boundaries matter: typed contract, engine in `packages/engine`, SQLite, no Aplos server storing user mail, secrets environment-only or OS-encrypted OAuth tokens.

`TODO.md` shows the original app milestones M0-M10 and many later milestones complete. M11 is still the big unverified acceptance item: live Gmail/Calendar with Aplos-owned OAuth credentials, added Outlook/IMAP/JMAP/CalDAV providers, cross-device workflow sync, signed/notarized release, and OS-dependent voice/notifications. Do not claim live-provider parity until that is real.

`plans/RETHINK.md` is the current product direction after 0.0.1. In plain English:

1. Mail is sorted by **job** and shown by **treatment**. The six default jobs are: ask, update, something to read, new person, record, and unwanted/everything else.
2. The app becomes a small core plus blocks. Sections, treatments, rules, themes and keys are settings files; panels are code and run walled off from mail.
3. Our own default version is built from those blocks. The default product is good sorting first; customization is the extra.
4. The first real release is 0.1 to the owner plus about 10-20 invited Gmail-on-Mac users, free, with the default version and a sidebar agent writing settings blocks. Coding agents/custom panels come later.
5. Wrongly hidden mail must stay at most 1 in 200 on the test set; other misplaced mail is counted too, and decider/model/block changes cannot ship if total misplaced mail gets worse.

## What is already merged into `next`

Read `plans/next/README.md`; it is the compact job list. As of the inventory:

- Jobs 1-4 are done:
  - provider test bar and Gmail-only leak inventory;
  - 980-case made-up sorting test set, no-AI `jobFor`, hidden-side growth and no-worse baseline;
  - old renderer/engine removal;
  - per-conversation record, corrections, two-speed redo, contract exposure.
- Settings-block system is substantially merged: types/schemas, loader, resolver, checks, default blocks, history/undo, engine integration, end-to-end V1 coverage.
- AI decider is merged through several stages: initial decider, queueing, placement with blocks, redo under daily cap, record corrections, learning signals groundwork.
- The wall speed experiment is done. The chosen wall is the sandboxed frame; see the wall-spike docs/logs archived in `plans/handoff/attachments/`.
- Panel contract types, panel host/wall, Paper kit, Home panel, reader panel, Settings blocks UI, onboarding, sidebar agent, and check-my-work/block-preview all have substantial merged stages.
- Running-app integration has begun and several pieces are merged: api record layer, Home on real records, reader on the record API, Settings Blocks end-to-end, onboarding host tests, sidebar-agent running-app test, panel permissions/consent, theme selection.
- Latest `origin/next` at inventory time was `5bcc8813` (`eng-ai: the block redo's work the daily cap stopped is saved and resumed (B6e) (#696)`).

This means the project is mid-transition, not greenfield. A lot is implemented, but the live integrated v1 is not finished.

## Open workstreams and where they live

The detailed table is in `plans/handoff/INVENTORY.md`. The most important open implementation PRs at inventory time were:

| PR | Branch | What it is | State then |
|---|---|---|---|
| #705 | `next-4-j4g-header-changes-forward-files` | Header-only changes name their conversation in `Record/changed` | mergeable/clean, checks success |
| #695 | `next-blocks-b8-rule-actions` | Run each matched rule's actions through `Thread/act` and notification outbox once per email | mergeable/clean, checks success |
| #702 | `next-6-s1f-home-core` | Records carry due/back-from-Later; Needs you sorts by due with stable cursor; reconstructed due-index migration/paging is pushed as `c72946ec` | open; handoff-passed local check before push, PR checks still need verification |
| #704 | `next-ai-b9b-learn-signals` | See full email and Done-on-unread tell `Record/learn` | open, checks failing/unstable then |
| #701 | `next-ai-s7f-kind-guard` | Machine mail takes its kind's last sure decision; reply page shows answered words | open, checks failing/unstable then |
| #707 | `next-6-s3d-home-mount` | Home panel mounted in the running app as a default panel | open, checks failing/unstable then |
| #706 | `next-6-s4e-reader-places` | Reader opens only from a conversation, not sidebar Panels | open, checks failing/unstable then |
| #703 | `next-6-s3e-contract` | S3e panel protocol additions: offers, RSVP, due/back, key conversation, readerClosed, status | open, checks failing/unstable then |
| #700 | `next-ci-2-watch-flake` | Catch up block-folder changes missed by a starting watcher | open, checks failing/unstable then |
| #693 | `next-6-s9-sidebar-v1` | Default sidebar and dock per RETHINK Part 2 | open, checks failing/unstable then |
| #697 | `next-6-s5d-sort-model-outside-undo` | Sorting model picker and Undo line for outside block edits | open, checks failing/unstable then |
| #699 | `next-6-s6f-permissions` | Voice/permissions onboarding step | open, checks failing/unstable then |
| #687 | `next-6-j4f-record-push` | `Record/changed` end to end in shell/Home | open, checks failing/unstable then |
| #698 | `next-6-s8c-open-block-file` | Open shared `.json` block/panel files from Finder/OS | open, checks failing/unstable then |
| #661 | `next-ai-sorting-bench` | Sorting bench: 50 hand-graded emails across eleven methods | open, much older/behind |

Important: `UNSTABLE` meant at least one check failed or did not finish. It did not prove the implementation was bad. Many workers were suspended by the org quota stop immediately after opening or refreshing PRs. Inspect the actual failed checks before deciding what to fix. One known repo-wide failure is `slots` / `check:budgets`: the three idle budgets measured on 2026-11-10 went stale after 30 days (`idle.engine-rss`, `idle.cpu-10min`, `idle.wakeups`). Do not mistake that for a PR-specific regression.

## Important branch with no PR

`next-6-s2f-theme-on-screen` exists on the remote at `7c1bb857`, ahead 12 / behind 3 at inventory time. It contains S2f theme-on-screen work: theme driver connected at mail-window start, live repaint/fallback behavior, and Electron picture tests. No open PR was found. Fetch it, inspect it, merge current `origin/next`, run checks, and open a PR into `next` if the work is sound.

## Work that was assigned but not really started

Treat these as not started unless you find new evidence:

1. **B6f confidence line.** Assignment: build a scorer over the 980-email test set, record per-email confidence/job/treatment/human label, pick the lowest threshold where wrongly hidden is 0 and wrong placement stays under the RETHINK target, write the result to a checked-in data file with model/date/set version, have the engine read it instead of hard-coded 0.8, fall back to 0.8 if missing, fake-model tests only, never call Groq in tests/CI, stop before any real run. No remote branch `next-ai-b6f-confidence-line` existed.
2. **S1 invite/mail-to-event link.** Approved direction: event UIDs in the calendar store with a migration, lazy ICS reader for UID and METHOD, then `record.invite` and `rsvp` through the existing hold. Use fake calendar provider and synthetic `.example` ICS; never parse an attachment that is not present locally. A first experiment was deleted by the worker itself and no remote branch existed.
3. **S1f due-index optimization — recovered by reconstruction.** The original worker commit failed before push. This handoff reconstructed migration `0010_due_index`, the migration registration/index, the `record-api.ts` dated/undated paging split, and migration tests; commit `c72946ec` is pushed on `next-6-s1f-home-core`. Full `npm run check` passed locally before that commit. The exact original bytes were not recovered, so review the reconstruction carefully rather than assuming it is identical to the worker's intended version.

### Exact assignment details worth preserving

For **B6f**, the manager's assignment was:

> A scorer: a script that runs the decider over the 980-email test set and records per-email confidence, job, treatment and the human label. Then it picks the lowest threshold where wrongly hidden is 0 and wrong placement stays under the RETHINK target. Its output: written to a checked-in data file, with the model, date and set version, which the engine reads instead of the constant. Fall back to 0.8 when the file is missing. Tests: the fake model gives a deterministic run, and a test shows the line comes from the file. No real calls: never call Groq in tests or CI. The script reads GROQ_API_KEY from the environment only when run by hand. Build everything with the fake model, and stop before the real run.

For the **S1 invite/mail-to-event link**, the manager chose option (a):

> Event UIDs in the calendar store with a migration, a lazy ICS reader for UID and METHOD, then `record.invite` and `rsvp` through the existing hold. Use a fake calendar provider and synthetic `.example` ICS. Never parse an attachment that isn't present locally.

## Documentation archive

Branch `next-integrator-handoff-archive` is the documentation/preservation branch. It contains:

- `plans/handoff/INVENTORY.md` — the detailed inventory and branch/session map.
- `plans/handoff/BRANCHES.md` — generated inventory of 170 pushed branches with unmerged commits on their relevant bases.
- `plans/handoff/CONTINUATION_PROMPT.md` — this prompt.
- `plans/handoff/attachments/blocks-explained.md` — core+blocks and six block kinds in plain language.
- `plans/handoff/attachments/how-aplos-sorts.md` — sorting pipeline in plain language.
- `plans/handoff/attachments/sorting-results-initial.md` and `sorting-results-with-app-pipeline.md` — benchmark results.
- `plans/handoff/attachments/wall-spike-real-table.md` and `wall-spike-real.log` — macOS wall/panel speed measurements.
- `plans/handoff/attachments/mac-package.log` and `mac-release-verify.log` — macOS package and packaged-app verification output. Visible PASS lines included packaged UI/preload/new engine start, demo mail loading, readable counts/inbox/thread rows, triage and Undo.
- `plans/handoff/attachments/crypt-architecture.md` and `crypt-ui-framework.md` — research comparisons. Treat as ideas only; do not copy code/assets/branding.
- `plans/handoff/attachments/last-three-open-questions.md` and `next-three-decisions.md` — product-decision framing.
- `plans/handoff/attachments/manager-prompt-original.txt` — original orchestration/manager prompt; operational context, not a product spec.
- `plans/handoff/attachments/classic-light.png`, `commands-dark.png`, `calm-reader-light.png` — original visual mockups/screens using made-up `.example` mail.
- `plans/handoff/attachments/agent-two-writes-light.png` and `agent-wrote-light.png` — sidebar-agent screenshots using made-up `.example` mail.

## Devin session map

`plans/handoff/INVENTORY.md` contains direct links to the prior Devin sessions. Important ones:

- Manager/integrator: `5c72ace298db471db29d0fab230f7f52`.
- Product research: `b9e8b3c45cd3490db459ac2ff00f9c80`.
- S1 panel host: `7fe5bcab78cc499ca8462b16b4db634d`.
- S2 Paper kit/themes: `fcc9ab25bf7c49cdb8a62e9982afd3a8`.
- S3 Home: `8c2f5e9f3eb04dcfbd61bd5eb17c024b`.
- S4 reader: `dbeb12a94407430e9235e873aa0a93e5`.
- S5 Settings blocks: `d5ab49afe7564c7a84c100f9ee1654f5`.
- S6 onboarding: `4151db8373464f64a6b3e84e3fd14444`.
- S7 sidebar agent: `f921f13cfe0e42d09d7b0347e01e00be`.
- S8 check-my-work/block preview: `0911794b40714238be62ead1c23a438c`.
- S9 sidebar/dock: `e388d64710cb4adf9b5b13a7c71b1b44`.
- AI decider B6: `15590ca0bdb24f7bb519257919b63e60`.
- Blocks loader B2/B8: `b1944ca8cc5c472da7a6ba182846f6b9`.
- Agent block-writing B7: `ac651b6ebfd146959efce45dc29de361` (reported done).
- Learning offers B9: `2217f32a1e07487fae71f2b69c86c891`.
- Record/corrections J4: `0bd76d0fb41945a29024fe9a1a447940`.
- CI watcher flake: `4ba4953727a24a729cf6e9e0ab45036a`.

Most were suspended because the Devin org hit a billing/quota error. Do not assume you can message them; continue from git instead.

## Recommended continuation order

1. **Preserve/verify the handoff.** Fetch `next-integrator-handoff-archive`; confirm the inventory and this prompt are committed. Do not merge that archive into product branches unless Kainoa asks.
2. **Establish the current baseline.** Checkout `next`, run `npm ci` and `npm run check`. Record whether clean `next` passes before touching anything.
3. **Triage the two clean PRs first.** #705 and #695 were mergeable/clean at inventory time. Read their diffs and reviews; if still sound, they are the lowest-risk candidates for Kainoa/manager review. Do not merge your own PR.
4. **Inspect actual CI failures on unstable PRs.** Do not mass-fix. For each PR, merge current `origin/next`, run check, identify whether failures are caused by that PR, clean-next flakiness, or stale base. Keep each fix in the PR that owns the layer.
5. **Review and finish #702.** Due/back semantics plus indexed paging are central to Home. The reconstructed due-index migration and Needs-you paging implementation are now pushed as `c72946ec` after a passing local full check, but review the diff and watch PR checks, cursor compatibility, and migration numbering.
6. **Open/review S2f.** `next-6-s2f-theme-on-screen` is already pushed but unreviewed. It is probably the next standalone PR to open.
7. **Continue live integration tracks.** Home mount (#707), reader placement (#706), record push (#687), Settings model/outside-undo (#697), permissions onboarding (#699), block-file opening (#698), sidebar/dock (#693), and check-my-work/kind guard (#701) are separate tracks. Do not squash them into a mega-PR.
8. **Then start the not-started items.** B6f confidence-line scorer and S1 invite link are the clearest assigned next steps.
9. **Only after integration is stable, return to live-provider acceptance M11 and release readiness.** Live Gmail/Calendar verification needs authorized credentials and a macOS environment. Do not fake this.

## How to make branch work manageable

Use one worktree per active lane, for example:

```sh
git worktree add ../aplos-next origin/next
git worktree add ../aplos-s1f next-6-s1f-home-core
git worktree add ../aplos-s2f next-6-s2f-theme-on-screen
git worktree add ../aplos-handoff next-integrator-handoff-archive
```

Do not symlink the main checkout's `node_modules` into a worktree; typecheck resolves workspace packages incorrectly. Run `npm ci` inside each worktree you actually use.

## What done means for any continuation PR

- It does only its own lane/job.
- It is based on/contains current `origin/next` before review.
- `npm run check` passes after the merge.
- It has meaningful focused tests, not just snapshots.
- Public-repo privacy rules are respected.
- PR text says the problem and fix in plain language.
- The branch remains separate and reviewable.

When in doubt, preserve evidence and report contradiction rather than guessing. The highest-value next agent behavior is careful integration and verification, not broad rewriting.
