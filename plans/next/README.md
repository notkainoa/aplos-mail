# Next: jobs for the rethink

The plan is [../RETHINK.md](../RETHINK.md). Read it first. This folder holds one brief per job that can start now. Each job is one branch and one or more small pull requests into `next`. GitHub's CI runs on every pull request into `next`.

## In plain English

Jobs 1 and 3 are done. Job 2's sorter is done, and its test set is growing. The block design is settled (RETHINK.md Part 3), the speed experiment chose the wall, and the record in the core is being built.

| # | Job | Brief | Status |
|---|---|---|---|
| 1 | A test bar every mail provider must pass, and a list of Gmail-only leaks | [01-provider-test-bar.md](01-provider-test-bar.md) | Done: #590 ([provider-leaks.md](provider-leaks.md)), #591 (`packages/engine/tests/conformance-provider/`). The two capability checks left as `todo` are in progress |
| 2 | Made-up emails with known answers, then the no-AI sorter for the six jobs | [02-sorting-test-set.md](02-sorting-test-set.md) | Done: #595 (240 cases), #601 (`jobFor`), #603, #613 (980 cases, 600 hidden-side, and the "no worse" baseline) |
| 3 | Remove the old screens and the old engine | [03-remove-old-app.md](03-remove-old-app.md) | Done: #594, #599, #602. The Mac check (`verify:release:real`) passed on a macOS VM on 2026-12-01 |
| 4 | The record and corrections in the core | [04-record.md](04-record.md) | Part A done: #612. Part A2 (deciding again on label changes and deletes) in progress, then B (corrections) and C (two speeds) |
| 5 | Claude Code and Codex as model choices | not written | Terms checked: [05-terms-check.md](05-terms-check.md). Waits until after v1 (RETHINK.md Part 3 item 10) |
| 6 | Screen blocks | Part A: [06-speed-experiment.md](06-speed-experiment.md) | Part A done: #611; the wall is the sandboxed frame ([RESULT.md](../../tests/perf/wall-spike/RESULT.md)). The panel contract types are in progress; the screen tracks start once they merge |

## Rules for every job

- Branch from `next`, name the branch `next-<job>-<slug>` (git cannot hold `next/...` beside a branch named `next`), and open the pull request into `next`. Never push to `main` or `revamp`.
- Do the one job you were given. If the brief is wrong or something blocks you, stop and say so in the pull request instead of widening the job.
- Run `npm ci` once, then `npm run check` before every commit. It must pass.
- The repository is public. Never commit real mail, real addresses, keys or tokens. Made-up mail uses reserved domains (`.example`, `.test`).
- Commits are authored as `Kainoa Newton <k@kainoa.me>` (`git config user.name` and `user.email`). No AI credit lines in commits or pull requests.
- Every new file needs an owner row in `plans/OWNERS.md`, or `npm run check` fails.
- The engine core bundle has a size cap (`budgets.json`, 470,000 bytes, nearly full). The owner agreed on 2026-11-20 to raise it; Job 4 Part A sets the new number from a measurement. Until then, do not add code to the engine core: keep new modules out of what the core imports, and list an unused one in `lazyModules` in `packages/engine/tests/portability.test.ts`.
- You run on Linux. Do not try to build the packaged Mac app, sign anything or reach a real mailbox.
- Follow the root `AGENTS.md` code rules: named exports, small functions, no multi-statement one-liners.
- Pull request text: the problem in a sentence or two, then how you fixed it, in plain language.
