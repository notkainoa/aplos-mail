# Next: jobs and live tracker for Aplos `0.1`

The product specification is [../RETHINK.md](../RETHINK.md). The multi-machine parallel execution and model-routing plan is [EXECUTION.md](EXECUTION.md). Read both before starting a job.

Active integration branch: **`next`** (tip when updated: `5bcc8813f`). Every job branches from `origin/next` as `next-<job>-<slug>` and opens a PR into `next`.

---

## 1. What is already merged on `next`

| # | Track / Job | Brief / Ref | Status |
|---|---|---|---|
| 1 | Provider test bar & Gmail-leak inventory | [01-provider-test-bar.md](01-provider-test-bar.md), [provider-leaks.md](provider-leaks.md) | **Done** (`#590`, `#591`, `#618`; 37 leak files cataloged for post-`0.1`) |
| 2 | 980-case sorting test set & no-AI `jobFor` | [02-sorting-test-set.md](02-sorting-test-set.md) | **Done** (`#595`, `#601`, `#603`, `#613`; 600 hidden-side, 0 wrongly hidden, no-worse baseline locked) |
| 3 | Remove legacy renderer, engine & contract | [03-remove-old-app.md](03-remove-old-app.md) | **Done** (`#594`, `#599`, `#602`; `verify:release:real` passed 9/9 on macOS VM 2026-12-01) |
| 4 | Per-conversation record, corrections & two-speed redo | [04-record.md](04-record.md) | **Core done** (`#612`, `#617`, `#625`, `#643`, `#657`, `#678`; J4f `#687` & J4g `#705` open) |
| B1–B7, B9 | Settings blocks, AI decider, agent block tool & learning | `packages/engine/src/{blocks,ai}/` | **Merged through B6e / B7 / B9** (`#616`, `#619`, `#624`, `#626`, `#627`, `#637`, `#654`, `#664`, `#666`, `#669`, `#673`, `#676`, `#683`, `#685`, `#694`, `#696`) |
| 6A | Panel wall speed experiment | [06-speed-experiment.md](06-speed-experiment.md), [RESULT.md](../../tests/perf/wall-spike/RESULT.md) | **Done** (`#611`; sandboxed frame chosen; macOS VM packaged run passed within ~1 ms of no-wall) |
| S1–S8 | Panel contract, host/wall, Paper kit, Home, Reader, Settings Blocks, Onboarding, Sidebar Agent, Check my work | `apps/desktop/src/{host,renderer}/` | **Core tracks merged** (`#622`, `#630`–`#636`, `#638`–`#642`, `#647`–`#649`, `#652`, `#653`, `#656`, `#658`, `#659`, `#665`, `#667`, `#670`–`#672`, `#674`, `#675`, `#677`, `#679`, `#680`, `#682`, `#684`, `#686`, `#688`, `#689`, `#691`, `#692`) |
| 5 | Claude Code & Codex as model choices | [05-terms-check.md](05-terms-check.md) | **Terms checked** — deferred until after `0.1` (RETHINK Part 3 item 10) |

---

## 2. Active `0.1` integration backlog (open PRs & branches)

> **CI note (2026-12-11):** Two repo-wide non-code failures caused `UNSTABLE` rollups on open PRs: (1) Vercel hit its free-plan daily deploy limit (`api-deployments-free-per-day`); (2) three idle budgets in `budgets.json` measured 2026-11-10 (`idle.engine-rss`, `idle.cpu-10min`, `idle.wakeups`) passed their 30-day staleness cap and fail `slots`. Real code blockers are listed explicitly below.

### Ready / clean PRs (merge `origin/next`, re-verify, land in order)

| PR / Branch | Scope | Real CI state | Open review items |
|---|---|---|---|
| `#700` `next-ci-2-watch-flake` | Catch up block-folder changes missed by starting watcher (**fixes macOS `host-files.test.ts` flake**) | GitHub CI green | 0 (merge early!) |
| `#705` `next-4-j4g-header-changes-forward-files` | Header-only changes name their conversation in `Record/changed` (J4g part 1) | CLEAN | 0 |
| `#703` `next-6-s3e-contract` | S3e panel protocol: offers, RSVP, due/back, key conversation, `readerClosed`, status | GitHub CI green | 0 |
| `#706` `next-6-s4e-reader-places` | Reader opens only from a conversation, not sidebar Panels / bare palette (S4e) | GitHub CI green | 0 |
| `#693` `next-6-s9-sidebar-v1` | Default sidebar & dock per RETHINK Part 2 | GitHub CI green | 0 |
| `#697` `next-6-s5d-sort-model-outside-undo` | Sorting model picker in Settings → AI + Undo line for outside block edits | GitHub CI green | 0 |
| `#698` `next-6-s8c-open-block-file` | Open shared `.json` block/panel files from Finder/OS with FIFO preview queue | GitHub CI green | 0 |
| `#699` `next-6-s6f-permissions` | Voice & permissions onboarding step (mic, notifications, open at login) | GitHub CI green | 0 (note: Settings `host.openAtLogin` switch tracked separately below) |
| `#661` `next-ai-sorting-bench` | Non-CI 50-email sorting bench (`letterweave-50`) across 11 methods | Stale `slots` only (39 behind `next`) | 0 |
| *(no PR yet)* `next-6-s2f-theme-on-screen` | Mail window starts theme driver at boot + live repaint + Electron picture E2E (S2f) | Needs merge of `next`, check & PR | Unreviewed |

### PRs with open code/review items to fix before merging

| PR / Branch | Scope | Real blockers to resolve |
|---|---|---|
| `#695` `next-blocks-b8-rule-actions` | Run matched rule actions through `Thread/act` + notification outbox once per email (B8) | 1 🔴 finding: `blocks/rules-run/run.ts:206` — topic clashes leave conflicting actions applied |
| `#687` `next-6-j4f-record-push` | `Record/changed` end to end in shell & Home (J4f) | 1 🟡 finding: `shell/panels/core.ts:219` — stale read status in panels |
| `#701` `next-ai-s7f-kind-guard` | Machine mail takes kind's last sure decision; reply page shows answered words (S7f) | 1 🔴 finding: `ai/decider/kind.ts:70` — read changes erase inherited mail placement |
| `#702` `next-6-s1f-home-core` | Records carry due/back-from-Later; Needs you sorts by due via partial index `0010_due_index` (S1f part 1) | Reconstructed commit `c72946ec` needs full diff/cursor/migration audit + `slots` budget fix |
| `#704` `next-ai-b9b-learn-signals` | "See full email" & Done-on-unread call `Record/learn` best-effort (B9b) | 4 findings: 🟥 **security** (`ReaderPanelHost.tsx:202`, reader panels can forge learning history), 🔴 unseen offer loss (`data/learn.ts:52`), 2 🟡 bulk Done unread/rejection bugs (`data/layer.ts:444`) |
| `#707` `next-6-s3d-home-mount` | Mount Home panel in running app as default panel (S3d) | 3 🔴 findings (`HomePanelHost.tsx:58,69`: Done/Later mail reappears, Home reply & suggested shortcuts stop working, bulk Trash skips confirmation) + macOS watch flake (fixed by `#700`) |

---

## 3. Remaining `0.1` build & hardening jobs (not yet started)

1. **Stale idle budgets refresh (`next-ci-budgets-refresh`):** Re-measure `idle.engine-rss`, `idle.cpu-10min`, `idle.wakeups` on macOS and update `budgets.json` so `slots` CI turns green.
2. **B6f — Confidence line scorer (`next-ai-b6f-confidence-line`):** Script running the decider over the 980-email test set, recording per-email confidence/job/treatment/human label, picking the lowest threshold with `0` wrongly hidden and misplaced mail within the RETHINK target, writing a checked-in data file (model/date/set version) read by the engine (fallback `0.8` when missing). Deterministic fake-model tests only; never call Groq in tests/CI; stop before live Groq run.
3. **S1 — Invite / mail-to-event link (`next-6-s1-invite-link`):** Option A approved: event UIDs in calendar store with migration, lazy local-only ICS reader for `UID` and `METHOD` (never parse attachments absent locally), then `record.invite` and `rsvp` through existing calendar holds. Fake calendar provider + synthetic `.example` ICS tests.
4. **Engine & CI hardening (2026-12-11 decisions):**
   - **Deterministic structured-fact extraction before AI** (`next-ai-structured-facts`): extract shipping/travel/bill/sign-in-code facts from headers/JSON-LD/HTML before calling the model; feed exact-fact briefs and measure impact on the 980-email set.
   - **Deny-by-default scope audit** (`next-6-panel-scope-gate`): enforce a single-chokepoint, deny-by-default scope boundary on the panel/agent API (strip hidden counts, bind drafts/undo to caller, deny unlisted methods).
   - **Previous-revision SQLite migration CI check** (`next-ci-migration-check`): run `origin/next`'s schema on a fixture DB and verify the PR migrates cleanly.
   - **Bounded local body cache hardening** (`next-store-body-cache-cap`): audit and harden the existing age + size-cap eviction in `packages/engine/src/store/retention.ts` (`retention.bodyDays = 90`, `retention.maxBodyBytes = 2 GB`, `last_read_at` ordering) with hysteresis/watermark tests rather than duplicating it (update `apps/web/claims.json` `retention-default` if defaults change).
   - **Settings open-at-login wiring** (`next-6-settings-login-switch`): connect the Settings → General open-at-login toggle to `System/login` (pre-existing gap noted in `#699`).
5. **Release `0.1` calibration, telemetry & acceptance:**
   - **Live Groq B6f calibration run** (owner/manual with `GROQ_API_KEY`): run the 980-email set, verify ≤1-in-200 wrongly hidden and no-worse misplaced mail, tune prompt/model pair if needed.
   - **Opt-in counts-only telemetry + website copy update:** "Share my numbers" setting (off by default, counts only) + rewrite `no-telemetry` claim in `apps/web/claims.json` and the Privacy page before shipping.
   - **Packaged Mac & live Gmail/Calendar acceptance (M11 Gmail subset):** `npm run verify:release:real`, 120 Hz Mac wall-spike confirmation, live Gmail/Calendar OAuth with Aplos-owned credentials, Developer ID signing & notarization verified on a second Mac.

---

## 4. Post-`0.1` queue (do not start until `0.1` ships)

- **Job 5:** Claude Code (local `claude` binary unmodified) and Codex (SIWC + `codex app-server`) model/agent integration ([05-terms-check.md](05-terms-check.md) — recheck terms first).
- **Multi-provider parity:** Fix the 37 Gmail-leak files ([provider-leaks.md](provider-leaks.md)), expand folder-vs-label conformance tests, then port Aplos's own adapters from `legacy-final` ([legacy-providers.md](legacy-providers.md)): **Microsoft Graph** (Outlook/M365 mail + calendar), **JMAP** (Fastmail), **`imapflow`/SMTP + CalDAV** (iCloud/Yahoo/generic + RFC 6186 SRV discovery + observed `Sent`-filing + IDLE/CONDSTORE/QRESYNC/`COPYUID`), and a local **Proton Mail Bridge** loopback IMAP/SMTP preset (mail only; Proton Mail Bridge does not provide CalDAV).
- **Official Calendar & Today plugin**, **custom coding-agent panels**, **agent-verifiable UI tooling** (`--tree`, `--script`, per-frame JSON log), Paper density/zoom/contrast polish, and **thin phone client / multi-device sync**.

---

## 5. Rules for every job

- Branch from `origin/next`, name the branch `next-<job>-<slug>`, and open the PR into `next`. Merge latest `origin/next` into your branch and re-run `npm run check` before marking ready. Never push to `main` or `revamp`.
- Do only the one job assigned. Keep PRs focused and separate; do not squash independent tracks together.
- Run `npm ci` inside each git worktree you use (never symlink `node_modules`), then run `npm run check` before every commit.
- Public repo: never commit real mail, real addresses, keys, tokens, `.env`, or copied reference code/assets/branding. Made-up mail uses `.example` or `.test` only.
- Commit as `Kainoa Newton <k@kainoa.me>` with no AI credit lines or `Co-Authored-By` trailers.
- Every new file needs an owner row in `plans/OWNERS.md`, or `owners:check` fails.
- Keep the engine startup bundle under the `budgets.json` cap (`522,589` bytes); list unused modules in `lazyModules`/`lazyDirs` in `packages/engine/tests/portability.test.ts`.
- Before touching `apps/desktop/src/renderer` or `apps/web`, load `.claude/skills/aplos-design/SKILL.md` and follow `plans/DESIGN.md` + `mockups/`. Never use a sparkle, wand or star glyph for AI.
- PR text: state the problem and the fix in plain language.
