# Sorting bench

A small race between sorting methods on 50 hand-graded emails. It is not a test and never runs in CI: the model methods need a real Groq key and the network.

```
GROQ_API_KEY=... node scripts/audit/electron-node.mjs --import tsx packages/engine/tests/ai/bench/sorting-bench.ts
```

- `BENCH_METHODS=rules,pipeline-20b-120b` runs only those methods (default: all eleven).
- `BENCH_BATCH=<n>` sets emails per request (default 4, which fits a free key's 8,000 tokens a minute).
- `BENCH_OUT=<dir>` writes each method's per-email records as JSON.
- A method's `calls/f` column must show 0 failed calls; a failed call falls back to the plain facts, so that run does not measure the model.

## The emails

`letterweave-50.json` holds 50 emails from [Letterweave 0.1.0](https://huggingface.co/datasets/Groktopus/Letterweave-0.1.0) (MIT, © Magnus): made-up English emails, not anyone's real mail. Each case keeps the source row's id in `source`.

Letterweave has only a subject and a body, so each case's sender, list headers, Gmail tab and "known sender / reader replied" flags were written by hand to fit the email: a friend's note gets a known personal sender, a digest gets List-Unsubscribe and a bulk precedence, a receipt gets an automated sender. Four people writing for the first time are graded `newPerson` because of that envelope.

Each email was graded by hand with one `job` (the decider prompt's six definitions and RETHINK.md Part 1 items 9, 12 and 14), plus `alsoOk` for jobs that are a fair second reading and `hard` for the ones that are easy to get wrong. The mix is 13 ask, 4 newPerson, 13 update, 6 read, 9 record and 5 other.

## The methods

| Method | What runs |
| :-- | :-- |
| `rules` | The plain facts only (`factsRecord`), no AI |
| `pipeline-<decisions>-<thinking>` | The decider as built (`decideMany`): plain facts, then the decisions model, then the thinking model for the unsure ones |
| `pipeline-<model>` | The decider with one model and no thinking step |
| `model-<model>` | One model alone on every email, with no plain facts and no pinned jobs |

Models: `20b` and `120b` are `openai/gpt-oss-20b` and `openai/gpt-oss-120b` at Groq's default reasoning effort; `20blow` and `120blow` are the same with `reasoning_effort: low`; `qwen` is `qwen/qwen3.8-27b` with reasoning off. The desktop app's Groq transport sends `reasoning_effort: low` to every `openai/gpt-oss-*` model (`apps/desktop/src/host/ai/providers.ts`), so `pipeline-20blow-120blow` is the decider as the app runs it.

## The columns

- **job / job ok:** the job matches the grade / matches the grade or an `alsoOk`.
- **section:** placed in the grade's section (`JOB_SECTION`).
- **w.hid:** wrongly hidden, an ask, update or new person that ends up hidden or in Everything else (RETHINK.md Part 1 item 9).
- **hidden:** records and other mail that were hidden, out of the 14 that should be.
- **unsure:** records written as not sure (shown in full, kept visible).
