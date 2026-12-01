# Job 4: the record and corrections in the core

## In plain English

Today Home sorts on one scale and remembers little about why. The new core keeps one record per conversation: where it goes, how much of it you see, the short version, and why (RETHINK.md Part 3 items 31 to 33). A correction you make fixes that conversation at once, and Aplos can turn it into a block file so the lesson is visible and undoable. This job builds the record, corrections and the two-speed redo. It does not build the screens or the model-based decider.

## Part A: the record (first pull request)

- A new migration adds one record table per conversation, with every field in RETHINK.md Part 3 item 31, and a history table that keeps earlier decisions. Update `store/SCHEMA.md`.
- Writes go only through `store.commit` as a lane write kind, in the same transaction as the mail they depend on, like every other table (SCHEMA.md intro). A record is never written outside a commit.
- Fill the record with no model: the plain facts from `jobFor` (`packages/engine/src/ai/jobs.ts`) decide the job, and the confidence is `jobFor`'s. The newest email decides (Part 1 item 13). Sorting with no model must keep mail from people visible (Part 1 item 11).
- Measure what the record adds to the engine core bundle, and set the new cap in `budgets.json` to that size plus 10%. Write the before and after numbers in the pull request (Part 3 item 9).
- Tests: a reply moves the whole conversation; a conversation never has two sections; replays of the same commit are no-ops; the record survives a restart.

**Review of the write path.** The README said this job waited for "review time on the store's write path". Part A is that review: keep the pull request to the migration, the write kind and the no-model fill, and explain in its description how the record joins a commit and what happens when a commit is replayed or rolled back. The manager reviews it against SCHEMA.md before Part B starts.

## Part B: corrections (second pull request, after A is merged)

- A correction fixes one conversation and is written to the record at once, with `who decided` set to you (Part 3 item 32). Corrections always win over every decider.
- After a correction, the engine can offer "do this for all from this sender" (or this kind). A yes writes a section, treatment or rule file in the block folders (Part 3 items 15 and 21), keeping the old version in `.history/` (item 22). The engine only exposes the offer and the write; the screen is Job 6.
- Undo of a correction is the inverse operation (DESIGN.md §5 rule 11).

## Part C: the two-speed redo (third pull request, after B is merged)

When a block file changes (Part 3 item 33): fixed-field matches are redone at once over all mail, with no model. Topic matches and brief facts are queued for the last two weeks only, in batches under the daily cap (Part 4 item 4). With AI off, nothing is queued. Test both speeds on a 10,000-conversation store.

## Rules

- Do not change `jobFor`, `laneFor` or the test set. The "no worse" rule applies (Part 1 item 9).
- No email text leaves the core through the record: every field in item 31 except the short version and brief facts is metadata, and those two follow Part 1 item 6.
- Each part is one pull request into `next` and waits for the manager's go-ahead.

## Done when

- The record, corrections and both redo speeds are in the core, with tests.
- The new size cap is set from a measurement.
- `npm run check` passes, and CI is green including the macOS job.
