# Parallel Execution Plan for Aplos `0.1` (`next`)

Updated 2026-12-11. This is the operational playbook for clearing the `next` integration backlog, landing B6f and S1 invite-link, and shipping the `0.1` Gmail-on-Mac invite release using all three machines, scoped coordinators, and our exact model/reasoning budget.

---

## 1. Fleet, Coordinator Topology & Model Budget

### Machines (3 hosts, 4–6 active workers per host max)

| Host | Environment | Best Lanes | Pre-flight Note |
|---|---|---|---|
| **This Mac** (local) | macOS, full-access | **Main Chat (Master / Integrator)**, Lead A (CI/budgets), merge waves into `next`, `verify:release:real`, Electron E2E | Keep 1 clean `next` verification worktree (`npm ci`) |
| **Kainoa's MacBook Pro** | Linked (`reachable`, full-access) | **Lead C** — Visual / UI / Paper / Electron / Security lanes (`#707`, `#704`, `S2f`, `#687`, deny-by-default scope gate, `Settings` login switch; UI conflict escalations from Lead A's `#693`/`#697`/`#698`/`#699`) | Ready immediately |
| **`kainoas-linux-mba`** | Linked (currently `expired` since 2026-12-03) | **Lead B** — Headless engine/blocks/contract/AI lanes (`#695`, `#701`, `#702`, **B6f**, **S1 invite-link**, structured facts, `retention.ts` body-cache hardening); plus **Lead A**'s Linux headless refreshes/CI (`#700`, `#705`, `#703`, `#661`, migration CI) | **Re-link first** via `t3_environment_link` before Wave 1 |

> **Worktree rule:** Never symlink `node_modules` across worktrees (breaks workspace typecheck). Run `npm ci` once per worktree. Do not exceed ~5 simultaneous full `npm run check` runs on one host or CPU contention triggers timeouts/flakes (`record-api.test.ts`, `blocks/live.test.ts`, `host-files.test.ts`).

### Coordinator Topology (3 Scoped Neon Leads + 1 Quiet Main Chat)

To keep every coordinator lean and unclogged:

| Role | Model & Tier | Host | SWE 2.1 Slot Cap | Owns | Lifecycle |
|---|---|---|---:|---|---|
| **Main Chat (Master / Integrator)** | Neon `high` | This Mac | Reassigns freed slots | **Zero routines, zero polling.** Only wakes when a Lead finishes or escalates an owner decision. Owns ordered **Wave 2 merges into `next`**, `verify:release:real`, and **Wave 3** (`0.1` calibration & owner gates). | Stays open for the owner |
| **Lead A — CI, Budgets & Clean PRs** | Neon `high` | This Mac + Linux | **1 slot** | Stale `budgets.json` refresh, `#700` (watch flake), `#705` (J4g), mechanical refreshes of clean PRs (`#703`, `#706`, `#693`, `#697`, `#698`, `#699`, `#661`), previous-revision migration CI check. | Pushes green PRs, reports summary to Main Chat, settles itself |
| **Lead B — Engine, AI & New Core** | Neon `high` | Linux box | **2 slots** | `#695` (rule actions), `#701` (kind guard), `#702` (`0010_due_index` audit), **B6f** confidence scorer, **S1 invite-link**, structured-fact pre-extractor, `retention.ts` body-cache hardening. | Pushes green PRs, reports summary to Main Chat, settles itself |
| **Lead C — Shell, Visual UI & Security** | Neon `high` | MacBook Pro + This Mac | **1 slot** | `#704` (🟥 reader security + 3 bugs), `#707` (Home mount + visual + 3 🔴 bugs), `#687` (record push), **S2f** (theme on screen + Electron screenshots), deny-by-default scope gate audit, Settings login switch. | Pushes green PRs, reports summary to Main Chat, settles itself |

- **Hard SWE 2.1 partition:** `1 + 2 + 1 = 4` max concurrent Devin SWE 2.1 slots — leads cannot collide on the 4-slot cap. When Lead A finishes early and settles, Main Chat hands its freed slot to Lead B or Lead C.
- **Single Integrator rule:** Leads **never merge into `next`** concurrently. They push green, checked PRs on their own branches; Main Chat merges them into `next` in dependency order.
- **Event-driven wakeups (no polling routines on coordinators):**
  - Child `delegate_task` workers automatically wake their parent Lead when done or blocked (no routine needed).
  - External periodic checks (e.g., checking GitHub CI status across open PRs or surfacing newly failing checks) are **never** run as routines inside a Neon coordinator. If a lightweight external sweep is needed, run it as a tiny short-lived **SWE 2.1 `low` + `ultrafast`** check that exits silently on "nothing new" and only prompts the relevant Lead when action is needed (never holding a permanent busy-loop slot).

### Model & Reasoning-Effort Routing (**No Claude usage**)

We have **no Claude usage left** — do not dispatch `claudeAgent` / Anthropic models. Keep **Gemini 4 Neon `xhigh` rare** (escalation-only when `high` actually hits a hard security/SQL snag); use `high` and `medium` by default.

| Model / Provider | Reasoning & Speed Tier | Capacity | When to Use |
|---|---|---|---|
| **Gemini 4 Neon** (`antigravity` / `gemini-4-neon`) | `thought_level: high` *(default)* | Across all 3 boxes | **Visual, Paper UI, security, SQL & coordinators:** Main Chat, Leads A/B/C, **`#704`** (🟥 security + 3 bugs), **`#707`** (Home mount + visual + 3 🔴 bugs), **`#702`** (`0010_due_index` audit), **`S2f`** (theme driver + Electron screenshots), **S1 invite-link**, structured-fact pre-extractor, deny-by-default scope gate audit, visual/UI conflict reviews, live Groq B6f calibration. |
| **Gemini 4 Neon** (`antigravity` / `gemini-4-neon`) | `thought_level: medium` | Across all 3 boxes | **Important operational runs:** macOS stale `budgets.json` re-measurement, packaged `verify:release:real`, 120 Hz Mac wall-spike run. |
| **Gemini 4 Neon** (`antigravity` / `gemini-4-neon`) | `thought_level: xhigh` *(rare exception)* | Escalation only | Only if a subtle security boundary, SQLite migration/cursor bug, or deadlocked failure actually stumps `high` on its first pass. |
| **SWE 2.1 Medium** (`acpRegistry_devin` / `swe-2-1-medium`) | `thought_level: high`, `speed: standard` | **Free — max 4 concurrent total** (`1 + 2 + 1` partitioned) | **Non-visual backend bugs & bounded scripts:** `#695` (rule topic-clash fix), `#687` (panel core stale-read fix), `#701` (kind-guard placement fix), **B6f** confidence-line scorer + fake-model tests, `retention.ts` body-cache hardening. |
| **SWE 2.1 Medium** (`acpRegistry_devin` / `swe-2-1-medium`) | `thought_level: medium`, `speed: standard` | *(shares 4 free slots)* | **Non-visual plumbing & CI:** previous-revision SQLite migration CI check, Settings `host.openAtLogin` backend wiring, opt-in counts-only telemetry plumbing (Neon `high` reviews UI/copy). |
| **SWE 2.1 Medium** (`acpRegistry_devin` / `swe-2-1-medium`) | `thought_level: low`, `speed: ultrafast` | *(shares 4 free slots)* | **Purely mechanical refreshes & tiny external sweeps:** merging `origin/next` into already-clean PRs (`#700`, `#705`, `#703`, `#706`, `#693`, `#697`, `#698`, `#699`, `#661`), running `npm run check`, pushing (escalate any UI conflict to Lead C / Neon `high`), or one-shot external CI status checks that only ping a Lead on failures. |

---

## 2. Exact Wave Schedule

### Wave 0 — Unblock CI & Prep Fleet (~15–20 min)

| Task | Owner / Model & Tier | Host | Goal / Done Criteria |
|---|---|---|---|
| **Re-link Linux box** | Main Chat | This Mac | Call `t3_environment_link` for `kainoas-linux-mba` so Lead B can launch on Linux |
| **Land docs refresh PR** | Main Chat (Neon `high`) | This Mac | Run full `npm run check`, push & open PR for `next-docs-plan-refresh`, merge into `next` |
| **Refresh stale idle budgets** (`next-ci-budgets-refresh`) | Lead A → Neon `medium` | This Mac | Re-measure `idle.engine-rss`, `idle.cpu-10min`, `idle.wakeups` in `budgets.json` so `slots` CI passes on every PR |
| **Fast-track `#700` & `#705`** | Lead A → SWE 2.1 `low` + `ultrafast` | Linux / MBP | Merge `origin/next` into `#700` (macOS watch flake fix) and `#705` (clean J4g), run `npm run check`, push, and notify Main Chat so Main Chat merges them first and downstream PRs stop hitting the macOS `host-files.test.ts` flake |

---

### Wave 1 — Full Parallel Fan-Out across Leads A, B & C (~60–90 min wall clock)

#### Lead A — CI, Budgets & Clean PRs *(1 SWE 2.1 slot + Neon `medium`)*
- `next-ci-budgets-refresh` (Neon `medium`, This Mac)
- Mechanical refreshes (`SWE 2.1 low / ultrafast`, rolling 1-at-a-time): `#700`, `#705`, `#703`, `#706`, `#693`, `#697`, `#698`, `#699`, `#661` *(escalate any UI conflict to Lead C)*
- `next-ci-migration-check` (`SWE 2.1 medium / standard`, Linux): CI job checking out `origin/next`, seeding a fixture DB, and migrating with PR code
- **Settles early** → hands its 1 SWE 2.1 slot back to Main Chat for Lead B or Lead C.

#### Lead B — Engine, AI & New Core *(2 SWE 2.1 slots + Neon `high` on Linux)*
- **SWE 2.1 `high / standard` (2 rolling slots):**
  1. **`#695`** (`next-blocks-b8-rule-actions`): fix 🔴 `blocks/rules-run/run.ts:206` (*Topic clashes leave conflicting actions applied*) + regression test
  2. **`#701`** (`next-ai-s7f-kind-guard`): fix 🔴 `ai/decider/kind.ts:70` (*Read changes erase inherited mail placement*) + regression test
  3. **B6f** (`next-ai-b6f-confidence-line`): 980-email threshold scorer script, checked-in threshold JSON (model/date/set version), engine read with `0.8` fallback, deterministic fake-model tests (never call Groq in tests/CI), open PR
  4. **Body cache hardening** (`next-store-body-cache-cap`): audit & harden existing `packages/engine/src/store/retention.ts` (`last_read_at` size-cap eviction; hysteresis watermark & tests, updating `apps/web/claims.json` `retention-default` if defaults change)
- **Neon `high` workers (escalate to `xhigh` only if needed):**
  - **`#702`** (`next-6-s1f-home-core`): audit reconstructed `c72946ec` (migration `0010_due_index`, dated/undated cursor paging in `record-api.ts`, no temp B-tree in query plan), merge `origin/next`, `npm run check`
  - **S1 invite-link** (`next-6-s1-invite-link`): approved Option A — calendar store UID migration, lazy local-only ICS parser (`UID`/`METHOD`), `record.invite` + `rsvp` through existing holds, fake calendar provider + synthetic `.example` ICS tests, open PR
  - **Structured-fact pre-extractor** (`next-ai-structured-facts`): deterministic extraction of shipping/travel/bills/sign-in codes from headers/JSON-LD/HTML before AI; wire into exact-fact briefs; verify zero regressions on 980-email set

#### Lead C — Shell, Visual UI & Security *(1 SWE 2.1 slot + Neon `high` on MBP + This Mac)*
- **SWE 2.1 rolling slot (1 slot):**
  1. **`#687`** (`next-6-j4f-record-push`, `high / standard`): fix 🟡 `shell/panels/core.ts:219` (*Stale read status in panels*) + regression test
  2. **Settings open-at-login switch** (`next-6-settings-login-switch`, `medium / standard`): wire Settings → General `host.openAtLogin` toggle to `System/login` + unit test
- **Neon `high` workers (visual / Paper / security; escalate to `xhigh` only if needed):**
  - **`#704`** (`next-ai-b9b-learn-signals`): fix all 4 Devin findings — 🟥 security (`ReaderPanelHost.tsx:202` — prevent reader panels forging learning history), 🔴 unseen offer loss (`data/learn.ts:52`), 2 🟡 bulk Done unread/rejection bugs (`data/layer.ts:444`)
  - **`#707`** (`next-6-s3d-home-mount`): fix all 3 🔴 findings (`HomePanelHost.tsx:58,69`: Done/Later mail reappears, Home reply & suggested shortcuts stop working, bulk Trash skips confirmation) + Home visual & Paper check
  - **S2f** (`next-6-s2f-theme-on-screen`): visual review of theme driver + Paper token live repaint/fallback, merge `origin/next`, run `npm run check` + `theme.electron.spec.ts` picture checks, open PR
  - **Deny-by-default scope gate audit** (`next-6-panel-scope-gate`): audit panel core & agent dispatch so unlisted methods default to denied, excluded-mail counts never leak, and draft/undo bind to caller-owned items; add hostile scope tests

---

### Wave 2 — Ordered Integration into `next` (~30–45 min, Main Chat on This Mac)

Merge PRs in strict dependency order so conflicts stay tiny and every layer is verified on top of its prerequisites:

1. **Foundation & CI:** `next-docs-plan-refresh`, `next-ci-budgets-refresh`, `#700` (watch flake), `#705` (J4g)
2. **Engine record & protocol:** `#702` (S1f due index), `#703` (S3e panel protocol), `#695` (B8 rule actions), `#701` (S7f kind guard), `#704` (B9b learn signals)
3. **Shell, Home, Reader & Theme (visual pass by Neon `high`):** `#687` (J4f record push), `#707` (S3d Home mount), `#706` (S4e reader places), `#693` (S9 sidebar v1), `S2f` (theme on screen)
4. **Settings, Onboarding & Block files:** `#697` (S5d), `#698` (S8c), `#699` (S6f), `next-6-settings-login-switch`
5. **New `0.1` features & hardening:** **B6f**, **S1 invite-link**, `next-ai-structured-facts`, `next-6-panel-scope-gate`, `next-ci-migration-check`, `next-store-body-cache-cap`, `#661` (sorting bench)

After each merge batch:
- Run `npm run check` on clean `next` (watch for flaky hangs in `record-api.test.ts` and `blocks/live.test.ts`).
- After batch 3 and batch 5, build and run `npm run package && npm run verify:release:real` on This Mac.

---

### Wave 3 — Release `0.1` Calibration & Owner Acceptance

| Step | Owner / Model & Tier | Notes |
|---|---|---|
| **Live Groq B6f calibration** | Neon `high` (with owner's `GROQ_API_KEY`; `xhigh` only if prompt/model tuning gets tricky) | Run B6f scorer by hand over the 980-email test set; verify ≤1-in-200 wrongly hidden and no-worse total misplaced mail; commit updated checked-in threshold file |
| **Opt-in counts-only telemetry + web copy** | SWE 2.1 `medium` (plumbing) + Neon `high` (UI/copy review) | Add off-by-default "share my numbers" counts-only setting + visible payload preview; update `no-telemetry` in `apps/web/claims.json` and Privacy page |
| **Real-hardware Mac perf check** | Neon `medium` on This Mac | Confirm `verify:release:real` and 120 Hz Mac wall-spike numbers |
| **Live Gmail/Calendar OAuth & signing (M11 Gmail subset)** | **Owner (manual)** | Real Gmail/Calendar connect/sync/send with Aplos OAuth client, Developer ID signing/notarization secrets, install & test DMG on a second Mac |

---

## 3. Orchestration Checkpoints & Safety Rules

- **Never exceed 4 concurrent SWE 2.1 (Devin) workers** — enforce the `1 + 2 + 1` slot partition across Leads A, B and C; only Main Chat reallocates freed slots when a Lead settles.
- **Never invoke Claude models** while Claude usage is zero.
- **Neon `xhigh` is rare** — default to `high` (visual/UI/security/SQL/leads) and `medium` (operational checks); escalate to `xhigh` only if a tough bug stalls `high`.
- **Visual / Paper design rule:** Any task touching UI rendering, themes, screenshots, or Paper tokens goes to **Gemini 4 Neon (`high`)** with `.claude/skills/aplos-design/SKILL.md` loaded.
- **No polling routines on Neon coordinators:** Use async delegate wakeups for worker completion; offload any needed external CI/status sweep to a brief SWE 2.1 `low`/`ultrafast` check that stays silent unless action is required.
- **Merge gating:** Never merge a PR into `next` without owner authorization (either per-PR or per-wave sign-off). Never push to `main` or `revamp`.
- **Clean git hygiene:** Every commit authored as `Kainoa Newton <k@kainoa.me>`, no AI credit trailers, `npm run check` passing on the final merge commit before pushing.
