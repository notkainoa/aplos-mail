# Next: jobs for the rethink

The plan is [../RETHINK.md](../RETHINK.md). Read it first. This folder holds one brief per job that can start now. Each job is one branch and one or more small pull requests into `next`. GitHub's CI runs on every pull request into `next`.

## In plain English

Jobs 1 to 4 are done. The blocks (types, loader, matching, checks, default blocks, the agent's block tool) are merged, and the AI sorter places mail with them. The speed experiment chose the wall. The screens are built as panels and are now being put in the running app on real records.

| # | Job | Brief | Status |
|---|---|---|---|
| 1 | A test bar every mail provider must pass, and a list of Gmail-only leaks | [01-provider-test-bar.md](01-provider-test-bar.md) | Done: #590 ([provider-leaks.md](provider-leaks.md)), #591 (`packages/engine/tests/conformance-provider/`), #618 (the two capability checks) |
| 2 | Made-up emails with known answers, then the no-AI sorter for the six jobs | [02-sorting-test-set.md](02-sorting-test-set.md) | Done: #595 (240 cases), #601 (`jobFor`), #603, #613 (980 cases, 600 hidden-side, and the "no worse" baseline) |
| 3 | Remove the old screens and the old engine | [03-remove-old-app.md](03-remove-old-app.md) | Done: #594, #599, #602. The Mac check (`verify:release:real`) passed on a macOS VM on 2026-12-01 |
| 4 | The record and corrections in the core | [04-record.md](04-record.md) | Done: #612, #617 (the record), #625 (corrections), #643 (two speeds), #657 (the record and corrections through the contract). Follow-up: record changes that name their conversations, and a Home paging index |
| 5 | Claude Code and Codex as model choices | not written | Terms checked: [05-terms-check.md](05-terms-check.md). Waits until after v1 (RETHINK.md Part 3 item 10) |
| 6 | Screen blocks | Part A: [06-speed-experiment.md](06-speed-experiment.md) | Part A done: #611; the wall is the sandboxed frame ([RESULT.md](../../tests/perf/wall-spike/RESULT.md)). Panel contract types done: #622. All eight screen tracks are merged: the panel host (#636, #648, #659), the Paper kit (#630, #658), Home (#638), the reader (#633, #641, #649), Settings for blocks (#632, #642, #656), onboarding (#631, #639), the sidebar agent (#634, #640, #653), and check my work with the block preview (#635, #647). In progress: Home, the reader, onboarding and check my work on real records in the running app; installed panels opening from the sidebar and ⌘K; theme colours in the snapshot |

## Rules for every job

- Branch from `next`, name the branch `next-<job>-<slug>` (git cannot hold `next/...` beside a branch named `next`), and open the pull request into `next`. Never push to `main` or `revamp`.
- Do the one job you were given. If the brief is wrong or something blocks you, stop and say so in the pull request instead of widening the job.
- Run `npm ci` once, then `npm run check` before every commit. It must pass.
- The repository is public. Never commit real mail, real addresses, keys or tokens. Made-up mail uses reserved domains (`.example`, `.test`).
- Commits are authored as `Kainoa Newton <k@kainoa.me>` (`git config user.name` and `user.email`). No AI credit lines in commits or pull requests.
- Every new file needs an owner row in `plans/OWNERS.md`, or `npm run check` fails.
- The engine core bundle has a size cap (`budgets.json`, 522,589 bytes, set by Job 4 Part A from a measurement). Keep new modules out of what the core imports until something in the core calls them, and list an unused one in `lazyModules` or `lazyDirs` in `packages/engine/tests/portability.test.ts`.
- You run on Linux. Do not try to build the packaged Mac app, sign anything or reach a real mailbox.
- Follow the root `AGENTS.md` code rules: named exports, small functions, no multi-statement one-liners.
- Pull request text: the problem in a sentence or two, then how you fixed it, in plain language.
